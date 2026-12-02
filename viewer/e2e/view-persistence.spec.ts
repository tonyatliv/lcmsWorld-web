import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const fixture = new URL("../public/fixtures/small.lcms", import.meta.url);

test.skip(!existsSync(fixture), "public/fixtures/small.lcms missing (copy from testdata/synth)");

async function waitStreamed(page: import("@playwright/test").Page): Promise<void> {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 400; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 4) return;
    } else {
      stable = 0;
    }
    prev = st.draw;
    await page.waitForTimeout(400);
  }
  throw new Error("tile streaming never settled");
}

test("side panel exists and m/z stretch pulls in finer tiles (no reloads)", async ({ page }) => {
  // F2 pinned the viewport to 800x500 because a window-filling canvas made the
  // old lopsided tree demand ~240 tiles. J2 removed the pin: with the sliced
  // tree (square cells at the top) the default 1280x720 window settles on
  // ~12 tiles before the stretch, and the stretch still pulls finer tiles
  // (measured J2: grid 12 -> 20, drawn-level sum 4 -> 9).
  test.setTimeout(600_000);
  await page.goto("/?url=/fixtures/small.lcms");
  await waitStreamed(page);
  await page.click('.menu-top:has-text("View")');
  await page.click('.menu-row:has-text("View controls")');
  // sliders are found by label: the View menu has its own slider (Small-value decimals) above these
  const mzRow = page.locator('.menu-slider:has-text("m/z stretch")');
  await expect(mzRow).toHaveCount(1);
  // FIX4/H1-H2 deviation: with two-way splits the DRAW COUNT stops being the
  // finer-LOD signal (measured: 10 drawn tiles before and after the stretch,
  // but they are 10 deeper-level ones). The finer selection shows up as more
  // resident grid tiles and deeper levels drawn - same meaning, new numbers.
  const before = await page.evaluate(() => ({
    grid: window.lcmsStats().grid,
    levels: window.lcmsState.lastDraw.reduce((a, i) => a + window.lcmsState.file!.tidx.level[i], 0),
  }));

  const slider = mzRow.locator("input[type=range]");
  await slider.evaluate((el) => {
    (el as HTMLInputElement).value = "2";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitStreamed(page);
  const after = await page.evaluate(() => ({
    grid: window.lcmsStats().grid,
    levels: window.lcmsState.lastDraw.reduce((a, i) => a + window.lcmsState.file!.tidx.level[i], 0),
  }));
  expect(after.grid).toBeGreaterThan(before.grid); // finer tiles stream in (x3 m/z)
  expect(after.levels).toBeGreaterThan(before.levels); // and they are deeper levels
});

test("axis labels appear with in-range values and titles", async ({ page }) => {
  await page.goto("/?url=/fixtures/small.lcms");
  await waitStreamed(page);
  await page.waitForSelector("#axes .label-mz");
  await page.waitForSelector("#axes .label-rt");
  const labels = await page.evaluate(() => {
    const meta = window.lcmsState.file!.meta;
    const mz = Array.from(document.querySelectorAll("#axes .label-mz")).map((e) => Number(e.textContent));
    const rt = Array.from(document.querySelectorAll("#axes .label-rt")).map((e) => Number(e.textContent));
    const titles = Array.from(document.querySelectorAll("#axes .axis-title")).map((e) => e.textContent);
    return { mz, rt, titles, lo: meta.mz_min, hi: meta.mz_max, rtlo: meta.rt_min / 60, rthi: meta.rt_max / 60 };
  });
  expect(labels.mz.length).toBeGreaterThanOrEqual(2);
  expect(labels.rt.length).toBeGreaterThanOrEqual(2);
  expect(labels.mz.every((v) => v >= labels.lo && v <= labels.hi)).toBe(true);
  expect(labels.rt.every((v) => v >= labels.rtlo && v <= labels.rthi)).toBe(true);
  expect(labels.titles).toContain("m/z");
  expect(labels.titles).toContain("time (min)");
});

test("settings and camera persist across reload", async ({ page }) => {
  // G1: sx=2 at detail 8 wants ~240 tiles; the debounced save is re-armed by
  // every viewChanged frame, so it lands only after streaming drains (~1-3
  // tiles/s on this VM). Allowance only; assertions unchanged.
  test.setTimeout(600_000);
  await page.goto("/?url=/fixtures/small.lcms");
  await waitStreamed(page);
  await page.evaluate(() => {
    window.lcmsUi.gain = 7.5;
    window.lcmsUi.sx = 2;
    window.lcmsState.detail = 8;
    window.lcmsState.camera.setDistance(2.2);
    window.lcmsState.camera.setAzimuth(1.0);
  });
  await page.waitForFunction(
    () => {
      // wait until the saved view actually contains the new gain: the debounced
      // save is re-armed by every viewChanged frame, so with G1's longer
      // streaming it can land well after 1200 ms (an autosave of the *initial*
      // view may already be in localStorage). No assertion changed.
      const k = Object.keys(localStorage).find((x) => x.startsWith("lcmsworld.view."));
      return k !== undefined && JSON.parse(localStorage.getItem(k)!).ui.gain === 7.5;
    },
    undefined,
    { timeout: 420_000 },
  );
  await page.reload();
  // the saved view is applied synchronously in showFile, before streaming settles
  await page.waitForFunction(
    () => {
      const s = window.lcmsState;
      return s?.file != null && s.ui.gain > 7 && s.camera.distance < 2.5;
    },
    undefined,
    { timeout: 60_000 },
  );
  const v = await page.evaluate(() => ({
    gain: window.lcmsState.ui.gain,
    sx: window.lcmsState.ui.sx,
    detail: window.lcmsState.detail,
    dist: window.lcmsState.camera.distance,
    az: window.lcmsState.camera.azimuth,
  }));
  expect(v.gain).toBeCloseTo(7.5);
  expect(v.sx).toBeCloseTo(2);
  expect(v.detail).toBe(8);
  expect(v.dist).toBeCloseTo(2.2);
  expect(v.az).toBeCloseTo(1.0);
});

test("input still works after opening a second file (camera instance reused)", async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto("/");
  const fileInput = page.locator("#file");
  await fileInput.setInputFiles(new URL(fixture).pathname);
  await waitStreamed(page);
  const d0 = await page.evaluate(() => window.lcmsState.camera.distance);
  await fileInput.setInputFiles(new URL(fixture).pathname); // second showFile: old code replaced the camera and detached input
  await waitStreamed(page);
  const box = await page.locator("#gl").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(200);
  const d1 = await page.evaluate(() => window.lcmsState.camera.distance);
  expect(d1).toBeLessThan(d0); // wheel zoom acts on the live camera
});
