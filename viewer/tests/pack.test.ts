import { beforeAll, describe, expect, it } from "vitest";
import { unzlibSync } from "fflate";
import { openFile, type LcmsFile } from "../src/format/open.ts";
import {
  ENCODING_RAW,
  TILE_KIND_EXACT,
  TILE_KIND_GRID,
} from "../src/format/header.ts";
import { decodeExactTilePacked, decodeGridTilePacked } from "../src/format/payloads.ts";
import { decodeMs2BlockPeaksPacked } from "../src/format/ms2.ts";
import type { ByteSource } from "../src/io/ByteSource.ts";
import { TINY_PACK_LCMS_B64 } from "./fixtures/tiny_pack.lcms.base64.ts";
import {
  TINY_PACK_VALUES,
  type PackExactTile,
  type PackGridTile,
  type PackMs2Block,
} from "./fixtures/tiny_pack_decoded.ts";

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

const bytes = (): Uint8Array => Uint8Array.from(atob(TINY_PACK_LCMS_B64), (c) => c.charCodeAt(0));

let file: LcmsFile;

beforeAll(async () => {
  file = await openFile(new BufferSource(bytes()));
});

const scratch = new DataView(new ArrayBuffer(4));
function f32Bits(x: number): number {
  scratch.setFloat32(0, x, true);
  return scratch.getUint32(0, true);
}

function expectExact(actual: number, expected: number | null): void {
  if (expected === null) {
    expect(Number.isNaN(actual)).toBe(true);
  } else {
    expect(actual).toBe(expected);
  }
}

function expectWithinOneUlp(actual: number, expected: number | null): void {
  if (expected === null) {
    expect(Number.isNaN(actual)).toBe(true);
    return;
  }
  const a = Math.fround(actual);
  const e = Math.fround(expected);
  if (Number.isNaN(a) || Number.isNaN(e)) {
    expect(Number.isNaN(a) && Number.isNaN(e)).toBe(true);
    return;
  }
  expect(Math.abs(f32Bits(a) - f32Bits(e))).toBeLessThanOrEqual(1);
}

function checkExactTile(
  expected: PackExactTile,
  tile: Awaited<ReturnType<typeof decodeExactTilePacked>>,
): void {
  expect(tile.scans.length).toBe(expected.scans.length);
  tile.scans.forEach((sc, i) => {
    expect(sc).toEqual(expected.scans[i]);
  });
  expect(tile.mz.length).toBe(expected.mz.length);
  tile.mz.forEach((v, i) => expectExact(v, expected.mz[i]));
  expect(tile.intensity.length).toBe(expected.intensity.length);
  tile.intensity.forEach((v, i) => expectWithinOneUlp(v, expected.intensity[i]));

  const expectedGhostMz = expected.ghostMz ?? null;
  const expectedGhostInten = expected.ghostIntensity ?? null;
  if (expectedGhostMz === null || expectedGhostInten === null) {
    expect(tile.ghostMz).toBeNull();
    expect(tile.ghostIntensity).toBeNull();
    return;
  }
  if (tile.ghostMz === null || tile.ghostIntensity === null) {
    throw new Error("fixture has ghost arrays, decoder returned none");
  }
  expect(tile.ghostMz.length).toBe(expectedGhostMz.length);
  tile.ghostMz.forEach((v, i) => expectExact(v, expectedGhostMz[i]));
  expect(tile.ghostIntensity.length).toBe(expectedGhostInten.length);
  tile.ghostIntensity.forEach((v, i) => expectWithinOneUlp(v, expectedGhostInten[i]));
}

function checkGridTile(
  expected: PackGridTile,
  tile: Awaited<ReturnType<typeof decodeGridTilePacked>>,
): void {
  expect([tile.w, tile.h]).toEqual([expected.w, expected.h]);
  tile.rowRt.forEach((v, i) => expectExact(v, expected.rowRt[i]));
  expect(tile.value.length).toBe(expected.value.length);
  tile.value.forEach((v, i) => expectWithinOneUlp(v, expected.value[i]));
}

