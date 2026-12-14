// Ion-mobility split view (PLAN_MOBILITY 3.5):
// owns `#mobgl`'s WebGL2 context, `ExactRenderer`, ramp texture, `GridLinesRenderer`,
// `OrbitCamera`, `mobilityWorker` synchronization following `state.target.rt`, main-view
// RT frame markers, mobility-view hovered-m/z marker, its ground grid lines and axis
// numbers in `#mobaxes` (ui/axes.ts, m/z x 1/K0), `#mobtitle`, `#mobreadout`,
// `#views` split layout + `#mobdivider` drag, and `window.lcmsMobility()` test hooks.

import { disposeMagnify, setupMagnify } from "./magnify.ts";
import { fitRegion } from "../camera/fit.ts";
import { attachCameraInput } from "../camera/input.ts";
import { OrbitCamera } from "../camera/OrbitCamera.ts";
import {
  clampTarget,
  HEIGHT,
  makeTransform,
  mzToWorld,
  rtToWorld,
  stretchScale,
  type WorldTransform,
} from "../coords.ts";
import type { Meta } from "../format/meta.ts";
import type { LcmsFile, MobilityData } from "../format/open.ts";
import { BlobSource, HttpRangeSource } from "../io/ByteSource.ts";
import { MOBILITY_CONFIG } from "../mobility/config.ts";
import { framesFor } from "../mobility/follow.ts";
import { imBounds, mzOfTof } from "../mobility/instances.ts";
import { nearestPoint } from "../mobility/pick.ts";
import type { Slabs } from "../mobility/sum.ts";
import { groundProjection, unprojectGround } from "../pick/ground.ts";
import { ExactRenderer, type TileBuffers } from "../render/ExactRenderer.ts";
import { createWebGL2 } from "../render/gl.ts";
import { GridLinesRenderer } from "../render/gridlines.ts";
import { RAMP_SIZE, rampRgba } from "../render/rampData.ts";
import { LIGHT_HEIGHT, lighting, LIGHTING_CONFIG, THIN_PEAK_CONFIG } from "../render/shaders.ts";
import {
  layoutAxes,
  MOBILITY_AXES,
  newAxesState,
  renderAxesDom,
  visibleRegion,
  type AxesLayout,
} from "../ui/axes.ts";
import {
  resolutionOf,
  saveSettings,
  settings,
  subscribe,
  type MobilitySide,
} from "../ui/settings.ts";
import { HIGHLIGHT, inkColor, parseHex } from "../ui/theme.ts";
import type {
  MobilityInitMsg,
  MobilityViewMsg,
  MobilityViewReply,
} from "../workers/mobilityWorker.ts";
import { embed, requestRender, showBanner, state, touchScreen } from "./state.ts";

export interface MobilityProbe {
  available: boolean;
  shown: boolean;
  side: MobilitySide;
  frac: number;
  scanIds: number[];
  group: number;
  nPoints: number;
  slabs: number;
  pending: boolean;
  lastFetchMs: number;
  lastBuildMs: number;
  imLo: number;
  imHi: number;
  mzMin: number;
  mzMax: number;
  nonBackgroundFrac: number;
}

export interface MobilityCameraProbe {
  azimuth: number;
  elevation: number;
  distance: number;
  target: { mz: number; rt: number };
}

declare global {
  interface Window {
    lcmsMobility: () => MobilityProbe;
    lcmsMobilityCamera: () => MobilityCameraProbe;
    lcmsMobilityPeakPixel: () => [number, number] | null;
  }
}

interface ShownMobilityView {
  scanIds: number[];
  group: number;
  mzBin: number;
  instances: Float32Array;
  slabData: Slabs;
  mzMin: number;
  mzMax: number;
  imLo: number;
  imHi: number;
  intensityMax: number;
  nPoints: number;
  slabs: number;
}

interface PendingReq {
  id: number;
  key: string;
  scanIds: number[];
  group: number;
  mzBin: number;
}

interface QueuedWant {
  key: string;
  scanIds: number[];
  group: number;
  mzBin: number;
  prefetch: number[];
}

const DEFAULT_AZIMUTH = 0.175;
const DEFAULT_ELEVATION = 0.7;

const mobCam = new OrbitCamera();
let mobTarget = { mz: 500, rt: 1.1 };
let mobCamStep: ((nowMs: number) => boolean) | null = null;
let mobInputAttached = false;
let needsInitialFit = true;

let mobGl: WebGL2RenderingContext | null = null;
let mobExact: ExactRenderer | null = null;
let mobRampTex: WebGLTexture | null = null;
let mobGridLines: GridLinesRenderer | null = null;
let curBuf: TileBuffers | null = null;

