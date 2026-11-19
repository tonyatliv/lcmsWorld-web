import { MAX_DISTANCE, MIN_DISTANCE, OrbitCamera } from "./camera/OrbitCamera.ts";
import { attachCameraInput } from "./camera/input.ts";
import {
  CAMERA_CHANNEL_NAME,
  CameraLink,
  offsetIsZero,
  wireCameraLinkInput,
  type Offset,
  type Pose,
} from "./camera/link.ts";
import { layoutAxes, renderAxesDom, type AxesLayout } from "./ui/axes.ts";
import { loadView, saveView } from "./ui/store.ts";
import { attachBuildUi } from "./ui/build.ts";
import { attachAnnotationPanel } from "./ui/annotationPanel.ts";
import {
  allCompanions,
  companionStoreName,
  companionUrls,
  looksLikeHtml,
  MAX_COMPANION_BYTES,
  pickCompanion,
} from "./annotations/companion.ts";
import { loadSettings, saveSettings, settings, subscribe, type AppSettings } from "./ui/settings.ts";
import { buildMenuBar, type MenuItem } from "./ui/menu.ts";
import { attachSpectrumPane, type PaneHandle, type PaneMode, type MergeInfo } from "./ui/spectrumPane.ts";
import { MS2_FLAG_PEAKS, type Ms2Index } from "./format/ms2.ts";
import { placeBySpectrum } from "./annotations/place.ts";
import { boxSelect, MERGE_MAX, mergeNeighbours, nearestSpectrum, reachFor, stepSpectrum } from "./ms2/select.ts";
import { mergeSpectra } from "./ms2/average.ts";
import type { PaneSpectrum } from "./ui/spectrumPane.ts";
import { HIGHLIGHT } from "./ui/theme.ts";
import { visibleRegion } from "./ui/axes.ts";
import { visibleMs2Count, type GroundProjection, buildPrecursorTree, type PrecursorTree, thinToTarget } from "./ms2/dots.ts";
import type { Ms2Data } from "./format/open.ts";
import { showDialog, type DialogButton } from "./ui/dialog.ts";
import { buildLabel } from "./buildInfo.ts";
import {
  applyTheme,
  groundOutlineColor,
  inkColor,
  parseHex,
} from "./ui/theme.ts";
import {
  clampTarget,
  HEIGHT,
  makeTransform,
  mzToWorld,
  rtToWorld,
  worldToMz,
  worldToRt,
  stretchScale,
  type WorldTransform,
} from "./coords.ts";
import { buildInfoPanel } from "./ui/infoPanel.ts";
import { fmtMz, fmtRtMin } from "./ui/format.ts";
import { headerText } from "./format/header.ts";
import { metaText } from "./format/meta.ts";
import { openFile, type LcmsFile, type OpenOptions } from "./format/open.ts";
import type { Meta } from "./format/meta.ts";
import { BlobSource, HttpRangeSource, PortSource, type ByteSource } from "./io/ByteSource.ts";
import { Ms2BlockFetcher } from "./io/ms2Fetch.ts";
import { parseServerConfig, serverReadUrl, type ServerConfig } from "./server/link.ts";
import { ExactRenderer, type TileBuffers } from "./render/ExactRenderer.ts";
import { GridRenderer, tOf, type GridUniforms } from "./render/GridRenderer.ts";
import { rampBase } from "./render/rampData.ts";
import { FRAG_COMMON, lighting, LIGHT_HEIGHT, LIGHTING_CONFIG, THIN_PEAK_CONFIG, WIREFRAME_CONFIG } from "./render/shaders.ts";
import { GridLinesRenderer } from "./render/gridlines.ts";
import { createOrientationMarker } from "./ui/orientation.ts";
import { createWebGL2, linkProgram, ShaderError } from "./render/gl.ts";
import { TileCache, type CacheEntry } from "./tiles/Cache.ts";
import { TileLoader } from "./tiles/Loader.ts";
import { march, type MarchHit } from "./pick/march.ts";
import { nearest, type PickResult } from "./pick/nearest.ts";
import type { SurfaceCtx } from "./pick/surface.ts";
import { heightAt } from "./pick/surface.ts";
import { select, type DrawItem } from "./tiles/Selector.ts";
import { parseAnnotations, type Annotation } from "./annotations/parse.ts";
import { layoutLabels, LABEL_GAP } from "./annotations/layout.ts";
import {
  makeAnnotationSet,
  drawList,
  filteredEntries,
  setShown,
  nearestStep,
  SHOWN_STEPS,
  type AnnotationSet,
} from "./annotations/selection.ts";
import type { FetchReply } from "./workers/tileWorker.ts";

const bannerEl = document.querySelector<HTMLDivElement>("#banner");
const bannerText = document.querySelector<HTMLSpanElement>("#banner-text");
const canvas = document.querySelector<HTMLCanvasElement>("#gl");
const fileInput = document.querySelector<HTMLInputElement>("#file");
const annInput = document.querySelector<HTMLInputElement>("#annotation-input");
const landingEl = document.querySelector<HTMLDivElement>("#landing");

const VS = `#version 300 es
   layout(location = 0) in vec3 aPos;
uniform mat4 uVP;
void main() { gl_Position = uVP * vec4(aPos, 1.0); }
`;
const FS = `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 outColor;
void main() { outColor = uColor; }
`;
const GROUND_LIT_VS = `#version 300 es
   layout(location = 0) in vec3 aPos;
   uniform mat4 uVP;
   out vec3 vWorld;
   void main() { vWorld = aPos; gl_Position = uVP * vec4(aPos, 1.0); }
   `;
const GROUND_LIT_FS = `#version 300 es
   precision highp float;
   in vec3 vWorld;
   out vec4 outColor;
   ${FRAG_COMMON}
   void main() { outColor = shaded(vWorld, 0.0); }
   `;

interface GpuResources {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  litProgram: WebGLProgram;
  litU: Record<"uVP" | "uRamp" | "uLightPos" | "uEyePos" | "uLightGain" | "uFlatLighting", WebGLUniformLocation | null>;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  uVP: WebGLUniformLocation;
  uColor: WebGLUniformLocation;
}

const state = {
  file: null as LcmsFile | null,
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
  lineDraws: 0,
  frameLog: [] as {
    frame: number;
    dist: number;
    tiles: [number, number, number][]; // idx, kind (0 grid / 1 exact), level
    evicted: number;
    wanted: number;
    minDepthRatio: number; // smallest eye-space depth of any drawn tile box / distance
  }[],
  probeCapture: null as null | { frac: number; w: number; h: number; data: Uint8Array },
  probeOn: false,
  pixelProbe: null as null | { samples: [number, number][] },
  pixelProbeResult: null as null | Uint8Array,
  minWidthOff: false, // F10 debug flag: disables the per-depth minimum width
  ms2Avail: false, // V3: the open file has an M2IX with stored peaks
  ms2Sel: [] as number[], // V4: selected MS2 index rows
  frame: 0,
  lastDraw: [] as number[],
  prevRefined: new Set<number>(),
  drawItems: [] as DrawItem[],
  evictions: 0,
  installs: 0,
  ui: {
    sx: 0,
    sz: 0,
    sy: 0,
    gain: 1,
    clampN: 1,
    mode: 0, // 0 linear, 1 sqrt, 2 log (linear is the default)
    flatLighting: LIGHTING_CONFIG.uniformByDefault,
    zeroGap: 0.5,
  },
  inputAttached: false,
  label: "",
  storedName: null as string | null, // OPFS name when the open file is a stored file (F2)
  needRender: false,
  lastGroundCorners: null as Float32Array | null, // corners used by the last rendered frame (F1/R1 e2e)
  gridLines: null as GridLinesRenderer | null, // F4 ground grid lines
  hover: null as { x: number; y: number } | null,
  pick: null as PickResult | null,
  pickDirty: false,
  camSig: "",
  // M2/N2: identification annotations for the open file (PLAN_ANNOTATIONS2)
  annotations: null as null | {
    name: string; // file name shown to the user
    format: string;
    rtUnit: string;
    skipped: number;
    outside: number; // dropped because outside the file's range
    set: AnnotationSet;
    filter: string; // the panel's filter text, as typed
  },
  // F12/D5: an in-browser build being viewed while it is written
  build: null as null | {
    worker: Worker;
    name: string;
    portSource: PortSource;
    bytesConsumed: number;
    sourceSize: number;
  },
};

/** advances the eased camera movement (camera/input.ts); true while still moving */
let cameraStep: ((nowMs: number) => boolean) | null = null;
let infoRefresh: (() => void) | null = null;
let orientMarker: ReturnType<typeof createOrientationMarker> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

// PLAN_CAMERA: linked cameras across viewer windows; null when this browser has
// no BroadcastChannel (the menu item is then disabled, 1.5).
let camLink: CameraLink | null = null;
const camLinkEl = document.querySelector<HTMLElement>("#cam-link");

/** this window's camera pose in data units (1.2); null while no file is open */
function camPose(): Pose | null {
  if (!state.file) return null;
  const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
  return {
    mz: state.target.mz,
    rt: state.target.rt,
    az: state.camera.azimuth,
    el: state.camera.elevation,
    dMz: state.camera.distance / (t.kx * t.sx),
  };
}

/** apply a pose: instant (not the wheel animation), clamped like every move (1.2) */
function applyCamPose(p: Pose): void {
  const vm = viewMeta();
  const t = makeTransform(vm, state.ui.sx, state.ui.sz);
  const c = clampTarget(p.mz, p.rt, vm);
  state.target = { mz: c.mz, rt: c.rt };
  state.camera.setAzimuth(p.az);
  state.camera.setElevation(p.el);
  state.camera.setDistance(p.dMz * t.kx * t.sx); // setDistance clamps to [MIN, MAX]
  requestRender();
}

function updateCamLinkLabel(): void {
  if (!camLinkEl) return;
  const linked = camLink !== null && camLink.locked;
  camLinkEl.hidden = !linked;
  if (linked && camLink) {
    camLinkEl.textContent = offsetIsZero(camLink.offset) ? "linked" : "linked (offset)";
    camLinkEl.title = "Cameras linked across windows. Alt+drag / Alt+wheel moves this window only.";
  }
}

function initCamLink(): void {
  if (typeof BroadcastChannel === "undefined") return;
  camLink = new CameraLink(new BroadcastChannel(CAMERA_CHANNEL_NAME), {
    currentPose: camPose,
    applyPose: applyCamPose,
    updateLabel: updateCamLinkLabel,
  });
  if (canvas) wireCameraLinkInput(canvas, camLink);
  updateCamLinkLabel();
}

/** Menu-bar status notice for build/file messages. */
function showBanner(message: string): void {
  if (!bannerEl || !bannerText) return;
  bannerText.textContent = message;
  bannerEl.title = message;
  bannerEl.hidden = false;
}

// K6: server.json tells us a server bundle sits next to the viewer; null = none.
let serverCfg: ServerConfig | null = null;
let serverCfgPromise: Promise<void> | null = null;
// K6.3: the file was opened via ?url= or ?file=, so the address links to it.
let openedFromLink = false;

function loadServerConfig(): Promise<void> {
  if (!serverCfgPromise) {
    serverCfgPromise = (async () => {
      try {
        const resp = await fetch(new URL("server.json", window.location.href).href, {
          cache: "no-store",
        });
        if (!resp.ok) return;
        serverCfg = parseServerConfig(await resp.text());
      } catch {
        // no server.json (or invalid JSON): the viewer behaves exactly as before
      }
    })();
  }
  return serverCfgPromise;
}

function diagnosticsLine(): string {
  if (!state.cache || !state.loader) return "";
  const c = state.cache;
  const l = state.loader;
  const decode =
    l.decodeSampleCount > 0
      ? ` | tile decode median ${l.medianDecodeMs.toFixed(1)} ms (${l.decodeSampleCount})`
      : "";
  return (
    `${state.label} | ` +
    `tiles resident: ${c.gridResident} grid / ${c.exactResident} exact ` +
    `(${(c.exactBytes / 2 ** 20).toFixed(1)} MB exact, ${c.gridLayers} layers) | ` +
    `in flight: ${l.inFlight} queued: ${l.pending} | fetched: ${(l.bytesFetched / 2 ** 20).toFixed(1)} MB` +
    decode +
    (state.pick ? ` | ${fmtMz(state.pick.mz)} m/z @ ${fmtRtMin(state.pick.rt)} min` : "")
  );
}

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
    const vm = viewMeta();
    state.target = { mz: (vm.mz_min + vm.mz_max) / 2, rt: (vm.rt_min + vm.rt_max) / 2 };
  }
  state.ui.sx = 0;
  state.ui.sz = 0;
  state.ui.sy = 0;
  state.ui.gain = 1;
  state.ui.clampN = 1;
  state.ui.zeroGap = 0.5;
  state.ui.mode = 1;
  state.ui.flatLighting = LIGHTING_CONFIG.uniformByDefault;
  state.detail = 5;
}

function requestRender(): void {
  if (state.needRender) return;
  state.needRender = true;
  requestAnimationFrame(render);
}

let lastAxesLayout: AxesLayout | null = null;

function initGpu(): GpuResources | null {
  if (!canvas) return null;
  const gl = createWebGL2(canvas);
  if (!gl) {
    showBanner("WebGL2 is not available in this browser.");
    return null;
  }
  let program: WebGLProgram;
  try {
    program = linkProgram(gl, VS, FS, "ground");
  } catch (e) {
    if (e instanceof ShaderError) showBanner(`shader error: ${e.message}`);
    throw e;
  }
  const litProgram = linkProgram(gl, GROUND_LIT_VS, GROUND_LIT_FS, "ground-lit");
  const litU = {
    uVP: gl.getUniformLocation(litProgram, "uVP"),
    uRamp: gl.getUniformLocation(litProgram, "uRamp"),
    uLightPos: gl.getUniformLocation(litProgram, "uLightPos"),
    uEyePos: gl.getUniformLocation(litProgram, "uEyePos"),
    uLightGain: gl.getUniformLocation(litProgram, "uLightGain"),
    uFlatLighting: gl.getUniformLocation(litProgram, "uFlatLighting"),
  };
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
    litProgram,
    litU,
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
      // F1/R5: make room for exactly this one layer; if that still fails,
      // drop the tile and make the loader back off for 2 s (no fetch loop).
      state.cache.evict(isRoot, (e) => {
        state.evictions++;
        freedGpu(e);
      }, { gridLayers: 1 });
      layer = state.grid.allocLayer();
      if (layer === null) {
        state.loader?.markFailed(idx);
        return;
      }
    }
    state.grid.uploadPlane(layer, reply.plane!, reply.rowRt!);
    state.cache.insert({ ...base, kind: "grid", gpuLayer: layer });
    state.installs++;
  } else {
    const bytes = reply.instances!.byteLength;
    if (state.cache.exactBytes + bytes > state.cache.budgets.maxExactBytes) {
      state.cache.evict(isRoot, (e) => { state.evictions++; freedGpu(e); }, { exactBytes: bytes });
      if (state.cache.exactBytes + bytes > state.cache.budgets.maxExactBytes) {
        state.loader?.markFailed(idx);
        return;
      }
    }
    const buffers = state.exact ? state.exact.createTileBuffers(reply.instances!) : null;
    state.cache.insert({ ...base, kind: "exact", gpuLayer: null, gpuBuf: buffers });
    state.installs++;
  }
}

function groundQuad(t: WorldTransform, mzMin: number, mzMax: number, rtMin: number, rtMax: number): number[] {
  // bbox -> camera-relative world corners (B7; doubles first, float32 storage)
  const tMz = state.target.mz;
  const tRt = state.target.rt;
  const pts: number[] = [];
  for (const [dMz, dRt] of [
    [mzMin, rtMin],
    [mzMax, rtMin],
    [mzMax, rtMax],
    [mzMin, rtMax],
  ] as [number, number][]) {
    pts.push(mzToWorld(dMz, tMz, t), 0, rtToWorld(dRt, tRt, t));
  }
  return pts;
}

function groundCorners(t: WorldTransform): Float32Array {
  const vm = viewMeta();
  return new Float32Array(groundQuad(t, vm.mz_min, vm.mz_max, vm.rt_min, vm.rt_max));
}

