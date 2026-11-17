import { FormatError, SCAN_RECORD_SIZE } from "./header.ts";

/** SCAN table as struct-of-arrays typed arrays (S6). */
export interface ScanTable {
  scanCount: number;
  rt: Float64Array;
  rtEnd: Float64Array;
  spectrumIndex: Uint32Array;
  nPoints: Uint32Array;
  tic: Float32Array;
  flags: Uint32Array;
}

export function decodeScans(buf: ArrayBuffer): ScanTable {
  const v = new DataView(buf);
  if (buf.byteLength < 8) throw new FormatError("SCAN: truncated header");
  const scanCount = v.getUint32(0, true);
  const recordSize = v.getUint32(4, true);
  // K2b rule A2: a LARGER record_size means future fields; step by the stored
  // size and read only the first 32 bytes of each record.
  if (recordSize < SCAN_RECORD_SIZE) {
    throw new FormatError(`SCAN: record_size ${recordSize}, expected ${SCAN_RECORD_SIZE}`);
  }
  if (buf.byteLength !== 8 + scanCount * recordSize) {
    throw new FormatError(
      `SCAN: ${buf.byteLength} bytes, expected ${8 + scanCount * recordSize}`,
    );
  }
  const rt = new Float64Array(scanCount);
  const rtEnd = new Float64Array(scanCount);
  const spectrumIndex = new Uint32Array(scanCount);
  const nPoints = new Uint32Array(scanCount);
  const tic = new Float32Array(scanCount);
  const flags = new Uint32Array(scanCount); // K2b part B: bit 0 valid, bit 1 centroid
  for (let i = 0; i < scanCount; i++) {
    const b = 8 + i * recordSize;
    rt[i] = v.getFloat64(b + 0, true);
    rtEnd[i] = v.getFloat64(b + 8, true);
    spectrumIndex[i] = v.getUint32(b + 16, true);
    nPoints[i] = v.getUint32(b + 20, true);
    tic[i] = v.getFloat32(b + 24, true);
    flags[i] = v.getUint32(b + 28, true);
  }
  return { scanCount, rt, rtEnd, spectrumIndex, nPoints, tic, flags };
}