let mobFile: LcmsFile | null = null;
let mobData: MobilityData | null = null;
let activeWorker: Worker | null = null;
let nextReqId = 0;
let shownKey = "";
let curView: ShownMobilityView | null = null;
let inFlightReq: PendingReq | null = null;
let queuedWant: QueuedWant | null = null;
let lastFetchMs = 0;
let lastBuildMs = 0;

let mobHover: { x: number; y: number } | null = null;

/** the mobility view's own axis cache: both views lay out in the same frame */
const mobAxesState = newAxesState();
const NO_AXES: AxesLayout = { mzLines: [], rtLines: [], labels: [], titles: [] };

/** Paint the mobility view's axis numbers and titles (nothing when `layout` is null). */
function renderMobAxesDom(layout: AxesLayout | null): void {
  const el = document.querySelector<HTMLElement>("#mobaxes");
  if (el) renderAxesDom(el, layout ?? NO_AXES);
}

let liveFrac: number | null = null;
let openGen = 0;
let lastProbeSig = "";
let lastProbeFrac = 0;

export function isMobilityShown(): boolean {
  return state.mobilityAvail && settings().mobilityView && embed.hooks === null;
}

function currentFrac(): number {
  return liveFrac ?? settings().mobilityFrac;
}

function isPending(): boolean {
  return inFlightReq !== null || queuedWant !== null;
}

function makeRampTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, RAMP_SIZE, 1);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, RAMP_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, rampRgba());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return tex;
}

function ensureMobGpu(mobCanvas: HTMLCanvasElement): boolean {
  if (mobGl && mobExact && mobRampTex && mobGridLines) return true;
  mobGl = createWebGL2(mobCanvas);
  if (!mobGl) return false;
  mobExact = new ExactRenderer(mobGl);
  mobRampTex = makeRampTexture(mobGl);
  mobGridLines = new GridLinesRenderer(mobGl);
  curBuf = null;
  return true;
}

function mobImRange(): { imLo: number; imHi: number } {
  if (curView) return { imLo: curView.imLo, imHi: curView.imHi };
  if (mobData) return imBounds(mobData.oneOverK0);
  return { imLo: 0.6, imHi: 1.6 };
}

function mobViewMeta(): Meta {
  const base = (mobFile ?? state.file)?.meta;
  const { imLo, imHi } = mobImRange();
  if (!base) {
    return {
      format_version: 1,
      builder: "",
      source: { name: "", size_bytes: 0 },
      options: { min_intensity: null, ms_level: 1 },
      faithful: true,
      spectrum_mode: "profile",
      mz_min: 100,
      mz_max: 1700,
      rt_min: imLo,
      rt_max: imHi,
      intensity_max: 1,
      scan_count: 0,
      point_count: 0,
      grid_w: 128,
      grid_h: 64,
      leaf_max_points: 2048,
      gap_mz: 0.5,
    };
  }
  return {
    ...base,
    rt_min: imLo,
    rt_max: imHi,
  };
}

function fitMobilityFrame(): boolean {
  const mobCanvas = document.querySelector<HTMLCanvasElement>("#mobgl");
  if (!mobCanvas || mobCanvas.clientWidth <= 0 || mobCanvas.clientHeight <= 0) return false;
  const mm = mobViewMeta();
  const pose = fitRegion(
    mm,
    { mzMin: mm.mz_min, mzMax: mm.mz_max, rtMin: mm.rt_min, rtMax: mm.rt_max },
    mobCanvas.clientWidth,
    mobCanvas.clientHeight,
    mobCam.azimuth,
    mobCam.elevation,
    0,
    0,
  );
  const t = makeTransform(mm, settings().mobilityStretchMz, settings().mobilityStretchIm);
  mobTarget = clampTarget(pose.mz, pose.rt, mm);
  mobCam.setAzimuth(pose.az);
  mobCam.setElevation(pose.el);
  mobCam.setDistance(pose.dMz * t.kx * t.sx);
  return true;
}

export function resetMobilityView(): void {
  mobCam.setAzimuth(DEFAULT_AZIMUTH);
  mobCam.setElevation(DEFAULT_ELEVATION);
  if (curView !== null && fitMobilityFrame()) {
    needsInitialFit = false;
  } else {
    needsInitialFit = true;
  }
}

