import type { Meta } from "../format/meta.ts";
import type { OrbitCamera } from "../camera/OrbitCamera.ts";
import type { WorldTransform } from "../coords.ts";
import { mzToWorld, rtToWorld, worldToMz, worldToRt } from "../coords.ts";

/**
 * F4: axis layout + renderers (C++ Landscape.cpp:542-760 addMarkers,
 * :1117/:1795 grid lines, Render.cpp:878-963 drawBaseMesh).
 * layoutAxes is pure (unit-testable); renderAxesDom paints the labels/titles;
 * the ground grid lines are GL and live in render/gridlines.ts.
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

export interface AxesLayout {
  mzLines: number[]; // m/z values (data units)
  rtLines: number[]; // time values (seconds)
  labels: { x: number; y: number; text: string; axis: "mz" | "rt" }[]; // CSS px
  titles: { x: number; y: number; angleDeg: number; text: string }[];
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

export function layoutAxes(input: AxesInput): AxesLayout {
  const { camera, transform: t, target, vp, viewW, viewH } = input;
  const region = visibleRegion(input);
  if (region.mz1 <= region.mz0 || region.rt1 <= region.rt0) {
    return { mzLines: [], rtLines: [], labels: [], titles: [] };
  }
  const { mz0, mz1, rt0, rt1 } = region;

  // the edge of the region nearer the camera (where labels sit)
  const eye = camera.eye();
  const eyeMz = worldToMz(eye[0], target.mz, t);
  const eyeRt = worldToRt(eye[2], target.rt, t);
  const mzNear = eyeMz >= (mz0 + mz1) / 2 ? mz1 : mz0;
  const rtNear = eyeRt >= (rt0 + rt1) / 2 ? rt1 : rt0;

  /** smallest 1/2/5*10^k step with lines >= 70 px apart at the label end */
  const pickStep = (
    lo: number,
    hi: number,
    pxGap: (a: number, b: number) => number,
  ): { step: number; gapPx: number } | null => {
    for (const step of stepCandidates()) {
      if (step > (hi - lo) * 4) break;
      const at = lo + (hi - lo) * 0.5; // measured along the label end
      const gap = pxGap(at, at + step);
      if (gap >= 70 || step > (hi - lo)) return { step, gapPx: gap };
    }
    return null;
  };

  const mzStep = pickStep(mz0, mz1, (a, b) => {
    const p = projectPx(vp, mzToWorld(a, target.mz, t), rtToWorld(rtNear, target.rt, t), viewW, viewH);
    const q = projectPx(vp, mzToWorld(b, target.mz, t), rtToWorld(rtNear, target.rt, t), viewW, viewH);
    return p && q ? Math.hypot(q[0] - p[0], q[1] - p[1]) : 0;
  });
  // time lines in minutes: candidates are 1/2/5*10^k minutes
  const rtStepMin = rt0 / 60 <= rt1 / 60 ? pickStep(rt0 / 60, rt1 / 60, (a, b) => {
    const p = projectPx(vp, mzToWorld(mzNear, target.mz, t), rtToWorld(a * 60, target.rt, t), viewW, viewH);
    const q = projectPx(vp, mzToWorld(mzNear, target.mz, t), rtToWorld(b * 60, target.rt, t), viewW, viewH);
    return p && q ? Math.hypot(q[0] - p[0], q[1] - p[1]) : 0;
  }) : null;

  const mzLines: number[] = [];
  if (mzStep) {
    for (let v = Math.ceil(mz0 / mzStep.step) * mzStep.step; v <= mz1 + mzStep.step * 1e-9; v += mzStep.step) {
      mzLines.push(v);
    }
  }
  const rtLines: number[] = [];
  if (rtStepMin) {
    for (let v = Math.ceil(rt0 / 60 / rtStepMin.step) * rtStepMin.step * 60; v <= rt1 + 1e-9; v += rtStepMin.step * 60) {
      rtLines.push(v);
    }
  }

  // numbers: project the two ends of each line (across the visible region),
  // clip to the stage inset by 10 px, take the end nearer the camera.
  const inset = 10;
  const camDist = (mz: number, rt: number): number => {
    const wx = mzToWorld(mz, target.mz, t);
    const wz = rtToWorld(rt, target.rt, t);
    return (wx - eye[0]) ** 2 + (eye[1] - 0) ** 2 + (wz - eye[2]) ** 2; // ground y = 0
  };
  const place = (
    axis: "mz" | "rt",
    values: number[],
    pt: (v: number, e: number) => [number, number], // world x,z of (value, end)
    farOf: (v: number) => { near: number; far: number },
  ): { x: number; y: number; text: string; axis: "mz" | "rt" }[] => {
    const out: { x: number; y: number; text: string; axis: "mz" | "rt" }[] = [];
    let lastX = NaN;
    let lastY = NaN;
    for (const v of values) {
      const { near, far } = farOf(v);
      const pa = projectPx(vp, ...pt(v, near), viewW, viewH);
      const pb = projectPx(vp, ...pt(v, far), viewW, viewH);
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
      const clipped =
        clip(-dx, pa[0] - inset) &&
        clip(dx, viewW - inset - pa[0]) &&
        clip(-dy, pa[1] - inset) &&
        clip(dy, viewH - inset - pa[1]);
      if (!clipped) continue;
      const qa: [number, number] = [pa[0] + t0 * dx, pa[1] + t0 * dy];
      const qb: [number, number] = [pa[0] + t1 * dx, pa[1] + t1 * dy];
      const aWasClipped = t0 > 1e-9;
      const bWasClipped = t1 < 1 - 1e-9;
      const nearEndIsA =
        axis === "mz" ? camDist(v, near) <= camDist(v, far) : camDist(near, v) <= camDist(far, v);
      let x: number;
      let y: number;
      if (nearEndIsA ? !aWasClipped : !bWasClipped) {
        // the nearer end is the data edge: 14 px beyond it along the line
        const base = nearEndIsA ? qa : qb;
        const other = nearEndIsA ? qb : qa;
        const ux0 = base[0] - other[0];
        const uy0 = base[1] - other[1];
        const len = Math.hypot(ux0, uy0) || 1;
        x = base[0] + 14 * (ux0 / len);
        y = base[1] + 14 * (uy0 / len);
      } else {
        // clipped by the stage border: just inside it
        const base = nearEndIsA ? qa : qb;
        const other = nearEndIsA ? qb : qa;
        const ux = other[0] - base[0];
        const uy = other[1] - base[1];
        const len = Math.hypot(ux, uy) || 1;
        x = base[0] + 4 * (ux / len);
        y = base[1] + 4 * (uy / len);
      }
      if (out.length && Math.hypot(x - lastX, y - lastY) < 40) continue;
      lastX = x;
      lastY = y;
      const step = axis === "mz" ? (mzStep?.step ?? 1) : (rtStepMin?.step ?? 1);
      out.push({ x, y, text: fmt(axis === "rt" ? v / 60 : v, step), axis });
    }
    return out;
  };

  const mzLabels = place("mz", mzLines, (v, e) => [mzToWorld(v, target.mz, t), rtToWorld(e, target.rt, t)], () => ({ near: rt0, far: rt1 }));
  const rtLabels = place("rt", rtLines, (v, e) => [mzToWorld(e, target.mz, t), rtToWorld(v, target.rt, t)], () => ({ near: mz0, far: mz1 }));
  const labels = [...mzLabels, ...rtLabels];

  // titles: midpoint of first and last number of an axis, 26 px further out,
  // rotated to the screen angle between them (hidden below two numbers)
  const titles: { x: number; y: number; angleDeg: number; text: string }[] = [];
  const title = (ls: typeof labels, text: string): void => {
    if (ls.length < 2) return;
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
    // "further out": along the line normal pointing away from the stage centre
    let nx = -uy;
    let ny = ux;
    if (nx * (mx - viewW / 2) + ny * (my - viewH / 2) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const px = mx + 26 * nx;
    const py = my + 26 * ny;
    let deg = (Math.atan2(uy, ux) * 180) / Math.PI;
    if (deg > 90) deg -= 180;
    if (deg < -90) deg += 180;
    titles.push({ x: px, y: py, angleDeg: deg, text });
  };
  title(mzLabels, "m/z");
  title(rtLabels, "time (min)");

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
      el.style.transform = "";
      el.style.left = `${l.x}px`;
      el.style.top = `${l.y}px`;
    } else {
      const t = layout.titles[i - layout.labels.length];
      el.className = "axis-title";
      el.textContent = t.text;
      el.style.transform = `rotate(${t.angleDeg.toFixed(2)}deg)`;
      el.style.left = `${t.x}px`;
      el.style.top = `${t.y}px`;
    }
  });
}
