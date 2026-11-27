import { describe, expect, it } from "vitest";
import { KEEP_FRAMES, TileCache, type CacheEntry } from "../src/tiles/Cache.ts";
import type { TileIndex } from "../src/format/tidx.ts";

function gridEntry(idx: number): Omit<CacheEntry, "lastUsedFrame" | "gpuBytes"> {
  return {
    idx,
    kind: "grid",
    firstChild: 0,
    childCount: 0,
    gpuLayer: idx,
    gpuBuf: null,
    cpu: null,
    bytes: 1000,
  };
}

describe("TileCache.evict with `need` (F1/R5)", () => {
  it("9th tile at budget 8 evicts oldest unused tiles down to 90 %", () => {
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1 << 30 });
    for (let i = 0; i < 8; i++) cache.insert(gridEntry(i));
    cache.beginFrame(41); // 41 > KEEP_FRAMES: the insert-time frame is old enough
    for (let i = 1; i < 8; i++) cache.markUsed(i); // tile 0 unused since frame 0
    const freed: number[] = [];
    cache.evict(() => false, (e) => freed.push(e.idx), { gridLayers: 1 });
    // only tile 0 is evictable (used within the last 30 frames pins the rest);
    // the goal used + 1 <= 7.2 wants two frees but only one is legal
    expect(freed).toEqual([0]); // oldest unused, and the only freeable tile
    expect(cache.gridLayers).toBe(7);
    expect(cache.has(0)).toBe(false);
  });

  it("all 8 used this frame -> nothing evicted", () => {
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1 << 30 });
    for (let i = 0; i < 8; i++) cache.insert(gridEntry(i));
    cache.beginFrame(41);
    for (let i = 0; i < 8; i++) cache.markUsed(i);
    const freed: number[] = [];
    cache.evict(() => false, (e) => freed.push(e.idx), { gridLayers: 1 });
    expect(freed).toEqual([]);
    expect(cache.gridLayers).toBe(8);
  });

  it("tiles used 30 frames ago are also pinned (E1/G1, was: previous frame)", () => {
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1 << 30 });
    for (let i = 0; i < 8; i++) cache.insert(gridEntry(i));
    cache.beginFrame(10);
    for (let i = 0; i < 8; i++) cache.markUsed(i); // used in frame 10
    cache.beginFrame(11); // 1 frame later: pinned
    let freed: number[] = [];
    cache.evict(() => false, (e) => freed.push(e.idx), { gridLayers: 1 });
    expect(freed).toEqual([]);
    cache.beginFrame(10 + KEEP_FRAMES); // exactly 30 frames: still pinned
    freed = [];
    cache.evict(() => false, (e) => freed.push(e.idx), { gridLayers: 1 });
    expect(freed).toEqual([]);
  });

  it("a tile marked used 10 frames ago is not evicted; 31 frames later it is", () => {
    const cache = new TileCache({ maxGridLayers: 1, maxExactBytes: 1 << 30 });
    cache.insert(gridEntry(0)); // frame 0
    cache.beginFrame(10);
    cache.markUsed(0); // used 0 frames ago
    let freed: number[] = [];
    cache.evict(() => false, (e) => freed.push(e.idx), { gridLayers: 1 });
    expect(freed).toEqual([]); // used 0 frames ago
    cache.beginFrame(20); // now used 10 frames ago: inside the 30-frame window
    freed = [];
    cache.evict(() => false, (e) => freed.push(e.idx), { gridLayers: 1 });
    expect(freed).toEqual([]);
    cache.beginFrame(41); // now used 31 frames ago: evictable
    freed = [];
    cache.evict(() => false, (e) => freed.push(e.idx), { gridLayers: 1 });
    expect(freed).toEqual([0]);
  });

  it("without `need`, a kind at or under budget is not touched (old behaviour)", () => {
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1 << 30 });
    for (let i = 0; i < 7; i++) cache.insert(gridEntry(i));
    cache.beginFrame(41);
    const freed: number[] = [];
    cache.evict(() => false, (e) => freed.push(e.idx));
    expect(freed).toEqual([]);
    expect(cache.gridLayers).toBe(7);
  });

  it("roots and tiles with resident children are never evicted", () => {
    const cache = new TileCache({ maxGridLayers: 4, maxExactBytes: 1 << 30 });
    for (let i = 0; i < 4; i++) cache.insert({ ...gridEntry(i), firstChild: 100, childCount: 1 });
    cache.insert({ ...gridEntry(100), firstChild: 0, childCount: 0 }); // child of all four
    cache.beginFrame(41);
    const freed: number[] = [];
    cache.evict(() => false, (e) => freed.push(e.idx), { gridLayers: 1 });
    // the four parents are pinned by their resident child; the child itself is fair game
    expect(freed).toEqual([100]);
    for (let i = 0; i < 4; i++) expect(cache.has(i)).toBe(true);
    const cache2 = new TileCache({ maxGridLayers: 4, maxExactBytes: 1 << 30 });
    for (let i = 0; i < 4; i++) cache2.insert(gridEntry(i));
    cache2.beginFrame(41);
    const freed2: number[] = [];
    cache2.evict((idx) => idx < 4, (e) => freed2.push(e.idx), { gridLayers: 1 });
    expect(freed2).toEqual([]); // all roots
  });

  // root 0, with grid tiles 1..3 below it; each of 1..3 has two exact children
  const withExactChildren = (): TileCache => {
    const cache = new TileCache({ maxGridLayers: 4, maxExactBytes: 1 << 30 });
    cache.insert({ ...gridEntry(0), firstChild: 1, childCount: 3 });
    for (let i = 1; i < 4; i++) cache.insert({ ...gridEntry(i), firstChild: 8 + 2 * i, childCount: 2 });
    for (let i = 10; i < 16; i++) {
      const cpu = { id: 0, ok: true, kind: "exact", bytes: 0, instances: new Float32Array(100) } as never;
      cache.insert({ ...gridEntry(i), kind: "exact", gpuLayer: null, cpu });
    }
    return cache;
  };

  it("old exact children (under their own budget) do not pin an old grid tile", () => {
    const cache = withExactChildren();
    cache.beginFrame(10);
    cache.markUsed(2);
    cache.markUsed(3); // tile 1 and its children are the oldest
    cache.beginFrame(50);
    const freed: number[] = [];
    cache.evict((idx) => idx === 0, (e) => freed.push(e.idx), { gridLayers: 1 });
    // goal: 4 - n + 1 <= 3.6, so two grid tiles go, each straight after its own children
    expect(freed).toEqual([10, 11, 1, 12, 13, 2]);
    expect(cache.gridLayers).toBe(2);
    expect(cache.exactBytes).toBe(2 * 400); // tile 3 keeps its exact children
  });

  it("a recently used exact child still pins its grid parent", () => {
    const cache = withExactChildren();
    cache.beginFrame(50);
    for (const i of [10, 13, 15]) cache.markUsed(i);
    const freed: number[] = [];
    cache.evict((idx) => idx === 0, (e) => freed.push(e.idx), { gridLayers: 1 });
    expect(freed).toEqual([]);
  });
});

