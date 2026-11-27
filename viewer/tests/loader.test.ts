import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zlibSync } from "fflate";
import type { TileIndex } from "../src/format/tidx.ts";
import { TileLoader } from "../src/tiles/Loader.ts";
import { inflate, inflateKind, type InflateKind } from "../src/workers/inflate.ts";

describe("inflate", () => {
  const data = Uint8Array.from({ length: 50_000 }, (_, i) => (i * i) % 251);
  const packed = new Uint8Array(zlibSync(data));
  for (const kind of ["browser", "fflate"] as InflateKind[]) {
    it(`${kind}: the original bytes`, async () => {
      expect(await inflate(packed, data.length, kind)).toEqual(data);
    });
    it(`${kind}: a wrong length or damaged data is an error`, async () => {
      await expect(inflate(packed, data.length - 1, kind)).rejects.toThrow();
      await expect(inflate(packed, data.length + 1, kind)).rejects.toThrow();
      await expect(inflate(packed.slice(0, packed.length >> 1), data.length, kind)).rejects.toThrow();
      const bad = packed.slice();
      bad[0] = 0xff;
      await expect(inflate(bad, data.length, kind)).rejects.toThrow();
    });
  }
  it("uses the browser's own where it exists", () => {
    expect(inflateKind).toBe("browser"); // Node has it too
  });
  it("falls back to fflate without it", async () => {
    vi.resetModules();
    vi.stubGlobal("DecompressionStream", undefined);
    const m = await import("../src/workers/inflate.ts");
    expect(m.inflateKind).toBe("fflate");
    expect(await m.inflate(packed, data.length)).toEqual(data);
    vi.unstubAllGlobals();
  });
});

describe("tile loader: requests on the way", () => {
  interface Req {
    worker: FakeWorker;
    id: number;
    offset: number;
  }
  let workers: FakeWorker[];
  let reqs: Req[];
  class FakeWorker {
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    cancels: number[] = [];
    constructor() {
      workers.push(this);
    }
    postMessage(msg: { kind: string; id?: number; req?: { id: number; offset: number } }): void {
      if (msg.kind === "fetch") reqs.push({ worker: this, id: msg.req!.id, offset: msg.req!.offset });
      if (msg.kind === "cancel") this.cancels.push(msg.id!);
    }
    terminate(): void {}
  }
  const n = 40;
  const tidx = {
    tileCount: n, rootCount: 0, kind: new Uint8Array(n), encoding: new Uint8Array(n).fill(1),
    offset: Float64Array.from({ length: n }, (_, i) => i), length: new Uint32Array(n), rawLength: new Uint32Array(n), mzMin: new Float64Array(n), rtMin: new Float64Array(n),
  } as unknown as TileIndex;
  const scans = { scanIds: new Int32Array(0), rtStart: new Float64Array(0), rtEnd: new Float64Array(0) };
  const wants = (from: number, to: number): { idx: number; priority: number }[] =>
    Array.from({ length: to - from }, (_, i) => ({ idx: from + i, priority: 100 - from - i }));
  const make = (): TileLoader => {
    const l = new TileLoader({ url: "x" }, tidx, scans);
    l.isResidentLike = () => false;
    return l;
  };
  const answer = (r: Req): void => r.worker.onmessage!({ data: { id: r.id, ok: true, kind: "grid", bytes: 1, inflate: "browser" } });
  const held = (): number[] => {
    const open = new Map<FakeWorker, number>(workers.map((w) => [w, 0]));
    for (const r of reqs) open.set(r.worker, open.get(r.worker)! + 1);
    return [...open.values()];
  };

  beforeEach(() => {
    workers = [];
    reqs = [];
    vi.stubGlobal("Worker", FakeWorker);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("six at once, two to each worker, most important first", () => {
    const l = make();
    l.sync(wants(0, 20));
    expect(l.inFlight).toBe(6);
    expect(held()).toEqual([2, 2, 2]);
    expect(reqs.map((r) => r.offset)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(reqs.slice(0, 3).map((r) => workers.indexOf(r.worker))).toEqual([0, 1, 2]); // spread before doubling up
    expect(l.pending).toBe(14);
  });
  it("a finished request is replaced by the next most important, on the worker with room", () => {
    const l = make();
    l.sync(wants(0, 20));
    const done = reqs.splice(3, 1)[0];
    answer(done);
    expect(l.inFlight).toBe(6);
    expect(reqs.at(-1)!.offset).toBe(6);
    expect(reqs.at(-1)!.worker).toBe(done.worker);
    expect(held()).toEqual([2, 2, 2]);
    expect(l.inflate).toBe("browser");
  });
  it("a cancelled request keeps its place until its reply, then frees it", () => {
    const l = make();
    l.sync(wants(0, 6));
    for (let f = 0; f < 10; f++) l.sync(wants(20, 30));
    expect(workers.reduce((s, w) => s + w.cancels.length, 0)).toBe(6);
    expect(l.inFlight).toBe(6);
    const first = reqs.splice(0, 1)[0];
    first.worker.onmessage!({ data: { id: first.id, ok: false, err: "aborted" } });
    l.sync(wants(20, 30));
    expect(l.inFlight).toBe(6);
    expect(reqs.at(-1)!.offset).toBe(20);
  });
});
