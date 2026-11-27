import { unzlibSync } from "fflate";

/**
 * zlib inflate for the tile worker: the browser's own (DecompressionStream, compiled code,
 * about 3 times faster) where there is one, else fflate. `inflateKind` says which, for
 * Diagnostics.
 */
export type InflateKind = "browser" | "fflate";

function detect(): InflateKind {
  if (typeof DecompressionStream === "undefined") return "fflate";
  try {
    new DecompressionStream("deflate"); // "deflate" is the zlib format here
    return "browser";
  } catch {
    return "fflate"; // the API without this format
  }
}

export const inflateKind: InflateKind = detect();

/** Throws when the data is damaged or does not inflate to exactly rawLength bytes. */
export async function inflate(raw: Uint8Array<ArrayBuffer>, rawLength: number, kind: InflateKind = inflateKind): Promise<Uint8Array<ArrayBuffer>> {
  if (kind === "fflate") {
    const out = new Uint8Array(unzlibSync(raw));
    if (out.length !== rawLength) throw new Error(`inflated ${out.length} bytes, expected ${rawLength}`);
    return out;
  }
  const ds = new DecompressionStream("deflate");
  const writer = ds.writable.getWriter();
  // a damaged stream rejects these as well as the reads below, which report it
  writer.write(raw).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const out = new Uint8Array(rawLength);
  let n = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (n + value.length > rawLength) {
      void reader.cancel().catch(() => {});
      throw new Error(`inflated more than the expected ${rawLength} bytes`);
    }
    out.set(value, n);
    n += value.length;
  }
  if (n !== rawLength) throw new Error(`inflated ${n} bytes, expected ${rawLength}`);
  return out;
}
