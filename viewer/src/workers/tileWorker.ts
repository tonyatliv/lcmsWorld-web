/// <reference lib="webworker" />
// Tile fetch/decode worker (S9, B7). Never throws at message level: errors are
// posted back with the request id.
import { unzlibSync } from "fflate";
import { decodeExactTile, decodeGridTile } from "../format/payloads.ts";
import { PortSource } from "../io/ByteSource.ts";

export interface FetchRequest {
  id: number;
  kind: "grid" | "exact";
  encoding: number; // 0 raw, 1 zlib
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
  plane?: Float32Array; // grid: 128*64, rows beyond h zero
  rowRt?: Float32Array; // grid: 64, padded
  mz?: Float64Array; // exact: CPU copy
  inten?: Float32Array;
  scanIds?: Int32Array;
  scanOff?: Int32Array;
  scanCount?: Int32Array;
  instances?: Float32Array; // exact: (nPoints+1)*4, dummy rt0=-1 last
}

interface FetchErr {
  id: number;
  ok: false;
  err: string;
}

export type FetchReply = FetchOk | FetchErr;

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

async function handle(req: FetchRequest): Promise<FetchReply> {
  try {
    aborted.delete(req.id);
    const ctrl = new AbortController();
    abortedAbort.set(req.id, ctrl);
    let raw: Uint8Array;
    if (portSource) {
      raw = new Uint8Array(await portSource.read(req.offset, req.length));
    } else if ("url" in req.source) {
      const resp = await fetch(req.source.url, {
        headers: { Range: `bytes=${req.offset}-${req.offset + req.length - 1}` },
        signal: ctrl.signal,
      });
      if (resp.status !== 206) throw new Error(`HTTP ${resp.status}: server does not support range requests`);
      raw = new Uint8Array(await resp.arrayBuffer());
    } else if ("blob" in req.source) {
      raw = new Uint8Array(await req.source.blob.slice(req.offset, req.offset + req.length).arrayBuffer());
    } else {
      throw new Error("tile worker: no byte source configured");
    }
    abortedAbort.delete(req.id);
    if (aborted.has(req.id)) return { id: req.id, ok: false, err: "aborted" };
    const payload = req.encoding === 1 ? unzlibSync(raw) : raw;
    if (req.kind === "grid") {
      const g = decodeGridTile(payload);
      const plane = new Float32Array(128 * 64);
      for (let r = 0; r < g.h; r++) plane.set(g.value.subarray(r * g.w, (r + 1) * g.w), r * 128);
      const rowRt = new Float32Array(64);
      rowRt.set(g.rowRt.subarray(0, Math.min(64, g.h)));
      return { id: req.id, ok: true, kind: "grid", bytes: req.length, plane, rowRt };
    }
    const e = decodeExactTile(payload);
    const n = e.mz.length;
    // D1/F7: [dummy, p0 ... pn-1, dummy]; attributes aP/aA/aB read record
    // i-1/i/i+1 (offsets 0/16/32, stride 16). Dummy records have rt0 = -1.
    const inst = new Float32Array((n + 2) * 4);
    inst[2] = -1;
    inst[3] = -1;
    for (const sc of e.scans) {
      const k = scanSlot(sc.scanId);
      if (k < 0) throw new Error(`exact tile: scan ${sc.scanId} not in SCAN section`);
      const t0 = rtStart[k] - req.rtMin;
      const t1 = rtEnd[k] - req.rtMin;
      for (let p = sc.pointOffset; p < sc.pointOffset + sc.pointCount; p++) {
        inst[(p + 1) * 4 + 0] = e.mz[p] - req.mzMin;
        inst[(p + 1) * 4 + 1] = e.intensity[p];
        inst[(p + 1) * 4 + 2] = t0;
        inst[(p + 1) * 4 + 3] = t1;
      }
    }
    inst[(n + 1) * 4 + 2] = -1;
    inst[(n + 1) * 4 + 3] = -1;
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
      mz: e.mz,
      inten: e.intensity,
      scanIds: scanIdsOut,
      scanOff,
      scanCount,
      instances: inst,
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
    | { kind: "scans"; rtStart: Float64Array; rtEnd: Float64Array };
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
      for (const key of ["plane", "rowRt", "mz", "inten", "scanIds", "scanOff", "scanCount", "instances"] as const) {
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
