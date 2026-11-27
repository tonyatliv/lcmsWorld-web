/// <reference lib="webworker" />
// Tile fetch/decode worker (S9, B7). Never throws at message level: errors are
// posted back with the request id.
import { decodeMs2BlockPeaks, decodeMs2BlockPeaksPacked } from "../format/ms2.ts";
import {
  decodeExactTile,
  decodeExactTilePacked,
  decodeGridTile,
  decodeGridTilePacked,
} from "../format/payloads.ts";
import { PortSource } from "../io/ByteSource.ts";
import { inflate, inflateKind, type InflateKind } from "./inflate.ts";

export interface FetchRequest {
  id: number;
  kind: "grid" | "exact";
  encoding: number; // 0 raw, 1 zlib, 2 packed zlib
  offset: number;
  length: number;
  rawLength: number;
  source: { url: string } | { blob: Blob } | { port: true };
  mzMin: number;
  rtMin: number;
}

export interface FetchOk {
  id: number;
  ok: true;
  kind: "grid" | "exact";
  bytes: number;
  decodeMs?: number;
  inflate?: InflateKind; // what unpacked it
  plane?: Float32Array; // grid: 128*64, rows beyond h zero
  rowRt?: Float32Array; // grid: 64, padded
  mz?: Float64Array; // exact: CPU copy
  inten?: Float32Array;
  scanIds?: Int32Array;
  scanOff?: Int32Array;
  scanCount?: Int32Array;
  instances?: Float32Array; // exact: [dummy, per-scan points + ghost?, dummy]
  ghostMz?: Float64Array; // exact: per scan slot, NaN = none
  ghostInten?: Float32Array; // exact: per scan slot
  instOff?: Int32Array; // exact: record index in `instances` of each scan's first point
  hasGhosts?: boolean; // exact: the tile payload carried ghost arrays
}

interface FetchErr {
  id: number;
  ok: false;
  err: string;
}

export type FetchReply = FetchOk | FetchErr;

/** MS2 view 1.2: fetch + inflate + split one M2BK payload off the main thread. */
export interface Ms2BlockRequest {
  id: number;
  encoding: number; // 0 raw, 1 zlib, 2 packed zlib
  offset: number;
  length: number;
  rawLength: number;
  peakCount: number;
  source: { url: string } | { blob: Blob } | { port: true };
}

export interface Ms2BlockOk {
  id: number;
  ok: true;
  kind: "ms2block";
  mz: Float64Array;
  inten: Float32Array;
}

export interface Ms2BlockErr {
  id: number;
  ok: false;
  err: string;
}

let rtStart: Float64Array = new Float64Array(0);
let rtEnd: Float64Array = new Float64Array(0);
let portSource: PortSource | null = null; // F12: reads served by the build worker
const aborted = new Set<number>();

// scan records in exact tiles carry the ingestion ordinal: position within the
// SCAN section, which is written in ingestion order (its spectrum_index field
// holds the mzML id, not this ordinal)
function scanSlot(id: number): number {
  if (id < 0 || id >= rtStart.length) return -1;
  return id;
}

async function readRange(
  offset: number,
  length: number,
  source: { url: string } | { blob: Blob } | { port: true },
  ctrl: AbortController,
): Promise<Uint8Array<ArrayBuffer>> {
  if (portSource) {
    return new Uint8Array(await portSource.read(offset, length));
  }
  if ("url" in source) {
    const resp = await fetch(source.url, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      signal: ctrl.signal,
      // through its cache, Chromium sends the range requests of one file one at a time
      cache: "no-store",
    });
    if (resp.status !== 206) throw new Error(`HTTP ${resp.status}: server does not support range requests`);
    return new Uint8Array(await resp.arrayBuffer());
  }
  if ("blob" in source) {
    return new Uint8Array(await source.blob.slice(offset, offset + length).arrayBuffer());
  }
  throw new Error("tile worker: no byte source configured");
}

