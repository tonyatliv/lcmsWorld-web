// R5 (PLAN_FRAGMENTS): regenerate the fragment-labels e2e fixture.
// Writes public/fixtures/frag_demo.mzML and frag_demo.mzid, and frag_demo.json
// (what the viewer is expected to show: matched ions, label texts, the domain).
// The .lcms is built from the mzML by the CLI afterwards:
//   (cd .. && cargo run -q -p lcms-cli -- build viewer/public/fixtures/frag_demo.mzML)
// Run from the viewer folder:
//   node scripts/make-frag-fixture.ts
import fs from "node:fs";
import path from "node:path";
import { zlibSync } from "fflate";
import { fragmentIons, matchIons } from "../src/annotations/fragments.ts";
import { precursorMz } from "../src/annotations/masses.ts";

const OUT = path.join("public", "fixtures");
const TOL = { unit: "ppm", value: 20 } as const;

interface Demo {
  seq: string;
  charge: number;
  scan: number;
  parentScan: number;
  rtMin: number;
  /** false = the mzid does not claim this spectrum (for the 3.9 amendment e2e) */
  identified: boolean;
}

// a real DDA cycle: an MS1 at the MS2's time, so the file's time range covers it
const DEMOS: Demo[] = [
  { seq: "PEPTIDEK", charge: 2, scan: 3, parentScan: 2, rtMin: 0.55, identified: true },
  { seq: "PEPTIDELK", charge: 3, scan: 5, parentScan: 4, rtMin: 0.6, identified: true },
  { seq: "PEPTIDEK", charge: 2, scan: 7, parentScan: 6, rtMin: 0.65, identified: true },
  { seq: "PEPTIDEK", charge: 2, scan: 9, parentScan: 8, rtMin: 0.7, identified: false },
];

/** zlib-compressed (MS:1000574) float64-LE base64, wrapped at 76 characters */
function binary(values: number[]): string {
  const buf = new ArrayBuffer(values.length * 8);
  const view = new DataView(buf);
  values.forEach((v, i) => view.setFloat64(i * 8, v, true));
  const zipped = zlibSync(new Uint8Array(buf));
  const b64 = Buffer.from(zipped).toString("base64");
  return b64.replace(/(.{76})/g, "$1\n");
}

function label(text: string, mz: number, peak: number): { text: string; mz: number; peak: number } {
  return { text, mz, peak };
}

interface SpectrumResult {
  scan: number;
  seq: string;
  charge: number;
  precursor: number;
  /** peaks as written, ascending */
  mz: number[];
  total: number;
  matched: number;
  labels: { text: string; mz: number; peak: number }[];
  /** peaks no ion explains */
  noise: number[];
}

function spectrumXml(index: number, scan: number, ms2: boolean, rtMin: number, mz: number[], inten: number[], d?: Demo, parentScan?: number): string {
  const head = `<spectrum index="${index}" id="controllerType=0 controllerNumber=1 scan=${scan}">
<cvParam accession="MS:1000511" name="ms level" value="${ms2 ? 2 : 1}"/>
<cvParam accession="${ms2 ? "MS:1000127" : "MS:1000128"}"/>`;
  const search = ms2 ? `<searchList count="1"><spectrumRef spectrumID="controllerType=0 controllerNumber=1 scan=${parentScan}"/></searchList>` : "";
  const scanList = `<scanList count="1"><scan><cvParam accession="MS:1000016" name="scan start time" value="${rtMin}" unitAccession="UO:0000031"/>${search}</scan></scanList>`;
  let precursors = "";
  if (d !== undefined) {
    precursors =
      `<precursorList count="1"><precursor><activation><cvParam accession="MS:1000045" name="collision energy" value="30"/></activation>` +
      `<isolationWindow><cvParam accession="MS:1000827" name="isolation window target m/z" value="${d ? precursorMz(d.seq, [], d.charge) : 0}"/>` +
      `<cvParam accession="MS:1000828" name="isolation window lower offset" value="1"/><cvParam accession="MS:1000829" name="isolation window upper offset" value="1"/></isolationWindow>` +
      `<selectedIonList count="1"><selectedIon><cvParam accession="MS:1000744" name="selected ion m/z" value="${d ? precursorMz(d.seq, [], d.charge) : 0}"/>` +
      `<cvParam accession="MS:1000041" name="charge state" value="${d.charge}"/></selectedIon></selectedIonList></precursor></precursorList>`;
  }
  const binaries =
    `<binaryDataArrayList count="2">
<binaryDataArray><cvParam accession="MS:1000514"/><cvParam accession="MS:1000523"/><cvParam accession="MS:1000574"/>
<binary>${binary(mz)}</binary></binaryDataArray>
<binaryDataArray><cvParam accession="MS:1000515"/><cvParam accession="MS:1000523"/><cvParam accession="MS:1000574"/>
<binary>${binary(inten)}</binary></binaryDataArray>
</binaryDataArrayList>`;
  return `${head}\n${scanList}\n${precursors}${binaries}\n</spectrum>`;
}

const spectra: string[] = [];
const results: SpectrumResult[] = [];

