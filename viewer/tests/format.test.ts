import { beforeAll, describe, expect, it, vi } from "vitest";
import { openFile, type LcmsFile } from "../src/format/open.ts";
import { crc32 } from "../src/format/crc32.ts";
import { decodeMeta, intensityStorageText, metaText, storageLine } from "../src/format/meta.ts";
import { decodeTidx } from "../src/format/tidx.ts";
import { decodeScans } from "../src/format/scans.ts";
import { decodeGridTile, decodeExactTile, decodeExactTilePacked } from "../src/format/payloads.ts";
import { TILE_KIND_EXACT } from "../src/format/header.ts";
import { TileTree } from "../src/tiles/TileTree.ts";
import { HttpRangeSource, type ByteSource } from "../src/io/ByteSource.ts";
import { TINY_LCMS_B64 } from "./fixtures/tiny.lcms.base64.ts";
import { TINY_V1_LCMS_B64 } from "./fixtures/tiny_v1.lcms.base64.ts";
import { fmtIntensity, fmtMz, fmtRtMin, fmtRtSec } from "../src/ui/format.ts"; // F1/R2

/** ByteSource over an in-memory byte array (tests only). */
class BufferSource implements ByteSource {
  private readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
  }
  async read(offset: number, length: number): Promise<ArrayBuffer> {
    if (offset + length > this.buf.length) throw new Error("out of range");
    return this.buf.slice(offset, offset + length).buffer;
  }
}

const tinyBytes = (): Uint8Array => Uint8Array.from(atob(TINY_LCMS_B64), (c) => c.charCodeAt(0));

const f32Scratch = new DataView(new ArrayBuffer(4));
function f32Bits(x: number): number {
  f32Scratch.setFloat32(0, x, true);
  return f32Scratch.getUint32(0, true);
}
function expectWithinOneF32Ulp(actual: number, expected: number): void {
  const a = Math.fround(actual);
  const e = Math.fround(expected);
  expect(Math.abs(f32Bits(a) - f32Bits(e))).toBeLessThanOrEqual(1);
}

let file: LcmsFile;

beforeAll(async () => {
  file = await openFile(new BufferSource(tinyBytes()));
});

