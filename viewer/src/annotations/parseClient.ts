// Starts the annotation parse worker (annotations/parseWorker.ts) and waits for the
// reply (PLAN_FRAGMENTS R0). One worker per parse, terminated as soon as the parse is
// over. A worker that cannot start is reported as an error: there is no main-thread
// fallback parse.
//
// The bytes input is transferred, which detaches the sender's buffer: keep a copy
// before the call if the bytes are still needed afterwards.
import { AnnotationError, type ParseResult } from "./parse.ts";
import type { ParseInput, ParseProgress, ParseWorkerMessage } from "./parseWorker.ts";

export interface ParseOffThreadOptions {
  /** called for progress reports while the worker reads a File / URL input */
  onProgress?: (p: ParseProgress) => void;
  /** aborting cancels the parse; the promise then never settles (the caller moved on) */
  signal?: AbortSignal;
}

export function parseAnnotationsOffThread(input: ParseInput, opts: ParseOffThreadOptions = {}): Promise<ParseResult> {
  return new Promise<ParseResult>((resolve, reject) => {
    if (opts.signal?.aborted) return; // already cancelled: never settle, never start a worker
    let worker: Worker;
    try {
      worker = new Worker(new URL("./parseWorker.ts", import.meta.url), { type: "module" });
    } catch (e) {
      reject(new Error(`the annotation parse worker cannot start: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    let done = false;
    const cleanup = (): void => opts.signal?.removeEventListener("abort", onAbort);
    const onAbort = (): void => {
      if (done) return;
      done = true;
      cleanup();
      worker.terminate(); // the promise is deliberately left unsettled: the result is stale
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = (ev: MessageEvent<ParseWorkerMessage>) => {
      const msg = ev.data;
      if ("progress" in msg) {
        opts.onProgress?.(msg.progress);
        return;
      }
      if (done) return;
      done = true;
      cleanup();
      worker.terminate();
      if ("result" in msg) resolve(msg.result);
      // (in checks, not the boolean discriminant: the project compiles without strictNullChecks)
      else reject(msg.annotationError ? new AnnotationError(msg.err) : new Error(msg.err));
    };
    worker.onerror = (ev: ErrorEvent) => {
      if (done) return;
      done = true;
      cleanup();
      worker.terminate();
      reject(new Error(`the annotation parse worker failed: ${ev.message || "it could not be started"}`));
    };
    const transfer = input.kind === "bytes" ? [input.bytes.buffer] : input.kind === "stream" ? [input.stream] : [];
    worker.postMessage(input, transfer);
  });
}
