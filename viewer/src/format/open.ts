import { unzlibSync } from "fflate";
import type { ByteSource } from "../io/ByteSource.ts";
import { crc32 } from "./crc32.ts";
import { decodeDir, type DirEntry } from "./dir.ts";
import {
  decodeIndexSectionInline,
  inflateSection,
  type IndexSectionDecoder,
  type IndexTag,
} from "./indexSection.ts";
import {
  decodeHeader,
  ENCODING_PACK,
  ENCODING_RAW,
  ENCODING_ZLIB,
  FLAG_BUILD_COMPLETE,
  HEADER_SIZE,
  type Header,
} from "./header.ts";
import {
  decodeM2bk,
  decodeM2ix,
  decodeM2wn,
  decodeMs2BlockPeaks,
  decodeMs2BlockPeaksPacked,
  decodeSids,
  MS2_FLAG_CENTROID,
  MS2_FLAG_PEAKS,
  MS2_NO_BLOCK,
  type Ms2Block,
  type Ms2Index,
  type Ms2Spectrum,
} from "./ms2.ts";
import { decodeMeta, type Meta, type MetaMobility } from "./meta.ts";
import { decodeMobx, decodeMoim, type MobilityRecord } from "./mobility.ts";
import type { ScanTable } from "./scans.ts";
import type { TileIndex } from "./tidx.ts";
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
  /** MS2 view 1.2: decode M2IX/M2BK/M2WN lazily; null when the file has no M2IX. */
  ms2(): Promise<Ms2Data | null>;
  /** MS2 view 1.2: SIDS map native id -> spectrum_index; null without SIDS. */
  ids(): Promise<Map<string, number> | null>;
  /** PLAN_MOBILITY 3.1: decode MOBX/MOIM lazily; null when the file has no MOBX. */
  mobility(): Promise<MobilityData | null>;
  /**
   * MS2 view 1.2: install the block fetcher (tile worker, message kind
   * "ms2block"). Without it `spectrum()` falls back to reading and inflating
   * the block on the calling thread (unit tests; small blocks).
   */
  setMs2BlockFetch(fetch: (blk: Ms2Block) => Promise<Ms2BlockPeaks>): void;
}

/** PLAN_MOBILITY 3.1: decoded MOBX records, scanId -> record map, and 1/K0 per scan. */
export interface MobilityData {
  meta: MetaMobility;
  records: MobilityRecord[];
  recordOfScan: Map<number, number>;
  oneOverK0: Float64Array;
}

/** MS2 view 1.2: decoded MS2 index + blocks + windows + lazy spectrum access. */
export interface Ms2Data {
  index: Ms2Index;
  blocks: Ms2Block[];
  /** null when the file has no M2WN (DDA / unknown). */
  windows: { lo: Float64Array; hi: Float64Array } | null;
  spectrum(i: number): Promise<Ms2Spectrum>;
}

export interface Ms2BlockPeaks {
  mz: Float64Array;
  inten: Float32Array;
}

const MS2_BLOCK_CACHE_SIZE = 8;

export interface OpenOptions {
  /** F12/D5: accept a checkpoint file (build flag clear, provisional META). */
  allowIncomplete?: boolean;
  /**
   * How TIDX and SCAN are inflated and decoded. Default: on the calling thread.
   * The viewer passes `decodeIndexSectionOffThread` (io/indexDecode.ts) so very
   * large indexes decode in a worker.
   */
  decodeIndex?: IndexSectionDecoder;
}

/** 1.3: minor-2 directory CRC mismatch -> reload from the header, at most 3 retries. */
const DIR_CRC_RETRIES = 3;
const DIR_CRC_WAIT_MS = 200;

