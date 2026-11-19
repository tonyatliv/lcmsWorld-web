import { beforeAll, describe, expect, it } from "vitest";
import { openFile, type LcmsFile, type Ms2Data } from "../src/format/open.ts";
import {
  decodeM2bk,
  decodeM2ix,
  decodeM2wn,
  decodeMs2BlockPeaks,
  decodeSids,

} from "../src/format/ms2.ts";
import type { ByteSource } from "../src/io/ByteSource.ts";
import { TINY_MS2_LCMS_B64 } from "./fixtures/tiny_ms2.lcms.base64.ts";
import { SPECTRUM0 } from "./fixtures/tiny_ms2_spectrum0.ts";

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

const bytes = (): Uint8Array =>
  Uint8Array.from(atob(TINY_MS2_LCMS_B64), (c) => c.charCodeAt(0));

let file: LcmsFile;
let ms2: Ms2Data | null;

beforeAll(async () => {
  file = await openFile(new BufferSource(bytes()));
  ms2 = await file.ms2();
});

describe("MS2 sections (PLAN_MS2_VIEW 1.2)", () => {
  it("tiny_ms2 fixture: header minor 2, META ms2, index and ids", async () => {
    expect(file.header.minorVersion).toBeGreaterThanOrEqual(2);
    expect(ms2).not.toBeNull();
    expect(ms2!.index.count).toBe(15);
    expect(file.meta.ms2?.spectra).toBe(15);
    expect(file.meta.ms2?.acquisition).toBe("dda");
    const ids = await file.ids();
    expect(ids).not.toBeNull();
    expect(ids!.size).toBe(18); // 3 MS1 + 15 MS2
    expect(ids!.get("controllerType=0 controllerNumber=1 scan=1")).toBe(0);
  });

  it("spectrum 0 matches the values printed by `lcms ms2-peaks`", async () => {
    const sp = await ms2!.spectrum(0);
    expect(sp.centroid).toBe(true); // the fixture prints flags 3 (centroid + peaks)
    expect(sp.mz.length).toBe(SPECTRUM0.mz.length);
    for (let i = 0; i < sp.mz.length; i++) {
      expect(sp.mz[i]).toBe(SPECTRUM0.mz[i]);
      expect(sp.intensity[i]).toBeCloseTo(SPECTRUM0.inten[i], 4);
    }
  });

  it("index fields match the fixture record", async () => {
    const ix = ms2!.index;
    expect(ix.rt[0]).toBeCloseTo(SPECTRUM0.rt, 9);
    expect(ix.precursorMz[0]).toBeCloseTo(SPECTRUM0.precursor_mz, 9);
    expect(ix.charge[0]).toBe(SPECTRUM0.charge);
    expect(ix.flags[0]).toBe(SPECTRUM0.flags);
    expect(ix.block[0]).toBe(SPECTRUM0.block);
    expect(ix.nPeaks[0]).toBe(SPECTRUM0.n_peaks);
    expect(ix.window[0]).toBe(0xffff); // dda: no window table
    expect(ms2!.windows).toBeNull();
  });

  it("rt is ascending in M2IX (binary search basis)", () => {
    const rt = ms2!.index.rt;
    for (let i = 1; i < rt.length; i++) expect(rt[i]).toBeGreaterThanOrEqual(rt[i - 1]); // MS2 share their MS1's RT
  });

  it("M2IX with a larger record_size still decodes", async () => {
    const raw = await sectionBytes("M2IX");
    const e = decodeM2ix(raw);
    const grown = padRecords(raw, 56, 64);
    const g = decodeM2ix(grown);
    expect(g.count).toBe(e.count);
    expect(Array.from(g.rt)).toEqual(Array.from(e.rt));
    expect(() => decodeM2ix(padRecords(raw, 56, 48))).toThrow(/record_size/);
  });

  it("SIDS decodeSids maps id -> spectrum_index and refuses bad record_size", async () => {
    const raw = await sectionBytes("SIDS");
    const map = decodeSids(raw);
    expect(map.size).toBe(18);
    const v = new DataView(raw);
    v.setUint32(4, 6, true);
    expect(() => decodeSids(raw)).toThrow(/record_size/);
  });

  it("M2WN/M2BK decoders on the fixture + synthetic M2WN", async () => {
    const blocks = decodeM2bk(await sectionBytes("M2BK"));
    expect(blocks.length).toBe(1);
    expect(blocks[0].peakCount).toBeGreaterThan(0);
    expect(blocks[0].encoding).toBe(1);
    const rec = 16;
    const buf = new ArrayBuffer(8 + 2 * rec);
    const v = new DataView(buf);
    v.setUint32(0, 2, true);
    v.setUint32(4, rec, true);
    v.setFloat64(8, 400.5, true);
    v.setFloat64(16, 420.5, true);
    v.setFloat64(24, 780.0, true);
    v.setFloat64(32, 800.0, true);
    const wn = decodeM2wn(buf);
    expect(Array.from(wn.lo)).toEqual([400.5, 780.0]);
    expect(Array.from(wn.hi)).toEqual([420.5, 800.0]);
  });

  it("decodeMs2BlockPeaks validates length", () => {
    const buf = new ArrayBuffer(3 * 12);
    const v = new DataView(buf);
    v.setFloat64(0, 123.5, true);
    v.setFloat64(8, 200.0, true);
    v.setFloat64(16, 300.0, true);
    v.setFloat32(24, 1.0, true);
    v.setFloat32(28, 2.5, true);
    const p = decodeMs2BlockPeaks(buf, 3);
    expect(p.mz[1]).toBe(200.0);
    expect(p.inten[1]).toBe(2.5);
    expect(() => decodeMs2BlockPeaks(buf, 4)).toThrow(/expected/);
  });

  it("an unknown block encoding is reported, not thrown at index time", async () => {
    const f2 = await openFile(new BufferSource(bytes()));
    const m2 = await f2.ms2();
    // rewrite the single M2BK record's encoding byte to an unknown future value
    (m2!.blocks[0] as { encoding: number }).encoding = 3;
    await expect(m2!.spectrum(0)).rejects.toThrow(/newer encoding/);
  });

  it("blocks are cached with an LRU of 8", async () => {
    let fetches = 0;
    const f2 = await openFile(new BufferSource(bytes()));
    f2.setMs2BlockFetch(async (blk) => {
      fetches++;
      const buf = bytes();
      const stored = buf.slice(blk.offset, blk.offset + blk.length);
      return decodeMs2BlockPeaks(unzlib(stored), blk.peakCount);
    });
    const m = await f2.ms2();
    await m!.spectrum(0);
    await m!.spectrum(1); // same block: cached
    expect(fetches).toBe(1);
  });
});

function sectionBytes(tag: string): Promise<ArrayBuffer> {
  return file.section(tag);
}

function padRecords(buf: ArrayBuffer, oldSize: number, newSize: number): ArrayBuffer {
  const count = new DataView(buf).getUint32(0, true);
  const out = new ArrayBuffer(8 + count * newSize);
  const src = new Uint8Array(buf);
  const dst = new Uint8Array(out);
  dst.set(src.subarray(0, 8));
  new DataView(out).setUint32(4, newSize, true);
  const rec = Math.min(oldSize, newSize);
  for (let i = 0; i < count; i++) {
    dst.set(src.subarray(8 + i * oldSize, 8 + i * oldSize + rec), 8 + i * newSize);
  }
  return out;
}

import { unzlibSync } from "fflate";
function unzlib(data: Uint8Array): ArrayBuffer {
  const out = unzlibSync(data);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}
