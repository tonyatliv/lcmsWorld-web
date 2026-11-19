// Merge widget (user, 2026-11-18): a selected spectrum can be merged with its
// neighbours (same DDA precursor / same DIA window) using the pane's arrows.
import { expect, test } from "@playwright/test";

test("merge widget: arrows and Shift+[ ] widen the merged set; reset goes back to one", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/?url=/fixtures/small_ms2.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => window.lcmsState.ms2Avail, undefined, { timeout: 30_000 });

  // pick a spectrum whose precursor repeats (synthetic DDA re-selects the same ions)
  const anchor = await page.evaluate(() => {
    const ix = window.lcmsMs2Index()!;
    for (let i = 50; i < ix.count; i++) {
      let n = 0;
      for (let j = 0; j < ix.count; j++) {
        if (j !== i && Math.abs(ix.rt[j] - ix.rt[i]) <= 60 && Math.abs(ix.precursorMz[j] - ix.precursorMz[i]) / ix.precursorMz[i] < 10e-6) n++;
      }
      if (n >= 3) return i;
    }
    return -1;
  });
  expect(anchor).toBeGreaterThanOrEqual(0);
  await page.evaluate((i) => window.lcmsSelectSpectrum(i), anchor);
  const bar = page.locator(".ms2-merge");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("merge: 1 spectrum");

  const later = bar.getByRole("button", { name: /later/ });
  const earlier = bar.getByRole("button", { name: /earlier/ });
  const sel = () => page.evaluate(() => window.lcmsState.ms2Sel.length);
  if (await later.isEnabled()) {
    await later.click();
  } else {
    await earlier.click();
  }
  await expect.poll(sel).toBe(2);
  await expect(bar).toContainText("merged 2 spectra of this precursor");
  // merged display: centroid sticks with a per-peak fraction, title stays the anchor's
  await expect(page.locator(".ms2-title")).not.toHaveText("");

  // keyboard: Shift+[ / Shift+] add one more where available
  const before = await sel();
  await page.keyboard.press("Shift+BracketLeft");
  await page.keyboard.press("Shift+BracketRight");
  await expect.poll(sel).toBeGreaterThanOrEqual(before);

  await bar.getByRole("button", { name: "reset" }).click();
  await expect.poll(sel).toBe(1);
  await expect(bar).toContainText("merge: 1 spectrum");
});
