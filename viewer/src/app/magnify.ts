// "Magnify": an alternative way to see ion mobility, inside the main view. A lens around
// the screen centre stretches the time axis by a factor M over a few MS1 frames; inside
// it each frame's summed spectrum is replaced by its mobility slabs, laid side by side
// across the frame's own time interval (1/K0 increasing with time), so the frame opens
// up into its mobility scans. The data beyond the lens is pushed outwards, so the
// landscape stays continuous, and panning moves the data through the lens.
//
// The warp itself is in the shaders (render/shaders.ts WARP_FN); this module sets its
// uniform each frame (state.warp), animates M, fetches the frames under the lens from its
// own mobility worker, keeps each frame's slabs on the GPU (so panning only fetches the
// frames entering the lens) and draws them with the main view's ExactRenderer, in their
// own colour map on their own ground colour.
//
// Not warped yet (prototype): picking and the information panel's retention time, the
// annotation labels and the time-axis numbers (both hidden while the lens is open).
import { mzToWorld, rtToWorld, stretchScale, type WorldTransform } from "../coords.ts";
import type { Meta } from "../format/meta.ts";
import type { LcmsFile, MobilityData } from "../format/open.ts";
import { MOBILITY_CONFIG } from "../mobility/config.ts";
import { HEIGHT } from "../render/GridRenderer.ts";
import { RAMP_SIZE } from "../render/rampData.ts";
import type { TileBuffers } from "../render/ExactRenderer.ts";
import { groundQuad } from "../render/scene.ts";
import { MAGNIFY_FRAME_CHOICES, saveSettings, settings } from "../ui/settings.ts";
import type { MobilityInitMsg, MobilityLensMsg, MobilityLensReply } from "../workers/mobilityWorker.ts";
import { requestRender, showBanner, state } from "./state.ts";

/** Tunable numbers of the lens. */
export const MAGNIFY_CONFIG = {
  frameChoices: MAGNIFY_FRAME_CHOICES,
  factorMin: 1,
  factorMax: 1000,
  /** one Shift+wheel step multiplies or divides the stretch by this */
  wheelStep: 1.2,
  /** colour map of the slabs inside the lens (0..1 along the height scale), warm so the
   * lens's mobility data reads as different from the landscape's blue-green summed MS1 */
  lensRamp: [
    [0.0, "#3b0f70"],
    [0.3, "#8c2981"],
    [0.55, "#de4968"],
    [0.8, "#fe9f6d"],
    [1.0, "#fcfdbf"],
  ] as [number, string][],
  /** the lens's ground colours, alternating frame by frame so each MS1 frame's strip is
   * visible (entry 0 of the lens colour map, so slab bases merge into them) */
  lensGround: ["#c4b2cf", "#ab95ba"],
  /** frames fetched beyond each side of the lens, so panning finds them ready */
  prefetchFrames: 1,
  /** frames' slab sets kept on the GPU, all split levels counted (least recently drawn
   * dropped first) */
  cacheFrames: 48,
  /** time constant of the open/close animation, seconds */
  animSeconds: 0.15,
  /** M below this counts as closed */
  offBelow: 1.001,
};

interface LensFrameTimes {
  scanId: number[]; // SCAN row of each MS1 frame with a mobility block, in time order
  lo: number[]; // the time interval each frame owns (midpoints to its neighbours), seconds
  hi: number[];
  spacing: number; // median time between frames, seconds
}

/** one frame's slabs at one split level on the GPU; instances are relative to
 * (mzOrigin, rtOrigin) */
interface CachedFrame {
  scanId: number;
  group: number; // scans summed per slab
  mzBin: number;
  buf: TileBuffers;
  mzOrigin: number;
  rtOrigin: number;
  rtEnd: number;
  nPoints: number;
  lastUsed: number;
}

let worker: Worker | null = null;
let times: LensFrameTimes | null = null;
let mzSlope = 0; // the m/z model's slope, for the join distance between TOF bins
const cache = new Map<string, CachedFrame>(); // by frameKey()
let nScans = 0; // mobility scans per frame
let inFlight: { id: number; group: number; mzBin: number } | null = null;
let nextId = 0;
let useCounter = 0;
let curM = 1;
let lastT = 0;
let lensRamp: { gl: WebGL2RenderingContext; tex: WebGLTexture[] } | null = null;

