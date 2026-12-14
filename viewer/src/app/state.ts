// Shared viewer state: the one place for state that several parts of the app read or
// write (the open file, camera, renderers, settings of the current view), plus the two
// services every part uses (requestRender, showBanner).
// This module is a leaf: it imports no app/ module and runs no boot code, so any app/
// module may import it without creating an import cycle (PLAN_ORGANIZE O3-0).
// State used by only one area lives in that area's module, not here.
import { OrbitCamera } from "../camera/OrbitCamera.ts";
import type { CameraLink } from "../camera/link.ts";
import type { LcmsFile } from "../format/open.ts";
import type { PinSource } from "../io/ByteSource.ts";
import type { Ms2BlockFetcher } from "../io/ms2Fetch.ts";
import type { PickResult } from "../pick/nearest.ts";
import type { Meta } from "../format/meta.ts";
import type { ExactRenderer } from "../render/ExactRenderer.ts";
import type { GridRenderer } from "../render/GridRenderer.ts";
import type { GridLinesRenderer } from "../render/gridlines.ts";
import type { DepthPicker } from "../render/depthPick.ts";
import { LIGHTING_CONFIG } from "../render/shaders.ts";
import { renderDistanceOf, settings } from "../ui/settings.ts";
import type { ServerConfig } from "../server/link.ts";
import type { TileCache } from "../tiles/Cache.ts";
import type { TileLoader } from "../tiles/Loader.ts";
import { SizeCache, type DrawItem } from "../tiles/Selector.ts";
import type { AnnotationSet } from "../annotations/selection.ts";
import type { Annotation } from "../annotations/parse.ts";
import type { FragIonStore, FragTolerance } from "../annotations/fragments.ts";
import type { createOrientationMarker } from "../ui/orientation.ts";
import type { EmbedHooks } from "../embed/hooks.ts";

export interface GpuResources {
  picker: DepthPicker; // depth-pick pass target (render/depthPick.ts)
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  litProgram: WebGLProgram;
  litU: Record<"uVP" | "uRamp" | "uLightPos" | "uEyePos" | "uLightGain" | "uFlatLighting" | "uWarp", WebGLUniformLocation | null>;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  uVP: WebGLUniformLocation;
  uColor: WebGLUniformLocation;
  uWarp: WebGLUniformLocation;
}

export const state = {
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
  lastPickMs: 0, // time of the last cursor pick (depth pick pass + read + nearest)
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
  /** magnify lens of the main view (shaders.ts WARP_FN; mode 1 = the summed tiles leave the
   * window), set each frame by app/magnify.ts; M = 1 is off */
  warp: [0, 0, 1, 0] as [number, number, number, number],
  ms2Avail: false, // V3: the open file has an M2IX with stored peaks
  mobilityAvail: false, // PLAN_MOBILITY: the open file has MOBX/MOIM on a URL/Blob source
  ms2Sel: [] as number[], // V4: selected MS2 index rows
  // (3.11) DIA: the identification the user chose to label the shown spectrum
  // (clicked annotation label, or peptide list entry); null = no labels
  fragActive: null as null | { ann: Annotation; how: "label" | "list" | "recent" },
  frame: 0,
  lastDraw: [] as number[],
  prevRefined: new Set<number>(),
  sizes: new SizeCache(),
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
    fragTolerance: FragTolerance | null; // (3.4) the value the identification file was searched with
    fragIons: FragIonStore | null; // (R7, 3.8) ions stored by the file; rows carry ionStart/ionCount
  },
  // F12/D5: an in-browser build being viewed while it is written
  build: null as null | {
    worker: Worker;
    name: string;
    portSource: PinSource;
    bytesConsumed: number;
    sourceSize: number;
  },
};

/** app-wide handles that are set once something exists (null until then) */
export const app = {
  /** advances the eased camera movement (camera/input.ts); true while still moving */
  cameraStep: null as ((nowMs: number) => boolean) | null,
  infoRefresh: null as (() => void) | null,
  orientMarker: null as ReturnType<typeof createOrientationMarker> | null,
  // PLAN_CAMERA: linked cameras across viewer windows; null when this browser has
  // no BroadcastChannel (the menu item is then disabled, 1.5).
  camLink: null as CameraLink | null,
  // K6: server.json tells us a server bundle sits next to the viewer; null = none.
  serverCfg: null as ServerConfig | null,
  serverCfgPromise: null as Promise<void> | null,
  // K6.3: the file was opened via ?url= or ?file=, so the address links to it.
  openedFromLink: false,
  // MS2 view 1.2: the block fetcher for the currently open file (tile worker
  // "ms2block" messages; null keeps the main-thread fallback in open.ts).
  ms2Fetcher: null as Ms2BlockFetcher | null,
};

/**
 * PLAN_EMBED 3.3: the embed seam. The hooks are set only by the embed chunk (loaded
 * solely with ?embed=1). Null in standalone: the one-line `embed.hooks?.x()` call sites
 * no-op, and the boot guards keyed on `embed.hooks !== null` keep the old behaviour.
 */
export const embed = { hooks: null as EmbedHooks | null };

let renderFn: (() => void) | null = null;

/** main.ts registers its frame function once, before anything asks for a frame */
export function setRenderFn(fn: () => void): void {
  renderFn = fn;
}

export function requestRender(): void {
  if (state.needRender) return;
  if (!renderFn) throw new Error("requestRender before setRenderFn");
  state.needRender = true;
  requestAnimationFrame(renderFn);
}

/** the 3D view canvas (#gl) */
export const canvas = document.querySelector<HTMLCanvasElement>("#gl");

export const bannerEl = document.querySelector<HTMLDivElement>("#banner");
const bannerText = document.querySelector<HTMLSpanElement>("#banner-text");

export function showBanner(message: string): void {
  if (!bannerEl || !bannerText) return;
  bannerText.textContent = message;
  bannerEl.title = message;
  bannerEl.hidden = false;
}

/**
 * F12: while a build is in progress the ground, axes and target clamp use the
 * estimated full extent: the built part is [rt_min, rt_max] and the estimate
 * extrapolates by bytes consumed (D5 provisional key).
 */
export function viewMeta(): Meta {
  const m = state.file!.meta;
  if (!state.file!.provisional) return m;
  const consumed = state.file!.provisional.bytes_consumed;
  const total = state.file!.provisional.source_size_bytes || m.source.size_bytes;
  if (consumed <= 0) return m;
  const est = m.rt_min + (m.rt_max - m.rt_min) * (total / consumed);
  return { ...m, rt_max: Math.max(est, m.rt_max) };
}

/** touch screens: phones and tablets (render distance "Automatic") */
export const touchScreen = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
export function renderDistance(): { detail: number; draw: number } {
  return renderDistanceOf(settings().renderDistance, touchScreen);
}
