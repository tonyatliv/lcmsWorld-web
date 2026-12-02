// R6 (PLAN_FRAGMENTS 3.11, Done when): choosing spectra and peptides for DIA data.
// With the DIA1 file and its one-run DIA-NN report:
//  1. for 500 identifications picked at random (fixed seed), the 3.11 rule
//     (nearestSpectrum: window contains the m/z, nearest RT within 10 s) must find a
//     spectrum for at least 99 % of them;
//  2. on those spectra the mean matched intensity share of each identification's own
//     peptide must be at least 1.5x that of shuffled sequences (as in R3: middle
//     shuffled, ends and modification positions kept) on the same spectra, with the
//     a ions on and off;
//  3. the peptide list's median length over those spectra (Part 2 predicts about 16).
// Run from the viewer folder:
//   node scripts/check-dia.ts [file.lcms] [report.tsv]
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { openFile } from "../src/format/open.ts";
import type { ByteSource } from "../src/io/ByteSource.ts";
import { readAnnotationByteStream } from "../src/annotations/diann.ts";
import { runStem } from "../src/annotations/place.ts";
import { fragmentIons, ionsForAnnotation, matchIons, matchedIntensityShare, resolveTolerance } from "../src/annotations/fragments.ts";
import { nearestSpectrum } from "../src/ms2/select.ts";
import { fragCandidates } from "../src/ms2/fragList.ts";
import type { Annotation } from "../src/annotations/parse.ts";

const lcmsPath = process.argv[2] ?? path.join("public", "local", "20220603_QE1_TB_A3R1_DIA1.lcms");
const reportPath = process.argv[3] ?? path.join("..", "testdata", "ms2", "dia_PXD039578", "DIA1_report.tsv");
for (const f of [lcmsPath, reportPath]) {
  if (!fs.existsSync(f)) {
    console.log(`missing ${f}, not measured`);
    process.exit(2);
  }
}

/** deterministic random source (fixed seed; the plan asks for a reproducible pick) */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** keep the first and last residue, shuffle the middle (the R3 control) */
function shuffleMiddle(seq: string, rnd: () => number): string {
  if (seq.length < 4) return seq;
  const mid = [...seq.slice(1, -1)];
  for (let i = mid.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = mid[i];
    mid[i] = mid[j];
    mid[j] = t;
  }
  return seq[0] + mid.join("") + seq[seq.length - 1];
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
const ix = ms2.index;
console.log(`${path.basename(lcmsPath)}: ${ix.count} MS2 spectra, acquisition ${file.meta.ms2?.acquisition}, ${ix.window.length > 0 ? new Set(ix.window).size : 0} windows`);

const bytes = fs.statSync(reportPath).size;
const stream = Readable.toWeb(fs.createReadStream(reportPath)) as unknown as ReadableStream<Uint8Array>;
const out = await readAnnotationByteStream(stream, { runStem: runStem(file.meta.source.name), bytesTotal: bytes });
if (out.kind !== "diann") {
  console.log(`${reportPath}: not a DIA-NN report, not measured`);
  process.exit(1);
}
const all = out.result.annotations;
const anns = all.filter((a) => a.seq !== undefined && a.charge !== undefined) as (Annotation & { seq: string; charge: number })[];
const tol = resolveTolerance(null, out.result.fragTolerance);
console.log(`report: ${all.length} kept rows of this run (${anns.length} with sequence and charge), tolerance ${tol.value} ${tol.unit}${out.result.fragTolerance ? "" : " (default)"}`);

const rnd = mulberry32(20261201);
const N = 500;
const picked: (typeof anns)[number][] = [];
const used = new Set<number>();
while (picked.length < N) {
  const i = Math.floor(rnd() * anns.length);
  if (used.has(i)) continue;
  used.add(i);
  picked.push(anns[i]);
}

let found = 0;
let measured = 0;
let noPeaks = 0;
let noIons = 0;
const sum = { realOn: 0, shufOn: 0, realOff: 0, shufOff: 0 };
const listLens: number[] = [];
for (const a of picked) {
  const row = nearestSpectrum(ix, a.mz, a.rt, { acquisition: "dia", rtReach: 10, mzReach: 0 });
  if (row < 0) continue;
  found++;
  listLens.push(fragCandidates(all, ix.isoLo[row], ix.isoHi[row], ix.rt[row]).length);
  const withA = ionsForAnnotation(a, true);
  if ("why" in withA) {
    noIons++;
    continue;
  }
  const spec = await ms2.spectrum(row);
  if (spec.mz.length === 0) {
    noPeaks++;
    continue;
  }
  measured++;
  // the control skips the 3.5 mass check on purpose (as in R3): the shuffle no
  // longer agrees with the precursor by design, its ions are still well-defined
  const shufIons = fragmentIons(shuffleMiddle(a.seq, rnd), a.modDeltas ?? [], a.charge, true);
  sum.realOn += matchedIntensityShare(matchIons(withA.ions, spec, tol), spec);
  sum.shufOn += matchedIntensityShare(matchIons(shufIons, spec, tol), spec);
  sum.realOff += matchedIntensityShare(matchIons(withA.ions.filter((x) => x.type !== "a"), spec, tol), spec);
  sum.shufOff += matchedIntensityShare(matchIons(shufIons.filter((x) => x.type !== "a"), spec, tol), spec);
}

console.log(`identifications picked (seed 20261201): ${N}; spectrum found: ${found} (${((100 * found) / N).toFixed(2)} %, gate >= 99 %)`);
console.log(`measured on ${measured} spectra (no stored peaks ${noPeaks}, no ion data ${noIons})`);
const mean = (v: number): number => (measured > 0 ? v / measured : 0);
let ratioOk = true;
for (const [label, real, shuf] of [
  ["a ions on ", sum.realOn, sum.shufOn],
  ["a ions off", sum.realOff, sum.shufOff],
] as const) {
  const mr = mean(real);
  const msh = mean(shuf);
  const ratio = mr / (msh || Number.NaN);
  if (!(ratio >= 1.5)) ratioOk = false;
  console.log(`${label}: mean matched intensity share real ${mr.toFixed(4)} vs shuffled ${msh.toFixed(4)} -> ${ratio.toFixed(2)}x (gate >= 1.5x)`);
}
listLens.sort((x, y) => x - y);
const med = listLens.length % 2 === 1 ? listLens[(listLens.length - 1) / 2] : (listLens[listLens.length / 2 - 1] + listLens[listLens.length / 2]) / 2;
console.log(`peptide list length over the ${listLens.length} spectra: median ${med}, p90 ${listLens[Math.floor(listLens.length * 0.9)]}, max ${listLens[listLens.length - 1]} (Part 2 predicted median about 16)`);
console.log(found / N >= 0.99 && ratioOk ? "PASS" : "FAIL");