describe("fixture .lcms file", () => {
  it("header, directory and sections decode", () => {
    expect(file.header.fileLength).toBe(tinyBytes().length);
    expect(file.header.flags & 1).toBe(1);
    // tail_offset is the u64 at byte 44 (minor_version follows at 52)
    expect(file.header.tailOffset).toBeGreaterThan(64);
    expect(file.header.tailOffset).toBeLessThanOrEqual(file.header.directoryOffset);
    for (const tag of ["META", "TIDX", "SCAN"]) {
      expect(file.dir.some((e) => e.tag === tag)).toBe(true);
    }
  });

  it("totals match META", () => {
    expect(file.scans.scanCount).toBe(file.meta.scan_count);
    expect(file.tidx.rootCount).toBe(8); // J1: tiny has one strip cut into 8 m/z slices
    let sum = 0;
    for (let i = 0; i < file.scans.scanCount; i++) sum += file.scans.nPoints[i];
    expect(sum).toBe(file.meta.point_count);
    let rootSum = 0;
    for (let i = 0; i < file.tidx.rootCount; i++) rootSum += file.tidx.nPoints[i];
    expect(rootSum).toBe(file.meta.point_count);
  });

  it("tile 0 is the exact root with the values from `lcms dump-tile`", async () => {
    expect(file.tidx.kind[0]).toBe(TILE_KIND_EXACT);
    const payload0 = await file.tilePayload(0);
    const tile = file.tidx.encoding[0] === 2 ? decodeExactTilePacked(payload0) : decodeExactTile(payload0);
    expect(tile.scans.length).toBe(20);
    // J1: tile 0 is only slice 0 (m/z [100,125)) of the strip; its points are the
    // sum of its scan blocks, not the whole file.
    expect(tile.mz.length).toBe(tile.scans.reduce((s, sc) => s + sc.pointCount, 0));
    // first 20 points, copied from `lcms values viewer/tests/fixtures/tiny.lcms 0`;
    // encoding-2 intensities are log16, so compare one f32 ulp from Rust.
    const expected: [number, number][] = [
      [100.5, 7.640429496765137],
      [101.0, 4.400550365447998],
      [101.5, 5.122556686401367],
      [102.0, 6.49826192855835],
      [102.5, 7.253468990325928],
      [103.0, 6.318922996520996],
      [103.5, 6.218674182891846],
      [104.0, 2.7236406803131104],
      [104.5, 5.1947407722473145],
      [105.0, 6.642735004425049],
      [105.5, 2.767547369003296],
      [106.0, 1.5593175888061523],
      [107.0, 6.433635234832764],
      [107.5, 6.886106014251709],
      [108.0, 2.637906074523926],
      [108.5, 2.4645750522613525],
      [109.0, 6.941388130187988],
      [109.5, 4.644587993621826],
      [110.0, 2.659083366394043],
      [110.5, 8.929637908935547],
    ];
    expected.forEach(([mz, intensity], i) => {
      expect(tile.mz[i]).toBe(mz);
      expectWithinOneF32Ulp(tile.intensity[i], Math.fround(intensity));
    });
    // scan block boundaries from the dump
    expect(tile.scans[0]).toEqual({ scanId: 0, pointOffset: 0, pointCount: 49 });
    expect(tile.scans[1]).toEqual({ scanId: 1, pointOffset: 49, pointCount: 50 });
    expect(tile.scans[19]).toEqual({ scanId: 19, pointOffset: 912, pointCount: 44 });
  });

  it("SCAN table matches the mzML-derived bounds", () => {
    expect(file.scans.rt[0]).toBe(file.meta.rt_min);
    expect(file.scans.rtEnd[19]).toBe(file.meta.rt_max);
    for (let i = 1; i < 20; i++) {
      expect(file.scans.rtEnd[i - 1]).toBe(file.scans.rt[i]);
    }
  });
});

describe("TileTree", () => {
  it("accessors agree with the raw arrays", () => {
    const tree = new TileTree(file.tidx);
    expect(tree.tileCount).toBe(8);
    expect(tree.rootCount).toBe(8);
    expect(tree.isExact(0)).toBe(true);
    expect(tree.children(0)).toBeNull();
    expect(tree.level(0)).toBe(0);
    expect(tree.bbox(0)).toEqual({ mzMin: 100, mzMax: 125, rtMin: 0, rtMax: 1200 });
    expect(tree.nPoints(0)).toBe(956); // J1: tile 0 is the first of 8 m/z slices of the strip
  });
});

