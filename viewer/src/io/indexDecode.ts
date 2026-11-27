// Off-thread decoder for the TIDX / SCAN sections read at open (see
// workers/indexWorker.ts). Small sections - every file of today's sizes -
// decode inline as before: a worker start costs more than it saves there.
import { FormatError } from "../format/header.ts";
import {
  decodeIndexSectionInline,
  type IndexSection,
  type IndexSectionDecoder,
  type IndexSectionInput,
} from "../format/indexSection.ts";
import type { IndexWorkerReply } from "../workers/indexWorker.ts";

/** Stored (compressed) bytes at or above which a section decodes in a worker. */
export const OFF_THREAD_MIN_STORED_BYTES = 4 << 20;

export const decodeIndexSectionOffThread: IndexSectionDecoder = (input) => {
  if (input.stored.byteLength < OFF_THREAD_MIN_STORED_BYTES) {
    return decodeIndexSectionInline(input);
  }
  return new Promise<IndexSection>((resolve, reject) => {
    const worker = new Worker(new URL("../workers/indexWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (ev: MessageEvent<IndexWorkerReply>) => {
      worker.terminate();
      const r = ev.data;
      if ("section" in r) resolve(r.section);
      else reject(r.formatError ? new FormatError(r.err) : new Error(r.err));
    };
    worker.onerror = (ev: ErrorEvent) => {
      worker.terminate();
      reject(new Error(`index decode worker failed: ${ev.message || "unknown error"}`));
    };
    const msg: IndexSectionInput = input;
    worker.postMessage(msg, [input.stored]);
  });
};
