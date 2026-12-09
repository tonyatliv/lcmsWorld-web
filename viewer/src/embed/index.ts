// PLAN_EMBED: the embed chunk. main.ts imports this module only when the page URL has
// embed=1 (3.1), calls install() before the rest of boot and start() at the end of it.
// Everything embedded mode changes about the page or the protocol lives here; the
// standalone code only carries the hook points of 3.3.
import { BUILD_COMMIT } from "../buildInfo.ts";
import { canvas, embed, requestRender, showBanner, state, viewMeta } from "../app/state.ts";
import { setting, useSettingsKey, type AppSettings } from "../ui/settings.ts";
import { setViewStoreEnabled } from "../ui/store.ts";
import { HttpRangeSource, type ByteSource } from "../io/ByteSource.ts";
import { TileLoader } from "../tiles/Loader.ts";
import { makeTransform } from "../coords.ts";
import { fitRegion, visibleGroundRect, type Region } from "../camera/fit.ts";
import type { Pose } from "../camera/link.ts";
import { placeBySpectrum } from "../annotations/place.ts";
import { makeAnnotationSet } from "../annotations/selection.ts";
import { invalidateAnnotations } from "../annotations/draw.ts";
import type { Annotation } from "../annotations/parse.ts";
import { HOST_TYPES, makeProtocol, OK, errResult, type ExecResult, type HostMsg, type HostType } from "./protocol.ts";
import { chooseTransport, makeTransport } from "./transport.ts";
import { annotationForId, bindAnnotation, clearBoundAnnotations, idForAnnotation } from "./hostids.ts";
import { hostItemToAnnotation, parseHostIons, sameAnnotation } from "./hostAnn.ts";
import { parseOverlayLines, type OverlayLine } from "../overlay/overlay.ts";
import type { PointerMoved } from "./hooks.ts";

/** settings key of embedded mode: an embedded copy on the same origin must never
 * touch the standalone settings (3.2) */
export const EMBED_SETTINGS_KEY = "lcmsworld.embed.settings";

/** what embedded mode needs from main.ts (the FlightHooks pattern: main.ts is never
 * imported by a chunk) */
export interface EmbedDeps {
  /** open an .lcms; with `silent` it rejects with the reason instead of a banner */
  showFile(source: ByteSource, label: string, silent: true): Promise<void>;
  closeFile(): void;
  requestRender(): void;
  resetView(): void;
  camPose(): Pose | null;
  /** aim/fit a pose (3.8): eased move when animate, instant otherwise (like flyTo) */
  navTo(p: Pose, animate: boolean): void;
  /** the panel start states of 3.2 (`config`): shown iff open */
  setMs2Pane(open: boolean): void;
  setAnnotationPanel(open: boolean): void;
  /** `select` (3.5): exactly what clicking the label does - flyTo, MS2 selection, DIA
   * labelling - without echoing annotationClicked back (the hooks sit on the call
   * sites of 3.3, so calling flyTo here stays silent by construction) */
  selectAnnotation(a: Annotation): void;
  /** `show` (3.5): set the shown flags of these annotations (merge rules of the
   * panel); `only` hides everything else; returns how many of them are in the set */
  showAnnotations(anns: Annotation[], only: boolean): number;
  /** a new annotation set took effect: drop the fragment state of the old one and
   * refresh the pane, the info panel and the Annotations panel (what the file loader
   * of app/annotations.ts does at the same point; in main.ts so the chunk does not
   * pull the app UI modules into its import graph) */
  annotationsReplaced(): void;
  /** `selectSpectrum` (3.5): select by M2IX row or by native ID; the row chosen,
   * null when neither names a spectrum of the open file */
  selectSpectrum(sel: { row: number } | { nativeId: string }): Promise<number | null>;
  /** `settings` (3.5): apply an allow-listed partial and save it under the embed key */
  applyEmbedSettings(partial: Partial<AppSettings>): void;
  /** `overlay3d` (user request 2026-12-05): replace the host 3D overlay (empty
   * lines clears it); drawn as received on the 2D overlay canvas, never tiled */
  applyOverlay(lines: OverlayLine[]): void;
  /** `ions` (user request 2026-12-09): repaint the MS2 pane after an identification's
   * host ions changed */
  refreshMs2Pane(): void;
}