function updateMobTitle(): void {
  const titleEl = document.querySelector<HTMLElement>("#mobtitle");
  if (!titleEl) return;
  if (!isMobilityShown() || !mobFile) {
    titleEl.textContent = "";
    return;
  }
  if (!curView) {
    titleEl.textContent = isPending() ? "loading\u2026" : "";
    return;
  }
  const rts = mobFile.scans.rt;
  const s0 = curView.scanIds[0];
  const s1 = curView.scanIds[curView.scanIds.length - 1];
  const rt0Min = ((rts[s0] ?? 0) / 60).toFixed(2);
  const rt1Min = ((rts[s1] ?? 0) / 60).toFixed(2);
  const rtPart = curView.scanIds.length <= 1 ? `RT ${rt0Min} min` : `RT ${rt0Min}\u2013${rt1Min} min`;
  const frameWord = curView.scanIds.length === 1 ? "1 frame" : `${curView.scanIds.length} frames`;
  let text =
    `${rtPart} \u00b7 ${frameWord} \u00b7 ${curView.group} scans per slab \u00b7 ` +
    `m/z ${curView.mzMin.toFixed(0)}\u2013${curView.mzMax.toFixed(0)} \u00b7 ` +
    `1/K0 ${curView.imLo.toFixed(3)}\u2013${curView.imHi.toFixed(3)}`;
  if (isPending()) text += " \u00b7 loading\u2026";
  titleEl.textContent = text;
}

function updateMobReadout(): void {
  const readoutEl = document.querySelector<HTMLElement>("#mobreadout");
  if (!readoutEl) return;
  const mobCanvas = document.querySelector<HTMLCanvasElement>("#mobgl");
  if (
    !isMobilityShown() ||
    !mobHover ||
    !curView ||
    !mobData ||
    !mobCanvas ||
    mobCanvas.clientWidth <= 0 ||
    mobCanvas.clientHeight <= 0
  ) {
    readoutEl.textContent = "";
    return;
  }
  const cw = mobCanvas.clientWidth;
  const ch = mobCanvas.clientHeight;
  const vp = mobCam.viewProjection(cw, ch) as unknown as Float32Array;
  const t = makeTransform(mobViewMeta(), settings().mobilityStretchMz, settings().mobilityStretchIm);
  const pr = groundProjection(vp, t, mobTarget, cw, ch);
  const g = unprojectGround(pr, mobHover.x, mobHover.y);
  if (!g) {
    readoutEl.textContent = "";
    return;
  }
  const [mz, im] = g;
  const model = {
    intercept: mobData.meta.mz_model.intercept,
    slope: mobData.meta.mz_model.slope,
  };
  const binWidth = 2 * Math.sqrt(Math.max(1, mz)) * model.slope;
  const sh = THIN_PEAK_CONFIG.minShoulderPx;
  const gRight = unprojectGround(pr, mobHover.x + sh, mobHover.y);
  const gDown = unprojectGround(pr, mobHover.x, mobHover.y + sh);
  const pxHalfMz = Math.max(
    gRight ? Math.abs(gRight[0] - mz) : 0,
    gDown ? Math.abs(gDown[0] - mz) : 0,
  );
  const mzTol = Math.max(3 * binWidth * curView.mzBin, pxHalfMz);
  const hit = nearestPoint(curView.slabData, model, mobData.oneOverK0, mz, im, mzTol);
  if (!hit) {
    readoutEl.textContent = "";
    return;
  }
  const intenStr = Number.isInteger(hit.intensity) ? String(hit.intensity) : hit.intensity.toFixed(1);
  readoutEl.textContent =
    `m/z ${hit.mz.toFixed(4)} \u00b7 1/K0 ${hit.im.toFixed(4)} \u00b7 ` +
    `intensity ${intenStr} (scans ${hit.scan0}\u2013${hit.scan1})`;
}

function sendViewRequest(want: QueuedWant): void {
  if (!activeWorker) return;
  const id = ++nextReqId;
  inFlightReq = { id, key: want.key, scanIds: want.scanIds, group: want.group, mzBin: want.mzBin };
  const msg: MobilityViewMsg = {
    kind: "view",
    id,
    scanIds: want.scanIds,
    group: want.group,
    mzBin: want.mzBin,
    prefetch: want.prefetch,
  };
  activeWorker.postMessage(msg);
  updateMobTitle();
}