function checkMs2Peaks(
  actual: { mz: Float64Array; inten: Float32Array },
  expected: PackMs2Block,
): void {
  expect(actual.mz.length).toBe(expected.mz.length);
  actual.mz.forEach((v, i) => expectExact(v, expected.mz[i]));
  expect(actual.inten.length).toBe(expected.inten.length);
  actual.inten.forEach((v, i) => expectWithinOneUlp(v, expected.inten[i]));
}

function isExact(t: PackExactTile | PackGridTile): t is PackExactTile {
  return t.kind === "exact";
}

function isGrid(t: PackExactTile | PackGridTile): t is PackGridTile {
  return t.kind === "grid";
}

describe("PLAN_COMPRESS P4 packed viewer decoders", () => {
  it("tiny_pack.lcms has encoding-2 tiles", () => {
    expect(file.tidx.tileCount).toBe(TINY_PACK_VALUES.tiles.length);
    for (let i = 0; i < file.tidx.tileCount; i++) {
      expect(file.tidx.encoding[i]).toBe(2);
    }
  });

  it("Rust-decoded tile values match the TS packed decoders", async () => {
    expect(TINY_PACK_VALUES.tiles.length).toBeGreaterThan(0);
    for (const expected of TINY_PACK_VALUES.tiles) {
      const payload = await file.tilePayload(expected.index);
      const kind = file.tidx.kind[expected.index];
      if (isExact(expected)) {
        expect(kind).toBe(TILE_KIND_EXACT);
        checkExactTile(expected, decodeExactTilePacked(payload));
      } else if (isGrid(expected)) {
        expect(kind).toBe(TILE_KIND_GRID);
        checkGridTile(expected, decodeGridTilePacked(payload));
      } else {
        expect(isGrid(expected)).toBe(true);
        expect(kind).toBe(TILE_KIND_GRID);
        checkGridTile(expected as PackGridTile, decodeGridTilePacked(payload));
      }
    }
  });

  it("Rust-decoded MS2 blocks match the TS packed decoder", async () => {
    if (TINY_PACK_VALUES.ms2Blocks.length === 0) {
      return;
    }
    const m2 = await file.ms2();
    expect(m2).not.toBeNull();
    if (!m2) return;
    for (const expected of TINY_PACK_VALUES.ms2Blocks) {
      const block = m2.blocks[expected.index];
      expect(block.peakCount).toBe(expected.peakCount);
      const stored = new Uint8Array(await file.source.read(block.offset, block.length));
      const payload = block.encoding === ENCODING_RAW ? stored : unzlibSync(stored);
      const buf = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
      checkMs2Peaks(decodeMs2BlockPeaksPacked(buf, block.peakCount), expected);
    }
  });

  it("packed grid header decodes row_rt and log16 values exactly", () => {
    const w = 2;
    const h = 1;
    const payload = new Uint8Array(8 + 4 * h + 16 + 2 * 2);
    const v = new DataView(payload.buffer);
    v.setUint8(0, 1);
    v.setUint8(1, 1); // log16
    v.setUint16(2, 0, true); // reserved
    v.setUint16(4, w, true);
    v.setUint16(6, h, true);
    v.setFloat32(8, 1.5, true);
    v.setFloat64(12, 0, true); // L0
    v.setFloat64(20, 1, true); // step
    // u16 codes 0 and 1, byte-plane order: low bytes, then high bytes.
    payload[28] = 0;
    payload[29] = 1;
    payload[30] = 0;
    payload[31] = 0;
    const tile = decodeGridTilePacked(payload);
    expect([tile.w, tile.h]).toEqual([w, h]);
    expect(Array.from(tile.rowRt)).toEqual([Math.fround(1.5)]);
    expect(Array.from(tile.value)).toEqual([0, Math.fround(Math.exp(0))]);
  });
});