describe("payload decoders (synthetic buffers)", () => {
  it("grid payload round-decodes", () => {
    const w = 3;
    const h = 2;
    const b = new ArrayBuffer(8 + 4 * h + 4 * w * h);
    const v = new DataView(b);
    v.setUint16(0, w, true);
    v.setUint16(2, h, true);
    v.setUint32(4, 0, true);
    v.setFloat32(8, 1.5, true);
    v.setFloat32(12, 4.5, true);
    for (let i = 0; i < w * h; i++) v.setFloat32(16 + 4 * i, i + 0.5, true);
    const g = decodeGridTile(new Uint8Array(b));
    expect([g.w, g.h]).toEqual([w, h]);
    expect(Array.from(g.rowRt)).toEqual([1.5, 4.5]);
    expect(g.value[5]).toBe(Math.fround(5.5));
    expect(() => decodeGridTile(new Uint8Array(b, 0, b.byteLength - 4))).toThrow(/bytes/);
  });

  it("exact payload rejects out-of-range point ranges", () => {
    const b = new ArrayBuffer(8 + 12 + 8 * 2 + 4 * 2);
    const v = new DataView(b);
    v.setUint32(0, 1, true); // n_scans
    v.setUint32(4, 2, true); // n_points
    v.setUint32(8, 7, true); // scan_id
    v.setUint32(12, 0, true); // point_offset
    v.setUint32(16, 5, true); // point_count > n_points
    expect(() => decodeExactTile(new Uint8Array(b))).toThrow(/exceed/);
  });

  it("exact payload with ghosts decodes both old and new sizes", () => {
    // nScans 2, nPoints 3: recordsEnd 32, need 68, ghostStart 72, needGhost 96
    const b = new ArrayBuffer(96);
    const v = new DataView(b);
    v.setUint32(0, 2, true);
    v.setUint32(4, 3, true);
    v.setUint32(8, 4, true); // scan 4: points 0..2
    v.setUint32(12, 0, true);
    v.setUint32(16, 2, true);
    v.setUint32(20, 9, true); // scan 9: point 2
    v.setUint32(24, 2, true);
    v.setUint32(28, 1, true);
    v.setFloat64(32, 100.0, true);
    v.setFloat64(40, 110.0, true);
    v.setFloat64(48, 105.0, true);
    v.setFloat32(56, 1.0, true);
    v.setFloat32(60, 2.0, true);
    v.setFloat32(64, 3.0, true);
    // bytes 68..72 are the ghost alignment padding: must stay zero
    v.setFloat64(72, 120.5, true); // ghost of scan 4
    v.setFloat64(80, NaN, true); // no ghost for scan 9
    v.setFloat32(88, 12.25, true);
    v.setFloat32(92, 0.0, true);
    const t = decodeExactTile(new Uint8Array(b));
    expect(t.ghostMz).not.toBeNull();
    expect(t.ghostMz![0]).toBe(120.5);
    expect(Number.isNaN(t.ghostMz![1])).toBe(true);
    expect(t.ghostIntensity![0]).toBe(12.25);
    // old-format payload (68 bytes) still decodes, ghosts null
    const old = decodeExactTile(new Uint8Array(b, 0, 68));
    expect(old.ghostMz).toBeNull();
    expect(old.ghostIntensity).toBeNull();
    expect(old.mz[2]).toBe(105.0);
    // one byte past the ghost arrays is rejected
    const extra = new Uint8Array(97);
    extra.set(new Uint8Array(b));
    expect(() => decodeExactTile(extra)).toThrow(/expected 68 or 96/);
  });
});

describe("HttpRangeSource", () => {
  it("throws a clear error when the server answers 200", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "application/octet-stream" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const src = new HttpRangeSource("/file.lcms");
    await expect(src.read(0, 64)).rejects.toThrow(/range requests/);
    expect(fetchMock.mock.calls[0][1].headers.Range).toBe("bytes=0-63");
    vi.unstubAllGlobals();
  });

  it("a missing file served as the app's web page (200, text/html) is reported as not found", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ status: 200, ok: true, headers: new Headers({ "content-type": "text/html; charset=utf-8" }) }),
    );
    const src = new HttpRangeSource("/missing.lcms");
    await expect(src.read(0, 64)).rejects.toThrow(/file not found: \/missing\.lcms/);
    vi.unstubAllGlobals();
  });

  it("a fetch that gets no readable answer (e.g. CORS) names the likely causes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const src = new HttpRangeSource("https://data.example/run.lcms");
    await expect(src.read(0, 64)).rejects.toThrow(
      /could not read https:\/\/data\.example\/run\.lcms \(Failed to fetch\): .*Access-Control-Allow-Origin/,
    );
    vi.unstubAllGlobals();
  });

  it("a 404 is reported as not found", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 404, ok: false, headers: new Headers() }));
    const src = new HttpRangeSource("/missing.lcms");
    await expect(src.read(0, 64)).rejects.toThrow(/file not found: \/missing\.lcms \(HTTP 404\)/);
    vi.unstubAllGlobals();
  });
});

