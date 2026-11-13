import type { Meta } from "../format/meta.ts";
import type { OrbitCamera } from "../camera/OrbitCamera.ts";
import type { WorldTransform } from "../coords.ts";
import { mzToWorld, rtToWorld } from "../coords.ts";

/**
 * Axis labels and tick marks along the two near ground edges (S12 step 3).
 * HTML elements positioned from projected world points; hidden off-screen.
 * The label count is small (< ~40), so a full rebuild per rendered frame is
 * the simplest correct implementation.
 */

export interface AxesInput {
  meta: Meta;
  camera: OrbitCamera;
  transform: WorldTransform;
  target: { mz: number; rt: number };
  vp: ArrayLike<number>;
  viewW: number;
  viewH: number;
}

/** Smallest 1/2/5 x 10^k step giving at most `maxTicks` ticks over `span`. */
export function niceStep(span: number, maxTicks: number): number {
  if (span <= 0 || maxTicks < 2) return span;
  const raw = span / maxTicks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) {
    if (raw <= m * pow) return m * pow;
  }
  return 10 * pow;
}

export function tickValues(min: number, max: number, maxTicks: number): { values: number[]; step: number } {
  const step = niceStep(max - min, maxTicks);
  const values: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) {
    values.push(v);
  }
  return { values, step };
}

function fmtNumber(v: number, step: number): string {
  const dp = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  return v.toFixed(dp);
}

function projectPx(vp: ArrayLike<number>, x: number, z: number, w: number, h: number): [number, number] | null {
  const cw = vp[3] * x + vp[11] * z + vp[15];
  if (cw <= 0) return null;
  const cx = (vp[0] * x + vp[8] * z + vp[12]) / cw;
  const cy = (vp[1] * x + vp[9] * z + vp[13]) / cw;
  return [((cx + 1) / 2) * w, ((1 - cy) / 2) * h];
}

export function updateAxes(container: HTMLElement, input: AxesInput): void {
  const { meta, camera, transform, target, vp, viewW, viewH } = input;
  container.textContent = "";

  const eye = camera.eye();
  const x0 = mzToWorld(meta.mz_min, target.mz, transform);
  const x1 = mzToWorld(meta.mz_max, target.mz, transform);
  const z0 = rtToWorld(meta.rt_min, target.rt, transform);
  const z1 = rtToWorld(meta.rt_max, target.rt, transform);
  const xEdge = eye[0] >= (x0 + x1) / 2 ? x1 : x0; // nearer m/z edge
  const zEdge = eye[2] >= (z0 + z1) / 2 ? z1 : z0; // nearer time edge

  const edgePx = (ax: number, az: number, bx: number, bz: number): number => {
    const p = projectPx(vp, ax, az, viewW, viewH);
    const q = projectPx(vp, bx, bz, viewW, viewH);
    return p && q ? Math.hypot(q[0] - p[0], q[1] - p[1]) : 0;
  };

  const add = (x: number, y: number, text: string, cls: string): void => {
    const el = document.createElement("div");
    el.className = cls;
    el.textContent = text;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    container.append(el);
  };
  const onscreen = (p: [number, number] | null): p is [number, number] =>
    p !== null && p[0] >= 8 && p[0] <= viewW - 8 && p[1] >= 4 && p[1] <= viewH - 6;

  const mzTicks = tickValues(meta.mz_min, meta.mz_max, Math.max(2, Math.floor(edgePx(xEdge, z0, xEdge, z1) / 90)));
  for (const mz of mzTicks.values) {
    const wx = mzToWorld(mz, target.mz, transform);
    const p = projectPx(vp, wx, zEdge, viewW, viewH);
    if (!onscreen(p)) continue;
    add(p[0], p[1], "", "tick tick-mz");
    if (!onscreen([p[0] - 18, p[1] + 6])) continue;
    add(p[0] - 18, p[1] + 6, fmtNumber(mz, mzTicks.step), "label label-mz");
  }

  const rtTicks = tickValues(meta.rt_min / 60, meta.rt_max / 60, Math.max(2, Math.floor(edgePx(x0, zEdge, x1, zEdge) / 90)));
  for (const min of rtTicks.values) {
    const wz = rtToWorld(min * 60, target.rt, transform);
    const p = projectPx(vp, xEdge, wz, viewW, viewH);
    if (!onscreen(p)) continue;
    add(p[0], p[1], "", "tick tick-rt");
    if (!onscreen([p[0] + 6, p[1] - 8])) continue;
    add(p[0] + 6, p[1] - 8, fmtNumber(min, rtTicks.step), "label label-rt");
  }

  add(8, viewH - 40, "m/z", "axis-title");
  add(viewW - 100, viewH - 40, "time (min)", "axis-title");
}
