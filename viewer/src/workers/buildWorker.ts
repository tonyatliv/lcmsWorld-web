/// <reference lib="webworker" />
// mzML -> .lcms in-browser build (S13, F12): reads the dropped File in 8 MB
// slices, drives lcms-wasm one time-slice at a time (WasmBuild), writes the
// OPFS file through a sync access handle, checkpoints after strips (D5) and
// serves random reads over MessagePorts so the viewer can watch while it
// builds. Offsets cross the wasm boundary as f64 (files > 4 GB).

import initWasm, { WasmBuild } from "../wasm-pkg/lcms_wasm.js";
import { PullQueue } from "../plugins/pullQueue.ts";
import type { PluginModule, ScanSource } from "../plugins/types.ts";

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
  /** input plugin: an ES module that turns this file into a scan stream */
  plugin?: { id: string; moduleUrl: string };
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

// Input plugin modules are evaluated during this worker's initial module-eval cycle, not
// on demand, and their optional exported `boot` promise is awaited here: some plugins boot a
// runtime that only completes when its startup begins in this module-eval cycle and no other
// task runs while it is in flight (messages dispatched mid-boot wedge the runtime's startup).
// build.ts passes the module URL to the worker at construction; a start message that names a
// different or no module falls back to a dynamic import.
const preimportedPluginUrl = (() => {
  const m = /^#plugin=(.+)$/.exec(self.location.hash);
  return m ? decodeURIComponent(m[1]) : null;
})();
const preimportedPlugin: PluginModule | null = preimportedPluginUrl
  ? await (async () => {
      const m = (await import(/* @vite-ignore */ preimportedPluginUrl)) as {
        default: PluginModule;
        boot?: Promise<unknown>;
      };
      await m.boot;
      return m.default;
    })()
  : null;
// gate: no message may reach this worker before the plugin runtime has booted (see above)
if (preimportedPlugin) postMessage({ type: "pluginready" });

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
  // keep the first memory seen (lcms-wasm's); a plugin runtime instantiated
  // later must not replace it
  if (wasmMemory === undefined && m instanceof WebAssembly.Memory) wasmMemory = m;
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

interface TailSnap {
  gen: number;
  tailOff: number;
  tail: Uint8Array;
  head: Uint8Array;
}
// newest last; bounded by total bytes so slow readers can never outrun the
// window, and by count so small tails do not allocate thousands of entries
let snaps: TailSnap[] = [];
const SNAP_MAX_BYTES = 64 * 1024 * 1024;
const SNAP_MAX_COUNT = 64;
let snapBytes = 0;
function trimSnaps(): void {
  while (snaps.length > SNAP_MAX_COUNT || (snapBytes > SNAP_MAX_BYTES && snaps.length > 2)) {
    snapBytes -= snaps[0].tail.length + snaps[0].head.length;
    snaps.shift();
  }
}

function overlaySnap(buf: Uint8Array, off: number, len: number, s: TailSnap): void {
  const h0 = Math.max(off, 0);
  const h1 = Math.min(off + len, s.head.length);
  if (h1 > h0) buf.set(s.head.subarray(h0, h1), h0 - off);
  const t0 = Math.max(off, s.tailOff);
  const t1 = Math.min(off + len, s.tailOff + s.tail.length);
  if (t1 > t0) buf.set(s.tail.subarray(t0 - s.tailOff, t1 - s.tailOff), t0 - off);
}

// D5/F12: the next strip's payloads overwrite the provisional tail written at
// each checkpoint (D5), so a slow openFile reading header/tail/META over the
// read port can tear - seen as "META: invalid JSON" on large builds. Keep a
// copy of the last three checkpoints' header and tail bytes; reads that
// intersect a snapshot are served from it, so the reader always sees one
// consistent checkpoint state. Tile payloads (below the tail) are never
// rewritten, so they are served from disk.