function render(): void {
  state.needRender = false;
  if (state.camera.stepZoom()) requestRender(); // keep frames coming while wheel-zoom settles
  if (cameraStep?.(performance.now())) requestRender(); // ... and while a drag eases out
  camLink?.frame(); // PLAN_CAMERA 1.3: linked-camera check (one boolean when unlinked)
  const renderT0 = performance.now();
  const gpu = state.gpu;
  if (!gpu || !canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const hh = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== hh) {
    canvas.width = w;
    canvas.height = hh;
  }
  const gl = gpu.gl;
  gl.viewport(0, 0, w, hh);
  // F2 (D4): the background is an application setting, not a constant
  const bg = parseHex(settings().background);
  gl.enable(gl.POLYGON_OFFSET_FILL); // F9: fills recede so the wireframe lines pass depth
  gl.polygonOffset(1, 1);
  gl.clearColor(bg[0] / 255, bg[1] / 255, bg[2] / 255, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (!state.file) {
    state.lastGroundCorners = null;
    drawAnnotations(); // clears the annotation overlay when there is no file (M3)
    if (state.probeOn && canvas && state.gpu) {
      const pw = canvas.width;
      const ph = canvas.height;
      const buf = new Uint8Array(pw * ph * 4);
      state.gpu.gl.readPixels(0, 0, pw, ph, state.gpu.gl.RGBA, state.gpu.gl.UNSIGNED_BYTE, buf);
      const emptyBg = parseHex(settings().background);
      let non = 0;
      for (let i = 0; i < pw * ph; i++) {
        if (Math.abs(buf[i * 4] - emptyBg[0]) > 12 || Math.abs(buf[i * 4 + 1] - emptyBg[1]) > 12 || Math.abs(buf[i * 4 + 2] - emptyBg[2]) > 12) non++;
      }
      state.probeCapture = { frac: non / (pw * ph), w: pw, h: ph, data: buf };
    }
    state.lastRenderMs = performance.now() - renderT0;
    return; // empty stage: background only
  }

  const vp = state.camera.viewProjection(
    canvas.clientWidth,
    canvas.clientHeight,
  ) as unknown as Float32Array;

  const m = state.file.meta;
  const vm = viewMeta();
  const t = makeTransform(vm, state.ui.sx, state.ui.sz);
  // One point light above the plane, placed and sized by LIGHTING_CONFIG (render/shaders.ts).
  // With followStretch it is raised with the horizontal stretch so the fall-off stays
  // even, and the gain keeps the brightness under the light constant.
  {
    const eye = state.camera.eye();
    const stretch = LIGHTING_CONFIG.followStretch ? Math.max(1, t.sx, t.sz) : 1;
    lighting.eyePos = [eye[0], eye[1], eye[2]];
    lighting.lightPos = [
      mzToWorld(vm.mz_min + (vm.mz_max - vm.mz_min) * LIGHTING_CONFIG.mzPosition, state.target.mz, t),
      LIGHT_HEIGHT * stretch,
      rtToWorld(vm.rt_min + (vm.rt_max - vm.rt_min) * LIGHTING_CONFIG.timePosition, state.target.rt, t),
    ];
    lighting.gain = stretch * stretch;
  }

  // F4 order: ground, then grid lines, then tiles (depth test hides lines under peaks)
  const corners = groundCorners(t);
  state.lastGroundCorners = corners;
  gl.useProgram(gpu.program);
  gl.enable(gl.DEPTH_TEST);
  gl.uniformMatrix4fv(gpu.uVP, false, vp);
  gl.bindVertexArray(gpu.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.vbo);
  // E4 / H4: the plane is the ramp's base colour, shaded by the same code as the tiles
  const base = rampBase();
  const gfill = [base[0] * 255, base[1] * 255, base[2] * 255]; // unlit; used only for the not-yet-built part
  // Draws the 4 vertices currently in the buffer as a lit quad, then restores the flat program.
  const litFill = (): void => {
    if (!state.grid) {
      gl.uniform4f(gpu.uColor, gfill[0] / 255, gfill[1] / 255, gfill[2] / 255, 1);
      gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
      return;
    }
    gl.useProgram(gpu.litProgram);
    gl.uniformMatrix4fv(gpu.litU.uVP, false, vp);
    gl.uniform3f(gpu.litU.uLightPos, lighting.lightPos[0], lighting.lightPos[1], lighting.lightPos[2]);
    gl.uniform3f(gpu.litU.uEyePos, lighting.eyePos[0], lighting.eyePos[1], lighting.eyePos[2]);
    gl.uniform1f(gpu.litU.uLightGain, lighting.gain);
    gl.uniform1f(gpu.litU.uFlatLighting, state.ui.flatLighting ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, state.grid.rampTexture);
    gl.uniform1i(gpu.litU.uRamp, 2);
    gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
    gl.useProgram(gpu.program);
    gl.uniformMatrix4fv(gpu.uVP, false, vp);
  };
  const gotl = groundOutlineColor(settings().background);
  const bgc = parseHex(settings().background);
  if (vm.rt_max > m.rt_max) {
    // F12: while building, the ground beyond the built part is 50 % lighter and
    // a line marks the build frontier
    const built = new Float32Array(groundQuad(t, vm.mz_min, vm.mz_max, vm.rt_min, m.rt_max));
    gl.bufferData(gl.ARRAY_BUFFER, built, gl.DYNAMIC_DRAW);
    litFill();
    const ring = new Float32Array([
      ...groundQuad(t, vm.mz_min, vm.mz_max, m.rt_max, m.rt_max).slice(0, 6), // built far edge (mz_min, mz_max)
      ...groundQuad(t, vm.mz_min, vm.mz_max, vm.rt_max, vm.rt_max).slice(0, 6),
    ]);
    gl.bufferData(gl.ARRAY_BUFFER, ring, gl.DYNAMIC_DRAW);
    const light = [
      (gfill[0] + bgc[0]) / 2,
      (gfill[1] + bgc[1]) / 2,
      (gfill[2] + bgc[2]) / 2,
    ];
    gl.uniform4f(gpu.uColor, light[0] / 255, light[1] / 255, light[2] / 255, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const frontier = new Float32Array(groundQuad(t, vm.mz_min, vm.mz_max, m.rt_max, m.rt_max).slice(0, 6));
    gl.bufferData(gl.ARRAY_BUFFER, frontier, gl.DYNAMIC_DRAW);
    gl.uniform4f(gpu.uColor, gotl[0] / 255, gotl[1] / 255, gotl[2] / 255, 1);
    gl.drawArrays(gl.LINE_STRIP, 0, 2);
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.LINE_LOOP, 0, 4);
  } else {
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.DYNAMIC_DRAW);
    litFill();
    gl.uniform4f(gpu.uColor, gotl[0] / 255, gotl[1] / 255, gotl[2] / 255, 1);
    gl.drawArrays(gl.LINE_LOOP, 0, 4);
  }
  gl.bindVertexArray(null);

  const layout = layoutAxes({
    meta: vm,
    camera: state.camera,
    transform: t,
    target: state.target,
    vp,
    viewW: canvas.clientWidth,
    viewH: canvas.clientHeight,
  });
  lastAxesLayout = layout;
  lastT = t;
  lastVp = vp;

  // MS2 overlays (selection boxes, precursor crosses, DIA window lines) are
  // collected here and drawn AFTER the tiles with the depth test off: on the
  // ground they sat under the surface's own zero-intensity floor and were never
  // visible (user check 2026-11-18), and a precursor is usually under a peak.
  const ms2Overlay: { verts: Float32Array; rgb: [number, number, number]; alpha: number }[] = [];
  // MS2 view 1.4: ground boxes + precursor markers for the selection.
  if (state.ms2Avail && ms2Data && state.ms2Sel.length) {
    const verts = ms2SelVertices(ms2Data.index, state.ms2Sel, vm, t, state.target, state.ui.sy);
    if (verts.length > 0) {
      ms2Overlay.push({ verts, rgb: parseHex(HIGHLIGHT), alpha: 0.95 });
    }
  }

  // MS2 view 1.1 item 5: precursor dots (DDA) / DIA window edge lines.
  if (state.ms2Avail && ms2Data && settings().ms2Dots) {
    const region = visibleRegion({
      meta: vm,
      camera: state.camera,
      transform: t,
      target: state.target,
      vp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
    });
    if (!state.gridLines) state.gridLines = new GridLinesRenderer(gl);
    const acq = vm.ms2?.acquisition ?? "unknown";
    if (acq === "dda" || acq === "unknown") {
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      const pr = groundProjection(vp, t, state.target, cw, ch);
      // While the view moves the markers fade out and are not recomputed; once it
      // has moved less than half a pixel per frame for MS2_DOT_SETTLE_MS they are
      // recomputed and fade back in (user, 2026-11-18: thinning made them jump
      // about during camera moves). Pixels, not "camera animating": wheel-zoom
      // easing has a long, invisible tail.
      const now = performance.now();
      const dtFade = Math.min(100, Math.max(0, now - ms2FadeT));
      ms2FadeT = now;
      const ix0 = ms2Data.index;
      // reference points: the ground under four fixed screen positions around the
      // centre in the previous frame (the centre itself does not move under
      // rotation or zoom about it)
      const refs: [number, number][] = [];
      if (ms2PrevPr) {
        for (const [fx, fy] of [[0.3, 0.5], [0.7, 0.5], [0.5, 0.35], [0.5, 0.65]]) {
          const g = unprojectGround(ms2PrevPr, fx * cw, fy * ch);
          if (g) refs.push(g);
        }
      }
      const shift = ms2PrevPr && ms2PrevW === cw && ms2PrevH === ch ? viewShiftPx(ms2PrevPr, pr, refs) : Infinity;
      ms2PrevPr = pr;
      ms2LastShift = shift;
      ms2PrevW = cw;
      ms2PrevH = ch;
      if (ms2ThinIndex !== ix0) {
        // new file: nothing drawn yet; show markers once the view is still
        ms2ThinIndex = ix0;
        ms2ThinRows = [];
        ms2Moved = true;
        ms2LastMoveAt = now;
      } else if (shift > 0.5) {
        ms2Moved = true;
        ms2LastMoveAt = now;
      }
      if (ms2Moved && now - ms2LastMoveAt < MS2_DOT_SETTLE_MS) {
        ms2DotAlpha = Math.max(0, ms2DotAlpha - dtFade / MS2_DOT_FADE_MS);
        if (ms2SettleTimer === null) {
          ms2SettleTimer = setTimeout(() => {
            ms2SettleTimer = null;
            requestRender();
          }, MS2_DOT_SETTLE_MS + 10);
        }
        if (ms2DotAlpha > 0) requestRender();
      } else if (ms2Moved) {
        ms2Moved = false;
        ms2DotAlpha = 0;
        if (ms2TreeIndex !== ix0) {
          const tTree = performance.now();
          ms2Tree = buildPrecursorTree(ix0); // once per file
          ms2TreeIndex = ix0;
          lastMs2TreeMs = performance.now() - tTree;
        }
        const tThin = performance.now();
        ms2ThinRows = thinToTarget(ix0, region, pr, cw, ch, ms2Tree!).rows;
        lastMs2ThinMs = performance.now() - tThin;
        ms2ThinIndex = ix0;
        requestRender();
      } else if (ms2DotAlpha < 1) {
        ms2DotAlpha = Math.min(1, ms2DotAlpha + dtFade / MS2_DOT_FADE_MS);
        requestRender();
      }
      const rows = ms2DotAlpha > 0 ? ms2ThinRows : [];
      lastMs2DotCount = rows.length;
      if (lastMs2DotCount > 0) {
        const ix = ms2Data.index;
        // a cross (+-6 px) and a diamond (4 px) per precursor, sized on screen:
        // data units per pixel come from the ground projection at each point
        const CROSS_PX = 6;
        const DIAMOND_PX = 4;
        const verts = new Float32Array(rows.length * 3 * 2 * 6);
        let o = 0;
        const put = (mz: number, rt: number): void => {
          verts[o++] = mzToWorld(mz, state.target.mz, t);
          verts[o++] = 0;
          verts[o++] = rtToWorld(rt, state.target.rt, t);
        };
        const scr = (mz: number, rt: number): [number, number] => {
          const w = pr.wm * mz + pr.wr * rt + pr.w0;
          return [(pr.xm * mz + pr.xr * rt + pr.x0) / w, (pr.ym * mz + pr.yr * rt + pr.y0) / w];
        };
        const dm = Math.max((region.mz1 - region.mz0) / 1000, 1e-9);
        const dr = Math.max((region.rt1 - region.rt0) / 1000, 1e-9);
        for (const r of rows) {
          const mz = ix.precursorMz[r];
          const rt = ix.rt[r];
          const p0 = scr(mz, rt);
          const pm = scr(mz + dm, rt);
          const pt = scr(mz, rt + dr);
          const mzPerPx = dm / Math.max(Math.hypot(pm[0] - p0[0], pm[1] - p0[1]), 1e-9);
          const rtPerPx = dr / Math.max(Math.hypot(pt[0] - p0[0], pt[1] - p0[1]), 1e-9);
          const hw = CROSS_PX * mzPerPx;
          const ht = CROSS_PX * rtPerPx;
          const dw = DIAMOND_PX * mzPerPx;
          const dt = DIAMOND_PX * rtPerPx;
          put(mz - hw, rt); put(mz + hw, rt);
          put(mz, rt - ht); put(mz, rt + ht);
          put(mz - dw, rt); put(mz, rt - dt);
          put(mz, rt - dt); put(mz + dw, rt);
          put(mz + dw, rt); put(mz, rt + dt);
          put(mz, rt + dt); put(mz - dw, rt);
        }
        ms2Overlay.push({ verts: verts.subarray(0, o), rgb: parseHex(HIGHLIGHT), alpha: 0.95 * ms2DotAlpha });
      }
    } else if (acq === "dia") {
      // The M2WN table is the window list; draw the edges of every window that
      // projects wider than 40 px at the camera target's RT, along the visible
      // time span (1.1 item 5).
      lastMs2DotCount = 0;
      const wins = ms2Data.windows;
      if (wins) {
        const verts: number[] = [];
        for (let w = 0; w < wins.lo.length; w++) {
          const lo = wins.lo[w];
          const hi = wins.hi[w];
          const a = projectData(lo, state.target.rt, 0);
          const b = projectData(hi, state.target.rt, 0);
          if (!a || !b || Math.abs(a[0] - b[0]) <= 40) continue;
          for (const e of [lo, hi]) {
            const x = mzToWorld(e, state.target.mz, t);
            verts.push(x, 0, rtToWorld(region.rt0, state.target.rt, t));
            verts.push(x, 0, rtToWorld(region.rt1, state.target.rt, t));
          }
          lastMs2DotCount += 2;
        }
        if (verts.length > 0) ms2Overlay.push({ verts: new Float32Array(verts), rgb: parseHex(HIGHLIGHT), alpha: 0.6 });
      }
    }
  } else {
    lastMs2DotCount = 0;
  }

  if (settings().showGridLines) {
    if (!state.gridLines) state.gridLines = new GridLinesRenderer(gl);
    const ink = parseHex(inkColor(settings().background));
    state.gridLines.draw(
      vp,
      GridLinesRenderer.buildVertices(layout.mzLines, layout.rtLines, vm, t, state.target),
      ink,
      0.5,
    );
  }

  // streaming pipeline: select -> evict -> load -> draw (S9)
  if (state.cache && state.loader && state.grid) {
    state.frame++;
    state.cache.beginFrame(state.frame);
    const maxHeight = tOf(state.ui.clampN, state.ui.mode, m.intensity_max) * HEIGHT * stretchScale(state.ui.sy);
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
      prevRefined: state.prevRefined,
      budgets: {
        gridLayers: state.cache.budgets.maxGridLayers,
        exactBytes: state.cache.budgets.maxExactBytes,
      },
    });
    state.prevRefined = sel.refined;
    for (const idx of sel.used) state.cache.markUsed(idx);
    let evicted = 0;
    state.cache.evict(isRoot, (e) => {
      evicted++;
      state.evictions++;
      freedGpu(e);
    });
    // F10 frame log (ring buffer, 600): near-geometry vs ancestor-redraw clues
    {
      const tidx = state.file!.tidx;
      const eye = state.camera.eye();
      const el = Math.hypot(eye[0], eye[1], eye[2]) || 1;
      const f = [-eye[0] / el, -eye[1] / el, -eye[2] / el];
      const mh = maxHeight;
      let minDepth = Infinity;
      const tiles: [number, number, number][] = [];
      for (const { idx } of sel.draw) {
        tiles.push([idx, tidx.kind[idx], tidx.level[idx]]);
        const x0 = mzToWorld(tidx.mzMin[idx], state.target.mz, t);
        const x1 = mzToWorld(tidx.mzMax[idx], state.target.mz, t);
        const z0 = rtToWorld(tidx.rtMin[idx], state.target.rt, t);
        const z1 = rtToWorld(tidx.rtMax[idx], state.target.rt, t);
        for (const x of [x0, x1])
          for (const z of [z0, z1])
            for (const y of [0, mh]) minDepth = Math.min(minDepth, x * f[0] + y * f[1] + z * f[2] + el);
      }
      state.frameLog.push({
        frame: state.frame,
        dist: state.camera.distance,
        tiles,
        evicted,
        wanted: sel.want.length,
        minDepthRatio: sel.draw.length ? minDepth / state.camera.distance : 1,
      });
      if (state.frameLog.length > 600) state.frameLog.shift();
    }
    const wanted = sel.want;
    for (let i = 0; i < state.file.tidx.rootCount; i++) {
      if (!state.cache.has(i)) wanted.push({ idx: i, priority: 1e6 }); // roots always wanted
    }
    state.loader.sync(wanted);
    state.drawItems = sel.draw;
    state.lastDraw = [...new Set(sel.draw.map((d) => d.idx))]; // unique tile indices, used by picking
    drawGrid(vp, t);
    state.lineDraws = drawWire(vp, t);
  } else state.lineDraws = 0;

  if (ms2Overlay.length > 0) {
    if (!state.gridLines) state.gridLines = new GridLinesRenderer(gl);
    for (const o of ms2Overlay) state.gridLines.draw(vp, o.verts, o.rgb, o.alpha, false);
    gl.enable(gl.DEPTH_TEST);
  }

  const sig = [
    state.camera.azimuth, state.camera.elevation, state.camera.distance,
    state.target.mz, state.target.rt, state.lastDraw.length,
    state.ui.gain, state.ui.clampN, state.ui.mode, state.ui.sy, state.ui.sx, state.ui.sz,
    state.ui.zeroGap,
  ].join(",");
  const viewChanged = sig !== state.camSig;
  state.camSig = sig;
  if (orientMarker && settings().showOrientation) {
    orientMarker.draw(state.camera.azimuth, state.camera.elevation, inkColor(settings().background));
  }
  if (viewChanged) scheduleSave(); // camera moves are persisted per file (S12 step 4)
  if (state.hover && (state.pickDirty || viewChanged)) {
    state.pick = doPick(state.hover.x, state.hover.y);
    state.pickDirty = false;
  }
  infoRefresh?.(); // F3: information panel tracks file / cursor / view / diagnostics

  updateMarker(vp);

  const axesEl = document.querySelector<HTMLDivElement>("#axes");
  if (axesEl) {
    const shown: AxesLayout = settings().showAxisNumbers
      ? layout
      : { mzLines: layout.mzLines, rtLines: layout.rtLines, labels: [], titles: [] };
    renderAxesDom(axesEl, shown);
  }

  drawAnnotations(); // M3: labels ride every render that the axes overlay rides

  if (state.probeOn && canvas && state.gpu) {
    const w = canvas.width;
    const h = canvas.height;
    const buf = new Uint8Array(w * h * 4);
    state.gpu.gl.readPixels(0, 0, w, h, state.gpu.gl.RGBA, state.gpu.gl.UNSIGNED_BYTE, buf);
    const bg = parseHex(settings().background);
    let non = 0;
    for (let i = 0; i < w * h; i++) {
      if (Math.abs(buf[i * 4] - bg[0]) > 12 || Math.abs(buf[i * 4 + 1] - bg[1]) > 12 || Math.abs(buf[i * 4 + 2] - bg[2]) > 12) non++;
    }
    state.probeCapture = { frac: non / (w * h), w, h, data: buf };
  }
  if (state.pixelProbe && canvas && state.gpu) {
    const scale = canvas.clientWidth > 0 ? canvas.width / canvas.clientWidth : 1;
    const out = new Uint8Array(state.pixelProbe.samples.length * 4);
    const sub = new Uint8Array(4);
    state.pixelProbe.samples.forEach(([x, y], i) => {
      const dx = Math.round(x * scale);
      const dy = Math.round(canvas.height - y * scale);
      if (dx >= 0 && dx < canvas.width && dy >= 0 && dy < canvas.height) {
        gl.readPixels(dx, dy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, sub);
        out.set(sub, i * 4);
      }
    });
    state.pixelProbeResult = out;
    state.pixelProbe = null;
  }
  state.lastRenderMs = performance.now() - renderT0;
  // keep frames coming while anything is still loading
  if (state.loader && (state.loader.inFlight > 0 || state.loader.pending > 0)) requestRender();
}

