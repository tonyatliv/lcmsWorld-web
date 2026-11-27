import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// F12: viewing a build while it is being written (D5 checkpoints).
// The debug hooks stretch the build (tiny strips, per-slice delay) so at least
// three checkpoints land while the view is open.

const mzml = new URL("../public/fixtures/small.mzML", import.meta.url);
const SOURCE = new URL("../../testdata/synth/small.mzML", import.meta.url);

test.skip(!existsSync(mzml), "public/fixtures/small.mzML missing (copy from testdata/synth)");

// C2/1.3: the header `generation` (byte 56) counts tail writes, so a browser
// build with checkpoints and a single-tail native build differ ONLY there.
// Everything else must be byte-identical.
function sha256ExceptGeneration(path: string): string {
  const buf = readFileSync(path);
  buf.writeUInt32LE(0, 56);
  return createHash("sha256").update(buf).digest("hex");
}

function generation(path: string): number {
  return readFileSync(path).readUInt32LE(56);
}

test("build while viewing: strips appear, camera survives checkpoints, final file matches native @slow", async ({
  page,
}) => {
  test.setTimeout(420_000);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.lcmsBuildOptions = { strip_max_scans: 5 };
    w.lcmsStepMs = 5;
    // J4 allowance (old 400 -> 2000): the J1 sliced builder builds tiny strips far
    // faster (each 5-scan strip is 8 small slice trees), so at 400 ms/step the whole
    // build finished ~25 s before the slow provisional-file swaps could show more
    // than two scan counts ("scan counts seen: 5,45"). The assertion (scan count
    // climbs through >= 3 checkpoints, data on screen throughout) is unchanged; the
    // per-step delay just stretches the build so the worker's 1500 ms checkpoint
    // gate lands often while the view is open.
    w.lcmsBuildDelayMs = 2000;
  });
  await page.goto("/");
  await page.setInputFiles("#file", mzml.pathname);

  // first checkpoint: the partial file opens automatically and shows data
  await page.waitForFunction(
    () => window.lcmsState.file !== null && window.lcmsStats().draw > 0,
    undefined,
    { timeout: 180_000 },
  );
  const provisionalAtOpen = await page.evaluate(() => window.lcmsState.file?.provisional != null);
  expect(provisionalAtOpen).toBe(true);

  const t0 = Date.now();
  const logPhase = (m: string): void => console.log(`phase +${((Date.now() - t0) / 1000).toFixed(1)}s: ${m}`);
  logPhase("camera set");
  // the camera distance set right after the first checkpoint must survive the
  // later checkpoint swaps and the final swap to the stored file
  await page.evaluate(() => window.lcmsState.camera.setDistance(2.5));

  // poll the open file until the build finishes: the scan count must climb
  // through at least three checkpoints, with data on screen the whole time
  const poll = await page.evaluate(async () => {
    const scanCounts = new Set<number>();
    let anyDraw = false;
    let anyProvisional = false;
    let waited = 0;
    while (waited < 240_000) {
      const s = window.lcmsStats();
      if (s.draw > 0) anyDraw = true;
      if (window.lcmsState.file?.provisional != null) anyProvisional = true;
      if (s.scans > 0) scanCounts.add(s.scans);
      const bar = document.querySelector<HTMLElement>("#buildbar");
      if (!bar || getComputedStyle(bar).display === "none") break;
      await new Promise((r) => setTimeout(r, 500));
      waited += 500;
    }
    return { counts: [...scanCounts].sort((a, b) => a - b), anyDraw, anyProvisional };
  });
  expect(poll.anyDraw, "canvas showed data during the build").toBe(true);
  expect(poll.counts.length, `scan counts seen: ${poll.counts.join(",")}`).toBeGreaterThanOrEqual(3);
  expect(poll.counts).toEqual([...poll.counts].sort((a, b) => a - b));

  logPhase("waiting stored");
  await expect(page.locator("#stored")).toContainText("small.lcms", { timeout: 240_000 });
  logPhase("stored seen");
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 60_000 });

  // camera untouched across all swaps
  const cam = await page.evaluate(() => ({
    dist: window.lcmsState.camera.distance,
    provisional: window.lcmsState.file?.provisional ?? null,
  }));
  expect(Math.abs(cam.dist - 2.5)).toBeLessThan(0.01);
  expect(cam.provisional).toBeNull(); // the open file is now the complete stored file

  // byte-identical to the native build with the SAME strip layout (the CLI
  // strip-size override exists for exactly this comparison)
  logPhase("native build");
  const native = "/tmp/opencode/f12_native_small.lcms";
  execFileSync(
    "cargo",
    ["-q", "run", "-p", "lcms-cli", "--", "build", SOURCE.pathname, "--out", native, "--strip-max-scans", "5"],
    { stdio: "ignore", timeout: 60_000 },
  );
  logPhase("download");
  const consoleTexts: string[] = [];
  page.on("console", (m) => consoleTexts.push(m.text()));
  const dl = page.waitForEvent("download", { timeout: 60_000 });
  const ok = await page.evaluate(() => window.lcmsSaveCopy());
  expect(ok).toBe(true);
  logPhase("save copy invoked");
  let d;
  try {
    d = await dl;
  } catch (e) {
    console.log("download wait failed; page console was:", JSON.stringify(consoleTexts.slice(-15)));
    throw e;
  }
  logPhase("download event");
  const stored = "/tmp/opencode/f12_stored_small.lcms";
  await d.saveAs(stored);
  expect(sha256ExceptGeneration(stored)).toBe(sha256ExceptGeneration(native));
  expect(generation(native)).toBe(1);
  expect(generation(stored)).toBeGreaterThanOrEqual(3); // one per checkpoint + final

  for (let i = 0; i < 6; i++) {
    console.log("post-done stats:", JSON.stringify(await page.evaluate(() => window.lcmsStats())));
    await page.waitForTimeout(1000);
  }

  // the view equals opening that file directly: same index, and a fresh open
  // of the stored file lands on the same numbers
  const afterDone = await page.evaluate(() => ({
    tiles: window.lcmsStats().tiles,
    scans: window.lcmsStats().scans,
  }));
  // the built file is already open, so the landing-page stored list is hidden;
  // reload to reopen it the same way a previously stored file is opened
  await page.reload();
  await expect(page.locator("#stored")).toContainText("small.lcms", { timeout: 30_000 });
  await page.click("#stored button:text-is('open')");
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 120_000 });
  const reopened = await page.evaluate(() => ({
    tiles: window.lcmsStats().tiles,
    scans: window.lcmsStats().scans,
  }));
  expect(reopened).toEqual(afterDone);
});