function syncMobilityWanted(): void {
  if (!isMobilityShown() || !mobFile || !mobData || !activeWorker) return;
  const wantScans = framesFor(
    mobFile.scans.rt,
    mobData.recordOfScan,
    state.target.rt,
    settings().mobilityFrames,
  );
  if (wantScans.length === 0) return;
  const wantGroup = settings().mobilityGroup;
  const wantMzBin = settings().mobilityMzBin;
  const wantKey = `${wantScans.join(",")}|${wantGroup}|${wantMzBin}`;
  const prefetch: number[] = [];
  if (settings().mobilityPrefetch) {
    const r0 = mobData.recordOfScan.get(wantScans[0]);
    const r1 = mobData.recordOfScan.get(wantScans[wantScans.length - 1]);
    if (r0 !== undefined && r0 > 0) prefetch.push(mobData.records[r0 - 1].scanId);
    if (r1 !== undefined && r1 + 1 < mobData.records.length) {
      prefetch.push(mobData.records[r1 + 1].scanId);
    }
  }
  if (inFlightReq !== null) {
    if (wantKey === inFlightReq.key) {
      queuedWant = null;
    } else {
      queuedWant = { key: wantKey, scanIds: wantScans, group: wantGroup, mzBin: wantMzBin, prefetch };
    }
    updateMobTitle();
    return;
  }
  if (wantKey !== shownKey) {
    sendViewRequest({ key: wantKey, scanIds: wantScans, group: wantGroup, mzBin: wantMzBin, prefetch });
  }
}

function handleWorkerReply(worker: Worker, reply: MobilityViewReply): void {
  if (worker !== activeWorker) return;
  const req = inFlightReq;
  if (!req || reply.id !== req.id) return;
  inFlightReq = null;

  if ("instances" in reply) {
    if (curBuf && mobExact) {
      mobExact.freeTileBuffers(curBuf);
    }
    curBuf = mobExact ? mobExact.createTileBuffers(reply.instances) : null;
    curView = {
      scanIds: req.scanIds,
      group: req.group,
      mzBin: req.mzBin,
      instances: reply.instances,
      slabData: reply.slabData,
      mzMin: reply.mzMin,
      mzMax: reply.mzMax,
      imLo: reply.imLo,
      imHi: reply.imHi,
      intensityMax: reply.intensityMax,
      nPoints: reply.nPoints,
      slabs: reply.slabs,
    };
    shownKey = req.key;
    lastFetchMs = reply.fetchMs;
    lastBuildMs = reply.buildMs;
    if (needsInitialFit && fitMobilityFrame()) {
      needsInitialFit = false;
    }
  } else {
    showBanner(`mobility view failed: ${reply.err}`);
  }

  if (queuedWant !== null) {
    const next = queuedWant;
    queuedWant = null;
    if (next.key !== shownKey) {
      sendViewRequest(next);
    }
  }
  updateMobTitle();
  updateMobReadout();
  requestRender();
}

function disposeMobilityRuntime(): void {
  disposeMagnify();
  if (activeWorker) {
    activeWorker.terminate();
    activeWorker = null;
  }
  if (curBuf && mobExact) {
    mobExact.freeTileBuffers(curBuf);
  }
  curBuf = null;
  curView = null;
  shownKey = "";
  inFlightReq = null;
  queuedWant = null;
  lastFetchMs = 0;
  lastBuildMs = 0;
  mobFile = null;
  mobData = null;
  lastProbeSig = "";
  lastProbeFrac = 0;
  const titleEl = document.querySelector<HTMLElement>("#mobtitle");
  if (titleEl) titleEl.textContent = "";
  const readoutEl = document.querySelector<HTMLElement>("#mobreadout");
  if (readoutEl) readoutEl.textContent = "";
  renderMobAxesDom(null);
}

export function applyMobilityLayout(): void {
  const views = document.querySelector<HTMLElement>("#views");
  const divider = document.querySelector<HTMLElement>("#mobdivider");
  const mobview = document.querySelector<HTMLElement>("#mobview");
  if (!views || !divider || !mobview) return;

  const side = settings().mobilitySide;
  views.classList.remove("side-right", "side-left", "side-bottom", "side-top");
  views.classList.add(`side-${side}`);

  const shown = isMobilityShown();
  divider.classList.toggle("on", shown);
  mobview.classList.toggle("on", shown);

  if (shown) {
    const pct = `${currentFrac() * 100}%`;
    if (side === "right" || side === "left") {
      mobview.style.width = pct;
      mobview.style.height = "";
    } else {
      mobview.style.height = pct;
      mobview.style.width = "";
    }
  } else {
    mobview.style.width = "";
    mobview.style.height = "";
  }
  updateMobTitle();
  if (!shown) {
    const readoutEl = document.querySelector<HTMLElement>("#mobreadout");
    if (readoutEl) readoutEl.textContent = "";
    renderMobAxesDom(null);
  }
}