/** M3: rebuild the DOM overlay of annotation dots, stems and labels. */
let annCharW: number | null = null; // cached width of one monospace character at 11px

function drawAnnotations(): void {
  const el = document.querySelector<HTMLElement>("#annotations");
  if (!el) return;
  const a = state.annotations;
  if (!state.file || !a || !settings().showAnnotations) {
    hideAnnPool();
    annKey = "";
    return;
  }
  // N3: skip the whole overlay when nothing it depends on has changed
  const s = settings();
  const cache = state.cache;
  const key = [
    state.camSig,
    a.set.version,
    s.mergeIdents ? 1 : 0,
    s.annotationLabels,
    canvas?.clientWidth ?? 0,
    canvas?.clientHeight ?? 0,
    cache ? cache.gridResident + cache.exactResident : 0, // label heights change as tiles arrive
  ].join("|");
  if (key === annKey) return;
  annKey = key;
  if (annCharW === null) {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return;
    ctx.font = "11px monospace";
    annCharW = ctx.measureText("M").width;
  }
  const charW = annCharW;
  const idx = drawList(a.set, s.mergeIdents, s.annotationLabels);
  const drawn = idx.map((i) => a.set.list[i]);
  const proj = makeProjector();
  const top = makeSurfaceTop();
  if (!proj) {
    hideAnnPool();
    annKey = "";
    return;
  }
  const placed = layoutLabels({
    annotations: drawn,
    filter: "", // the filter no longer affects drawing (N3)
    maxLabels: idx.length,
    viewW: canvas?.clientWidth ?? 0,
    viewH: canvas?.clientHeight ?? 0,
    projectGround: (mz, rt) => proj(mz, rt, 0),
    projectTop: (mz, rt) => proj(mz, rt, top?.(mz, rt) ?? 0),
    textWidth: (str) => str.length * charW,
  });
  for (let k = 0; k < placed.length; k++) {
    const p = placed[k];
    let entry = annPool[k];
    if (!entry) {
      const dot = document.createElement("div");
      dot.className = "ann-dot";
      const stem = document.createElement("div");
      stem.className = "ann-stem";
      const lab = document.createElement("div");
      lab.className = "ann-label";
      el.append(dot, stem, lab);
      const e: (typeof annPool)[number] = { dot, stem, lab, ann: null };
      annPool.push(e);
      entry = e;
      lab.addEventListener("click", () => {
        if (entry.ann) flyTo(entry.ann);
      });
    }
    const annotation = drawn[p.index];
    entry.dot.style.left = `${p.x}px`;
    entry.dot.style.top = `${p.y}px`;
    entry.stem.style.left = `${p.x}px`;
    entry.stem.style.top = `${p.y - LABEL_GAP}px`;
    entry.stem.style.height = `${LABEL_GAP}px`;
    entry.lab.style.left = `${p.bx}px`;
    entry.lab.style.top = `${p.by}px`;
    entry.lab.style.width = `${p.bw}px`;
    if (entry.ann !== annotation) {
      let title = `${annotation.label}\nm/z ${annotation.mz.toFixed(4)}  RT ${(annotation.rt / 60).toFixed(2)} min`;
      if (annotation.score !== null) title += `\nscore ${annotation.score}`;
      if (annotation.accession !== "") title += `\n${annotation.accession}`;
      if (annotation.mods !== "") title += `\n${annotation.mods}`;
      if (s.mergeIdents) {
        const g = a.set.groups[a.set.groupOf[idx[p.index]]];
        if (g.length > 1) title += `\n${g.length} identifications of this peptide`;
      }
      entry.lab.textContent = annotation.label;
      entry.lab.title = title;
      entry.ann = annotation;
    }
    entry.dot.style.display = "";
    entry.stem.style.display = "";
    entry.lab.style.display = "";
  }
  for (let k = placed.length; k < annPool.length; k++) {
    const e = annPool[k];
    e.dot.style.display = "none";
    e.stem.style.display = "none";
    e.lab.style.display = "none";
    e.ann = null;
  }
}

/** N3: reuse the overlay DOM elements instead of rebuilding them every frame. */
const annPool: { dot: HTMLDivElement; stem: HTMLDivElement; lab: HTMLDivElement; ann: Annotation | null }[] = [];
let annKey = "";

function hideAnnPool(): void {
  for (const e of annPool) {
    e.dot.style.display = "none";
    e.stem.style.display = "none";
    e.lab.style.display = "none";
    e.ann = null;
  }
}

/** World-space rect of the file's m/z x time window (camera-relative), fixes.md F4. */
function dataWindowClip(t: WorldTransform): [number, number, number, number] {
  const vm = viewMeta();
  return [
    mzToWorld(vm.mz_min, state.target.mz, t),
    mzToWorld(vm.mz_max, state.target.mz, t),
    rtToWorld(vm.rt_min, state.target.rt, t),
    rtToWorld(vm.rt_max, state.target.rt, t),
  ];
}

/** Intersection of two world clip rects; a degenerate rect discards the whole tile. */
function intersectClip(
  clip: [number, number, number, number] | null,
  b: [number, number, number, number],
): [number, number, number, number] {
  if (!clip) return b;
  return [Math.max(clip[0], b[0]), Math.min(clip[1], b[1]), Math.max(clip[2], b[2]), Math.min(clip[3], b[3])];
}

/** Draw resident grid tiles from the selection; exact tiles wait for S10. */
function drawGrid(vp: Float32Array, t: WorldTransform): void {
  const m = state.file!.meta;
  const tidx = state.file!.tidx;
  // fixes.md: root grid tiles may span slightly past the data window (the
  // builder slices m/z at grid edges); clip every grid draw to the file's m/z
  // and time rect so their zero-value borders cannot paint outside it
  const win = dataWindowClip(t);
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
  const pxScale = canvas && canvas.clientHeight > 0 ? (2 * Math.tan((45 * Math.PI) / 360)) / canvas.clientHeight : 0;
  for (const { idx, clip } of state.drawItems) {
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
        {
          zeroGap: state.ui.zeroGap,
          hasGhosts: entry.cpu?.hasGhosts ?? false,
          pxScale,
          minWidthOff: state.minWidthOff,
        },
        ui,
        state.grid!.rampTexture,
        HEIGHT,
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
      intersectClip(clip, win),
    );
  }
}

/** F9 wireframe: one line pass per tile after all fills, alpha-skipped when dense. */
function drawWire(vp: Float32Array, t: WorldTransform): number {
  if (!settings().wireframe || !state.cache || !canvas) return 0;
  const m = state.file!.meta;
  const tidx = state.file!.tidx;
  const win = dataWindowClip(t); // fixes.md F4: same window clip as the fills
  const worldPerSec = t.kz * t.sz;
  const worldPerMz = t.kx * t.sx;
  const pxScale = canvas.clientHeight > 0 ? (2 * Math.tan((45 * Math.PI) / 360)) / canvas.clientHeight : 0;
  if (pxScale <= 0) return 0;
  const ui: GridUniforms = {
    gain: state.ui.gain,
    clampN: state.ui.clampN,
    mode: state.ui.mode,
    intensityMax: m.intensity_max,
    sy: stretchScale(state.ui.sy),
    flatLighting: state.ui.flatLighting,
  };
  const showSmall = settings().showSmallValues;
  // fade on the on-screen width (WIREFRAME_CONFIG.gridFadeStartPx -> 0, gridFadeFullPx -> 1)
  const fadeOf = (worldW: number, cx: number, cz: number): number => {
    const clipW = Math.max(vp[3] * cx + vp[11] * cz + vp[15], 1e-4);
    const pxW = worldW / (pxScale * clipW);
    const span = Math.max(1e-3, WIREFRAME_CONFIG.gridFadeFullPx - WIREFRAME_CONFIG.gridFadeStartPx);
    return Math.min(Math.max((pxW - WIREFRAME_CONFIG.gridFadeStartPx) / span, 0), 1);
  };
  let draws = 0;
  for (const { idx, clip } of state.drawItems) {
    const entry = state.cache.get(idx);
    if (!entry) continue;
    const originX = mzToWorld(tidx.mzMin[idx], state.target.mz, t);
    const originZ = rtToWorld(tidx.rtMin[idx], state.target.rt, t);
    const spanX = mzToWorld(tidx.mzMax[idx], state.target.mz, t) - originX;
    const spanZ = (tidx.rtMax[idx] - tidx.rtMin[idx]) * worldPerSec;
    if (entry.kind === "exact") {
      if (!state.showExact || !state.exact || !entry.gpuBuf) continue;
      // no per-tile test: the shader fades each piece on its own on-screen width
      state.exact.drawLines(
        entry.gpuBuf,
        vp,
        originX,
        originZ,
        worldPerMz,
        worldPerSec,
        {
          zeroGap: state.ui.zeroGap,
          hasGhosts: entry.cpu?.hasGhosts ?? false,
          pxScale,
        },
        ui,
        state.grid!.rampTexture,
        HEIGHT,
        showSmall,
      );
      draws++;
      continue;
    }
    if (!state.showGrid || entry.gpuLayer === null || !state.grid) continue;
    const cellX = spanX / tidx.gridW[idx];
    const cellZ = spanZ / Math.max(1, tidx.gridH[idx]);
    const fade = fadeOf(Math.min(cellX, cellZ), originX + spanX / 2, originZ + spanZ / 2); // closest line spacing
    if (fade < 0.02) continue;
    state.grid.drawLine(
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
      originX,
      originZ,
      ui,
      fade,
      showSmall,
      intersectClip(clip, win),
    );
    draws++;
  }
  return draws;
}

function stickHalfMz(worldPerMz: number): number {
  if (!canvas || canvas.clientHeight === 0) return 0;
  // the same minimum shoulder width as the vertex shader (THIN_PEAK_CONFIG), at the target distance
  return (THIN_PEAK_CONFIG.minShoulderPx * 2 * Math.tan((45 * Math.PI) / 360) * state.camera.distance) / canvas.clientHeight / worldPerMz;
}

