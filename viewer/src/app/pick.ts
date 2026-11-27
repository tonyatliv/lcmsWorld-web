// Picking glue: turns a screen position into the data point under it, using the live
// view state. The maths (ray march, nearest point, surface height) lives in pick/;
// this module only gathers its inputs from the open file and camera (PLAN_ORGANIZE O3b).
import { HEIGHT, makeTransform, mzToWorld, rtToWorld, stretchScale } from "../coords.ts";
import { march, type MarchHit } from "../pick/march.ts";
import { nearest, type PickResult } from "../pick/nearest.ts";
import { heightAt, type SurfaceCtx } from "../pick/surface.ts";
import { tOf } from "../render/GridRenderer.ts";
import { stickHalfMz } from "../render/scene.ts";
import { canvas, state, viewMeta } from "./state.ts";

export function pickSurfaceCtx(worldPerMz: number): SurfaceCtx | null {
  if (!state.file || !state.cache) return null;
  return {
    tidx: state.file.tidx,
    scans: state.file.scans,
    meta: viewMeta(),
    cache: state.cache,
    transform: makeTransform(viewMeta(), state.ui.sx, state.ui.sz),
    target: state.target,
    ui: { gain: state.ui.gain, clampN: state.ui.clampN, mode: state.ui.mode, sy: state.ui.sy },
    stickHalfMz: stickHalfMz(state, canvas, worldPerMz),
    zeroGap: state.ui.zeroGap,
    drawList: state.lastDraw,
  };
}

function marchHit(ctx: SurfaceCtx, px: number, py: number): MarchHit | null {
  if (!canvas) return null;
  const ray = state.camera.ray(px, py, canvas.clientWidth, canvas.clientHeight);
  if (!ray) return null;
  const t = ctx.transform;
  const maxY = tOf(state.ui.clampN, state.ui.mode, ctx.meta.intensity_max) * HEIGHT * stretchScale(state.ui.sy);
  const box = [
    mzToWorld(ctx.meta.mz_min, state.target.mz, t),
    mzToWorld(ctx.meta.mz_max, state.target.mz, t),
    0,
    maxY,
    rtToWorld(ctx.meta.rt_min, state.target.rt, t),
    rtToWorld(ctx.meta.rt_max, state.target.rt, t),
  ];
  return march(ctx, { o: ray.o, d: ray.d, worldBox: box, transform: t, target: state.target });
}

export function doPick(px: number, py: number): PickResult | null {
  if (!canvas || !state.file || !state.cache) return null;
  const vp = state.camera.viewProjection(canvas.clientWidth, canvas.clientHeight) as unknown as Float32Array;
  const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
  const ctx = pickSurfaceCtx(t.kx * t.sx);
  if (!ctx) return null;
  const hit = marchHit(ctx, px, py);
  if (!hit) return null;
  return nearest(
    {
      tidx: state.file.tidx,
      scans: state.file.scans,
      meta: viewMeta(),
      cache: state.cache,
      transform: ctx.transform,
      target: state.target,
      ui: ctx.ui,
      vp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
      cursor: [px, py],
    },
    hit,
    state.lastDraw,
  );
}

let markerEl: HTMLDivElement | null = null;

/** D2 marker: one small "+" centred on the exact data point (screen element). */
export function updateMarker(vp: Float32Array): void {
  if (!markerEl) {
    markerEl = document.createElement("div");
    markerEl.id = "pick-marker";
    markerEl.appendChild(document.createElement("i"));
    markerEl.appendChild(document.createElement("i"));
    document.getElementById("stage")!.appendChild(markerEl);
  }
  const p = state.pick;
  if (!p || !p.exact || !canvas) {
    markerEl.hidden = true;
    return;
  }
  const [x, y, z] = p.world;
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (!(w > 0)) {
    markerEl.hidden = true;
    return;
  }
  const cx = ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w) * 0.5 + 0.5;
  const cy = ((vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w) * 0.5 + 0.5;
  const px = cx * canvas.clientWidth;
  const py = (1 - cy) * canvas.clientHeight;
  if (!(px >= 0 && px < canvas.clientWidth && py >= 0 && py < canvas.clientHeight)) {
    markerEl.hidden = true;
    return;
  }
  markerEl.hidden = false;
  markerEl.style.left = `${px - 4.5}px`;
  markerEl.style.top = `${py - 4.5}px`;
}

/** N3: surface height query with the transform and pick context built once. */
export function makeSurfaceTop(): ((mz: number, rt: number) => number | null) | null {
  const t = state.file ? makeTransform(viewMeta(), state.ui.sx, state.ui.sz) : null;
  const ctx = t ? pickSurfaceCtx(t.kx * t.sx) : null;
  if (!ctx) return null;
  return (mz, rt) => heightAt(ctx, mz, rt)?.y ?? null;
}

// F7: project a data position (mz, rt, world height y) to stage pixels (e2e probes)
/** N3: projection of data positions to stage pixels, with the transform and matrix built once. */
export function makeProjector(): ((mz: number, rt: number, y: number) => [number, number] | null) | null {
  if (!canvas || !state.file) return null;
  const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  const vp = state.camera.viewProjection(cw, ch);
  const tmz = state.target.mz;
  const trt = state.target.rt;
  return (mz, rt, y) => {
    const x = mzToWorld(mz, tmz, t);
    const z = rtToWorld(rt, trt, t);
    const px = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
    const py = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
    const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    if (!(w > 0)) return null;
    return [((px / w) * 0.5 + 0.5) * cw, (1 - ((py / w) * 0.5 + 0.5)) * ch];
  };
}
export function projectData(mz: number, rt: number, y: number): [number, number] | null {
  return makeProjector()?.(mz, rt, y) ?? null;
}
