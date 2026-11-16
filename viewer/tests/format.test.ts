import { beforeAll, describe, expect, it, vi } from "vitest";
import { openFile, type LcmsFile } from "../src/format/open.ts";
import { decodeGridTile, decodeExactTile } from "../src/format/payloads.ts";
import { TILE_KIND_EXACT } from "../src/format/header.ts";
import { TileTree } from "../src/tiles/TileTree.ts";
import { HttpRangeSource, type ByteSource } from "../src/io/ByteSource.ts";
import { TINY_LCMS_B64 } from "./fixtures/tiny.lcms.base64.ts";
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

let file: LcmsFile;

beforeAll(async () => {
  file = await openFile(new BufferSource(tinyBytes()));
});

describe("fixture .lcms file", () => {
  it("header, directory and sections decode", () => {
    expect(file.header.fileLength).toBe(tinyBytes().length);
    expect(file.header.flags & 1).toBe(1);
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
    const tile = decodeExactTile(await file.tilePayload(0));
    expect(tile.scans.length).toBe(20);
    // J1: tile 0 is only slice 0 (m/z [100,125)) of the strip; its points are the
    // sum of its scan blocks, not the whole file.
    expect(tile.mz.length).toBe(tile.scans.reduce((s, sc) => s + sc.pointCount, 0));
    // first 20 points, copied from `lcms dump-tile testdata/synth/tiny.lcms 0`
    const expected: [number, number][] = [
      [100.5, 7.637758],
      [101.0, 4.4010577],
      [101.5, 5.125052],
      [102.0, 6.5028987],
      [102.5, 7.254233],
      [103.0, 6.3219213],
      [103.5, 6.2232466],
      [104.0, 2.7262897],
      [104.5, 5.190932],
      [105.0, 6.649233],
      [105.5, 2.7662842],
      [106.0, 1.5578794],
      [107.0, 6.429324],
      [107.5, 6.8896847],
      [108.0, 2.6377244],
      [108.5, 2.4640565],
      [109.0, 6.9452853],
      [109.5, 4.6448703],
      [110.0, 2.6599085],
      [110.5, 8.928182],
    ];
    expected.forEach(([mz, intensity], i) => {
      expect(tile.mz[i]).toBe(mz);
      expect(tile.intensity[i]).toBe(Math.fround(intensity));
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
    const fetchMock = vi.fn().mockResolvedValue({ status: 200, ok: true });
    vi.stubGlobal("fetch", fetchMock);
    const src = new HttpRangeSource("/file.lcms");
    await expect(src.read(0, 64)).rejects.toThrow(/range requests/);
    expect(fetchMock.mock.calls[0][1].headers.Range).toBe("bytes=0-63");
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
