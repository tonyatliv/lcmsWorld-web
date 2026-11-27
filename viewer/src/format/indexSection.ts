// Inflate + decode of the two index sections read at open (TIDX, SCAN).
// Shared by the inline path in open.ts and the off-thread path
// (workers/indexWorker.ts), so both produce the same result and errors.
import { unzlibSync } from "fflate";
import { ENCODING_ZLIB, FormatError } from "./header.ts";
import { decodeScans, type ScanTable } from "./scans.ts";
import { decodeTidx, type TileIndex } from "./tidx.ts";

export type IndexTag = "TIDX" | "SCAN";

export interface IndexSectionInput {
  tag: IndexTag;
  /** Stored bytes as read from the file (zlib or raw, per `encoding`). */
  stored: ArrayBuffer;
  encoding: number;
  rawLength: number;
}

export type IndexSection =
  | { tag: "TIDX"; tidx: TileIndex }
  | { tag: "SCAN"; scans: ScanTable };

/** Decodes TIDX or SCAN. Lives here so an off-thread decoder can reuse it. */
export type IndexSectionDecoder = (input: IndexSectionInput) => Promise<IndexSection>;

/** Inflate (if zlib) and check the length, exactly as `LcmsFile.section` does. */
export function inflateSection(
  tag: string,
  stored: ArrayBuffer,
  encoding: number,
  rawLength: number,
): ArrayBuffer {
  if (encoding !== ENCODING_ZLIB) return stored;
  const out = unzlibSync(new Uint8Array(stored));
  if (out.byteLength !== rawLength) {
    throw new FormatError(`section ${tag}: inflated ${out.byteLength}, expected ${rawLength}`);
  }
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

export function decodeIndexSection(input: IndexSectionInput): IndexSection {
  const raw = inflateSection(input.tag, input.stored, input.encoding, input.rawLength);
  return input.tag === "TIDX"
    ? { tag: "TIDX", tidx: decodeTidx(raw) }
    : { tag: "SCAN", scans: decodeScans(raw) };
}

/** The default decoder: on the calling thread. */
export const decodeIndexSectionInline: IndexSectionDecoder = (input) =>
  Promise.resolve(decodeIndexSection(input));

/** The typed-array buffers of a decoded section, for a zero-copy transfer. */
export function indexSectionTransferables(s: IndexSection): ArrayBuffer[] {
  const obj = s.tag === "TIDX" ? s.tidx : s.scans;
  const out: ArrayBuffer[] = [];
  for (const v of Object.values(obj)) {
    if (ArrayBuffer.isView(v) && v.buffer instanceof ArrayBuffer) out.push(v.buffer);
  }
  return out;
}
