/// <reference lib="webworker" />
// mzML -> .lcms in-browser build (S13, F12): reads the dropped File in 8 MB
// slices, drives lcms-wasm one time-slice at a time (WasmBuild), writes the
// OPFS file through a sync access handle, checkpoints after strips (D5) and
// serves random reads over MessagePorts so the viewer can watch while it
// builds. Offsets cross the wasm boundary as f64 (files > 4 GB).

import initWasm, { WasmBuild } from "../wasm-pkg/lcms_wasm.js";

interface StartMsg {
  name: string;
  file: File;
  // F12 e2e/debug hooks: builder options override (strip_max_scans, ...) and
  // the per-step millisecond budget
  options?: Record<string, unknown>;
  /** PLAN_COMPRESS P5: build with exact (lossless) intensities. */
  lossless?: boolean;
  stepMs?: number;
  /** e2e hook: sleep after every time slice so checkpoints spread out */
  delayMs?: number;
}
interface CancelMsg {
  cancel: true;
}
interface CloseMsg {
  close: true;
}
interface AttachMsg {
  attach: true;
  port: MessagePort;
}
type WorkerMsg = StartMsg | CancelMsg | CloseMsg | AttachMsg;

export interface CheckpointInfo {
  tail_offset: number;
  file_length: number;
  scan_count: number;
  tile_count: number;
}

// C7 e2e hook: headless Chromium has no `performance.memory` in workers, so
// also track the wasm module's exported linear Memory. Capture it while the
// generated glue instantiates the module.
let wasmMemory: WebAssembly.Memory | undefined;
function captureMemory(instance: WebAssembly.Instance): void {
  const m = instance.exports["memory"];
  if (m instanceof WebAssembly.Memory) wasmMemory = m;
}
const origStreaming = WebAssembly.instantiateStreaming.bind(WebAssembly);
WebAssembly.instantiateStreaming = ((
  source: Response | Promise<Response>,
  importObject?: WebAssembly.Imports,
) => origStreaming(source, importObject).then((r) => (captureMemory(r.instance), r))) as typeof WebAssembly.instantiateStreaming;
const origInstantiate = WebAssembly.instantiate.bind(WebAssembly);
WebAssembly.instantiate = ((
  d: ArrayBuffer | ArrayBufferView | WebAssembly.Module,
  importObject?: WebAssembly.Imports,
) =>
  Promise.resolve(origInstantiate(d, importObject)).then((r) => (
    captureMemory(r instanceof WebAssembly.Instance ? r : r.instance),
    r
  ))) as typeof WebAssembly.instantiate;

function heapSample(): number | undefined {
  const jsHeap = (self.performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
    ?.usedJSHeapSize;
  return jsHeap ?? wasmMemory?.buffer.byteLength;
}

const STATUS_WORKING = 0;
const STATUS_STRIP = 1;
const STATUS_END = 2;

const CHUNK = 8 * 1024 * 1024;
const CHECKPOINT_MS = 1500;
const PROGRESS_MS = 200;

let cancelled = false;
let handle: FileSystemSyncAccessHandle | null = null;
let outName: string | null = null;
let dir: FileSystemDirectoryHandle | null = null;
let buildDone = false;

/** Serve {id, offset, length} -> {id, bytes} from the sync access handle. */
function attachReadPort(port: MessagePort): void {
  port.onmessage = (ev: MessageEvent) => {
    const { id, offset, length } = ev.data as { id: number; offset: number; length: number };
    const buf = new Uint8Array(length);
    try {
      if (handle) {
        const got = handle.read(buf, { at: offset });
        // past the end of the written part: zero-fill, the header bounds reads
        if (got < length) buf.fill(0, got);
      }
    } catch {
      /* reply zeros */
    }
    port.postMessage({ id, bytes: buf.buffer }, [buf.buffer]);
  };
  port.start();
}

/** Yield to the event loop so attached read ports and messages are served. */
function zeroTurn(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });
}

async function removePartial(): Promise<void> {
  try {
    if (handle) handle.close();
  } catch {
    /* already closed */
  }
  handle = null;
  try {
    if (dir && outName) await dir.removeEntry(outName);
  } catch {
    /* nothing to remove */
  }
}