/** Serve {id, offset, length} -> {id, bytes} from the sync access handle. */
function attachReadPort(port: MessagePort): void {
  port.onmessage = (ev: MessageEvent) => {
    const { id, offset, length, gen: reqGen } = ev.data as { id: number; offset: number; length: number; gen?: number };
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
    // generation-pinned reads (PinSource): header/tail regions come from the
    // pinned checkpoint's snapshot; -2 says the pin left the window and the
    // reader should retry. Unpinned reads come straight from disk.
    let gen = -1;
    if (typeof reqGen === "number" && reqGen >= 0) {
      const s = snaps.find((x) => x.gen === reqGen);
      if (s) {
        overlaySnap(buf, offset, length, s);
        gen = reqGen;
      } else {
        gen = -2;
      }
    } else if (snaps.length > 0 && !buildDone) {
      // unpinned: serve the newest checkpoint and name its generation so a
      // PinSource can pin it. After finish() the file is frozen; answer from
      // disk with gen -1 (the final header generation has no snapshot).
      const s = snaps[snaps.length - 1];
      overlaySnap(buf, offset, length, s);
      gen = s.gen;
    }
    port.postMessage({ id, bytes: buf.buffer, gen }, [buf.buffer]);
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

async function closePlugin(source: ScanSource | null): Promise<void> {
  if (!source) return;
  try {
    await source.close();
  } catch (e) {
    const msg = `plugin close failed: ${e instanceof Error ? e.message : String(e)}`;
    console.error(msg);
    postMessage({ type: "pluginlog", message: msg });
  }
}

async function run(msg: StartMsg): Promise<void> {
  cancelled = false;
  buildDone = false;
  snaps = [];
  snapBytes = 0;
  outName = msg.name.replace(/\.(mzML|xml)(\.gz)?$/i, "") + ".lcms";
  dir = await navigator.storage.getDirectory();
  const entry = await dir.getFileHandle(outName, { create: true });
  let pluginSource: ScanSource | null = null;
  try {
    handle = await entry.createSyncAccessHandle();
    await initWasm();

    let inputLen = msg.file.size;
    let read: (offset: number, len: number) => Uint8Array | undefined;
    if (msg.plugin) {
      // the plugin module for this build was evaluated at worker entry whenever build.ts
      // knew it at construction; only an unexpected URL is imported on demand
      const mod =
        preimportedPluginUrl &&
        new URL(preimportedPluginUrl, self.location.href).href ===
          new URL(msg.plugin.moduleUrl, self.location.href).href
          ? preimportedPlugin
          : (await import(/* @vite-ignore */ msg.plugin.moduleUrl)).default;
      const log = (m: string): void => {
        console.log(`plugin ${msg.plugin!.id}: ${m}`);
        postMessage({ type: "pluginlog", message: m });
      };
      pluginSource = await mod.open(msg.file, log);
      const queue = new PullQueue(() => pluginSource!.pull());
      read = (offset, len) => {
        if (cancelled) throw new Error("cancelled");
        return queue.read(offset, len);
      };
      inputLen = Infinity; // the stream length is unknown; the Rust side handles it
    } else {
      const reader = new FileReaderSync();
      let chunk: ArrayBuffer | null = null;
      let chunkOff = -1;
      read = (offset, len) => {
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
    }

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
      // plugin input: the file itself is not the stream, so the length is
      // unknown (inputLen = Infinity) and the source size is the file's size
      ...(msg.plugin ? { input: "scanstream", source_size: msg.file.size } : {}),
      ...(msg.lossless ? { lossless: true } : {}),
      ...(msg.options ?? {}),
    };
    const b = new WasmBuild(read, inputLen, write, truncate, JSON.stringify(options));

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
        try {
          const head = new Uint8Array(64);
          h.read(head, { at: 0 });
          const tail = new Uint8Array(info.file_length - info.tail_offset);
          h.read(tail, { at: info.tail_offset });
          // header `generation` is u32 LE at byte 56 (C2/1.3)
          const gen = new DataView(head.buffer, head.byteOffset, 64).getUint32(56, true);
          snaps.push({ gen, tailOff: info.tail_offset, tail, head });
          snapBytes += tail.length + head.length;
          trimSnaps();
        } catch {
          snaps = [];
          snapBytes = 0; // snapshot failed: pinned reads report -2 until the next checkpoint
        }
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
          ...(pluginSource ? { fraction: pluginSource.fraction() } : {}),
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
    await closePlugin(pluginSource);
    pluginSource = null;
    // keep serving reads until the viewer swaps to the stored file and closes us
  } catch (e) {
    await closePlugin(pluginSource);
    pluginSource = null;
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
