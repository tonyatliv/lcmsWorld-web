// e2e/debug hooks: the window.lcms* functions the Playwright specs call to inspect and
// drive the viewer without its UI (PLAN_ORGANIZE O3a). Names and return values are part
// of the e2e contract; change them only together with the specs.
// The MS2 pane hooks (lcmsSelectSpectrum, lcmsMs2*) live with the pane's own state.
import type { Offset, Pose } from "../camera/link.ts";
import type { Ms2Index } from "../format/ms2.ts";
import { nearest, type PickResult } from "../pick/nearest.ts";
import { HEIGHT, makeTransform, mzToWorld, rtToWorld, stretchScale } from "../coords.ts";
import type { AxesLayout } from "../ui/axes.ts";
import { saveSettings, settings, type AppSettings } from "../ui/settings.ts";
import { parseHex } from "../ui/theme.ts";
import { makeSurfaceTop, pickSurfaceCtx, projectData } from "./pick.ts";
import { app, canvas, requestRender, state, viewMeta } from "./state.ts";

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
    lcmsSpectrumDomain: () => [number, number] | null;
    /** the fragment labels the pane drew last (PLAN_FRAGMENTS R5 e2e); x in CSS px */
    lcmsMs2FragmentLabels: () => { text: string; x: number; color: string; peak: number }[];
    /** the DIA peptide list as last drawn (3.11) */
    lcmsMs2FragList: () => { label: string; charge: number; ions: number; share: number; active: boolean }[];
    /** the DIA identification the pane labels with (3.11), or null */
    lcmsFragActive: () => { label: string; how: "label" | "list" | "recent" } | null;
    /** the IDs picked in the fragment drop-down, newest first (user 2026-12-02) */
    lcmsRecentPicks: () => string[];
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
/** what the hooks need from main.ts (functions that still live there) */
export interface TestHookDeps {
  camPose: () => Pose | null;
  saveCopy: () => boolean;
  axesLayout: () => AxesLayout | null;
}

export function installTestHooks(deps: TestHookDeps): void {
  const { camPose, saveCopy, axesLayout } = deps;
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
  window.lcmsAxesLayout = () => axesLayout();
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
  pickMs: state.lastPickMs,
    lineDraws: state.lineDraws,
    scans: state.file?.scans.scanCount ?? 0,
    tiles: state.file?.tidx.tileCount ?? 0,
  });
  // Runs the real pick pipeline (tileAt + nearest) on a synthetic surface hit,
  // bypassing the GPU depth pick — used by the S15 exactness probe.
  // F1/R1: the per-frame ground quad (world corners the renderer actually uses)
  window.lcmsGroundCorners = () =>
    state.lastGroundCorners ? Array.from(state.lastGroundCorners) : null;
  // F1/R6: free-layer count of the grid renderer (detects leaked layers)
  window.lcmsGridFreeLayers = () => state.grid?.freeLayers ?? -1;
  // F12 e2e: trigger the File > Save a copy path without the menu UI
  window.lcmsSaveCopy = () => saveCopy();
  // M3 e2e: change application settings without opening the menus
  window.lcmsSaveSettings = (partial: Partial<AppSettings>) => saveSettings({ ...settings(), ...partial });
  // PLAN_CAMERA 1.7: e2e/debug hooks for the camera link
  window.lcmsCamLink = () =>
    app.camLink
      ? {
          locked: app.camLink.locked,
          offset: { ...app.camLink.offset },
          localOnly: app.camLink.localOnly,
          lastPose: app.camLink.lastPose ? { ...app.camLink.lastPose } : null,
        }
      : null;
  window.lcmsCamPose = () => camPose();
  // F3: CPU surface height at (mz, rt) (the drawn shape's top), for e2e probes
  function surfaceTopY(mz: number, rt: number): number | null {
    return makeSurfaceTop()?.(mz, rt) ?? null;
  }
  window.lcmsSurfaceAt = (mz: number, rt: number) => surfaceTopY(mz, rt);
  window.lcmsProject = (mz: number, rt: number, y: number) => projectData(mz, rt, y);
  // F3: push a synthetic pick into state + the information panel (e2e hook)
  window.lcmsHoverPick = (mz: number, rt: number, y: number) => {
    const yy = Number.isFinite(y) ? y : window.lcmsSurfaceAt(mz, rt) ?? 0;
    const p = window.lcmsPickAt(mz, rt, yy);
    state.pick = p;
    app.infoRefresh?.();
    return p;
  };
  window.lcmsPickAt = (mz: number, rt: number, y: number) => {
    if (!canvas || !state.file || !state.cache) return null;
    const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
    const ctx = pickSurfaceCtx(t.kx * t.sx);
    if (!ctx) return null;
    const vp = state.camera.viewProjection(canvas.clientWidth, canvas.clientHeight) as unknown as Float32Array;
    const hit = {
      world: [mzToWorld(mz, state.target.mz, t), y, rtToWorld(rt, state.target.rt, t)] as [number, number, number],
      mz,
      rt,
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
}