/** the message types this build answers (capabilities of `ready`, 3.6) */
const SUPPORTED: readonly HostType[] = [
  "config",
  "open",
  "close",
  "goto",
  "region",
  "reset",
  "getView",
  "annotations",
  "select",
  "show",
  "selectSpectrum",
  "settings",
  "overlay3d",
  "ions",
];

let deps: EmbedDeps | null = null;
const cfg = { menus: "view" as "view" | "none", viewEvents: false, allowCrossOrigin: false };

/** the valid host items of 3.7 with their annIds, as given before placement (the
 * placement pass may copy them); the `annotations` list always replaces or extends
 * this, and the Annotation<->annId map in hostids.ts is rebuilt from it */
let hostPairs: { ann: Annotation; annId: string }[] = [];
/** `config.annotationPanel` remembered (3.2): opening the panel before any
 * annotations exist is a no-op, so a true value is applied again when they arrive */
let panelWanted: boolean | null = null;

/** replaced by the transport in start(); until then (or when the transport refused)
 * messages are logged to the console so a developer sees the conversation */
let send: (msg: Record<string, unknown>) => void = (msg) => {
  console.log(`lcms-embed: ${JSON.stringify(msg)}`);
};

/** install() runs before loadSettings() and before anything wires the page. */
export function install(): void {
  embed.hooks = {
    annotationClicked: (a) => {
      const annId = idForAnnotation(a);
      if (annId !== null) send({ v: 1, type: "annotationClicked", annId });
    },
    pointPicked: (p) => send({ v: 1, type: "pointPicked", mz: p.mz, rt: p.rt, intensity: p.intensity }),
    spectrumSelected: (rows, nativeIds) => send({ v: 1, type: "spectrumSelected", rows, nativeIds }),
    pointerMoved: (p) => queuePointer(p),
    viewChanged: () => queueViewEvent(),
  };
  useSettingsKey(EMBED_SETTINGS_KEY);
  setViewStoreEnabled(false);
}

// ---------------------------------------------------------------- viewChanged

const VIEW_EVENT_MS = 250;
let lastViewSent = 0;
let viewTrailer: ReturnType<typeof setTimeout> | null = null;

/** the current view (3.6): the visible ground rectangle (clamped to the file) plus the
 * Pose. Null when no file is open, so a host never reads a rectangle around nothing. */
function viewPayload(): Record<string, unknown> | null {
  const pose = deps?.camPose() ?? null;
  if (pose === null) return null;
  const rect = visibleGroundRect(viewMeta(), pose, canvas?.clientWidth || 1, canvas?.clientHeight || 1, state.ui.sx, state.ui.sz);
  return { ...rect, pose };
}

function sendView(): void {
  const view = viewPayload();
  if (view === null) return; // no file: nothing to report (3.6)
  send({ v: 1, type: "viewChanged", view });
}

/** at most every 250 ms, plus once after movement stops (3.6) */
function queueViewEvent(): void {
  if (!cfg.viewEvents) return;
  // the trailer re-checks the gate when it fires: an immediate send may have gone out
  // after it was scheduled, and it must not then send a second view under the period.
  // The trailer never re-arms itself; an idle page then sends nothing.
  const fire = (): void => {
    viewTrailer = null;
    const since = performance.now() - lastViewSent;
    if (since >= VIEW_EVENT_MS) {
      lastViewSent = performance.now();
      sendView();
    } else {
      viewTrailer = setTimeout(fire, VIEW_EVENT_MS - since);
    }
  };
  const arm = (): void => {
    if (viewTrailer === null) viewTrailer = setTimeout(fire, VIEW_EVENT_MS);
  };
  const since = performance.now() - lastViewSent;
  if (since >= VIEW_EVENT_MS) {
    lastViewSent = performance.now();
    sendView();
    arm(); // after the last movement an immediate send still leaves a trailer: "once after" (3.6)
    return;
  }
  arm();
}

// ---------------------------------------------------------------- pointerMoved

const POINTER_MS = 50; // hover is cursor tracking: faster than the view summary's 250 ms
let lastPointerSent = 0;
let pointerTrailer: ReturnType<typeof setTimeout> | null = null;
/** the newest position, so the trailer sends where the pointer actually stopped
 * (a captured argument would send a stale one) */
let pendingPointer: PointerMoved | null = null;