// a wide MS1 survey so both MS2 precursors lie inside the file's m/z range
const ms1Mz: number[] = [];
const ms1Inten: number[] = [];
for (let i = 0; i < 161; i++) {
  ms1Mz.push(300 + i * 5);
  ms1Inten.push(1000 + i);
}
spectra.push(spectrumXml(0, 1, false, 0.5, ms1Mz, ms1Inten));

for (let k = 0; k < DEMOS.length; k++) {
  const d = DEMOS[k];
  // the DDA cycle's MS1 at the MS2's time: without one, the MS2 would fall
  // outside the file's time range (the range comes from the MS1 scans)
  spectra.push(spectrumXml(1 + 2 * k, d.parentScan, false, d.rtMin, ms1Mz, ms1Inten));
  const precursor = precursorMz(d.seq, [], d.charge);
  const ions = fragmentIons(d.seq, [], d.charge, true);
  // three peaks no ion explains, far (Da) from every ion
  const noise = [precursor - 13.7, precursor + 7.31, precursor + 21.94];
  for (const nm of noise) {
    for (const ion of ions) if (Math.abs(nm - ion.mz) < 0.5) throw new Error(`noise ${nm} too close to an ion of ${d.seq}`);
  }
  const mz = [...ions.map((i) => i.mz), ...noise].sort((a, b) => a - b);
  const inten = mz.map((_, i) => 5000 - i * 7); // strictly descending with ascending m/z
  spectra.push(spectrumXml(2 + 2 * k, d.scan, true, d.rtMin, mz, inten, d, d.parentScan));
  if (!d.identified) continue; // the spectrum exists but no identification claims it
  const matches = matchIons(ions, { mz: Float64Array.from(mz), intensity: Float32Array.from(inten), centroid: true }, TOL);
  results.push({
    scan: d.scan,
    seq: d.seq,
    charge: d.charge,
    precursor,
    mz,
    total: ions.length,
    matched: matches.length,
    labels: matches.map((m) => {
      const t = `${m.ion.type}${m.ion.pos}${m.ion.charge > 1 ? ` ${m.ion.charge}+` : ""}`;
      return label(t, m.ion.mz, m.peak);
    }),
    noise,
  });
  if (matches.length !== new Set(matches.map((m) => m.peak)).size) throw new Error("two ions matched one peak");
}

const mzml = `<?xml version="1.0" encoding="UTF-8"?>
<mzML xmlns="http://psi.hupo.org/ms/mzml">
<run id="frag_demo" startTime="1970-01-01T00:00:00">
<spectrumList count="${spectra.length}" spectrumRef="true">
${spectra.join("\n")}
</spectrumList>
</run>
</mzML>
`;

const sirs = results
  .map(
    (r, i) =>
      `  <SpectrumIdentificationResult id="R${i}" spectrumID="controllerType=0 controllerNumber=1 scan=${r.scan}" spectraData_ref="SD1">
   <SpectrumIdentificationItem id="I${i}" rank="1" passThreshold="true" chargeState="${r.charge}" experimentalMassToCharge="${r.precursor.toFixed(6)}" peptide_ref="PEP_${i}">
    <PeptideEvidenceRef peptideEvidence_ref="PE_${i}"/>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>`,
  )
  .join("\n");
const mzid = `<?xml version="1.0" encoding="UTF-8"?>
<MzIdentML id="t" version="1.1.0">
 <SequenceCollection>
${results.map((r, i) => `  <Peptide id="PEP_${i}"><PeptideSequence>${r.seq}</PeptideSequence></Peptide>`).join("\n")}
  <DBSequence id="DB1" accession="sp|P0|X" searchDatabase_ref="SDB1"/>
${results.map((_, i) => `  <PeptideEvidence id="PE_${i}" peptide_ref="PEP_${i}" dBSequence_ref="DB1" isDecoy="false"/>`).join("\n")}
 </SequenceCollection>
 <DataCollection><AnalysisData><SpectrumIdentificationList id="SIL">
${sirs}
 </SpectrumIdentificationList></AnalysisData>
 <AnalysisCollection/>
 <Run><SpectrumIdentificationSection/>
  <DataFile location="x" id="DF1"/>
  <SpectraData id="SD1" name="frag_demo.mzML">
   <FileRef location="frag_demo.mzML"/>
   <SpectrumFileFormatParam cvParamRef="MS:1000566"/>
  </SpectraData>
 </Run></DataCollection>
</MzIdentML>
`;

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "frag_demo.mzML"), mzml);
fs.writeFileSync(path.join(OUT, "frag_demo.mzid"), mzid);
fs.writeFileSync(
  path.join(OUT, "frag_demo.json"),
  JSON.stringify(
    results.map((r) => ({ ...r, lo: r.mz[0], hi: r.mz[r.mz.length - 1] })),
    null,
    1,
  ) + "\n",
);
for (const r of results) console.log(`scan=${r.scan} ${r.seq}/${r.charge}: ${r.matched} of ${r.total} ions matched, ${r.mz.length} peaks`);
console.log("now build:  (cd .. && cargo run -q -p lcms-cli -- build viewer/public/fixtures/frag_demo.mzML)");
