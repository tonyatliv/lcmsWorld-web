/// <reference lib="webworker" />
// Off-thread inflate + decode of a large TIDX / SCAN section at open, so a file
// with millions of tiles does not freeze the page and the inflated section
// buffer never lives on the main thread. One request per worker; the caller
// terminates it after the reply.
import { FormatError } from "../format/header.ts";
import {
  decodeIndexSection,
  indexSectionTransferables,
  type IndexSection,
  type IndexSectionInput,
} from "../format/indexSection.ts";

export type IndexWorkerReply =
  | { ok: true; section: IndexSection }
  | { ok: false; err: string; formatError: boolean };

self.onmessage = (ev: MessageEvent<IndexSectionInput>) => {
  try {
    const section = decodeIndexSection(ev.data);
    const reply: IndexWorkerReply = { ok: true, section };
    (self as unknown as Worker).postMessage(reply, indexSectionTransferables(section));
  } catch (e) {
    const reply: IndexWorkerReply = {
      ok: false,
      err: e instanceof Error ? e.message : String(e),
      formatError: e instanceof FormatError,
    };
    (self as unknown as Worker).postMessage(reply);
  }
};
