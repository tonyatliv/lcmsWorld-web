import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const mzml = new URL("../public/fixtures/small.mzML", import.meta.url);
const SOURCE = new URL("../../testdata/synth/small.mzML", import.meta.url);

test.skip(!existsSync(mzml), "public/fixtures/small.mzML missing (copy from testdata/synth)");

test("dropping an mzML builds it in the tab, opens it, and matches the native build", async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto("/");
  await page.setInputFiles("#file", mzml.pathname);
  await expect(page.locator("#stored")).toContainText("small.lcms", { timeout: 300_000 });
  // F3: the #app header dump is gone; open marker is the panel name row, and the
  // 4538354-byte identity is asserted against the stored file below anyway.
  await expect(page.locator("#ip-file")).toContainText("small.lcms");
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 120_000 });

  // Save .lcms -> verify with the native CLI (browser output faithful, S13 done-when)
  // F2 moved saving into the File menu; the old #savelcms button is gone.
  const dl = page.waitForEvent("download");
  await page.click('.menu-top:has-text("File")');
  await page.click('.menu-row:has-text("Save a copy of the .lcms…")');
  const d = await dl;
  const out = "/tmp/opencode/browser_small.lcms";
  await d.saveAs(out);
  const nativeSize = 5589417; // native `lcms build small.mzML` length (J1 sliced strips + time/mz root pyramid; H1 splits and G2 ghosts before that)
  const builtSize = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    const h = await dir.getFileHandle("small.lcms");
    return (await h.getFile()).size;
  });
  expect(builtSize).toBe(nativeSize);
  const report = execFileSync("cargo", ["-q", "run", "-p", "lcms-cli", "--", "verify", "--source", SOURCE.pathname, out], {
    encoding: "utf8",
  });
  expect(report).toContain("structure: OK");
  expect(report).toContain("fidelity: OK");
});

test("cancel mid-build leaves nothing stored", async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto("/");
  await page.setInputFiles("#file", mzml.pathname);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>("#buildcancel")?.click());
  await expect(page.locator("#banner")).toContainText("Build cancelled.", { timeout: 30_000 });
  await page.waitForSelector("#buildbar", { state: "hidden" });
  expect((await page.locator("#stored").textContent())?.trim()).toBe("");
});

test("stored files list reopens instantly after reload", async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto("/");
  await page.setInputFiles("#file", mzml.pathname);
  await expect(page.locator("#stored")).toContainText("small.lcms", { timeout: 300_000 });
  await page.reload();
  await expect(page.locator("#stored")).toContainText("small.lcms", { timeout: 30_000 });
  await page.click("#stored button:text-is('open')");
  await expect(page.locator("#ip-file")).toContainText("small.lcms", { timeout: 120_000 });
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 120_000 });
});
