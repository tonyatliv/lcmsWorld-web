import {
  CAMERA_CHANNEL_NAME,
  CameraLink,
  offsetIsZero,
  wireCameraLinkInput,
  type Pose,
} from "./camera/link.ts";
import { layoutAxes, renderAxesDom, type AxesLayout } from "./ui/axes.ts";
import { MAX_DISTANCE, MIN_DISTANCE } from "./camera/OrbitCamera.ts";
import { saveView } from "./ui/store.ts";
import type { FlightHooks } from "./flight/types.ts";
import { loadSettings, saveSettings, setting, settings, subscribe, resolutionOf, type AppSettings } from "./ui/settings.ts";
import {
  applyTheme,
  groundOutlineColor,
  inkColor,
  parseHex,
} from "./ui/theme.ts";
import { clampTarget, HEIGHT, makeTransform, mzToWorld, rtToWorld, stretchScale } from "./coords.ts";
import { buildInfoPanel } from "./ui/infoPanel.ts";
import { fmtMz, fmtRtMin } from "./ui/format.ts";
import { HttpRangeSource } from "./io/ByteSource.ts";
import { parseServerConfig, serverReadUrl } from "./server/link.ts";
import { ExactRenderer, type TileBuffers } from "./render/ExactRenderer.ts";
import { GridRenderer, tOf } from "./render/GridRenderer.ts";
import { rampBase } from "./render/rampData.ts";
import { FRAG_COMMON, LIGHTING_CONFIG, LIGHT_HEIGHT, WARP_FN, lighting } from "./render/shaders.ts";
import { GridLinesRenderer } from "./render/gridlines.ts";
import { DepthPicker } from "./render/depthPick.ts";
import { PICK_WINDOW } from "./pick/depth.ts";
import { createOrientationMarker } from "./ui/orientation.ts";
import { createWebGL2, linkProgram, ShaderError } from "./render/gl.ts";
import { type CacheEntry } from "./tiles/Cache.ts";
import { TileLoader } from "./tiles/Loader.ts";
import { heightAt } from "./pick/surface.ts";
import { select } from "./tiles/Selector.ts";
import { drawAnnotations, invalidateAnnotations } from "./annotations/draw.ts";
import { setShown, showOnly } from "./annotations/selection.ts";
import { groundQuad, groundCorners, drawGrid, drawWire } from "./render/scene.ts";
import type { FetchReply } from "./workers/tileWorker.ts";
import { installTestHooks } from "./app/testHooks.ts";
import { doPick, makeProjector, makeSurfaceTop, pickSurfaceCtx, updateMarker } from "./app/pick.ts";
import { drawOverlay3d, setOverlay } from "./overlay/overlay.ts";
import { wireMenus, type MenuActions } from "./app/menus.ts";
import { createPlugins } from "./app/plugins.ts";
import { createOpener, MZML_URL_RE } from "./app/open.ts";
import {
  annotationPanelRefresh,
  createAnnotationPanel,
  loadAnnotationFile,
  loadAnnotationUrlParam,
  loadCompanionFromUrl,
  removeStoredCompanions,
  flyTo,
} from "./app/annotations.ts";
import { applyMs2Pane, applyPanelVisibility, attachMs2Pane, changeMerge, installMs2TestHooks, ms2HasRow, ms2Overlays, ms2PanelInfo, ms2RowForNativeId, pickSpectrumAt, refreshMs2Pane, selectAnnotationSpectrum, selectBoxOnGround, stepMs2Selection } from "./app/ms2pane.ts";
import { adjustMagnify, drawMagnify, installMagnifyTestHooks, lensGround, magnifyActive, magnifyStretch, toggleMagnify, updateMagnify } from "./app/magnify.ts";
import { attachMobilityView, installMobilityTestHooks, mobilityMainOverlay, renderMobility, resetMobilityView, toggleMobilityView } from "./app/mobility.ts";
import { attachRecentPicks, clearRecentPicks, recentPicks, recentVersion } from "./app/recents.ts";
import { app, bannerEl, canvas, embed, requestRender, renderDistance, setRenderFn, showBanner, state, touchScreen, viewMeta, type GpuResources } from "./app/state.ts";
import type { Annotation } from "./annotations/parse.ts";
// PLAN_EMBED 3.1: a type-only import (erased at build, like the FlightHooks above).
// The chunk itself is fetched by a dynamic import in boot(), only with ?embed=1.
import type { EmbedDeps } from "./embed/index.ts";

