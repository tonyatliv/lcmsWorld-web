// R3 (PLAN_FRAGMENTS, Done when): do the calculated ions explain the MS2 spectra?
// For every spectrum that has an identification (native ID, 3.6a), match the ion list
// of its peptide and take the share of the spectrum's intensity carried by the matched
// peaks; compare that mean with the same spectra matched against shuffled sequences
// (first and last residue kept, the middle shuffled with a fixed seed, modifications
// left on their positions). The plan's gate: the real mean is at least 2x the shuffled
// mean, recorded with a ions on and off. Run from the viewer folder:
//   node scripts/check-ions.ts [file.lcms] [file.mzid]
import fs from "node:fs";
import path from "node:path";
import { openFile } from "../src/format/open.ts";
import type { ByteSource } from "../src/io/ByteSource.ts";
import { parseAnnotations } from "../src/annotations/parse.ts";
import { placeBySpectrum } from "../src/annotations/place.ts";
import { fragmentIons, ionsForAnnotation, matchIons, matchedIntensityShare, resolveTolerance } from "../src/annotations/fragments.ts";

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

/** deterministic shuffle source (fixed seed; the plan asks for a reproducible control) */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** keep the first and last residue, shuffle the middle (3.x Done-when control) */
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
const parsed = parseAnnotations(path.basename(mzidPath), new Uint8Array(fs.readFileSync(mzidPath)), file.meta.rt_max);
const tol = resolveTolerance(null, parsed.fragTolerance);
console.log(`${path.basename(mzidPath)}: ${parsed.annotations.length} annotations, tolerance ${tol.value} ${tol.unit}${parsed.fragTolerance ? "" : " (default)"}`);
const placed = placeBySpectrum(parsed.annotations, { sourceName: file.meta.source.name, ids: await file.ids(), ms2: ms2.index, scans: file.scans });

const rnd = mulberry32(20261201);
let measured = 0;
let noIonsData = 0;
let badMass = 0;
let shortSeq = 0;
let noPeaks = 0;
const sum = { realOn: 0, shufOn: 0, realOff: 0, shufOff: 0 };

for (const a of placed.placed) {
  if (a.spectrumIndex === undefined) continue;
  const withA = ionsForAnnotation(a, true);
  if ("why" in withA) {
    if (withA.why === "no-data") noIonsData++;
    else if (withA.why === "bad-mass") badMass++;
    else shortSeq++;
    continue;
  }
  // the control skips the 3.5 mass check on purpose: the shuffle no longer agrees
  // with the precursor by design, its ions are still well-defined
  const shufIons = fragmentIons(shuffleMiddle(a.seq!, rnd), a.modDeltas!, a.charge!, true);
  const s = await ms2.spectrum(a.spectrumIndex);
  if (s.mz.length === 0) {
    noPeaks++;
    continue;
  }
  measured++;
  const withoutA = withA.ions.filter((x) => x.type !== "a");
  const shuffledNoA = shufIons.filter((x) => x.type !== "a");
  sum.realOn += matchedIntensityShare(matchIons(withA.ions, s, tol), s);
  sum.shufOn += matchedIntensityShare(matchIons(shufIons, s, tol), s);
  sum.realOff += matchedIntensityShare(matchIons(withoutA, s, tol), s);
  sum.shufOff += matchedIntensityShare(matchIons(shuffledNoA, s, tol), s);
}

const mean = (v: number): number => (measured > 0 ? v / measured : 0);
console.log(
  `spectra measured ${measured} (placed-with-spectrum ${placed.placed.filter((a) => a.spectrumIndex !== undefined).length}, ` +
    `no ion data ${noIonsData}, bad mass ${badMass}, too short ${shortSeq}, no stored peaks ${noPeaks})`,
);
for (const [label, real, shuf] of [
  ["a ions on ", sum.realOn, sum.shufOn],
  ["a ions off", sum.realOff, sum.shufOff],
] as const) {
  const mr = mean(real);
  const ms = mean(shuf);
  console.log(`${label}: mean matched intensity share real ${mr.toFixed(4)} vs shuffled ${ms.toFixed(4)} -> ${(mr / (ms || Number.NaN)).toFixed(2)}x`);
}
const ok = (v: [number, number]): boolean => mean(v[0]) >= 2 * mean(v[1]);
const on: [number, number] = [sum.realOn, sum.shufOn];
const off: [number, number] = [sum.realOff, sum.shufOff];
console.log(ok(on) && ok(off) ? "PASS (>= 2x both ways)" : "FAIL (< 2x)");
