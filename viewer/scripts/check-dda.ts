// R4 (PLAN_FRAGMENTS, Done when): rule 3.6c measured against the native-ID truth.
// The native links are hidden from the matcher (it only ever uses m/z, charge and
// RT); every MS2 spectrum whose identification is known from the native IDs is
// asked, and the agreement and the answered share are recorded. The plan's gate:
// agreement >= 95 % of what rule c answers; if it cannot reach it, stop and report.
// Run from the viewer folder:
//   node scripts/check-dda.ts [file.lcms] [file.mzid]
import fs from "node:fs";
import path from "node:path";
import { openFile } from "../src/format/open.ts";
import type { ByteSource } from "../src/io/ByteSource.ts";
import { parseAnnotations } from "../src/annotations/parse.ts";
import { placeBySpectrum } from "../src/annotations/place.ts";
import { MassMatcher, peptideKey } from "../src/annotations/matchSpectra.ts";

const lcmsPath = process.argv[2] ?? path.join("public", "local", "PXD000001.lcms");
const mzidPath =
  process.argv[3] ??
  path.join("..", "testdata", "ms2", "dda_PXD000001", "TMT_Erwinia_1uLSike_Top10HCD_isol2_45stepped_60min_01-20141210.mzid");
for (const f of [lcmsPath, mzidPath]) {
  if (!fs.existsSync(f)) {
    console.log(`missing ${f}, not measured`);
    process.exit(2);
  }
}

const fd = fs.openSync(lcmsPath, "r");
const source: ByteSource = {
  async read(offset, length): Promise<ArrayBuffer> {
    const buf = new Uint8Array(length);
    fs.readSync(fd, buf, 0, length, offset);
    return buf.buffer;
  },
};
const file = await openFile(source);
const ms2 = await file.ms2();
if (ms2 === null) {
  console.log(`${lcmsPath}: no MS2 section, not measured`);
  process.exit(1);
}
const parsed = parseAnnotations(path.basename(mzidPath), new Uint8Array(fs.readFileSync(mzidPath)), file.meta.rt_max);
const placed = placeBySpectrum(parsed.annotations, { sourceName: file.meta.source.name, ids: await file.ids(), ms2: ms2.index, scans: file.scans });

// ground truth from the native IDs (rules a/b): spectrum row -> peptides claimed there
const truth = new Map<number, Set<string>>();
for (const a of placed.placed) {
  if (a.spectrumIndex === undefined) continue;
  const s = truth.get(a.spectrumIndex) ?? new Set<string>();
  s.add(peptideKey(a));
  truth.set(a.spectrumIndex, s);
}

// rule c with the native IDs hidden: it never sees spectrumIndex, only m/z, charge, RT
const matcher = new MassMatcher(placed.placed);
const index = ms2.index;
let known = 0;
let answered = 0;
let agreed = 0;
let ambiguous = 0;
let answeredUnknown = 0; // rule c answered a spectrum no native ID claims (kept out of the ratio)
for (let i = 0; i < index.count; i++) {
  const ans = matcher.match(index, i);
  const isTruth = truth.has(i);
  if (isTruth) known++;
  if (ans === null) continue;
  if ("ambiguous" in ans) {
    if (isTruth) ambiguous++;
    continue;
  }
  if (!isTruth) {
    answeredUnknown++;
    continue;
  }
  answered++;
  if (truth.get(i)!.has(peptideKey(ans.ann))) agreed++;
}

const pct = (a: number, b: number): string => (b === 0 ? "n/a" : `${((100 * a) / b).toFixed(2)} %`);
console.log(`${index.count} MS2 spectra; ${known} claimed by a native ID; ${placed.placed.length} annotations placed`);
console.log(`rule c answered ${answered} of the ${known} known ones (${pct(answered, known)})`);
console.log(`agreement with the native ID: ${agreed}/${answered} = ${pct(agreed, answered)} (gate 95 %)`);
console.log(`ambiguous on a known spectrum: ${ambiguous}; answered on a spectrum no native ID claims: ${answeredUnknown}`);
console.log(agreed / (answered || Number.NaN) >= 0.95 ? "PASS (>= 95 %)" : "FAIL (< 95 %) - the plan says: stop and report");
