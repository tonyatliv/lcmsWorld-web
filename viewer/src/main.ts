import { OrbitCamera } from "./camera/OrbitCamera.ts";
import { attachCameraInput } from "./camera/input.ts";
import { buildPanel } from "./ui/controls.ts";
import { updateAxes } from "./ui/axes.ts";
import { loadView, saveView } from "./ui/store.ts";
import { attachBuildUi } from "./ui/build.ts";
import { clampTarget, makeTransform, mzToWorld, rtToWorld, stretchScale, type WorldTransform } from "./coords.ts";
import { headerText } from "./format/header.ts";
import { metaText } from "./format/meta.ts";
import { openFile, type LcmsFile } from "./format/open.ts";
import { BlobSource, HttpRangeSource, type ByteSource } from "./io/ByteSource.ts";
import { ExactRenderer, type TileBuffers } from "./render/ExactRenderer.ts";
import { GridRenderer, tOf, type GridUniforms } from "./render/GridRenderer.ts";
import { createWebGL2, linkProgram, ShaderError } from "./render/gl.ts";
import { TileCache, type CacheEntry } from "./tiles/Cache.ts";
import { TileLoader } from "./tiles/Loader.ts";
import { march, type MarchHit } from "./pick/march.ts";
import { nearest, type PickResult } from "./pick/nearest.ts";
import type { SurfaceCtx } from "./pick/surface.ts";
import { select } from "./tiles/Selector.ts";
import type { FetchReply } from "./workers/tileWorker.ts";

const app = document.querySelector<HTMLDivElement>("#app");
const statusLine = document.querySelector<HTMLDivElement>("#status");
const canvas = document.querySelector<HTMLCanvasElement>("#gl");

const VS = `#version 300 es
in vec3 aPos;
uniform mat4 uVP;
void main() { gl_Position = uVP * vec4(aPos, 1.0); }
`;
const FS = `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 outColor;
void main() { outColor = uColor; }
`;

interface GpuResources {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  uVP: WebGLUniformLocation;
  uColor: WebGLUniformLocation;
}

const state = {
  file: null as LcmsFile | null,
  transform: null as WorldTransform | null,
  target: { mz: 0, rt: 0 },
  camera: new OrbitCamera(),
  gpu: null as GpuResources | null,
  grid: null as GridRenderer | null,
  exact: null as ExactRenderer | null,
  cache: null as TileCache | null,
  loader: null as TileLoader | null,
  detail: 5, // C++ Settings::detail (B7)
  showGrid: true, // debug/e2e LOD toggles
  showExact: true,
  lastRenderMs: 0,
  frame: 0,
  lastDraw: [] as number[],
  ui: {
    sx: 0,
    sz: 0,
    sy: 0,
    gain: 1,
    clampN: 1,
    mode: 1, // 0 linear, 1 sqrt, 2 log
    flatLighting: true,
  },
  inputAttached: false,
  label: "",
  needRender: false,
  hover: null as { x: number; y: number } | null,
  pick: null as PickResult | null,
  pickDirty: false,
  camSig: "",
};

let panelRefresh: (() => void) | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function currentView() {
  return {
    ui: { ...state.ui },
    detail: state.detail,
    camera: {
      azimuth: state.camera.azimuth,
      elevation: state.camera.elevation,
      distance: state.camera.distance,
    },
    target: { ...state.target },
  };
}

function scheduleSave(): void {
  if (!state.file || !state.label) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveView(state.label, currentView());
  }, 500);
}

function resetView(): void {
  state.camera.azimuth = 0.175;
  state.camera.elevation = 0.7;
  state.camera.setDistance(3);
  if (state.file) {
    const m = state.file.meta;
    state.target = { mz: (m.mz_min + m.mz_max) / 2, rt: (m.rt_min + m.rt_max) / 2 };
  }
  state.ui.sx = 0;
  state.ui.sz = 0;
  state.ui.sy = 0;
  state.ui.gain = 1;
  state.ui.clampN = 1;
  state.ui.mode = 1;
  state.ui.flatLighting = true;
  state.detail = 5;
}

function requestRender(): void {
  if (state.needRender) return;
  state.needRender = true;
  requestAnimationFrame(render);
}

