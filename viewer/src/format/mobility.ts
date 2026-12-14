// Ion-mobility sections MOBX and MOIM of format v0.4 (PLAN_MOBILITY 1.2, 1.3, 3.1).
// Little-endian throughout; tolerant fixed-record rule for MOBX (record_size >= 32).

import { FormatError } from "./header.ts";

export const MOBX_RECORD_SIZE = 32;

export interface MobilityRecord {
  scanId: number;
  nPoints: number;
  offset: number;
  length: number;
  rawLength: number;
  maxIntensity: number;
  encoding: number;
}

export function decodeMobx(buf: ArrayBuffer): MobilityRecord[] {
  if (buf.byteLength < 8) throw new FormatError("MOBX: truncated header");
  const v = new DataView(buf);
  const count = v.getUint32(0, true);
  const stored = v.getUint32(4, true);
  if (stored < MOBX_RECORD_SIZE) {
    throw new FormatError(`MOBX: record_size ${stored} < ${MOBX_RECORD_SIZE}`);
  }
  if (buf.byteLength !== 8 + count * stored) {
    throw new FormatError(
      `MOBX: ${count} records of ${stored} do not fill ${buf.byteLength - 8} bytes`,
    );
  }
  const records: MobilityRecord[] = new Array<MobilityRecord>(count);
  for (let i = 0; i < count; i++) {
    const b = 8 + i * stored;
    records[i] = {
      scanId: v.getUint32(b, true),
      nPoints: v.getUint32(b + 4, true),
      offset: Number(v.getBigUint64(b + 8, true)),
      length: v.getUint32(b + 16, true),
      rawLength: v.getUint32(b + 20, true),
      maxIntensity: v.getFloat32(b + 24, true),
      encoding: v.getUint8(b + 28),
    };
  }
  return records;
}

export function decodeMoim(buf: ArrayBuffer): Float64Array {
  if (buf.byteLength % 8 !== 0) {
    throw new FormatError(`MOIM: byte length ${buf.byteLength} is not a multiple of 8`);
  }
  const count = buf.byteLength / 8;
  const v = new DataView(buf);
  const out = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = v.getFloat64(i * 8, true);
  }
  return out;
}