/** Starts the lens's worker for a file with mobility data (called by app/mobility.ts). */
export function setupMagnify(file: LcmsFile, mob: MobilityData, source: MobilityInitMsg["source"]): void {
  disposeMagnify();
  times = frameTimes(file, mob);
  mzSlope = mob.meta.mz_model.slope;
  nScans = mob.oneOverK0.length;
  if (times.scanId.length === 0) return;
  const w = new Worker(new URL("../workers/mobilityWorker.ts", import.meta.url), { type: "module" });
  w.onmessage = (ev: MessageEvent<MobilityLensReply>) => handleReply(w, ev.data);
  w.onerror = (ev: ErrorEvent) => {
    if (w !== worker) return;
    inFlight = null;
    showBanner(`magnify worker error: ${ev.message || "unknown error"}`);
  };
  const init: MobilityInitMsg = {
    kind: "init",
    source,
    mzIntercept: mob.meta.mz_model.intercept,
    mzSlope: mob.meta.mz_model.slope,
    oneOverK0: mob.oneOverK0,
    records: mob.records,
  };
  w.postMessage(init);
  worker = w;
}

export function disposeMagnify(): void {
  worker?.terminate();
  worker = null;
  times = null;
  clearCache();
  inFlight = null;
  curM = 1;
  state.warp = [0, 0, 1, 0];
}

function clearCache(): void {
  for (const c of cache.values()) state.exact?.freeTileBuffers(c.buf);
  cache.clear();
}

/** Shift+wheel: one step more (dir > 0) or less stretch; opens the lens if it was closed. */
export function adjustMagnify(dir: number): boolean {
  if (!times) return false;
  const s = settings();
  const from = s.magnify ? s.magnifyFactor : MAGNIFY_CONFIG.factorMin;
  const f = from * MAGNIFY_CONFIG.wheelStep ** Math.sign(dir);
  const factor = Math.min(MAGNIFY_CONFIG.factorMax, Math.max(MAGNIFY_CONFIG.factorMin, f));
  saveSettings({ ...s, magnify: true, magnifyFactor: factor });
  return true;
}

export function toggleMagnify(): void {
  if (!times) return;
  saveSettings({ ...settings(), magnify: !settings().magnify });
  requestRender();
}

/** true while the lens is open or opening/closing */
export function magnifyActive(): boolean {
  return curM > MAGNIFY_CONFIG.offBelow;
}

/** the lens's current time stretch (1 when closed), for panning at the stretched scale */
export function magnifyStretch(): number {
  return magnifyActive() ? curM : 1;
}

/** Each MS1 frame owns the time between the midpoints to its neighbours. */
function frameTimes(file: LcmsFile, mob: MobilityData): LensFrameTimes {
  const rts = file.scans.rt;
  const rows = mob.records.map((r) => r.scanId).sort((a, b) => rts[a] - rts[b]);
  const rt = rows.map((s) => rts[s]);
  const gaps = rt.slice(1).map((v, i) => v - rt[i]).sort((a, b) => a - b);
  const spacing = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : 1;
  const lo = rt.map((v, i) => (i > 0 ? (rt[i - 1] + v) / 2 : v - spacing / 2));
  const hi = rt.map((v, i) => (i + 1 < rt.length ? (v + rt[i + 1]) / 2 : v + spacing / 2));
  return { scanId: rows, lo, hi, spacing };
}

/** half the lens's width in seconds (before stretching) */
function halfSeconds(): number {
  return times ? (settings().magnifyFrames * times.spacing) / 2 : 0;
}

/**
 * Called by the main view before it draws: animates M, sets the lens uniform
 * (state.warp; window centred on the screen centre, which is world z 0) and asks for
 * the frames under the lens and just beyond it.
 */
export function updateMagnify(t: WorldTransform, flying: boolean): void {
  const now = performance.now() / 1000;
  const dt = lastT > 0 ? Math.min(0.1, now - lastT) : 0;
  lastT = now;
  const want = times && worker && !flying && settings().magnify ? settings().magnifyFactor : 1;
  curM += (want - curM) * (dt > 0 ? 1 - Math.exp(-dt / MAGNIFY_CONFIG.animSeconds) : 1);
  if (Math.abs(want - curM) < 0.002 * want) curM = want;
  else requestRender(); // keep animating
  if (!times || curM <= MAGNIFY_CONFIG.offBelow) {
    state.warp = [0, 0, 1, 0];
    if (state.gridLines) state.gridLines.warp = state.warp;
    return;
  }
  const half = halfSeconds();
  state.warp = [0, half * t.kz * t.sz, curM, 1];
  if (state.gridLines) state.gridLines.warp = state.warp;
  const ahead = MAGNIFY_CONFIG.prefetchFrames * times.spacing;
  requestFrames(state.target.rt, half, ahead);
}

const frameKey = (scanId: number, group: number, mzBin: number): string => `${scanId}|${group}|${mzBin}`;