async function handleMs2Block(req: Ms2BlockRequest): Promise<Ms2BlockOk | Ms2BlockErr> {
  try {
    const ctrl = new AbortController();
    const raw0 = await readRange(req.offset, req.length, req.source, ctrl);
    const payload = req.encoding === 0 ? raw0 : await inflate(raw0, req.rawLength);
    if (payload.byteLength !== req.rawLength) {
      throw new Error(`ms2block: inflated ${payload.byteLength}, expected ${req.rawLength}`);
    }
    const copy = new Uint8Array(payload.byteLength);
    copy.set(payload);
    const { mz, inten } =
      req.encoding === 2
        ? decodeMs2BlockPeaksPacked(copy.buffer, req.peakCount)
        : decodeMs2BlockPeaks(copy.buffer, req.peakCount);
    return { id: req.id, ok: true, kind: "ms2block", mz, inten };
  } catch (err) {
    return { id: req.id, ok: false, err: err instanceof Error ? err.message : String(err) };
  }
}

async function handle(req: FetchRequest): Promise<FetchReply> {
  try {
    aborted.delete(req.id);
    const ctrl = new AbortController();
    abortedAbort.set(req.id, ctrl);
    let raw: Uint8Array<ArrayBuffer>;
    try {
      raw = await readRange(req.offset, req.length, req.source, ctrl);
    } finally {
      abortedAbort.delete(req.id);
    }
    if (aborted.has(req.id)) return { id: req.id, ok: false, err: "aborted" };
    const decodeT0 = performance.now();
    const payload = req.encoding === 0 ? raw : await inflate(raw, req.rawLength);
    if (req.kind === "grid") {
      const g = req.encoding === 2 ? decodeGridTilePacked(payload) : decodeGridTile(payload);
      const plane = new Float32Array(128 * 64);
      for (let r = 0; r < g.h; r++) plane.set(g.value.subarray(r * g.w, (r + 1) * g.w), r * 128);
      const rowRt = new Float32Array(64);
      rowRt.set(g.rowRt.subarray(0, Math.min(64, g.h)));
      return {
        id: req.id,
        ok: true,
        kind: "grid",
        bytes: req.length,
        decodeMs: performance.now() - decodeT0,
      inflate: inflateKind,
        plane,
        rowRt,
      };
    }
    const e = req.encoding === 2 ? decodeExactTilePacked(payload) : decodeExactTile(payload);
    const n = e.mz.length;
    const nScans = e.scans.length;
    const hasGhosts = e.ghostMz !== null;
    const ghostMz = new Float64Array(nScans).fill(NaN);
    const ghostInten = new Float32Array(nScans);
    let nGhost = 0;
    for (let s = 0; s < nScans; s++) {
      if (e.ghostMz && !Number.isNaN(e.ghostMz[s])) {
        ghostMz[s] = e.ghostMz[s];
        ghostInten[s] = e.ghostIntensity![s];
        nGhost++;
      }
    }
    // Records: [dummy, scan 0 points, scan 0 ghost?, scan 1 points, scan 1 ghost?, ..., dummy].
    // Each record is (dmz, intensity, rt0, rt1). Dummy: rt0 = rt1 = -1.
    // Ghost: same rt0/rt1 as its scan, intensity stored as -(I + 1) so the shader can tell.
    const inst = new Float32Array((n + nGhost + 2) * 4);
    inst[2] = -1;
    inst[3] = -1;
    const instOff = new Int32Array(nScans);
    let r = 1; // next record index
    for (let s = 0; s < nScans; s++) {
      const sc = e.scans[s];
      const k = scanSlot(sc.scanId);
      if (k < 0) throw new Error(`exact tile: scan ${sc.scanId} not in SCAN section`);
      const t0 = rtStart[k] - req.rtMin;
      const t1 = rtEnd[k] - req.rtMin;
      instOff[s] = r;
      for (let p = sc.pointOffset; p < sc.pointOffset + sc.pointCount; p++) {
        inst[r * 4 + 0] = e.mz[p] - req.mzMin;
        inst[r * 4 + 1] = e.intensity[p];
        inst[r * 4 + 2] = t0;
        inst[r * 4 + 3] = t1;
        r++;
      }
      if (!Number.isNaN(ghostMz[s])) {
        inst[r * 4 + 0] = ghostMz[s] - req.mzMin;
        inst[r * 4 + 1] = -(ghostInten[s] + 1);
        inst[r * 4 + 2] = t0;
        inst[r * 4 + 3] = t1;
        r++;
      }
    }
    inst[r * 4 + 2] = -1;
    inst[r * 4 + 3] = -1;
    const scanIdsOut = new Int32Array(e.scans.length);
    const scanOff = new Int32Array(e.scans.length);
    const scanCount = new Int32Array(e.scans.length);
    e.scans.forEach((sc, i) => {
      scanIdsOut[i] = sc.scanId;
      scanOff[i] = sc.pointOffset;
      scanCount[i] = sc.pointCount;
    });
    return {
      id: req.id,
      ok: true,
      kind: "exact",
      bytes: req.length,
      decodeMs: performance.now() - decodeT0,
      inflate: inflateKind,
      mz: e.mz,
      inten: e.intensity,
      scanIds: scanIdsOut,
      scanOff,
      scanCount,
      instances: inst,
      ghostMz,
      ghostInten,
      instOff,
      hasGhosts,
    };
  } catch (err) {
    return { id: req.id, ok: false, err: err instanceof Error ? err.message : String(err) };
  }
}

