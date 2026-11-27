import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const fixture = new URL("../public/fixtures/small_ms2_v2.lcms", import.meta.url);

test.skip(!existsSync(fixture), "public/fixtures/small_ms2_v2.lcms missing (kept minor-2 copy)");

test("the minor-2 small_ms2_v2 fixture still opens and reports MS2", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/?url=/fixtures/small_ms2_v2.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
  const info = await page.evaluate(() => ({
    minor: window.lcmsState.file!.header.minorVersion,
    scanCount: window.lcmsState.file!.meta.scan_count,
  }));
  expect(info.minor).toBe(2);
  expect(info.scanCount).toBe(120);
  await page.waitForFunction(() => window.lcmsState.ms2Avail, undefined, { timeout: 30_000 });
});
