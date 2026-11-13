import { DIR_ENTRY_SIZE, ENCODING_RAW, ENCODING_ZLIB, FormatError } from "./header.ts";

export interface DirEntry {
  tag: string;
  encoding: number;
  offset: number;
  length: number;
  rawLength: number;
}

export function decodeDir(buf: ArrayBuffer): DirEntry[] {
  if (buf.byteLength % DIR_ENTRY_SIZE !== 0) {
    throw new FormatError(`directory: ${buf.byteLength} bytes is not a multiple of ${DIR_ENTRY_SIZE}`);
  }
  const v = new DataView(buf);
  const out: DirEntry[] = [];
  for (let i = 0; i < buf.byteLength / DIR_ENTRY_SIZE; i++) {
    const b = i * DIR_ENTRY_SIZE;
    let tag = "";
    for (let k = 0; k < 4; k++) tag += String.fromCharCode(v.getUint8(b + k));
    const encoding = v.getUint32(b + 4, true);
    if (encoding !== ENCODING_RAW && encoding !== ENCODING_ZLIB) {
      throw new FormatError(`encoding ${encoding} is not one of raw/zlib`);
    }
    out.push({
      tag,
      encoding,
      offset: Number(v.getBigUint64(b + 8, true)),
      length: Number(v.getBigUint64(b + 16, true)),
      rawLength: Number(v.getBigUint64(b + 24, true)),
    });
  }
  return out;
}
