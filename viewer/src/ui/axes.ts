import type { Meta } from "../format/meta.ts";
import { OrbitCamera } from "../camera/OrbitCamera.ts";
import type { WorldTransform } from "../coords.ts";
import { mzToWorld, rtToWorld, worldToMz, worldToRt } from "../coords.ts";

/**
 * F4: axis layout + renderers (C++ Landscape.cpp:542-760 addMarkers,
 * :1117/:1795 grid lines, Render.cpp:878-963 drawBaseMesh).
 * layoutAxes is pure (unit-testable) apart from the per-view AxesState it
 * remembers between frames; renderAxesDom paints the labels/titles; the ground
 * grid lines are GL and live in render/gridlines.ts.
 * Both the main view (m/z x time) and the ion-mobility view (m/z x 1/K0) use
 * this module; which is which is the `units` of an AxesInput.
 */

/** chain grouping key: a stage border, or which data/floor end the line runs to */
export type ScreenEdge = "left" | "right" | "top" | "bottom" | "rt-min" | "rt-max" | "mz-min" | "mz-max";
export interface LabelSpec {
  x: number;
  y: number;
  text: string;
  axis: "mz" | "rt";
  edge: ScreenEdge; // chain key
  flipX: boolean; // text grows leftward from x so near-right labels stay on stage
}
export interface TitleSpec {
  x: number; // centre of the (rotated) title text, stage px
  y: number;
  angleDeg: number;
  text: string;
}

/**
 * What the two ground axes are called and what units their numbers are in.
 * The main view draws m/z against time; the ion-mobility view draws m/z against
 * 1/K0, which travels through the same `rt` slot everywhere (coords.ts,
 * mobility.ts mobViewMeta). `rtScale` turns an `rt` data value into the number
 * printed on the axis: seconds -> minutes for time, 1 for 1/K0.
 */
export interface AxisUnits {
  mzTitle: string;
  rtTitle: string;
  rtScale: number;
}

export const TIME_AXES: AxisUnits = { mzTitle: "m/z", rtTitle: "time (min)", rtScale: 1 / 60 };
export const MOBILITY_AXES: AxisUnits = { mzTitle: "m/z", rtTitle: "1/K0", rtScale: 1 };

export interface AxesInput {
  meta: Meta;
  camera: OrbitCamera;
  transform: WorldTransform;
  target: { mz: number; rt: number };
  vp: ArrayLike<number>;
  viewW: number;
  viewH: number;
  /** axis names and number units; time axes when left out */
  units?: AxisUnits;
  /** the cross-frame cache of this view; the main view's own when left out */
  state?: AxesState;
}

export interface AxesLayout {
  mzLines: number[]; // m/z values (data units)
  rtLines: number[]; // second-axis values in data units (seconds, or 1/K0)
  labels: LabelSpec[]; // CSS px
  titles: TitleSpec[];
}

/** 1/2/5 x 10^k sequence ascending from the smallest representable step. */
function stepCandidates(): Generator<number> {
  return (function* () {
    for (let k = -6; k <= 9; k++) {
      for (const m of [1, 2, 5]) yield m * 10 ** k;
    }
  })();
}

function projectPx(vp: ArrayLike<number>, x: number, z: number, w: number, h: number): [number, number] | null {
  const cw = vp[3] * x + vp[11] * z + vp[15];
  if (cw <= 0) return null;
  const cx = (vp[0] * x + vp[8] * z + vp[12]) / cw;
  const cy = (vp[1] * x + vp[9] * z + vp[13]) / cw;
  return [((cx + 1) / 2) * w, ((1 - cy) / 2) * h];
}

const fmt = (v: number, step: number): string => {
  const dp = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  return v.toFixed(dp);
};

/**
 * Visible ground region: the four viewport-corner rays against y = 0
 * (a ray that misses the ground contributes the far data edge), bounding box
 * in data coordinates, intersected with the data bbox.
 */
