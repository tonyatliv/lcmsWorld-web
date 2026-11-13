/// <reference lib="webworker" />
// mzML -> .lcms in-browser build (S13): reads the dropped File in 8 MB slices,
// drives lcms-wasm, writes the OPFS file through a sync access handle.
// Offsets cross the wasm boundary as f64 (files > 4 GB).

import initWasm, { build } from "../wasm-pkg/lcms_wasm.js";

interface StartMsg {
  name: string;
  file: File;
}
interface CancelMsg {
  cancel: true;
}

let cancelled = false;

const CHUNK = 8 * 1024 * 1024;

async function run(msg: StartMsg): Promise<void> {
  cancelled = false;
  const outName = msg.name.replace(/\.(mzML|xml)(\.gz)?$/i, "") + ".lcms";
  const dir = await navigator.storage.getDirectory();
  const entry = await dir.getFileHandle(outName, { create: true });
  let handle: FileSystemSyncAccessHandle | null = null;
  let closed = false;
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

    let lastPost = 0;
    const progress = (a: Float64Array): void => {
      const now = Date.now();
      if (now - lastPost < 200) return; // at most 5 posts per second (S13 step 2)
      lastPost = now;
      const mem = (self.performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
      postMessage({ type: "progress", bytes: a[0], scans: a[1], mbps: a[2], mem });
    };

    const summaryJson = build(read, msg.file.size, write, progress, JSON.stringify({ source_name: msg.name }));
    h.flush();
    const size = h.getSize();
    h.close();
    closed = true;
    handle = null;
    postMessage({ type: "done", name: outName, size, summary: JSON.parse(summaryJson) as unknown });
  } catch (e) {
    // delete the partial file (S13 step 2: cancel leaves nothing behind)
    try {
      if (handle && !closed) handle.close();
    } catch {
      /* already closed */
    }
    try {
      await dir.removeEntry(outName);
    } catch {
      /* nothing to remove */
    }
    const raw = e instanceof Error ? e.message : String(e);
    // the cancellation marker is often swallowed by the XML parser's error chain;
    // trust the flag rather than the text
    const message = cancelled ? "cancelled" : raw;
    postMessage({ type: "error", message, cancelled });
  }
}

self.onmessage = (e: MessageEvent<StartMsg | CancelMsg>) => {
  if ("cancel" in e.data) {
    cancelled = true;
    return;
  }
  void run(e.data);
};
