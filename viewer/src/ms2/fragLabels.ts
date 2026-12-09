/**
 * PLAN_FRAGMENTS R5 (3.6-3.9): the fragment labels for the spectrum pane, pure
 * (no DOM, testable). The pane draws what buildFragmentLabels returns; app/ms2pane
 * decides which spectrum gets labelled (3.9: single and merged, never overlay).
 */
import { ionsForAnnotation, matchIons } from "../annotations/fragments.ts";
import type { FragIonStore, FragTolerance, Ion, IonMatch, IonSource } from "../annotations/fragments.ts";
import { MassMatcher, peptideKey } from "../annotations/matchSpectra.ts";
import type { Annotation } from "../annotations/parse.ts";
import type { Ms2Index } from "../format/ms2.ts";
import type { PaneIonLabel, PaneSpectrum } from "../ui/spectrumPane.ts";

/** (3.6) which rule found the identification */
/** how the identification was picked: 3.6 rules a/b/c (DDA), or the DIA user choice
 * (3.11: clicked label or peptide list entry) */
export type FragHow = "native" | "scan" | "mass" | "list" | "label" | "recent";

export type FragAnswer = { ann: Annotation; how: FragHow } | { ambiguous: number } | null;

/**
 * The identification of M2IX row `row` (3.6): a. the native ID link (rule a or b,
 * set by placeBySpectrum; the best-scoring row wins when several claim it);
 * c. m/z + RT + charge against every loaded annotation, else what rule c answered
 * ("several identifications fit" when it found more than one peptide).
 */
export function findIdentification(row: number, anns: Annotation[], index: Ms2Index, matcher: MassMatcher): FragAnswer {
  let best: Annotation | null = null;
  for (const a of anns) {
    if (a.spectrumIndex !== row) continue;
    if (best === null || (a.score ?? Number.NEGATIVE_INFINITY) > (best.score ?? Number.NEGATIVE_INFINITY)) best = a;
  }
  if (best !== null) return { ann: best, how: best.placedBy ?? "native" };
  const m = matcher.match(index, row);
  if (m === null) return null;
  if ("ambiguous" in m) return { ambiguous: m.peptides };
  return { ann: m.ann, how: "mass" };
}

/** `PEPTM[+15.995]K[+8.014]`: each modification mass in brackets after its residue,
 * an N-terminal one (position 0) before the first, a C-terminal one (n+1) after the last (3.7). */
export function formatPeptideMods(seq: string, modDeltas: [number, number][]): string {
  const byPos = new Map<number, string[]>();
  for (const [p, d] of modDeltas) {
    const t = `[${d < 0 ? "-" : "+"}${Math.abs(d).toFixed(3)}]`;
    const list = byPos.get(p);
    if (list) list.push(t);
    else byPos.set(p, [t]);
  }
  const brackets = (p: number): string => (byPos.get(p) ?? []).join("");
  let out = brackets(0);
  for (let i = 0; i < seq.length; i++) out += seq[i] + brackets(i + 1);
  return out + brackets(seq.length + 1);
}

export interface FragmentResult {
  /** the matched ions, one label per peak (3.7); empty when no ions or none matched */
  labels: PaneIonLabel[];
  /** the pane line: peptide, charge, matched of calculated ions, source and rule (3.7/3.8),
   * or why there are no ions (3.5/3.6c) */
  text: string;
}

const HOW_TEXT: Record<FragHow, string> = {
  native: "by spectrum ID",
  scan: "by scan= in the ID",
  mass: "by m/z and time",
  list: "peptide from the list", // 3.11 (DIA)
  label: "peptide from a clicked label", // 3.11 (DIA)
  recent: "peptide from a recent pick", // main-view recent list (user 2026-12-02)
};

/** the DIA title's time from the peptide's apex (3.11: "+4.3 s from apex") */
export function apexDeltaText(rtSec: number): string {
  return `${rtSec >= 0 ? "+" : "−"}${Math.abs(rtSec).toFixed(1)} s from apex`;
}

/**
 * The ions of one identification matched against the shown peaks (3.3/3.4/3.5).
 * `spec` is the spectrum as drawn (single or merged, 3.9); `store` (R7, 3.8) holds
 * the file's stored ions, used for a row that has them - the pane line then says
 * "ions from the file" instead of "ions calculated".
 * `apexSec` (DIA, 3.11) adds the shown spectrum's time from the peptide's apex.
 */
export function buildFragmentLabels(a: Annotation, spec: PaneSpectrum, tol: FragTolerance, includeA: boolean, how: FragHow, apexSec?: number, store?: FragIonStore | null): FragmentResult {
  const name = a.seq !== undefined ? formatPeptideMods(a.seq, a.modDeltas ?? []) : a.label;
  const apex = apexSec === undefined || Number.isNaN(apexSec) ? null : apexDeltaText(apexSec);
  const withA = ionsForAnnotation(a, includeA, store);
  if ("why" in withA) {
    const why =
      withA.why === "bad-mass"
        ? "the modifications do not explain the precursor mass" // 3.5, the plan's wording
        : withA.why === "short"
          ? "the peptide is too short to have fragment ions"
          : "this identification carries no sequence, charge and modifications";
    return { labels: [], text: `${name}: ${why}${apex === null ? "" : `  ·  ${apex}`}` };
  }
  const matches: IonMatch[] = matchIons(withA.ions, spec, tol);
  const labels: PaneIonLabel[] = matches.map((m) => ({
    peak: m.peak,
    type: m.ion.type,
    pos: m.ion.pos,
    charge: m.ion.charge,
    ionMz: m.ion.mz,
    ppm: ((spec.mz[m.peak] - m.ion.mz) / m.ion.mz) * 1e6,
    ...(m.ion.name === undefined ? {} : { name: m.ion.name }),
    ...(m.ion.color === undefined ? {} : { color: m.ion.color }),
    ...(m.ion.labelColor === undefined ? {} : { labelColor: m.ion.labelColor }),
  }));
  const parts = [name];
  if (a.charge !== undefined) parts.push(`${a.charge}+`);
  parts.push(`${labels.length} of ${withA.ions.length} ions`);
  parts.push(SOURCE_TEXT[withA.source]); // 3.8 (R7)
  parts.push(HOW_TEXT[how]);
  if (a.mzCalculated) parts.push("m/z calculated from the sequence"); // 3.5
  if (apex !== null) parts.push(apex); // 3.11
  return { labels, text: parts.join("  ·  ") };
}