export function visibleRegion(input: AxesInput): { mz0: number; mz1: number; rt0: number; rt1: number } {
  const { meta, camera, transform: t, target, viewW, viewH } = input;
  const corners: [number, number][] = [
    [0, 0],
    [viewW, 0],
    [0, viewH],
    [viewW, viewH],
  ];
  let mz0 = Infinity;
  let mz1 = -Infinity;
  let rt0 = Infinity;
  let rt1 = -Infinity;
  for (const [px, py] of corners) {
    const hit = camera.rayToGround(px, py, viewW, viewH);
    let mz: number;
    let rt: number;
    if (hit) {
      mz = worldToMz(hit.x, target.mz, t);
      rt = worldToRt(hit.z, target.rt, t);
    } else {
      // ray misses the ground plane: the far data edge in its direction
      const r = camera.ray(px, py, viewW, viewH);
      const dx = r ? r.d[0] : 0;
      const dz = r ? r.d[2] : 0;
      mz = dx >= 0 ? meta.mz_max : meta.mz_min;
      rt = dz >= 0 ? meta.rt_max : meta.rt_min;
    }
    mz0 = Math.min(mz0, mz);
    mz1 = Math.max(mz1, mz);
    rt0 = Math.min(rt0, rt);
    rt1 = Math.max(rt1, rt);
  }
  return {
    mz0: Math.max(mz0, meta.mz_min),
    mz1: Math.min(mz1, meta.mz_max),
    rt0: Math.max(rt0, meta.rt_min),
    rt1: Math.min(rt1, meta.rt_max),
  };
}

/**
 * What one view remembers between frames, so the grid and its numbers do not
 * flicker as the camera is nudged. Each view keeps its own (the main and
 * ion-mobility views lay out in the same frame and must not share it).
 */
export interface AxesState {
  /** step re-pick throttle (C++ caches its grid range between frames; ~250 ms) */
  lastStep: { mz?: { step: number | null; time?: number }; rt?: { step: number | null; time?: number } };
  lastEdge: { mz?: ScreenEdge; rt?: ScreenEdge };
  lastMzBottom?: boolean;
  /** the raised label row (CSS px) an axis was last numbered on, when the bottom border had too few lines */
  lastRow: { mz?: number; rt?: number };
}

export function newAxesState(): AxesState {
  return { lastStep: {}, lastEdge: {}, lastRow: {} };
}

/** the main view's cache, used by any layoutAxes call that names no state */
const mainAxesState = newAxesState();

/** fewest numbers on a chain before the bottom axis moves to a raised row */
const MIN_CHAIN = 2;

/** clear the main view's cross-frame caches (tests; also called on mode switches) */
export function resetAxesState(): void {
  mainAxesState.lastStep = {};
  mainAxesState.lastEdge = {};
  mainAxesState.lastMzBottom = undefined;
  mainAxesState.lastRow = {};
}

/** axis title text size, for keeping titles inside the stage (12 px monospace, index.html) */
const TITLE_CHAR_PX = 7.3;
const TITLE_H_PX = 14;
/** axis number text size (11 px monospace), for keeping titles clear of the numbers */
const LABEL_CHAR_PX = 6.7;
const LABEL_H_PX = 13;