async function run(msg: StartMsg): Promise<void> {
  cancelled = false;
  buildDone = false;
  outName = msg.name.replace(/\.(mzML|xml)(\.gz)?$/i, "") + ".lcms";
  dir = await navigator.storage.getDirectory();
  const entry = await dir.getFileHandle(outName, { create: true });
  try {
    handle = await entry.createSyncAccessHandle();
    await initWasm();

    const reader = new FileReaderSync();
    let chunk: ArrayBuffer | null = null;
    let chunkOff = -1;
    const read = (offset: number, len: number): Uint8Array | undefined => {
      if (cancelled) throw new Error("cancelled");
      if (offset >= msg.file.size) return undefined;
      const end = Math.min(offset + len, msg.file.size);
      if (chunk && offset >= chunkOff && end <= chunkOff + chunk.byteLength) {
        return new Uint8Array(chunk, offset - chunkOff, end - offset);
      }
      const cStart = Math.floor(offset / CHUNK) * CHUNK;
      const cEnd = Math.min(cStart + CHUNK, msg.file.size);
      chunk = reader.readAsArrayBuffer(msg.file.slice(cStart, cEnd));
      chunkOff = cStart;
      if (offset >= cStart && end <= cStart + chunk.byteLength) {
        return new Uint8Array(chunk, offset - cStart, end - offset);
      }
      throw new Error("read slice misaligned");
    };

    const h = handle;
    const write = (offset: number, bytes: Uint8Array): void => {
      if (cancelled) throw new Error("cancelled");
      try {
        h.write(bytes, { at: offset });
      } catch (err) {
        // DOMExceptions stringify to "{}" through wasm; keep the real name/message
        throw new Error(`write at ${offset} failed: ${String(err)}`, { cause: err });
      }
    };
    const truncate = (len: number): void => {
      if (cancelled) throw new Error("cancelled");
      try {
        h.truncate(len);
      } catch (err) {
        throw new Error(`truncate to ${len} failed: ${String(err)}`, { cause: err });
      }
    };

    const options: Record<string, unknown> = {
      source_name: msg.name,
      ...(msg.lossless ? { lossless: true } : {}),
      ...(msg.options ?? {}),
    };
    const b = new WasmBuild(read, msg.file.size, write, truncate, JSON.stringify(options));

    const stepMs = msg.stepMs ?? 40;
    const delayMs = msg.delayMs ?? 0;
    let lastPost = 0;
    let lastCk = 0;
    let firstStrip = true;
    let status = STATUS_WORKING;
    while (status !== STATUS_END) {
      status = b.step(stepMs);
      if (status === STATUS_STRIP && (firstStrip || Date.now() - lastCk >= CHECKPOINT_MS)) {
        const info = JSON.parse(b.checkpoint()) as CheckpointInfo;
        h.flush();
        firstStrip = false;
        lastCk = Date.now();
        postMessage({ type: "checkpoint", name: outName, info, scans: b.scans_done });
      }
      const now = Date.now();
      if (now - lastPost >= PROGRESS_MS) {
        lastPost = now;
        const mem = heapSample();
        postMessage({
          type: "progress",
          bytes: b.bytes_consumed,
          scans: b.scans_done,
          mem,
        });
      }
      if (status === STATUS_END) break;
      // reads posted while the step ran are served here
      await zeroTurn();
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    }

    const summaryJson = b.finish();
    h.flush();
    const size = h.getSize();
    buildDone = true;
    postMessage({
      type: "done",
      name: outName,
      size,
      mem: heapSample(),
      wasmMem: wasmMemory?.buffer.byteLength,
      summary: JSON.parse(summaryJson) as unknown,
    });
    // keep serving reads until the viewer swaps to the stored file and closes us
  } catch (e) {
    await removePartial();
    const raw = e instanceof Error ? e.message : String(e);
    // the cancellation marker is often swallowed by the XML parser's error chain;
    // trust the flag rather than the text
    const message = cancelled ? "cancelled" : raw;
    postMessage({ type: "error", message, cancelled });
  }
}

self.onmessage = (e: MessageEvent<WorkerMsg>) => {
  const d = e.data;
  if ("cancel" in d) {
    cancelled = true;
    return;
  }
  if ("close" in d) {
    try {
      if (handle && buildDone) handle.close();
    } catch {
      /* already closed */
    }
    handle = null;
    // close the OPFS file handle; the built file itself stays stored
    self.close();
    return;
  }
  if ("attach" in d) {
    attachReadPort(d.port);
    return;
  }
  void run(d);
};
