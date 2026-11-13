import { TILE_KIND_EXACT, TILE_KIND_GRID } from "../format/header.ts";
import type { TileIndex } from "../format/tidx.ts";

export const NO_CHILD = 0xffffffff;

/** Read-only accessors over the TIDX struct-of-arrays (S6). */
export class TileTree {
  private readonly t: TileIndex;

  constructor(t: TileIndex) {
    this.t = t;
  }

  get tileCount(): number {
    return this.t.tileCount;
  }

  get rootCount(): number {
    return this.t.rootCount;
  }

  isGrid(i: number): boolean {
    return this.t.kind[i] === TILE_KIND_GRID;
  }

  isExact(i: number): boolean {
    return this.t.kind[i] === TILE_KIND_EXACT;
  }

  level(i: number): number {
    return this.t.level[i];
  }

  bbox(i: number): { mzMin: number; mzMax: number; rtMin: number; rtMax: number } {
    return {
      mzMin: this.t.mzMin[i],
      mzMax: this.t.mzMax[i],
      rtMin: this.t.rtMin[i],
      rtMax: this.t.rtMax[i],
    };
  }

  /** Inclusive start index of the contiguous children range, or null if none. */
  children(i: number): { first: number; count: number } | null {
    const c = this.t.childCount[i];
    if (c === 0) return null;
    return { first: this.t.firstChild[i], count: c };
  }

  nPoints(i: number): number {
    return this.t.nPoints[i];
  }

  maxIntensity(i: number): number {
    return this.t.maxIntensity[i];
  }
}
