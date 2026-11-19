import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const ms2Fixture = new URL("../public/fixtures/small_ms2.lcms", import.meta.url);
const mzml = new URL("../public/fixtures/small.mzML", import.meta.url);

test.skip(!existsSync(ms2Fixture), "public/fixtures/small_ms2.lcms missing");
test.skip(!existsSync(mzml), "public/fixtures/small.mzML missing");

test("the default small_ms2 fixture reports 0.1 % intensity storage", async ({ page }) => {
  await page.goto("/?url=/fixtures/small_ms2.lcms");
  await expect(page.locator("#ip-file")).toContainText("points", { timeout: 120_000 });
  await expect(page.locator("#ip-file")).toContainText("±0.1 % (scheme1)");
});

test("opening an mzML URL starts the in-browser build @slow", async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto("/?url=/fixtures/small.mzML");
  await expect(page.locator("#buildbar")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#ip-file")).toContainText("small.lcms", { timeout: 240_000 });
  await expect(page.locator("#banner")).toContainText("built small.lcms");
});

test("an in-browser lossless build reports exact intensity storage @slow", async ({ page }) => {
  test.setTimeout(420_000);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.lcmsBuildOptions = { strip_max_scans: 5, lossless: true };
  });
  await page.goto("/");
  await page.setInputFiles("#file", fileURLToPath(mzml));
  await expect(page.locator("#ip-file")).toContainText("small.lcms", { timeout: 240_000 });
  await expect(page.locator("#ip-file")).toContainText("intensity");
  await expect(page.locator("#ip-file")).toContainText("exact");
});
