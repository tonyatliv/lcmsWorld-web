import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Route } from "@playwright/test";

// A3: the generic input-plugin hook, exercised with a plain-JS test plugin
// (e2e/fixtures/plugin-scanstream) served ONLY through page.route on
// **/plugins/** — never from public/, so the public build stays plugin-free.
// The fixture .lcmsscan stream comes from:
//   cargo run -p lcms-cli -- export-stream viewer/public/fixtures/small_ms2.lcms \
//     -o viewer/e2e/fixtures/plugin-scanstream/small_ms2.lcmsscan

const FIX = new URL("./fixtures/plugin-scanstream/", import.meta.url);
const STREAM = new URL("small_ms2.lcmsscan", FIX);
const SMALL_LCMS = new URL("../public/fixtures/small_ms2.lcms", import.meta.url);
const ACCEPT_DEFAULT = ".lcms,.mzML,.mzXML,.xml,.gz";

test.skip(!existsSync(STREAM), "e2e/fixtures/plugin-scanstream/small_ms2.lcmsscan missing");

const TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".json": "application/json",
  ".txt": "text/plain",
};

// Serve only /plugins/ beside the page. The bare glob "**/plugins/**" would
// also catch the app's own /src/plugins/*.ts modules in dev, so match on the
// pathname instead.
const PLUGINS_ROUTE = (url: URL): boolean => url.pathname.startsWith("/plugins/");

function routePlugins(route: Route): void {
  const path = new URL(route.request().url()).pathname;
  const rel = decodeURIComponent(path.slice(path.lastIndexOf("/plugins/") + "/plugins/".length));
  const file = new URL(rel, FIX);
  if (!existsSync(file)) {
    void route.fulfill({ status: 404, body: "" });
    return;
  }
  const ext = file.pathname.slice(file.pathname.lastIndexOf("."));
  void route.fulfill({
    status: 200,
    headers: { "content-type": TYPES[ext] ?? "application/octet-stream" },
    body: readFileSync(file),
  });
}

// the browser build writes checkpoint generations into the header (u32 @ 56);
// a single-tail CLI build differs only there (same helper as build-live-view.spec.ts)
function sha256ExceptGeneration(path: string): string {
  const buf = readFileSync(path);
  buf.writeUInt32LE(0, 56);
  return createHash("sha256").update(buf).digest("hex");
}

test("no manifest: accept unchanged, no console error beyond the 404, .lcms opens as before", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  await page.route(PLUGINS_ROUTE, (r) => void r.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await expect(page.locator("#file")).toHaveAttribute("accept", ACCEPT_DEFAULT);
  await page.setInputFiles("#file", SMALL_LCMS.pathname);
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 120_000 });
  const unexpected = errors.filter((t) => !t.includes("404"));
  expect(unexpected, `console errors: ${JSON.stringify(unexpected)}`).toEqual([]);
});

test("manifest: notice gates the first build; Accept builds exactly like the CLI; second file shows no notice", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.route(PLUGINS_ROUTE, routePlugins);
  await page.goto("/");
  await expect(page.locator("#file")).toHaveAttribute("accept", /,\.lcmsscan$/);

  // the notice appears for the first file of this plugin; Cancel opens nothing
  await page.setInputFiles("#file", STREAM.pathname);
  const dialog = page.locator(".dialog");
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog).toContainText("E2E test notice");
  await expect(dialog.locator("a")).toHaveAttribute("href", /\/plugins\/LICENSE\.txt$/);
  await dialog.locator("button", { hasText: "Cancel" }).click();
  await expect(page.locator("#buildbar")).toBeHidden();
  await page.waitForTimeout(1000);
  expect((await page.locator("#stored").textContent())?.trim()).toBe("");

  // Accept builds; the result equals the CLI build of the same stream
  await page.setInputFiles("#file", STREAM.pathname);
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await page.locator(".dialog button", { hasText: "Accept" }).click();
  await expect(page.locator("#buildtext")).toContainText("building small_ms2.lcmsscan", {
    timeout: 15_000,
  });
  await expect(page.locator("#buildbar")).toBeHidden({ timeout: 180_000 });
  await expect(page.locator("#banner")).toContainText("built small_ms2.lcmsscan.lcms");

  const native = "/tmp/opencode/a3_ref_small_ms2.lcms";
  execFileSync(
    "cargo",
    ["-q", "run", "-p", "lcms-cli", "--", "build", STREAM.pathname, "--out", native],
    { stdio: "ignore", timeout: 120_000 },
  );
  const dl = page.waitForEvent("download", { timeout: 60_000 });
  expect(await page.evaluate(() => window.lcmsSaveCopy())).toBe(true);
  const stored = "/tmp/opencode/a3_stored_small_ms2.lcms";
  await (await dl).saveAs(stored);
  expect(sha256ExceptGeneration(stored)).toBe(sha256ExceptGeneration(native));

  // a second file of the same plugin shows no notice (accept was remembered)
  await page.setInputFiles("#file", STREAM.pathname);
  await expect(page.locator(".dialog")).toHaveCount(0);
  await expect(page.locator("#buildtext")).toContainText("building small_ms2.lcmsscan", {
    timeout: 15_000,
  });
  await expect(page.locator("#buildbar")).toBeHidden({ timeout: 180_000 });
});

