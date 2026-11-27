// In-browser build UI (S13 step 4): drop zone handling, progress + cancel,
// stored-files list, and the Save .lcms button.

declare global {
  interface FileSystemDirectoryHandle {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  }
}

import type { CheckpointInfo } from "../workers/buildWorker.ts";
import { allCompanions } from "../annotations/companion.ts";
import buildWorkerUrl from "../workers/buildWorker.ts?worker&url";

export interface BuildHost {
  openStored(name: string): Promise<void>;
  report(message: string): void;
  /** F12: a checkpoint tail was written; open/refresh the partial view. */
  onCheckpoint(worker: Worker, name: string, info: CheckpointInfo): Promise<void>;
  /** F12: the build completed; swap the partial view to the stored file. */
  onDone(name: string): Promise<void>;
  /** F12: a build with a partial view open was cancelled. */
  onCancelled(): void;
}

export interface BuildUi {
  handleFile(file: File): boolean; // true when the file was accepted for build
  /** input plugin: build this file with the given plugin module (notice already accepted) */
  buildWithPlugin(file: File, plugin: { id: string; moduleUrl: string }): void;
  refreshStored(): void;
  storedList(): { name: string; size: number }[]; // cached list for File ▸ Stored files (F2)
  saveCopy(): boolean; // File ▸ Save a copy of the .lcms…
  deleteStored(name: string): void;
}

const MZML = /\.(mzml|xml)(\.gz)?$/i;

function friendly(message: string): string {
  if (message.includes("cancel")) return "Build cancelled.";
  if (message.includes("Numpress")) return `Unsupported input: ${message} — re-export the mzML without MS-Numpress compression.`;
  if (message.includes("no MS1")) return "The mzML contains no MS1 spectra with points.";
  if (message.includes("not later than")) return `Retention times are not sequential: ${message}`;
  if (message.includes("QuotaExceeded") || message.includes("quota")) return `Out of disk space during the build. (${message})`;
  if (message.includes("createSyncAccessHandle") || message.includes("getDirectory"))
    return "This browser cannot build in the tab (OPFS synchronous access handles are unavailable). Use Chrome or Edge, or build with the CLI.";
  return `Build failed: ${message}`;
}

