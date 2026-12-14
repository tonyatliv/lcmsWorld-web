// Opening files (PLAN_ORGANIZE O3e): .lcms from a Blob, URL or stored (OPFS) file,
// mzML built in the browser (the build worker's checkpoint and done callbacks swap the
// partial view in place), and closing. GPU tile installs stay in main.ts and come in
// through OpenDeps.

import { attachCameraInput } from "../camera/input.ts";
import { loadView } from "../ui/store.ts";
import { attachBuildUi } from "../ui/build.ts";
import { clampTarget } from "../coords.ts";
import { openFile, type LcmsFile, type OpenOptions } from "../format/open.ts";
import { decodeIndexSectionOffThread as decodeIndex } from "../io/indexDecode.ts";
import { BlobSource, HttpRangeSource, PinSource, PortSource, type ByteSource } from "../io/ByteSource.ts";
import { Ms2BlockFetcher } from "../io/ms2Fetch.ts";
import { ExactRenderer } from "../render/ExactRenderer.ts";
import { GridRenderer } from "../render/GridRenderer.ts";
import { TileCache, type CacheEntry } from "../tiles/Cache.ts";
import { TileLoader } from "../tiles/Loader.ts";
import { invalidateAnnotations } from "../annotations/draw.ts";
import type { FetchReply } from "../workers/tileWorker.ts";
import { setupMs2Pane } from "./ms2pane.ts";
import { closeMobility, setupMobility } from "./mobility.ts";
import { app, canvas, requestRender, showBanner, state, viewMeta, type GpuResources } from "./state.ts";
import type { InputHooks } from "../camera/input.ts";
import { annotationPanelRefresh, cancelAnnotationParse, loadCompanionFromStore } from "./annotations.ts";

export interface OpenDeps {
  initGpu: () => GpuResources | null;
  freedGpu: (entry: CacheEntry) => void;
  installTile: (idx: number, reply: FetchReply) => void;
  cameraHooks: () => InputHooks;
}

export const MZML_URL_RE = /\.(mzml|xml)(\.gz)?$/i;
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

export function createOpener(deps: OpenDeps) {
  const { initGpu, freedGpu, installTile, cameraHooks } = deps;
  const landingEl = document.querySelector<HTMLDivElement>("#landing");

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
      void setupMobility(newFile);
      if (state.loader) {
        state.loader.isResidentLike = (idx) => state.cache!.has(idx);
        state.loader.onDone = (idx, reply) => {
          installTile(idx, reply);
          requestRender();
        };
      }
    }
    app.infoRefresh?.();
    requestRender();
  }


  function bindMs2Fetch(file: LcmsFile): void {
    if (app.ms2Fetcher) app.ms2Fetcher.dispose();
    app.ms2Fetcher = null;
    if (state.build) {
      app.ms2Fetcher = new Ms2BlockFetcher(
        { portFactory: () => attachBuildPort(state.build!.worker) },
        () => attachBuildPort(state.build!.worker),
      );
    } else if (file.source instanceof HttpRangeSource) {
      app.ms2Fetcher = new Ms2BlockFetcher({ url: file.source.url });
    } else if (file.source instanceof BlobSource) {
      app.ms2Fetcher = new Ms2BlockFetcher({ blob: file.source.blob });
    }
    if (app.ms2Fetcher) file.setMs2BlockFetch((blk) => app.ms2Fetcher!.fetch(blk));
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
        const portSource = new PinSource(port);
        state.build = {
          worker,
          name,
          portSource,
          bytesConsumed: 0,
          sourceSize: 0,
        };
        const file = await openFile(portSource, { allowIncomplete: true, decodeIndex });
        if (!state.build || state.build.worker !== worker) return; // build finished/cancelled meanwhile
        if (!state.build || state.build.worker !== worker) return; // build finished/cancelled meanwhile
        state.build.bytesConsumed = file.provisional?.bytes_consumed ?? 0;
        state.build.sourceSize = file.provisional?.source_size_bytes ?? 0;
        await installFile(file, `${name} (building)`, null, { allowIncomplete: true });
      } else {
        const portSource = state.build.portSource;
        portSource.reset(); // re-pin to the newest checkpoint for this open
        const file = await openFile(portSource, { allowIncomplete: true, decodeIndex });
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
        const file = await openFile(source, { decodeIndex });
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
    opts: OpenOptions & { keepCamera?: boolean; silent?: boolean } = {},
  ): Promise<void> {
    try {
      const file = await openFile(source, { ...opts, decodeIndex });
      await installFile(file, label, storedName, opts);
    } catch (e) {
      // PLAN_EMBED: silent (used by the host's `open`) reports the reason to the host
      // as a reply instead of a banner (3.5); the banner path below is unchanged.
      if (opts.silent) throw e;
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
      cancelAnnotationParse(); // R0: a parse started for the previous file must not land here
      state.file = file;
      bindMs2Fetch(file);
      void setupMs2Pane(file);
      void setupMobility(file);
      state.annotations = null; // a new .lcms file: its annotations are not carried over (M2)
      invalidateAnnotations(); // N3: stale overlay key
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
      try {
        if (state.gpu && !state.grid) state.grid = GridRenderer.create(state.gpu.gl);
        if (state.gpu && !state.exact) state.exact = new ExactRenderer(state.gpu.gl);
      } catch (e) {
        // a shader that does not compile on this GPU, or a texture it cannot allocate:
        // say so (the ground and markers still draw, so it looked like an empty file)
        showBanner(`The surface cannot be drawn on this device: ${e instanceof Error ? e.message : String(e)}`);
        throw e;
      }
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
        app.cameraStep = attachCameraInput(canvas, state.camera, cameraHooks());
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
      app.camLink?.fileOpened(); // PLAN_CAMERA 1.5: adopt the shared view when opening while linked
      app.infoRefresh?.();
      annotationPanelRefresh();
      requestRender();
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
    cancelAnnotationParse(); // R0
    if (state.loader) {
      state.loader.dispose();
      state.loader = null;
    }
    state.cache?.clear(freedGpu);
    state.cache = null;
    closeMobility();
    state.file = null;
    state.annotations = null;
    invalidateAnnotations();
    state.storedName = null;
    state.lastGroundCorners = null;
    state.lastDraw = [];
    state.prevRefined = new Set();
    state.drawItems = [];
    state.pick = null;
    state.hover = null;
    state.camSig = "";
    app.infoRefresh?.();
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

  let ckBusy = false;
  const buildUi = attachBuildUi({
    openStored: async (name) => openStored(name),
    report: (message) => {
      showBanner(message); // F3: build messages go to the dismissible banner
    },
    onCheckpoint: async (worker, name) => {
      // one open/swap at a time: overlapping openFiles on the same port would
      // interleave reads of two different checkpoint states. Checkpoints land
      // every 1.5 s, so skipping while busy just shows a slightly older view.
      if (ckBusy) return;
      ckBusy = true;
      try {
        await onBuildCheckpoint(worker, name);
      } finally {
        ckBusy = false;
      }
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

  return { buildUi, showFile, openBlob, openStored, closeFile, startUrlBuild, updateLanding };
}
