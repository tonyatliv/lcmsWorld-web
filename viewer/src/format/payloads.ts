import { FormatError } from "./header.ts";

export interface GridTile {
  w: number;
  h: number;
  /** centre time of each row, seconds relative to the tile's rt_min */
  rowRt: Float32Array;
  /** row-major, index = row*w + col */
  value: Float32Array;
}

export function decodeGridTile(payload: Uint8Array): GridTile {
  const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (payload.byteLength < 8) throw new FormatError("grid: truncated header");
  const w = v.getUint16(0, true);
  const h = v.getUint16(2, true);
  if (w === 0 || h === 0) throw new FormatError("grid tile with zero width or height");
  const need = 8 + 4 * h + 4 * w * h;
  if (payload.byteLength !== need) {
    throw new FormatError(`grid: ${payload.byteLength} bytes, expected ${need}`);
  }
  const rowRt = new Float32Array(h);
  for (let i = 0; i < h; i++) rowRt[i] = v.getFloat32(8 + 4 * i, true);
  const value = new Float32Array(w * h);
  const base = 8 + 4 * h;
  for (let i = 0; i < value.length; i++) value[i] = v.getFloat32(base + 4 * i, true);
  return { w, h, rowRt, value };
}

export interface ExactScan {
  scanId: number;
  pointOffset: number;
  pointCount: number;
}

export interface ExactTile {
  scans: ExactScan[];
  mz: Float64Array;
  intensity: Float32Array;
  ghostMz: Float64Array | null;
  ghostIntensity: Float32Array | null;
}

export function decodeExactTile(payload: Uint8Array): ExactTile {
  const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (payload.byteLength < 8) throw new FormatError("exact: truncated header");
  const nScans = v.getUint32(0, true);
  const nPoints = v.getUint32(4, true);
  const recBytes = nScans * 12;
  const recordsEnd = 8 + recBytes;
  if (payload.byteLength < recordsEnd) {
    throw new FormatError(`exact: scan records need ${recordsEnd} bytes, got ${payload.byteLength}`);
  }
  const scans: ExactScan[] = [];
  let lastScanId = -1;
  for (let i = 0; i < nScans; i++) {
    const b = 8 + i * 12;
    const scanId = v.getUint32(b + 0, true);
    const pointOffset = v.getUint32(b + 4, true);
    const pointCount = v.getUint32(b + 8, true);
    if (scanId <= lastScanId) throw new FormatError("exact tile scan ids are not ascending");
    lastScanId = scanId;
    if (pointOffset + pointCount > nPoints) {
      throw new FormatError(
        `exact: scan ${scanId} points ${pointOffset}+${pointCount} exceed ${nPoints}`,
      );
    }
    scans.push({ scanId, pointOffset, pointCount });
  }
  const dataStart = Math.ceil(recordsEnd / 8) * 8;
  const need = dataStart + 8 * nPoints + 4 * nPoints;
  const ghostStart = Math.ceil(need / 8) * 8;
  const needGhost = ghostStart + 12 * nScans;
  if (payload.byteLength !== need && payload.byteLength !== needGhost) {
    throw new FormatError(`exact: ${payload.byteLength} bytes, expected ${need} or ${needGhost}`);
  }
  const mz = new Float64Array(nPoints);
  for (let i = 0; i < nPoints; i++) mz[i] = v.getFloat64(dataStart + 8 * i, true);
  const intStart = dataStart + 8 * nPoints;
  const intensity = new Float32Array(nPoints);
  for (let i = 0; i < nPoints; i++) intensity[i] = v.getFloat32(intStart + 4 * i, true);
  let ghostMz: Float64Array | null = null;
  let ghostIntensity: Float32Array | null = null;
  if (payload.byteLength === needGhost && nScans > 0) {
    ghostMz = new Float64Array(nScans);
    ghostIntensity = new Float32Array(nScans);
    for (let i = 0; i < nScans; i++) ghostMz[i] = v.getFloat64(ghostStart + 8 * i, true);
    const gi = ghostStart + 8 * nScans;
    for (let i = 0; i < nScans; i++) ghostIntensity[i] = v.getFloat32(gi + 4 * i, true);
  }
  return { scans, mz, intensity, ghostMz, ghostIntensity };
}
