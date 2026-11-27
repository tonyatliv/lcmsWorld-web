import type { TileIndex } from "../format/tidx.ts";
import type { FetchReply, FetchRequest } from "../workers/tileWorker.ts";

export type LoaderSource =
  | { url: string }
  | { blob: Blob }
  | { portFactory: () => MessagePort };

interface QueueItem {
  idx: number;
  priority: number;
  retries: number;
}

interface Inflight {
  reqId: number;
  idx: number;
  worker: number;
  retries: number;
  cancelled: boolean;
  misses: number;
}

/**
 * 3-worker tile fetch pool (B7), each worker holding up to two requests so that
 * 6 can be on the way at once: priority queue rebuilt each frame, unwanted
 * queued requests dropped, unwanted in-flight HTTP aborted, at most 6 in
 * flight, one retry on error then the tile is marked failed for 10 s.
 */
export class TileLoader {
  readonly maxInFlight: number;
  bytesFetched = 0;
  onDone: (idx: number, reply: FetchReply) => void = () => {};
  static readonly maxDecodeSamples = 200;

  private workers: Worker[] = [];
  /** requests each worker is holding, and the most it may hold */
  private load: number[] = [];
  private perWorker = 1;
  /** what the workers unpack tiles with (null: none unpacked yet), for Diagnostics */
  inflate: string | null = null;
  private queue: QueueItem[] = [];
  private queued = new Set<number>();
  private inflight = new Map<number, Inflight>();
  private byIdx = new Map<number, Inflight>();
  private failedUntil = new Map<number, number>();
  private reqIdSeq = 1;
  private disposed = false;
  private decodeSamples: number[] = [];
  private decodeMedianCache: number | null = null;

  private source: LoaderSource;
  private tidx: TileIndex;

  /** set by the viewer: told when a tile worker fails to start or crashes */
  static onWorkerError: ((message: string) => void) | null = null;

  constructor(
    source: LoaderSource,
    tidx: TileIndex,
    scanTable: { scanIds: Int32Array; rtStart: Float64Array; rtEnd: Float64Array },
    nWorkers = 3,
    maxInFlight = 6,
  ) {
    this.source = source;
    this.tidx = tidx;
    this.maxInFlight = maxInFlight;
    this.perWorker = Math.ceil(maxInFlight / nWorkers);
    const portFactory = "portFactory" in source ? source.portFactory : null;
    for (let i = 0; i < nWorkers; i++) {
      const w = new Worker(new URL("../workers/tileWorker.ts", import.meta.url), {
        type: "module",
      });
      const init: {
        kind: "init";
        scanIds: Int32Array;
        rtStart: Float64Array;
        rtEnd: Float64Array;
        port?: MessagePort;
      } = {
        kind: "init",
        scanIds: scanTable.scanIds.slice(),
        rtStart: scanTable.rtStart.slice(),
        rtEnd: scanTable.rtEnd.slice(),
      };
      const transfer: Transferable[] = [];
      if (portFactory) {
        init.port = portFactory();
        transfer.push(init.port);
      }
      w.postMessage(init, transfer);
      w.onmessage = (ev: MessageEvent) => this.handleReply(ev.data as FetchReply);
      // a worker that cannot start (or crashes) never answers: its tiles would wait
      // forever with nothing said, so report it (the viewer shows it in the message bar)
      w.onerror = (ev: ErrorEvent) => {
        const where = ev.filename ? ` (${ev.filename}${ev.lineno ? `:${ev.lineno}` : ""})` : "";
        TileLoader.onWorkerError?.(`tile worker failed: ${ev.message || "it could not be started"}${where}`);
      };
      w.onmessageerror = () => TileLoader.onWorkerError?.("tile worker failed: a message could not be read");
      this.workers.push(w);
      this.load.push(0);
    }
  }

  /** D5/F12: point the pool at the new tile index and scan table after a checkpoint. */
  updateIndex(tidx: TileIndex): void {
    this.tidx = tidx;
    this.failedUntil.clear();
  }

  updateScans(scanTable: { rtStart: Float64Array; rtEnd: Float64Array }): void {
    for (const w of this.workers) {
      w.postMessage({ kind: "scans", rtStart: scanTable.rtStart, rtEnd: scanTable.rtEnd });
    }
  }

  failed(idx: number, now = Date.now()): boolean {
    const until = this.failedUntil.get(idx);
    if (until === undefined) return false;
    if (until <= now) {
      this.failedUntil.delete(idx);
      return false;
    }
    return true;
  }

  /**
   * Back off from a tile that is fetched fine but cannot be installed (cache
   * full, F1/R5): failed for `ms` so there is no fetch loop.
   */
  markFailed(idx: number, ms = 2000): void {
    this.failedUntil.set(idx, Date.now() + ms);
  }

  get inFlight(): number {
    return this.inflight.size;
  }

  get pending(): number {
    return this.queue.length;
  }

  get decodeSampleCount(): number {
    return this.decodeSamples.length;
  }

