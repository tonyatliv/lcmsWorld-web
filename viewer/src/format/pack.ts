// PLAN_COMPRESS 1.3 column codecs - decode only. Mirrors crates/lcms-core/src/pack.rs.
// All integers little-endian; "byte planes of width W" puts all byte-0s first.
// TS has no u64: f64 columns are delta-summed in two u32 halves with carry.

import { FormatError } from "./header.ts";

export const PACK_VERSION = 1;
export const KIND_F64 = 0;
export const KIND_F32 = 1;

const scratch = new DataView(new ArrayBuffer(8));

function f64FromBits(lo: number, hi: number): number {
  scratch.setUint32(0, lo, true);
  scratch.setUint32(4, hi, true);
  return scratch.getFloat64(0, true);
}

function f32FromBits(bits: number): number {
  scratch.setUint32(0, bits, true);
  scratch.setUint32(4, 0, true);
  return scratch.getFloat32(0, true);
}

/** Un-interleave n words of width W from byte planes into a flat word buffer. */
function unplanes(bytes: Uint8Array, off: number, n: number, w: number): Uint8Array {
  const out = new Uint8Array(n * w);
  for (let k = 0; k < w; k++) {
    const src = bytes.subarray(off + k * n, off + (k + 1) * n);
    if (src.length !== n) throw new FormatError("packed column: truncated byte plane");
    for (let i = 0; i < n; i++) out[i * w + k] = src[i];
  }
  return out;
}

/**
 * Decode one m/z column (1.3): undo byte planes, prefix-sum wrapping,
 * reinterpret bits. Occupies `bytes[off .. off + width*n]`.
 */
export function decodeMzColumn(bytes: Uint8Array, off: number, kind: number, n: number): Float64Array {
  if (kind !== KIND_F64 && kind !== KIND_F32) {
    throw new FormatError(`packed m/z: bad mz_kind ${kind}`);
  }
  const w = kind === KIND_F32 ? 4 : 8;
  const words = unplanes(bytes, off, n, w);
  const v = new DataView(words.buffer);
  const out = new Float64Array(n);
  if (kind === KIND_F32) {
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc = (acc + v.getUint32(i * 4, true)) >>> 0;
      out[i] = f32FromBits(acc);
    }
  } else {
    let accLo = 0;
    let accHi = 0;
    for (let i = 0; i < n; i++) {
      const dLo = v.getUint32(i * 8, true);
      const dHi = v.getUint32(i * 8 + 4, true);
      const lo = (accLo + dLo) >>> 0;
      const carry = lo < accLo ? 1 : 0;
      accLo = lo;
      accHi = (accHi + dHi + carry) >>> 0;
      out[i] = f64FromBits(accLo, accHi);
    }
  }
  return out;
}

/**
 * Decode one intensity column (1.3).
 * `kind 0`: lossless f32 planes. `kind 1`: u16 codes with f64 L0/step.
 */
export function decodeIntColumn(
  bytes: Uint8Array,
  off: number,
  kind: number,
  n: number,
  l0 = 0,
  step = 0,
): Float32Array {
  const out = new Float32Array(n);
  if (kind === 0) {
    const words = unplanes(bytes, off, n, 4);
    const v = new DataView(words.buffer);
    for (let i = 0; i < n; i++) out[i] = v.getFloat32(i * 4, true);
    return out;
  }
  if (kind !== 1) throw new FormatError(`packed intensity: bad int_kind ${kind}`);
  const words = unplanes(bytes, off, n, 2);
  const v = new DataView(words.buffer);
  for (let i = 0; i < n; i++) {
    const q = v.getUint16(i * 2, true);
    out[i] = q === 0 ? 0 : Math.fround(Math.exp(l0 + (q - 1) * step));
  }
  return out;
}

/** Read an f64 little-endian at a byte offset. */
export function f64At(bytes: Uint8Array, off: number): number {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return v.getFloat64(off, true);
}