async function readHeaderAndDir(
  source: ByteSource,
  allowIncomplete: boolean,
): Promise<{ header: Header; dir: DirEntry[] }> {
  for (let attempt = 0; ; attempt++) {
    const header = decodeHeader(await source.read(0, HEADER_SIZE));
    if ((header.flags & FLAG_BUILD_COMPLETE) === 0 && !allowIncomplete) {
      throw new FormatError("file is not marked build-complete");
    }
    const dirBuf = await source.read(header.directoryOffset, header.directoryLength);
    if (header.minorVersion >= 2 && crc32(dirBuf) !== header.dirCrc32) {
      // a checkpoint tail may have landed between the two reads (or the file
      // is being appended to live): the header says which directory is current
      if (attempt < DIR_CRC_RETRIES) {
        await new Promise((r) => setTimeout(r, DIR_CRC_WAIT_MS));
        continue;
      }
      throw new FormatError("the file changed while it was being read");
    }
    const dir = decodeDir(dirBuf);
    if (dir.length !== header.sectionCount) {
      throw new FormatError(`directory has ${dir.length} entries, header says ${header.sectionCount}`);
    }
    return { header, dir };
  }
}

/** MS2 view 1.2: one spectrum's stored peaks (block fetched/inflated as needed). */
async function readMs2Spectrum(
  index: Ms2Index,
  blocks: Ms2Block[],
  cache: Map<number, Ms2BlockPeaks>,
  fetchFn: ((blk: Ms2Block) => Promise<Ms2BlockPeaks>) | null,
  source: ByteSource,
  i: number,
): Promise<Ms2Spectrum> {
  if (i < 0 || i >= index.count) throw new FormatError(`MS2 spectrum ${i} out of range`);
  const centroid = (index.flags[i] & MS2_FLAG_CENTROID) !== 0;
  const hasPeaks =
    (index.flags[i] & MS2_FLAG_PEAKS) !== 0 &&
    index.block[i] !== MS2_NO_BLOCK &&
    index.nPeaks[i] > 0;
  if (!hasPeaks) {
    return { i, mz: new Float64Array(0), intensity: new Float32Array(0), centroid };
  }
  const b = index.block[i];
  const blk = blocks[b];
  if (!blk) throw new FormatError(`MS2 spectrum ${i}: block ${b} missing from M2BK`);
  if (
    blk.encoding !== ENCODING_RAW &&
    blk.encoding !== ENCODING_ZLIB &&
    blk.encoding !== ENCODING_PACK
  ) {
    throw new FormatError(`MS2 spectrum ${i}: stored in a newer encoding (${blk.encoding})`);
  }

  let peaks = cache.get(b);
  if (!peaks) {
    if (fetchFn) {
      peaks = await fetchFn(blk);
    } else {
      const stored = new Uint8Array(await source.read(blk.offset, blk.length));
      const raw = blk.encoding === ENCODING_RAW ? stored : unzlibSync(stored);
      const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
      peaks =
        blk.encoding === ENCODING_PACK
          ? decodeMs2BlockPeaksPacked(buf, blk.peakCount)
          : decodeMs2BlockPeaks(buf, blk.peakCount);
    }
    cache.set(b, peaks);
    if (cache.size > MS2_BLOCK_CACHE_SIZE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }
  const lo = index.firstPeak[i];
  const hi = lo + index.nPeaks[i];
  if (hi > peaks.mz.length) {
    throw new FormatError(`MS2 spectrum ${i}: peaks ${lo}..${hi} exceed block ${b}`);
  }
  return {
    i,
    mz: peaks.mz.slice(lo, hi),
    intensity: peaks.inten.slice(lo, hi),
    centroid,
  };
}

export async function openFile(source: ByteSource, opts: OpenOptions = {}): Promise<LcmsFile> {
  const { header, dir } = await readHeaderAndDir(source, opts.allowIncomplete ?? false);
  const entry = (tag: string): DirEntry => {
    const e = dir.find((d) => d.tag === tag);
    if (!e) throw new FormatError(`section ${tag} missing from the directory`);
    return e;
  };
  const section = async (tag: string): Promise<ArrayBuffer> => {
    const e = entry(tag);
    const stored = await source.read(e.offset, e.length);
    return inflateSection(tag, stored, e.encoding, e.rawLength);
  };
  const decodeIndex = opts.decodeIndex ?? decodeIndexSectionInline;
  const indexSection = async (tag: IndexTag) => {
    const e = entry(tag);
    const stored = await source.read(e.offset, e.length);
    return decodeIndex({ tag, stored, encoding: e.encoding, rawLength: e.rawLength });
  };
  const meta = decodeMeta(await section("META"));
  const tidxSec = await indexSection("TIDX");
  const scanSec = await indexSection("SCAN");
  if (tidxSec.tag !== "TIDX" || scanSec.tag !== "SCAN") {
    throw new FormatError("index decoder returned the wrong section");
  }
  const tidx: TileIndex = tidxSec.tidx;
  const scans: ScanTable = scanSec.scans;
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
  let ms2Promise: Promise<Ms2Data | null> | null = null;
  let idsPromise: Promise<Map<string, number> | null> | null = null;
  let mobilityPromise: Promise<MobilityData | null> | null = null;
  const blockCache = new Map<number, Ms2BlockPeaks>();
  let blockFetch: ((blk: Ms2Block) => Promise<Ms2BlockPeaks>) | null = null;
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
    ms2: (async (): Promise<Ms2Data | null> => {
      if (ms2Promise === null) {
        ms2Promise = (async (): Promise<Ms2Data | null> => {
          if (!dir.some((e) => e.tag === "M2IX")) return null;
          const index = decodeM2ix(await section("M2IX"));
          const blocks = dir.some((e) => e.tag === "M2BK") ? decodeM2bk(await section("M2BK")) : [];
          const windows = dir.some((e) => e.tag === "M2WN") ? decodeM2wn(await section("M2WN")) : null;
          return {
            index,
            blocks,
            windows,
            spectrum: (i: number): Promise<Ms2Spectrum> =>
              readMs2Spectrum(index, blocks, blockCache, blockFetch, source, i),
          };
        })();
      }
      return ms2Promise;
    }) as LcmsFile["ms2"],
    ids: (async (): Promise<Map<string, number> | null> => {
      if (idsPromise === null) {
        idsPromise = dir.some((e) => e.tag === "SIDS")
          ? section("SIDS").then(decodeSids)
          : Promise.resolve(null);
      }
      return idsPromise;
    }) as LcmsFile["ids"],
    mobility: (async (): Promise<MobilityData | null> => {
      if (mobilityPromise === null) {
        mobilityPromise = (async (): Promise<MobilityData | null> => {
          if (!dir.some((e) => e.tag === "MOBX")) return null;
          if (!meta.mobility) {
            throw new FormatError("MOBX present in directory without META.mobility");
          }
          if (!dir.some((e) => e.tag === "MOIM")) {
            throw new FormatError("MOBX present in directory without MOIM");
          }
          const records = decodeMobx(await section("MOBX"));
          const oneOverK0 = decodeMoim(await section("MOIM"));
          const recordOfScan = new Map<number, number>();
          for (let i = 0; i < records.length; i++) {
            recordOfScan.set(records[i].scanId, i);
          }
          return { meta: meta.mobility, records, recordOfScan, oneOverK0 };
        })();
      }
      return mobilityPromise;
    }) as LcmsFile["mobility"],
    setMs2BlockFetch: (fetch: (blk: Ms2Block) => Promise<Ms2BlockPeaks>): void => {
      blockFetch = fetch;
    },
    tilePayload: async (index: number): Promise<Uint8Array> => {
      if (index < 0 || index >= tidx.tileCount) {
        throw new FormatError(`tile index ${index} out of range`);
      }
      const stored = await source.read(tidx.offset[index], tidx.length[index]);
      if (tidx.encoding[index] !== ENCODING_RAW) {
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
