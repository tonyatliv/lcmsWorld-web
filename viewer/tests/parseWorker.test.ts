// R0 (PLAN_FRAGMENTS): the parse worker and the direct parser must agree on every
// fixture, for every input kind the protocol allows. The worker-side handler is called
// directly here (Node has no Worker); the client's worker plumbing is tested against a
// stub Worker on globalThis; a real module worker starts in the browser e2e specs that
// load annotations (e2e/annotations.spec.ts).
import { afterAll, describe, expect, it } from "vitest";
import { AnnotationError, parseAnnotations, type ParseResult } from "../src/annotations/parse.ts";
import { parseAnnotationsOffThread } from "../src/annotations/parseClient.ts";
import { handleParseRequest, type ParseInput, type ParseProgress, type ParseReply } from "../src/annotations/parseWorker.ts";
import { CSV_PLAIN, PARSE_FIXTURES, type ParseFixture } from "./fixtures/annotationParseFixtures.ts";

function directReply(f: ParseFixture): ParseReply {
  try {
    return { ok: true, result: parseAnnotations(f.name, f.bytes, f.runRtMaxSec) };
  } catch (e) {
    return { ok: false, err: (e as Error).message, annotationError: e instanceof AnnotationError };
  }
}

describe("parse worker agrees with the direct parser (R0)", () => {
  for (const [i, f] of PARSE_FIXTURES.entries()) {
    it(`bytes input: fixture ${i} (${f.name})`, async () => {
      const reply = await handleParseRequest({ kind: "bytes", name: f.name, bytes: f.bytes, runRtMaxSec: f.runRtMaxSec }, () => undefined);
      expect(reply).toEqual(directReply(f));
    });
  }

  it("File input: same result, progress reported", async () => {
    const f = PARSE_FIXTURES[0];
    const progress: ParseProgress[] = [];
    const reply = await handleParseRequest({ kind: "file", name: f.name, file: new File([new Uint8Array(f.bytes)], f.name), runRtMaxSec: f.runRtMaxSec }, (p) => progress.push(p));
    expect(reply).toEqual(directReply(f));
    expect(progress.at(-1)).toEqual({ bytesDone: f.bytes.length, bytesTotal: f.bytes.length });
  });

  it("URL input: same result, progress reported", async () => {
    const bytes = new TextEncoder().encode(CSV_PLAIN);
    const url = `data:text/plain,${encodeURIComponent(CSV_PLAIN)}`;
    const progress: ParseProgress[] = [];
    const reply = await handleParseRequest({ kind: "url", name: "a.csv", url, runRtMaxSec: 1800 }, (p) => progress.push(p));
    if (!("result" in reply)) throw new Error("expected a parse result");
    expect((reply.result as ParseResult).annotations[0]).toMatchObject({ label: "AAA" });
    expect(progress.at(-1)?.bytesDone).toBe(bytes.length);
  });

  it("a file that cannot be parsed answers with the same message as a thrown AnnotationError", async () => {
    const reply = await handleParseRequest({ kind: "file", name: "x.csv", file: new File([new TextEncoder().encode("foo,bar\n1,2\n")], "x.csv"), runRtMaxSec: 1800 }, () => undefined);
    if (!("err" in reply)) throw new Error("expected an error reply");
    expect(reply.annotationError).toBe(true);
    expect(() => parseAnnotations("x.csv", new TextEncoder().encode("foo,bar\n1,2\n"), 1800)).toThrow(new AnnotationError(reply.err));
  });

  it("a URL that cannot be fetched answers with a clear error", async () => {
    const reply = await handleParseRequest({ kind: "url", name: "a.csv", url: "http://localhost:1/definitely-not-listening.csv", runRtMaxSec: 1800 }, () => undefined);
    if (!("err" in reply)) throw new Error("expected an error reply");
    expect(reply.err.length).toBeGreaterThan(0);
  });
});

// --------------------------------------------------------------------------- client