const fileInput = document.querySelector<HTMLInputElement>("#file");
const annInput = document.querySelector<HTMLInputElement>("#annotation-input");

setRenderFn(render);


// the ground and its outline follow the magnify lens (WARP_FN; corners only: the plane is flat)
const VS = `#version 300 es
   layout(location = 0) in vec3 aPos;
uniform mat4 uVP;
${WARP_FN}
void main() { gl_Position = uVP * vec4(aPos.x, aPos.y, warpZ(aPos.z), 1.0); }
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
   ${WARP_FN}
   out vec3 vWorld;
   void main() { vWorld = vec3(aPos.x, aPos.y, warpZ(aPos.z)); gl_Position = uVP * vec4(vWorld, 1.0); }
   `;
const GROUND_LIT_FS = `#version 300 es
   precision highp float;
   in vec3 vWorld;
   out vec4 outColor;
   ${FRAG_COMMON}
   void main() { outColor = shaded(vWorld, 0.0); }
   `;


let saveTimer: ReturnType<typeof setTimeout> | null = null;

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
  const linked = app.camLink !== null && app.camLink.locked;
  camLinkEl.hidden = !linked;
  if (linked && app.camLink) {
    camLinkEl.textContent = offsetIsZero(app.camLink.offset) ? "linked" : "linked (offset)";
    camLinkEl.title = "Cameras linked across windows. Alt+drag / Alt+wheel moves this window only.";
  }
}

function initCamLink(): void {
  if (typeof BroadcastChannel === "undefined") return;
  app.camLink = new CameraLink(new BroadcastChannel(CAMERA_CHANNEL_NAME), {
    currentPose: camPose,
    applyPose: applyCamPose,
    updateLabel: updateCamLinkLabel,
  });
  if (canvas) wireCameraLinkInput(canvas, app.camLink);
  updateCamLinkLabel();
}

// Secret flight mode (viewer/src/flight/): typing "flyby" over the view fetches
// the module as a separate chunk. Until then the viewer pays two null checks
// per frame and a few characters of key buffer.
let flight: FlightHooks | null = null;
let flightStarting = false;
let secretKeys = "";

function startFlight(): void {
  if (flight || flightStarting) return;
  if (!state.file || !canvas || !state.gpu) {
    showBanner("Open a file first");
    return;
  }
  flightStarting = true;
  void import("./flight/flight.ts")
    .then((mod) => {
      const stage = document.querySelector<HTMLElement>("#stage");
      if (flight || !state.file || !canvas || !state.gpu || !stage) return;
      const saved = camPose();
      const file0 = state.file;
      const gl = state.gpu.gl;
      flight = mod.startFlight({
        canvas,
        gl,
        stage,
        file: () => state.file,
        meta: () => viewMeta(),
        transform: () => makeTransform(viewMeta(), state.ui.sx, state.ui.sz),
        camera: state.camera,
        target: () => state.target,
        setTarget: (mz, rt) => {
          state.target = { mz, rt };
        },
        surface: () => {
          const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
          const ctx = pickSurfaceCtx(t.kx * t.sx);
          if (!ctx) return null;
          return (mz, rt) => {
            const h = heightAt(ctx, mz, rt);
            return h ? { y: h.y, raw: h.raw } : null;
          };
        },
        surfaceCtx: () => {
          const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
          return pickSurfaceCtx(t.kx * t.sx);
        },
        renderMs: () => state.lastRenderMs,
        drawnTiles: () => state.lastDraw.length,
        maxHeight: () =>
          state.file ? tOf(state.ui.clampN, state.ui.mode, state.file.meta.intensity_max) * HEIGHT * stretchScale(state.ui.sy) : 0,
        restoreView: () => {
          if (saved && state.file === file0) applyCamPose(saved); // not onto a file opened mid-flight
        },
        ended: () => {
          flight = null;
          requestRender();
        },
      });
      requestRender();
    })
    .catch((e: unknown) => showBanner(`Could not start: ${String(e)}`))
    .finally(() => {
      flightStarting = false;
    });
}

/** Menu-bar status notice for build/file messages. */

// click (the ellipsis or anywhere on the banner) expands/collapses the full
// message as a wrapping, scrollable panel under the menu bar
bannerEl?.addEventListener("click", () => bannerEl.classList.toggle("expanded"));