function fakeTidx(records: { offset: number; firstChild: number; childCount: number }[]): TileIndex {
  const n = records.length;
  return {
    tileCount: n,
    rootCount: 0,
    offset: Float64Array.from(records.map((r) => r.offset)),
    length: new Uint32Array(n),
    rawLength: new Uint32Array(n),
    kind: new Uint8Array(n),
    encoding: new Uint8Array(n),
    level: new Uint16Array(n),
    firstChild: Uint32Array.from(records.map((r) => r.firstChild)),
    childCount: Uint16Array.from(records.map((r) => r.childCount)),
    gridW: new Uint16Array(n),
    gridH: new Uint16Array(n),
    mzMin: new Float64Array(n),
    mzMax: new Float64Array(n),
    rtMin: new Float64Array(n),
    rtMax: new Float64Array(n),
    maxIntensity: new Float32Array(n),
    nPoints: new Uint32Array(n),
  };
}

describe("TileCache.remap (F12/D5)", () => {
  it("keeps entries whose payload offset survives, frees the rest, refreshes children", () => {
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1 << 30 });
    for (let i = 0; i < 3; i++) cache.insert(gridEntry(i));
    const oldTidx = fakeTidx([
      { offset: 100, firstChild: 0, childCount: 0 },
      { offset: 200, firstChild: 0, childCount: 0 },
      { offset: 300, firstChild: 0, childCount: 0 },
    ]);
    const newTidx = fakeTidx([
      { offset: 300, firstChild: 7, childCount: 2 }, // survives, new BFS index 0
      { offset: 999, firstChild: 0, childCount: 0 },
    ]);
    const freed: number[] = [];
    cache.remap(oldTidx, newTidx, (e) => freed.push(e.idx));
    expect(freed.sort()).toEqual([0, 1]); // offsets 100 and 200 left the index
    expect(cache.gridLayers).toBe(1); // the survivor still holds a grid layer
    const moved = cache.get(0);
    expect(moved).toBeDefined();
    expect(moved!.firstChild).toBe(7);
    expect(moved!.childCount).toBe(2);
    expect(cache.has(1)).toBe(false);
    expect(cache.has(2)).toBe(false);
  });

  it("exact byte accounting survives the remap", () => {
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1 << 30 });
    cache.insert({
      idx: 0,
      kind: "exact",
      firstChild: 0,
      childCount: 0,
      gpuLayer: null,
      gpuBuf: null,
      cpu: { id: 0, ok: true, kind: "exact", bytes: 0, instances: new Float32Array(100) } as never,
      bytes: 0,
    });
    const oldTidx = fakeTidx([{ offset: 40, firstChild: 0, childCount: 0 }]);
    const newTidx = fakeTidx([{ offset: 40, firstChild: 3, childCount: 1 }]);
    cache.remap(oldTidx, newTidx, () => expect.unreachable());
    expect(cache.exactBytes).toBe(400);
    expect(cache.get(0)!.childCount).toBe(1);
  });
});
