// V6 (PLAN_MS2_VIEW): identifications placed by spectrum ID; a label click selects.
import { expect, test } from "@playwright/test";

test("mzid without RT places by spectrum ID; clicking a label selects the spectrum", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/?url=/fixtures/small_ms2.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => window.lcmsMs2Index() !== null, undefined, { timeout: 10_000 });
  await page.waitForFunction(() => window.lcmsMs2Ids().length >= 3, undefined, { timeout: 10_000 });
  await page.evaluate(() => {
    window.lcmsState.detail = 1; // label clicks fly in: keep tiles coarse (headless GL is slow)
  });

  // three real native IDs from the file, plus their precursor m/z for the mz
  const specs = await page.evaluate(() => {
    const ix = window.lcmsMs2Index()!;
    const entries = window.lcmsMs2Ids();
    // SIDS may list MS1 spectra too; keep only entries that are MS2 records
    const all = entries
      .map(([specIdx, id]) => {
        const row = Array.from(ix.spectrumIndex).findIndex((v) => v === specIdx);
        return { id, row, mz: Number.isFinite(ix.precursorMz[row]) ? ix.precursorMz[row] : 0 };
      })
      .filter((r) => r.row >= 0);
    // spread the picks across the file so their labels do not overlap
    const rows = [0, Math.floor(all.length / 3), Math.floor((2 * all.length) / 3)].map((i) => all[i]);
    const scanNum = /scan=(\d+)$/.exec(rows[2].id)?.[1];
    return { rows: rows.map((r) => ({ ...r, rt: ix.rt[r.row] })), bareId: `scan=${scanNum}` };
  });
  expect(specs.rows).toHaveLength(3);
  expect(specs.rows[0].row).toBeGreaterThanOrEqual(0);

  const peptides = ["AAAAAAK", "BBBBBBBK", "CCCCCCCCR", "DDDDDDDDK"];
  // the bare-scan result gets an offset m/z (kept as given) so its label is clickable
  const mz = [specs.rows[0].mz, specs.rows[1].mz, specs.rows[2].mz, specs.rows[2].mz + 20];
  const ids = [specs.rows[0].id, specs.rows[1].id, specs.rows[2].id, specs.bareId];
  const sirs = ids
    .map(
      (id, i) => `  <SpectrumIdentificationResult id="R${i}" spectrumID="${id}" spectraData_ref="SD1">
   <SpectrumIdentificationItem id="I${i}" rank="1" passThreshold="true" experimentalMassToCharge="${mz[i]}" peptide_ref="PEP_${i}">
    <PeptideEvidenceRef peptideEvidence_ref="PE_${i}"/>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>`,
    )
    .join("\n");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<MzIdentML id="t" version="1.1.0">
 <SequenceCollection>
${peptides.map((p, i) => `  <Peptide id="PEP_${i}"><PeptideSequence>${p}</PeptideSequence></Peptide>`).join("\n")}
  <DBSequence id="DB1" accession="sp|P0|X" searchDatabase_ref="SDB1"/>
${peptides.map((_, i) => `  <PeptideEvidence id="PE_${i}" peptide_ref="PEP_${i}" dBSequence_ref="DB1" isDecoy="false"/>`).join("\n")}
 </SequenceCollection>
 <DataCollection><AnalysisData><SpectrumIdentificationList id="SIL">
${sirs}
 </SpectrumIdentificationList></AnalysisData>
 <AnalysisCollection/>
 <Run><SpectrumIdentificationSection/>
  <DataFile location="x" id="DF1"/>
  <SpectraData id="SD1" name="small_dda.mzML">
   <FileRef location="small_dda.mzML"/>
   <SpectrumFileFormatParam cvParamRef="MS:1000566"/>
  </SpectraData>
 </Run></DataCollection>
</MzIdentML>`;

  await page.setInputFiles("#annotation-input", {
    name: "results.mzid",
    mimeType: "application/xml",
    buffer: Buffer.from(xml, "utf8"),
  });
  await expect(page.locator(".ann-label")).toHaveCount(4, { timeout: 15_000 });
  for (const p of peptides) await expect(page.locator(`.ann-label:has-text("${p}")`)).toBeVisible();

  // banner reports the placement
  await expect(page.locator("#banner")).toContainText("Annotations: 4", { timeout: 5_000 });

  // clicking a label flies to it AND selects its spectrum (1.1 item 6)
  await page.click(`.ann-label:has-text("BBBBBBBK")`);
  await page.waitForFunction(() => window.lcmsState.ms2Sel.length === 1, undefined, { timeout: 5_000 });
  const sel = await page.evaluate(() => window.lcmsState.ms2Sel[0]);
  expect(sel).toBe(specs.rows[1].row);
  await expect(page.locator(".ms2-title")).toContainText(specs.rows[1].id.slice(-10));

  // scan=N fallback: the 4th result (bare scan id, no RT) placed on the same
  // spectrum. Checked through the annotation list: the first click flew into
  // the first spectrum, and a label off-screen cannot be clicked reliably.
  const bare = await page.evaluate(() => {
    const a = window.lcmsState.annotations?.set.list.find((x: Annotation) => x.label === "DDDDDDDDK");
    return a ? [a.rt, a.mz, a.spectrumIndex] : null;
  });
  expect(bare).toEqual([specs.rows[2].rt, specs.rows[2].mz + 20, specs.rows[2].row]);
});
