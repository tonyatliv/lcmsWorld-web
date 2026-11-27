import { describe, expect, it } from "vitest";
import { PullQueue } from "../src/plugins/pullQueue.ts";

describe("pull queue", () => {
  it("sequential reads across several pulls", () => {
    let n = 0;
    const q = new PullQueue(() => {
      n++;
      if (n > 3) return null;
      return new Uint8Array([n, n, n, n]); // 4 bytes each pull
    });
    // read spans multiple pulls (10 bytes > one 4-byte pull)
    const a = q.read(0, 10);
    expect(a).toEqual(new Uint8Array([1, 1, 1, 1, 2, 2, 2, 2, 3, 3]));
    const b = q.read(10, 2);
    expect(b).toEqual(new Uint8Array([3, 3]));
  });

  it("a non-sequential offset is an error", () => {
    const q = new PullQueue(() => new Uint8Array(4));
    q.read(0, 4);
    expect(() => q.read(8, 4)).toThrow(/not sequential/);
    expect(() => q.read(2, 2)).toThrow(/not sequential/);
  });

  it("null gives end of input: undefined once data is exhausted", () => {
    let n = 0;
    const q = new PullQueue(() => (n++ === 0 ? new Uint8Array([9, 9]) : null));
    expect(q.read(0, 1)).toEqual(new Uint8Array([9]));
    expect(q.read(1, 1)).toEqual(new Uint8Array([9]));
    expect(q.read(2, 1)).toBeUndefined();
  });

  it("consumed bytes are dropped, so the queue stays bounded", () => {
    const q = new PullQueue(() => new Uint8Array(1024));
    for (let off = 0; off < 100 * 1024; off += 512) {
      const r = q.read(off, 512);
      expect(r).toBeDefined();
      // never hold more than the len that was asked for plus one pull
      expect(q.bufferedBytes()).toBeLessThanOrEqual(512 + 1024);
    }
  });

  it("a read larger than the remaining input returns the short tail", () => {
    let n = 0;
    const q = new PullQueue(() => (n++ < 2 ? new Uint8Array(4) : null));
    const r = q.read(0, 100);
    expect(r?.length).toBe(8);
  });

  it("empty pull() results are skipped (defensive)", () => {
    let n = 0;
    const q = new PullQueue(() => {
      n++;
      if (n === 1) return new Uint8Array(0);
      if (n === 2) return new Uint8Array([5]);
      return null;
    });
    expect(q.read(0, 1)).toEqual(new Uint8Array([5]));
  });
});
