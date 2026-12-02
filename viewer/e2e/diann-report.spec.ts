// R2 (PLAN_FRAGMENTS 3.10): a DIA-NN report as the annotation source of a DIA .lcms.
// The companion link public/local/20220603_QE1_TB_A3R1_DIA1.tsv points at the one-run
// report DIA1_report.tsv; the second test loads the full 12-run report (2.8 GB, from
// the DIA-NN zip) by hand, which must stream, filter by run and stay under the page's
// memory budget. Both tests are @slow and skip with a reason when the data is missing.
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const LCMS = "20220603_QE1_TB_A3R1_DIA1.lcms";
const lcmsPath = fileURLToPath(new URL(`../public/local/${LCMS}`, import.meta.url));
const companionPath = fileURLToPath(new URL("../public/local/20220603_QE1_TB_A3R1_DIA1.tsv", import.meta.url));
const fullReport = fileURLToPath(new URL("../../testdata/ms2/dia_PXD039578/report.tsv", import.meta.url));
const EXPECTED = 136_395;

test.skip(!existsSync(lcmsPath) || !existsSync(companionPath), "the DIA1 .lcms or its report companion link is missing");

function watchErrors(page: import("@playwright/test").Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

test("the DIA-NN report companion loads on its own", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(600_000);
  const errors = watchErrors(page);
  await page.goto(`/?url=/local/${LCMS}`);
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 300_000 });
  await page.waitForFunction(() => window.lcmsState.annotations !== null, undefined, { timeout: 300_000 });
  const got = await page.evaluate(() => {
    const a = window.lcmsState.annotations;
    return a === null ? null : { n: a.set.list.length, format: a.format, name: a.name };
  });
  expect(got).toEqual({ n: EXPECTED, format: "diann", name: "20220603_QE1_TB_A3R1_DIA1.tsv" });
  expect(errors).toEqual([]);
});

test("the full 12-run report loads by hand: run filtering, other-run count, bounded heap", { tag: "@slow" }, async ({ page }) => {
  test.skip(!existsSync(fullReport), "testdata/ms2/dia_PXD039578/report.tsv (the extracted 2.8 GB report) is missing");
  test.setTimeout(24 * 60_000);
  const errors = watchErrors(page);
  // no companion: this test loads the same run's report by hand, the big one
  await page.addInitScript(() => localStorage.setItem("lcmsworld.settings", JSON.stringify({ autoAnnotations: false })));
  await page.goto(`/?url=/local/${LCMS}`);
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 300_000 });
  // sample the page's JS heap while the worker streams the report
  await page.evaluate(() => {
    const w = window as unknown as { __heap: number[]; __heapTimer: number };
    w.__heap = [];
    w.__heapTimer = setInterval(() => {
      const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      if (m !== undefined) w.__heap.push(m.usedJSHeapSize);
    }, 250);
  });
  const t0 = Date.now();
  await page.setInputFiles("#annotation-input", fullReport);
  await page.waitForFunction(() => window.lcmsState.annotations !== null, undefined, { timeout: 20 * 60_000 });
  const loadS = (Date.now() - t0) / 1000;
  const got = await page.evaluate(() => {
    const w = window as unknown as { __heap: number[]; __heapTimer: number };
    clearInterval(w.__heapTimer);
    const a = window.lcmsState.annotations;
    return {
      n: a === null ? -1 : a.set.list.length,
      name: a?.name ?? "",
      skipped: a?.skipped ?? -1,
      heapMax: Math.max(...w.__heap, 0),
      samples: w.__heap.length,
    };
  });
  const banner = await page.locator("#banner-text").innerText();
  const gib = statSync(fullReport).size / 2 ** 30;
  console.log(
    `report.tsv (${gib.toFixed(2)} GiB): loaded in ${loadS.toFixed(1)} s; ${got.samples} heap samples, ` +
      `peak usedJSHeapSize ${(got.heapMax / 2 ** 20).toFixed(0)} MB (${(got.heapMax / 1e9).toFixed(2)} GB decimal)`,
  );
  console.log(`banner: ${banner}`);
  expect(got.name).toBe("report.tsv");
  expect(got.n).toBe(EXPECTED); // rows kept: exactly this run's, q-filtered
  expect(banner).toContain("from other runs skipped"); // the 11 other runs counted
  expect(got.heapMax).toBeLessThan(1.5e9); // 3.10/Done-when: under 1.5 GB during the load
  expect(errors).toEqual([]);
});