function pickSurfaceCtx(worldPerMz: number): SurfaceCtx | null {
  if (!state.file || !state.cache) return null;
  return {
    tidx: state.file.tidx,
    scans: state.file.scans,
    meta: viewMeta(),
    cache: state.cache,
    transform: makeTransform(viewMeta(), state.ui.sx, state.ui.sz),
    target: state.target,
    ui: { gain: state.ui.gain, clampN: state.ui.clampN, mode: state.ui.mode, sy: state.ui.sy },
    stickHalfMz: stickHalfMz(worldPerMz),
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

function doPick(px: number, py: number): PickResult | null {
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
function updateMarker(vp: Float32Array): void {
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

/**
 * F12: while a build is in progress the ground, axes and target clamp use the
 * estimated full extent: the built part is [rt_min, rt_max] and the estimate
 * extrapolates by bytes consumed (D5 provisional key).
 */
function viewMeta(): Meta {
  const m = state.file!.meta;
  if (!state.file!.provisional) return m;
  const consumed = state.file!.provisional.bytes_consumed;
  const total = state.file!.provisional.source_size_bytes || m.source.size_bytes;
  if (consumed <= 0) return m;
  const est = m.rt_min + (m.rt_max - m.rt_min) * (total / consumed);
  return { ...m, rt_max: Math.max(est, m.rt_max) };
}

function attachBuildPort(worker: Worker): MessagePort {
  const ch = new MessageChannel();
  worker.postMessage({ attach: true, port: ch.port2 }, [ch.port2]);
  return ch.port1;
}

/** F12: swap the open file for a newer checkpoint without moving the camera. */
function swapFile(newFile: LcmsFile): void {
  const old = state.file;
  if (old && state.cache) state.cache.remap(old.tidx, newFile.tidx, freedGpu);
  state.file = newFile;
  state.prevRefined = new Set();
  state.drawItems = [];
  state.target = clampTarget(state.target.mz, state.target.rt, viewMeta());
  if (state.loader) {
    state.loader.dispose();
    state.loader = null;
  }
  if (state.cache && state.loader === null) {
    state.loader = makeLoader(newFile);
    bindMs2Fetch(newFile);
    void setupMs2Pane(newFile);
    if (state.loader) {
      state.loader.isResidentLike = (idx) => state.cache!.has(idx);
      state.loader.onDone = (idx, reply) => {
        installTile(idx, reply);
        requestRender();
      };
    }
  }
  infoRefresh?.();
  requestRender();
}

// MS2 view 1.2: the block fetcher for the currently open file (tile worker
// "ms2block" messages; null keeps the main-thread fallback in open.ts).
let ms2Fetcher: Ms2BlockFetcher | null = null;

function bindMs2Fetch(file: LcmsFile): void {
  if (ms2Fetcher) ms2Fetcher.dispose();
  ms2Fetcher = null;
  if (state.build) {
    ms2Fetcher = new Ms2BlockFetcher(
      { portFactory: () => attachBuildPort(state.build!.worker) },
      () => attachBuildPort(state.build!.worker),
    );
  } else if (file.source instanceof HttpRangeSource) {
    ms2Fetcher = new Ms2BlockFetcher({ url: file.source.url });
  } else if (file.source instanceof BlobSource) {
    ms2Fetcher = new Ms2BlockFetcher({ blob: file.source.blob });
  }
  if (ms2Fetcher) file.setMs2BlockFetch((blk) => ms2Fetcher!.fetch(blk));
}

function makeLoader(file: LcmsFile): TileLoader | null {
  const scanTable = {
    scanIds: Int32Array.from(file.scans.spectrumIndex),
    rtStart: file.scans.rt,
    rtEnd: file.scans.rtEnd,
  };
  if (state.build) {
    return new TileLoader({ portFactory: () => attachBuildPort(state.build!.worker) }, file.tidx, scanTable);
  }
  const src = file.source;
  if (src instanceof HttpRangeSource) return new TileLoader({ url: src.url }, file.tidx, scanTable);
  if (src instanceof BlobSource) return new TileLoader({ blob: src.blob }, file.tidx, scanTable);
  if (src instanceof PortSource) return new TileLoader({ portFactory: () => attachBuildPort(state.build!.worker) }, file.tidx, scanTable);
  return null;
}

/** F12: a checkpoint landed - open the partial file or swap it in place. */
async function onBuildCheckpoint(worker: Worker, name: string): Promise<void> {
  try {
    if (!state.build || state.build.worker !== worker) {
      // first checkpoint: the file opens automatically and the view resets
      const port = attachBuildPort(worker);
      const portSource = new PortSource(port);
      state.build = {
        worker,
        name,
        portSource,
        bytesConsumed: 0,
        sourceSize: 0,
      };
      const file = await openFile(portSource, { allowIncomplete: true });
      if (!state.build || state.build.worker !== worker) return; // build finished/cancelled meanwhile
      if (!state.build || state.build.worker !== worker) return; // build finished/cancelled meanwhile
      state.build.bytesConsumed = file.provisional?.bytes_consumed ?? 0;
      state.build.sourceSize = file.provisional?.source_size_bytes ?? 0;
      await installFile(file, `${name} (building)`, null, { allowIncomplete: true });
    } else {
      const portSource = state.build.portSource;
      const file = await openFile(portSource, { allowIncomplete: true });
      if (!state.build || state.build.worker !== worker) return; // build finished/cancelled meanwhile
      state.build.bytesConsumed = file.provisional?.bytes_consumed ?? state.build.bytesConsumed;
      swapFile(file);
    }
  } catch (e) {
    if (!state.build || state.build.worker !== worker) return;
    showBanner(`checkpoint view failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** F12: the build finished - swap to the stored file, camera untouched. */
async function onBuildDone(name: string): Promise<void> {
  const build = state.build;
  state.build = null;
  try {
    const dir = await navigator.storage.getDirectory();
    const handle = await dir.getFileHandle(name);
    const f = await handle.getFile();
    const source = new BlobSource(f);
    if (build && state.file) {
      const file = await openFile(source);
      swapFile(file);
      state.storedName = name;
      state.label = name;
      updateLanding();
    } else {
      await openStored(name);
    }
  } catch (e) {
    showBanner(`opening the finished build failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  build?.worker.postMessage({ close: true });
}

async function showFile(
  source: ByteSource,
  label: string,
  storedName: string | null = null,
  opts: OpenOptions & { keepCamera?: boolean } = {},
): Promise<void> {
  try {
    const file = await openFile(source, opts);
    await installFile(file, label, storedName, opts);
  } catch (e) {
    // F3: errors go to the dismissible banner
    showBanner(e instanceof Error ? e.message : String(e));
  }
}

async function installFile(
  file: LcmsFile,
  label: string,
  storedName: string | null = null,
  opts: OpenOptions & { keepCamera?: boolean } = {},
): Promise<void> {
    if (state.loader) {
      state.loader.dispose();
      state.loader = null;
    }
    state.file = file;
    bindMs2Fetch(file);
    void setupMs2Pane(file);
    state.annotations = null; // a new .lcms file: its annotations are not carried over (M2)
    annKey = ""; // N3: stale overlay key
    state.prevRefined = new Set();
    state.drawItems = [];
    state.label = label;
    state.storedName = storedName;
    updateLanding();
    if (!opts.keepCamera) {
      const vm = file.provisional ? { ...file.meta, rt_max: file.meta.rt_max } : file.meta;
      state.target = {
        mz: (vm.mz_min + vm.mz_max) / 2,
        rt: (vm.rt_min + vm.rt_max) / 2,
      };
      // reset the SAME camera instance: attachCameraInput binds once and its
      // handlers close over this object; replacing it silently kills input (S15 user report)
      state.camera.setAzimuth(0.175); // C++ defaults (Camera.cpp db==3)
      state.camera.setElevation(0.7);
      state.camera.setDistance(3);
    }
    if (!state.gpu) state.gpu = initGpu();
    if (state.gpu && !state.grid) state.grid = GridRenderer.create(state.gpu.gl);
    if (state.gpu && !state.exact) state.exact = new ExactRenderer(state.gpu.gl);
    if (state.grid) {
      state.cache?.clear(freedGpu); // F1/R6: free the old file's layers/buffers before replacing
      state.cache = new TileCache({
        maxGridLayers: state.grid.layers,
        maxExactBytes: 256 * 2 ** 20, // B7: 256 MB of vertex buffers
      });
      state.loader = makeLoader(file);
      if (state.loader) {
        state.loader.isResidentLike = (idx) => state.cache!.has(idx);
        state.loader.onDone = (idx, reply) => {
          installTile(idx, reply);
          requestRender();
        };
      }
    }
    if (state.gpu && canvas && !state.inputAttached) {
      cameraStep = attachCameraInput(canvas, state.camera, cameraHooks());
      state.inputAttached = true;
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
    camLink?.fileOpened(); // PLAN_CAMERA 1.5: adopt the shared view when opening while linked
    infoRefresh?.();
    annotationPanelRefresh();
    requestRender();
}

function cameraHooks() {
  return {
    // fixes.md F5: a getter, not a snapshot: attachCameraInput binds once and the
    // pan/keyboard clamp uses h.meta - a stale meta stopped pans reaching the
    // full m/z range of a larger file opened later.
    get meta() {
      return viewMeta();
    },
    getTransform: () => makeTransform(viewMeta(), state.ui.sx, state.ui.sz),
    getTarget: () => state.target,
    setTarget: (mz: number, rt: number) => {
      state.target = { mz, rt };
    },
    requestRender,
    pickData: (px: number, py: number) => {
      const r = doPick(px, py);
      return r ? { mz: r.mz, rt: r.rt } : null;
    },
    // MS2 view 1.8: click picks the nearest spectrum; Shift+drag selects a box
    onClick: (px: number, py: number, shift: boolean) => void pickSpectrumAt(px, py, shift),
    onBoxSelect: (x0: number, y0: number, x1: number, y1: number) =>
      selectBoxOnGround(x0, y0, x1, y1),
    adjustStretch: (axis, delta) => {
      // F6 (D3): exactly as when a slider is dragged (panel refresh + save)
      const cur = axis === "sx" ? state.ui.sx : axis === "sy" ? state.ui.sy : state.ui.sz;
      const v = Math.min(10, Math.max(-10, cur + delta));
      if (axis === "sx") state.ui.sx = v;
      else if (axis === "sy") state.ui.sy = v;
      else state.ui.sz = v;
      scheduleSave();
    },
  };
}

const MZML_URL_RE = /\.(mzml|xml)(\.gz)?$/i;
const MAX_URL_BUILD_BYTES = 256 * 1024 * 1024;

function urlBaseName(abs: string): string {
  const path = new URL(abs).pathname;
  const last = path.slice(path.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(last) || "file.mzML";
  } catch {
    return last || "file.mzML";
  }
}

function startUrlBuild(abs: string): void {
  const name = urlBaseName(abs);
  showBanner(`fetching ${name} for in-browser conversion...`);
  void fetch(abs)
    .then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const len = Number(r.headers.get("content-length") ?? "0");
      if (len > MAX_URL_BUILD_BYTES) throw new Error(`${name} is too large to fetch directly`);
      const blob = await r.blob();
      if (blob.size > MAX_URL_BUILD_BYTES) throw new Error(`${name} is too large to fetch directly`);
      const file = new File([blob], name, { type: blob.type });
      if (!buildUi.handleFile(file)) showBanner(`could not convert ${name}`);
    })
    .catch((e: unknown) => {
      showBanner(`could not fetch ${name}: ${e instanceof Error ? e.message : String(e)}`);
    });
}

function openBlob(blob: Blob, name: string): void {
  if (!name.toLowerCase().endsWith(".lcms")) {
    showBanner(`${name} is not a .lcms file`);
    return;
  }
  void showFile(new BlobSource(blob), name, null);
}

async function openStored(name: string): Promise<void> {
  const dir = await navigator.storage.getDirectory();
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  await showFile(new BlobSource(file), name, name);
  await loadCompanionFromStore(name);
}

function closeFile(): void {
  if (state.loader) {
    state.loader.dispose();
    state.loader = null;
  }
  state.cache?.clear(freedGpu);
  state.cache = null;
  state.file = null;
  state.annotations = null;
  annKey = "";
  state.storedName = null;
  state.lastGroundCorners = null;
  state.lastDraw = [];
  state.prevRefined = new Set();
  state.drawItems = [];
  state.pick = null;
  state.hover = null;
  state.camSig = "";
  infoRefresh?.();
  annotationPanelRefresh();
  updateLanding();
  requestRender();
}

function updateLanding(): void {
  if (landingEl) landingEl.hidden = state.file !== null;
}

/** M2/N6: parse an identification file for the open .lcms file and keep it in state.
 * Returns true only when annotations were loaded. `auto` = a file found next to the
 * .lcms automatically (N6): any failure is a banner plus false, never an exception. */
async function loadAnnotations(name: string, bytes: Uint8Array<ArrayBuffer>, auto = false): Promise<boolean> {
  if (!state.file) {
    if (!auto) showBanner("Open an .lcms file first, then load its annotations.");
    return false;
  }
  try {
    showBanner(`Loading annotations from ${name}\u2026`);
    await new Promise((r) => requestAnimationFrame(() => r(null))); // let the banner paint before the blocking parse
    const parsed = parseAnnotations(name, bytes, state.file.meta.rt_max);
    const m = state.file.meta;
    // MS2 view 1.5: IDs without RT are placed through SIDS / the MS2 index first
    let annotations = parsed.annotations;
    let otherRuns = 0;
    let unmatched = 0;
    if (annotations.some((a) => a.spectrumId !== undefined)) {
      const ids = await state.file.ids();
      const ms2d = await state.file.ms2();
      const res = placeBySpectrum(annotations, {
        sourceName: m.source.name,
        ids,
        ms2: ms2d?.index ?? null,
        scans: state.file.scans,
      });
      annotations = res.placed;
      otherRuns = res.otherRuns;
      unmatched = res.unmatched;
      parsed.warnings.push(...res.warnings);
    }
    const n = annotations.length;
    const insideList = annotations.filter((a) => Number.isFinite(a.mz) && Number.isFinite(a.rt) && a.mz >= m.mz_min && a.mz <= m.mz_max && a.rt >= m.rt_min && a.rt <= m.rt_max);
    const inside = insideList.length;
    if (inside === 0) {
      if (auto) showBanner(`Annotations: found ${name} next to the file but did not load it: none of its ${n} entries fall inside this file's range`);
      else showBanner(`Annotations: none of the ${n} entries fall inside this file's m/z and time range (RT read as ${parsed.rtUnit}).`);
      return false;
    }
    const outside = n - inside;
    annKey = "";
    state.annotations = {
      name,
      format: parsed.format,
      rtUnit: parsed.rtUnit,
      skipped: parsed.skipped,
      outside,
      set: makeAnnotationSet(insideList),
      filter: "",
    };
    let msg =
      `Annotations: ${n} ${auto ? `loaded automatically from ${name}` : `loaded from ${name}`} (${parsed.format}, RT in ${parsed.rtUnit}); ` +
      `${parsed.skipped} skipped; ${outside} outside this file's range.`;
    if (otherRuns > 0) msg += ` ${otherRuns} from other runs skipped.`;
    if (unmatched > 0) msg += ` ${unmatched} without a matching spectrum.`;
    if (parsed.warnings.length > 0) msg += " " + parsed.warnings.join("; ");
    if (!auto && state.storedName !== null) {
      // N6: keep a copy next to the stored .lcms so it loads again next time
      const keep = companionStoreName(state.storedName, name, parsed.format);
      if (keep !== null) {
        try {
          const dir = await navigator.storage.getDirectory();
          const names: string[] = [];
          for await (const [nm] of dir.entries()) names.push(nm);
          for (const old of allCompanions(state.storedName, names)) await dir.removeEntry(old);
          const fh = await dir.getFileHandle(keep, { create: true });
          const w = await fh.createWritable();
          await w.write(new Blob([bytes]));
          await w.close();
        } catch {
          msg += " (could not keep a copy with the stored file)";
        }
      }
    }
    showBanner(msg);
    infoRefresh?.();
    annotationPanelRefresh();
    requestRender();
    return true;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    showBanner(auto ? `Annotations: found ${name} next to the file but did not load it: ${reason}` : `Annotations: ${reason}`);
    return false;
  }
}

/** M2: read a dropped/picked annotation file and load it. */
function loadAnnotationFile(f: File): void {
  void f.arrayBuffer().then((buf) => void loadAnnotations(f.name, new Uint8Array(buf)));
}

/** N6: look for an annotation file with the same root name next to a .lcms URL. */
async function loadCompanionFromUrl(lcmsUrl: string, label: string): Promise<void> {
  if (!settings().autoAnnotations) return;
  const file = state.file;
  if (!file || state.label !== label) return; // the open failed: do not attach to another file
  for (const c of companionUrls(lcmsUrl)) {
    try {
      const resp = await fetch(c.url, { cache: "no-cache" });
      if (state.file !== file || state.annotations) return; // another file, or loaded by hand meanwhile
      if (!resp.ok) continue;
      const len = Number(resp.headers.get("content-length") ?? "0");
      if (len > MAX_COMPANION_BYTES) {
        void resp.body?.cancel();
        showBanner(`Annotations: ${c.name} is larger than ${MAX_COMPANION_BYTES / 2 ** 20} MB; load it with Annotations > Load annotations\u2026.`);
        continue;
      }
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (state.file !== file || state.annotations) return;
      if (bytes.length === 0 || bytes.length > MAX_COMPANION_BYTES || looksLikeHtml(bytes)) continue;
      if (await loadAnnotations(c.name, bytes, true)) return;
    } catch {
      // network error, CORS refusal, aborted: try the next name
    }
  }
}

/** N6: look for an annotation file with the same root name in the browser's stored files. */
async function loadCompanionFromStore(storedName: string): Promise<void> {
  if (!settings().autoAnnotations) return;
  const file = state.file;
  if (!file || state.storedName !== storedName) return;
  try {
    const dir = await navigator.storage.getDirectory();
    let names: string[] = [];
    for await (const [n] of dir.entries()) names.push(n);
    for (;;) {
      const pick = pickCompanion(storedName, names);
      if (pick === null) return;
      names = names.filter((n) => n !== pick);
      const f = await (await dir.getFileHandle(pick)).getFile();
      if (state.file !== file || state.annotations) return;
      if (f.size === 0 || f.size > MAX_COMPANION_BYTES) continue;
      if (await loadAnnotations(pick, new Uint8Array(await f.arrayBuffer()), true)) return;
    }
  } catch {
    // storage unavailable: nothing to load
  }
}

/** N6: drop the stored companions of a stored .lcms (Clear annotations must not resurrect them). */
async function removeStoredCompanions(storedName: string): Promise<void> {
  try {
    const dir = await navigator.storage.getDirectory();
    const names: string[] = [];
    for await (const [n] of dir.entries()) names.push(n);
    for (const c of allCompanions(storedName, names)) await dir.removeEntry(c);
  } catch {
    /* storage unavailable */
  }
}

/** M4: aim the view at an annotation (the double-click's target path) and zoom in. */
function flyTo(a: Annotation): void {
  if (!state.file) return;
  // MS2 view 1.1 item 6: a placed identification also selects its spectrum
  if (a.spectrumIndex !== undefined) void selectAnnotationSpectrum(a.spectrumIndex);
  const c = clampTarget(a.mz, a.rt, viewMeta());
  cameraHooks().setTarget(c.mz, c.rt);
  const wanted = Math.min(state.camera.distance, 0.15);
  state.camera.distanceTarget = Math.max(MIN_DISTANCE, Math.min(wanted, MAX_DISTANCE));
  requestRender();
}

const buildUi = attachBuildUi({
  openStored: async (name) => openStored(name),
  report: (message) => {
    showBanner(message); // F3: build messages go to the dismissible banner
  },
  onCheckpoint: async (worker, name) => {
    await onBuildCheckpoint(worker, name);
  },
  onDone: async (name) => {
    await onBuildDone(name);
  },
  onCancelled: () => {
    if (state.build) {
      state.build.worker.postMessage({ close: true });
      state.build = null;
      closeFile();
    }
  },
});

/** N5: the non-modal Annotations panel, created once. */
const annPanel = attachAnnotationPanel(
  document.querySelector<HTMLElement>("#stage") ?? document.body,
  {
    get: () => (state.annotations ? { set: state.annotations.set, filter: state.annotations.filter } : null),
    setFilter: (text) => {
      if (state.annotations) state.annotations.filter = text;
    },
    merge: () => settings().mergeIdents,
    limit: () => settings().annotationLabels,
    changed: () => {
      annKey = "";
      requestRender();
    },
    flyTo,
  },
);

/** N5: refresh the panel after annotations load / change / clear. */
function annotationPanelRefresh(): void {
  annPanel.refresh();
}

/* ---------- F2: application menus (PLAN_FINISH D4) ---------- */

function setting(
  key:
    | "showGridLines"
    | "showAxisNumbers"
    | "showInfoPanel"
    | "showOrientation"
    | "wireframe"
    | "showSmallValues"
    | "showAnnotations"
    | "mergeIdents"
    | "autoAnnotations"
    | "ms2Dots",
) {
  return (v: boolean): void => {
    saveSettings({ ...settings(), [key]: v });
  };
}

function openUrlDialog(): void {
  const body = document.createElement("div");
  const inp = document.createElement("input");
  inp.type = "text";
  inp.placeholder = "https://server/path/file.lcms";
  body.append(inp);
  showDialog("Open from URL", body, [
    { label: "Cancel" },
    {
      label: "Open",
      primary: true,
      run: () => {
        const v = inp.value.trim();
        if (!v) return;
        const abs = new URL(v, window.location.href).href;
        void showFile(new HttpRangeSource(abs), abs, null).then(() => loadCompanionFromUrl(abs, abs));
      },
    },
  ]);
}

function openDemo(): void {
  window.location.href = new URL("?url=demo/small.lcms", window.location.href).href;
}

function showProperties(): void {
  const f = state.file;
  if (!f) return;
  const pre = document.createElement("pre");
  let text =
    `${state.label}\n${headerText(f.header)}\n` +
    `tiles ${f.tidx.tileCount} (roots ${f.tidx.rootCount})  scans ${f.scans.scanCount}\n` +
    metaText(f.meta);
  // K2b part C: a "Source" block for the SRCM metadata, if present.
  const sm = f.sourceMetadata;
  if (sm !== null) {
    const cut = (v: unknown): string => {
      const s = String(v);
      return s.length > 200 ? s.slice(0, 200) + "\u2026" : s;
    };
    const lines = ["", "Source"];
    const fmt = sm["source_format"];
    if (typeof fmt === "string" || typeof fmt === "number") {
      lines.push(`source_format: ${cut(fmt)}`);
    }
    for (const [k, v] of Object.entries(sm)) {
      if (k === "source_format") continue;
      if (typeof v === "string" || typeof v === "number") lines.push(`${k}: ${cut(v)}`);
    }
    text += "\n" + lines.join("\n");
  }
  pre.textContent = text;
  const buttons: DialogButton[] = [{ label: "Close", primary: true }];
  if (sm !== null) {
    buttons.push({
      label: "Copy all",
      run: () => void navigator.clipboard.writeText(JSON.stringify(sm, null, 1)),
    });
  }
  showDialog(`Properties - ${state.label}`, pre, buttons);
}

function pickCustomColour(): void {
  const inp = document.createElement("input");
  inp.type = "color";
  inp.value = settings().background;
  inp.style.position = "fixed";
  inp.style.left = "-9999px";
  document.body.append(inp);
  inp.addEventListener("input", () => {
    saveSettings({ ...settings(), background: inp.value });
    inp.remove();
  });
  inp.addEventListener("blur", () => inp.remove());
  inp.click();
}

function storedItems(): MenuItem[] {
  return buildUi.storedList().map((f) => ({
    kind: "submenu" as const,
    label: `${f.name} (${(f.size / 2 ** 20).toFixed(1)} MB)`,
    items: (): MenuItem[] => [
      { kind: "action", label: "Open", run: () => void openStored(f.name) },
      { kind: "action", label: "Delete", run: () => buildUi.deleteStored(f.name) },
    ],
  }));
}

/** K6.3: dialog listing the server's .lcms files, newest first. */
function openServerDialog(): void {
  const cfg = serverCfg;
  if (!cfg) return;
  const body = document.createElement("div");
  body.textContent = "Loading\u2026";
  const handle = showDialog("Open from server", body, []);
  void (async () => {
    try {
      const listUrl = new URL(cfg.api, window.location.href).href + "?action=list";
      const resp = await fetch(listUrl, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { files?: { name: string; size: number; mtime: number }[] };
      const files = (data.files ?? []).slice().sort((a, b) => b.mtime - a.mtime);
      body.textContent = "";
      if (files.length === 0) {
        body.textContent = "The server has no files yet.";
        return;
      }
      for (const f of files) {
        const row = document.createElement("button");
        row.type = "button";
        row.style.display = "block";
        row.style.margin = "2px 0";
        row.textContent = `${f.name} \u2014 ${(f.size / 2 ** 20).toFixed(1)} MB \u2014 ${new Date(
          f.mtime * 1000,
        ).toLocaleString()}`;
        row.addEventListener("click", () => {
          handle.close();
          window.location.href = new URL(`?file=${encodeURIComponent(f.name)}`, window.location.href).href;
        });
        body.appendChild(row);
      }
    } catch (e) {
      body.textContent = `The server file list failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  })();
}

function fileItems(): MenuItem[] {
  return [
    { kind: "action", label: "Open\u2026", shortcut: "Ctrl+O", run: () => fileInput?.click() },
    { kind: "action", label: "Open from URL\u2026", run: openUrlDialog },
    { kind: "action", label: "Open demo", run: openDemo },
    ...(serverCfg
      ? [
          { kind: "action" as const, label: "Open from server\u2026", run: openServerDialog },
          {
            kind: "action" as const,
            label: "Copy link to this view",
            run: () => void navigator.clipboard?.writeText(window.location.href),
            enabled: () => openedFromLink,
          },
        ]
      : []),
    { kind: "submenu", label: "Stored files", items: storedItems },
    {
      kind: "action",
      label: "Save a copy of the .lcms\u2026",
      run: () => {
        buildUi.saveCopy();
      },
      enabled: () => state.storedName !== null,
    },
    { kind: "action", label: "Properties\u2026", run: showProperties, enabled: () => state.file !== null },
    { kind: "action", label: "Close", run: closeFile, enabled: () => state.file !== null },
  ];
}

function transformItems(): MenuItem[] {
  const names: [string, number][] = [["Linear", 0], ["Square root", 1], ["Log", 2]];
  return names.map(([label, mode]) => ({
    kind: "radio" as const,
    label,
    group: "transform",
    get: () => state.ui.mode === mode,
    choose: () => {
      state.ui.mode = mode;
      requestRender();
      scheduleSave();
    },
  }));
}

function backgroundItems(): MenuItem[] {
  const presets: MenuItem[] = [
    { label: "Pale grey (default)", value: "#e6e7e9" },
    { label: "White", value: "#ffffff" },
    { label: "Warm paper", value: "#f1ece2" },
    { label: "Slate", value: "#788390" },
    { label: "Dark", value: "#14161a" },
  ].map((p) => ({
    kind: "radio" as const,
    label: p.label,
    group: "background",
    get: () => settings().background === p.value,
    choose: () => saveSettings({ ...settings(), background: p.value }),
  }));
  return [...presets, { kind: "action", label: "Custom\u2026", run: pickCustomColour }];
}

/** View > View controls: the sliders (C++ SlidersMenu), inside the menu. */
function controlItems(): MenuItem[] {
  const ui = state.ui;
  const fmtStretch = (x: number): string => `x${Number(stretchScale(x).toPrecision(3))}`;
  const fmtPow = (x: number): string => (10 ** x).toPrecision(3);
  const slider = (
    label: string,
    min: number,
    max: number,
    step: number,
    get: () => number,
    set: (x: number) => void,
    format: (x: number) => string,
  ): MenuItem => ({
    kind: "slider",
    label,
    min,
    max,
    step,
    get,
    set: (x) => {
      set(x);
      requestRender();
      scheduleSave();
    },
    format,
    enabled: () => state.file !== null,
  });
  return [
    slider("m/z stretch", -10, 10, 0.1, () => ui.sx, (x) => (ui.sx = x), fmtStretch),
    slider("Time stretch", -10, 10, 0.1, () => ui.sz, (x) => (ui.sz = x), fmtStretch),
    slider("Intensity stretch", -10, 10, 0.1, () => ui.sy, (x) => (ui.sy = x), fmtStretch),
    { kind: "separator" },
    slider("Intensity gain", 0, 4, 0.01, () => Math.log10(ui.gain), (x) => (ui.gain = 10 ** x), fmtPow),
    slider("Max peak height", -3, 0, 0.01, () => Math.log10(ui.clampN), (x) => (ui.clampN = 10 ** x), fmtPow),
    { kind: "separator" },
    slider("Zero gap (m/z)", 0, 5, 0.05, () => ui.zeroGap, (x) => (ui.zeroGap = x), (x) => (x === 0 ? "off" : x.toFixed(2))),
    slider("Amount of detail", 1, 10, 1, () => state.detail, (x) => (state.detail = x), (x) => String(x)),
  ];
}

function viewItems(): MenuItem[] {
  return [
    {
      kind: "action",
      label: "Reset view",
      run: () => {
        resetView();
        requestRender();
        scheduleSave();
      },
      enabled: () => state.file !== null,
    },
    {
      kind: "check",
      label: "Link cameras across windows",
      get: () => camLink !== null && camLink.locked,
      set: (v) => camLink?.setLinked(v),
      enabled: () => camLink !== null,
      title: camLink === null ? "Not supported by this browser" : undefined,
    },
    {
      kind: "action",
      label: "Reset camera offset",
      run: () => camLink?.resetOffset(),
      enabled: () => camLink !== null && camLink.locked,
    },
    { kind: "separator" },
    // features land in later stages: present but disabled (F2 rule)
    { kind: "check", label: "Show grid lines", get: () => settings().showGridLines, set: setting("showGridLines") },
    { kind: "check", label: "Show axis numbering", get: () => settings().showAxisNumbers, set: setting("showAxisNumbers") },
    { kind: "check", label: "Show information panel", get: () => settings().showInfoPanel, set: setting("showInfoPanel") },
    { kind: "check", label: "Show orientation marker", get: () => settings().showOrientation, set: setting("showOrientation") },
    { kind: "separator" },
    { kind: "check", label: "Wireframe", get: () => settings().wireframe, set: setting("wireframe") },
    { kind: "check", label: "Show small values", get: () => settings().showSmallValues, set: setting("showSmallValues") },
    {
      kind: "check",
      label: "MS2 spectrum pane",
      get: () => settings().ms2Pane,
      set: (v) => {
        saveSettings({ ...settings(), ms2Pane: v });
        applyMs2Pane();
      },
      enabled: () => state.ms2Avail,
    },
    {
      kind: "check",
      label: "Show MS2 precursors",
      get: () => settings().ms2Dots,
      set: setting("ms2Dots"),
      enabled: () => state.ms2Avail,
    },
    {
      kind: "check",
      label: "Uniform lighting",
      get: () => state.ui.flatLighting,
      set: (v) => {
        state.ui.flatLighting = v;
        requestRender();
        scheduleSave();
      },
    },
    { kind: "submenu", label: "Intensity transform", items: transformItems },
    { kind: "separator" },
    { kind: "submenu", label: "Background colour", items: backgroundItems },
    { kind: "separator" },
    { kind: "submenu", label: "View controls", items: controlItems },
  ];
}

/** N4: the top-level Annotations menu (replaces the M4 File items and View submenu). */
function annotationItems(): MenuItem[] {
  return [
    { kind: "action", label: "Load annotations\u2026", run: () => annInput?.click(), enabled: () => state.file !== null },
    {
      kind: "action",
      label: "Clear annotations",
      run: () => {
        state.annotations = null;
        annKey = "";
        infoRefresh?.();
        annotationPanelRefresh();
        requestRender();
        if (state.storedName) void removeStoredCompanions(state.storedName);
      },
      enabled: () => state.annotations !== null,
    },
    { kind: "separator" },
    { kind: "check", label: "Show annotations", get: () => settings().showAnnotations, set: setting("showAnnotations") },
    {
      kind: "slider",
      label: "Show best",
      min: 0,
      max: SHOWN_STEPS.length - 1,
      step: 1,
      get: () => nearestStep(settings().annotationLabels),
      set: (k) => saveSettings({ ...settings(), annotationLabels: SHOWN_STEPS[k] }),
      format: (k) => String(SHOWN_STEPS[k]),
    },
    {
      kind: "check",
      label: "Merge same idents",
      get: () => settings().mergeIdents,
      set: (v) => {
        saveSettings({ ...settings(), mergeIdents: v });
        annotationPanelRefresh();
      },
    },
    { kind: "check", label: "Load matching annotation files", get: () => settings().autoAnnotations, set: setting("autoAnnotations") },
    { kind: "separator" },
    {
      kind: "action",
      label: "Show all",
      run: () => {
        const a = state.annotations;
        if (!a) return;
        setShown(a.set, filteredEntries(a.set, "", false), false, true);
        annotationPanelRefresh();
        requestRender();
      },
      enabled: () => state.annotations !== null,
    },
    {
      kind: "action",
      label: "Hide all",
      run: () => {
        const a = state.annotations;
        if (!a) return;
        setShown(a.set, filteredEntries(a.set, "", false), false, false);
        annotationPanelRefresh();
        requestRender();
      },
      enabled: () => state.annotations !== null,
    },
    {
      kind: "check",
      label: "Annotation panel",
      get: () => annPanel.isOpen(),
      set: (open) => {
        if (open) annPanel.open();
        else annPanel.close();
      },
      enabled: () => state.annotations !== null,
    },
  ];
}

function helpItems(): MenuItem[] {
  return [
    {
      kind: "action",
      label: "Controls and shortcuts\u2026",
      run: () => {
        const pre = document.createElement("pre");
        pre.textContent =
          "Left-drag: rotate\nRight-drag: pan\nWheel: zoom toward the target\n" +
          "Double-click: aim the view at the point under the cursor\n" +
          "Arrow keys: pan    W / S: zoom in / out\n" +
          "Shift+drag: select MS2 spectra in a box    Shift+click: add/remove one\n" +
          "Ctrl+O: open a file\n\n" +
          "Cameras linked across windows (View \u25b8 Link cameras across windows):\n" +
          "  Alt+drag / Alt+wheel: move this window only while cameras are linked\n" +
          "  Same browser and same site only; a private window does not link to\n" +
          "  a normal one. Display settings are never shared.\n\n" +
          "Stretch shortcuts (D3):\n" +
          "  Ctrl+Left/Right: m/z stretch down/up\n" +
          "  Ctrl+Up/Down: intensity stretch up/down\n" +
          "  Ctrl+Shift+Up/Down: time stretch up/down\n" +
          "  Ctrl+wheel: m/z stretch    Ctrl+Shift+wheel: time stretch\n";
        showDialog("Controls and shortcuts", pre);
      },
    },
    {
      kind: "action",
      label: "About\u2026",
      run: () => {
        const pre = document.createElement("pre");
        pre.textContent =
          "lcmsWorld viewer\nA browser viewer for LC-MS data in the .lcms format.\n" +
          "Drop an mzML file to convert it in the tab, or a .lcms file to open it.\n" +
          "Files convert in your browser and stay on your machine.\n\n" +
          `Version: ${buildLabel()}`;
        showDialog("About lcmsWorld", pre);
      },
    },
    { kind: "separator" },
    {
      kind: "action",
      label: `Version ${buildLabel()}`,
      run: () => {
        void navigator.clipboard?.writeText(buildLabel()).catch(() => undefined);
        showBanner(`Version ${buildLabel()} (copied)`);
      },
    },
  ];
}

function wireMenus(): void {
  const menuRoot = document.querySelector<HTMLElement>("#menubar");
  if (!menuRoot) return;
  buildMenuBar(menuRoot, [
    { label: "File", items: fileItems },
    { label: "View", items: viewItems },
    { label: "Annotations", items: annotationItems },
    { label: "Help", items: helpItems },
  ]);
  if (bannerEl && bannerEl.parentElement !== menuRoot) menuRoot.appendChild(bannerEl);
  if (camLinkEl && camLinkEl.parentElement !== menuRoot) menuRoot.appendChild(camLinkEl);
}

function acceptFile(f: File): void {
  if (!buildUi.handleFile(f)) openBlob(f, f.name);
}

function wireUi(): void {
  fileInput?.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f) acceptFile(f);
    fileInput.value = ""; // allow re-opening the same file
  });
  annInput?.addEventListener("change", () => {
    const f = annInput.files?.[0];
    if (f) loadAnnotationFile(f);
    annInput.value = ""; // allow re-loading the same file
  });
  document.querySelector("#landing-open")?.addEventListener("click", () => fileInput?.click());
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files[0];
    if (!f) return;
    // M2: with a file open, identification files load as annotations
    if (state.file && /\.(csv|tsv|txt|mztab|mzid)(\.gz)?$/i.test(f.name)) {
      loadAnnotationFile(f);
      return;
    }
    acceptFile(f);
  });
  // F2: Ctrl+O opens the file picker (skip while typing in a field)
  window.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
      e.preventDefault();
      fileInput?.click();
    }
    // MS2 view 1.8: [ and ] step to the previous/next spectrum
    // Shift+[ / Shift+] ("{" / "}"): merge one more spectrum earlier / later
    if (e.key === "{" || (e.shiftKey && e.code === "BracketLeft")) {
      changeMerge("before", 1);
    } else if (e.key === "}" || (e.shiftKey && e.code === "BracketRight")) {
      changeMerge("after", 1);
    } else if (e.key === "[") {
      stepMs2Selection(-1);
    } else if (e.key === "]") {
      stepMs2Selection(1);
    }
  });
  // F2: the canvas fills its stage; a ResizeObserver drives re-renders
  const stage = document.querySelector("#stage");
  if (stage && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => requestRender()).observe(stage);
  } else {
    window.addEventListener("resize", () => requestRender());
  }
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
      state.gridLines = null;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      state.gpu = initGpu();
      state.grid = state.gpu ? GridRenderer.create(state.gpu.gl) : null;
      state.exact = state.gpu ? new ExactRenderer(state.gpu.gl) : null;
      // canvas listeners survive context loss/restore; do not re-attach (double handlers)
      requestRender(); // the selector re-requests everything missing
    });
  }
}

function applyPanelVisibility(): void {
  const infoEl = document.querySelector<HTMLElement>("#infopanel");
  if (infoEl) infoEl.hidden = !settings().showInfoPanel;
}

// ---- MS2 spectrum pane (PLAN_MS2_VIEW 1.1 / 1.7) ----
let paneHandle: PaneHandle | null = null;
let ms2Data: Ms2Data | null = null;
let lastT: WorldTransform | null = null;
let lastVp: Float32Array | null = null;
let ms2SelEpoch = 0;
let lastMs2DotCount = 0;
let lastMs2ThinMs = 0;
let lastMs2TreeMs = 0;
let ms2ThinRows: number[] = [];
let ms2ThinIndex: unknown = null;
let ms2Tree: PrecursorTree | null = null;
let ms2TreeIndex: unknown = null;
/** precursor markers: hidden while the view moves, back after it is still this long */
const MS2_DOT_SETTLE_MS = 150;
/** fade in / out time */
const MS2_DOT_FADE_MS = 200;
let ms2DotAlpha = 0;
let ms2FadeT = 0;
let ms2Moved = true;
let ms2LastMoveAt = 0;
let ms2LastShift = 0;
let ms2PrevPr: GroundProjection | null = null;
let ms2PrevW = 0;
let ms2PrevH = 0;

/** Ground (m/z, RT) under CSS pixel (X, Y), or null when that pixel does not see the ground. */
function unprojectGround(p: GroundProjection, X: number, Y: number): [number, number] | null {
  // X*W = xm*m + xr*r + x0 and Y*W = ym*m + yr*r + y0, W = wm*m + wr*r + w0
  const a = p.xm - X * p.wm, b = p.xr - X * p.wr, e = X * p.w0 - p.x0;
  const c = p.ym - Y * p.wm, d = p.yr - Y * p.wr, f = Y * p.w0 - p.y0;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-30) return null;
  const mz = (e * d - b * f) / det;
  const rt = (a * f - e * c) / det;
  if (!(p.wm * mz + p.wr * rt + p.w0 > 0)) return null;
  return [mz, rt];
}

/** Largest on-screen movement (CSS px) of the reference ground points between two projections. */
function viewShiftPx(a: GroundProjection, b: GroundProjection, pts: [number, number][]): number {
  let worst = 0;
  for (const [mz, rt] of pts) {
    const wa = a.wm * mz + a.wr * rt + a.w0;
    const wb = b.wm * mz + b.wr * rt + b.w0;
    if (!(wa > 0) || !(wb > 0)) continue; // behind the camera: not a usable reference
    const dx = (a.xm * mz + a.xr * rt + a.x0) / wa - (b.xm * mz + b.xr * rt + b.x0) / wb;
    const dy = (a.ym * mz + a.yr * rt + a.y0) / wa - (b.ym * mz + b.yr * rt + b.y0) / wb;
    worst = Math.max(worst, Math.hypot(dx, dy));
  }
  return worst;
}
let ms2SettleTimer: ReturnType<typeof setTimeout> | null = null;

/** The y = 0 ground plane's (m/z, RT) -> CSS pixel projection as linear forms
 * (see GroundProjection), from the frame's view-projection matrix. */
function groundProjection(vp: Float32Array, t: WorldTransform, target: { mz: number; rt: number }, cw: number, ch: number): GroundProjection {
  const kx = t.kx * t.sx;
  const kz = t.kz * t.sz;
  // clip = M * (x, 0, z, 1) with x = kx*(mz - tmz), z = kz*(rt - trt)
  const lin = (a: number, c: number, d: number): [number, number, number] => [
    a * kx,
    c * kz,
    d - a * kx * target.mz - c * kz * target.rt,
  ];
  const [cxm, cxr, cx0] = lin(vp[0], vp[8], vp[12]);
  const [cym, cyr, cy0] = lin(vp[1], vp[9], vp[13]);
  const [wm, wr, w0] = lin(vp[3], vp[11], vp[15]);
  // X = (cx/w * 0.5 + 0.5) * cw ; Y = (0.5 - cy/w * 0.5) * ch
  return {
    xm: 0.5 * cw * (cxm + wm), xr: 0.5 * cw * (cxr + wr), x0: 0.5 * cw * (cx0 + w0),
    ym: 0.5 * ch * (wm - cym), yr: 0.5 * ch * (wr - cyr), y0: 0.5 * ch * (w0 - cy0),
    wm, wr, w0,
  };
}
let ms2SelNote = "";
const ms2IdBySpecIdx = new Map<number, string>();

function attachMs2Pane(): void {
  const el = document.querySelector<HTMLElement>("#ms2pane");
  if (!el) return;
  paneHandle = attachSpectrumPane(el, {
    mode: settings().ms2Overlay ? "overlay" : "average",
    onMode: (m: PaneMode) => {
      saveSettings({ ...settings(), ms2Overlay: m === "overlay" });
      void paintSelection();
    },
    onMerge: (side, delta) => changeMerge(side, delta),
    onMergeReset: () => {
      if (!ms2Merge) return;
      ms2Merge = { anchor: ms2Merge.anchor, before: 0, after: 0 };
      applyMerge();
    },
    onClose: () => closeSpectrumPane(),
  });
  const divider = document.querySelector<HTMLElement>("#ms2divider");
  if (divider) {
    let dragging = false;
    let startY = 0;
    let startFrac = 0;
    divider.addEventListener("pointerdown", (ev) => {
      if (!state.ms2Avail) return;
      dragging = true;
      startY = ev.clientY;
      startFrac = settings().ms2PaneFrac;
      divider.setPointerCapture(ev.pointerId);
    });
    divider.addEventListener("pointermove", (ev) => {
      if (!dragging) return;
      const stage = document.querySelector<HTMLElement>("#stage");
      if (!stage || stage.clientHeight === 0) return;
      const frac = Math.min(0.7, Math.max(0.15, startFrac - (ev.clientY - startY) / stage.clientHeight));
      if (el) el.style.height = `${frac * 100}%`;
    });
    divider.addEventListener("pointerup", () => {
      if (!dragging) return;
      dragging = false;
      const stage = document.querySelector<HTMLElement>("#stage");
      if (stage && stage.clientHeight > 0) {
        saveSettings({ ...settings(), ms2PaneFrac: el.offsetHeight / stage.clientHeight });
      }
      requestRender();
    });
  }
  applyMs2Pane();
}

function applyMs2Pane(): void {
  const el = document.querySelector<HTMLElement>("#ms2pane");
  const divider = document.querySelector<HTMLElement>("#ms2divider");
  // hidden until something is selected (user, 2026-11-18)
  const on = state.ms2Avail && settings().ms2Pane && state.ms2Sel.length > 0;
  if (el) {
    el.classList.toggle("on", on);
    el.style.height = `${settings().ms2PaneFrac * 100}%`;
  }
  if (divider) divider.classList.toggle("on", on);
  paneHandle?.resize();
  requestRender();
}

function closeSpectrumPane(): void {
  state.ms2Sel = [];
  ms2Merge = null;
  ms2MergeNb = null;
  ms2SelNote = "";
  void paintSelection().then(() => requestRender());
}

async function setupMs2Pane(file: LcmsFile): Promise<void> {
  const m = await file.ms2();
  const ids = await file.ids();
  // publish the index only once everything is ready, so nothing can select a
  // spectrum before the selection is reset below
  ms2Data = m;
  ms2IdBySpecIdx.clear();
  if (ids) for (const [id, si] of ids) ms2IdBySpecIdx.set(si, id);
  state.ms2Avail =
    m !== null && m.index.count > 0 && m.index.flags.some((f) => (f & MS2_FLAG_PEAKS) !== 0);
  state.ms2Sel = [];
  ms2Merge = null;
  ms2MergeNb = null;
  if (!state.ms2Avail) paneHandle?.clear();
  applyMs2Pane();
}

function ms2TitleFor(i: number): string {
  const m = ms2Data;
  if (!m) return "";
  const ix = m.index;
  const id = ms2IdBySpecIdx.get(ix.spectrumIndex[i]) ?? `MS2 #${i}`;
  const parts = [id, `RT ${(ix.rt[i] / 60).toFixed(2)} min`];
  const pm = ix.precursorMz[i];
  if (!Number.isNaN(pm)) parts.push(`precursor ${pm.toFixed(2)}`);
  if (ix.charge[i] > 0) parts.push(`z ${ix.charge[i]}`);
  if (!Number.isNaN(ix.isoLo[i]) && !Number.isNaN(ix.isoHi[i])) {
    parts.push(`window ${ix.isoLo[i].toFixed(1)}-${ix.isoHi[i].toFixed(1)}`);
  }
  if (ix.collisionEnergy[i] > 0) parts.push(`CE ${ix.collisionEnergy[i].toFixed(0)}`);
  const ms = state.file?.meta.ms2;
  if (ms) parts.push(ms.peaks === "top" ? `top ${ms.top_n} per ${ms.window_mz} m/z` : `peaks ${ms.peaks}`);
  return parts.join("  \u00b7  ");
}

/** MS2 view 1.1 item 7: the info-panel block for the selection. */
function ms2PanelInfo(): { heading: string; fields: [string, string][] } | null {
  const m = ms2Data;
  const f = state.file;
  if (!m || !f || !state.ms2Avail || state.ms2Sel.length === 0) return null;
  if (state.ms2Sel.length > 1) {
    return {
      heading: `${state.ms2Sel.length} spectra ${ms2Merge ? "merged" : "selected"}${ms2SelNote ? ` (${ms2SelNote})` : ""}`,
      fields: [],
    };
  }
  const ix = m.index;
  const i = state.ms2Sel[0];
  const fields: [string, string][] = [];
  const id = ms2IdBySpecIdx.get(ix.spectrumIndex[i]);
  if (id) fields.push(["id", id]);
  const pm = ix.precursorMz[i];
  if (Number.isFinite(pm)) fields.push(["precursor", fmtMz(pm)]);
  if (ix.charge[i] > 0) fields.push(["charge", String(ix.charge[i])]);
  if (Number.isFinite(ix.isoLo[i]) && Number.isFinite(ix.isoHi[i])) {
    fields.push(["isolation", `${ix.isoLo[i].toFixed(1)}–${ix.isoHi[i].toFixed(1)} m/z`]);
  }
  if (ix.collisionEnergy[i] > 0) fields.push(["CE", ix.collisionEnergy[i].toFixed(0)]);
  const p = ix.parentIndex[i];
  if (p >= 0 && p < f.scans.scanCount) {
    fields.push(["parent MS1", `RT ${fmtRtMin(f.scans.rt[p])} min`]);
  }
  return { heading: `spectrum ${i}`, fields };
}

/**
 * Merge widget (user, 2026-11-18): a single selected spectrum is the anchor;
 * the arrows add the neighbouring spectra of the same DIA window (adjacent
 * cycles) or of the same DDA precursor (10 ppm, same charge, +-60 s) before
 * and after it. The merged set is the selection (ground boxes, info panel).
 */
let ms2Merge: { anchor: number; before: number; after: number } | null = null;
let ms2MergeNb: { anchor: number; before: number[]; after: number[] } | null = null;

function mergeNb(anchor: number): { before: number[]; after: number[] } {
  if (!ms2Data) return { before: [], after: [] };
  if (!ms2MergeNb || ms2MergeNb.anchor !== anchor) {
    const acq = state.file?.meta.ms2?.acquisition ?? "unknown";
    ms2MergeNb = { anchor, ...mergeNeighbours(ms2Data.index, anchor, acq) };
  }
  return ms2MergeNb;
}

function setMergeAnchor(i: number): void {
  ms2Merge = i >= 0 ? { anchor: i, before: 0, after: 0 } : null;
}

function changeMerge(side: "before" | "after", delta: number): void {
  if (!ms2Merge) return;
  const nb = mergeNb(ms2Merge.anchor);
  const cur = { ...ms2Merge };
  const room = MERGE_MAX - 1 - cur.before - cur.after;
  const d = delta > 0 ? Math.min(delta, room) : delta;
  if (side === "before") cur.before = Math.max(0, Math.min(nb.before.length, cur.before + d));
  else cur.after = Math.max(0, Math.min(nb.after.length, cur.after + d));
  ms2Merge = cur;
  applyMerge();
}

function applyMerge(): void {
  if (!ms2Merge) return;
  const nb = mergeNb(ms2Merge.anchor);
  ms2Merge.before = Math.min(ms2Merge.before, nb.before.length);
  ms2Merge.after = Math.min(ms2Merge.after, nb.after.length);
  state.ms2Sel = [...nb.before.slice(0, ms2Merge.before), ms2Merge.anchor, ...nb.after.slice(0, ms2Merge.after)].sort(
    (a, b) => a - b,
  );
  ms2SelNote = "";
  void paintSelection().then(() => requestRender());
}

const CLOSE_ONLY_MERGE_INFO: MergeInfo = {
  before: 0,
  after: 0,
  moreBefore: 0,
  moreAfter: 0,
  label: "",
};

function mergeInfo(): MergeInfo | null {
  if (!ms2Merge || !ms2Data) return null;
  const nb = mergeNb(ms2Merge.anchor);
  const ix = ms2Data.index;
  const room = MERGE_MAX - 1 - ms2Merge.before - ms2Merge.after;
  const n = 1 + ms2Merge.before + ms2Merge.after;
  const acq = state.file?.meta.ms2?.acquisition ?? "unknown";
  const t0 = ms2Merge.before > 0 ? ix.rt[nb.before[ms2Merge.before - 1]] : ix.rt[ms2Merge.anchor];
  const t1 = ms2Merge.after > 0 ? ix.rt[nb.after[ms2Merge.after - 1]] : ix.rt[ms2Merge.anchor];
  const what = acq === "dia" ? "cycles of this window" : "spectra of this precursor";
  const avail = nb.before.length + nb.after.length + 1;
  const label =
    n === 1
      ? `merge: 1 spectrum (${avail - 1} more ${what} available)`
      : `merged ${n} ${what} (${ms2Merge.before} earlier, ${ms2Merge.after} later) \u00b7 ${(t0 / 60).toFixed(2)}\u2013${(t1 / 60).toFixed(2)} min`;
  return {
    before: ms2Merge.before,
    after: ms2Merge.after,
    moreBefore: Math.min(room, nb.before.length - ms2Merge.before),
    moreAfter: Math.min(room, nb.after.length - ms2Merge.after),
    label,
  };
}

/** Paint the pane (and its title) for the current selection. */
async function paintSelection(): Promise<void> {
  const m = ms2Data;
  const pane = paneHandle;
  if (!m || !pane) return;
  const epoch = ++ms2SelEpoch;
  const sel = state.ms2Sel;
  const paneEl = document.querySelector<HTMLElement>("#ms2pane");
  if ((sel.length > 0) !== (paneEl?.classList.contains("on") ?? false)) applyMs2Pane();
  if (sel.length === 0) {
    ms2SelNote = "";
    ms2Merge = null;
    pane.clear();
    return;
  }
  if (ms2Merge && !sel.includes(ms2Merge.anchor)) ms2Merge = null;
  pane.setMerge(mergeInfo() ?? CLOSE_ONLY_MERGE_INFO);
  const spectra: PaneSpectrum[] = [];
  const fetched = await Promise.all(sel.map((i) => m.spectrum(i)));
  if (epoch !== ms2SelEpoch) return;
  // top-N filtered profile spectra are no longer continuous: joining the kept
  // points with a line would draw peak shapes that are not there, so sticks
  const filtered = state.file?.meta.ms2?.peaks === "top";
  const sticks = (c: boolean): boolean => c || filtered;
  if (sel.length === 1) {
    const sp = fetched[0];
    pane.show([{ mz: sp.mz, intensity: sp.intensity, centroid: sticks(sp.centroid) }], {
      title: ms2TitleFor(sel[0]),
    });
    return;
  }
  const acq = state.file?.meta.ms2?.acquisition ?? "unknown";
  // merges from the widget always show the merged spectrum; overlay is for box selections
  if (settings().ms2Overlay && !ms2Merge) {
    for (const sp of fetched.slice(0, 8)) {
      spectra.push({ mz: sp.mz, intensity: sp.intensity, centroid: sticks(sp.centroid) });
    }
    const legend = sel.length > 8 ? `showing first 8 of ${sel.length}` : `${sel.length} spectra - overlay`;
    pane.show(spectra, { title: `${acq.toUpperCase()}`, subtitle: legend });
  } else {
    // summed in 10 ppm bins; peaks seen in few of the spectra drawn fainter
    const merged = mergeSpectra(fetched);
    const centroid = fetched.every((sp) => sticks(sp.centroid));
    pane.show([{ mz: merged.mz, intensity: merged.intensity, centroid, fraction: centroid ? merged.fraction : undefined }], {
      title: ms2Merge ? ms2TitleFor(ms2Merge.anchor) : `${acq.toUpperCase()}`,
      subtitle: ms2Merge ? "" : `${sel.length} spectra - merged${ms2SelNote ? ` (${ms2SelNote})` : ""}`,
    });
  }
}

/**
 * MS2 view 1.4: ground rectangles (isolation window x time span) and vertical
 * precursor markers for each selected spectrum, as LINES vertices (world, y=0
 * for the rectangle; markers rise to 25 % of the height scale).
 */
export function ms2SelVertices(
  ix: Ms2Data["index"],
  sel: number[],
  vm: Meta,
  t: WorldTransform,
  target: { mz: number; rt: number },
  sy: number,
): Float32Array {
  const acq = vm.ms2?.acquisition ?? "unknown";
  const markerTop = 0.25 * HEIGHT * stretchScale(sy);
  const v: number[] = [];
  const corner = (mz: number, rt: number, y = 0): void => {
    v.push(mzToWorld(mz, target.mz, t), y, rtToWorld(rt, target.rt, t));
  };
  for (const i of sel) {
    let rt = ix.rt[i];
    const prec = ix.precursorMz[i];
    let lo = ix.isoLo[i];
    let hi = ix.isoHi[i];
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = prec - 0.5;
      hi = prec + 0.5;
    }
    let rt1 = rt + 1;
    if (acq === "dda") {
      rt1 = rt + 1;
      rt = Math.max(vm.rt_min, rt - 1);
    } else if (acq === "dia") {
      for (let j = i + 1; j < ix.rt.length; j++) {
        if (Math.abs(ix.isoLo[j] - ix.isoLo[i]) < 1e-6 && Math.abs(ix.isoHi[j] - ix.isoHi[i]) < 1e-6) {
          rt1 = ix.rt[j];
          break;
        }
      }
    }
    corner(lo, rt);
    corner(hi, rt);
    corner(hi, rt);
    corner(hi, rt1);
    corner(hi, rt1);
    corner(lo, rt1);
    corner(lo, rt1);
    corner(lo, rt);
    if (Number.isFinite(prec)) {
      corner(prec, rt, 0);
      corner(prec, rt, markerTop);
    }
  }
  return new Float32Array(v);
}

async function pickSpectrumAt(px: number, py: number, shift: boolean): Promise<void> {
  const m = ms2Data;
  const f = state.file;
  if (!m || !f || !state.ms2Avail) return;
  const canvas = document.querySelector<HTMLCanvasElement>("#gl");
  if (!canvas || !lastT || !lastVp) return;
  // MS2 view 1.3: "nearest to the cursor" means the ground point under the
  // cursor (not the 3D surface pick, which can be far from the ground).
  const hit = state.camera.rayToGround(px, py, canvas.clientWidth, canvas.clientHeight);
  if (!hit) return;
  const mz = worldToMz(hit.x, state.target.mz, lastT);
  const rt = worldToRt(hit.z, state.target.rt, lastT);
  const acq = f.meta.ms2?.acquisition ?? "unknown";
  const region = visibleRegion({
    meta: viewMeta(),
    camera: state.camera,
    transform: lastT,
    target: state.target,
    vp: lastVp,
    viewW: canvas.clientWidth,
    viewH: canvas.clientHeight,
  });
  const reach = reachFor(region.rt1 - region.rt0, region.mz1 - region.mz0, acq);
  const i = nearestSpectrum(m.index, mz, rt, { acquisition: acq, ...reach });
  if (shift) {
    const at = state.ms2Sel.indexOf(i);
    if (i >= 0 && at < 0) state.ms2Sel = [...state.ms2Sel, i].sort((a, b) => a - b);
    else if (at >= 0) state.ms2Sel = state.ms2Sel.filter((x) => x !== i);
    ms2Merge = null;
  } else if (i >= 0) {
    state.ms2Sel = [i];
    setMergeAnchor(i);
  } else {
    state.ms2Sel = [];
    ms2Merge = null;
  }
  ms2SelNote = "";
  await paintSelection();
  requestRender();
}

function selectBoxOnGround(x0: number, y0: number, x1: number, y1: number): void {
  const m = ms2Data;
  const f = state.file;
  const canvas = document.querySelector<HTMLCanvasElement>("#gl");
  if (!m || !f || !canvas || !lastT) return;
  const pts = [
    [x0, y0],
    [x0, y1],
    [x1, y0],
    [x1, y1],
  ]
    .map(([px, py]) => state.camera.rayToGround(px, py, canvas.clientWidth, canvas.clientHeight))
    .filter((h): h is { x: number; z: number } => h !== null);
  if (pts.length === 0) return;
  const mzs = pts.map((h) => worldToMz(h.x, state.target.mz, lastT!));
  const rts = pts.map((h) => worldToRt(h.z, state.target.rt, lastT!));
  const acq = f.meta.ms2?.acquisition ?? "unknown";
  const all = boxSelect(
    m.index,
    Math.min(...mzs),
    Math.max(...mzs),
    Math.min(...rts),
    Math.max(...rts),
    acq,
    Number.POSITIVE_INFINITY,
  );
  ms2SelNote = all.length > 50 ? `50 of ${all.length}` : "";
  state.ms2Sel = all.slice(0, 50);
  ms2Merge = null;
  void paintSelection().then(() => requestRender());
}

function stepMs2Selection(dir: -1 | 1): void {
  if (!ms2Data) return;
  const acq = state.file?.meta.ms2?.acquisition ?? "unknown";
  if (ms2Merge) {
    // step the anchor; keep the merge widths (clamped to what the new one has)
    const n = stepSpectrum(ms2Data.index, ms2Merge.anchor, dir, acq);
    if (n < 0) return;
    ms2Merge = { anchor: n, before: ms2Merge.before, after: ms2Merge.after };
    applyMerge();
    return;
  }
  if (state.ms2Sel.length !== 1) return;
  const n = stepSpectrum(ms2Data.index, state.ms2Sel[0], dir, acq);
  if (n < 0) return;
  state.ms2Sel = [n];
  setMergeAnchor(n);
  ms2SelNote = "";
  void paintSelection().then(() => requestRender());
}

async function selectAnnotationSpectrum(row: number): Promise<void> {
  if (!ms2Data || row < 0 || row >= ms2Data.index.count) return;
  state.ms2Sel = [row];
  setMergeAnchor(row);
  ms2SelNote = "";
  await paintSelection();
  requestRender();
}

async function showSpectrum(i: number): Promise<void> {
  if (!ms2Data || !paneHandle) return;
  state.ms2Sel = [i];
  setMergeAnchor(i);
  ms2SelNote = "";
  await paintSelection();
  applyMs2Pane();
}

function boot(): void {
  void loadServerConfig(); // K6: fetch server.json up front so menus/links are ready
  loadSettings();
  applyTheme();
  attachMs2Pane();
  subscribe(() => {
    applyTheme();
    applyPanelVisibility();
    if (orientMarker) {
      orientMarker.el.hidden = !settings().showOrientation;
      orientMarker.draw(state.camera.azimuth, state.camera.elevation, inkColor(settings().background));
    }
    requestRender();
  });
  const stageEl = document.querySelector<HTMLElement>("#stage");
  if (stageEl) {
    orientMarker = createOrientationMarker();
    orientMarker.el.hidden = !settings().showOrientation;
    orientMarker.draw(state.camera.azimuth, state.camera.elevation, inkColor(settings().background));
    stageEl.append(orientMarker.el);
  }
  const infoEl = document.querySelector<HTMLElement>("#infopanel");
  if (infoEl) {
    infoRefresh = buildInfoPanel(infoEl, {
      getFile: () => state.file,
      getLabel: () => state.label,
      getPick: () => state.pick,
      getView: () => ({
        sx: state.ui.sx,
        sz: state.ui.sz,
        sy: state.ui.sy,
        detail: state.detail,
        mode: state.ui.mode,
      }),
      getDiagnostics: diagnosticsLine,
      getAnnotations: () => (state.annotations ? { count: state.annotations.set.list.length, format: state.annotations.format } : null),
      getMs2: () => ms2PanelInfo(),
    });
  }
  applyPanelVisibility();
  initCamLink(); // PLAN_CAMERA: open the BroadcastChannel at boot (1.5)
  wireMenus();
  wireUi();
  updateLanding();
  infoRefresh?.();
  requestRender();
  const params = new URL(window.location.href).searchParams;
  const url = params.get("url");
  const fileParam = params.get("file");
  if (url) {
    // resolve against the page, not the (bundled) worker location, so relative
    // ?url= paths and ?url=http://host/file both work from any sub-directory (S14)
    const abs = new URL(url, window.location.href).href;
    openedFromLink = true;
    if (MZML_URL_RE.test(new URL(abs).pathname)) {
      startUrlBuild(abs);
      return;
    }
    void showFile(new HttpRangeSource(abs), abs).then(() => {
      const ann = params.get("ann");
      if (ann) return loadAnnotationUrlParam(ann);
      return loadCompanionFromUrl(abs, abs); // label: the value showFile stores in state.label
    });
  } else if (fileParam) {
    // K6.2: ?file=NAME reads from the server bundle (?url= wins if both are present)
    void loadServerConfig().then(() => {
      if (!serverCfg) {
        showBanner("This copy of the viewer has no server files.");
        return;
      }
      const readUrl = serverReadUrl(serverCfg, window.location.href, fileParam);
      if (readUrl === null) {
        showBanner(`Bad file name: ${fileParam}`);
        return;
      }
      openedFromLink = true;
      void showFile(new HttpRangeSource(readUrl), fileParam).then(() => {
        const ann = params.get("ann");
        if (ann) return loadAnnotationUrlParam(ann);
        return loadCompanionFromUrl(readUrl, fileParam);
      });
    });
  }
}

/** M2: ?url=x.lcms&ann=x.mzid opens the annotations after the .lcms file has opened. */
async function loadAnnotationUrlParam(ann: string | null): Promise<void> {
  if (!ann) return;
  try {
    const abs = new URL(ann, window.location.href).href;
    const resp = await fetch(abs);
    if (!resp.ok) throw new Error(`fetch of ${abs} failed: HTTP ${resp.status}`);
    await loadAnnotations(ann, new Uint8Array(await resp.arrayBuffer()));
  } catch (e) {
    showBanner(`Annotations: ${e instanceof Error ? e.message : String(e)}`);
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
      decodeMedianMs: number;
      decodeSamples: number;
      draw: number;
      drawTiles: number;
      evictions: number;
      installs: number;
      lineDraws: number;
      scans: number;
      tiles: number;
    };
    lcmsPickAt: (mz: number, rt: number, y: number) => PickResult | null;
    lcmsHoverPick: (mz: number, rt: number, y: number) => PickResult | null;
    lcmsSurfaceAt: (mz: number, rt: number) => number | null;
    lcmsProject: (x: number, y: number, z: number) => [number, number] | null;
    lcmsSelectSpectrum: (i: number) => Promise<void>;
    lcmsMs2Index: () => Ms2Index | null;
    lcmsMs2Ids: () => [number, string][];
    lcmsMs2Windows: () => { n: number; lo: number; hi: number } | null;
    lcmsSelectSpectra: (rows: number[]) => Promise<void>;
    lcmsMs2Dots: () => number;
    lcmsMs2DotsProbe: () => {
      count: number;
      ms: number;
      drawn: number;
      thinMs: number;
      treeMs: number;
      region: { mz0: number; mz1: number; rt0: number; rt1: number };
    } | null;
    lcmsGroundCorners: () => number[] | null;
    lcmsFrameLog: typeof state.frameLog;
    lcmsMinWidthOff: (off: boolean) => void;
    lcmsZoomProbe: (notches: number) => Promise<{ frame: number; frac: number; prev: number; next: number; png: string | null }[]>;
    lcmsWireProbe: () => { line: [number, number]; face: [number, number] } | null;
    lcmsFindWireSample: () => Promise<{ line: [number, number]; face: [number, number] } | null>;
    lcmsCaptureSamples: (samples: [number, number][]) => Promise<number[]>;
    lcmsSetWireframe: (on: boolean) => void;
    lcmsCompareWire: () => Promise<{ changed: number; darkLinePixels: number }>;
    lcmsGridFreeLayers: () => number;
    lcmsAxesLayout: () => { mzLines: number[]; rtLines: number[]; labels: unknown[]; titles: unknown[] } | null;
    lcmsSaveCopy: () => boolean;
    lcmsSaveSettings: (partial: Partial<AppSettings>) => void;
    lcmsCamLink: () => { locked: boolean; offset: Offset; localOnly: boolean; lastPose: Pose | null } | null;
    lcmsCamPose: () => Pose | null;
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
/** F10: wheel zoom in then out, one notch per frame; flags frames whose
 * non-background fraction differs from BOTH neighbours by more than 0.08. */
window.lcmsAxesLayout = () => lastAxesLayout;
window.lcmsZoomProbe = async (notches: number) => {
  const el = document.querySelector<HTMLCanvasElement>("#gl")!;
  const fracs: number[] = [];
  const caps: ({ w: number; h: number; data: Uint8Array } | null)[] = [];
  state.probeOn = true;
  try {
    for (let i = 0; i < notches; i++) {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new WheelEvent("wheel", {
        deltaY: i < notches / 2 ? -100 : 100,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
        bubbles: true,
        cancelable: true,
      }));
      await new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res())));
      const cap = state.probeCapture;
      fracs.push(cap ? cap.frac : 0);
      caps.push(cap ? { w: cap.w, h: cap.h, data: cap.data } : null);
    }
  } finally {
    state.probeOn = false;
  }
  const flagged: { frame: number; frac: number; prev: number; next: number; png: string | null }[] = [];
  for (let i = 1; i < fracs.length - 1; i++) {
    if (Math.abs(fracs[i] - fracs[i - 1]) > 0.08 && Math.abs(fracs[i] - fracs[i + 1]) > 0.08) {
      let png: string | null = null;
      const cap = caps[i];
      if (cap) {
        const oc = document.createElement("canvas");
        oc.width = cap.w;
        oc.height = cap.h;
        const ctx = oc.getContext("2d")!;
        // readPixels is bottom-up: flip rows
        const flipped = new Uint8ClampedArray(cap.data.length);
        for (let y = 0; y < cap.h; y++) flipped.set(cap.data.subarray((cap.h - 1 - y) * cap.w * 4, (cap.h - y) * cap.w * 4), y * cap.w * 4);
        ctx.putImageData(new ImageData(flipped, cap.w, cap.h), 0, 0);
        png = oc.toDataURL("image/png");
      }
      flagged.push({ frame: i, frac: fracs[i], prev: fracs[i - 1], next: fracs[i + 1], png });
    }
  }
  return flagged;
};

window.lcmsMinWidthOff = (off: boolean) => {
  state.minWidthOff = off;
  requestRender();
};

function heightWorld(intensity: number): number {
  const m = state.file?.meta;
  if (!m) return 0;
  const n = Math.min((intensity * state.ui.gain) / m.intensity_max, state.ui.clampN);
  const t = state.ui.mode === 0
    ? n
    : state.ui.mode === 1
      ? Math.sqrt(n)
      : Math.log2(1 + n * m.intensity_max) / Math.log2(1 + m.intensity_max);
  return t * HEIGHT * stretchScale(state.ui.sy);
}

function probeOffset(line: [number, number], faceCenter: [number, number]): { line: [number, number]; face: [number, number] } | null {
  if (!canvas) return null;
  if (line[0] < 3 || line[1] < 3 || line[0] >= canvas.clientWidth - 3 || line[1] >= canvas.clientHeight - 3) return null;
  const dx = faceCenter[0] - line[0];
  const dy = faceCenter[1] - line[1];
  const len = Math.hypot(dx, dy);
  if (!(len > 1)) return null;
  const face: [number, number] = [line[0] + (dx / len) * 3, line[1] + (dy / len) * 3];
  if (face[0] < 3 || face[1] < 3 || face[0] >= canvas.clientWidth - 3 || face[1] >= canvas.clientHeight - 3) return null;
  // 3 px away from the line keeps the sample on the adjacent face rather than
  // on the stroke itself.
  return { line, face };
}

/** F9 test/debug helper: pick one visible wire segment and a face sample just inside it. */
window.lcmsWireProbe = (): { line: [number, number]; face: [number, number] } | null => {
  if (!state.file || !state.cache) return null;
  const tidx = state.file.tidx;
  for (const idx of state.lastDraw) {
    const entry = state.cache.get(idx);
    if (!entry || entry.kind !== "exact" || entry.gpuBuf === null) continue;
    const cpu = entry.cpu;
    const mz = cpu?.mz;
    const instances = cpu?.instances;
    const scanOff = cpu?.scanOff;
    const scanCount = cpu?.scanCount;
    const instOff = cpu?.instOff;
    if (!mz || !instances || !scanOff || !scanCount) continue;
    if (!instOff) continue;
    const rtMinAbs = tidx.rtMin[idx];
    for (let s = 0; s < scanCount.length; s++) {
      const count = scanCount[s];
      if (count < 2) continue;
      const off = scanOff[s];
      for (let i = 0; i + 1 < count; i++) {
        const a = mz[off + i];
        const b = mz[off + i + 1];
        if (!(b > a && (state.ui.zeroGap <= 0 || b - a <= state.ui.zeroGap))) continue;
        const pa = (instOff[s] + i) * 4;
        const pb = pa + 4;
          const t0 = instances[pa + 2] + rtMinAbs;
        const t1 = instances[pa + 3] + rtMinAbs;
        if (!(t1 > t0)) continue;
        const yA = heightWorld(instances[pa + 1]);
        const yB = heightWorld(instances[pb + 1]);
        if (Math.max(yA, yB) < HEIGHT * 0.005) continue;
        const mzMid = (a + b) / 2;
        const rtMid = (t0 + t1) / 2;
        const yMid = (yA + yB) / 2;
        const candidates: [[number, number, number], [number, number, number]][] = [
          [[a, rtMid, yA], [mzMid, rtMid, yMid]], // the start edge across the scan slice
          [[mzMid, t0, yMid], [mzMid, rtMid, yMid]], // the front edge along the joined segment
        ];
        for (const [lp, fp] of candidates) {
          const line = window.lcmsProject(lp[0], lp[1], lp[2]);
          const faceCenter = window.lcmsProject(fp[0], fp[1], fp[2]);
          if (!line || !faceCenter) continue;
          const probe = probeOffset(line, faceCenter);
          if (probe) return probe;
        }
      }
    }
  }
  for (const idx of state.lastDraw) {
    const entry = state.cache.get(idx);
    if (!entry || entry.kind !== "grid" || entry.gpuLayer === null) continue;
    const plane = entry.cpu?.plane;
    const rowRt = entry.cpu?.rowRt;
    if (!plane || !rowRt) continue;
    const w = tidx.gridW[idx];
    const h = tidx.gridH[idx];
    const cellMz = (tidx.mzMax[idx] - tidx.mzMin[idx]) / w;
    for (let r = Math.min(4, Math.max(0, h - 2)); r < Math.min(16, h - 1); r++) {
      for (let c = Math.min(4, Math.max(0, w - 2)); c < Math.min(24, w - 1); c++) {
        const mz = tidx.mzMin[idx] + (c + 1) * cellMz;
        const rt = tidx.rtMin[idx] + rowRt[r];
        const v0 = plane[r * w + c];
        const v1 = plane[r * w + c + 1];
        if (!Number.isFinite(v0) || !Number.isFinite(v1) || heightWorld(Math.max(v0, v1)) < HEIGHT * 0.005) continue;
        const lineY = (heightWorld(v0) + heightWorld(v1)) / 2;
        const faceRt = tidx.rtMin[idx] + (rowRt[r] + rowRt[r + 1]) / 2;
        const facePlane = (plane[r * w + c] + plane[r * w + c + 1] + plane[(r + 1) * w + c] + plane[(r + 1) * w + c + 1]) / 4;
        const faceY = heightWorld(facePlane);
        const line = window.lcmsProject(mz, rt, lineY);
        const faceCenter = window.lcmsProject(mz, faceRt, faceY);
        if (!line || !faceCenter) continue;
        const probe = probeOffset(line, faceCenter);
        if (probe) return probe;
      }
    }
  }
  return null;
};

/** F9 test/debug helper: read CSS-pixel canvas samples in the next rendered frame. */
window.lcmsCaptureSamples = async (samples: [number, number][]) => {
  state.pixelProbeResult = null;
  state.pixelProbe = { samples };
  requestRender();
  for (let i = 0; i < 60 && state.pixelProbeResult === null; i++) {
    await new Promise<void>((res) => requestAnimationFrame(() => res()));
  }
  const result = state.pixelProbeResult;
  state.pixelProbeResult = null;
  if (!result) throw new Error("pixel probe timed out");
  return Array.from(result);
};

async function captureFullFrame(): Promise<{ w: number; h: number; data: Uint8Array }> {
  state.probeCapture = null;
  state.probeOn = true;
  requestRender();
  for (let i = 0; i < 120 && state.probeCapture === null; i++) {
    await new Promise<void>((res) => requestAnimationFrame(() => res()));
  }
  state.probeOn = false;
  if (!state.probeCapture) throw new Error("frame probe timed out");
  return state.probeCapture;
}

window.lcmsSetWireframe = (on: boolean) => {
  saveSettings({ ...settings(), wireframe: on });
  requestRender();
};

window.lcmsCompareWire = async () => {
  const was = settings().wireframe;
  window.lcmsSetWireframe(true);
  const on = await captureFullFrame();
  window.lcmsSetWireframe(false);
  const off = await captureFullFrame();
  window.lcmsSetWireframe(was);
  const lum = (a: Uint8Array, i: number): number => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
  let changed = 0;
  let darkLinePixels = 0;
  for (let p = 0; p < on.w * on.h; p++) {
    const i = p * 4;
    const dr = Math.abs(on.data[i] - off.data[i]);
    const dg = Math.abs(on.data[i + 1] - off.data[i + 1]);
    const db = Math.abs(on.data[i + 2] - off.data[i + 2]);
    if (Math.max(dr, dg, db) > 8) changed++;
    if (lum(off.data, i) - lum(on.data, i) > 15) darkLinePixels++;
  }
  return { changed: changed / (on.w * on.h), darkLinePixels };
};

/** F9 test/debug helper: compare the wireframe frames and return one visible
 * line sample plus a nearby unchanged face sample, in CSS canvas coordinates. */
window.lcmsFindWireSample = async (): Promise<{ line: [number, number]; face: [number, number] } | null> => {
  if (!canvas) return null;
  const was = settings().wireframe;
  window.lcmsSetWireframe(true);
  const on = await captureFullFrame();
  window.lcmsSetWireframe(false);
  const off = await captureFullFrame();
  window.lcmsSetWireframe(was);
  const scale = canvas.clientWidth > 0 ? on.w / canvas.clientWidth : 1;
  const bg = parseHex(settings().background);
  const lum = (a: Uint8Array, i: number): number => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
  const dirs: [number, number][] = [[0, 2], [0, -2], [2, 0], [-2, 0], [0, 3], [0, -3], [3, 0], [-3, 0]];
  for (let y = 2; y < on.h - 2; y++) {
    for (let x = 2; x < on.w - 2; x++) {
      const i = (y * on.w + x) * 4;
      if (lum(off.data, i) - lum(on.data, i) < 15) continue;
      const isFace = Math.abs(off.data[i] - bg[0]) > 12 || Math.abs(off.data[i + 1] - bg[1]) > 12 || Math.abs(off.data[i + 2] - bg[2]) > 12;
      if (!isFace) continue;
      for (const [dx, dy] of dirs) {
        const fx = x + dx;
        const fy = y + dy;
        if (fx < 2 || fy < 2 || fx >= on.w - 2 || fy >= on.h - 2) continue;
        const j = (fy * on.w + fx) * 4;
        if (Math.max(Math.abs(on.data[j] - off.data[j]), Math.abs(on.data[j + 1] - off.data[j + 1]), Math.abs(on.data[j + 2] - off.data[j + 2])) > 8) continue;
        if (lum(off.data, j) - lum(on.data, i) < 15) continue;
        return {
          line: [x / scale, (on.h - y) / scale],
          face: [fx / scale, (on.h - fy) / scale],
        };
      }
    }
  }
  return null;
};

window.lcmsStats = () => ({
  grid: state.cache?.gridResident ?? 0,
  exact: state.cache?.exactResident ?? 0,
  exactBytes: state.cache?.exactBytes ?? 0,
  layers: state.cache?.gridLayers ?? 0,
  inFlight: state.loader?.inFlight ?? 0,
  queued: state.loader?.pending ?? 0,
  bytes: state.loader?.bytesFetched ?? 0,
  decodeMedianMs: state.loader?.medianDecodeMs ?? 0,
  decodeSamples: state.loader?.decodeSampleCount ?? 0,
  draw: state.lastDraw.length,
  drawTiles: state.drawItems.length,
  evictions: state.evictions,
  installs: state.installs,
  renderMs: state.lastRenderMs,
  lineDraws: state.lineDraws,
  scans: state.file?.scans.scanCount ?? 0,
  tiles: state.file?.tidx.tileCount ?? 0,
});
// Runs the real pick pipeline (tileAt + nearest) on a synthetic surface hit,
// bypassing GPU ray-march — used by the S15 exactness probe.
// F1/R1: the per-frame ground quad (world corners the renderer actually uses)
window.lcmsGroundCorners = () =>
  state.lastGroundCorners ? Array.from(state.lastGroundCorners) : null;
// F1/R6: free-layer count of the grid renderer (detects leaked layers)
window.lcmsGridFreeLayers = () => state.grid?.freeLayers ?? -1;
// F12 e2e: trigger the File > Save a copy path without the menu UI
window.lcmsSaveCopy = () => buildUi.saveCopy();
// M3 e2e: change application settings without opening the menus
window.lcmsSaveSettings = (partial: Partial<AppSettings>) => saveSettings({ ...settings(), ...partial });
// PLAN_CAMERA 1.7: e2e/debug hooks for the camera link
window.lcmsCamLink = () =>
  camLink
    ? {
        locked: camLink.locked,
        offset: { ...camLink.offset },
        localOnly: camLink.localOnly,
        lastPose: camLink.lastPose ? { ...camLink.lastPose } : null,
      }
    : null;
window.lcmsCamPose = () => camPose();
// F3: CPU surface height the ray-march would report at (mz, rt), for e2e probes
/** N3: surface height query with the transform and pick context built once. */
function makeSurfaceTop(): ((mz: number, rt: number) => number | null) | null {
  const t = state.file ? makeTransform(viewMeta(), state.ui.sx, state.ui.sz) : null;
  const ctx = t ? pickSurfaceCtx(t.kx * t.sx) : null;
  if (!ctx) return null;
  return (mz, rt) => heightAt(ctx, mz, rt)?.y ?? null;
}
function surfaceTopY(mz: number, rt: number): number | null {
  return makeSurfaceTop()?.(mz, rt) ?? null;
}
window.lcmsSurfaceAt = (mz: number, rt: number) => surfaceTopY(mz, rt);
// F7: project a data position (mz, rt, world height y) to stage pixels (e2e probes)
/** N3: projection of data positions to stage pixels, with the transform and matrix built once. */
function makeProjector(): ((mz: number, rt: number, y: number) => [number, number] | null) | null {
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
function projectData(mz: number, rt: number, y: number): [number, number] | null {
  return makeProjector()?.(mz, rt, y) ?? null;
}
window.lcmsProject = (mz: number, rt: number, y: number) => projectData(mz, rt, y);
window.lcmsSelectSpectrum = (i: number): Promise<void> => showSpectrum(i);
window.lcmsMs2Index = () => ms2Data?.index ?? null;
window.lcmsMs2Windows = () => (ms2Data?.windows ? { n: ms2Data.windows.lo.length, lo: ms2Data.windows.lo[0], hi: ms2Data.windows.hi[0] } : null);
window.lcmsSelectSpectra = (rows: number[]): Promise<void> => {
  if (!ms2Data) return Promise.resolve();
  state.ms2Sel = rows.filter((r) => r >= 0 && r < ms2Data.index.count);
  ms2SelNote = "";
  return paintSelection();
};
window.lcmsMs2Ids = () => {
  // e2e: up to 100 (spectrum_index, native ID) pairs, sampled evenly
  const all = [...ms2IdBySpecIdx.entries()];
  if (all.length <= 100) return all;
  const out: [number, string][] = [];
  for (let i = 0; i < 100; i++) out.push(all[Math.floor((i * all.length) / 100)]);
  return out;
};
window.lcmsMs2Dots = () => lastMs2DotCount;
// marker fade state (e2e/debug): moving flag, alpha, last per-frame shift in px
(window as unknown as { lcmsMs2Fade: () => object }).lcmsMs2Fade = () => ({ moved: ms2Moved, alpha: ms2DotAlpha, shift: ms2LastShift, sinceMove: performance.now() - ms2LastMoveAt });
window.lcmsMs2DotsProbe = () => {
  const f = state.file;
  if (!f || !ms2Data || !lastT || !lastVp) return null;
  const canvas = document.querySelector<HTMLCanvasElement>("#gl")!;
  const region = visibleRegion({
    meta: viewMeta(),
    camera: state.camera,
    transform: lastT,
    target: state.target,
    vp: lastVp,
    viewW: canvas.clientWidth,
    viewH: canvas.clientHeight,
  });
  const t0 = performance.now();
  const count = visibleMs2Count(ms2Data.index, region);
  const ms = performance.now() - t0;
  return { count, ms, drawn: lastMs2DotCount, thinMs: lastMs2ThinMs, treeMs: lastMs2TreeMs, region };
};
// F3: push a synthetic pick into state + the information panel (e2e hook)
window.lcmsHoverPick = (mz: number, rt: number, y: number) => {
  const yy = Number.isFinite(y) ? y : window.lcmsSurfaceAt(mz, rt) ?? 0;
  const p = window.lcmsPickAt(mz, rt, yy);
  state.pick = p;
  infoRefresh?.();
  return p;
};
window.lcmsPickAt = (mz: number, rt: number, y: number) => {
  if (!canvas || !state.file || !state.cache) return null;
  const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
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
      meta: viewMeta(),
      cache: state.cache,
      transform: ctx.transform,
      target: state.target,
      ui: ctx.ui,
      vp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
      cursor: window.lcmsProject(mz, rt, y) ?? [0, 0],
    },
    hit,
    state.lastDraw,
  );
};