function loadServerConfig(): Promise<void> {
  if (!app.serverCfgPromise) {
    app.serverCfgPromise = (async () => {
      try {
        const resp = await fetch(new URL("server.json", window.location.href).href, {
          cache: "no-store",
        });
        if (!resp.ok) return;
        app.serverCfg = parseServerConfig(await resp.text());
      } catch {
        // no server.json (or invalid JSON): the viewer behaves exactly as before
      }
    })();
  }
  return app.serverCfgPromise;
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
    (l.inflate ? ` | unpacking: ${l.inflate}` : "") +
    (state.pick ? ` | ${fmtMz(state.pick.mz)} m/z @ ${fmtRtMin(state.pick.rt)} min` : "") +
    (lastAxesView ? `\nview: ${lastAxesView}` : "")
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
  state.ui.mode = 0;
  state.ui.flatLighting = LIGHTING_CONFIG.uniformByDefault;
  state.detail = 5;
  resetMobilityView();
}


let lastAxesLayout: AxesLayout | null = null;
/** the last layoutAxes input, as one copyable JSON line in Diagnostics (to reproduce axis layouts) */
let lastAxesView = "";
let lastInfoAt = 0;
/** the view (viewSig) at the last cursor pick */
let lastPickSig = "";

/** Everything that moves the drawn surface on screen: camera, target, drawn tiles, scales. */
function viewSig(): string {
  return [
    state.camera.azimuth, state.camera.elevation, state.camera.distance,
    state.target.mz, state.target.rt, state.lastDraw.length,
    state.ui.gain, state.ui.clampN, state.ui.mode, state.ui.sy, state.ui.sx, state.ui.sz,
    state.ui.zeroGap,
  ].join(",");
}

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
    uWarp: gl.getUniformLocation(litProgram, "uWarp"),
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
    uWarp: gl.getUniformLocation(program, "uWarp")!,
    picker: new DepthPicker(gl, PICK_WINDOW),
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

/** the host 3D overlay rides every render (user request 2026-12-05): its own 2D
 *  canvas above #gl, drawn through the same projector the annotations use. Null
 *  projector (no file) clears it. */
function drawOverlay(): void {
  drawOverlay3d(document.querySelector<HTMLCanvasElement>("#overlay3d"), makeProjector());
}

/** deps for the annotation overlay draw (O2): reads the live state and references
 *  the hoisted projector / flyTo functions; passed to drawAnnotations(). */
function annotationDeps() {
  return {
    annotations: state.annotations,
    hasFile: state.file !== null,
    residentTiles: state.cache ? state.cache.gridResident + state.cache.exactResident : 0,
    camSig: state.camSig,
    canvas,
    makeProjector,
    makeSurfaceTop,
    // PLAN_EMBED 3.3: a label click is a user choice; the hook is on this call site
    // (not in flyTo), so a host-driven fly (E5 `select`) does not echo back.
    flyTo: (a: Annotation) => {
      embed.hooks?.annotationClicked(a);
      flyTo(a, "label");
    },
    recentPicks,
    recentVersion,
  };
}

