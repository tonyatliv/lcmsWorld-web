/**
 * Which annotations are shown (PLAN_ANNOTATIONS2 N1). Pure: no DOM, no rendering.
 *
 * Model, following the C++ annotation panel but simpler:
 *  - On loading, the list is sorted once, best first (score descending, unscored last).
 *  - Every annotation has a "shown" flag; all are shown after loading. The panel's
 *    Show / Hide / Show only these buttons change the flag for the filtered entries.
 *  - "Merge same idents": annotations with the same label (peptide) become one entry;
 *    the entry is drawn once, at its best-scoring shown member.
 *  - Only the best `limit` shown entries are ever drawn, and `limit` is capped at
 *    MAX_SHOWN, however many annotations the file holds.
 */
import type { Annotation } from "./parse.ts";

/** hard cap on annotations drawn, whatever the user asks for (the C++ capped at 999) */
export const MAX_SHOWN = 1000;
/** the values the "Show best" slider steps through */
export const SHOWN_STEPS: readonly number[] = [0, 10, 25, 50, 100, 200, 500, 1000];

export interface AnnotationSet {
  /** best first: score descending, unscored last, then label, then retention time */
  list: Annotation[];
  /** lower-case label, per annotation (for the filter) */
  labelLc: string[];
  /** lower-case accession, per annotation */
  accLc: string[];
  /** bare amino-acid sequence of the label: upper-case letters only, bracketed modifications removed */
  seq: string[];
  /** group (same label, ignoring case) of each annotation; groups are numbered best first */
  groupOf: Int32Array;
  /** members of each group, best first (indices into `list`) */
  groups: number[][];
  /** 1 = shown, per annotation */
  shown: Uint8Array;
  /** bumped on every change to `shown`; the overlay redraws when it changes */
  version: number;
  /** internal: last drawList result */
  drawCache: { key: string; result: number[] } | null;
}

export function compareBest(a: Annotation, b: Annotation): number {
  if (a.score !== null && b.score !== null && a.score !== b.score) return b.score - a.score;
  if ((a.score === null) !== (b.score === null)) return a.score === null ? 1 : -1;
  if (a.label !== b.label) return a.label < b.label ? -1 : 1;
  return a.rt - b.rt;
}

/** "_PEPM(ox)TIDE_", "K.PEPT[+80]IDE.R" -> "PEPMTIDE", "KPEPTIDER" */
export function bareSequence(label: string): string {
  return label
    .toUpperCase()
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, "")
    .replace(/[^A-Z]/g, "");
}

export function makeAnnotationSet(annotations: readonly Annotation[]): AnnotationSet {
  const list = [...annotations].sort(compareBest);
  const n = list.length;
  const labelLc = new Array<string>(n);
  const accLc = new Array<string>(n);
  const seq = new Array<string>(n);
  const groupOf = new Int32Array(n);
  const groups: number[][] = [];
  const byLabel = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const a = list[i];
    labelLc[i] = a.label.toLowerCase();
    accLc[i] = a.accession.toLowerCase();
    seq[i] = bareSequence(a.label);
    let g = byLabel.get(labelLc[i]);
    if (g === undefined) {
      g = groups.length;
      byLabel.set(labelLc[i], g);
      groups.push([]);
    }
    groupOf[i] = g;
    groups[g].push(i);
  }
  return { list, labelLc, accLc, seq, groupOf, groups, shown: new Uint8Array(n).fill(1), version: 0, drawCache: null };
}

/**
 * A test for one annotation against the filter text. The text matches when it is found,
 * ignoring case, in the label or the accession (protein); text made only of letters
 * also matches inside the bare amino-acid sequence, so "PEPM" finds "PEPM(ox)TIDE".
 */