describe("ui/format (F1/R2)", () => {
  it("fmtRtMin: 1774.2 s -> 29.570 min", () => {
    expect(fmtRtMin(1774.2)).toBe("29.570");
  });
  it("fmtRtSec: 2 decimals", () => {
    expect(fmtRtSec(1774.2)).toBe("1774.20");
  });
  it("fmtMz: 5 decimals", () => {
    expect(fmtMz(240.04)).toBe("240.04000");
  });
  it("fmtIntensity: sci notation", () => {
    expect(fmtIntensity(946910)).toBe("9.4691e+5");
  });
});

describe("tolerant reader (PLAN_SERVER K2b A)", () => {
  it("minor version 7 opens", async () => {
    const b = tinyBytes();
    new DataView(b.buffer).setUint32(52, 7, true); // minor_version (reserved -> K2b)
    const f = await openFile(new BufferSource(b));
    expect(f.header.version).toBe(1);
    expect(f.header.minorVersion).toBe(7);
    expect(f.header.tailOffset).toBe(file.header.tailOffset);
    expect(f.scans.scanCount).toBe(f.meta.scan_count);
  });

  it("major version 2 is refused with the agreed message", async () => {
    const b = tinyBytes();
    new DataView(b.buffer).setUint32(8, 2, true); // major version
    await expect(openFile(new BufferSource(b))).rejects.toThrow(
      "this file needs a newer viewer (format 2)",
    );
  });

  it("an extra XTRA directory section is skipped, not an error", async () => {
    const b = tinyBytes();
    const dv = new DataView(b.buffer);
    const dirOff = Number(dv.getBigUint64(16, true));
    const dirLen = dv.getUint32(24, true);
    expect(dirOff + dirLen).toBe(b.length); // the directory is the last region
    dv.setUint32(24, dirLen + 32, true); // directory_length
    dv.setUint32(28, dv.getUint32(28, true) + 1, true); // section_count
    dv.setBigUint64(32, BigInt(b.length + 32), true); // file_length
    const entry = new Uint8Array(32);
    entry.set(new TextEncoder().encode("XTRA"), 0);
    const out = new Uint8Array(b.length + 32);
    out.set(b, 0);
    out.set(entry, b.length);
    // C8: minor-2 header pins the directory CRC; retarget it for the new dir
    new DataView(out.buffer).setUint32(60, crc32(out.slice(dirOff, dirOff + dirLen + 32)), true);
    const f = await openFile(new BufferSource(out));
    expect(f.dir.some((e) => e.tag === "XTRA")).toBe(true);
    expect(f.scans.scanCount).toBe(f.meta.scan_count);
  });
});

function writeTidxRecord(dv: DataView, b: number): void {
  dv.setBigUint64(b + 0, 4096n, true);
  dv.setUint32(b + 8, 128, true);
  dv.setUint32(b + 12, 256, true);
  dv.setUint8(b + 16, 0); // kind grid
  dv.setUint8(b + 17, 1); // encoding zlib
  dv.setUint16(b + 18, 2, true);
  dv.setUint32(b + 20, 3, true);
  dv.setUint16(b + 24, 4, true);
  dv.setUint16(b + 26, 64, true);
  dv.setUint16(b + 28, 40, true);
  dv.setFloat64(b + 32, 100.5, true);
  dv.setFloat64(b + 40, 999.75, true);
  dv.setFloat64(b + 48, 12.25, true);
  dv.setFloat64(b + 56, 60.5, true);
  dv.setFloat32(b + 64, 1.5e7, true);
  dv.setUint32(b + 68, 987654, true);
}

