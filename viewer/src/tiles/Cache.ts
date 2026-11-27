import type { TileBuffers } from "../render/ExactRenderer.ts";
import type { FetchOk } from "../workers/tileWorker.ts";
import type { TileIndex } from "../format/tidx.ts";

export interface CacheEntry {
  idx: number;
  kind: "grid" | "exact";
  firstChild: number;
  childCount: number;
  lastUsedFrame: number;
  gpuLayer: number | null; // grid: array-texture layer
  gpuBuf: TileBuffers | null; // exact: per-tile VAO/VBO
  gpuBytes: number;
  cpu: FetchOk | null; // CPU copies (B7) for picking and S10
  bytes: number; // bytes fetched
}

export interface CacheBudgets {
  maxGridLayers: number;
  maxExactBytes: number;
}

/** E1/G1: a tile used within the last KEEP_FRAMES frames is never evicted. */
export const KEEP_FRAMES = 30;

/**
 * Resident tile set with pinned roots and B7 budgets (grid = layer count,
 * exact = vertex-buffer bytes). Eviction frees GPU slots/buffers and CPU copies.
 */
export class TileCache {
  budgets: CacheBudgets;
  private entries = new Map<number, CacheEntry>();
  private gridLayersUsed = 0;
  private exactBytesUsed = 0;
  private frame = 0;

  constructor(budgets: CacheBudgets) {
    this.budgets = budgets;
  }

  get gridResident(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.kind === "grid") n++;
    return n;
  }

  get exactResident(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.kind === "exact") n++;
    return n;
  }

  get exactBytes(): number {
    return this.exactBytesUsed;
  }

  get gridLayers(): number {
    return this.gridLayersUsed;
  }

  has(idx: number): boolean {
    return this.entries.has(idx);
  }

  get(idx: number): CacheEntry | undefined {
    return this.entries.get(idx);
  }

  markUsed(idx: number): void {
    const e = this.entries.get(idx);
    if (e) e.lastUsedFrame = this.frame;
  }

  beginFrame(frame: number): void {
    this.frame = frame;
  }

  /** Install a completed fetch (idempotent). */
  insert(entry: Omit<CacheEntry, "lastUsedFrame" | "gpuBytes">): void {
    if (this.entries.has(entry.idx)) return;
    const gpuBytes =
      entry.kind === "grid" ? 128 * 64 * 4 + 64 * 4 : entry.cpu?.instances?.byteLength ?? 0;
    const full: CacheEntry = { ...entry, gpuBytes, lastUsedFrame: this.frame };
    this.entries.set(entry.idx, full);
    if (entry.kind === "grid") this.gridLayersUsed++;
    else this.exactBytesUsed += gpuBytes;
  }

  remove(idx: number, freed: (e: CacheEntry) => void): void {
    const e = this.entries.get(idx);
    if (!e) return;
    if (e.kind === "grid") this.gridLayersUsed--;
    else this.exactBytesUsed -= e.gpuBytes;
    this.entries.delete(idx);
    freed(e);
  }

  clear(freed: (e: CacheEntry) => void): void {
    for (const e of [...this.entries.values()]) this.remove(e.idx, freed);
  }

  /**
   * D5/F12: re-key resident tiles after a checkpoint. Tile payload offsets are
   * stable identities (D5), so entries survive when their offset appears in the
   * new index; entries whose offset is gone are freed. Surviving entries take
   * the new BFS index and refreshed firstChild/childCount.
   */
  remap(oldTidx: TileIndex, newTidx: TileIndex, freed: (e: CacheEntry) => void): void {
    const byOffset = new Map<number, number>();
    for (let i = 0; i < newTidx.tileCount; i++) byOffset.set(newTidx.offset[i], i);
    const oldEntries = [...this.entries.values()];
    this.entries.clear();
    for (const e of oldEntries) {
      const offset = oldTidx.offset[e.idx];
      const ni = offset === undefined ? undefined : byOffset.get(offset);
      if (ni === undefined) {
        // free the GPU/CPU resources of a tile that left the index
        if (e.kind === "grid") this.gridLayersUsed--;
        else this.exactBytesUsed -= e.gpuBytes;
        freed(e);
        continue;
      }
      const moved: CacheEntry = {
        ...e,
        idx: ni,
        firstChild: newTidx.firstChild[ni],
        childCount: newTidx.childCount[ni],
      };
      this.entries.set(ni, moved);
    }
  }

  /**
   * B7 eviction (F1/R5): free least-recently-drawn tiles that have no resident
   * children (roots are pinned) until `used + need <= budget * 0.9` for each
   * requested kind. `need` is what the caller wants to allocate: without it a
   * kind is only freed when it is already over budget (freeing down to 90 %).
   * Tiles used within the last 30 frames are never evicted (G1/E1). An old grid
   * tile whose only resident children are old exact tiles is freed together with
   * them: exact tiles have their own budget, and while that has room they would
   * otherwise pin their grid ancestors until every layer is stuck. If too
   * little can be freed the caller's allocation still fails; the caller then
   * drops the tile and asks the loader to back off (no fetch loop).
   */
  evict(
    isRoot: (idx: number) => boolean,
    freed: (e: CacheEntry) => void,
    need: { gridLayers?: number; exactBytes?: number } = {},
  ): void {
    const gNeed = need.gridLayers ?? 0;
    const eNeed = need.exactBytes ?? 0;
    const gridTrigger = this.gridLayersUsed + gNeed > this.budgets.maxGridLayers;
    const exactTrigger = this.exactBytesUsed + eNeed > this.budgets.maxExactBytes;
    if (!gridTrigger && !exactTrigger) return;
    const old = (e: CacheEntry): boolean => e.lastUsedFrame < this.frame - KEEP_FRAMES; // used within 30 frames: pinned (E1/G1)
    const candidates = [...this.entries.values()].filter(
      (e) => !isRoot(e.idx) && old(e) && this.residentChildren(e).every((c) => c.kind === "exact" && old(c)),
    );
    candidates.sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
    for (const e of candidates) {
      const gridOk = this.gridLayersUsed + gNeed <= this.budgets.maxGridLayers * 0.9;
      const exactOk = this.exactBytesUsed + eNeed <= this.budgets.maxExactBytes * 0.9;
      if (gridOk && exactOk) break;
      if (e.kind === "grid" ? gridOk : exactOk) continue;
      for (const c of this.residentChildren(e)) this.remove(c.idx, freed); // children first (B7)
      this.remove(e.idx, freed);
    }
  }

  private residentChildren(e: CacheEntry): CacheEntry[] {
    const kids: CacheEntry[] = [];
    for (let c = e.firstChild; c < e.firstChild + e.childCount; c++) {
      const k = this.entries.get(c);
      if (k) kids.push(k);
    }
    return kids;
  }
}
