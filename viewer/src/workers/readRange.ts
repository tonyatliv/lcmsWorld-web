import type { PortSource } from "../io/ByteSource.ts";

export type RangeSource = { url: string } | { blob: Blob } | { port: true };

export async function readRange(
  offset: number,
  length: number,
  source: RangeSource,
  ctrl: AbortController,
  portSource: PortSource | null = null,
): Promise<Uint8Array<ArrayBuffer>> {
  if (portSource) {
    return new Uint8Array(await portSource.read(offset, length));
  }
  if ("url" in source) {
    const resp = await fetch(source.url, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      signal: ctrl.signal,
      // through its cache, Chromium sends the range requests of one file one at a time
      cache: "no-store",
    });
    if (resp.status !== 206) {
      throw new Error(`HTTP ${resp.status}: server does not support range requests`);
    }
    return new Uint8Array(await resp.arrayBuffer());
  }
  if ("blob" in source) {
    return new Uint8Array(await source.blob.slice(offset, offset + length).arrayBuffer());
  }
  throw new Error("tile worker: no byte source configured");
}