export function makeMatcher(set: AnnotationSet, filter: string): (i: number) => boolean {
  const f = filter.trim();
  if (f === "") return () => true;
  const fl = f.toLowerCase();
  const fu = /^[A-Za-z]+$/.test(f) ? f.toUpperCase() : null;
  return (i) => set.labelLc[i].includes(fl) || set.accLc[i].includes(fl) || (fu !== null && set.seq[i].includes(fu));
}

/**
 * Entries matching the filter, best first. An entry is an annotation index when
 * `merge` is off, or a group index when it is on (a group matches when any member does).
 */
export function filteredEntries(set: AnnotationSet, filter: string, merge: boolean): number[] {
  const m = makeMatcher(set, filter);
  const out: number[] = [];
  if (!merge) {
    for (let i = 0; i < set.list.length; i++) if (m(i)) out.push(i);
  } else {
    for (let g = 0; g < set.groups.length; g++) if (set.groups[g].some(m)) out.push(g);
  }
  return out;
}

/** annotation indices of an entry, best first */
export function entryMembers(set: AnnotationSet, entry: number, merge: boolean): number[] {
  return merge ? set.groups[entry] : [entry];
}

/** the annotation that stands for an entry: its best shown member, else its best member */
export function entryLead(set: AnnotationSet, entry: number, merge: boolean): number {
  const mem = entryMembers(set, entry, merge);
  return mem.find((i) => set.shown[i] === 1) ?? mem[0];
}

export function entryState(set: AnnotationSet, entry: number, merge: boolean): "all" | "some" | "none" {
  const mem = entryMembers(set, entry, merge);
  let on = 0;
  for (const i of mem) on += set.shown[i];
  return on === 0 ? "none" : on === mem.length ? "all" : "some";
}

/** show (on = true) or hide every annotation of the given entries */
export function setShown(set: AnnotationSet, entries: readonly number[], merge: boolean, on: boolean): void {
  const v = on ? 1 : 0;
  for (const e of entries) for (const i of entryMembers(set, e, merge)) set.shown[i] = v;
  set.version++;
}

/** hide everything, then show the given entries */
export function showOnly(set: AnnotationSet, entries: readonly number[], merge: boolean): void {
  set.shown.fill(0);
  setShown(set, entries, merge, true);
}

/** number of entries with at least one shown member */
export function shownEntryCount(set: AnnotationSet, merge: boolean): number {
  if (!merge) {
    let c = 0;
    for (let i = 0; i < set.shown.length; i++) c += set.shown[i];
    return c;
  }
  let c = 0;
  for (const mem of set.groups) if (mem.some((i) => set.shown[i] === 1)) c++;
  return c;
}

/**
 * The annotations to draw: the best `limit` shown entries (limit capped at MAX_SHOWN),
 * one annotation each, best first. Cached until `shown`, `merge` or `limit` change.
 */
export function drawList(set: AnnotationSet, merge: boolean, limit: number): number[] {
  const lim = Math.max(0, Math.min(MAX_SHOWN, Math.floor(limit)));
  const key = `${set.version},${merge ? 1 : 0},${lim}`;
  if (set.drawCache && set.drawCache.key === key) return set.drawCache.result;
  const out: number[] = [];
  if (lim > 0) {
    if (!merge) {
      for (let i = 0; i < set.list.length && out.length < lim; i++) if (set.shown[i] === 1) out.push(i);
    } else {
      for (let g = 0; g < set.groups.length && out.length < lim; g++) {
        const lead = set.groups[g].find((i) => set.shown[i] === 1);
        if (lead !== undefined) out.push(lead);
      }
    }
  }
  set.drawCache = { key, result: out };
  return out;
}

/** index into SHOWN_STEPS nearest to a count (for the slider) */
export function nearestStep(value: number): number {
  let best = 0;
  for (let k = 1; k < SHOWN_STEPS.length; k++) {
    if (Math.abs(SHOWN_STEPS[k] - value) < Math.abs(SHOWN_STEPS[best] - value)) best = k;
  }
  return best;
}
