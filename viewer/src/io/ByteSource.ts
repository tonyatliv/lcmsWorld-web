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
    let res: Response;
    try {
      res = await fetch(this.url, {
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      });
    } catch (e) {
      // fetch rejects (a bare "Failed to fetch") when the request never got an answer the
      // page may read: no server, a network error, or a cross-origin answer without
      // Access-Control-Allow-Origin. Name the likely causes for whoever serves the file.
      throw new Error(
        `could not read ${this.url} (${e instanceof Error ? e.message : String(e)}): the server is unreachable, ` +
          "or it serves another origin without CORS headers (Access-Control-Allow-Origin for this page, " +
          "and Access-Control-Expose-Headers: Content-Range)",
        { cause: e },
      );
    }
    if (res.status === 200) {
      // a whole-file answer: don't download it
      void res.body?.cancel().catch(() => {});
      // Static hosts and dev servers often answer a missing path with the
      // app's index.html (status 200, Range ignored): that is "not found",
      // not "no range support".
      const type = res.headers.get("content-type") ?? "";
      if (/^text\/html\b/i.test(type)) {
        throw new Error(`file not found: ${this.url} (the server returned a web page instead of the file)`);
      }
      throw new Error(
        `server does not support range requests (answered 200 for a Range request of ${this.url})`,
      );
    }
    if (res.status === 404 || res.status === 410) {
      throw new Error(`file not found: ${this.url} (HTTP ${res.status})`);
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

/**
 * F12/D5: random access over a MessagePort ("attach" on the build worker).
 * Requests {id, offset, length[, gen]} are answered with {id, bytes, gen}.
 * gen >= 0 asks the worker to answer header/tail reads from the snapshot of
 * that checkpoint generation (see PinSource); gen -1 means "disk, tell me the
 * current generation".
 */
export class PortSource implements ByteSource {
  readonly port: MessagePort;
  private nextId = 1;
  private pending = new Map<number, (bytes: ArrayBuffer, gen: number) => void>();

  constructor(port: MessagePort) {
    this.port = port;
    this.port.onmessage = (ev: MessageEvent) => {
      const { id, bytes, gen } = ev.data as { id: number; bytes: ArrayBuffer; gen?: number };
      const res = this.pending.get(id);
      if (res !== undefined) {
        this.pending.delete(id);
        res(bytes, gen ?? -1);
      }
    };
  }

  read(offset: number, length: number): Promise<ArrayBuffer> {
    return this.readGen(offset, length).then((r) => r.bytes);
  }

  readGen(offset: number, length: number, gen?: number): Promise<{ bytes: ArrayBuffer; gen: number }> {
    return new Promise((resolve) => {
      const id = this.nextId++;
      this.pending.set(id, (bytes, g) => resolve({ bytes, gen: g }));
      this.port.postMessage({ id, offset, length, gen: gen ?? -1 });
    });
  }
}

/**
 * F12/D5: a PortSource for the file being built. The first read (openFile's
 * header read) pins the checkpoint generation the worker reports; every later
 * read asks for that generation, so header/tail/META reads always see one
 * consistent checkpoint state even while the next strips overwrite the
 * provisional tail (D5). If the pinned snapshot leaves the worker's window the
 * read fails, and the next checkpoint retries the whole open.
 */
export class PinSource extends PortSource {
  private gen: number | null = null;

  /** start a new pinned open session: the next read re-pins the current generation */
  reset(): void {
    this.gen = null;
  }

  override async read(offset: number, length: number): Promise<ArrayBuffer> {
    const r = await this.readGen(offset, length, this.gen ?? undefined);
    if (this.gen === null) {
      if (r.gen >= 0) this.gen = r.gen; // pin at the generation of the first (header) read
    } else if (r.gen === -2) {
      throw new Error("the file changed while it was being read");
    }
    return r.bytes;
  }
}