/**
 * Scans summed per slab for stretch M: each frame splits into about M slabs (at least 2),
 * so a slab stays about as wide on screen as one unstretched frame and the frame opens up
 * gradually as the stretch grows; never finer than "Scans per slab".
 */
function groupFor(m: number): number {
  const finest = Math.max(1, settings().mobilityGroup);
  const slabs = Math.max(2, Math.round(m));
  return Math.max(finest, Math.ceil(nScans / slabs));
}

/**
 * Asks the worker for the frames touching [centre - half - ahead, centre + half + ahead]
 * that have no slabs at the current split level yet, nearest the centre first (one
 * request at a time, a few frames each).
 */
function requestFrames(centre: number, half: number, ahead: number): void {
  if (!times || !worker || inFlight) return;
  const group = groupFor(curM);
  const mzBin = settings().mobilityMzBin;
  const missing: MobilityLensMsg["frames"] = [];
  for (let i = 0; i < times.scanId.length; i++) {
    if (times.hi[i] <= centre - half - ahead || times.lo[i] >= centre + half + ahead) continue;
    if (!cache.has(frameKey(times.scanId[i], group, mzBin))) {
      missing.push({ scanId: times.scanId[i], rt0: times.lo[i], rt1: times.hi[i] });
    }
  }
  if (missing.length === 0) return;
  missing.sort((a, b) => Math.abs((a.rt0 + a.rt1) / 2 - centre) - Math.abs((b.rt0 + b.rt1) / 2 - centre));
  const msg: MobilityLensMsg = { kind: "lens", id: ++nextId, frames: missing.slice(0, 3), group, mzBin };
  inFlight = { id: msg.id, group, mzBin };
  worker.postMessage(msg);
}

function handleReply(w: Worker, reply: MobilityLensReply): void {
  if (w !== worker || !inFlight || reply.id !== inFlight.id) return;
  const { group, mzBin } = inFlight;
  inFlight = null;
  requestRender(); // the next frame asks for what is still missing
  if (!("frames" in reply)) {
    showBanner(`magnify: ${reply.err}`);
    return;
  }
  if (!state.exact || !times) return;
  for (const f of reply.frames) {
    const i = times.scanId.indexOf(f.scanId);
    if (i < 0) continue;
    const key = frameKey(f.scanId, group, mzBin);
    const old = cache.get(key);
    if (old) state.exact.freeTileBuffers(old.buf);
    cache.set(key, {
      scanId: f.scanId,
      group,
      mzBin,
      buf: state.exact.createTileBuffers(f.instances),
      mzOrigin: f.mzOrigin,
      rtOrigin: times.lo[i],
      rtEnd: times.hi[i],
      nPoints: f.nPoints,
      lastUsed: ++useCounter,
    });
  }
  // drop the slab sets drawn longest ago beyond the cache size
  while (cache.size > MAGNIFY_CONFIG.cacheFrames) {
    let oldest: string | null = null;
    for (const [k, c] of cache) if (oldest === null || c.lastUsed < cache.get(oldest)!.lastUsed) oldest = k;
    if (oldest === null) break;
    state.exact.freeTileBuffers(cache.get(oldest)!.buf);
    cache.delete(oldest);
  }
}

/**
 * The lens's own ground: one strip per MS1 frame across the lens (pre-warp), in
 * alternating colours so each frame's place is visible.
 */
export function lensGround(vm: Meta, t: WorldTransform): { quad: Float32Array; ramp: WebGLTexture }[] {
  if (!magnifyActive() || !times) return [];
  const ramps = lensRampTextures();
  if (!ramps) return [];
  const half = halfSeconds();
  const a = state.target.rt - half;
  const b = state.target.rt + half;
  const out: { quad: Float32Array; ramp: WebGLTexture }[] = [];
  for (let i = 0; i < times.scanId.length; i++) {
    if (times.hi[i] <= a || times.lo[i] >= b) continue;
    const quad = new Float32Array(groundQuad(state.target, t, vm.mz_min, vm.mz_max, Math.max(a, times.lo[i]), Math.min(b, times.hi[i])));
    out.push({ quad, ramp: ramps[i % 2] });
  }
  return out;
}

/** The slab set to draw for a frame: the wanted split level, else the closest one cached. */
function bestCached(scanId: number, group: number, mzBin: number): CachedFrame | null {
  const exact = cache.get(frameKey(scanId, group, mzBin));
  if (exact) return exact;
  let best: CachedFrame | null = null;
  for (const c of cache.values()) {
    if (c.scanId !== scanId || c.mzBin !== mzBin) continue;
    if (!best || Math.abs(Math.log(c.group / group)) < Math.abs(Math.log(best.group / group))) best = c;
  }
  return best;
}