export function attachBuildUi(host: BuildHost): BuildUi {
  const bar = document.querySelector<HTMLDivElement>("#buildbar");
  const prog = document.querySelector<HTMLProgressElement>("#buildprog");
  const text = document.querySelector<HTMLSpanElement>("#buildtext");
  const cancelBtn = document.querySelector<HTMLButtonElement>("#buildcancel");
  const stored = document.querySelector<HTMLDivElement>("#stored");

  let worker: Worker | null = null;
  let checkpointed = false;
  let currentOut: string | null = null;
  let pendingCancel = false;
  let cache: { name: string; size: number }[] = [];

  void navigator.storage?.persist?.().catch(() => undefined); // ask for durable storage (S13 step 3)

  function showBar(label: string): void {
    if (bar) bar.style.display = "flex";
    if (prog) prog.value = 0;
    if (text) text.textContent = label;
  }

  function hideBar(): void {
    if (bar) bar.style.display = "none";
  }

  async function start(
    file: File,
    plugin?: { id: string; moduleUrl: string },
  ): Promise<void> {
    const est = await navigator.storage.estimate();
    const free = (est.quota ?? 0) - (est.usage ?? 0);
    if (free > 0 && free < file.size) {
      host.report(`Not enough free space: ${(file.size / 2 ** 20).toFixed(0)} MB input needs at least that much free storage (${(free / 2 ** 20).toFixed(0)} MB available).`);
      return;
    }
    showBar(`building ${file.name}...`);
    checkpointed = false;
    const dbg = window as unknown as {
      lcmsBuildOptions?: Record<string, unknown>;
      lcmsStepMs?: number;
      lcmsBuildDelayMs?: number;
    };
    const debug = dbg.lcmsBuildOptions;
    const stepMs = dbg.lcmsStepMs;
    const delayMs = dbg.lcmsBuildDelayMs;
    // pass the plugin module URL to the worker so it is evaluated at worker entry
    // (the compiled worker's URL comes from the ?worker&url import above: a URL
    // built from "buildWorker.ts" here would ship the raw .ts file in dist/)
    const workerUrl = new URL(buildWorkerUrl, import.meta.url);
    if (plugin) workerUrl.hash = "plugin=" + encodeURIComponent(plugin.moduleUrl);
    worker = new Worker(workerUrl, { type: "module" });
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as {
        type: string;
        name?: string;
        size?: number;
        bytes?: number;
        scans?: number;
        mbps?: number;
        mem?: number;
        message?: string;
        cancelled?: boolean;
        info?: CheckpointInfo;
        fraction?: number;
      };
      if (m.mem != null) (window as { lcmsBuildMem?: number }).lcmsBuildMem = m.mem;
      if (m.type === "progress" && (m.bytes != null || m.fraction != null)) {
        if (prog) prog.value = m.fraction != null ? Math.round(100 * m.fraction) : Math.round((100 * m.bytes!) / file.size);
        if (text) {
          if (m.fraction != null) {
            text.textContent = checkpointed
              ? `building - ${Math.round(100 * m.fraction)} % - showing the part converted so far`
              : `${Math.round(100 * m.fraction)} % - ${m.scans ?? 0} scans`;
          } else {
            text.textContent = checkpointed
              ? `building - ${Math.round((100 * m.bytes!) / file.size)} % - showing the part converted so far`
              : `${(m.bytes! / 2 ** 20).toFixed(0)} MB of ${(file.size / 2 ** 20).toFixed(0)} MB - ${m.scans ?? 0} scans`;
          }
        }
      } else if (m.type === "pluginlog") {
        console.log(`plugin: ${m.message ?? ""}`);
      } else if (m.type === "checkpoint" && m.info && m.name) {
        if (currentOut || !worker) return; // a queued checkpoint after the final swap is stale
        checkpointed = true;
        void host.onCheckpoint(worker, m.name, m.info);
      } else if (m.type === "done") {
        hideBar();
        // F12: the worker keeps serving reads until the viewer swaps to the
        // stored file; close() is sent by the host after the swap
        worker = null;
        currentOut = m.name ?? null;
        host.report(`built ${m.name} (${((m.size ?? 0) / 2 ** 20).toFixed(1)} MB)`);
        void host.onDone(m.name ?? "").finally(() => refreshStored());
      } else if (m.type === "error") {
        hideBar();
        if (worker) worker.terminate();
        worker = null;
        if (m.cancelled) host.onCancelled();
        host.report(friendly(m.message ?? "unknown error"));
        refreshStored();
      }
    };
    const postStart = (): void => {
      if (!worker) return;
      worker.postMessage({
        name: file.name,
        file,
        ...(plugin ? { plugin } : {}),
        ...(debug ? { options: debug } : {}),
        ...(stepMs ? { stepMs } : {}),
        ...(delayMs ? { delayMs } : {}),
      });
    };
    if (plugin) {
      // an input plugin boots in the worker's module-eval cycle; a message delivered
      // before that boot finishes wedges the runtime, so wait for the ready ping
      const w = worker;
      w.addEventListener(
        "message",
        (ev: MessageEvent) => {
          if ((ev.data as { type?: string })?.type === "pluginready" && w === worker) postStart();
        },
        { once: true },
      );
    } else {
      postStart();
    }
    if (pendingCancel) {
      worker.postMessage({ cancel: true });
      pendingCancel = false;
    }
  }

  async function openStored(name: string): Promise<void> {
    if (!name) return;
    currentOut = name; // File > Save a copy of the .lcms... works for reopened files (F2)
    await host.openStored(name);
  }

  async function refreshStored(): Promise<void> {
    cache = [];
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await navigator.storage.getDirectory();
    } catch {
      return; // OPFS unavailable: nothing stored
    }
    for await (const [name, handle] of dir.entries()) {
      if (!name.toLowerCase().endsWith(".lcms")) continue;
      const file = handle as FileSystemFileHandle;
      const f = await file.getFile();
      cache.push({ name, size: f.size });
    }
    if (!stored) return;
    stored.textContent = "";
    for (const { name, size } of cache) {
      const row = document.createElement("div");
      const label = document.createElement("span");
      label.textContent = `${name}  ${(size / 2 ** 20).toFixed(1)} MB  `;
      const open = document.createElement("button");
      open.textContent = "open";
      open.addEventListener("click", () => void openStored(name));
      const del = document.createElement("button");
      del.textContent = "delete";
      del.addEventListener("click", () => void deleteStored(name));
      row.append(label, open, del);
      stored.append(row);
    }
  }

  async function deleteStored(name: string): Promise<void> {
    try {
      const dir = await navigator.storage.getDirectory();
      await dir.removeEntry(name);
      // N6: annotation companions go with the file
      const names: string[] = [];
      for await (const [n] of dir.entries()) names.push(n);
      for (const c of allCompanions(name, names)) await dir.removeEntry(c);
    } catch {
      /* already gone */
    }
    if (currentOut === name) currentOut = null;
    await refreshStored();
  }

  function saveCopy(): boolean {
    if (!currentOut) return false;
    const name = currentOut;
    void (async () => {
      const dir = await navigator.storage.getDirectory();
      const h = await dir.getFileHandle(name);
      const f = await h.getFile();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(f);
      a.download = name;
      console.log(`saveCopy: ${name} ${f.size} bytes -> ${a.href}`);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    })();
    return true;
  }

  cancelBtn?.addEventListener("click", () => {
    if (worker) worker.postMessage({ cancel: true });
    else pendingCancel = true; // cancel arrived before the worker spun up
    if (text) text.textContent = "cancelling...";
  });

  refreshStored();
  return {
    handleFile(file: File): boolean {
      if (!MZML.test(file.name)) return false;
      void start(file);
      return true;
    },
    buildWithPlugin(file: File, plugin: { id: string; moduleUrl: string }): void {
      void start(file, plugin);
    },
    refreshStored: () => void refreshStored(),
    storedList: () => [...cache],
    saveCopy,
    deleteStored: (name) => void deleteStored(name),
  };
}