export function attachMobilityView(): void {
  const divider = document.querySelector<HTMLElement>("#mobdivider");
  const mobCanvas = document.querySelector<HTMLCanvasElement>("#mobgl");
  const mobview = document.querySelector<HTMLElement>("#mobview");

  if (divider) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startFrac = 0;

    divider.addEventListener("pointerdown", (ev) => {
      if (!isMobilityShown()) return;
      dragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      startFrac = settings().mobilityFrac;
      liveFrac = startFrac;
      divider.setPointerCapture(ev.pointerId);
    });

    divider.addEventListener("pointermove", (ev) => {
      if (!dragging) return;
      const views = document.querySelector<HTMLElement>("#views");
      if (!views) return;
      const side = settings().mobilitySide;
      let delta: number;
      if (side === "right" || side === "left") {
        if (views.clientWidth <= 0) return;
        const dx = ev.clientX - startX;
        delta = (side === "right" ? -dx : dx) / views.clientWidth;
      } else {
        if (views.clientHeight <= 0) return;
        const dy = ev.clientY - startY;
        delta = (side === "bottom" ? -dy : dy) / views.clientHeight;
      }
      liveFrac = Math.min(
        MOBILITY_CONFIG.fracMax,
        Math.max(MOBILITY_CONFIG.fracMin, startFrac + delta),
      );
      applyMobilityLayout();
      requestRender();
    });

    const finishDrag = (): void => {
      if (!dragging) return;
      dragging = false;
      const saved = liveFrac ?? settings().mobilityFrac;
      liveFrac = null;
      saveSettings({ ...settings(), mobilityFrac: saved });
      applyMobilityLayout();
      requestRender();
    };
    divider.addEventListener("pointerup", finishDrag);
    divider.addEventListener("pointercancel", finishDrag);
  }

  if (mobCanvas) {
    if (!mobInputAttached) {
      mobCamStep = attachCameraInput(mobCanvas, mobCam, {
        get meta() {
          return mobViewMeta();
        },
        getTransform: () => makeTransform(mobViewMeta(), settings().mobilityStretchMz, settings().mobilityStretchIm),
        getTarget: () => mobTarget,
        setTarget: (mz, rt) => {
          mobTarget = { mz, rt };
        },
        requestRender,
        keyboard: false,
        dragModeButton: false,
      });
      mobInputAttached = true;
    }

    mobCanvas.addEventListener("pointermove", (e) => {
      const rect = mobCanvas.getBoundingClientRect();
      mobHover = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      updateMobReadout();
    });

    mobCanvas.addEventListener("pointerleave", () => {
      mobHover = null;
      const readoutEl = document.querySelector<HTMLElement>("#mobreadout");
      if (readoutEl) readoutEl.textContent = "";
    });

    mobCanvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      mobGl = null;
      mobExact = null;
      mobRampTex = null;
      mobGridLines = null;
      curBuf = null;
    });

    mobCanvas.addEventListener("webglcontextrestored", () => {
      ensureMobGpu(mobCanvas);
      requestRender();
    });
  }

  if (mobview && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => requestRender()).observe(mobview);
  }

  subscribe(() => {
    applyMobilityLayout();
    requestRender();
  });

  applyMobilityLayout();
}

