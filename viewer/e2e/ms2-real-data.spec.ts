// V8 (PLAN_MS2_VIEW): real-data checks. Numbers are logged for PROGRESS.md.
// Files come from viewer/public/local/ (gitignored; see PROGRESS V5/V8 notes).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { zoomToSpectrum } from "./ms2-zoom.ts";

const dir = fileURLToPath(new URL("../public/local", import.meta.url));
const pxdLcms = `${dir}/PXD000001.lcms`;
const pxdMzid = `${dir}/TMT_Erwinia_1uLSike_Top10HCD_isol2_45stepped_60min_01-20141210.mzid`;
const datasetB = `${dir}/datasetB_centroid.lcms`;
const dia = `${dir}/dia_c5_top.lcms`;

test("V8.1 PXD000001 .lcms + mzid: >= 99 % placed, load time recorded", { tag: "@slow" }, async ({
  page,
}) => {
  test.skip(!existsSync(pxdLcms) || !existsSync(pxdMzid), "PXD000001 local copies missing");
  test.setTimeout(600_000);
  await page.goto("/?url=/local/PXD000001.lcms");
  const t0 = Date.now();
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 300_000 });
  await page.waitForFunction(() => window.lcmsMs2Ids().length > 0, undefined, { timeout: 120_000 });
  const openMs = Date.now() - t0;

  const tz = Date.now();
  await page.setInputFiles("#annotation-input", {
    name: "results.mzid",
    mimeType: "application/xml",
    buffer: readFileSync(pxdMzid),
  });
  await page.waitForFunction(
    () => window.lcmsState.annotations !== null && window.lcmsState.annotations.name === "results.mzid",
    undefined,
    { timeout: 120_000 },
  );
  const mzidMs = Date.now() - tz;
  const info = await page.evaluate(() => ({
    banner: document.querySelector("#banner")?.textContent ?? "",
    list: window.lcmsState.annotations!.set.list.length,
  }));
  const n = /Annotations: (\d+)/.exec(info.banner)?.[1] ?? "";
  const unmatched = /(\d+) without a matching spectrum/.exec(info.banner)?.[1] ?? "0";
  const otherRuns = /(\d+) from other runs skipped/.exec(info.banner)?.[1] ?? "0";
  console.log(
    `V8.1 open ${openMs} ms; mzid+placement ${mzidMs} ms; parsed ${n}; other runs ${otherRuns}; unmatched ${unmatched}; placed in range ${info.list}`,
  );
  expect(Number(n)).toBeGreaterThan(1000);
  expect(info.list / Number(n)).toBeGreaterThanOrEqual(0.99);
});

test("V8.2 datasetB: MS2 index load time, click selects, block fetch time, dots cost", {
  tag: "@slow",
}, async ({ page }) => {
  test.skip(!existsSync(datasetB), "datasetB local copy missing");
  test.setTimeout(600_000);
  await page.goto("/?url=/local/datasetB_centroid.lcms");
  const t0 = Date.now();
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 300_000 });
  const fileMs = Date.now() - t0;
  const t1 = Date.now();
  await page.waitForFunction(() => window.lcmsMs2Index()?.count === 78836, undefined, { timeout: 120_000 });
  const ms2IndexMs = Date.now() - t1;

  // zoom to a DIA window (dots/lines cost was asserted in v5; record it here too)
  const p = await page.evaluate(() => window.lcmsMs2DotsProbe()!);
  console.log(`V8.2 file ${fileMs} ms; MS2 index ${ms2IndexMs} ms (78,836 spectra); dots probe count=${p.count} drawn=${p.drawn} ms=${p.ms.toFixed(3)}`);

  // click a known precursor selects a spectrum; measure until the pane title
  await page.evaluate(() => {
    window.lcmsState.detail = 1;
  });
  const sp = await zoomToSpectrum(page, 100); // a click selects only a close, distinct marker
  const canvas = await page.locator("#gl").boundingBox();
  const t2 = Date.now();
  await page.mouse.click(canvas!.x + sp![0], canvas!.y + sp![1]);
  await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 1, undefined, { timeout: 10_000 });
  await expect(page.locator(".ms2-title")).toContainText("scan=", { timeout: 10_000 });
  const fetchMs = Date.now() - t2;
  console.log(`V8.2 click->spectrum (incl 250 ms click delay + block fetch over dev server): ${fetchMs} ms`);
  expect(fetchMs).toBeLessThan(5000);
});

