// V4 (PLAN_MS2_VIEW): click / Shift-click / Shift-drag box / [ ] in the 3D view.
import { expect, test } from "@playwright/test";
import { restoreView, saveView, zoomToSpectrum } from "./ms2-zoom.ts";

async function canvasBox(page: import("@playwright/test").Page) {
  const b = await page.locator("#gl").boundingBox();
  if (!b) throw new Error("no #gl box");
  return b;
}

test("MS2 selection by click, box, keys (small_ms2.lcms)", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/?url=/fixtures/small_ms2.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => window.lcmsState.ms2Avail, undefined, { timeout: 30_000 });

  const canvas = await canvasBox(page);
  const home = await saveView(page);

  // --- click near a known precursor selects it (zoomed in until its marker is distinct:
  // a click selects only a close, distinct marker) (click = <4 px, <400 ms,
  // delivered after 250 ms so a double click does not also pick)
  const t1 = await page.evaluate(async () => {
    await window.lcmsSelectSpectrum(1);
    const ix = window.lcmsMs2Index()!;
    return { rt: ix.rt[1], mz: ix.precursorMz[1] };
  });
  void t1;
  const sp = await zoomToSpectrum(page, 1);
  await page.mouse.click(canvas.x + sp![0], canvas.y + sp![1]);
  await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 1, undefined, { timeout: 5_000 });
  expect(await page.evaluate(() => window.lcmsState.ms2Sel[0])).toBe(1);
  await expect(page.locator(".ms2-title")).toContainText("scan=", { timeout: 5_000 });

  // --- Shift+click near another precursor adds to the selection
  const sp3 = await zoomToSpectrum(page, 3);
  await page.keyboard.down("Shift");
  await page.mouse.click(canvas.x + sp3![0], canvas.y + sp3![1]);
  await page.keyboard.up("Shift");
  await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 2, undefined, { timeout: 5_000 });
  const two = await page.evaluate(() => window.lcmsState.ms2Sel);
  expect(two[0]).toBe(1);
  expect(two).toEqual([1, 3]); // ground point under the cursor = exact pick
  await expect(page.locator(".ms2-sub")).toContainText(/overlay|merged/);
  // Shift+click the same spot again: toggle the second one back out
  await page.keyboard.down("Shift");
  await page.mouse.click(canvas.x + sp3![0], canvas.y + sp3![1]);
  await page.keyboard.up("Shift");
  await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 1, undefined, { timeout: 5_000 });
  await restoreView(page, home); // the box and the empty-spot click below use the opening view

  // --- [ and ] step the selection (single selection only)
  await page.evaluate(() => window.lcmsSelectSpectrum(1));
  await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 1, undefined, { timeout: 5_000 });
  await page.keyboard.press("]");
  await page.waitForFunction(() => window.lcmsState.ms2Sel[0] !== 1, undefined, { timeout: 5_000 });
  const stepped = await page.evaluate(() => window.lcmsState.ms2Sel);
  expect(stepped).toHaveLength(1);
  expect(stepped[0]).toBe(2); // DDA steps to the next index
  await page.keyboard.press("[");
  await page.waitForFunction(() => window.lcmsState.ms2Sel[0] === 1, undefined, { timeout: 5_000 });

  // --- Shift+drag box over a region selects many spectra (cap 500)
  await page.keyboard.down("Shift");
  await page.mouse.move(canvas.x + canvas.width * 0.2, canvas.y + canvas.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.8, { steps: 10 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.waitForFunction(() => window.lcmsState.ms2Sel.length >= 2, undefined, { timeout: 5_000 });
  const boxSel = await page.evaluate(() => window.lcmsState.ms2Sel.length);
  expect(boxSel).toBeLessThanOrEqual(500);

  // --- double-click retargets the view and must not change the selection
  const before = await page.evaluate(() => [...window.lcmsState.ms2Sel]);
  const dbl = await page.evaluate(() => {
    const ix = window.lcmsMs2Index()!;
    return window.lcmsProject(ix.precursorMz[4], ix.rt[4], 0);
  });
  if (dbl) await page.mouse.dblclick(canvas.x + dbl[0], canvas.y + dbl[1]);
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => [...window.lcmsState.ms2Sel])).toEqual(before);
  await restoreView(page, home); // a double-click also zooms in; the empty spot below is found file-wide

  // --- click where no MS2 spectrum is in reach clears the selection.
  // Find an empty spot on the ground: the grid point whose weighted distance
  // to every precursor is >= 1 (the nearest-spectrum reach threshold).
  const empty = await page.evaluate(() => {
    const m = window.lcmsState.file!.meta;
    const ix = window.lcmsMs2Index()!;
    const rtReach = Math.max(3, 0.03 * (m.rt_max - m.rt_min));
    const mzReach = Math.max(0.02, 0.03 * (m.mz_max - m.mz_min));
    let best: [number, number] | null = null;
    let bestScore = 0;
    for (let a = 0; a <= 40; a++) {
      for (let b = 0; b <= 40; b++) {
        const mz = m.mz_min + ((m.mz_max - m.mz_min) * a) / 40;
        const rt = m.rt_min + ((m.rt_max - m.rt_min) * b) / 40;
        let min = Infinity;
        for (let i = 0; i < ix.precursorMz.length; i++) {
          const d = ((rt - ix.rt[i]) / rtReach) ** 2 + ((mz - ix.precursorMz[i]) / mzReach) ** 2;
          if (d < min) min = d;
        }
        if (min > bestScore) {
          bestScore = min;
          best = [mz, rt];
        }
      }
    }
    return bestScore >= 1 && best ? window.lcmsProject(best[0], best[1], 0) : null;
  });
  expect(empty).not.toBeNull(); // the fixture must have a spot no MS2 reaches
  await page.mouse.click(canvas.x + empty![0], canvas.y + empty![1]);
  await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 0, undefined, { timeout: 5_000 });
});

// Touch screens: a tap is a click (it used to be swallowed by the touch drag
// path, so the spectrum pane never opened on mobile - user, 2026-11-21).
test.describe("touch input", () => {
  test.use({ hasTouch: true });
  test("tap selects a spectrum and opens the pane (small_ms2.lcms)", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/?url=/fixtures/small_ms2.lcms");
    await page.waitForFunction(() => window.lcmsMs2Index() !== null, undefined, { timeout: 60_000 });
    const q = await zoomToSpectrum(page, 2);
    const r = (await page.locator("#gl").boundingBox())!;
    await page.touchscreen.tap(r.x + q[0], r.y + q[1]);
    await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 1, undefined, { timeout: 5_000 });
    await expect(page.locator("#ms2pane.on")).toHaveCount(1, { timeout: 10_000 });
  });
});