export function layoutAxes(input: AxesInput): AxesLayout {
  const { meta, camera, transform: t, target, vp, viewW, viewH } = input;
  const units = input.units ?? TIME_AXES;
  const st = input.state ?? mainAxesState;
  /** data units -> the units an axis is numbered in */
  const unitScale = (axis: "mz" | "rt"): number => (axis === "rt" ? units.rtScale : 1);
  const eye = camera.eye();
  const region = visibleRegion(input);
  if (region.mz1 <= region.mz0 || region.rt1 <= region.rt0) {
    return { mzLines: [], rtLines: [], labels: [], titles: [] };
  }
  const { mz0, mz1, rt0, rt1 } = region;

  // the six frustum half-planes, y = 0: each is (a*x + c*z + d >= 0); rows
  // are (x, z, const) for x', y', z' and w' of the VP matrix
  const rows: [number, number, number][] = [
    [vp[0], vp[8], vp[12]],
    [vp[1], vp[9], vp[13]],
    [vp[2], vp[10], vp[14]],
  ];
  const wrow: [number, number, number] = [vp[3], vp[11], vp[15]];
  /** the on-screen ground segment of an axis line whose fixed world
   * coordinate is `fixed`, intersected with [sLo, sHi] in the varying world
   * coordinate (z for mz lines, x for rt lines); null when off screen */
  const frustumSpan = (axis: "mz" | "rt", fixed: number, sLo: number, sHi: number): [number, number] | null => {
    let lo = sLo;
    let hi = sHi;
    for (const r of rows) {
      for (const sign of [1, -1]) {
        const a = sign > 0 ? r[0] + wrow[0] : wrow[0] - r[0];
        const c = sign > 0 ? r[1] + wrow[1] : wrow[1] - r[1];
        const d = sign > 0 ? r[2] + wrow[2] : wrow[2] - r[2];
        const C = axis === "mz" ? c : a;
        const E = axis === "mz" ? a * fixed + d : c * fixed + d;
        if (C === 0) {
          if (E < 0) return null;
          continue;
        }
        const b = -E / C;
        if (C > 0) lo = Math.max(lo, b);
        else hi = Math.min(hi, b);
        if (lo > hi) return null;
      }
    }
    return [lo, hi];
  };

  /**
   * C++ rule (Landscape.cpp:1041-1057): the screen distance, measured AT THE
   * CAMERA TARGET, from the target to one step away along the axis; the first
   * candidate exceeding 30 px wins. Measuring at the target captures both the
   * sideways gap of parallel lines AND the depth-compressed spacing of lines
   * running away from the camera; sampling two lines at shared parameters
   * collapses to ~0 px when the view looks along the axis (the samples lie on
   * the sight line). The step is only re-picked every ~250 ms (the C++ caches
   * its range between frames for the same reason: no flicker on nudges).
   */
  const MIN_STEP_PX = 30;
  /**
   * The step is measured as if the camera were no lower than STEP_ELEV_FLOOR
   * (user: the grid thinned out as the elevation dropped). Looking at the
   * ground at a shallow angle squashes the lines that run across the view,
   * so a step measured at the real elevation grew ~1/sin(elevation); below
   * the floor the grid now keeps the step it had at the floor. The far lines
   * pack closer on screen instead (the nearest MAX_LINES are kept, see linesOf).
   */
  const STEP_ELEV_FLOOR = (25 * Math.PI) / 180;
  let vpStep: ArrayLike<number> = vp;
  if (camera.elevation < STEP_ELEV_FLOOR) {
    const c = new OrbitCamera();
    c.setDistance(camera.distance);
    c.setAzimuth(camera.azimuth);
    c.setElevation(STEP_ELEV_FLOOR);
    vpStep = c.viewProjection(viewW, viewH);
  }
  const stepGapAtTarget = (axis: "mz" | "rt", stepData: number): number => {
    const p0 = projectPx(vpStep, 0, 0, viewW, viewH); // camera target (world origin)
    const wx = axis === "mz" ? mzToWorld(target.mz + stepData, target.mz, t) : 0;
    const wz = axis === "rt" ? rtToWorld(target.rt + stepData, target.rt, t) : 0;
    const p1 = projectPx(vpStep, wx, wz, viewW, viewH);
    if (!p0) return 0;
    // one step toward the camera lands behind it: the lines are far apart here
    if (!p1) return Infinity;
    return Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  };

  /**
   * Smallest 1/2/5*10^k step whose lines are >= 30 px apart at the camera
   * target (C++ rule). fixes.md F1: never sparser than one line per sixteenth
   * of the whole file's extent - at least 16 grid lines across the file in
   * each direction, whatever the current view window.
   *
   * The step is NOT bounded by the visible region's span: below ~22.5°
   * elevation the horizon is on screen, the region reaches the far data edge,
   * and a "max 100 lines across the region" rule forced a step ~20x coarser
   * than the target needs (the grid went sparse, and the m/z numbers rose up
   * the screen or vanished, as an elevation change of a degree crossed that
   * threshold). The line count is bounded instead (user): when there are
   * more than MAX_LINES, the lines nearest the camera are kept - the grid
   * starts at the bottom of the screen and simply stops partway up, where the
   * far lines would be packed tight anyway.
   */
  const MIN_FILE_LINES = 16;
  const MAX_LINES = 1001;
  const pickStep = (lo: number, hi: number, axis: "mz" | "rt"): number | null => {
    const prev = st.lastStep[axis];
    if (prev !== undefined && performance.now() - (prev.time ?? 0) < 250) return prev.step;
    const sc = unitScale(axis);
    const fileSpan = (axis === "rt" ? meta.rt_max - meta.rt_min : meta.mz_max - meta.mz_min) * sc;
    const maxStep = fileSpan > 0 ? fileSpan / MIN_FILE_LINES : Infinity;
    let chosen: number | null = null;
    let widest: number | null = null;
    for (const step of stepCandidates()) {
      if (step > (hi - lo) * 4 || step > maxStep) break;
      widest = step;
      const gap = stepGapAtTarget(axis, step / sc);
      if (gap >= MIN_STEP_PX) {
        chosen = step;
        break;
      }
    }
    if (chosen === null) chosen = widest;
    st.lastStep[axis] = { step: chosen, time: performance.now() };
    return chosen;
  };

  const mzStep = pickStep(mz0, mz1, "mz");
  // the second axis is stepped in the unit it is numbered in (minutes, or 1/K0):
  // candidates are 1/2/5*10^k of that unit
  const rtScale = units.rtScale;
  const rtStepLabel = rt0 * rtScale <= rt1 * rtScale ? pickStep(rt0 * rtScale, rt1 * rtScale, "rt") : null;

  /**
   * Multiples of `step` in [lo, hi]; past MAX_LINES, the MAX_LINES nearest the
   * camera. Every line of one axis is the same distance from the eye along the
   * other axis, so the nearest ones are a contiguous run around `eyeAt` (the
   * eye's own coordinate on this axis), slid to stay inside [lo, hi].
   */
  const linesOf = (lo: number, hi: number, step: number, eyeAt: number): number[] => {
    let k0 = Math.ceil(lo / step - 1e-9);
    let k1 = Math.floor(hi / step + 1e-9);
    if (k1 - k0 + 1 > MAX_LINES) {
      const half = (MAX_LINES - 1) / 2;
      const kc = Math.min(Math.max(Math.round(eyeAt / step), k0 + half), k1 - half);
      k0 = kc - half;
      k1 = kc + half;
    }
    const out: number[] = [];
    for (let k = k0; k <= k1; k++) out.push(k * step);
    return out;
  };
  const eyeMz = worldToMz(eye[0], target.mz, t);
  const eyeRtLabel = worldToRt(eye[2], target.rt, t) * rtScale;
  const mzLines = mzStep !== null ? linesOf(mz0, mz1, mzStep, eyeMz) : [];
  const rtLines =
    rtStepLabel !== null
      ? linesOf(rt0 * rtScale, rt1 * rtScale, rtStepLabel, eyeRtLabel).map((m) => m / rtScale)
      : [];

  // numbers (G-fix3: dominant-edge chains): each axis labels its lines along
  // ONE stage edge - the edge that the most lines cross - instead of putting
  // each number at whichever end happens to be nearer the camera. The old
  // per-end choice made the label chain jump edges between frames (numbers
  // "bent" through the middle, axis titles teleported). Titles then follow
  // the chain, and the DOM renderer anchors text against the chain's edge so
  // right-edge numbers are not cut off by the window.
  const inset = 10;
  /** one axis line's on-screen ground segment, clipped to the inset stage */
  interface Seg {
    v: number;
    qa: [number, number];
    qb: [number, number];
    aClipped: boolean;
    bClipped: boolean;
    aEdge: ScreenEdge; // the data (floor) edge each end runs to
    bEdge: ScreenEdge;
    nearIsA: boolean; // end a is nearer the camera
  }
  const segments = (axis: "mz" | "rt", values: number[]): Seg[] => {
    const segs: Seg[] = [];
    for (const v of values) {
      const fixed = axis === "mz" ? mzToWorld(v, target.mz, t) : rtToWorld(v, target.rt, t);
      const sLo = axis === "mz" ? rtToWorld(meta.rt_min, target.rt, t) : mzToWorld(meta.mz_min, target.mz, t);
      const sHi = axis === "mz" ? rtToWorld(meta.rt_max, target.rt, t) : mzToWorld(meta.mz_max, target.mz, t);
      const sp = frustumSpan(axis, fixed, sLo, sHi);
      if (!sp) continue;
      const pa = projectPx(vp, ...(axis === "mz" ? ([fixed, sp[0]] as const) : ([sp[0], fixed] as const)), viewW, viewH);
      const pb = projectPx(vp, ...(axis === "mz" ? ([fixed, sp[1]] as const) : ([sp[1], fixed] as const)), viewW, viewH);
      if (!pa || !pb) continue;
      // Liang-Barsky clip to the inset stage rectangle
      let t0 = 0;
      let t1 = 1;
      const dx = pb[0] - pa[0];
      const dy = pb[1] - pa[1];
      const clip = (p: number, q: number): boolean => {
        if (p === 0) return q >= 0;
        const r = q / p;
        if (p < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
        return true;
      };
      if (!clip(-dx, pa[0] - inset) || !clip(dx, viewW - inset - pa[0]) || !clip(-dy, pa[1] - inset) || !clip(dy, viewH - inset - pa[1])) continue;
      const qa: [number, number] = [pa[0] + t0 * dx, pa[1] + t0 * dy];
      const qb: [number, number] = [pa[0] + t1 * dx, pa[1] + t1 * dy];
      const e0 = axis === "mz" ? worldToRt(sp[0], target.rt, t) : worldToMz(sp[0], target.mz, t);
      const e1 = axis === "mz" ? worldToRt(sp[1], target.rt, t) : worldToMz(sp[1], target.mz, t);
      const dd = (mz: number, rt: number): number =>
        (mzToWorld(mz, target.mz, t) - eye[0]) ** 2 + eye[1] ** 2 + (rtToWorld(rt, target.rt, t) - eye[2]) ** 2;
      const dA = axis === "mz" ? dd(v, e0) : dd(e0, v);
      const dB = axis === "mz" ? dd(v, e1) : dd(e1, v);
      segs.push({
        v,
        qa,
        qb,
        aClipped: t0 > 1e-9,
        bClipped: t1 < 1 - 1e-9,
        aEdge: axis === "mz" ? "rt-min" : "mz-min",
        bEdge: axis === "mz" ? "rt-max" : "mz-max",
        nearIsA: dA <= dB,
      });
    }
    return segs;
  };

  /** mean |sin| of the segments' screen angle: 1 = all vertical, 0 = all horizontal */
  const verticality = (segs: Seg[]): number => {
    let sum = 0;
    let n = 0;
    for (const g of segs) {
      const len = Math.hypot(g.qb[0] - g.qa[0], g.qb[1] - g.qa[1]);
      if (len < 1) continue;
      sum += Math.abs(g.qb[1] - g.qa[1]) / len;
      n++;
    }
    return n > 0 ? sum / n : 0.5;
  };

  /**
   * Label roles (axes fix 2): the axis whose lines run more upright on screen is
   * numbered along the BOTTOM (its lines' lower ends); the other along ONE SIDE,
   * the left unless too few of its lines end there (user, 2026-11-27). The previous rule
   * (label each axis on whichever stage edge most of its lines crossed) put m/z
   * numbers on the left edge when zoomed in, where perspective makes the near
   * m/z lines splay out through the side of the window.
   */
  type Role = "bottom" | "side";
  const place = (axis: "mz" | "rt", segs: Seg[], role: Role): LabelSpec[] => {
    const borderOf = (q: [number, number]): ScreenEdge | null => {
      const atL = q[0] <= inset + 2;
      const atR = q[0] >= viewW - inset - 2;
      const atT = q[1] <= inset + 2;
      const atB = q[1] >= viewH - inset - 2;
      if (role === "bottom") return atB ? "bottom" : atL ? "left" : atR ? "right" : atT ? "top" : null;
      return atL ? "left" : atR ? "right" : atB ? "bottom" : atT ? "top" : null;
    };
    type Line = { v: number; base: [number, number]; other: [number, number]; edge: ScreenEdge; clipped: boolean };
    /**
     * The lines' near ends along one chain (user, 2026-11-27): each line is numbered where it
     * ends towards `chain` (the window's bottom, left or right border), whether that end is on
     * the border itself or on the data edge, where the line stops before reaching it. The two
     * together are one continuous near boundary of the visible floor; numbering only the
     * border dropped every line that ended on a data edge crossing the window.
     */
    const collect = (chain: "bottom" | "left" | "right"): Line[] => {
      const out: Line[] = [];
      for (const g of segs) {
        let useA: boolean;
        if (chain === "bottom") useA = Math.abs(g.qa[1] - g.qb[1]) > 2 ? g.qa[1] > g.qb[1] : g.nearIsA;
        else useA = Math.abs(g.qa[0] - g.qb[0]) > 2 ? (chain === "left" ? g.qa[0] < g.qb[0] : g.qa[0] > g.qb[0]) : g.nearIsA;
        const base = useA ? g.qa : g.qb;
        const other = useA ? g.qb : g.qa;
        const clipped = useA ? g.aClipped : g.bClipped;
        // a line leaving through another border is not numbered
        if (clipped && borderOf(base) !== chain) continue;
        out.push({ v: g.v, base, other, edge: chain, clipped });
      }
      return out;
    };
    let lines: Line[];
    if (role === "bottom") lines = collect("bottom");
    else {
      // time (the side axis) on the left, as the user prefers, unless too few lines end there
      const left = collect("left");
      const right = collect("right");
      lines = left.length >= MIN_CHAIN || left.length >= right.length ? left : right;
    }
    // one chain per axis: of the edges at least MIN_CHAIN lines reach, the one
    // lowest on screen (nearest the camera); else the edge most lines reach.
    // (It was always the edge most lines reach: looking along an axis, the far
    // lines are packed tight, so more of them end on the far data edge than
    // cross the window border near the camera, and the numbers rode up towards
    // the horizon while the data still filled the bottom of the window.)
    const count = new Map<ScreenEdge, number>();
    for (const ln of lines) count.set(ln.edge, (count.get(ln.edge) ?? 0) + 1);
    const meanY = (edge: ScreenEdge): number => {
      let sum = 0;
      let n = 0;
      for (const ln of lines) {
        if (ln.edge !== edge) continue;
        sum += ln.base[1];
        n++;
      }
      return n > 0 ? sum / n : -Infinity;
    };
    const eligible = (edge: ScreenEdge): boolean => (count.get(edge) ?? 0) >= MIN_CHAIN;
    let best: ScreenEdge | undefined;
    for (const [edge, c] of count) {
      if (best === undefined) best = edge;
      else if (eligible(edge) !== eligible(best)) {
        if (eligible(edge)) best = edge;
      } else if (eligible(edge) ? meanY(edge) > meanY(best) : c > (count.get(best) ?? 0)) best = edge;
    }
    if (role === "bottom" && (best === undefined || (count.get(best) ?? 0) < MIN_CHAIN)) {
      // zoomed in at a low angle, perspective spreads the lines so far apart at
      // the bottom of the window that few reach the bottom border: number them
      // on a horizontal row a little higher up, the lowest one at least
      // MIN_CHAIN lines cross (the previous row is kept while it still works)
      const crossings = (y: number): typeof lines => {
        const out: typeof lines = [];
        for (const g of segs) {
          const ya = g.qa[1];
          const yb = g.qb[1];
          if ((ya - y) * (yb - y) > 0 || Math.abs(yb - ya) < 1e-6) continue;
          const f = (y - ya) / (yb - ya);
          const x = g.qa[0] + f * (g.qb[0] - g.qa[0]);
          if (x < inset + 20 || x > viewW - inset - 20) continue;
          const up = ya < yb ? g.qa : g.qb; // the end higher on screen
          out.push({ v: g.v, base: [x, y], other: up, edge: "bottom", clipped: true });
        }
        return out;
      };
      const yLow = viewH - inset - 2;
      const prevRow = st.lastRow[axis];
      let row: typeof lines | null = null;
      let rowY = NaN;
      if (prevRow !== undefined && prevRow <= yLow && crossings(prevRow).length >= MIN_CHAIN) {
        rowY = prevRow;
        row = crossings(prevRow);
      } else {
        for (let y = yLow; y >= viewH * 0.5; y -= 8) {
          const c = crossings(y);
          if (c.length >= MIN_CHAIN) {
            rowY = y;
            row = c;
            break;
          }
        }
      }
      if (row !== null && row.length > (best === undefined ? 0 : (count.get(best) ?? 0))) {
        st.lastRow[axis] = rowY;
        lines.length = 0;
        lines.push(...row);
        count.clear();
        count.set("bottom", row.length);
        best = "bottom";
      } else {
        delete st.lastRow[axis];
      }
    } else {
      delete st.lastRow[axis];
    }
    if (best === undefined) return [];
    const prev = st.lastEdge[axis];
    // the previous chain is kept while it is nearly as good, so nudges do not swap it
    if (prev !== undefined && prev !== best && (count.get(prev) ?? 0) > 0) {
      const keep = eligible(best)
        ? eligible(prev) && meanY(prev) >= meanY(best) - 40
        : (count.get(prev) ?? 0) >= (count.get(best) ?? 0) - 1;
      if (keep) best = prev;
    }
    st.lastEdge[axis] = best;
    const out: LabelSpec[] = [];
    let lastX = NaN;
    let lastY = NaN;
    for (const ln of lines) {
      if (ln.edge !== best) continue;
      // data edge (unclipped): 14 px beyond it; stage border: 4 px inside
      const ux = ln.base[0] - ln.other[0];
      const uy = ln.base[1] - ln.other[1];
      const len = Math.hypot(ux, uy) || 1;
      const d = ln.clipped ? -4 : 14;
      const x = ln.base[0] + d * (ux / len);
      const y = ln.base[1] + d * (uy / len);
      if (out.length && Math.hypot(x - lastX, y - lastY) < 40) continue;
      lastX = x;
      lastY = y;
      const step = axis === "mz" ? (mzStep ?? 1) : (rtStepLabel ?? 1);
      // left-side numbers on a data edge grow leftwards, away from the data (user, 2026-11-27:
      // they overlapped it); at the window's left border there is no room, so rightwards
      const growLeft = (best === "left" && !ln.clipped) || x > viewW - 60;
      out.push({ x, y, text: fmt(ln.v * unitScale(axis), step), axis, edge: best, flipX: growLeft });
    }
    return out;
  };

  const mzSegs = segments("mz", mzLines);
  const rtSegs = segments("rt", rtLines);
  // which axis gets the bottom: the more upright one, with hysteresis
  const vm = verticality(mzSegs);
  const vr = verticality(rtSegs);
  let mzBottom = vm >= vr;
  if (st.lastMzBottom !== undefined && st.lastMzBottom !== mzBottom && Math.abs(vm - vr) < 0.15) {
    mzBottom = st.lastMzBottom;
  }
  st.lastMzBottom = mzBottom;
  const mzLabels = place("mz", mzSegs, mzBottom ? "bottom" : "side");
  const rtLabels = place("rt", rtSegs, mzBottom ? "side" : "bottom");
  const labels = [...mzLabels, ...rtLabels];

  // titles: midpoint of first and last number of an axis, 26 px further out,
  // rotated to the screen angle between them (hidden below two numbers)
  const titles: TitleSpec[] = [];
  const title = (ls: typeof labels, text: string, role: Role): void => {
    if (ls.length < 2) return;
    if (role === "side") {
      // A side chain (time, usually) can bend round a corner of the data (the window border,
      // then a data edge): a title along the line from its first number to its last came out
      // tilted over the data (user, 2026-11-27). Level, like a column heading, just above the
      // top number (below the bottom one when there is no room above).
      const top = ls.reduce((a, b) => (b.y < a.y ? b : a));
      const bottom = ls.reduce((a, b) => (b.y > a.y ? b : a));
      const w = text.length * TITLE_CHAR_PX;
      const lw = top.text.length * LABEL_CHAR_PX;
      const cx = top.flipX ? top.x - lw / 2 : top.x + lw / 2; // over the top number's text
      let cy = top.y - 3 - TITLE_H_PX / 2;
      if (cy - TITLE_H_PX / 2 < 2) cy = bottom.y + LABEL_H_PX + 3 + TITLE_H_PX / 2;
      titles.push({
        x: Math.min(Math.max(cx, 2 + w / 2), viewW - 2 - w / 2),
        y: Math.min(Math.max(cy, 2 + TITLE_H_PX / 2), viewH - 2 - TITLE_H_PX / 2),
        angleDeg: 0,
        text,
      });
      return;
    }
    const a = ls[0];
    const b = ls[ls.length - 1];
    let ux = b.x - a.x;
    let uy = b.y - a.y;
    const len = Math.hypot(ux, uy);
    if (len < 1e-6) return;
    ux /= len;
    uy /= len;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    let deg = (Math.atan2(uy, ux) * 180) / Math.PI;
    if (deg > 90) deg -= 180;
    if (deg < -90) deg += 180;
    // the title is centred on (x, y) (renderAxesDom); its half extent on screen
    const w = text.length * TITLE_CHAR_PX;
    const rad = (deg * Math.PI) / 180;
    const hx = Math.abs(Math.cos(rad)) * (w / 2) + Math.abs(Math.sin(rad)) * (TITLE_H_PX / 2);
    const hy = Math.abs(Math.sin(rad)) * (w / 2) + Math.abs(Math.cos(rad)) * (TITLE_H_PX / 2);
    const fits = (x: number, y: number): boolean => x - hx >= 2 && x + hx <= viewW - 2 && y - hy >= 2 && y + hy <= viewH - 2;
    // outward: along the chain's normal, away from the stage centre
    let nx = -uy;
    let ny = ux;
    if (nx * (mx - viewW / 2) + ny * (my - viewH / 2) < 0) {
      nx = -nx;
      ny = -ny;
    }
    // Outside the numbers when there is room (a chain on a data edge inside the window);
    // when the numbers sit on the window's border there is none (user, 2026-11-27: titles
    // were cut off), so inside them; either way clear of the numbers' text, and never past
    // the window.
    // how far the numbers' text reaches past their anchors, outward and inward along n
    let out = 0;
    let inn = 0;
    for (const l of ls) {
      const lw = l.text.length * LABEL_CHAR_PX;
      const x0 = l.flipX ? l.x - lw : l.x;
      for (const [cx, cy] of [[x0, l.y], [x0 + lw, l.y], [x0, l.y + LABEL_H_PX], [x0 + lw, l.y + LABEL_H_PX]]) {
        const d = (cx - l.x) * nx + (cy - l.y) * ny;
        out = Math.max(out, d);
        inn = Math.max(inn, -d);
      }
    }
    const halfT = TITLE_H_PX / 2;
    let x = mx + (out + 6 + halfT) * nx;
    let y = my + (out + 6 + halfT) * ny;
    if (!fits(x, y)) {
      x = mx - (inn + 6 + halfT) * nx;
      y = my - (inn + 6 + halfT) * ny;
    }
    x = Math.min(Math.max(x, 2 + hx), viewW - 2 - hx);
    y = Math.min(Math.max(y, 2 + hy), viewH - 2 - hy);
    titles.push({ x, y, angleDeg: deg, text });
  };
  title(mzLabels, units.mzTitle, mzBottom ? "bottom" : "side");
  title(rtLabels, units.rtTitle, mzBottom ? "side" : "bottom");

  return { mzLines, rtLines, labels, titles };
}

/** DOM renderer: numbers + rotated titles (reuses nodes across frames). */
export function renderAxesDom(container: HTMLElement, layout: AxesLayout): void {
  const want = layout.labels.length + layout.titles.length;
  while (container.childElementCount < want) container.append(document.createElement("div"));
  while (container.childElementCount > want) container.lastElementChild?.remove();
  const els = Array.from(container.children) as HTMLElement[];
  els.forEach((el, i) => {
    if (i < layout.labels.length) {
      const l = layout.labels[i];
      el.className = `label label-${l.axis}`;
      el.textContent = l.text;
      // anchor against the chain edge so stage-edge numbers stay fully visible
      el.style.transform = l.flipX ? "translateX(-100%)" : "";
      el.style.left = `${l.x}px`;
      el.style.top = `${l.y}px`;
    } else {
      const t = layout.titles[i - layout.labels.length];
      el.className = "axis-title";
      el.textContent = t.text;
      // centred on (x, y), then turned (layoutAxes keeps the turned text inside the stage)
      el.style.transform = `translate(-50%, -50%) rotate(${t.angleDeg.toFixed(2)}deg)`;
      el.style.left = `${t.x}px`;
      el.style.top = `${t.y}px`;
    }
  });
}