test("live view while a plugin build runs (small strip_max_scans, as the F12 tests do)", async ({
  page,
}) => {
  test.setTimeout(420_000);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.lcmsBuildOptions = { strip_max_scans: 5 };
    w.lcmsStepMs = 5;
    w.lcmsBuildDelayMs = 400;
    try {
      localStorage.setItem("lcms.plugin.scanstream-test.accepted", "1"); // skip the notice
    } catch {
      /* ignore */
    }
  });
  await page.route(PLUGINS_ROUTE, routePlugins);
  await page.goto("/");
  await page.setInputFiles("#file", STREAM.pathname);

  // the provisional file opens automatically and shows data
  await page.waitForFunction(
    () =>
      window.lcmsState.file !== null &&
      window.lcmsState.file.provisional !== null &&
      window.lcmsStats().draw > 0,
    undefined,
    { timeout: 180_000 },
  );
  const poll = await page.evaluate(async () => {
    const counts = new Set<number>();
    let failedBanner = false;
    let waited = 0;
    while (waited < 300_000) {
      const s = window.lcmsStats();
      if (s.scans > 0) counts.add(s.scans);
      const bn = document.querySelector<HTMLElement>("#banner");
      if (bn && !bn.hidden && (bn.textContent ?? "").includes("checkpoint view failed")) failedBanner = true;
      const bar = document.querySelector<HTMLElement>("#buildbar");
      if (!bar || getComputedStyle(bar).display === "none") break;
      await new Promise((r) => setTimeout(r, 400));
      waited += 400;
    }
    return { size: counts.size, failedBanner };
  });
  // the DDA precedent from build-live-view.spec.ts: at least two checkpoint views land and
  // none of them fails
  expect(poll.failedBanner, "no checkpoint view failed banner during the plugin build").toBe(false);
  expect(poll.size, "scan counts seen across checkpoints").toBeGreaterThanOrEqual(2);
  await expect(page.locator("#banner")).toContainText("built small_ms2.lcmsscan.lcms", {
    timeout: 120_000,
  });
});

test("cancel during a plugin build: close() runs and no OPFS file is left behind", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    try {
      localStorage.setItem("lcms.plugin.scanstream-test.accepted", "1"); // skip the notice
    } catch {
      /* ignore */
    }
  });
  const logs: string[] = [];
  page.on("console", (m) => logs.push(m.text()));
  await page.route(PLUGINS_ROUTE, routePlugins);
  await page.goto("/");
  await page.setInputFiles("#file", STREAM.pathname);
  await page.waitForFunction(() => {
    const bar = document.querySelector<HTMLElement>("#buildbar");
    return bar !== null && getComputedStyle(bar).display !== "none";
  }, undefined, { timeout: 60_000 });
  await page.click("#buildcancel");
  await expect(page.locator("#banner")).toContainText("Build cancelled.", { timeout: 30_000 });

  // the plugin counted close() on its global and logged it (worker -> pluginlog -> console)
  await expect
    .poll(() => logs.some((t) => t.includes("close #1")), { timeout: 10_000 })
    .toBe(true);

  // nothing partial is left in OPFS
  const names = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    const out: string[] = [];
    for await (const [name] of dir.entries()) out.push(name);
    return out;
  });
  expect(names.filter((n) => n.toLowerCase().endsWith(".lcms"))).toEqual([]);
});

test("Plugins menu: absent without a manifest; switching a plugin off removes its files from Open and stops a drop; on again restores it", async ({
  page,
}) => {
  await page.route(PLUGINS_ROUTE, (r) => void r.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await expect(page.locator("#menubar")).toContainText("Help");
  await expect(page.locator("#menubar button", { hasText: "Plugins" })).toHaveCount(0);

  await page.unroute(PLUGINS_ROUTE);
  const moduleFetches: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/plugins/") && r.url().endsWith(".js")) moduleFetches.push(r.url());
  });
  await page.route(PLUGINS_ROUTE, routePlugins);
  await page.goto("/");
  const menuBtn = page.locator("#menubar button", { hasText: "Plugins" });
  await expect(menuBtn).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("#file")).toHaveAttribute("accept", /,\.lcmsscan$/);

  // switch off: the extension leaves the Open list, a file of that type is refused
  await menuBtn.click();
  await page.getByRole("menuitemcheckbox", { name: /Enable/ }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#file")).toHaveAttribute("accept", ACCEPT_DEFAULT);
  await page.setInputFiles("#file", STREAM.pathname);
  await expect(page.locator("#banner")).toContainText("is switched off");
  await expect(page.locator(".dialog")).toHaveCount(0);
  await expect(page.locator("#buildbar")).toBeHidden();

  // remembered across a reload
  await page.reload();
  await expect(menuBtn).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("#file")).toHaveAttribute("accept", ACCEPT_DEFAULT);

  // on again: the extension returns; opening a file still shows the notice first
  await menuBtn.click();
  await page.getByRole("menuitemcheckbox", { name: /Enable/ }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#file")).toHaveAttribute("accept", /,\.lcmsscan$/);
  await page.setInputFiles("#file", STREAM.pathname);
  await expect(page.locator(".dialog")).toContainText("E2E test notice", { timeout: 10_000 });
  await page.locator(".dialog button", { hasText: "Cancel" }).click();

  // the plugin module was never fetched: nothing was built
  expect(moduleFetches).toEqual([]);
});