describe("tolerant section decoders (PLAN_SERVER K2b A2)", () => {
  function tidxBuf(recordSize: number): ArrayBuffer {
    const buf = new ArrayBuffer(16 + recordSize);
    const dv = new DataView(buf);
    dv.setUint32(0, 1, true); // tile_count
    dv.setUint32(4, 1, true); // root_count
    dv.setUint32(8, recordSize, true);
    writeTidxRecord(dv, 16);
    return buf;
  }

  it("TIDX record_size 96 (padded) decodes the same as 80", () => {
    const plain = decodeTidx(tidxBuf(80));
    const padded = decodeTidx(tidxBuf(96)); // 16 extra future bytes per record
    expect(Array.from(padded.offset)).toEqual(Array.from(plain.offset));
    expect(Array.from(padded.mzMax)).toEqual(Array.from(plain.mzMax));
    expect(Array.from(padded.nPoints)).toEqual(Array.from(plain.nPoints));
    const small = new ArrayBuffer(16 + 64);
    new DataView(small).setUint32(8, 64, true);
    expect(() => decodeTidx(small)).toThrow(/record_size 64/);
  });

  function scansBuf(recordSize: number, flags: number): ArrayBuffer {
    const buf = new ArrayBuffer(8 + recordSize);
    const dv = new DataView(buf);
    dv.setUint32(0, 1, true); // scan_count
    dv.setUint32(4, recordSize, true);
    dv.setFloat64(8, 12.25, true); // rt
    dv.setFloat64(16, 12.85, true); // rt_end
    dv.setUint32(24, 3, true); // spectrum_index
    dv.setUint32(28, 12345, true); // n_points
    dv.setFloat32(32, 1.5e6, true); // tic
    dv.setUint32(36, flags, true); // flags (K2b part B)
    return buf;
  }

  it("SCAN record_size 40 decodes the same, and flags are exposed", () => {
    const plain = decodeScans(scansBuf(32, 3));
    const padded = decodeScans(scansBuf(40, 3)); // 8 extra future bytes
    expect(Array.from(padded.rt)).toEqual(Array.from(plain.rt));
    expect(Array.from(padded.nPoints)).toEqual(Array.from(plain.nPoints));
    expect(padded.flags[0]).toBe(3); // valid + centroid
    expect(decodeScans(scansBuf(32, 0)).flags[0]).toBe(0); // old file: no flags
    const small = new ArrayBuffer(8 + 16);
    new DataView(small).setUint32(4, 16, true);
    expect(() => decodeScans(small)).toThrow(/record_size 16/);
  });
});