// abort bookkeeping: a cancel posted while a fetch runs aborts it, and the
// result is dropped by the Loader anyway
const abortedAbort = new Map<number, AbortController>();
const pendingAborts = new Map<number, ReturnType<typeof setTimeout>>();



const pending = new Map<number, Promise<void>>();

self.onmessage = (ev: MessageEvent) => {
  const msg = ev.data as
    | { kind: "init"; scanIds: Int32Array; rtStart: Float64Array; rtEnd: Float64Array; port?: MessagePort }
    | { kind: "fetch"; req: FetchRequest }
    | { kind: "cancel"; id: number }
    | { kind: "scans"; rtStart: Float64Array; rtEnd: Float64Array }
    | { kind: "ms2block"; req: Ms2BlockRequest };
  if (msg.kind === "init") {
    rtStart = msg.rtStart;
    rtEnd = msg.rtEnd;
    if (msg.port) portSource = new PortSource(msg.port);
    return;
  }
  if (msg.kind === "scans") {
    rtStart = msg.rtStart;
    rtEnd = msg.rtEnd;
    return;
  }
  if (msg.kind === "ms2block") {
    void handleMs2Block(msg.req).then((reply) => {
      const transfer: Transferable[] = [];
      if (reply.ok) {
        transfer.push(reply.mz.buffer as ArrayBuffer, reply.inten.buffer as ArrayBuffer);
      }
      (self as unknown as Worker).postMessage(reply, transfer);
    });
    return;
  }
  if (msg.kind === "cancel") {
    const ctrl = abortedAbort.get(msg.id);
    if (ctrl) ctrl.abort();
    aborted.add(msg.id);
    pendingAborts.set(
      msg.id,
      setTimeout(() => aborted.delete(msg.id), 30_000),
    );
    return;
  }
  const req = msg.req;
  const task = handle(req).then((reply) => {
    pending.delete(req.id);
    if (reply.ok) {
      const transfer: Transferable[] = [];
      for (const key of ["plane", "rowRt", "mz", "inten", "scanIds", "scanOff", "scanCount", "instances", "ghostMz", "ghostInten", "instOff"] as const) {
        const v = reply[key];
        if (v) transfer.push(v.buffer as ArrayBuffer);
      }
      (self as unknown as Worker).postMessage(reply, transfer);
    } else {
      (self as unknown as Worker).postMessage(reply);
    }
  });
  pending.set(req.id, task);
};
