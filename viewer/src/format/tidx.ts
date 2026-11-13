import { FormatError, TIDX_RECORD_SIZE, TILE_KIND_EXACT, TILE_KIND_GRID } from "./header.ts";

/**
 * TIDX as struct-of-arrays typed arrays (B7/S6): one entry per tile, BFS order,
 * roots first. u64 offsets live in Float64Array (exact below 2^53).
 */
export interface TileIndex {
  tileCount: number;
  rootCount: number;
  offset: Float64Array;
  length: Uint32Array;
  rawLength: Uint32Array;
  kind: Uint8Array;
  encoding: Uint8Array;
  level: Uint16Array;
  firstChild: Uint32Array;
  childCount: Uint16Array;
  gridW: Uint16Array;
  gridH: Uint16Array;
  mzMin: Float64Array;
  mzMax: Float64Array;
  rtMin: Float64Array;
  rtMax: Float64Array;
  maxIntensity: Float32Array;
  nPoints: Uint32Array;
}

export function decodeTidx(buf: ArrayBuffer): TileIndex {
  const v = new DataView(buf);
  if (buf.byteLength < 16) throw new FormatError("TIDX: truncated header");
  const tileCount = v.getUint32(0, true);
  const rootCount = v.getUint32(4, true);
  const recordSize = v.getUint32(8, true);
  if (recordSize !== TIDX_RECORD_SIZE) {
    throw new FormatError(`TIDX: record_size ${recordSize}, expected ${TIDX_RECORD_SIZE}`);
  }
  if (buf.byteLength !== 16 + tileCount * TIDX_RECORD_SIZE) {
    throw new FormatError(`TIDX: ${buf.byteLength} bytes, expected ${16 + tileCount * TIDX_RECORD_SIZE}`);
  }
  if (rootCount > tileCount) throw new FormatError("TIDX: root_count > tile_count");
  const n = tileCount;
  const t: TileIndex = {
    tileCount,
    rootCount,
    offset: new Float64Array(n),
    length: new Uint32Array(n),
    rawLength: new Uint32Array(n),
    kind: new Uint8Array(n),
    encoding: new Uint8Array(n),
    level: new Uint16Array(n),
    firstChild: new Uint32Array(n),
    childCount: new Uint16Array(n),
    gridW: new Uint16Array(n),
    gridH: new Uint16Array(n),
    mzMin: new Float64Array(n),
    mzMax: new Float64Array(n),
    rtMin: new Float64Array(n),
    rtMax: new Float64Array(n),
    maxIntensity: new Float32Array(n),
    nPoints: new Uint32Array(n),
  };
  for (let i = 0; i < n; i++) {
    const b = 16 + i * TIDX_RECORD_SIZE;
    const kind = v.getUint8(b + 16);
    if (kind !== TILE_KIND_GRID && kind !== TILE_KIND_EXACT) {
      throw new FormatError(`tile ${i}: kind ${kind} is not one of grid/exact`);
    }
    t.offset[i] = Number(v.getBigUint64(b + 0, true));
    t.length[i] = v.getUint32(b + 8, true);
    t.rawLength[i] = v.getUint32(b + 12, true);
    t.kind[i] = kind;
    t.encoding[i] = v.getUint8(b + 17);
    t.level[i] = v.getUint16(b + 18, true);
    t.firstChild[i] = v.getUint32(b + 20, true);
    t.childCount[i] = v.getUint16(b + 24, true);
    t.gridW[i] = v.getUint16(b + 26, true);
    t.gridH[i] = v.getUint16(b + 28, true);
    t.mzMin[i] = v.getFloat64(b + 32, true);
    t.mzMax[i] = v.getFloat64(b + 40, true);
    t.rtMin[i] = v.getFloat64(b + 48, true);
    t.rtMax[i] = v.getFloat64(b + 56, true);
    t.maxIntensity[i] = v.getFloat32(b + 64, true);
    t.nPoints[i] = v.getUint32(b + 68, true);
  }
  return t;
}