describe("minor-2 header and directory CRC (PLAN_MS2_CONVERT C8)", () => {
  it("crc32 matches the standard check value", async () => {
    const { crc32 } = await import("../src/format/crc32.ts");
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("the rebuilt fixture is minor 2 with generation and a matching dir CRC", async () => {
    const { crc32 } = await import("../src/format/crc32.ts");
    expect(file.header.minorVersion).toBeGreaterThanOrEqual(2);
    expect(file.header.generation).toBeGreaterThanOrEqual(1);
    const b = tinyBytes();
    const dir = b.slice(file.header.directoryOffset, file.header.directoryOffset + file.header.directoryLength);
    expect(crc32(dir)).toBe(file.header.dirCrc32);
    expect(file.meta.ms2).toBeUndefined(); // tiny has no MS2 but the keys may appear; check tolerant
  });

  class FlakyDirSource implements ByteSource {
    nDirReads = 0;
    private readonly buf: Uint8Array;
    private readonly corruptReads: number;
    constructor(buf: Uint8Array, corruptReads: number) {
      this.buf = buf;
      this.corruptReads = corruptReads;
    }
    async read(offset: number, length: number): Promise<ArrayBuffer> {
      const slice = this.buf.slice(offset, offset + length);
      const h = new DataView(this.buf.buffer, this.buf.byteOffset, 64);
      if (offset === h.getUint32(16, true) + h.getUint32(20, true) * 0x1_0000_0000) {
        this.nDirReads++;
        if (this.nDirReads <= this.corruptReads) slice[slice.length >> 1] ^= 0xff;
      }
      return slice.buffer;
    }
  }

  it("a changed directory is retried from the header and then opens", async () => {
    const src = new FlakyDirSource(tinyBytes(), 2);
    const f = await openFile(src);
    expect(f.scans.scanCount).toBeGreaterThan(0);
    expect(src.nDirReads).toBe(3);
  });

  it("an always-changed directory fails with the plan's message", async () => {
    const src = new FlakyDirSource(tinyBytes(), 99);
    await expect(openFile(src)).rejects.toThrow("the file changed while it was being read");
    expect(src.nDirReads).toBe(4); // first try + 3 retries
  });

  it("a minor-1 file (tiny_v1.lcms) still opens and skips the CRC checks", async () => {
    const bytes = Uint8Array.from(atob(TINY_V1_LCMS_B64), (ch) => ch.charCodeAt(0));
    const f = await openFile(new BufferSource(bytes));
    expect(f.header.minorVersion).toBeLessThan(2);
    expect(f.meta.ms2).toBeUndefined();
    expect(f.scans.scanCount).toBe(f.meta.scan_count);
    expect(f.tidx.rootCount).toBe(8);
  });

  it("META keeps the optional MS2 blocks when present", () => {
    // small_ms2 fixture metadata (built with --ms2 top): checked via decodeMeta
    // on a hand-built META to avoid committing the .lcms into the unit fixture.
    const json =
      '{"format_version":1,"builder":"x","source":{"name":"a","size_bytes":1},' +
      '"options":{"min_intensity":null,"ms_level":1},"faithful":true,' +
      '"spectrum_mode":"profile","mz_min":0,"mz_max":1,"rt_min":0,"rt_max":1,' +
      '"intensity_max":1,"scan_count":1,"point_count":1,"grid_w":1,"grid_h":1,' +
      '"leaf_max_points":1,"gap_mz":0.5,' +
      '"acquisition":{"status":"complete","scan_range":[400,1000],"planned_rt_max":3600},' +
      '"ms1_selection":{"key":"FTMS + p NSI","kept":5,"skipped":2,"others":{"x":1}},' +
      '"ms2":{"acquisition":"dia","peaks":"top","top_n":50,"window_mz":100,' +
      '"spectra":10,"peaks_source":100,"peaks_stored":40}}';
    const m = decodeMeta(new TextEncoder().encode(json).buffer as ArrayBuffer);
    expect(m.acquisition?.scan_range).toEqual([400, 1000]);
    expect(m.ms1_selection?.skipped).toBe(2);
    expect(m.ms2?.acquisition).toBe("dia");
    expect(metaText(m)).toContain("MS2: 10 spectra (dia)");
    expect(metaText(m)).toContain("MS1 selection: kept 5, skipped 2");
  });

  it("META keeps and renders the P5 storage line", () => {
    const json =
      '{"format_version":1,"builder":"x","source":{"name":"a","size_bytes":1},' +
      '"options":{"min_intensity":null,"ms_level":1},"faithful":true,' +
      '"spectrum_mode":"profile","mz_min":0,"mz_max":1,"rt_min":0,"rt_max":1,' +
      '"intensity_max":1,"scan_count":1,"point_count":1,"grid_w":1,"grid_h":1,' +
      '"leaf_max_points":1,"gap_mz":0.5,' +
      '"storage":{"losstype":"scheme1","intensity_rel_error":0.001,"mz":"lossless","grid":"log16"}}';
    const m = decodeMeta(new TextEncoder().encode(json).buffer as ArrayBuffer);
    expect(m.storage?.losstype).toBe("scheme1");
    expect(intensityStorageText(m.storage)).toBe("±0.1 % (scheme1)");
    expect(metaText(m)).toContain("intensities ±0.1 % (scheme1)");
    expect(storageLine(undefined)).toBe("exact (no storage key: pre-v0.3 file)");
    expect(
      intensityStorageText({ losstype: "none", mz: "lossless", grid: "log16" }),
    ).toBe("exact");
    expect(storageLine({ losstype: "none", mz: "lossless", grid: "log16" })).toContain(
      "intensities exact (none)",
    );
  });
});
