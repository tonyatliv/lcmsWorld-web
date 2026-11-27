import { describe, expect, it } from "vitest";
import { zlibSync } from "fflate";
import { openFile } from "../src/format/open.ts";
import { FormatError } from "../src/format/header.ts";
import {
  decodeIndexSection,
  decodeIndexSectionInline,
  indexSectionTransferables,
  type IndexSectionInput,
} from "../src/format/indexSection.ts";
import type { ByteSource } from "../src/io/ByteSource.ts";
import { TINY_LCMS_B64 } from "./fixtures/tiny.lcms.base64.ts";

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

/** A raw TIDX section with `n` records (only offset and mz_min set). */
function tidxRaw(n: number): Uint8Array {
  const b = new Uint8Array(16 + n * 80);
  const v = new DataView(b.buffer);
  v.setUint32(0, n, true);
  v.setUint32(4, Math.min(n, 1), true);
  v.setUint32(8, 80, true);
  for (let i = 0; i < n; i++) {
    v.setBigUint64(16 + i * 80, BigInt(64 + i), true);
    v.setUint32(16 + i * 80 + 20, 0xffffffff, true);
    v.setFloat64(16 + i * 80 + 32, 100 + i, true);
  }
  return b;
}

describe("index section decode (TIDX/SCAN off-thread hook)", () => {
  it("openFile routes TIDX and SCAN through decodeIndex; result equals the default", async () => {
    const plain = await openFile(new BufferSource(tinyBytes()));
    const seen: string[] = [];
    const hooked = await openFile(new BufferSource(tinyBytes()), {
      decodeIndex: (input) => {
        seen.push(input.tag);
        return decodeIndexSectionInline(input);
      },
    });
    expect(seen).toEqual(["TIDX", "SCAN"]);
    expect(hooked.tidx).toEqual(plain.tidx);
    expect(hooked.scans).toEqual(plain.scans);
  });

  it("a decoder returning the wrong section is rejected", async () => {
    await expect(
      openFile(new BufferSource(tinyBytes()), {
        decodeIndex: (input) => decodeIndexSectionInline({ ...input, tag: "SCAN" }),
      }),
    ).rejects.toThrow(FormatError);
  });

  it("zlib section: inflates, decodes and survives a transfer (worker reply path)", () => {
    const raw = tidxRaw(1000);
    const stored = zlibSync(raw).slice().buffer;
    const input: IndexSectionInput = { tag: "TIDX", stored, encoding: 1, rawLength: raw.length };
    const s = decodeIndexSection(input);
    if (s.tag !== "TIDX") throw new Error("wrong tag");
    expect(s.tidx.tileCount).toBe(1000);
    expect(s.tidx.offset[999]).toBe(64 + 999);
    expect(s.tidx.mzMin[5]).toBe(105);
    const transfer = indexSectionTransferables(s);
    expect(transfer.length).toBe(16); // one buffer per TileIndex field array
    const moved = structuredClone(s, { transfer });
    expect(transfer[0].byteLength).toBe(0); // detached: moved, not copied
    if (moved.tag !== "TIDX") throw new Error("wrong tag");
    expect(moved.tidx.mzMin[999]).toBe(1099);
  });

  it("a wrong raw length is a FormatError", () => {
    const raw = tidxRaw(10);
    const stored = zlibSync(raw).slice().buffer;
    expect(() =>
      decodeIndexSection({ tag: "TIDX", stored, encoding: 1, rawLength: raw.length + 1 }),
    ).toThrow(FormatError);
  });
});