/** the pane line's ion-source part (3.8, R7; "host" = the embed `ions` message) */
const SOURCE_TEXT: Record<IonSource, string> = {
  host: "ions from the host",
  file: "ions from the file",
  calculated: "ions calculated",
};

/** 3.6c, when the answer is "more than one peptide fits" */
export const AMBIGUOUS_TEXT = "several identifications fit this spectrum";

// ---- borrowed identification for a merged selection or overlay (3.9 amendment) ----

/** the tooltip of the pane's warning icon, shown when the identification is synthesized */
export const BORROWED_WARNING =
  "Fragment ions from the merged selection's identification — the plotted spectra were not identified this way; compare positions only.";

export type SelectionAnswer = { ann: Annotation; how: FragHow | "selection" } | { ambiguous: number } | null;

const scoreOf = (a: Annotation): number => a.score ?? Number.NEGATIVE_INFINITY;

/**
 * The identification of a whole selection (3.9 amendment): every member's native-ID
 * link (rule a/b) must exist and claim the same peptide; failing that, rule c against
 * the merged query - intensity-weighted precursor, majority charge, mean RT - whose
 * answer is reported as "selection" (it needs the pane's warning).
 */
export function selectionIdentification(rows: number[], anns: Annotation[], index: Ms2Index, matcher: MassMatcher): SelectionAnswer {
  let peptide = "";
  let best: Annotation | null = null;
  let agree = true;
  for (const row of rows) {
    let rowBest: Annotation | null = null;
    for (const a of anns) if (a.spectrumIndex === row && (rowBest === null || scoreOf(a) > scoreOf(rowBest))) rowBest = a;
    if (rowBest === null) {
      agree = false;
      break;
    }
    const key = peptideKey(rowBest);
    if (best === null) {
      peptide = key;
      best = rowBest;
    } else if (key !== peptide) {
      agree = false;
      break;
    } else if (scoreOf(rowBest) > scoreOf(best)) best = rowBest;
  }
  if (agree && best !== null) return { ann: best, how: best.placedBy ?? "native" };
  let wsum = 0;
  let mzsum = 0;
  let rtsum = 0;
  let rtn = 0;
  const zc = new Map<number, number>();
  for (const r of rows) {
    if (r < 0 || r >= index.count) continue;
    const pm = index.precursorMz[r];
    if (Number.isFinite(pm)) {
      const w = index.precursorIntensity[r] > 0 ? index.precursorIntensity[r] : 1;
      mzsum += pm * w;
      wsum += w;
    }
    if (Number.isFinite(index.rt[r])) {
      rtsum += index.rt[r];
      rtn++;
    }
    if (index.charge[r] >= 1) zc.set(index.charge[r], (zc.get(index.charge[r]) ?? 0) + 1);
  }
  if (wsum === 0 || rtn === 0) return null;
  let z = 0;
  let zn = 0;
  for (const [zz, c] of zc)
    if (c > zn) {
      z = zz;
      zn = c;
    }
  const ans = matcher.matchQuery(mzsum / wsum, rtsum / rtn, z);
  if (ans === null) return null;
  if ("ambiguous" in ans) return { ambiguous: ans.peptides };
  return { ann: ans.ann, how: "selection" };
}

export interface BorrowedResult {
  /** the calculated ions to draw as the top strip (empty when the row has no ion data) */
  ions: Ion[];
  text: string;
  /** set when the identification was synthesized: the pane shows the warning icon */
  warning: string | null;
}

/** the ion strip and pane line of a borrowed identification (3.9 amendment): nothing
 * is matched against the plotted peaks, so there is no "matched of calculated" count.
 * `store` (R7, 3.8): a borrowed row with stored ions shows those, like any other row. */
export function borrowedFragments(a: Annotation, includeA: boolean, how: FragHow | "selection", store?: FragIonStore | null): BorrowedResult {
  const name = a.seq !== undefined ? formatPeptideMods(a.seq, a.modDeltas ?? []) : a.label;
  const warning = how === "selection" ? BORROWED_WARNING : null;
  const withA = ionsForAnnotation(a, includeA, store);
  if ("why" in withA) {
    const why =
      withA.why === "bad-mass"
        ? "the modifications do not explain the precursor mass"
        : withA.why === "short"
          ? "the peptide is too short to have fragment ions"
          : "this identification carries no sequence, charge and modifications";
    return { ions: [], text: `${name}: ${why}`, warning };
  }
  const parts = [name];
  if (a.charge !== undefined) parts.push(`${a.charge}+`);
  parts.push(`${withA.ions.length} ions`);
  parts.push(SOURCE_TEXT[withA.source]); // 3.8 (R7)
  parts.push(how === "selection" ? "identification of the merged selection" : HOW_TEXT[how]);
  if (a.mzCalculated) parts.push("m/z calculated from the sequence");
  return { ions: withA.ions, text: parts.join("  ·  "), warning };
}
