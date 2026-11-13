// In-browser build UI (S13 step 4): drop zone handling, progress + cancel,
// stored-files list, and the Save .lcms button.

declare global {
  interface FileSystemDirectoryHandle {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  }
}

export interface BuildHost {
  openStored(name: string): Promise<void>;
  report(message: string): void;
}

export interface BuildUi {
  handleFile(file: File): boolean; // true when the file was accepted for build
  refreshStored(): void;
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
  const saveBtn = document.querySelector<HTMLButtonElement>("#savelcms");

  let worker: Worker | null = null;
  let currentOut: string | null = null;
  let pendingCancel = false;

  void navigator.storage?.persist?.().catch(() => undefined); // ask for durable storage (S13 step 3)

  function showBar(label: string): void {
    if (bar) bar.style.display = "flex";
    if (prog) prog.value = 0;
    if (text) text.textContent = label;
  }

  function hideBar(): void {
    if (bar) bar.style.display = "none";
  }

  async function start(file: File): Promise<void> {
    const est = await navigator.storage.estimate();
    const free = (est.quota ?? 0) - (est.usage ?? 0);
    if (free > 0 && free < file.size) {
      host.report(`Not enough free space: ${(file.size / 2 ** 20).toFixed(0)} MB input needs at least that much free storage (${(free / 2 ** 20).toFixed(0)} MB available).`);
      return;
    }
    showBar(`building ${file.name}...`);
    worker = new Worker(new URL("../workers/buildWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as { type: string; name?: string; size?: number; bytes?: number; scans?: number; mbps?: number; mem?: number; message?: string };
      if (m.mem != null) (window as { lcmsBuildMem?: number }).lcmsBuildMem = m.mem;
      if (m.type === "progress" && m.bytes != null) {
        if (prog) prog.value = (100 * m.bytes) / file.size;
        if (text) text.textContent = `${(m.bytes / 2 ** 20).toFixed(0)} MB of ${(file.size / 2 ** 20).toFixed(0)} MB - ${m.scans ?? 0} scans - ${(m.mbps ?? 0).toFixed(1)} MB/s`;
      } else if (m.type === "done") {
        hideBar();
        worker?.terminate();
        worker = null;
        currentOut = m.name ?? null;
        host.report(`built ${m.name} (${((m.size ?? 0) / 2 ** 20).toFixed(1)} MB)`);
        void openStored(m.name ?? "");
        refreshStored();
      } else if (m.type === "error") {
        hideBar();
        worker?.terminate();
        worker = null;
        host.report(friendly(m.message ?? "unknown error"));
        refreshStored();
      }
    };
    worker.postMessage({ name: file.name, file });
    if (pendingCancel) {
      worker.postMessage({ cancel: true });
      pendingCancel = false;
    }
  }

  async function openStored(name: string): Promise<void> {
    if (!name) return;
    await host.openStored(name);
    if (saveBtn) saveBtn.style.display = "inline-block";
  }

  async function refreshStored(): Promise<void> {
    if (!stored) return;
    stored.textContent = "";
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await navigator.storage.getDirectory();
    } catch {
      return; // OPFS unavailable: nothing stored
    }
    for await (const [name, handle] of dir.entries()) {
      if (!name.toLowerCase().endsWith(".lcms")) continue;
      const file = handle as FileSystemFileHandle;
      const parent = dir;
      const f = await file.getFile();
      const row = document.createElement("div");
      const label = document.createElement("span");
      label.textContent = `${name}  ${(f.size / 2 ** 20).toFixed(1)} MB  `;
      const open = document.createElement("button");
      open.textContent = "open";
      open.addEventListener("click", () => void openStored(name));
      const del = document.createElement("button");
      del.textContent = "delete";
      del.addEventListener("click", () => {
        void parent.removeEntry(name).then(() => refreshStored());
      });
      row.append(label, open, del);
      stored.append(row);
    }
  }

  cancelBtn?.addEventListener("click", () => {
    if (worker) worker.postMessage({ cancel: true });
    else pendingCancel = true; // cancel arrived before the worker spun up
    if (text) text.textContent = "cancelling...";
  });

  saveBtn?.addEventListener("click", () => {
    if (!currentOut) return;
    void (async () => {
      const dir = await navigator.storage.getDirectory();
      const h = await dir.getFileHandle(currentOut ?? "");
      const f = await h.getFile();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(f);
      a.download = currentOut ?? "out.lcms";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    })();
  });

  refreshStored();
  return {
    handleFile(file: File): boolean {
      if (!MZML.test(file.name)) return false;
      void start(file);
      return true;
    },
    refreshStored: () => void refreshStored(),
  };
}