test("cancel during a build with a partial view open closes the view and stores nothing @slow", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.lcmsBuildOptions = { strip_max_scans: 5 };
    w.lcmsStepMs = 5;
    w.lcmsBuildDelayMs = 400;
  });
  await page.goto("/");
  await page.setInputFiles("#file", mzml.pathname);

  // wait for the first checkpoint (partial view open), then cancel
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 120_000 });
  await page.evaluate(() => document.querySelector<HTMLButtonElement>("#buildcancel")?.click());
  await expect(page.locator("#banner")).toContainText("Build cancelled.", { timeout: 30_000 });
  await page.waitForFunction(() => window.lcmsState.file === null, undefined, { timeout: 30_000 });
  expect((await page.locator("#stored").textContent())?.trim()).toBe("");
});

// An MS2 (DDA) build checkpoints too, and the checkpoint view binds the MS2
// block fetcher over a second read port. A MessagePort posted to a worker
// without its transfer list threw "A MessagePort could not be cloned because
// it was not transferred", so EVERY checkpoint failed and no partial view ever
// opened. This test builds a small DDA mzML with checkpoints and requires the
// view to be open with data through the whole build.
const dda = new URL("../public/fixtures/small_dda.mzML", import.meta.url);
test("checkpoint view of an MS2 build: the partial view opens and survives", async ({ page }) => {
  test.skip(!existsSync(dda), "public/fixtures/small_dda.mzML missing (copy from testdata/synth)");
  test.setTimeout(300_000);
  const failures: string[] = [];
  page.on("pageerror", (e) => {
    if (/MessagePort|zlib|ms2/i.test(e.message)) failures.push(e.message);
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.lcmsBuildOptions = { strip_max_scans: 5 };
    w.lcmsStepMs = 5;
    w.lcmsBuildDelayMs = 400;
  });
  await page.goto("/");
  await page.setInputFiles("#file", dda.pathname);

  // the partial view must open while the buildbar is still up
  await page.waitForFunction(
    () =>
      window.lcmsState.file !== null &&
      window.lcmsState.file.provisional !== null &&
      window.lcmsStats().draw > 0,
    undefined,
    { timeout: 120_000 },
  );

  // and keep growing through at least two more checkpoint swaps
  const poll = await page.evaluate(async () => {
    const counts = new Set<number>();
    let failedBanner = false;
    let waited = 0;
    while (waited < 240_000) {
      const s = window.lcmsStats();
      if (s.scans > 0) counts.add(s.scans);
      const bn = document.querySelector<HTMLElement>("#banner");
      if (bn && !bn.hidden && (bn.textContent ?? "").includes("checkpoint view failed")) failedBanner = true;
      const bar = document.querySelector<HTMLElement>("#buildbar");
      if (!bar || getComputedStyle(bar).display === "none") break;
      await new Promise((r) => setTimeout(r, 500));
      waited += 500;
    }
    return { size: counts.size, failedBanner };
  });
  expect(poll.failedBanner, "no checkpoint view failed banner during the DDA build").toBe(false);
  expect(poll.size, "scan counts seen across checkpoints").toBeGreaterThanOrEqual(2);

  await expect(page.locator("#stored")).toContainText("small_dda.lcms", { timeout: 240_000 });
  await page.waitForFunction(
    () => window.lcmsStats().draw > 0 && window.lcmsState.file?.provisional == null,
    undefined,
    { timeout: 120_000 },
  );
  const final = await page.evaluate(() => ({ ms2: window.lcmsState.ms2Avail }));
  expect(final.ms2).toBe(true);
  expect(failures, `page errors during the DDA build: ${failures.join(" | ")}`).toEqual([]);
});
