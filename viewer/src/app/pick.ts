// Picking glue: turns a screen position into the data point under it, using the live
// view state. The point under the cursor comes from the depth of what was drawn there
// (depth pick: maths in pick/depth.ts, GL in render/depthPick.ts), the data point from
// nearest() (pick/nearest.ts); this module gathers their inputs from the open file and camera.
import { CAMERA_FOV_Y } from "../camera/OrbitCamera.ts";
import { HEIGHT, makeTransform, mzToWorld, rtToWorld, stretchScale, worldToMz, worldToRt, type WorldTransform } from "../coords.ts";
import { insideSurface, invertVp, nearestDepth, pickMatrix, PICK_WINDOW, tilesUnderWindow, unprojectDepth, windowPixelNdc, type PickWindow } from "../pick/depth.ts";
import { nearest, pointUnderHit, type PickResult } from "../pick/nearest.ts";
import { heightAt, type SurfaceCtx } from "../pick/surface.ts";
import { tOf } from "../render/GridRenderer.ts";
import { drawGrid, stickHalfMz } from "../render/scene.ts";
import type { LcmsFile } from "../format/open.ts";
import { canvas, state, viewMeta } from "./state.ts";
import { settings } from "../ui/settings.ts";

export function pickSurfaceCtx(worldPerMz: number): SurfaceCtx | null {
  if (!state.file || !state.cache) return null;
  return {
    tidx: state.file.tidx,
    scans: state.file.scans,
    meta: viewMeta(),
    cache: state.cache,
    transform: makeTransform(viewMeta(), state.ui.sx, state.ui.sz),
    target: state.target,
    ui: { gain: state.ui.gain, clampN: state.ui.clampN, mode: state.ui.mode, sy: state.ui.sy, floor: settings().floorMain },
    stickHalfMz: stickHalfMz(state, canvas, worldPerMz),
    zeroGap: state.ui.zeroGap,
    drawList: state.lastDraw,
  };
}

/** Everything needed to turn the pick window's pixels into a pick, fixed when the pass is drawn. */
interface PickRequest {
  file: LcmsFile;
  cursor: [number, number]; // CSS px in the canvas
  win: PickWindow;
  vp: Float32Array;
  invVp: Float64Array;
  viewW: number;
  viewH: number;
  target: { mz: number; rt: number };
  transform: WorldTransform;
  /** the ground point under the cursor, used when no tile was drawn in the window */
  ground: [number, number, number] | null;
  eye: [number, number, number]; // camera position, camera-relative world
}

/** Draw the depth-pick pass for CSS pixel (px, py) of the current view; null without a file or GPU. */
function drawPickPass(px: number, py: number): PickRequest | null {
  const gpu = state.gpu;
  if (!canvas || !gpu || !state.file || !state.cache || canvas.clientWidth === 0 || canvas.clientHeight === 0) return null;
  const viewW = canvas.clientWidth;
  const viewH = canvas.clientHeight;
  const vp = state.camera.viewProjection(viewW, viewH) as unknown as Float32Array;
  const invVp = invertVp(vp);
  if (!invVp) return null;
  const vm = viewMeta();
  const t = makeTransform(vm, state.ui.sx, state.ui.sz);
  const target = { ...state.target };
  const win: PickWindow = {
    cx: (px * canvas.width) / viewW,
    cy: (py * canvas.height) / viewH,
    size: PICK_WINDOW,
    bufferW: canvas.width,
    bufferH: canvas.height,
  };
  const tidx = state.file.tidx;
  const maxHeight = tOf(state.ui.clampN, state.ui.mode, vm.intensity_max) * HEIGHT * stretchScale(state.ui.sy);
  const only = tilesUnderWindow(
    state.drawItems.map(({ idx }) => ({
      idx,
      box: [
        mzToWorld(tidx.mzMin[idx], target.mz, t),
        mzToWorld(tidx.mzMax[idx], target.mz, t),
        rtToWorld(tidx.rtMin[idx], target.rt, t),
        rtToWorld(tidx.rtMax[idx], target.rt, t),
      ] as [number, number, number, number],
    })),
    maxHeight,
    vp,
    win,
  );
  const pvp = pickMatrix(vp, win) as unknown as Float32Array;
  gpu.picker.render(() => drawGrid(state, canvas, viewMeta, pvp, t, { pickDepth: true, only }), [canvas.width, canvas.height]);
  const g = state.camera.rayToGround(px, py, viewW, viewH);
  return {
    file: state.file,
    cursor: [px, py],
    win,
    vp,
    invVp,
    viewW,
    viewH,
    target,
    transform: t,
    ground: g ? [g.x, 0, g.z] : null,
    eye: Array.from(state.camera.eye()) as [number, number, number],
  };
}

/**
 * The pick for a request's pixels: the nearest drawn depth in the window (else the ground
 * under the cursor); the data point whose drawn shape that is; on bare ground or a grid
 * tile, nearest() instead.
 */
function resolvePick(req: PickRequest, pixels: Uint8Array): PickResult | null {
  if (!state.cache || state.file !== req.file) return null;
  const nd = nearestDepth(pixels, req.win.size);
  let world: [number, number, number] | null = req.ground;
  if (nd) {
    const [nx, ny] = windowPixelNdc(req.win, nd.ix, nd.iy);
    const onSurface = unprojectDepth(req.invVp, nx, ny, nd.depth);
    world = onSurface && insideSurface(req.eye, onSurface, req.viewH, CAMERA_FOV_Y);
  }
  if (!world) return null;
  const hit = {
    world,
    mz: worldToMz(world[0], req.target.mz, req.transform),
    rt: worldToRt(world[2], req.target.rt, req.transform),
  };
  if (nd) {
    const sctx = pickSurfaceCtx(req.transform.kx * req.transform.sx);
    const own = sctx && pointUnderHit(sctx, hit);
    if (own) return own;
  }
  return nearest(
    {
      tidx: req.file.tidx,
      scans: req.file.scans,
      meta: viewMeta(),
      cache: state.cache,
      transform: req.transform,
      target: req.target,
      ui: { gain: state.ui.gain, clampN: state.ui.clampN, mode: state.ui.mode, sy: state.ui.sy, floor: settings().floorMain },
      vp: req.vp,
      viewW: req.viewW,
      viewH: req.viewH,
      cursor: req.cursor,
    },
    hit,
    state.lastDraw,
  );
}

/**
 * The data point under CSS pixel (px, py): draw the pick pass and read it back at once.
 * The read waits for the GPU to finish the frame queued before it, as the C++ viewer's does;
 * an asynchronous read would not help here, since browsers only signal it once a new frame
 * is presented, so waiting for it means drawing extra frames (DECISIONS.md 2026-11-27).
 */
export function doPick(px: number, py: number): PickResult | null {
  const t0 = performance.now();
  const req = drawPickPass(px, py);
  const pick = req ? resolvePick(req, state.gpu!.picker.read()) : null;
  state.lastPickMs = performance.now() - t0;
  return pick;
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