/** A stand-in for the real Worker: runs the exact worker-side handler and posts back
 * the same message shapes. `dieWith` (when not null) makes the next postMessage fire
 * worker.onerror with that message text instead of parsing. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  static failToStart = false; // constructor throws: the worker script cannot load
  static dieWith: string | null = null; // worker.onerror text for the next parse
  static next(): FakeWorker {
    return FakeWorker.instances.at(-1)!;
  }

  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  terminated = false;
  transferList: readonly unknown[] = [];

  constructor() {
    FakeWorker.instances.push(this);
    if (FakeWorker.failToStart) throw new Error("script could not be downloaded");
  }

  postMessage(input: ParseInput, transfer: readonly unknown[]): void {
    this.transferList = transfer;
    const die = FakeWorker.dieWith;
    if (die !== null) {
      FakeWorker.dieWith = null;
      setTimeout(() => this.onerror?.({ message: die }), 0);
      return;
    }
    void handleParseRequest(input, (p) => this.later({ progress: p })).then((reply) => this.later(reply));
  }

  terminate(): void {
    this.terminated = true;
  }

  private later(msg: unknown): void {
    setTimeout(() => {
      if (!this.terminated) this.onmessage?.({ data: msg });
    }, 0);
  }
}

const realWorker = (globalThis as unknown as { Worker?: unknown }).Worker;
(globalThis as unknown as { Worker: unknown }).Worker = FakeWorker;

afterAll(() => {
  (globalThis as unknown as { Worker: unknown }).Worker = realWorker;
});

/** true when the promise is still pending after `ms` ms (a cancelled parse must never settle) */
async function stillPending(promise: Promise<unknown>, ms = 50): Promise<boolean> {
  const race = await Promise.race([
    promise.then(
      () => "settled",
      () => "rejected",
    ),
    new Promise((r) => setTimeout(() => r("pending"), ms)),
  ]);
  return race === "pending";
}

const bytesOf = (s: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(s);
const bytesInput = (): ParseInput => ({ kind: "bytes", name: "a.csv", bytes: bytesOf(CSV_PLAIN), runRtMaxSec: 1800 });
const fileInput = (): ParseInput => ({ kind: "file", name: "a.csv", file: new File([bytesOf(CSV_PLAIN)], "a.csv"), runRtMaxSec: 1800 });

describe("parse client (R0)", () => {
  it("resolves with the parse result, transfers the bytes and terminates the worker", async () => {
    const result = await parseAnnotationsOffThread(bytesInput());
    expect(result.annotations[0]).toMatchObject({ label: "AAA" });
    const w = FakeWorker.next();
    expect(w.transferList).toHaveLength(1);
    expect(w.transferList[0]).toBeInstanceOf(ArrayBuffer);
    expect(w.terminated).toBe(true);
  });

  it("does not transfer a non-bytes input", async () => {
    const result = await parseAnnotationsOffThread(fileInput());
    expect(result.annotations).toHaveLength(1);
    expect(FakeWorker.next().transferList).toEqual([]);
  });

  it("a parse error rejects with AnnotationError and the worker's message", async () => {
    const bad: ParseInput = { kind: "bytes", name: "x.csv", bytes: bytesOf("foo,bar\n1,2\n"), runRtMaxSec: 1800 };
    await expect(parseAnnotationsOffThread(bad)).rejects.toBeInstanceOf(AnnotationError);
    await expect(parseAnnotationsOffThread(bad)).rejects.toThrow(/required columns/);
  });

  it("progress messages reach onProgress and do not end the parse", async () => {
    const progress: ParseProgress[] = [];
    const result = await parseAnnotationsOffThread(fileInput(), { onProgress: (p) => progress.push(p) });
    expect(result.annotations).toHaveLength(1);
    expect(progress.at(-1)).toEqual({ bytesDone: CSV_PLAIN.length, bytesTotal: CSV_PLAIN.length });
  });

  it("aborting mid-parse terminates the worker and the promise never settles", async () => {
    const abort = new AbortController();
    const p = parseAnnotationsOffThread(bytesInput(), { signal: abort.signal });
    abort.abort();
    expect(await stillPending(p)).toBe(true);
    expect(FakeWorker.next().terminated).toBe(true);
  });

  it("an already-aborted signal starts no worker and settles nothing", async () => {
    const before = FakeWorker.instances.length;
    const p = parseAnnotationsOffThread(bytesInput(), { signal: AbortSignal.abort() });
    expect(await stillPending(p)).toBe(true);
    expect(FakeWorker.instances.length).toBe(before);
  });

  it("a worker that cannot start is reported, not worked around", async () => {
    FakeWorker.failToStart = true;
    await expect(parseAnnotationsOffThread(bytesInput())).rejects.toThrow(/parse worker cannot start: script could not be downloaded/);
    FakeWorker.failToStart = false;
  });

  it("a worker that dies mid-parse is reported", async () => {
    FakeWorker.dieWith = "memory blew up";
    await expect(parseAnnotationsOffThread(bytesInput())).rejects.toThrow(/parse worker failed: memory blew up/);
  });

  it("a worker that dies without a message is reported as a start failure", async () => {
    FakeWorker.dieWith = "";
    await expect(parseAnnotationsOffThread(bytesInput())).rejects.toThrow(/parse worker failed: it could not be started/);
  });
});