/**
 * Draws the slabs of the frames under the lens (after the main view's tiles). Heights
 * are normalised per frame in the worker (tallest slab = tallest summed point); Slab
 * height gain scales them further.
 */
export function drawMagnify(vp: Float32Array, t: WorldTransform, canvas: HTMLCanvasElement): void {
  if (!times || !state.exact || !state.file || !magnifyActive() || cache.size === 0) return;
  const ramps = lensRampTextures();
  if (!ramps) return;
  const meta = state.file.meta;
  const mzBin = settings().mobilityMzBin;
  const zeroGap = MOBILITY_CONFIG.zeroGapBins * mzBin * 2 * Math.sqrt(Math.max(1, meta.mz_max)) * mzSlope;
  const pxScale = canvas.clientHeight > 0 ? (2 * Math.tan((45 * Math.PI) / 360)) / canvas.clientHeight : 0;
  const ui = {
    gain: state.ui.gain,
    clampN: state.ui.clampN,
    mode: state.ui.mode,
    intensityMax: meta.intensity_max / settings().magnifyGain,
    sy: stretchScale(state.ui.sy),
    flatLighting: state.ui.flatLighting,
    smallCutoff: 10 ** -settings().smallValueDecimals,
    smooth: settings().smoothMain,
    floor: settings().floorMobility,
    warp: [state.warp[0], state.warp[1], state.warp[2], 2] as [number, number, number, number],
  };
  const opts = { zeroGap, hasGhosts: false, pxScale };
  const half = halfSeconds();
  const group = groupFor(curM);
  const lines = settings().wireframe && !settings().smoothMain && pxScale > 0;
  for (let i = 0; i < times.scanId.length; i++) {
    if (times.hi[i] <= state.target.rt - half || times.lo[i] >= state.target.rt + half) continue;
    const c = bestCached(times.scanId[i], group, mzBin);
    if (!c) continue;
    c.lastUsed = ++useCounter;
    const originX = mzToWorld(c.mzOrigin, state.target.mz, t);
    const originZ = rtToWorld(c.rtOrigin, state.target.rt, t);
    state.exact.draw(c.buf, vp, originX, originZ, t.kx * t.sx, t.kz * t.sz, opts, ui, ramps[0], HEIGHT);
    if (lines) {
      state.exact.drawLines(c.buf, vp, originX, originZ, t.kx * t.sx, t.kz * t.sz, opts, ui, ramps[0], HEIGHT, settings().showSmallValues);
    }
  }
}

/** The lens colour maps (one per ground colour) as textures laid out like GridRenderer's ramp. */
function lensRampTextures(): WebGLTexture[] | null {
  const gl = state.gpu?.gl;
  if (!gl) return null;
  if (lensRamp && lensRamp.gl === gl) return lensRamp.tex;
  const tex = MAGNIFY_CONFIG.lensGround.map((ground) => {
    const tx = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tx);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, RAMP_SIZE, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, RAMP_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, lensRampRgba(ground));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return tx;
  });
  lensRamp = { gl, tex };
  return tex;
}

const hexRgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16));

/** RAMP_SIZE RGBA entries: entry 0 the given ground colour, then the lens stops. */
export function lensRampRgba(ground: string): Uint8Array {
  const out = new Uint8Array(RAMP_SIZE * 4);
  out.set([...hexRgb(ground), 255], 0);
  const stops = MAGNIFY_CONFIG.lensRamp.map(([at, hex]) => ({ at, rgb: hexRgb(hex) }));
  for (let i = 1; i < RAMP_SIZE; i++) {
    const u = i / (RAMP_SIZE - 1);
    let k = 0;
    while (k < stops.length - 2 && u > stops[k + 1].at) k++;
    const a = stops[k];
    const b = stops[k + 1];
    const f = Math.min(1, Math.max(0, (u - a.at) / (b.at - a.at)));
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(a.rgb[c] + (b.rgb[c] - a.rgb[c]) * f);
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** test hook: what the lens is doing */
export function installMagnifyTestHooks(): void {
  (window as unknown as { lcmsMagnify: () => object }).lcmsMagnify = () => ({
    available: times !== null,
    on: settings().magnify,
    m: curM,
    warp: [...state.warp],
    frames: [...new Set([...cache.values()].map((c) => c.scanId))].sort((a, b) => a - b),
    group: groupFor(curM),
    nPoints: [...cache.values()].reduce((n, c) => n + c.nPoints, 0),
    pending: inFlight !== null,
  });
}