export async function setupMobility(file: LcmsFile): Promise<void> {
  const gen = ++openGen;
  disposeMobilityRuntime();
  const hasMobTag = file.dir.some((d) => d.tag === "MOBX");
  const supportedSource =
    hasMobTag &&
    !state.build &&
    embed.hooks === null &&
    (file.source instanceof HttpRangeSource || file.source instanceof BlobSource);
  if (!supportedSource) {
    state.mobilityAvail = false;
    applyMobilityLayout();
    return;
  }
  state.mobilityAvail = true;
  applyMobilityLayout();
  let mob: MobilityData | null;
  try {
    mob = await file.mobility();
  } catch (e) {
    if (!file.provisional) throw e;
    mob = null;
  }
  if (gen !== openGen) return;
  if (mob === null || mob.records.length === 0) {
    state.mobilityAvail = false;
    applyMobilityLayout();
    return;
  }

  mobFile = file;
  mobData = mob;
  const { imLo, imHi } = imBounds(mob.oneOverK0);
  mobCam.setAzimuth(DEFAULT_AZIMUTH);
  mobCam.setElevation(DEFAULT_ELEVATION);
  mobCam.setDistance(3);
  mobTarget = {
    mz: (file.meta.mz_min + file.meta.mz_max) / 2,
    rt: (imLo + imHi) / 2,
  };
  needsInitialFit = true;

  const worker = new Worker(new URL("../workers/mobilityWorker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (ev: MessageEvent<MobilityViewReply>) => handleWorkerReply(worker, ev.data);
  worker.onerror = (ev: ErrorEvent) => {
    if (worker !== activeWorker) return;
    inFlightReq = null;
    updateMobTitle();
    showBanner(`mobility worker error: ${ev.message || "unknown error"}`);
  };
  const source =
    file.source instanceof HttpRangeSource
      ? { url: file.source.url }
      : { blob: (file.source as BlobSource).blob };
  const initMsg: MobilityInitMsg = {
    kind: "init",
    source,
    mzIntercept: mob.meta.mz_model.intercept,
    mzSlope: mob.meta.mz_model.slope,
    oneOverK0: mob.oneOverK0,
    records: mob.records,
  };
  worker.postMessage(initMsg);
  activeWorker = worker;
  setupMagnify(file, mob, source); // the magnify lens has its own worker (app/magnify.ts)

  state.mobilityAvail = true;
  applyMobilityLayout();
  requestRender();
}

export function closeMobility(): void {
  ++openGen;
  disposeMobilityRuntime();
  state.mobilityAvail = false;
  applyMobilityLayout();
}

export function toggleMobilityView(): void {
  if (!state.mobilityAvail || embed.hooks !== null) return;
  saveSettings({ ...settings(), mobilityView: !settings().mobilityView });
}

/** Main-view ground RT line(s) marking the first and last shown mobility frame (PLAN_MOBILITY 3.5). */
export function mobilityMainOverlay(
  vm: Meta,
  t: WorldTransform,
  vp: Float32Array,
  mainCanvas: HTMLCanvasElement,
  flying: boolean,
): { verts: Float32Array; rgb: [number, number, number]; alpha: number } | null {
  if (!isMobilityShown() || flying || !curView || curView.scanIds.length === 0 || !state.file) {
    return null;
  }
  const region = visibleRegion({
    meta: vm,
    camera: state.camera,
    transform: t,
    target: state.target,
    vp,
    viewW: mainCanvas.clientWidth,
    viewH: mainCanvas.clientHeight,
  });
  const rts = state.file.scans.rt;
  const rt0 = rts[curView.scanIds[0]];
  const rt1 = rts[curView.scanIds[curView.scanIds.length - 1]];
  if (!Number.isFinite(rt0) || !Number.isFinite(rt1)) return null;
  const lines = curView.scanIds.length === 1 || rt0 === rt1 ? [rt0] : [rt0, rt1];
  const x0 = mzToWorld(region.mz0, state.target.mz, t);
  const x1 = mzToWorld(region.mz1, state.target.mz, t);
  const verts = new Float32Array(lines.length * 6);
  let o = 0;
  for (const rt of lines) {
    const z = rtToWorld(rt, state.target.rt, t);
    verts[o++] = x0;
    verts[o++] = 0;
    verts[o++] = z;
    verts[o++] = x1;
    verts[o++] = 0;
    verts[o++] = z;
  }
  return { verts, rgb: parseHex(HIGHLIGHT), alpha: 0.7 };
}

export function renderMobility(): void {
  if (!isMobilityShown()) return;
  syncMobilityWanted();

  if (mobCam.stepZoom()) requestRender();
  if (mobCamStep?.(performance.now())) requestRender();

  const mobCanvas = document.querySelector<HTMLCanvasElement>("#mobgl");
  if (!mobCanvas) return;
  if (!ensureMobGpu(mobCanvas) || !mobGl || !mobExact || !mobRampTex || !mobGridLines) return;

  const dpr = resolutionOf(settings().resolution, touchScreen, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(mobCanvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(mobCanvas.clientHeight * dpr));
  if (mobCanvas.width !== w || mobCanvas.height !== h) {
    mobCanvas.width = w;
    mobCanvas.height = h;
  }

  if (needsInitialFit && curView !== null && fitMobilityFrame()) {
    needsInitialFit = false;
  }

  const gl = mobGl;
  gl.viewport(0, 0, w, h);
  gl.enable(gl.POLYGON_OFFSET_FILL);
  gl.polygonOffset(1, 1);
  const bg = parseHex(settings().background);
  gl.clearColor(bg[0] / 255, bg[1] / 255, bg[2] / 255, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  if (!curView || !mobData) {
    renderMobAxesDom(null);
    return;
  }
  if (!curBuf) {
    curBuf = mobExact.createTileBuffers(curView.instances);
  }

  const vp = mobCam.viewProjection(
    Math.max(1, mobCanvas.clientWidth),
    Math.max(1, mobCanvas.clientHeight),
  ) as unknown as Float32Array;
  const mm = mobViewMeta();
  const t = makeTransform(mm, settings().mobilityStretchMz, settings().mobilityStretchIm);

  // Set shared shader lighting for the mobility view's camera (main render() sets its own at its start)
  const eye = mobCam.eye();
  lighting.eyePos = [eye[0], eye[1], eye[2]];
  lighting.lightPos = [
    mzToWorld(mm.mz_min + (mm.mz_max - mm.mz_min) * LIGHTING_CONFIG.mzPosition, mobTarget.mz, t),
    LIGHT_HEIGHT,
    rtToWorld(mm.rt_min + (mm.rt_max - mm.rt_min) * LIGHTING_CONFIG.timePosition, mobTarget.rt, t),
  ];
  lighting.gain = 1;

  // Grid lines and axis numbers, the same layout the main view uses, with 1/K0
  // in place of time (View > Show > Grid lines / Axis numbering).
  const layout = layoutAxes({
    meta: mm,
    camera: mobCam,
    transform: t,
    target: mobTarget,
    vp,
    viewW: Math.max(1, mobCanvas.clientWidth),
    viewH: Math.max(1, mobCanvas.clientHeight),
    units: MOBILITY_AXES,
    state: mobAxesState,
  });
  if (settings().showGridLines) {
    // before the surface, with the depth test on, so peaks hide the lines
    mobGridLines.draw(
      vp,
      GridLinesRenderer.buildVertices(layout.mzLines, layout.rtLines, mm, t, mobTarget),
      parseHex(inkColor(settings().background)),
      0.5,
    );
  }
  renderMobAxesDom(settings().showAxisNumbers ? layout : NO_AXES);

  const originX = mzToWorld(curView.mzMin, mobTarget.mz, t);
  const originZ = rtToWorld(curView.imLo, mobTarget.rt, t);
  const worldPerMz = t.kx * t.sx;
  const worldPerIm = t.kz * t.sz;
  const zeroGap =
    MOBILITY_CONFIG.zeroGapBins *
    curView.mzBin *
    2 *
    Math.sqrt(Math.max(1, curView.mzMax)) *
    mobData.meta.mz_model.slope;
  const pxScale =
    mobCanvas.clientHeight > 0 ? (2 * Math.tan((45 * Math.PI) / 360)) / mobCanvas.clientHeight : 0;
  const ui = {
    gain: state.ui.gain,
    clampN: state.ui.clampN,
    mode: state.ui.mode,
    intensityMax: Math.max(1, curView.intensityMax),
    sy: stretchScale(settings().mobilityStretchInt),
    flatLighting: state.ui.flatLighting,
    smallCutoff: 10 ** -settings().smallValueDecimals,
    smooth: settings().smoothMobility,
    floor: settings().floorMobility,
  };
  const showSmall = settings().showSmallValues;

  mobExact.draw(
    curBuf,
    vp,
    originX,
    originZ,
    worldPerMz,
    worldPerIm,
    {
      zeroGap,
      hasGhosts: false,
      pxScale,
      minWidthOff: state.minWidthOff,
    },
    ui,
    mobRampTex,
    HEIGHT,
    showSmall,
  );

  if (settings().wireframe && !settings().smoothMobility && pxScale > 0) {
    mobExact.drawLines(
      curBuf,
      vp,
      originX,
      originZ,
      worldPerMz,
      worldPerIm,
      {
        zeroGap,
        hasGhosts: false,
        pxScale,
      },
      ui,
      mobRampTex,
      HEIGHT,
      showSmall,
    );
  }

  // Hovering the main view draws an m/z marker line along 1/K0 in the mobility view
  if (state.pick !== null) {
    const x = mzToWorld(state.pick.mz, mobTarget.mz, t);
    const z0 = rtToWorld(curView.imLo, mobTarget.rt, t);
    const z1 = rtToWorld(curView.imHi, mobTarget.rt, t);
    mobGridLines.draw(vp, new Float32Array([x, 0, z0, x, 0, z1]), parseHex(HIGHLIGHT), 0.75, false);
    gl.enable(gl.DEPTH_TEST);
  }

  if (mobHover) updateMobReadout();
}

function measureNonBackgroundFrac(): number {
  if (!isMobilityShown()) return 0;
  const mobCanvas = document.querySelector<HTMLCanvasElement>("#mobgl");
  if (!mobCanvas) return 0;
  const sig = [
    shownKey,
    mobCam.azimuth,
    mobCam.elevation,
    mobCam.distance,
    mobTarget.mz,
    mobTarget.rt,
    mobCanvas.clientWidth,
    mobCanvas.clientHeight,
    settings().background,
    settings().resolution,
    settings().wireframe,
    settings().showGridLines,
    settings().smoothMobility,
    settings().floorMobility,
    settings().mobilityMzBin,
    settings().mobilityStretchMz,
    settings().mobilityStretchIm,
    settings().mobilityStretchInt,
    state.ui.gain,
    state.ui.clampN,
    state.ui.mode,
  ].join("|");
  if (sig === lastProbeSig && mobGl) return lastProbeFrac;
  renderMobility();
  if (!mobGl) return 0;
  const w = mobCanvas.width;
  const h = mobCanvas.height;
  if (w <= 0 || h <= 0) return 0;
  const buf = new Uint8Array(w * h * 4);
  mobGl.readPixels(0, 0, w, h, mobGl.RGBA, mobGl.UNSIGNED_BYTE, buf);
  const bg = parseHex(settings().background);
  let non = 0;
  for (let i = 0; i < w * h; i++) {
    if (
      Math.abs(buf[i * 4] - bg[0]) > 12 ||
      Math.abs(buf[i * 4 + 1] - bg[1]) > 12 ||
      Math.abs(buf[i * 4 + 2] - bg[2]) > 12
    ) {
      non++;
    }
  }
  lastProbeSig = sig;
  lastProbeFrac = non / (w * h);
  return lastProbeFrac;
}

function findProjectedPeakPixel(): [number, number] | null {
  const mobCanvas = document.querySelector<HTMLCanvasElement>("#mobgl");
  if (!isMobilityShown() || !curView || !mobData || !mobCanvas) {
    return null;
  }
  const cw = mobCanvas.clientWidth;
  const ch = mobCanvas.clientHeight;
  if (cw <= 0 || ch <= 0) return null;
  if (needsInitialFit && fitMobilityFrame()) {
    needsInitialFit = false;
  }
  const vp = mobCam.viewProjection(cw, ch) as unknown as Float32Array;
  const t = makeTransform(mobViewMeta(), settings().mobilityStretchMz, settings().mobilityStretchIm);
  const pr = groundProjection(vp, t, mobTarget, cw, ch);
  const model = {
    intercept: mobData.meta.mz_model.intercept,
    slope: mobData.meta.mz_model.slope,
  };
  const { slabData } = curView;
  let bestI = -1;
  let bestPt: [number, number] | null = null;
  for (let g = 0; g < slabData.scan0.length; g++) {
    const p0 = slabData.slabOffset[g];
    const p1 = slabData.slabOffset[g + 1];
    if (p0 >= p1) continue;
    const im = 0.5 * (mobData.oneOverK0[slabData.scan0[g]] + mobData.oneOverK0[slabData.scan1[g]]);
    for (let p = p0; p < p1; p++) {
      const inten = slabData.intensity[p];
      if (inten <= bestI) continue;
      const mz = mzOfTof(slabData.tof[p], model);
      const w = pr.wm * mz + pr.wr * im + pr.w0;
      if (!(w > 0)) continue;
      const px = (pr.xm * mz + pr.xr * im + pr.x0) / w;
      const py = (pr.ym * mz + pr.yr * im + pr.y0) / w;
      if (px >= 24 && px <= cw - 24 && py >= 32 && py <= ch - 32) {
        bestI = inten;
        bestPt = [px, py];
      }
    }
  }
  return bestPt;
}

export function installMobilityTestHooks(): void {
  window.lcmsMobility = (): MobilityProbe => ({
    available: state.mobilityAvail,
    shown: isMobilityShown(),
    side: settings().mobilitySide,
    frac: currentFrac(),
    scanIds: curView ? [...curView.scanIds] : [],
    group: curView ? curView.group : settings().mobilityGroup,
    nPoints: curView ? curView.nPoints : 0,
    slabs: curView ? curView.slabs : 0,
    pending: isPending(),
    lastFetchMs,
    lastBuildMs,
    imLo: curView ? curView.imLo : 0,
    imHi: curView ? curView.imHi : 0,
    mzMin: curView ? curView.mzMin : 0,
    mzMax: curView ? curView.mzMax : 0,
    get nonBackgroundFrac(): number {
      return measureNonBackgroundFrac();
    },
  });
  window.lcmsMobilityCamera = (): MobilityCameraProbe => ({
    azimuth: mobCam.azimuth,
    elevation: mobCam.elevation,
    distance: mobCam.distance,
    target: { ...mobTarget },
  });
  window.lcmsMobilityPeakPixel = findProjectedPeakPixel;
}
