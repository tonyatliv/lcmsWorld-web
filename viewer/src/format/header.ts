// Mirrors crates/lcms-core/src/format.rs (PLAN.md B4). Little-endian throughout.

export const MAGIC = "LCMSWEB\0";
export const FORMAT_VERSION = 1;
export const HEADER_SIZE = 64;
export const DIR_ENTRY_SIZE = 32;
export const TIDX_RECORD_SIZE = 80;
export const SCAN_RECORD_SIZE = 32;
export const ENCODING_RAW = 0;
export const ENCODING_ZLIB = 1;
export const ENCODING_PACK = 2;
export const TILE_KIND_GRID = 0;
export const TILE_KIND_EXACT = 1;
export const FLAG_BUILD_COMPLETE = 1;

export interface Header {
  version: number;
  headerSize: number;
  directoryOffset: number;
  directoryLength: number;
  sectionCount: number;
  fileLength: number;
  flags: number;
  tailOffset: number;
  minorVersion: number;
  /** C2/1.3 (minor >= 2): tail write counter, 1 for the first tail written. */
  generation: number;
  /** C2/1.3 (minor >= 2): CRC-32 of the directory bytes; 0 in older files. */
  dirCrc32: number;
}

export class FormatError extends Error {}

export function decodeHeader(buf: ArrayBuffer): Header {
  if (buf.byteLength < HEADER_SIZE) {
    throw new FormatError(`header: expected ${HEADER_SIZE} bytes, got ${buf.byteLength}`);
  }
  const v = new DataView(buf);
  let magic = "";
  for (let i = 0; i < 8; i++) magic += String.fromCharCode(v.getUint8(i));
  if (magic !== MAGIC) throw new FormatError("bad magic: not an LCMSWEB file");
  const version = v.getUint32(8, true);
  // K2b: a major version we know nothing about is refused; ANY minor version of
  // a known major version is accepted (tolerant reader rule A1).
  if (version > FORMAT_VERSION) {
    throw new FormatError(`this file needs a newer viewer (format ${version})`);
  }
  if (version < FORMAT_VERSION) {
    throw new FormatError(`unsupported format version ${version}`);
  }
  const headerSize = v.getUint32(12, true);
  if (headerSize !== HEADER_SIZE) throw new FormatError(`bad header size ${headerSize}`);
  return {
    version,
    headerSize,
    directoryOffset: Number(v.getBigUint64(16, true)),
    directoryLength: v.getUint32(24, true),
    sectionCount: v.getUint32(28, true),
    fileLength: Number(v.getBigUint64(32, true)),
    flags: v.getUint32(40, true),
    tailOffset: Number(v.getBigUint64(44, true)),
    minorVersion: v.getUint32(52, true),
    generation: v.getUint32(56, true),
    dirCrc32: v.getUint32(60, true),
  };
}

export function headerText(h: Header): string {
  return `version ${h.version}, flags ${h.flags}, file ${h.fileLength} bytes, ` +
    `directory ${h.directoryOffset}+${h.directoryLength}, sections ${h.sectionCount}`;
}
