// MS2 sections of format v0.2 (PLAN_MS2_VIEW 1.2, mirrors crates/lcms-core/src/format.rs).
// Little-endian throughout; tolerant fixed-record rule as for TIDX/SCAN.

import {
  decodeIntColumn,
  decodeMzColumn,
  f64At,
  PACK_VERSION,
} from "./pack.ts";

export const M2IX_RECORD_SIZE = 56;
export const M2BK_RECORD_SIZE = 32;
export const M2WN_RECORD_SIZE = 16;

export const MS2_FLAG_CENTROID = 1;
export const MS2_FLAG_PEAKS = 2;
export const MS2_FLAG_TARGET = 4;
export const MS2_NO_WINDOW = 0xffff;
export const MS2_NO_PARENT = 0xffffffff;
export const MS2_NO_BLOCK = 0xffffffff;

export interface Ms2Index {
  count: number;
  rt: Float64Array;
  precursorMz: Float64Array;
  isoLo: Float32Array;
  isoHi: Float32Array;
  spectrumIndex: Uint32Array;
  parentIndex: Uint32Array;
  window: Uint16Array;
  charge: Uint8Array;
  flags: Uint8Array;
  block: Uint32Array;
  firstPeak: Uint32Array;
  nPeaks: Uint32Array;
  collisionEnergy: Float32Array;
  precursorIntensity: Float32Array;
}

export interface Ms2Block {
  offset: number;
  length: number;
  rawLength: number;
  firstSpectrum: number;
  spectrumCount: number;
  peakCount: number;
  encoding: number;
}

export interface Ms2Spectrum {
  i: number;
  mz: Float64Array;
  intensity: Float32Array;
  centroid: boolean;
}

export function decodeM2ix(buf: ArrayBuffer): Ms2Index {
  const v = new DataView(buf);
  if (buf.byteLength < 8) throw new Error("M2IX: truncated header");
  const count = v.getUint32(0, true);
  const stored = v.getUint32(4, true);
  if (stored < M2IX_RECORD_SIZE) {
    throw new Error(`M2IX: record_size ${stored} < ${M2IX_RECORD_SIZE}`);
  }
  if (buf.byteLength !== 8 + count * stored) {
    throw new Error(`M2IX: ${count} records of ${stored} do not fill ${buf.byteLength - 8} bytes`);
  }
  const ix: Ms2Index = {
    count,
    rt: new Float64Array(count),
    precursorMz: new Float64Array(count),
    isoLo: new Float32Array(count),
    isoHi: new Float32Array(count),
    spectrumIndex: new Uint32Array(count),
    parentIndex: new Uint32Array(count),
    window: new Uint16Array(count),
    charge: new Uint8Array(count),
    flags: new Uint8Array(count),
    block: new Uint32Array(count),
    firstPeak: new Uint32Array(count),
    nPeaks: new Uint32Array(count),
    collisionEnergy: new Float32Array(count),
    precursorIntensity: new Float32Array(count),
  };
  for (let i = 0; i < count; i++) {
    const b = 8 + i * stored;
    ix.rt[i] = v.getFloat64(b, true);
    ix.precursorMz[i] = v.getFloat64(b + 8, true);
    ix.isoLo[i] = v.getFloat32(b + 16, true);
    ix.isoHi[i] = v.getFloat32(b + 20, true);
    ix.spectrumIndex[i] = v.getUint32(b + 24, true);
    ix.parentIndex[i] = v.getUint32(b + 28, true);
    ix.window[i] = v.getUint16(b + 32, true);
    ix.charge[i] = v.getUint8(b + 34);
    ix.flags[i] = v.getUint8(b + 35);
    ix.block[i] = v.getUint32(b + 36, true);
    ix.firstPeak[i] = v.getUint32(b + 40, true);
    ix.nPeaks[i] = v.getUint32(b + 44, true);
    ix.collisionEnergy[i] = v.getFloat32(b + 48, true);
    ix.precursorIntensity[i] = v.getFloat32(b + 52, true);
  }
  return ix;
}

export function decodeM2bk(buf: ArrayBuffer): Ms2Block[] {
  const v = new DataView(buf);
  if (buf.byteLength < 8) throw new Error("M2BK: truncated header");
  const count = v.getUint32(0, true);
  const stored = v.getUint32(4, true);
  if (stored < M2BK_RECORD_SIZE) {
    throw new Error(`M2BK: record_size ${stored} < ${M2BK_RECORD_SIZE}`);
  }
  if (buf.byteLength !== 8 + count * stored) {
    throw new Error(`M2BK: ${count} records of ${stored} do not fill ${buf.byteLength - 8} bytes`);
  }
  const blocks: Ms2Block[] = [];
  for (let i = 0; i < count; i++) {
    const b = 8 + i * stored;
    blocks.push({
      offset: Number(v.getBigUint64(b, true)),
      length: v.getUint32(b + 8, true),
      rawLength: v.getUint32(b + 12, true),
      firstSpectrum: v.getUint32(b + 16, true),
      spectrumCount: v.getUint32(b + 20, true),
      peakCount: v.getUint32(b + 24, true),
      encoding: v.getUint8(b + 28),
    });
  }
  return blocks;
}

