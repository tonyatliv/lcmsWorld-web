// R2 (PLAN_FRAGMENTS, Done when): load a DIA-NN report the same way the parse worker
// does (streaming, run selection, q-value filters) and compare it row by row with the
// reference conversion of the same report. Run from the viewer folder:
//   node scripts/check-diann.ts [report.tsv] [reference.tsv] [run stem]
// Defaults: testdata/ms2/dia_PXD039578/DIA1_report.tsv and DIA1_annotations.tsv, run
// stem 20220603_QE1_TB_A3R1_DIA1. Compares count, label, charge, RT, score and m/z,
// and records the largest m/z difference (the reference is written with 5 decimals,
// so agreement is to 5e-6, well inside the plan's 0.0001).
import fs from "node:fs";
import { Readable } from "node:stream";
import { readAnnotationByteStream } from "../src/annotations/diann.ts";
import { runStem } from "../src/annotations/place.ts";

const here = "../testdata/ms2/dia_PXD039578";
const reportPath = process.argv[2] ?? `${here}/DIA1_report.tsv`;
const refPath = process.argv[3] ?? `${here}/DIA1_annotations.tsv`;
const stem = process.argv[4] ?? runStem("20220603_QE1_TB_A3R1_DIA1.raw");

if (!fs.existsSync(reportPath) || !fs.existsSync(refPath)) {
  console.log(`missing data: ${reportPath} / ${refPath}, not checked`);
  process.exit(2);
}

const bytes = fs.statSync(reportPath).size;
const stream = Readable.toWeb(fs.createReadStream(reportPath)) as unknown as ReadableStream<Uint8Array>;
const t0 = Date.now();
let lastProgress = 0;
const out = await readAnnotationByteStream(stream, {
  runStem: stem,
  bytesTotal: bytes,
  onProgress: (p) => {
    if (p.bytesDone - lastProgress >= 1e9) {
      lastProgress = p.bytesDone;
      console.log(p.message);
    }
  },
});
if (out.kind !== "diann") {
  console.log(`${reportPath}: not recognised as a DIA-NN report`);
  process.exit(1);
}
const r = out.result;
console.log(
  `${reportPath}: ${bytes} bytes read in ${((Date.now() - t0) / 1000).toFixed(1)} s; ` +
    `annotations ${r.annotations.length}; skipped ${r.skipped}; other runs ${r.otherRuns ?? 0}; warnings: ${r.warnings.join("; ") || "none"}`,
);

// the reference: modified sequence (with /charge), m/z (5 decimals), rt (min), charge, score, protein
const ref = fs.readFileSync(refPath, "utf8").split("\n");
const refRows = ref.filter((l) => l !== "").slice(1);
console.log(`${refPath}: ${refRows.length} rows`);
if (refRows.length !== r.annotations.length) console.log(`COUNT MISMATCH: viewer ${r.annotations.length}, reference ${refRows.length}`);

let maxDmz = 0;
let maxDmzRow = -1;
let bad = 0;
const n = Math.min(refRows.length, r.annotations.length);
for (let i = 0; i < n; i++) {
  const [label, mzS, rtS, zS, scoreS] = refRows[i].split("\t");
  const a = r.annotations[i];
  const dmz = Math.abs(a.mz - Number(mzS));
  if (dmz > maxDmz) {
    maxDmz = dmz;
    maxDmzRow = i;
  }
  const wrong =
    a.label + "/" + a.charge !== label ||
    a.charge !== Number(zS) ||
    Math.abs(a.rt / 60 - Number(rtS)) > 1e-9 * 60 ||
    Math.abs((a.score ?? NaN) - Number(scoreS)) > 1e-12;
  if (wrong && bad < 5) console.log(`row ${i + 2}: viewer ${a.label}/${a.charge} ${a.mz} rt ${a.rt / 60} score ${a.score} vs reference ${label} ${mzS} ${rtS} ${zS} ${scoreS}`);
  if (wrong) bad++;
}
console.log(`largest m/z difference: ${maxDmz.toExponential(2)} m/z (row ${maxDmzRow + 2}); other field mismatches: ${bad}`);
console.log(maxDmz <= 0.0001 && bad === 0 && refRows.length === r.annotations.length ? "PASS (<= 0.0001)" : "FAIL");