function render(): void {
  state.needRender = false;
  if (state.camera.stepZoom()) requestRender(); // keep frames coming while wheel-zoom settles
  if (app.cameraStep?.(performance.now())) requestRender(); // ... and while a drag eases out
  if (flight) {
    flight.step(performance.now()); // secret flight mode: moves the camera each frame
    requestRender();
  }
  app.camLink?.frame(); // PLAN_CAMERA 1.3: linked-camera check (one boolean when unlinked)
  const renderT0 = performance.now();
  const gpu = state.gpu;
  if (!gpu || !canvas) return;
  const dpr = resolutionOf(settings().resolution, touchScreen, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const hh = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== hh) {
    canvas.width = w;
    canvas.height = hh;
  }
  // Cursor pick first, before this frame is queued: its read then waits only for the small
  // pick pass, not for this frame (app/pick.ts). It draws the previous frame's tiles from
  // the current camera. (No pick while flying: the view moves every frame, nobody points.)
  if (state.hover && !flight) {
    const ps = viewSig();
    if (state.pickDirty || ps !== lastPickSig) {
      state.pick = doPick(state.hover.x, state.hover.y);
      state.pickDirty = false;
      lastPickSig = ps;
    }
    // user request 2026-12-05: an embedded copy also reports the hover (gated at
    // 50 ms in the chunk); the pick is this frame's, so data coords and pixels agree
    embed.hooks?.pointerMoved({
      x: state.hover.x,
      y: state.hover.y,
      mz: state.pick?.mz ?? null,
      rt: state.pick?.rt ?? null,
      intensity: state.pick?.intensity ?? null,
    });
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
    drawAnnotations(annotationDeps()); // clears the annotation overlay when there is no file (M3)
    drawOverlay(); // and the host 3D overlay (user request 2026-12-05)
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
  updateMagnify(t, flight !== null); // the magnify lens (app/magnify.ts) sets state.warp for this frame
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
  const corners = groundCorners(state.target, viewMeta, t);
  state.lastGroundCorners = corners;
  gl.useProgram(gpu.program);
  gl.enable(gl.DEPTH_TEST);
  gl.uniformMatrix4fv(gpu.uVP, false, vp);
  gl.uniform4f(gpu.uWarp, state.warp[0], state.warp[1], state.warp[2], state.warp[3]);
  gl.bindVertexArray(gpu.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.vbo);
  // E4 / H4: the plane is the ramp's base colour, shaded by the same code as the tiles
  const base = rampBase();
  const gfill = [base[0] * 255, base[1] * 255, base[2] * 255]; // unlit; used only for the not-yet-built part
  // Draws the 4 vertices currently in the buffer as a lit quad, then restores the flat program.
  const litFill = (ramp?: WebGLTexture): void => {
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
    gl.uniform4f(gpu.litU.uWarp, state.warp[0], state.warp[1], state.warp[2], state.warp[3]);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, ramp ?? state.grid.rampTexture);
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
    const built = new Float32Array(groundQuad(state.target, t, vm.mz_min, vm.mz_max, vm.rt_min, m.rt_max));
    gl.bufferData(gl.ARRAY_BUFFER, built, gl.DYNAMIC_DRAW);
    litFill();
    const ring = new Float32Array([
      ...groundQuad(state.target, t, vm.mz_min, vm.mz_max, m.rt_max, m.rt_max).slice(0, 6), // built far edge (mz_min, mz_max)
      ...groundQuad(state.target, t, vm.mz_min, vm.mz_max, vm.rt_max, vm.rt_max).slice(0, 6),
    ]);
    gl.bufferData(gl.ARRAY_BUFFER, ring, gl.DYNAMIC_DRAW);
    const light = [
      (gfill[0] + bgc[0]) / 2,
      (gfill[1] + bgc[1]) / 2,
      (gfill[2] + bgc[2]) / 2,
    ];
    gl.uniform4f(gpu.uColor, light[0] / 255, light[1] / 255, light[2] / 255, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const frontier = new Float32Array(groundQuad(state.target, t, vm.mz_min, vm.mz_max, m.rt_max, m.rt_max).slice(0, 6));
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
  // the magnify lens's own ground: one strip per MS1 frame in alternating colours, painted
  // over the plane without the depth test (both lie at height 0, so a depth test would
  // flicker); the plane's depth stays for the tiles drawn next
  const strips = lensGround(vm, t);
  if (strips.length > 0) {
    gl.disable(gl.DEPTH_TEST);
    for (const strip of strips) {
      gl.bufferData(gl.ARRAY_BUFFER, strip.quad, gl.DYNAMIC_DRAW);
      litFill(strip.ramp);
    }
    gl.enable(gl.DEPTH_TEST);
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
  lastAxesView = JSON.stringify({
    cam: {
      distance: +state.camera.distance.toPrecision(6),
      azimuth: +state.camera.azimuth.toFixed(5),
      elevation: +state.camera.elevation.toFixed(5),
    },
    target: { mz: +state.target.mz.toFixed(5), rt: +state.target.rt.toFixed(3) },
    view: { mz_min: vm.mz_min, mz_max: vm.mz_max, rt_min: vm.rt_min, rt_max: vm.rt_max },
    stretch: { sx: state.ui.sx, sz: state.ui.sz },
    px: [canvas.clientWidth, canvas.clientHeight],
  });
  const ms2Overlay = ms2Overlays(gl, canvas, vm, t, vp, flight !== null);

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
      detailDistance: renderDistance().detail,
      drawDistance: renderDistance().draw,
      eye: state.camera.eye(),
      maxHeight,
      isResident: (idx) => state.cache!.has(idx),
      prevRefined: state.prevRefined,
      sizes: state.sizes,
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
    drawGrid(state, canvas, viewMeta, vp, t);
    if (canvas) drawMagnify(vp, t, canvas); // the mobility slabs inside the magnify lens
    state.lineDraws = drawWire(state, canvas, viewMeta, vp, t);
  } else state.lineDraws = 0;

  const mobOverlay = mobilityMainOverlay(vm, t, vp, canvas, flight !== null);
  if (ms2Overlay.length > 0 || mobOverlay !== null) {
    if (!state.gridLines) state.gridLines = new GridLinesRenderer(gl);
    for (const o of ms2Overlay) state.gridLines.draw(vp, o.verts, o.rgb, o.alpha, false);
    if (mobOverlay !== null) state.gridLines.draw(vp, mobOverlay.verts, mobOverlay.rgb, mobOverlay.alpha, false);
    gl.enable(gl.DEPTH_TEST);
  }
  flight?.draw(vp);

  const sig = viewSig();
  const viewChanged = sig !== state.camSig;
  state.camSig = sig;
  if (viewChanged) embed.hooks?.viewChanged(); // PLAN_EMBED 3.3 (the chunk throttles it)
  if (app.orientMarker && settings().showOrientation) {
    app.orientMarker.draw(state.camera.azimuth, state.camera.elevation, inkColor(settings().background));
  }
  // camera moves are persisted per file (S12 step 4); not while flying (the view is restored on exit)
  if (viewChanged && !flight) scheduleSave();
  // F3: information panel tracks file / cursor / view / diagnostics (4 times a second while flying)
  if (!flight || renderT0 - lastInfoAt > 250) {
    lastInfoAt = renderT0;
    app.infoRefresh?.();
  }

  updateMarker(vp);

  const axesEl = document.querySelector<HTMLDivElement>("#axes");
  if (axesEl && !flight) {
    const shownBase: AxesLayout = settings().showAxisNumbers
      ? layout
      : { mzLines: layout.mzLines, rtLines: layout.rtLines, labels: [], titles: [] };
    // the time numbers are not placed through the magnify lens yet: hidden while it is open
    const shown: AxesLayout = magnifyActive()
      ? { ...shownBase, labels: shownBase.labels.filter((l) => l.axis !== "rt") }
      : shownBase;
    renderAxesDom(axesEl, shown);
  }

  // M3: labels ride every render that the axes overlay rides; not placed through the
  // magnify lens yet, so hidden while it is open
  drawAnnotations(magnifyActive() ? { ...annotationDeps(), annotations: null } : annotationDeps());
  drawOverlay(); // the host 3D overlay rides the same renders (user request 2026-12-05)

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
  renderMobility();
  // keep frames coming while anything is still loading
  if (state.loader && (state.loader.inFlight > 0 || state.loader.pending > 0)) requestRender();
}

const opener = createOpener({ initGpu, freedGpu, installTile, cameraHooks });
const { buildUi, showFile, openBlob, openStored, closeFile, startUrlBuild, updateLanding } = opener;

const annPanel = createAnnotationPanel();

/* ---------- F2: application menus (PLAN_FINISH D4) ---------- */


const pluginUi = createPlugins({
  fileInput,
  buildUi,
  openBlob,
  rewireMenus: () => wireMenus(menuActions),
});

const menuActions: MenuActions = {
  openFilePicker: () => fileInput?.click(),
  openAnnotationPicker: () => annInput?.click(),
  openUrl: (abs) => void showFile(new HttpRangeSource(abs), abs, null).then(() => loadCompanionFromUrl(abs, abs)),
  openStored,
  closeFile,
  resetView,
  scheduleSave,
  applyMs2Pane,
  annotationPanelRefresh,
  removeStoredCompanions,
  buildUi,
  annPanel,
  plugins: () => pluginUi.list(),
  pluginItems: () => pluginUi.items(),
  camLinkEl,
};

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
    onClick: (px: number, py: number, shift: boolean) => {
      // PLAN_EMBED 3.3: an embedded copy also reports the point under the click
      // (the pick runs only when a host is listening; standalone is unchanged).
      if (embed.hooks !== null) {
        const r = doPick(px, py);
        if (r !== null) embed.hooks.pointPicked(r);
      }
      void pickSpectrumAt(px, py, shift);
    },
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
    adjustMagnify: (dir: number) => adjustMagnify(dir),
    timeStretch: () => magnifyStretch(),
  };
}

