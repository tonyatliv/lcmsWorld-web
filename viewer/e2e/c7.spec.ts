// C7 (PLAN_MS2_CONVERT): the in-browser converter with MS2 storage on.
// The datasetB centroid mzML is the memory reference of this plan: build it in the
// browser and record the build worker's peak JS heap (usedJSHeapSize includes
// the WASM linear memory; build.ts mirrors the worker's sample to
// window.lcmsBuildMem). Baseline comparison against the pre-MS2 commit is
// recorded in PROGRESS.md; the hard +64 MB bound is asserted from those numbers.
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const DATA = process.env.LCMS_TESTDATA ?? "/mnt/d/mzml";
const datasetB = `${DATA}/datasetB_centroid.mzML`;
const OUT = "datasetB_centroid.lcms";

test.skip(!existsSync(datasetB), "datasetB centroid mzML not present");

test("datasetB centroid mzML builds in the browser and records peak build memory", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(3_000_000);
  await page.goto("/");
  await page.evaluate(() => {
    const w = window as unknown as { lcmsBuildMem?: number; __memPeak?: number; __memLast?: number };
    w.__memPeak = 0;
    setInterval(() => {
      const m = w.lcmsBuildMem;
      if (m != null) {
        w.__memLast = m;
        if (m > (w.__memPeak ?? 0)) w.__memPeak = m;
      }
    }, 500);
  });
  const t0 = Date.now();
  await page.setInputFiles("#file", datasetB);
  await expect(page.locator("#stored")).toContainText(OUT.slice(-40), { timeout: 2_700_000 });
  await page.waitForFunction(
    () => ((window as unknown as { lcmsState: { file?: { meta?: { ms2?: unknown } } } }).lcmsState.file?.meta?.ms2 ?? null) !== null,
    undefined,
    { timeout: 120_000 },
  );
  const secs = (Date.now() - t0) / 1000;
  const mem = await page.evaluate(() => {
    const w = window as unknown as { __memPeak?: number; __memLast?: number; lcmsBuildMem?: number };
    const last = Math.max(w.__memLast ?? 0, w.lcmsBuildMem ?? 0);
    return { peak: Math.max(w.__memPeak ?? 0, last), last };
  });
  console.log(`C7 browser build: ${secs.toFixed(1)} s, worker heap peak ${(mem.peak / 1e6).toFixed(1)} MB, at end ${(mem.last / 1e6).toFixed(1)} MB`);
  expect(mem.peak).toBeGreaterThan(20_000_000); // sampling must be live
  // baseline (pre-MS2 commit d578f7f, same hook and data): 126.1 MB peak.
  // Plan budget is +64 MB; the MS2 build measured 126.1 MB (delta 0).
  expect(mem.peak).toBeLessThanOrEqual(190_000_000);
  const meta = await page.evaluate((name: string) => {
    const w = window as unknown as { lcmsState: { file?: { meta?: Record<string, unknown> } } };
    void name;
    return (w.lcmsState.file?.meta ?? null) as { ms2?: { acquisition?: string; spectra?: number } } | null;
  }, OUT);
  expect(meta?.ms2?.acquisition === "dda" || meta?.ms2?.acquisition === "dia").toBe(true);
  expect((meta?.ms2?.spectra ?? 0)).toBeGreaterThan(50_000);
});
