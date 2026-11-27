// Off-thread index decode: a TIDX section at or above the 4 MiB threshold is
// decoded in workers/indexWorker.ts (the stored buffer is transferred, so it
// is detached afterwards); a small one decodes inline (buffer untouched).
import { expect, test } from "@playwright/test";

test("large TIDX decodes in the index worker, small inline; same result", async ({ page }) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const m = await import("/src/io/indexDecode.ts");
    const fmt = await import("/src/format/indexSection.ts");
    const make = (n: number): ArrayBuffer => {
      const b = new ArrayBuffer(16 + n * 80);
      const v = new DataView(b);
      v.setUint32(0, n, true);
      v.setUint32(4, 1, true);
      v.setUint32(8, 80, true);
      for (let i = 0; i < n; i++) {
        v.setBigUint64(16 + i * 80, BigInt(64 + i), true);
        v.setUint32(16 + i * 80 + 20, 0xffffffff, true);
        v.setFloat64(16 + i * 80 + 32, 100 + i, true);
      }
      return b;
    };
    const n = 60000; // 4.8 MB raw > OFF_THREAD_MIN_STORED_BYTES
    const big = make(n);
    const rawLength = big.byteLength;
    const expected = fmt.decodeIndexSection({ tag: "TIDX", stored: make(n), encoding: 0, rawLength });
    const got = await m.decodeIndexSectionOffThread({ tag: "TIDX", stored: big, encoding: 0, rawLength });
    const small = make(10);
    await m.decodeIndexSectionOffThread({ tag: "TIDX", stored: small, encoding: 0, rawLength: small.byteLength });
    let bad = "";
    try {
      const corrupt = make(n);
      new DataView(corrupt).setUint32(0, n + 1, true); // header says one record more
      await m.decodeIndexSectionOffThread({ tag: "TIDX", stored: corrupt, encoding: 0, rawLength });
    } catch (e) {
      bad = `${(e as Error).constructor.name}: ${(e as Error).message}`;
    }
    if (got.tag !== "TIDX" || expected.tag !== "TIDX") throw new Error("wrong tag");
    let same = got.tidx.tileCount === expected.tidx.tileCount;
    for (let i = 0; i < n && same; i++) {
      same = got.tidx.offset[i] === expected.tidx.offset[i] && got.tidx.mzMin[i] === expected.tidx.mzMin[i];
    }
    return {
      threshold: m.OFF_THREAD_MIN_STORED_BYTES,
      rawLength,
      bigDetached: big.byteLength === 0,
      smallDetached: small.byteLength === 0,
      same,
      bad,
    };
  });
  expect(r.rawLength).toBeGreaterThanOrEqual(r.threshold);
  expect(r.bigDetached).toBe(true);
  expect(r.smallDetached).toBe(false);
  expect(r.same).toBe(true);
  expect(r.bad).toMatch(/^FormatError: TIDX: /);
});