function sendPointer(p: PointerMoved | null): void {
  if (p === null) send({ v: 1, type: "pointerMoved", x: null, y: null, mz: null, rt: null, intensity: null });
  else send({ v: 1, type: "pointerMoved", x: p.x, y: p.y, mz: p.mz, rt: p.rt, intensity: p.intensity });
}

function firePointer(): void {
  pointerTrailer = null;
  const since = performance.now() - lastPointerSent;
  if (since >= POINTER_MS) {
    lastPointerSent = performance.now();
    sendPointer(pendingPointer);
  } else {
    pointerTrailer = setTimeout(firePointer, POINTER_MS - since);
  }
}

/** at most every 50 ms, plus once after the pointer stops (the viewChanged pattern).
 * A leave (null) goes out at once and cancels a pending trailer: the highlight must
 * clear when the pointer does, whatever the gate. */
function queuePointer(p: PointerMoved | null): void {
  if (p === null) {
    if (pointerTrailer !== null) {
      clearTimeout(pointerTrailer);
      pointerTrailer = null;
    }
    pendingPointer = null;
    lastPointerSent = performance.now();
    sendPointer(null);
    return;
  }
  // render() reports the hover every frame (tile loads, zoom easing); only a change
  // of position or pick is news to the host
  const last = pendingPointer;
  if (last !== null && last.x === p.x && last.y === p.y && last.mz === p.mz && last.rt === p.rt && last.intensity === p.intensity)
    return;
  pendingPointer = p;
  const since = performance.now() - lastPointerSent;
  if (since >= POINTER_MS) {
    lastPointerSent = performance.now();
    sendPointer(p);
    if (pointerTrailer === null) pointerTrailer = setTimeout(firePointer, POINTER_MS);
    return;
  }
  if (pointerTrailer === null) pointerTrailer = setTimeout(firePointer, POINTER_MS - since);
}

// ----------------------------------------------------------------- executors

function applyConfig(m: HostMsg): ExecResult {
  // only the fields present in the message change (config may be sent at any time)
  if (m.menus === "view" || m.menus === "none") {
    cfg.menus = m.menus;
    // the bar is already the trimmed embedded one (wireMenus); "none" hides it wholly.
    // inline display, not [hidden]: .menubar's `display:flex` outranks the [hidden]
    // attribute's UA rule, so `hidden` alone would not hide it.
    const bar = document.querySelector<HTMLElement>("#menubar");
    if (bar !== null) bar.style.display = m.menus === "none" ? "none" : "";
  }
  if (typeof m.viewEvents === "boolean") cfg.viewEvents = m.viewEvents;
  if (typeof m.allowCrossOrigin === "boolean") cfg.allowCrossOrigin = m.allowCrossOrigin;
  if (typeof m.infoPanel === "boolean") setting("showInfoPanel")(m.infoPanel); // persists under the embed key
  if (typeof m.ms2Pane === "boolean") deps?.setMs2Pane(m.ms2Pane);
  if (typeof m.annotationPanel === "boolean") {
    panelWanted = m.annotationPanel;
    deps?.setAnnotationPanel(m.annotationPanel);
  }
  return OK;
}