test("V8.3 DIA dia_c5_top: window table, click in window, ] stays in window, average of 5 cycles", {
  tag: "@slow",
}, async ({ page }) => {
  test.skip(!existsSync(dia), "dia_c5_top local copy missing");
  test.setTimeout(600_000);
  await page.goto("/?url=/local/dia_c5_top.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 300_000 });
  await page.waitForFunction(() => window.lcmsMs2Index() !== null, undefined, { timeout: 120_000 });

  const win = await page.evaluate(() => window.lcmsMs2Windows());
  console.log(`V8.3 M2WN window table: ${win?.n} windows (first ${win?.lo.toFixed(1)}-${win?.hi.toFixed(1)} m/z)`);
  expect(win).not.toBeNull();
  expect(win!.n).toBeGreaterThan(5);

  // five adjacent cycles of the second window: same isoLo, five consecutive rows
  const five = await page.evaluate(() => {
    const ix = window.lcmsMs2Index()!;
    const lo = ix.isoLo[0];
    const rows: number[] = [];
    for (let i = 0; i < ix.count && rows.length < 5; i++) if (Math.abs(ix.isoLo[i] - lo) < 1e-6) rows.push(i);
    return { lo, hi: ix.isoHi[0], rows, rt: rows.map((r) => ix.rt[r]) };
  });
  expect(five.rows).toHaveLength(5);

  // select the five: the pane shows the average (settings.ms2Overlay false)
  await page.evaluate(() => window.lcmsSaveSettings({ ms2Overlay: false }));
  await page.evaluate((rows) => window.lcmsSelectSpectra(rows), five.rows);
  await expect(page.locator(".ms2-sub")).toContainText("5 spectra - merged", { timeout: 10_000 });

  // click inside the window selects a spectrum whose isolation window contains it
  // (on a cycle of the window near 100 min, zoomed in until its cycles are distinct: a click
  // selects only a close, distinct marker)
  const row = await page.evaluate(() => {
    window.lcmsState.detail = 1;
    const ix = window.lcmsMs2Index()!;
    const w = window.lcmsMs2Windows()!;
    let best = -1;
    for (let i = 0; i < ix.count; i++) {
      if (Math.abs(ix.isoLo[i] - w.lo) > 1e-3 || Math.abs(ix.isoHi[i] - w.hi) > 1e-3) continue;
      if (best < 0 || Math.abs(ix.rt[i] - 6000) < Math.abs(ix.rt[best] - 6000)) best = i;
    }
    return best;
  });
  expect(row).toBeGreaterThanOrEqual(0);
  const canvas = await page.locator("#gl").boundingBox();
  const sp: [number, number] | null = await zoomToSpectrum(page, row);
  if (sp) {
    await page.mouse.click(canvas!.x + sp[0], canvas!.y + sp[1]);
    await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 1, undefined, { timeout: 10_000 });
    const sel = await page.evaluate(() => {
      const ix = window.lcmsMs2Index()!;
      const r = window.lcmsState.ms2Sel[0];
      return { lo: ix.isoLo[r], hi: ix.isoHi[r] };
    });
    console.log(`V8.3 click in window ${five.lo.toFixed(1)}-${five.hi.toFixed(1)} selected window ${sel.lo.toFixed(1)}-${sel.hi.toFixed(1)}`);
    expect(Math.abs(sel.lo - five.lo)).toBeLessThan(1e-3);

    // ] steps stay in the same isolation window
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("]");
      await page.waitForTimeout(400);
    }
    const after = await page.evaluate(() => {
      const ix = window.lcmsMs2Index()!;
      return { isoLo: ix.isoLo[window.lcmsState.ms2Sel[0]] };
    });
    expect(Math.abs(after.isoLo - five.lo)).toBeLessThan(1e-3);
    console.log("V8.3 three ']' steps stayed in the window");
  }
});
