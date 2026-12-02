// DIA peptide list (PLAN_FRAGMENTS 3.11): the identifications that sit in the shown
// spectrum's isolation window and elution time. Pure, unit-tested. The pane lists them
// by how much of the spectrum each explains (matched intensity share); the one the user
// picks (list entry or label click, app/state `fragActive`) is what labels the spectrum.
import { ionsForAnnotation, matchIons, matchedIntensityShare, type FragIonStore, type FragTolerance } from "../annotations/fragments.ts";
import type { Annotation } from "../annotations/parse.ts";
import type { PaneSpectrum } from "../ui/spectrumPane.ts";

/** a row without elution limits is listed when this close to the spectrum's time (3.11) */
export const FRAG_LIST_RT_S = 30;

/** does the isolation window carry the identification's m/z (as in nearestSpectrum)? */
export function windowContains(a: Annotation, lo: number, hi: number): boolean {
  return a.mz >= lo && a.mz < hi; // NaN window bounds: false
}

/** is the identification eluting at the spectrum's time? DIA-NN rows carry
 * rtStart/rtStop; rows without them must be within FRAG_LIST_RT_S (3.11). */
export function elutionCovers(a: Annotation, rt: number): boolean {
  return a.rtStart !== undefined && a.rtStop !== undefined
    ? a.rtStart <= rt && rt <= a.rtStop
    : Math.abs(a.rt - rt) <= FRAG_LIST_RT_S;
}

/** the identifications that could be picked for the shown spectrum (3.11): sequence
 * and charge known, m/z in the window, elution covering the spectrum's time. */
export function fragCandidates(anns: Annotation[], lo: number, hi: number, rt: number): Annotation[] {
  return anns.filter((a) => a.seq !== undefined && a.charge !== undefined && windowContains(a, lo, hi) && elutionCovers(a, rt));
}

export interface FragListEntry {
  ann: Annotation;
  /** share of the shown spectrum's intensity carried by its matched peaks (3.11's measure) */
  share: number;
  /** how many of its ions matched peaks of the shown spectrum ("n ions" in the list) */
  ions: number;
}

/**
 * The pane's peptide list for one shown spectrum (single or merged), sorted by matched
 * intensity share; ties: more matched ions, then the better score. A row whose ions
 * cannot be calculated (3.1/3.5) is listed with 0 - never dropped. `store` (R7, 3.8):
 * a candidate whose file gave stored ions is scored with those.
 * Every candidate is listed (the drop-down popup scrolls); there is no top-N cut
 * (user, 2026-12-02: "and N more" hid options that had to be reachable).
 * `active` is the peptide currently labelling the spectrum: it is listed even when it
 * fails 3.11's candidate filters (a clicked label whose elution limits do not cover
 * this spectrum's time must still show as selected in the drop-down, user 2026-12-02),
 * scored like any other row so it keeps its sorted place.
 */
export function fragListFor(
  anns: Annotation[],
  lo: number,
  hi: number,
  rt: number,
  spec: PaneSpectrum,
  tol: FragTolerance,
  includeA: boolean,
  store?: FragIonStore | null,
  active?: Annotation | null,
): FragListEntry[] {
  const cands = fragCandidates(anns, lo, hi, rt);
  if (active !== null && active !== undefined && !cands.includes(active)) cands.push(active);
  const scored = cands.map((a) => {
    const io = ionsForAnnotation(a, includeA, store);
    if ("why" in io) return { ann: a, share: 0, ions: 0 };
    const m = matchIons(io.ions, spec, tol);
    return { ann: a, share: matchedIntensityShare(m, spec), ions: m.length };
  });
  scored.sort((x, y) => y.share - x.share || y.ions - x.ions || (y.ann.score ?? 0) - (x.ann.score ?? 0));
  return scored;
}
