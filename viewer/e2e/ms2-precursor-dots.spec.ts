// V5 (PLAN_MS2_VIEW): precursor dots on the ground and the 3000-cap rule.
import { expect, test } from "@playwright/test";

// wheel zoom over the canvas (same path as lcmsZoomProbe)
async function zoomIn(page: import("@playwright/test").Page, notches: number): Promise<void> {
  for (let i = 0; i < notches; i++) {
    await page.evaluate(() => {
      const el = document.querySelector<HTMLCanvasElement>("#gl")!;
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -100,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await page.waitForTimeout(80);
  }
}

test("DDA dots: thinned by screen spacing (drawn <= visible); zoom in narrows the visible set (small_ms2.lcms)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/?url=/fixtures/small_ms2.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => window.lcmsMs2Index() !== null, undefined, { timeout: 10_000 });
  await page.evaluate(() => {
    window.lcmsState.detail = 1; // coarse tiles only: dots come from the index, not the tiles
  });
  // dots default to off; the View menu check turns them on
  await page.evaluate(() => window.lcmsSaveSettings({ ms2Dots: true }));

  // full view: every stored MS2 (600) is visible; crosses closer than 12 px
  // are thinned (the synthetic precursors sit on a few m/z values)
  await page.waitForFunction(() => window.lcmsMs2Dots() > 0, undefined, { timeout: 30_000 });
  const full = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  expect(full.count).toBe(600);
  expect(full.drawn).toBeGreaterThan(0);
  expect(full.drawn).toBeLessThanOrEqual(600);
  expect(full.ms).toBeLessThan(2);

  // zoom in hard on a known precursor: the visible count shrinks (still >= 1
  // around the target) and the drawn count tracks it exactly
  await page.evaluate(() => {
    const ix = window.lcmsMs2Index()!;
    window.lcmsState.target = { mz: ix.precursorMz[10], rt: ix.rt[10] };
  });
  await zoomIn(page, 20);
  // markers come back only once the view is still; headless frames are ~1 s, so
  // finish the wheel-zoom ease-out instead of waiting for it
  await page.evaluate(() => {
    const c = window.lcmsState.camera;
    c.distance = c.distanceTarget;
  });
  // wait until a rendered frame agrees with the probe
  await expect
    .poll(() => page.evaluate(() => {
      const p = window.lcmsMs2DotsProbe()!;
      return p.count > 0 && p.count < 600 && p.drawn > 0 && p.drawn <= p.count;
    }), { timeout: 60_000 })  // markers return once the view is still (slow headless frames)
    .toBe(true);
  const z = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  expect(z.ms).toBeLessThan(2);

  // the setting (the View menu check writes it) turns the dots off
  await page.evaluate(() => window.lcmsSaveSettings({ ms2Dots: false }));
  await expect
    .poll(() => page.evaluate(() => window.lcmsMs2DotsProbe()!.drawn), { timeout: 5_000 })
    .toBe(0);
  await page.evaluate(() => window.lcmsSaveSettings({ ms2Dots: true }));
  await expect
    .poll(() => page.evaluate(() => window.lcmsMs2DotsProbe()!.drawn), { timeout: 30_000 })
    .toBeGreaterThan(0);
});

test("datasetB centroid: 78k DDA precursors are thinned, never cut off; thinning < 20 ms", {
  tag: "@slow",
}, async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/?url=/local/datasetB_centroid.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 120_000 });
  await page.waitForFunction(() => window.lcmsMs2Index() !== null, undefined, { timeout: 60_000 });
  // datasetB is DDA (fixed 2026-11-18: the repeat-only DIA rule misread it)
  expect(await page.evaluate(() => window.lcmsState.file!.meta.ms2?.acquisition)).toBe("dda");
  expect(await page.evaluate(() => window.lcmsMs2Index()!.count)).toBeGreaterThan(70_000);
  // dots default to off; this test needs them on
  await page.evaluate(() => window.lcmsSaveSettings({ ms2Dots: true }));
  // fully zoomed out: many visible precursors, a thinned set is drawn
  await expect
    .poll(() => page.evaluate(() => window.lcmsMs2DotsProbe()?.drawn ?? 0), { timeout: 60_000 })
    .toBeGreaterThan(0);
  const out = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  // a second frame at the same view reuses the cache; nudge the view so thinning reruns
  await zoomIn(page, 1);
  await page.waitForTimeout(500);
  const out2 = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  console.log(`datasetB zoom-out: visible>=${out.count} drawn=${out.drawn} treeMs=${out.treeMs.toFixed(2)} thinMs=${out.thinMs.toFixed(2)} then ${out2.thinMs.toFixed(2)}`);
  expect(out2.thinMs).toBeLessThan(20);
  expect(out.count).toBeGreaterThan(3000);
  expect(out.drawn).toBeLessThan(out.count);
  expect(out.drawn).toBeLessThanOrEqual(300);
  // zoom in: still drawn, still cheap
  for (let i = 0; i < 6; i++) await zoomIn(page, 8);
  const p = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  const stats = await page.evaluate(() => window.lcmsStats());
  console.log(`datasetB deep zoom: visible=${p.count} drawn=${p.drawn} thinMs=${p.thinMs.toFixed(2)}`);
  console.log(`datasetB tile decode: median=${stats.decodeMedianMs.toFixed(1)} ms samples=${stats.decodeSamples}`);
  expect(p.thinMs).toBeLessThan(20);
});
