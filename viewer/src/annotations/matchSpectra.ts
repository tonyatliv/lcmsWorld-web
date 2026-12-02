/**
 * 3.6c (PLAN_FRAGMENTS R4): which identification belongs to an MS2 spectrum when
 * no native ID links them. Pure: the pane asks one spectrum at a time against an
 * index built once from the loaded annotations.
 *
 * Candidates are annotations whose m/z is within 10 ppm and RT within 5 s of the
 * spectrum's, the charge being required to agree only where both sides know it.
 * Candidates are grouped by peptide (sequence + modification deltas; the same
 * peptide at several charges is ONE candidate): exactly one peptide answers,
 * several peptides answer nothing ("several identifications fit this spectrum").
 * `index=N` of an mgf is never used as a scan number or position (3.6).
 */
import type { Annotation } from "./parse.ts";
import type { Ms2Index } from "../format/ms2.ts";

export interface MassMatch {
  ann: Annotation;
  how: "mass";
}
export interface MassAmbiguous {
  ambiguous: true;
  peptides: number;
}
export type MassAnswer = MassMatch | MassAmbiguous | null;

/** the 3.6c window */
export const MASS_MATCH = { ppm: 10, rtSec: 5 };

/** what makes two candidate rows "the same peptide" (3.6c) */
export function peptideKey(a: Annotation): string {
  if (a.seq !== undefined && a.modDeltas !== undefined) return `s:${a.seq}|${a.modDeltas.map(([p, d]) => `${p}:${d}`).join(",")}`;
  return `l:${a.label}|${a.mods}`;
}

function better(a: Annotation, b: Annotation): boolean {
  const sa = a.score ?? Number.NEGATIVE_INFINITY;
  const sb = b.score ?? Number.NEGATIVE_INFINITY;
  return sa > sb;
}

export class MassMatcher {
  /** ascending by m/z; rows without an m/z can never match */
  private sorted: Annotation[];

  constructor(anns: Annotation[]) {
    this.sorted = anns.filter((a) => Number.isFinite(a.mz)).slice().sort((x, y) => x.mz - y.mz);
  }

  /** the identification of M2IX row `row`, or why there is not one */
  match(ms2: Ms2Index, row: number, tol = MASS_MATCH): MassAnswer {
    return this.matchQuery(ms2.precursorMz[row], ms2.rt[row], ms2.charge[row], tol);
  }

  /** the same 3.6c match against a free (m/z, RT, charge) query - charge < 1 = unknown
   * (used for a merged selection's synthesized precursor, not only M2IX rows) */
  matchQuery(specMz: number, specRt: number, specZ: number, tol = MASS_MATCH): MassAnswer {
    if (!Number.isFinite(specMz) || !Number.isFinite(specRt)) return null;
    const half = tol.ppm * 1e-6 * specMz;
    let lo = 0;
    let hi = this.sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sorted[mid].mz < specMz - half) lo = mid + 1;
      else hi = mid;
    }
    const bestPerPeptide = new Map<string, Annotation>();
    for (let i = lo; i < this.sorted.length; i++) {
      const a = this.sorted[i];
      if (a.mz > specMz + half) break;
      if (!Number.isFinite(a.rt) || Math.abs(a.rt - specRt) > tol.rtSec) continue;
      if (specZ >= 1 && a.charge !== undefined && a.charge >= 1 && a.charge !== specZ) continue;
      const key = peptideKey(a);
      const held = bestPerPeptide.get(key);
      if (held === undefined || better(a, held)) bestPerPeptide.set(key, a);
    }
    if (bestPerPeptide.size === 0) return null;
    if (bestPerPeptide.size >= 2) return { ambiguous: true, peptides: bestPerPeptide.size };
    return { ann: [...bestPerPeptide.values()][0], how: "mass" };
  }
}
