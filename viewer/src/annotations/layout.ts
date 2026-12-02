/**
 * Which annotation labels to show, and where (PLAN_ANNOTATIONS L2). Pure function.
 *
 * Rule, deliberately simple:
 *  1. Keep annotations that match the filter text (if any) and whose ground position
 *     projects inside the view.
 *  2. Order them: higher score first (annotations without a score after those with one),
 *     then nearer the centre of the view first.
 *  3. Place them in that order. A label sits above its point; it is skipped if its box
 *     would overlap a label already placed. Stop after `maxLabels`.
 * `priority` rows (recent picks, user 2026-12-02) head step 2; when two of them
 * overlap, the later one is still placed - without its label - so its dot and stem
 * stay and the pick never vanishes from the view.
 */
import type { Annotation } from "./parse.ts";

export interface LabelInput {
  annotations: readonly Annotation[];
  /** lower-case filter text; "" = all */
  filter: string;
  maxLabels: number;
  viewW: number;
  viewH: number;
  /** stage pixels of (mz, rt) on the ground, or null if behind the camera */
  projectGround(mz: number, rt: number): [number, number] | null;
  /** stage pixels of the top of the data at (mz, rt); only called for placed labels */
  projectTop(mz: number, rt: number): [number, number] | null;
  /** width in pixels of a label's text */
  textWidth(label: string): number;
  /** rows that must stay visible (recent picks): placed before all others, and they
   * keep their dot and stem even when their own label has to give way */
  priority?: (a: Annotation) => boolean;
}

export interface PlacedLabel {
  /** index into `annotations` */
  index: number;
  /** the point (top of the data) */
  x: number;
  y: number;
  /** the label box: left, top, width, height */
  bx: number;
  by: number;
  bw: number;
  bh: number;
  /** false = the point draws (dot and stem) but its label yielded to an overlap */
  labelShown?: boolean;
}

export const LABEL_H = 16;
export const LABEL_GAP = 10; // pixels from the point up to the bottom of the label
const MARGIN = 2; // free space kept around each label

export function matchesFilter(a: Annotation, filter: string): boolean {
  if (filter === "") return true;
  return a.label.toLowerCase().includes(filter) || a.accession.toLowerCase().includes(filter);
}

export function layoutLabels(input: LabelInput): PlacedLabel[] {
  const { annotations, filter, maxLabels, viewW, viewH } = input;
  if (maxLabels <= 0) return [];
  const cx = viewW / 2;
  const cy = viewH / 2;
  const cand: { i: number; d2: number; score: number | null; prio: boolean }[] = [];
  for (let i = 0; i < annotations.length; i++) {
    const a = annotations[i];
    if (!matchesFilter(a, filter)) continue;
    const p = input.projectGround(a.mz, a.rt);
    if (!p || p[0] < 0 || p[0] > viewW || p[1] < 0 || p[1] > viewH) continue;
    cand.push({ i, d2: (p[0] - cx) ** 2 + (p[1] - cy) ** 2, score: a.score, prio: input.priority?.(a) === true });
  }
  cand.sort((u, v) => {
    if (u.prio !== v.prio) return u.prio ? -1 : 1; // recent picks first (user 2026-12-02)
    if (u.score !== null && v.score !== null && u.score !== v.score) return v.score - u.score;
    if ((u.score === null) !== (v.score === null)) return u.score === null ? 1 : -1;
    return u.d2 - v.d2;
  });
  const placed: PlacedLabel[] = [];
  for (const c of cand) {
    if (placed.length >= maxLabels) break;
    const a = annotations[c.i];
    const top = input.projectTop(a.mz, a.rt);
    if (!top) continue;
    const bw = input.textWidth(a.label) + 8;
    const bh = LABEL_H;
    const bx = top[0] - bw / 2;
    const by = top[1] - LABEL_GAP - bh;
    if (bx + bw < 0 || bx > viewW || by + bh < 0 || by > viewH) continue;
    let clash = false;
    for (const q of placed) {
      if (q.labelShown === false) continue; // a dot draws no box: it claims no label space
      if (bx < q.bx + q.bw + MARGIN && q.bx < bx + bw + MARGIN && by < q.by + q.bh + MARGIN && q.by < by + bh + MARGIN) {
        clash = true;
        break;
      }
    }
    if (clash) {
      // a priority row never vanishes: the dot and stem stay, the label goes
      if (c.prio) placed.push({ index: c.i, x: top[0], y: top[1], bx, by, bw, bh, labelShown: false });
      continue;
    }
    placed.push({ index: c.i, x: top[0], y: top[1], bx, by, bw, bh });
  }
  return placed;
}
