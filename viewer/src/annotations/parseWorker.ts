/// <reference lib="webworker" />
// Parses identification files off the main thread (PLAN_FRAGMENTS R0): a module worker
// per parse, started and terminated by annotations/parseClient.ts.
//
// The input is the file's bytes (transferred in), or a File / URL / transferred
// byte stream the worker reads through its byte stream, reporting progress as bytes
// arrive. The stream inputs feed the streaming DIA-NN report reader (R2); bytes still
// cover the small loads. handleParseRequest is exported so the unit tests can run
// the exact worker-side code without a browser.
import { AnnotationError, parseAnnotations, type ParseResult } from "./parse.ts";
import { readAnnotationByteStream } from "./diann.ts";

/** common to every input kind (PLAN_FRAGMENTS R2) */
export interface ParseInputCommon {
  /** run stem of the open file, for DIA-NN run matching (3.10) */
  runStem?: string;
  /** DIA-NN only: return the header + kept lines of this run for the stored companion (N6) */
  keepCompanionLines?: boolean;
}
export interface ParseInputBytes extends ParseInputCommon {
  kind: "bytes";
  name: string;
  /** transferred to the worker; detached from the sender's thread by the transfer */
  bytes: Uint8Array;
  runRtMaxSec: number;
}
export interface ParseInputFile extends ParseInputCommon {
  kind: "file";
  name: string;
  file: File;
  runRtMaxSec: number;
}
export interface ParseInputUrl extends ParseInputCommon {
  kind: "url";
  name: string;
  url: string;
  runRtMaxSec: number;
}
/** a byte stream transferred from the main thread (a fetched Response's body, R2) */
export interface ParseInputStream extends ParseInputCommon {
  kind: "stream";
  name: string;
  stream: ReadableStream<Uint8Array>;
  bytesTotal: number | null;
  runRtMaxSec: number;
}
export type ParseInput = ParseInputBytes | ParseInputFile | ParseInputUrl | ParseInputStream;

/** bytes read so far / total bytes, null when the total is not known (no size header) */
export interface ParseProgress {
  bytesDone: number;
  bytesTotal: number | null;
  /** banner text for the load in progress; set by the DIA-NN reader (3.10) */
  message?: string;
}

export type ParseReply =
  | { ok: true; result: ParseResult }
  | { ok: false; err: string; annotationError: boolean };

/** either a progress report or the final reply (what the worker posts back) */
export type ParseWorkerMessage = ParseReply | { progress: ParseProgress };

/** read a byte stream once: the DIA-NN reader decides the format from its first line
 * and either streams the report through (3.10) or hands the bytes back unchanged */
async function parseFromByteStream(
  input: { name: string; runRtMaxSec: number; runStem?: string; keepCompanionLines?: boolean },
  stream: ReadableStream<Uint8Array>,
  bytesTotal: number | null,
  onProgress: (p: ParseProgress) => void,
): Promise<ParseResult> {
  const runStem = input.runStem ?? "";
  const out = await readAnnotationByteStream(stream, { runStem, bytesTotal, keepLines: input.keepCompanionLines, onProgress });
  if (out.kind === "diann") return out.result;
  return parseAnnotations(input.name, out.bytes, input.runRtMaxSec, runStem);
}

export async function handleParseRequest(input: ParseInput, onProgress: (p: ParseProgress) => void): Promise<ParseReply> {
  try {
    // (3.10) a Parquet report would need a Parquet reader, a new dependency: say so
    if (/\.parquet$/i.test(input.name)) throw new AnnotationError("DIA-NN .parquet reports are not supported; export a .tsv report");
    switch (input.kind) {
      case "bytes":
        return { ok: true, result: parseAnnotations(input.name, input.bytes, input.runRtMaxSec, input.runStem ?? "") };
      case "file": {
        const total = input.file.size || null;
        return { ok: true, result: await parseFromByteStream(input, input.file.stream(), total, onProgress) };
      }
      case "url": {
        const resp = await fetch(input.url);
        if (!resp.ok) throw new AnnotationError(`fetch of ${input.url} failed: HTTP ${resp.status}`);
        if (!resp.body) throw new AnnotationError(`no body when fetching ${input.url}`);
        const total = Number(resp.headers.get("content-length") ?? "0") || null;
        return { ok: true, result: await parseFromByteStream(input, resp.body, total, onProgress) };
      }
      case "stream":
        return { ok: true, result: await parseFromByteStream(input, input.stream, input.bytesTotal, onProgress) };
    }
  } catch (e) {
    return {
      ok: false,
      err: e instanceof Error ? e.message : String(e),
      annotationError: e instanceof AnnotationError,
    };
  }
}

// The wiring runs only in a worker scope: on the main thread this module is imported
// for its types and handleParseRequest (tests), and must not claim window.onmessage.
if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  const scope = self as unknown as Worker;
  scope.onmessage = (ev: MessageEvent<ParseInput>) => {
    void handleParseRequest(ev.data, (p) => scope.postMessage({ progress: p })).then((reply) => scope.postMessage(reply));
  };
}
