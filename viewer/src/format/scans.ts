import { FormatError, SCAN_RECORD_SIZE } from "./header.ts";

/** SCAN table as struct-of-arrays typed arrays (S6). */
export interface ScanTable {
  scanCount: number;
  rt: Float64Array;
  rtEnd: Float64Array;
  spectrumIndex: Uint32Array;
  nPoints: Uint32Array;
  tic: Float32Array;
}

export function decodeScans(buf: ArrayBuffer): ScanTable {
  const v = new DataView(buf);
  if (buf.byteLength < 8) throw new FormatError("SCAN: truncated header");
  const scanCount = v.getUint32(0, true);
  const recordSize = v.getUint32(4, true);
  if (recordSize !== SCAN_RECORD_SIZE) {
    throw new FormatError(`SCAN: record_size ${recordSize}, expected ${SCAN_RECORD_SIZE}`);
  }
  if (buf.byteLength !== 8 + scanCount * SCAN_RECORD_SIZE) {
    throw new FormatError(
      `SCAN: ${buf.byteLength} bytes, expected ${8 + scanCount * SCAN_RECORD_SIZE}`,
    );
  }
  const rt = new Float64Array(scanCount);
  const rtEnd = new Float64Array(scanCount);
  const spectrumIndex = new Uint32Array(scanCount);
  const nPoints = new Uint32Array(scanCount);
  const tic = new Float32Array(scanCount);
  for (let i = 0; i < scanCount; i++) {
    const b = 8 + i * SCAN_RECORD_SIZE;
    rt[i] = v.getFloat64(b + 0, true);
    rtEnd[i] = v.getFloat64(b + 8, true);
    spectrumIndex[i] = v.getUint32(b + 16, true);
    nPoints[i] = v.getUint32(b + 20, true);
    tic[i] = v.getFloat32(b + 24, true);
  }
  return { scanCount, rt, rtEnd, spectrumIndex, nPoints, tic };
}