/** resolve once every root tile of the open file has been drawn (the `open` reply, 3.5) */
function waitForRootTiles(): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const tick = (): void => {
      const f = state.file;
      if (f === null) {
        reject(new Error("the file was closed while it was opening"));
        return;
      }
      const drawn = new Set(state.lastDraw);
      let missing = false;
      for (let i = 0; i < f.tidx.rootCount; i++) {
        if (!drawn.has(i)) {
          missing = true;
          break;
        }
      }
      if (!missing) {
        requestAnimationFrame(() => resolve()); // let the host's next frame see it drawn
        return;
      }
      if (performance.now() - t0 > 30_000) {
        reject(new Error("the first tiles never arrived"));
        return;
      }
      requestRender();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function doOpen(m: HostMsg): Promise<ExecResult> {
  const abs = new URL(String(m.url), window.location.href).href;
  if (!cfg.allowCrossOrigin && new URL(abs).origin !== window.location.origin) {
    return errResult("open.url must be same-origin with the viewer page (config.allowCrossOrigin allows others)");
  }
  const d = deps;
  if (d === null) return errResult("the viewer is not finished starting");
  d.closeFile();
  clearBoundAnnotations();
  hostPairs = [];
  try {
    await d.showFile(new HttpRangeSource(abs), String(m.label), true);
  } catch (e) {
    return errResult(e instanceof Error ? e.message : String(e));
  }
  const meta = state.file?.meta;
  if (!meta || state.label !== String(m.label)) return errResult("the file did not open");
  await waitForRootTiles();
  return {
    ok: true,
    extra: {
      meta: {
        mzMin: meta.mz_min,
        mzMax: meta.mz_max,
        rtMin: meta.rt_min,
        rtMax: meta.rt_max,
        ms1Scans: meta.scan_count,
        ms2: meta.ms2 ? { spectra: meta.ms2.spectra, acquisition: meta.ms2.acquisition } : null,
      },
    },
  };
}

function doClose(): ExecResult {
  deps?.closeFile();
  clearBoundAnnotations();
  hostPairs = [];
  return OK;
}

function doGetView(): ExecResult {
  return { ok: true, extra: { view: viewPayload() } };
}

/** fit a data rectangle on screen at the current angles (3.8) */
function fitAndGo(region: Region, animate: boolean): ExecResult {
  if (state.file === null) return errResult("no file is open");
  const pose = fitRegion(
    viewMeta(),
    region,
    canvas?.clientWidth || 1,
    canvas?.clientHeight || 1,
    state.camera.azimuth,
    state.camera.elevation,
    state.ui.sx,
    state.ui.sz,
  );
  deps?.navTo(pose, animate);
  return OK;
}

function doGoto(m: HostMsg): ExecResult {
  if (state.file === null) return errResult("no file is open");
  const animate = m.animate !== false; // 3.5: animate defaults true
  const mz = Number(m.mz);
  const rt = Number(m.rt);
  if (m.mzSpan === undefined && m.rtSpan === undefined) {
    // no spans: aim at the point, keeping the current distance unless it is larger
    // than 0.15 (the flyTo zoom-in rule, 3.8)
    const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
    const dMz = Math.min(state.camera.distance, 0.15) / (t.kx * t.sx);
    deps?.navTo({ mz, rt, az: state.camera.azimuth, el: state.camera.elevation, dMz }, animate);
    return OK;
  }
  const mzSpan = Number(m.mzSpan ?? 0);
  const rtSpan = Number(m.rtSpan ?? 0);
  return fitAndGo(
    { mzMin: mz - mzSpan / 2, mzMax: mz + mzSpan / 2, rtMin: rt - rtSpan / 2, rtMax: rt + rtSpan / 2 },
    animate,
  );
}

function doRegion(m: HostMsg): ExecResult {
  return fitAndGo(
    { mzMin: Number(m.mzMin), mzMax: Number(m.mzMax), rtMin: Number(m.rtMin), rtMax: Number(m.rtMax) },
    m.animate !== false,
  );
}

function doReset(): ExecResult {
  if (state.file === null) return errResult("no file is open");
  deps?.resetView();
  return OK;
}

// --------------------------------------------------------------- host annotations

/** a macrotask boundary: every loop over the (up to 200,000) items yields so the
 * page keeps drawing and answering input (E5: no main-thread task over 200 ms) */
const yieldUI = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** work between yields; 200k items stay in the tens of ms per block */
const HOST_CHUNK = 5000;

/** `annotations` (3.7): items become ordinary Annotations and take today's path -
 * validate, place by spectrum ID, range-filter, sort into an AnnotationSet. Bad items
 * are skipped and counted; the reply names the first five reasons. */
async function doAnnotations(m: HostMsg): Promise<ExecResult> {
  if (state.file === null) return errResult("no file is open");
  const file = state.file;
  const items = m.items as Record<string, unknown>[];
  const seen = new Set<string>();
  const reasons = new Map<string, number>();
  const fresh: { ann: Annotation; annId: string }[] = [];
  let skipped = 0;
  for (let i = 0; i < items.length; i++) {
    const r = hostItemToAnnotation(items[i], seen);
    if ("ann" in r) fresh.push(r);
    else {
      skipped++;
      reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
    }
    if (i % HOST_CHUNK === HOST_CHUNK - 1) await yieldUI();
  }
  if (state.file !== file) return errResult("the file was closed while the annotations were loading");
  const pairs = m.replace === false ? hostPairs.concat(fresh) : fresh;
  hostPairs = pairs;
  // placement by spectrum ID (3.6 of PLAN_FRAGMENTS), in slices; host items carry no
  // SpectraData, so the run-group rule never fires and slices are exact
  let placed: Annotation[] = [];
  if (pairs.some((p) => p.ann.spectrumId !== undefined)) {
    const ids = await file.ids();
    const ms2d = await file.ms2();
    const ctx = { sourceName: file.meta.source.name, ids, ms2: ms2d?.index ?? null, scans: file.scans };
    for (let i = 0; i < pairs.length; i += HOST_CHUNK) {
      if (state.file !== file) return errResult("the file was closed while the annotations were loading");
      const res = placeBySpectrum(pairs.slice(i, i + HOST_CHUNK).map((p) => p.ann), ctx);
      placed = placed.concat(res.placed);
      await yieldUI();
    }
  } else {
    placed = pairs.map((p) => p.ann);
  }
  const mt = file.meta;
  const insideList = placed.filter(
    (a) => Number.isFinite(a.mz) && Number.isFinite(a.rt) && a.mz >= mt.mz_min && a.mz <= mt.mz_max && a.rt >= mt.rt_min && a.rt <= mt.rt_max,
  );
  const outside = placed.length - insideList.length;
  const set = makeAnnotationSet(insideList);
  // the annId binding: placed preserves the pairs order and either keeps the object
  // or returns a spread copy, so a shared walk over both lists rebuilds it exactly
  clearBoundAnnotations();
  const inSet = new Set(insideList);
  let pp = 0;
  for (const x of placed) {
    while (pp < pairs.length) {
      const p = pairs[pp];
      pp++;
      if (p.ann === x || sameAnnotation(p.ann, x)) {
        if (inSet.has(x)) bindAnnotation(x, p.annId);
        break;
      }
    }
  }
  invalidateAnnotations();
  const tol = m.tolerance as { unit: "ppm" | "da"; value: number } | undefined;
  state.annotations = {
    name: "host",
    format: "host",
    rtUnit: "seconds",
    skipped,
    outside,
    set,
    filter: "",
    fragTolerance: tol === undefined ? null : { unit: tol.unit, value: tol.value }, // the pane's ion window (3.4)
    fragIons: null,
  };
  if (panelWanted === true) deps?.setAnnotationPanel(true); // the start state, now that there is data (3.2)
  deps?.annotationsReplaced(); // drop the old set's fragment state, refresh pane and panels
  deps?.requestRender();
  return {
    ok: true,
    extra: {
      loaded: insideList.length,
      skipped,
      outside,
      reasons: [...reasons.entries()]
        .slice(0, 5)
        .map(([reason, count]) => `${reason} (${count})`),
    },
  };
}

/** `select` (3.5): as clicking that identification's label, silently (3.3) */
function doSelect(m: HostMsg): ExecResult {
  const a = annotationForId(String(m.annId));
  if (a === null) return errResult(`no host annotation with annId "${String(m.annId)}"`);
  deps?.selectAnnotation(a);
  return OK;
}

/** `show` (3.5): the shown flags, with the panel's merge rules; ids of the previous
 * set (cleared at close/replace) count as not found */
function doShow(m: HostMsg): ExecResult {
  if (state.annotations === null) return errResult("no annotations are loaded");
  const anns: Annotation[] = [];
  let notFound = 0;
  for (const annId of m.annIds as string[]) {
    const a = annotationForId(annId);
    if (a === null) notFound++;
    else anns.push(a);
  }
  const applied = deps?.showAnnotations(anns, m.only === true) ?? 0;
  return { ok: true, extra: { applied, notFound } };
}

/** `selectSpectrum` (3.5): the row or native ID of an MS2 spectrum, selected exactly
 * as an annotation click selects its spectrum (selectAnnotationSpectrum) */
async function doSelectSpectrum(m: HostMsg): Promise<ExecResult> {
  const sel = m.nativeId !== undefined ? { nativeId: String(m.nativeId) } : { row: Number(m.row) };
  const row = deps === null ? null : await deps.selectSpectrum(sel);
  if (row === null) {
    return errResult("no MS2 spectrum " + ("row" in sel ? `at row ${sel.row}` : `with native ID "${sel.nativeId}"`));
  }
  return { ok: true, extra: { row } };
}

/** the 3.5 `settings` allow-list, in the order the message names it */
const SETTINGS_KEYS = [
  "background",
  "showGridLines",
  "showAxisNumbers",
  "showAnnotations",
  "annotationLabels",
  "mergeIdents",
  "renderDistance",
  "resolution",
] as const;

/** `overlay3d` (user request 2026-12-05): the host's small chunk of 3D data, drawn
 * as received on the 2D overlay canvas. Each message replaces the whole overlay;
 * an empty lines array clears it. parseOverlayLines names the bad field. */
function doOverlay3d(m: HostMsg): ExecResult {
  const parsed = parseOverlayLines(m.lines);
  if ("error" in parsed) return errResult(parsed.error);
  deps?.applyOverlay(parsed.lines);
  return { ok: true, extra: { lines: parsed.lines.length, points: parsed.lines.reduce((s, l) => s + l.points.length, 0) } };
}

/** `ions` (user request 2026-12-09): the host's fragment ions for one identification,
 * drawn instead of the stored or calculated ones wherever that identification labels
 * a spectrum; an empty list goes back to the viewer's own ions. They live on the
 * Annotation, so a new `annotations` list (or a new file) drops them. */
function doIons(m: HostMsg): ExecResult {
  const a = annotationForId(String(m.annId));
  if (a === null) return errResult(`no host annotation with annId "${String(m.annId)}"`);
  const parsed = parseHostIons(m.ions);
  if ("error" in parsed) return errResult(parsed.error);
  if (parsed.ions.length === 0) delete a.hostIons;
  else a.hostIons = parsed.ions;
  deps?.refreshMs2Pane();
  return { ok: true, extra: { ions: parsed.ions.length } };
}

/** `settings` (3.5): values are shape-checked by the protocol; types land through
 * the typed Partial. An empty settings message (unknown keys are refused upstream)
 * applies nothing and is an error, so a typo does not reply ok. */
function doSettings(m: HostMsg): ExecResult {
  const partial: Record<string, unknown> = {};
  for (const k of SETTINGS_KEYS) {
    if (m[k] !== undefined) partial[k] = m[k];
  }
  if (Object.keys(partial).length === 0) return errResult("settings names no allowed key");
  deps?.applyEmbedSettings(partial as Partial<AppSettings>);
  return { ok: true, extra: { applied: Object.keys(partial) } };
}

// ------------------------------------------------------------------------ page

/** 3.2: the landing page becomes a one-line "Waiting for data…" until the first open;
 * updateLanding() (app/open.ts) keeps showing/hiding #landing with the open file. */
function setLanding(): void {
  const drop = document.querySelector<HTMLElement>("#landing .drop");
  const row = document.querySelector<HTMLElement>("#landing .row");
  if (drop === null) return;
  drop.textContent = "Waiting for data…";
  // inline display, not [hidden]: #landing .row's `display:flex` outranks the UA rule.
  // The Open row has no use in an embedded copy, and this stays applied across open/close.
  if (row !== null) row.style.display = "none";
}

// ---------------------------------------------------------------------- start

export function start(d: EmbedDeps, params: URLSearchParams): void {
  deps = d;
  setLanding();
  const kind = chooseTransport(params);
  const made = makeTransport(kind, params);
  if ("error" in made) {
    // 3.4: the transport refuses to start; say where
    console.error(`lcms-embed: ${made.error}`);
    showBanner(`embed: ${made.error}`);
    return;
  }
  send = (msg) => made.transport.send(msg);
  const proto = makeProtocol(send, {
    config: applyConfig,
    open: doOpen,
    close: doClose,
    goto: doGoto,
    region: doRegion,
    reset: doReset,
    getView: doGetView,
    annotations: doAnnotations,
    select: doSelect,
    show: doShow,
    selectSpectrum: doSelectSpectrum,
    settings: doSettings,
    overlay3d: doOverlay3d,
    ions: doIons,
  });
  made.transport.onMessage((data) => proto.handle(data));
  const gl = document.querySelector("#gl");
  gl?.addEventListener("webglcontextlost", () => send({ v: 1, type: "error", message: "WebGL context lost" }));
  TileLoader.onWorkerError = (message) => {
    showBanner(message); // 3.6: an error with no request to answer also goes to the host
    send({ v: 1, type: "error", message });
  };
  send({ v: 1, type: "ready", version: BUILD_COMMIT, capabilities: [...SUPPORTED] });
}

export { HOST_TYPES };