function initGpu(): GpuResources | null {
  if (!canvas) return null;
  const gl = createWebGL2(canvas);
  if (!gl) {
    if (app) app.textContent = "WebGL2 is not available in this browser.";
    return null;
  }
  let program: WebGLProgram;
  try {
    program = linkProgram(gl, VS, FS, "ground");
  } catch (e) {
    if (app && e instanceof ShaderError) app.textContent = `shader error: ${e.message}`;
    throw e;
  }
  const vao = gl.createVertexArray()!;
  const vbo = gl.createBuffer()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  const loc = gl.getAttribLocation(program, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return {
    gl,
    program,
    vao,
    vbo,
    uVP: gl.getUniformLocation(program, "uVP")!,
    uColor: gl.getUniformLocation(program, "uColor")!,
  };
}

function isRoot(idx: number): boolean {
  return state.file !== null && idx < state.file.tidx.rootCount;
}

function freedGpu(e: CacheEntry): void {
  if (e.gpuLayer !== null && state.grid) state.grid.freeLayer(e.gpuLayer);
  if (e.gpuBuf !== null && state.exact) state.exact.freeTileBuffers(e.gpuBuf);
}

/** Install a worker reply into the cache (+ GPU) (S9). */
function installTile(idx: number, reply: FetchReply): void {
  if (!reply.ok || !state.grid || !state.cache || state.cache.has(idx)) return;
  const tidx = state.file!.tidx;
  const base = {
    idx,
    firstChild: tidx.firstChild[idx],
    childCount: tidx.childCount[idx],
    bytes: reply.bytes,
    cpu: reply,
    gpuBuf: null as TileBuffers | null,
  };
  if (reply.kind === "grid") {
    let layer = state.grid.allocLayer();
    if (layer === null) {
      state.cache.evict(isRoot, freedGpu);
      layer = state.grid.allocLayer();
      if (layer === null) return; // at budget: the selector will retry
    }
    state.grid.uploadPlane(layer, reply.plane!, reply.rowRt!);
    state.cache.insert({ ...base, kind: "grid", gpuLayer: layer });
  } else {
    const buffers = state.exact ? state.exact.createTileBuffers(reply.instances!) : null;
    state.cache.insert({ ...base, kind: "exact", gpuLayer: null, gpuBuf: buffers });
  }
}

function groundCorners(): Float32Array {
  // data bbox -> camera-relative world corners (B7; doubles first, float32 storage)
  const m = state.file!.meta;
  const t = state.transform!;
  const tMz = state.target.mz;
  const tRt = state.target.rt;
  const pts: number[] = [];
  for (const [dMz, dRt] of [
    [m.mz_min, m.rt_min],
    [m.mz_max, m.rt_min],
    [m.mz_max, m.rt_max],
    [m.mz_min, m.rt_max],
  ] as [number, number][]) {
    pts.push(mzToWorld(dMz, tMz, t), 0, rtToWorld(dRt, tRt, t));
  }
  return new Float32Array(pts);
}

function render(): void {
  state.needRender = false;
  const renderT0 = performance.now();
  const gpu = state.gpu;
  if (!gpu || !canvas || !state.file || !state.transform) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const hh = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== hh) {
    canvas.width = w;
    canvas.height = hh;
  }
  const gl = gpu.gl;
  gl.viewport(0, 0, w, hh);
  gl.clearColor(0.08, 0.09, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  const vp = state.camera.viewProjection(
    canvas.clientWidth,
    canvas.clientHeight,
  ) as unknown as Float32Array;

  // streaming pipeline: select -> evict -> load -> draw (S9)
  const m = state.file.meta;
  const t = makeTransform(m, state.ui.sx, state.ui.sz);
  if (state.cache && state.loader && state.grid) {
    state.frame++;
    state.cache.beginFrame(state.frame);
    const maxHeight = tOf(state.ui.clampN, state.ui.mode, m.intensity_max) * 0.35 * stretchScale(state.ui.sy);
    const sel = select({
      tidx: state.file.tidx,
      transform: t,
      target: state.target,
      vp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
      detail: state.detail,
      maxHeight,
      isResident: (idx) => state.cache!.has(idx),
    });
    for (const idx of sel.draw) state.cache.markDrawn(idx);
    state.cache.evict(isRoot, freedGpu);
    const wanted = sel.want;
    for (let i = 0; i < state.file.tidx.rootCount; i++) {
      if (!state.cache.has(i)) wanted.push({ idx: i, priority: 1e6 }); // roots always wanted
    }
    state.loader.sync(wanted);
    state.lastDraw = sel.draw;
    drawGrid(vp, t);
    updateStatus();
  }

  const sig = [
    state.camera.azimuth, state.camera.elevation, state.camera.distance,
    state.target.mz, state.target.rt, state.lastDraw.length,
    state.ui.gain, state.ui.clampN, state.ui.mode, state.ui.sy, state.ui.sx, state.ui.sz,
  ].join(",");
  const viewChanged = sig !== state.camSig;
  state.camSig = sig;
  if (viewChanged) scheduleSave(); // camera moves are persisted per file (S12 step 4)
  if (state.hover && (state.pickDirty || viewChanged)) {
    state.pick = doPick(state.hover.x, state.hover.y);
    updateReadout();
    state.pickDirty = false;
  }

  const corners = groundCorners();
  gl.useProgram(gpu.program);
  gl.uniformMatrix4fv(gpu.uVP, false, vp);
  gl.bindVertexArray(gpu.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.vbo);
  gl.bufferData(gl.ARRAY_BUFFER, corners, gl.DYNAMIC_DRAW);
  gl.uniform4f(gpu.uColor, 0.16, 0.17, 0.2, 1);
  gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
  gl.uniform4f(gpu.uColor, 0.5, 0.55, 0.6, 1);
  gl.drawArrays(gl.LINE_LOOP, 0, 4);
  gl.bindVertexArray(null);

  if (state.pick) {
    drawMarker(vp, t.kx * t.sx);
  }

  const axesEl = document.querySelector<HTMLDivElement>("#axes");
  if (axesEl) {
    updateAxes(axesEl, {
      meta: m,
      camera: state.camera,
      transform: t,
      target: state.target,
      vp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
    });
  }

  state.lastRenderMs = performance.now() - renderT0;
  // keep frames coming while anything is still loading
  if (state.loader && (state.loader.inFlight > 0 || state.loader.pending > 0)) requestRender();
}

/** Draw resident grid tiles from the selection; exact tiles wait for S10. */
function drawGrid(vp: Float32Array, t: WorldTransform): void {
  const m = state.file!.meta;
  const tidx = state.file!.tidx;
  const worldPerSec = t.kz * t.sz;
  const ui: GridUniforms = {
    gain: state.ui.gain,
    clampN: state.ui.clampN,
    mode: state.ui.mode,
    intensityMax: m.intensity_max,
    sy: stretchScale(state.ui.sy),
    flatLighting: state.ui.flatLighting,
  };
  const worldPerMz = t.kx * t.sx;
  const canvasEl = document.querySelector<HTMLCanvasElement>("#gl")!;
  const pxPerWorldDiv = 2 * Math.tan((45 * Math.PI) / 360); // camera FOV (OrbitCamera)
  const stickHalfWidthMz =
    (pxPerWorldDiv * state.camera.distance * (canvasEl.clientWidth / canvasEl.clientWidth)) /
    canvasEl.clientHeight /
    worldPerMz;
  const profile = m.spectrum_mode !== "centroid";
  for (const idx of state.lastDraw) {
    const entry = state.cache!.get(idx);
    if (!entry) continue;
    if (entry.kind === "exact") {
      if (!state.showExact || !state.exact || !entry.gpuBuf) continue;
      state.exact.draw(
        entry.gpuBuf,
        vp,
        mzToWorld(tidx.mzMin[idx], state.target.mz, t),
        rtToWorld(tidx.rtMin[idx], state.target.rt, t),
        worldPerMz,
        worldPerSec,
        { profile, gapMz: m.gap_mz, stickHalfWidthMz },
        ui,
        state.grid!.rampTexture,
        0.35,
      );
      continue;
    }
    if (!state.showGrid || entry.gpuLayer === null) continue;
    const cellX = (mzToWorld(tidx.mzMax[idx], state.target.mz, t) - mzToWorld(tidx.mzMin[idx], state.target.mz, t)) / tidx.gridW[idx];
    state.grid!.draw(
      vp,
      {
        gridW: tidx.gridW[idx],
        gridH: tidx.gridH[idx],
        mzMin: tidx.mzMin[idx],
        mzMax: tidx.mzMax[idx],
        rtMin: tidx.rtMin[idx],
        rtMax: tidx.rtMax[idx],
      },
      entry.gpuLayer,
      cellX,
      worldPerSec,
      mzToWorld(tidx.mzMin[idx], state.target.mz, t),
      rtToWorld(tidx.rtMin[idx], state.target.rt, t),
      ui,
    );
  }
}

function stickHalfMz(worldPerMz: number): number {
  if (!canvas || canvas.clientHeight === 0) return 0;
  return (2 * Math.tan((45 * Math.PI) / 360) * state.camera.distance) / canvas.clientHeight / worldPerMz;
}

function pickSurfaceCtx(worldPerMz: number): SurfaceCtx | null {
  if (!state.file || !state.cache) return null;
  return {
    tidx: state.file.tidx,
    scans: state.file.scans,
    meta: state.file.meta,
    cache: state.cache,
    transform: makeTransform(state.file.meta, state.ui.sx, state.ui.sz),
    target: state.target,
    ui: { gain: state.ui.gain, clampN: state.ui.clampN, mode: state.ui.mode, sy: state.ui.sy },
    stickHalfMz: stickHalfMz(worldPerMz),
    drawList: state.lastDraw,
  };
}

function marchHit(ctx: SurfaceCtx, px: number, py: number): MarchHit | null {
  if (!canvas) return null;
  const ray = state.camera.ray(px, py, canvas.clientWidth, canvas.clientHeight);
  if (!ray) return null;
  const t = ctx.transform;
  const maxY = tOf(state.ui.clampN, state.ui.mode, ctx.meta.intensity_max) * 0.35 * stretchScale(state.ui.sy);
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

function doPick(px: number, py: number): PickResult | null {
  if (!canvas || !state.file || !state.cache) return null;
  const vp = state.camera.viewProjection(canvas.clientWidth, canvas.clientHeight) as unknown as Float32Array;
  const t = makeTransform(state.file.meta, state.ui.sx, state.ui.sz);
  const ctx = pickSurfaceCtx(t.kx * t.sx);
  if (!ctx) return null;
  const hit = marchHit(ctx, px, py);
  if (!hit) return null;
  return nearest(
    {
      tidx: state.file.tidx,
      scans: state.file.scans,
      meta: state.file.meta,
      cache: state.cache,
      transform: ctx.transform,
      target: state.target,
      ui: ctx.ui,
      vp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
    },
    hit,
    state.lastDraw,
  );
}

function updateReadout(): void {
  const el = document.querySelector<HTMLDivElement>("#readout");
  if (!el) return;
  const p = state.pick;
  if (!p) {
    el.textContent = "";
    return;
  }
  const rtMin = (p.rt - state.file!.meta.rt_min) / 60;
  let lines = `m/z: ${p.mz.toFixed(5)}\nRT: ${rtMin.toFixed(3)} min\nI: ${p.intensity.toExponential(4)}`;
  if (p.exact) {
    lines += `\nscan ${p.scanId} (spectrum_index ${p.spectrumIndex})`;
  } else {
    lines += "\napproximate - zoom in for real values";
  }
  el.textContent = lines;
}

/** Yellow marker box (top edges + verticals) and ground line via the ground program. */
function drawMarker(vp: Float32Array, worldPerMz: number): void {
  const p = state.pick;
  const gpu = state.gpu;
  if (!p || !gpu || !p.exact || !canvas) return;
  const [wx, wy, wz] = p.world;
  const halfX = Math.max(stickHalfMz(worldPerMz) * worldPerMz * 1.5, 0.004);
  const halfZ = Math.max(halfX * 0.5, 0.004);
  const top = Math.max(wy, 0.01) * 1.15;
  const x0 = wx - halfX;
  const x1 = wx + halfX;
  const z0 = wz - halfZ;
  const z1 = wz + halfZ;
  const pts: number[] = [];
  const edge = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) =>
    pts.push(ax, ay, az, bx, by, bz);
  // top face
  edge(x0, top, z0, x1, top, z0);
  edge(x1, top, z0, x1, top, z1);
  edge(x1, top, z1, x0, top, z1);
  edge(x0, top, z1, x0, top, z0);
  // verticals
  edge(x0, 0, z0, x0, top, z0);
  edge(x1, 0, z0, x1, top, z0);
  edge(x1, 0, z1, x1, top, z1);
  edge(x0, 0, z1, x0, top, z1);
  // thin vertical line to the ground
  edge(wx, 0, wz, wx, top, wz);
  const gl = gpu.gl;
  gl.useProgram(gpu.program);
  gl.uniformMatrix4fv(gpu.uVP, false, vp);
  gl.uniform4f(gpu.uColor, 1.0, 0.9, 0.2, 1);
  gl.bindVertexArray(gpu.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.DYNAMIC_DRAW);
  gl.drawArrays(gl.LINES, 0, pts.length / 3);
  gl.bindVertexArray(null);
}

function updateStatus(): void {
  if (!statusLine || !state.cache || !state.loader) return;
  const c = state.cache;
  const l = state.loader;
  const pick = state.pick;
  statusLine.textContent =
    `${state.label} | ` +
    `tiles resident: ${c.gridResident} grid / ${c.exactResident} exact ` +
    `(${(c.exactBytes / 2 ** 20).toFixed(1)} MB exact, ${c.gridLayers} layers) | ` +
    `in flight: ${l.inFlight} queued: ${l.pending} | fetched: ${(l.bytesFetched / 2 ** 20).toFixed(1)} MB` +
    (pick ? ` | ${pick.mz.toFixed(1)} m/z @ ${(pick.rt / 60).toFixed(2)} min` : "");
}

async function showFile(source: ByteSource, label: string): Promise<void> {
  if (!app) return;
  app.textContent = `opening ${label}...`;
  try {
    const file = await openFile(source);
    if (state.loader) {
      state.loader.dispose();
      state.loader = null;
    }
    state.file = file;
    state.label = label;
    state.transform = makeTransform(file.meta, 0, 0);
    state.target = {
      mz: (file.meta.mz_min + file.meta.mz_max) / 2,
      rt: (file.meta.rt_min + file.meta.rt_max) / 2,
    };
    state.camera = new OrbitCamera();
    state.camera.azimuth = 0.175; // C++ defaults (Camera.cpp db==3)
    state.camera.elevation = 0.7;
    if (!state.gpu) state.gpu = initGpu();
    if (state.gpu && !state.grid) state.grid = GridRenderer.create(state.gpu.gl);
    if (state.gpu && !state.exact) state.exact = new ExactRenderer(state.gpu.gl);
    if (state.grid) {
      state.cache = new TileCache({
        maxGridLayers: state.grid.layers,
        maxExactBytes: 256 * 2 ** 20, // B7: 256 MB of vertex buffers
      });
      if (source instanceof HttpRangeSource) {
        state.loader = new TileLoader({ url: source.url }, file.tidx, {
          scanIds: Int32Array.from(file.scans.spectrumIndex), // real mzML scan ids (worker binary-searches these)
          rtStart: file.scans.rt,
          rtEnd: file.scans.rtEnd,
        });
      } else if (source instanceof BlobSource) {
        state.loader = new TileLoader({ blob: source.blob }, file.tidx, {
          scanIds: Int32Array.from(file.scans.spectrumIndex), // real mzML scan ids (worker binary-searches these)
          rtStart: file.scans.rt,
          rtEnd: file.scans.rtEnd,
        });
      }
      if (state.loader) {
        state.loader.isResidentLike = (idx) => state.cache!.has(idx);
        state.loader.onDone = (idx, reply) => {
          installTile(idx, reply);
          requestRender();
        };
      }
    }
    if (state.gpu && canvas && !state.inputAttached) {
      attachCameraInput(canvas, state.camera, cameraHooks());
      state.inputAttached = true;
    }
    if (!panelRefresh) {
      const panelEl = document.querySelector<HTMLElement>("#panel");
      if (panelEl) {
        panelRefresh = buildPanel(panelEl, {
          ui: state.ui,
          getDetail: () => state.detail,
          setDetail: (n) => {
            state.detail = n;
          },
          onChange: () => {
            requestRender();
            scheduleSave();
          },
          onReset: () => resetView(),
        });
      }
    }
    const saved = loadView(label); // restore per-file controls + camera (S12 step 4)
    if (saved) {
      Object.assign(state.ui, saved.ui);
      state.detail = saved.detail;
      state.camera.setAzimuth(saved.camera.azimuth);
      state.camera.setElevation(saved.camera.elevation);
      state.camera.setDistance(saved.camera.distance);
      state.target = clampTarget(saved.target.mz, saved.target.rt, file.meta);
    }
    panelRefresh?.();
    app.textContent =
      `${label}\n${headerText(file.header)}\ntiles ${file.tidx.tileCount} ` +
      `(roots ${file.tidx.rootCount})  scans ${file.scans.scanCount}\n` +
      metaText(file.meta);
    requestRender();
  } catch (e) {
    app.textContent = `error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

function cameraHooks() {
  return {
    meta: state.file!.meta,
    getTransform: () => makeTransform(state.file!.meta, state.ui.sx, state.ui.sz),
    getTarget: () => state.target,
    setTarget: (mz: number, rt: number) => {
      state.target = { mz, rt };
    },
    requestRender,
    pickData: (px: number, py: number) => {
      const r = doPick(px, py);
      return r ? { mz: r.mz, rt: r.rt } : null;
    },
  };
}

function openBlob(blob: Blob, name: string): void {
  if (!name.toLowerCase().endsWith(".lcms")) {
    if (app) app.textContent = `error: ${name} is not a .lcms file`;
    return;
  }
  void showFile(new BlobSource(blob), name);
}

async function openStored(name: string): Promise<void> {
  const dir = await navigator.storage.getDirectory();
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  await showFile(new BlobSource(file), name);
}

const buildUi = attachBuildUi({
  openStored: async (name) => openStored(name),
  report: (message) => {
    if (app) app.textContent = message;
  },
});

function acceptFile(f: File): void {
  if (!buildUi.handleFile(f)) openBlob(f, f.name);
}

function wireUi(): void {
  const input = document.querySelector<HTMLInputElement>("#file");
  input?.addEventListener("change", () => {
    const f = input.files?.[0];
    if (f) acceptFile(f);
  });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files[0];
    if (f) acceptFile(f);
  });
  window.addEventListener("resize", () => requestRender());
  if (canvas) {
    canvas.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      state.hover = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      state.pickDirty = true;
      requestRender(); // at most one pick per frame (S11 step 7)
    });
    canvas.addEventListener("pointerleave", () => {
      state.hover = null;
      state.pick = null;
      updateReadout();
      requestRender();
    });
  }
  if (canvas) {
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      state.gpu = null;
      state.cache?.clear(freedGpu); // array texture contents are gone
      state.grid = null;
      state.exact = null;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      state.gpu = initGpu();
      state.grid = state.gpu ? GridRenderer.create(state.gpu.gl) : null;
      state.exact = state.gpu ? new ExactRenderer(state.gpu.gl) : null;
      if (state.gpu && state.file) attachCameraInput(canvas, state.camera, cameraHooks());
      requestRender(); // the selector re-requests everything missing
    });
  }
}

function boot(): void {
  wireUi();
  const url = new URL(window.location.href).searchParams.get("url");
  if (url) {
    // resolve against the page, not the (bundled) worker location, so relative
    // ?url= paths and ?url=http://host/file both work from any sub-directory (S14)
    const abs = new URL(url, window.location.href).href;
    void showFile(new HttpRangeSource(abs), abs);
  }
}

boot();

declare global {
  interface Window {
    lcmsState: typeof state;
    lcmsUi: typeof state.ui;
    lcmsStats: () => {
      grid: number;
      exact: number;
      exactBytes: number;
      layers: number;
      inFlight: number;
      queued: number;
      bytes: number;
      draw: number;
    };
    lcmsPickAt: (mz: number, rt: number, y: number) => PickResult | null;
  }
}
window.lcmsState = state; // e2e/debug hook
window.lcmsUi = new Proxy(state.ui, {
  set(target, key, value) {
    (target as Record<string, unknown>)[key as string] = value;
    requestRender(); // console uniform tweaks repaint immediately (S8)
    return true;
  },
});
window.lcmsStats = () => ({
  grid: state.cache?.gridResident ?? 0,
  exact: state.cache?.exactResident ?? 0,
  exactBytes: state.cache?.exactBytes ?? 0,
  layers: state.cache?.gridLayers ?? 0,
  inFlight: state.loader?.inFlight ?? 0,
  queued: state.loader?.pending ?? 0,
  bytes: state.loader?.bytesFetched ?? 0,
  draw: state.lastDraw.length,
  renderMs: state.lastRenderMs,
});
// Runs the real pick pipeline (tileAt + nearest) on a synthetic surface hit,
// bypassing GPU ray-march — used by the S15 exactness probe.
window.lcmsPickAt = (mz: number, rt: number, y: number) => {
  if (!canvas || !state.file || !state.cache) return null;
  const t = makeTransform(state.file.meta, state.ui.sx, state.ui.sz);
  const ctx = pickSurfaceCtx(t.kx * t.sx);
  if (!ctx) return null;
  const vp = state.camera.viewProjection(canvas.clientWidth, canvas.clientHeight) as unknown as Float32Array;
  const hit: MarchHit = {
    world: [mzToWorld(mz, state.target.mz, t), y, rtToWorld(rt, state.target.rt, t)],
    mz,
    rt,
    hitSurface: true,
  };
  return nearest(
    {
      tidx: state.file.tidx,
      scans: state.file.scans,
      meta: state.file.meta,
      cache: state.cache,
      transform: ctx.transform,
      target: state.target,
      ui: ctx.ui,
      vp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
    },
    hit,
    state.lastDraw,
  );
};
