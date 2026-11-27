import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const fixture = new URL("../public/fixtures/small.lcms", import.meta.url);
test.skip(!existsSync(fixture), "public/fixtures/small.lcms missing (copy from testdata/synth)");

// stretch sliders: fine control near x1 (a curved scale), a snap to x1 right
// next to it, and a double-click reset (user)
test("stretch sliders snap back to x1 and reset on double-click", async ({ page }) => {
  await page.goto("/?url=/fixtures/small.lcms");
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 120_000 });
  await page.click('.menu-top:has-text("View")');
  await page.locator(".menu-popup").last().locator('.menu-row:has-text("View controls")').hover();
  const row = page.locator(".menu-popup").last().locator('.menu-row:has-text("m/z stretch")');
  const input = row.locator('input[type="range"]');
  const setTo = (v: number) =>
    input.evaluate((el, x) => {
      const inp = el as HTMLInputElement;
      inp.value = String(x);
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    }, v);
  const sx = () => page.evaluate(() => window.lcmsState.ui.sx);

  // the slider position p in [-1, 1] is the setting 10 p |p| (fine near x1)
  await setTo(0.5);
  expect(await sx()).toBeCloseTo(2.5, 9);
  await setTo(0.01); // within 1 % of the range of x1: snaps
  expect(await sx()).toBe(0);
  await expect(row.locator(".menu-value")).toHaveText("x1");
  await setTo(-0.02);
  expect(await sx()).toBe(0);
  // values close to x1 stay reachable (user: 0.1 steps jumped from x0.769 to x1)
  await setTo(0.05);
  expect(await sx()).toBeCloseTo(0.025, 9);
  await expect(row.locator(".menu-value")).toHaveText("x1.02");
  await setTo(-0.1);
  expect(await sx()).toBeCloseTo(-0.1, 9);
  await expect(row.locator(".menu-value")).toHaveText("x0.909");
  await setTo(0.8);
  await input.dblclick();
  expect(await sx()).toBe(0);
  await expect(row.locator(".menu-value")).toHaveText("x1");
});