  get medianDecodeMs(): number {
    if (this.decodeMedianCache !== null) return this.decodeMedianCache;
    if (this.decodeSamples.length === 0) {
      this.decodeMedianCache = 0;
      return 0;
    }
    const s = [...this.decodeSamples].sort((a, b) => a - b);
    const mid = s.length >> 1;
    this.decodeMedianCache = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    return this.decodeMedianCache;
  }

  isResidentLike = (idx: number): boolean => idx < 0; // set by the controller (cache.has)

  /** Rebuild the queue from the selector's wanted list each frame. */
  sync(wanted: { idx: number; priority: number }[]): void {
    const wantedIds = new Set<number>();
    const now = Date.now();
    const fresh: QueueItem[] = [];
    for (const w of wanted) {
      if (this.isResidentLike(w.idx)) continue;
      if (this.failed(w.idx, now)) continue;
      if (wantedIds.has(w.idx)) continue;
      wantedIds.add(w.idx);
      const fly = this.byIdx.get(w.idx);
      if (fly !== undefined) continue; // still occupying its worker
      fresh.push({ idx: w.idx, priority: w.priority, retries: fly ? fly.retries : 0 });
    }
    fresh.sort((a, b) => b.priority - a.priority);
    this.queue = fresh;
    this.queued = new Set(fresh.map((q) => q.idx));
    // G1: do not cancel on a brief absence from the wanted list (the selector
    // may skip a frame while it settles); cancel only after 10 missed frames.
    // (roots stay: the controller always lists them while they load)
    for (const fly of [...this.inflight.values()]) {
      if (wantedIds.has(fly.idx) || this.isRoot(fly.idx)) {
        fly.misses = 0;
      } else if (++fly.misses >= 10 && !fly.cancelled) {
        this.cancel(fly);
      }
    }
    this.pump();
  }

  isRoot: (idx: number) => boolean = (idx) => idx < this.tidx.rootCount;

  private cancel(fly: Inflight): void {
    // stays in inflight until its reply arrives, so the worker returns to idle
    fly.cancelled = true;
    this.workers[fly.worker].postMessage({ kind: "cancel", id: fly.reqId });
  }

  /** the worker with the fewest requests, or -1 when all are full */
  private freeWorker(): number {
    let best = -1;
    for (let i = 0; i < this.load.length; i++) {
      if (this.load[i] < this.perWorker && (best < 0 || this.load[i] < this.load[best])) best = i;
    }
    return best;
  }

  private pump(): void {
    while (this.inflight.size < this.maxInFlight && this.queue.length > 0) {
      const worker = this.freeWorker();
      if (worker < 0) return;
      const item = this.queue.shift()!;
      this.queued.delete(item.idx);
      if (this.byIdx.has(item.idx)) continue;
      this.load[worker]++;
      const reqId = this.reqIdSeq++;
      const rec = this.tidx;
      const req: FetchRequest = {
        id: reqId,
        kind: rec.kind[item.idx] === 0 ? "grid" : "exact",
        encoding: rec.encoding[item.idx],
        offset: rec.offset[item.idx],
        length: rec.length[item.idx],
        rawLength: rec.rawLength[item.idx],
        source: "portFactory" in this.source ? { port: true } : this.source,
        mzMin: rec.mzMin[item.idx],
        rtMin: rec.rtMin[item.idx],
      };
      const fly: Inflight = { reqId, idx: item.idx, worker, retries: item.retries, cancelled: false, misses: 0 };
      this.inflight.set(reqId, fly);
      this.byIdx.set(item.idx, fly);
      this.workers[worker].postMessage({ kind: "fetch", req });
    }
  }

  private recordDecode(ms: number): void {
    this.decodeSamples.push(ms);
    if (this.decodeSamples.length > TileLoader.maxDecodeSamples) this.decodeSamples.shift();
    this.decodeMedianCache = null;
  }

  private handleReply(reply: FetchReply): void {
    const fly = this.inflight.get(reply.id);
    if (fly === undefined) return; // stale
    this.inflight.delete(reply.id);
    if (this.byIdx.get(fly.idx) === fly) this.byIdx.delete(fly.idx);
    this.load[fly.worker]--;
    if (fly.cancelled) return; // aborted: reply dropped
    if ("ok" in reply && reply.ok === true) {
      this.bytesFetched += reply.bytes;
      if (reply.inflate) this.inflate = reply.inflate;
      if ("decodeMs" in reply && typeof reply.decodeMs === "number") this.recordDecode(reply.decodeMs);
      this.onDone(fly.idx, reply);
    } else {
      const err = "err" in reply ? reply.err : "unknown";
      if (err === "aborted") {
        this.pump();
        return;
      }
      if (fly.retries < 1) {
        this.queue.push({ idx: fly.idx, priority: 1e6, retries: 1 });
        this.queue.sort((a, b) => b.priority - a.priority);
        this.queued.add(fly.idx);
      } else {
        this.failedUntil.set(fly.idx, Date.now() + 10_000);
      }
      this.onDone(fly.idx, reply);
    }
    this.pump();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.queue = [];
    this.inflight.clear();
    this.byIdx.clear();
  }
}
