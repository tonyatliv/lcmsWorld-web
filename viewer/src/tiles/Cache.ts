import type { TileBuffers } from "../render/ExactRenderer.ts";
import type { FetchOk } from "../workers/tileWorker.ts";

export interface CacheEntry {
  idx: number;
  kind: "grid" | "exact";
  firstChild: number;
  childCount: number;
  lastDrawnFrame: number;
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

  markDrawn(idx: number): void {
    const e = this.entries.get(idx);
    if (e) e.lastDrawnFrame = this.frame;
  }

  beginFrame(frame: number): void {
    this.frame = frame;
  }

  /** Install a completed fetch (idempotent). */
  insert(entry: Omit<CacheEntry, "lastDrawnFrame" | "gpuBytes">): void {
    if (this.entries.has(entry.idx)) return;
    const gpuBytes =
      entry.kind === "grid" ? 128 * 64 * 4 + 64 * 4 : entry.cpu?.instances?.byteLength ?? 0;
    const full: CacheEntry = { ...entry, gpuBytes, lastDrawnFrame: this.frame };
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
   * B7 eviction: when over budget, evict least-recently-drawn tiles that have
   * no resident children (roots are pinned), down to 90 % of each budget.
   */
  evict(isRoot: (idx: number) => boolean, freed: (e: CacheEntry) => void): void {
    const gridOver = this.gridLayersUsed > this.budgets.maxGridLayers;
    const exactOver = this.exactBytesUsed > this.budgets.maxExactBytes;
    if (!gridOver && !exactOver) return;
    const candidates = [...this.entries.values()].filter(
      (e) => !isRoot(e.idx) && !this.hasResidentChildren(e),
    );
    candidates.sort((a, b) => a.lastDrawnFrame - b.lastDrawnFrame);
    for (const e of candidates) {
      const gridOk = this.gridLayersUsed <= this.budgets.maxGridLayers * 0.9;
      const exactOk = this.exactBytesUsed <= this.budgets.maxExactBytes * 0.9;
      if (gridOk && exactOk) break;
      if (e.kind === "grid" ? gridOk : exactOk) continue;
      this.remove(e.idx, freed);
    }
  }

  private hasResidentChildren(e: CacheEntry): boolean {
    for (let c = e.firstChild; c < e.firstChild + e.childCount; c++) {
      if (this.entries.has(c)) return true;
    }
    return false;
  }
}
