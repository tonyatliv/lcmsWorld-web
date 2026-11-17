import { unzlibSync } from "fflate";
import type { ByteSource } from "../io/ByteSource.ts";
import { decodeDir, type DirEntry } from "./dir.ts";
import {
  decodeHeader,
  ENCODING_ZLIB,
  FLAG_BUILD_COMPLETE,
  HEADER_SIZE,
  type Header,
} from "./header.ts";
import { decodeMeta, type Meta } from "./meta.ts";
import { decodeScans, type ScanTable } from "./scans.ts";
import { decodeTidx, type TileIndex } from "./tidx.ts";
import { FormatError } from "./header.ts";

/** An opened .lcms file: header, directory, META, TIDX and SCAN in memory. */
export interface LcmsFile {
  header: Header;
  dir: DirEntry[];
  meta: Meta;
  tidx: TileIndex;
  scans: ScanTable;
  source: ByteSource;
  /** Fetch and, if needed, inflate one section. */
  section(tag: string): Promise<ArrayBuffer>;
  /** Fetch, inflate and decode the payload of one tile index. */
  tilePayload(index: number): Promise<Uint8Array>;
  /** D5: the META `provisional` key when this file is a checkpoint build. */
  provisional?: { bytes_consumed: number; source_size_bytes: number };
  /** K2b part C: the parsed SRCM JSON object, null when absent or invalid. */
  sourceMetadata: Record<string, unknown> | null;
}

export interface OpenOptions {
  /** F12/D5: accept a checkpoint file (build flag clear, provisional META). */
  allowIncomplete?: boolean;
}

export async function openFile(source: ByteSource, opts: OpenOptions = {}): Promise<LcmsFile> {
  const header = decodeHeader(await source.read(0, HEADER_SIZE));
  if ((header.flags & FLAG_BUILD_COMPLETE) === 0 && !opts.allowIncomplete) {
    throw new FormatError("file is not marked build-complete");
  }
  const dirBuf = await source.read(header.directoryOffset, header.directoryLength);
  const dir = decodeDir(dirBuf);
  if (dir.length !== header.sectionCount) {
    throw new FormatError(`directory has ${dir.length} entries, header says ${header.sectionCount}`);
  }
  const section = async (tag: string): Promise<ArrayBuffer> => {
    const e = dir.find((d) => d.tag === tag);
    if (!e) throw new FormatError(`section ${tag} missing from the directory`);
    const stored = await source.read(e.offset, e.length);
    if (e.encoding === ENCODING_ZLIB) {
      const out = unzlibSync(new Uint8Array(stored));
      if (out.byteLength !== e.rawLength) {
        throw new FormatError(`section ${tag}: inflated ${out.byteLength}, expected ${e.rawLength}`);
      }
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    }
    return stored;
  };
  const meta = decodeMeta(await section("META"));
  const tidx = decodeTidx(await section("TIDX"));
  const scans = decodeScans(await section("SCAN"));
  if (scans.scanCount !== meta.scan_count) {
    throw new FormatError(`SCAN table ${scans.scanCount} != META scan_count ${meta.scan_count}`);
  }
  // K2b part C: optional SRCM section (source metadata JSON).
  let sourceMetadata: Record<string, unknown> | null = null;
  if (dir.some((e) => e.tag === "SRCM")) {
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(await section("SRCM"))));
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        sourceMetadata = parsed as Record<string, unknown>;
      }
    } catch {
      sourceMetadata = null;
    }
  }
  const file: LcmsFile = {
    header,
    dir,
    meta,
    provisional: meta.provisional,
    tidx,
    scans,
    source,
    sourceMetadata,
    section,
    tilePayload: async (index: number): Promise<Uint8Array> => {
      if (index < 0 || index >= tidx.tileCount) {
        throw new FormatError(`tile index ${index} out of range`);
      }
      const stored = await source.read(tidx.offset[index], tidx.length[index]);
      if (tidx.encoding[index] === ENCODING_ZLIB) {
        const out = unzlibSync(new Uint8Array(stored));
        if (out.byteLength !== tidx.rawLength[index]) {
          throw new FormatError(
            `tile ${index}: inflated ${out.byteLength}, expected ${tidx.rawLength[index]}`,
          );
        }
        return out;
      }
      return new Uint8Array(stored);
    },
  };
  return file;
}