function wireUi(): void {
  // PLAN_EMBED 3.2: an embedded copy opens nothing by hand, so none of this is wired.
  // The check is on the hook seam itself (install() ran before wireUi()).
  if (embed.hooks === null) {
    fileInput?.addEventListener("change", () => {
      const f = fileInput.files?.[0];
      if (f) pluginUi.acceptFile(f);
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
      pluginUi.acceptFile(f);
    });
  }
  // F2: Ctrl+O opens the file picker (skip while typing in a field). One listener for
  // all keys so the field guard and the order of checks below are exactly as before.
  window.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    const embedded = embed.hooks !== null; // PLAN_EMBED 3.2: no picker, no flight words
    if (!embedded && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
      e.preventDefault();
      fileInput?.click();
    }
    if (!embedded && e.key.length === 1) {
      secretKeys = (secretKeys + e.key.toLowerCase()).slice(-32);
      if (secretKeys.endsWith("flyby")) startFlight();
      pluginUi.checkUnlockWords(secretKeys);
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
    } else if (!embedded && !flight && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === "i") {
      toggleMobilityView();
    } else if (!embedded && !flight && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === "m") {
      toggleMagnify();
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
      embed.hooks?.pointerMoved(null); // user request 2026-12-05: the hover highlight clears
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

/** PLAN_EMBED: what the embed chunk gets from here (EmbedDeps, 3.3): the host's `open`
 * opens silently so the reason reaches the `reply` (3.5), never a banner. */
/** PLAN_EMBED 3.8: aim/fit a pose from the host. The eased branch mirrors flyTo (set
 * the wheel target and let stepZoom ease it); the instant branch is applyCamPose. The
 * target is clamped into the file like every other move. */
function navTo(p: Pose, animate: boolean): void {
  const vm = viewMeta();
  const t = makeTransform(vm, state.ui.sx, state.ui.sz);
  const c = clampTarget(p.mz, p.rt, vm);
  state.target = { mz: c.mz, rt: c.rt };
  const world = p.dMz * t.kx * t.sx;
  state.camera.setAzimuth(p.az);
  state.camera.setElevation(p.el);
  if (animate) {
    state.camera.distanceTarget = Math.max(MIN_DISTANCE, Math.min(world, MAX_DISTANCE));
  } else {
    state.camera.setDistance(world); // setDistance clamps to [MIN, MAX]
  }
  requestRender();
}

function embedDeps(): EmbedDeps {
  return {
    showFile: (source, label, silent) => showFile(source, label, null, { silent }),
    closeFile,
    requestRender,
    resetView,
    camPose,
    navTo,
    setMs2Pane: (open) => {
      saveSettings({ ...settings(), ms2Pane: open }); // the embed key (3.2)
      applyMs2Pane();
    },
    setAnnotationPanel: (open) => {
      if (open) annPanel.open();
      else annPanel.close();
    },
    // PLAN_EMBED 3.7: the housekeeping the file loader does when a new set lands
    annotationsReplaced: () => {
      state.fragActive = null; // 3.11: a peptide of the previous set must not label the next
      clearRecentPicks(); // recent picks identify rows of the set they came from
      app.infoRefresh?.();
      annotationPanelRefresh();
      refreshMs2Pane(); // (3.6/3.7) a spectrum may now carry an identification and labels
    },
    // PLAN_EMBED 3.5 `select`: identical to a label click minus the echo (3.3)
    selectAnnotation: (a) => flyTo(a),
    // PLAN_EMBED 3.5 `selectSpectrum`: as today's selectAnnotationSpectrum, by row or ID
    selectSpectrum: async (sel) => {
      const row = "row" in sel ? (ms2HasRow(sel.row) ? sel.row : null) : ms2RowForNativeId(sel.nativeId);
      if (row === null) return null;
      void selectAnnotationSpectrum(row);
      return row;
    },
    // PLAN_EMBED 3.5 `settings`: the same save path as the menu items, under the
    // embed key; the panel reflects the label cap and the merge checkbox
    applyEmbedSettings: (partial: Partial<AppSettings>) => {
      saveSettings({ ...settings(), ...partial });
      annotationPanelRefresh();
      requestRender();
    },
    // user request 2026-12-05 `overlay3d`: the host's 3D chunk, drawn as received
    refreshMs2Pane: () => refreshMs2Pane(),
    applyOverlay: (lines) => {
      setOverlay(lines);
      requestRender();
    },
    // PLAN_EMBED 3.5 `show`: the same shown-flag path as the panel's Show / Show-only
    showAnnotations: (anns, only) => {
      const rec = state.annotations;
      if (rec === null) return 0;
      const indexOf = new Map(rec.set.list.map((a, i) => [a, i]));
      const entries = anns.map((a) => indexOf.get(a)).filter((i): i is number => i !== undefined);
      if (entries.length === 0) return 0;
      const merge = settings().mergeIdents;
      if (only) showOnly(rec.set, entries, merge);
      else setShown(rec.set, entries, merge, true);
      invalidateAnnotations();
      annotationPanelRefresh();
      requestRender();
      return entries.length;
    },
  };
}

async function boot(): Promise<void> {
  const params = new URL(window.location.href).searchParams;
  // PLAN_EMBED 3.1: the embed chunk is fetched only with the URL switch (the flight
  // mode is the precedent). install() runs before loadSettings() so embedded mode
  // reads its own settings key (3.2).
  const embedMod = params.get("embed") === "1" ? await import("./embed/index.ts") : null;
  embedMod?.install();
  TileLoader.onWorkerError = (m) => showBanner(m);
  void loadServerConfig(); // K6: fetch server.json up front so menus/links are ready
  loadSettings();
  applyTheme();
  attachMs2Pane();
  attachMobilityView();
  // the re-pick drop-down for IDs picked in the fragment pane (the picks themselves
  // draw as annotations, fed to drawAnnotations() through recentPicks/recentVersion)
  attachRecentPicks({ onPick: (a) => flyTo(a, "recent") });
  subscribe(() => {
    applyTheme();
    applyPanelVisibility();
    if (app.orientMarker) {
      app.orientMarker.el.hidden = !settings().showOrientation;
      app.orientMarker.draw(state.camera.azimuth, state.camera.elevation, inkColor(settings().background));
    }
    requestRender();
  });
  const stageEl = document.querySelector<HTMLElement>("#stage");
  if (stageEl) {
    app.orientMarker = createOrientationMarker();
    app.orientMarker.el.hidden = !settings().showOrientation;
    app.orientMarker.draw(state.camera.azimuth, state.camera.elevation, inkColor(settings().background));
    stageEl.append(app.orientMarker.el);
  }
  const infoEl = document.querySelector<HTMLElement>("#infopanel");
  if (infoEl) {
    app.infoRefresh = buildInfoPanel(infoEl, {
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
      onClose: () => setting("showInfoPanel")(false),
    });
  }
  applyPanelVisibility();
  if (embedMod === null) {
    // PLAN_EMBED 3.2: linked cameras and input plugins are standalone-only features
    initCamLink(); // PLAN_CAMERA: open the BroadcastChannel at boot (1.5)
    void pluginUi.load(); // input plugins: one manifest fetch at boot
  }
  wireMenus(menuActions, embedMod !== null); // PLAN_EMBED 3.2: trimmed bar when embedded
  wireUi();
  updateLanding();
  app.infoRefresh?.();
  requestRender();
  if (embedMod !== null) {
    // PLAN_EMBED: the host drives the page from here; ?url= / ?file= are not read,
    // embedded mode opens nothing on its own (3.2)
    embedMod.start(embedDeps(), params);
    return;
  }
  const url = params.get("url");
  const fileParam = params.get("file");
  if (url) {
    // resolve against the page, not the (bundled) worker location, so relative
    // ?url= paths and ?url=http://host/file both work from any sub-directory (S14)
    const abs = new URL(url, window.location.href).href;
    app.openedFromLink = true;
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
      if (!app.serverCfg) {
        showBanner("This copy of the viewer has no server files.");
        return;
      }
      const readUrl = serverReadUrl(app.serverCfg, window.location.href, fileParam);
      if (readUrl === null) {
        showBanner(`Bad file name: ${fileParam}`);
        return;
      }
      app.openedFromLink = true;
      void showFile(new HttpRangeSource(readUrl), fileParam).then(() => {
        const ann = params.get("ann");
        if (ann) return loadAnnotationUrlParam(ann);
        return loadCompanionFromUrl(readUrl, fileParam);
      });
    });
  }
}

/** M2: ?url=x.lcms&ann=x.mzid opens the annotations after the .lcms file has opened. */


void boot();

installTestHooks({
  camPose,
  saveCopy: () => buildUi.saveCopy(),
  axesLayout: () => lastAxesLayout,
});
installMs2TestHooks();
installMobilityTestHooks();
installMagnifyTestHooks();