export function decodeM2wn(buf: ArrayBuffer): { lo: Float64Array; hi: Float64Array } {
  const v = new DataView(buf);
  if (buf.byteLength < 8) throw new Error("M2WN: truncated header");
  const count = v.getUint32(0, true);
  const stored = v.getUint32(4, true);
  if (stored < M2WN_RECORD_SIZE) {
    throw new Error(`M2WN: record_size ${stored} < ${M2WN_RECORD_SIZE}`);
  }
  if (buf.byteLength !== 8 + count * stored) {
    throw new Error(`M2WN: ${count} records of ${stored} do not fill ${buf.byteLength - 8} bytes`);
  }
  const lo = new Float64Array(count);
  const hi = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    lo[i] = v.getFloat64(8 + i * stored, true);
    hi[i] = v.getFloat64(8 + i * stored + 8, true);
  }
  return { lo, hi };
}

/** SIDS: variable-length records; returns native id -> spectrum_index. */
export function decodeSids(buf: ArrayBuffer): Map<string, number> {
  const v = new DataView(buf);
  const bytes = new Uint8Array(buf);
  if (buf.byteLength < 8) throw new Error("SIDS: truncated header");
  const count = v.getUint32(0, true);
  const recordSize = v.getUint32(4, true);
  if (recordSize !== 0) throw new Error(`SIDS: record_size ${recordSize} != 0`);
  const out = new Map<string, number>();
  let p = 8;
  let last = -1;
  const dec = new TextDecoder("utf-8", { fatal: false });
  for (let i = 0; i < count; i++) {
    if (p + 6 > buf.byteLength) throw new Error("SIDS: truncated record");
    const spectrumIndex = v.getUint32(p, true);
    const len = v.getUint16(p + 4, true);
    p += 6;
    if (p + len > buf.byteLength) throw new Error("SIDS: truncated id bytes");
    if (spectrumIndex <= last) throw new Error("SIDS: spectrum_index not ascending");
    last = spectrumIndex;
    out.set(dec.decode(bytes.subarray(p, p + len)), spectrumIndex);
    p += len;
  }
  if (p !== buf.byteLength) throw new Error(`SIDS: ${buf.byteLength - p} trailing bytes`);
  return out;
}

/** Decode one M2BK payload (after inflation): peak_count x f64 m/z, then f32. */
export function decodeMs2BlockPeaks(
  buf: ArrayBuffer,
  peakCount: number,
): { mz: Float64Array; inten: Float32Array } {
  const need = peakCount * 12;
  if (buf.byteLength !== need) {
    throw new Error(`M2BK payload: ${buf.byteLength} bytes, expected ${need} for ${peakCount} peaks`);
  }
  const v = new DataView(buf);
  const mz = new Float64Array(peakCount);
  const inten = new Float32Array(peakCount);
  for (let i = 0; i < peakCount; i++) {
    mz[i] = v.getFloat64(i * 8, true);
    inten[i] = v.getFloat32(peakCount * 8 + i * 4, true);
  }
  return { mz, inten };
}

/** binary search: first index with rt >= target (Ms2Index rt is ascending per write order) */
export function lowerBoundRt(rt: Float64Array, target: number): number {
  let lo = 0;
  let hi = rt.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rt[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Decode one encoding-2 M2BK payload (after inflate), PLAN_COMPRESS 1.4. */
export function decodeMs2BlockPeaksPacked(
  buf: ArrayBuffer,
  peakCount: number,
): { mz: Float64Array; inten: Float32Array } {
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength < 8) throw new Error("packed M2BK payload: truncated header");
  const v = new DataView(buf);
  const version = v.getUint8(0);
  if (version !== PACK_VERSION) {
    throw new Error(`stored in a newer packing (${version})`);
  }
  const mzKind = v.getUint8(1);
  const intKind = v.getUint8(2);
  if (v.getUint8(3) !== 0) throw new Error("packed M2BK payload: reserved not zero");
  const count = v.getUint32(4, true);
  if (count !== peakCount) {
    throw new Error(`packed M2BK payload: peak_count ${count} != table ${peakCount}`);
  }
  let off = 8;
  let l0 = 0;
  let step = 0;
  if (intKind === 1) {
    l0 = f64At(bytes, off);
    step = f64At(bytes, off + 8);
    off += 16;
  }
  const mz = decodeMzColumn(bytes, off, mzKind, count);
  off += count * (mzKind === 1 ? 4 : 8);
  const inten = decodeIntColumn(bytes, off, intKind, count, l0, step);
  off += count * (intKind === 1 ? 2 : 4);
  if (buf.byteLength !== off) {
    throw new Error(`packed M2BK payload: ${buf.byteLength} bytes, expected ${off}`);
  }
  return { mz, inten };
}
