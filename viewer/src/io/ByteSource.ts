/** Random-access byte source (B7). Offsets are JS numbers (< 2^53). */
export interface ByteSource {
  read(offset: number, length: number): Promise<ArrayBuffer>;
}

/** Fetches ranges over HTTP. Throws a clear error if range requests are unsupported. */
export class HttpRangeSource implements ByteSource {
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  async read(offset: number, length: number): Promise<ArrayBuffer> {
    const res = await fetch(this.url, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
    });
    if (res.status === 200) {
      throw new Error(
        `server does not support range requests (answered 200 for a Range request of ${this.url})`,
      );
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} reading ${this.url} at ${offset}+${length}`);
    }
    return res.arrayBuffer();
  }
}

/** Serves from a Blob (drag-and-drop, file input, OPFS file handles). */
export class BlobSource implements ByteSource {
  readonly blob: Blob;

  constructor(blob: Blob) {
    this.blob = blob;
  }

  async read(offset: number, length: number): Promise<ArrayBuffer> {
    return this.blob.slice(offset, offset + length).arrayBuffer();
  }
}
