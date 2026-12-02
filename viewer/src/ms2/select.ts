// MS2 view 1.3: which MS2 spectra a click / box in 3D selects. Pure, unit-tested.
import { lowerBoundRt, type Ms2Index } from "../format/ms2.ts";

export interface ReachOptions {
  acquisition: "dda" | "dia" | "unknown";
  rtReach: number;
  mzReach: number;
}

/** Nearest MS2 spectrum to (mz, rt), or -1. Tie -> the earlier spectrum. */
export function nearestSpectrum(
  ix: Ms2Index,
  mz: number,
  rt: number,
  opts: ReachOptions,
): number {
  if (ix.count === 0) return -1;
  const { rtReach, mzReach } = opts;
  if (opts.acquisition === "dia") {
    let best = -1;
    let bestD = Infinity;
    // rt is non-decreasing; walk outward from the first rt >= target - rtReach
    let i = lowerBoundRt(ix.rt, rt - rtReach);
    for (; i < ix.count && ix.rt[i] <= rt + rtReach; i++) {
      if (Number.isNaN(ix.isoLo[i]) || Number.isNaN(ix.isoHi[i])) continue;
      if (mz < ix.isoLo[i] || mz >= ix.isoHi[i]) continue;
      const d = Math.abs(ix.rt[i] - rt);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }
  let best = -1;
  let bestScore = Infinity;
  let i = lowerBoundRt(ix.rt, rt - rtReach);
  for (; i < ix.count && ix.rt[i] <= rt + rtReach; i++) {
    const pm = ix.precursorMz[i];
    if (Number.isNaN(pm)) {
      // isolation-target-only spectra (1.10): reachable by window bounds
      const inWin =
        !Number.isNaN(ix.isoLo[i]) &&
        !Number.isNaN(ix.isoHi[i]) &&
        mz >= ix.isoLo[i] &&
        mz < ix.isoHi[i];
      if (!inWin) continue;
    } else if (Math.abs(mz - pm) > mzReach) {
      continue;
    }
    const dr = (ix.rt[i] - rt) / rtReach;
    const dm = Number.isNaN(pm) ? 0 : (mz - pm) / mzReach;
    const score = dr * dr + dm * dm;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * Shift+drag box (1.1 item 3): DDA selects spectra whose precursor m/z and RT
 * fall inside; DIA selects a whole isolation window as soon as the box touches
 * it in m/z (user change 2026-12-01: DIA windows are wide - too wide to drag
 * across at high zoom - and the window, not the precursor, is the object), the
 * RT range still deciding which cycles are in. At most `cap` spectra (uncapped
 * by default; the caller caps at its own limit and says so): the ones nearest
 * the box centre in RT.
 */
export function boxSelect(
  ix: Ms2Index,
  mz0: number,
  mz1: number,
  rt0: number,
  rt1: number,
  acquisition: "dda" | "dia" | "unknown",
  cap = Number.POSITIVE_INFINITY,
): number[] {
  const [a0, a1] = mz0 <= mz1 ? [mz0, mz1] : [mz1, mz0];
  const [t0, t1] = rt0 <= rt1 ? [rt0, rt1] : [rt1, rt0];
  const hits: number[] = [];
  const first = lowerBoundRt(ix.rt, t0);
  for (let i = first; i < ix.count && ix.rt[i] <= t1; i++) {
    if (acquisition === "dia") {
      if (Number.isNaN(ix.isoLo[i]) || Number.isNaN(ix.isoHi[i])) continue;
      if (ix.isoLo[i] <= a1 && ix.isoHi[i] >= a0) hits.push(i); // touching the window selects it
    } else {
      const pm = ix.precursorMz[i];
      if (!Number.isNaN(pm) && pm >= a0 && pm <= a1) hits.push(i);
    }
  }
  if (hits.length <= cap) return hits;
  const mid = (t0 + t1) / 2;
  return hits
    .sort((x, y) => Math.abs(ix.rt[x] - mid) - Math.abs(ix.rt[y] - mid))
    .slice(0, cap)
    .sort((x, y) => x - y);
}

/**
 * `[` / `]` (1.1 item 4): DDA steps to the previous / next MS2 spectrum in
 * time; DIA stays in the same window and moves one cycle. -1 when none.
 */
export function stepSpectrum(
  ix: Ms2Index,
  current: number,
  dir: -1 | 1,
  acquisition: "dda" | "dia" | "unknown",
): number {
  if (current < 0 || current >= ix.count) return -1;
  if (acquisition !== "dia") {
    const n = current + dir;
    return n >= 0 && n < ix.count ? n : -1;
  }
  const w = ix.window[current];
  for (let i = current + dir; i >= 0 && i < ix.count; i += dir) {
    if (ix.window[i] === w) return i;
  }
  return -1;
}

/** View-derived reaches (1.3). */
export function reachFor(
  rtSpan: number,
  mzSpan: number,
  acquisition: "dda" | "dia" | "unknown",
): { rtReach: number; mzReach: number } {
  return {
    rtReach: Math.max(3, 0.03 * rtSpan),
    mzReach: acquisition === "dia" ? 0 : Math.max(0.02, 0.03 * mzSpan),
  };
}

/** A click selects a spectrum only when its marker is this close to the cursor (CSS px) ... */
export const CLICK_PX = 14;
/** ... and no other spectrum's marker is this close to it: zoomed in far enough to tell them
 *  apart (user, 2026-11-27). Also bounds the search: more candidates than this is crowded. */
export const DISTINCT_PX = 6;
const MAX_NEIGHBOURS = 2000;

/** The m/z where spectrum i is marked: its precursor, else its isolation window's centre;
 *  DIA windows are bands across m/z, so there it is the cursor's own m/z. */
function markMz(ix: Ms2Index, i: number, acquisition: "dda" | "dia" | "unknown", cursorMz: number): number {
  if (acquisition === "dia") return cursorMz;
  const pm = ix.precursorMz[i];
  return Number.isNaN(pm) ? (ix.isoLo[i] + ix.isoHi[i]) / 2 : pm;
}

/**
 * Whether a click at `cursor` (CSS px, ground m/z `cursorMz`) may select spectrum i (from
 * nearestSpectrum): its marker is within CLICK_PX of the cursor, and no other spectrum's
 * marker (DIA: the same window's other cycles) is within DISTINCT_PX of it.
 * `project` maps a ground point (m/z, RT) to CSS px, or null when it is behind the camera.
 */
export function clickableSpectrum(
  ix: Ms2Index,
  i: number,
  acquisition: "dda" | "dia" | "unknown",
  cursorMz: number,
  cursor: [number, number],
  project: (mz: number, rt: number) => [number, number] | null,
): boolean {
  if (i < 0) return false;
  const mz = markMz(ix, i, acquisition, cursorMz);
  const rt = ix.rt[i];
  const p = project(mz, rt);
  if (!p || Math.hypot(p[0] - cursor[0], p[1] - cursor[1]) > CLICK_PX) return false;
  // how much data DISTINCT_PX covers here, to bound the neighbour search
  const perPx = (dm: number, dr: number): number => {
    const q = project(mz + dm, rt + dr);
    const d = q ? Math.hypot(q[0] - p[0], q[1] - p[1]) : 0;
    return d > 0 ? (dm + dr) / d : Infinity;
  };
  const rtWin = DISTINCT_PX * perPx(0, 1);
  const mzWin = DISTINCT_PX * perPx(0.01, 0);
  let seen = 0;
  for (let j = lowerBoundRt(ix.rt, rt - rtWin); j < ix.count && ix.rt[j] <= rt + rtWin; j++) {
    if (j === i) continue;
    if (++seen > MAX_NEIGHBOURS) return false;
    if (acquisition === "dia") {
      if (ix.isoLo[j] !== ix.isoLo[i] || ix.isoHi[j] !== ix.isoHi[i]) continue;
    } else if (Math.abs(markMz(ix, j, acquisition, cursorMz) - mz) > mzWin) continue;
    const q = project(markMz(ix, j, acquisition, cursorMz), ix.rt[j]);
    if (q && Math.hypot(q[0] - p[0], q[1] - p[1]) < DISTINCT_PX) return false;
  }
  return true;
}

/** Merge neighbours (user, 2026-11-18): DDA repeats of one precursor are matched
 * within this many ppm ... */
export const MERGE_PPM = 10;
/** ... and within this many seconds of the selected spectrum. */
export const MERGE_RT_S = 60;
/** At most this many spectra in one merge (the selected one included). */
/** merging a DIA window across a long time range (flat gradients concentrate a
 * peptide in a few windows) needs hundreds of cycles (user change 2026-12-01) */
export const MERGE_MAX = 500;

/**
 * Spectra that can be merged with `anchor`, nearest first on each side.
 * DIA: the same isolation window in the cycles before and after (all of them;
 * the caller limits the count). DDA / unknown: other spectra of the same
 * precursor - within MERGE_PPM, the same charge when both are known, and within
 * MERGE_RT_S; a spectrum without a precursor m/z matches by identical isolation
 * window instead.
 */
export function mergeNeighbours(
  ix: Ms2Index,
  anchor: number,
  acquisition: "dda" | "dia" | "unknown",
): { before: number[]; after: number[] } {
  const before: number[] = [];
  const after: number[] = [];
  if (anchor < 0 || anchor >= ix.count) return { before, after };
  const lo = ix.isoLo[anchor];
  const hi = ix.isoHi[anchor];
  const sameWindow = (i: number): boolean => {
    if (acquisition === "dia" && ix.window[anchor] !== 0xffff) return ix.window[i] === ix.window[anchor];
    return Math.abs(ix.isoLo[i] - lo) < 1e-3 && Math.abs(ix.isoHi[i] - hi) < 1e-3;
  };
  if (acquisition === "dia") {
    for (let i = anchor - 1; i >= 0 && before.length < MERGE_MAX; i--) if (sameWindow(i)) before.push(i);
    for (let i = anchor + 1; i < ix.count && after.length < MERGE_MAX; i++) if (sameWindow(i)) after.push(i);
    return { before, after };
  }
  const pm = ix.precursorMz[anchor];
  const z = ix.charge[anchor];
  const rt = ix.rt[anchor];
  const match = (i: number): boolean => {
    if (Number.isNaN(pm)) return !Number.isNaN(lo) && sameWindow(i);
    const q = ix.precursorMz[i];
    if (Number.isNaN(q) || (Math.abs(q - pm) / pm) * 1e6 > MERGE_PPM) return false;
    return !(z > 0 && ix.charge[i] > 0 && ix.charge[i] !== z);
  };
  for (let i = anchor - 1; i >= 0 && rt - ix.rt[i] <= MERGE_RT_S; i--) if (match(i)) before.push(i);
  for (let i = anchor + 1; i < ix.count && ix.rt[i] - rt <= MERGE_RT_S; i++) if (match(i)) after.push(i);
  return { before, after };
}
