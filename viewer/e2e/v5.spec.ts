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

test("DDA dots: drawn count == visible index count; zoom in narrows it (small_ms2.lcms)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/?url=/fixtures/small_ms2.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => window.lcmsMs2Index() !== null, undefined, { timeout: 10_000 });
  await page.evaluate(() => {
    window.lcmsState.detail = 1; // coarse tiles only: dots come from the index, not the tiles
  });

  // full view: every stored MS2 (600) is visible and drawn
  await page.waitForFunction(() => window.lcmsMs2Dots() > 0, undefined, { timeout: 5_000 });
  const full = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  expect(full.count).toBe(600);
  expect(full.drawn).toBe(600);
  expect(full.ms).toBeLessThan(2);

  // zoom in hard on a known precursor: the visible count shrinks (still >= 1
  // around the target) and the drawn count tracks it exactly
  await page.evaluate(() => {
    const ix = window.lcmsMs2Index()!;
    window.lcmsState.target = { mz: ix.precursorMz[10], rt: ix.rt[10] };
  });
  await zoomIn(page, 20);
  // the camera eases; wait until a rendered frame agrees with the probe
  await expect
    .poll(() => page.evaluate(() => {
      const p = window.lcmsMs2DotsProbe()!;
      return p.count > 0 && p.count < 600 && p.drawn === p.count;
    }), { timeout: 15_000 })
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
    .poll(() => page.evaluate(() => window.lcmsMs2DotsProbe()!.drawn), { timeout: 5_000 })
    .toBeGreaterThan(0);
});

test("datasetB centroid: 78k MS2, over-cap zoom-out draws nothing and costs < 2 ms", {
  tag: "@slow",
}, async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/?url=/local/datasetB_centroid.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 120_000 });
  await page.waitForFunction(() => window.lcmsMs2Index() !== null, undefined, { timeout: 60_000 });

  // datasetB is DIA: no per-spectrum dots; window lines only appear past the 40 px
  // threshold, so at full zoom-out nothing is drawn at all.
  expect(await page.evaluate(() => window.lcmsState.file!.meta.ms2?.acquisition)).toBe("dia");
  expect(await page.evaluate(() => window.lcmsMs2Index()!.count)).toBeGreaterThan(70_000);

  // fully zoomed out: the count stops at cap+1, no dots, count time < 2 ms
  await page.waitForFunction(() => window.lcmsMs2DotsProbe() !== null, undefined, { timeout: 10_000 });
  const out = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  console.log(`datasetB zoom-out: count=${out.count} drawn=${out.drawn} countMs=${out.ms.toFixed(3)}`);
  expect(out.count).toBeGreaterThan(3000);
  expect(out.drawn).toBe(0);
  expect(out.ms).toBeLessThan(2);

  // zoom in deeply: the count keeps costing < 2 ms, and once windows are wide
  // enough the DIA cycle lines are drawn (> 0)
  let p = out;
  for (let i = 0; i < 6; i++) {
    await zoomIn(page, 8);
    p = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  }
  console.log(`datasetB deep zoom: count=${p.count} drawn=${p.drawn} countMs=${p.ms.toFixed(3)} region=${JSON.stringify(p.region)}`);
  expect(p.ms).toBeLessThan(2);
  await expect
    .poll(() => page.evaluate(() => window.lcmsMs2DotsProbe()!.drawn), { timeout: 10_000 })
    .toBeGreaterThan(0);
});
