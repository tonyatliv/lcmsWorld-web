// The build worker's plugin read queue: the wasm ReadAdapter asks for
// sequential slices; each slice is served from bytes accumulated by the
// plugin source's synchronous pull(). Consumed bytes are dropped, so memory
// holds at most one pull's output beyond what the builder still needs.

export class PullQueue {
  private chunks: Uint8Array[] = [];
  private start = 0; // stream offset of chunks[0][0] (0 when empty)
  private pulled = 0; // total bytes ever pulled
  private done = false; // pull() returned null
  private pos = 0; // next expected read offset; reads must be sequential
  private readonly pull: () => Uint8Array | null;

  constructor(pull: () => Uint8Array | null) {
    this.pull = pull;
  }

  read(offset: number, len: number): Uint8Array | undefined {
    if (offset !== this.pos) {
      throw new Error(`plugin read is not sequential: asked for ${offset}, expected ${this.pos}`);
    }
    // drop chunks the builder has already consumed
    while (this.chunks.length > 0 && this.start + this.chunks[0].length <= offset) {
      this.start += this.chunks[0].length;
      this.chunks.shift();
    }
    while (!this.done && this.pulled - offset < len) {
      const b = this.pull();
      if (b === null) {
        this.done = true;
        break;
      }
      if (b.length === 0) continue; // defensive: null, not empty, ends the stream
      this.chunks.push(b);
      this.pulled += b.length;
    }
    const avail = Math.min(len, this.pulled - offset);
    if (avail <= 0) return undefined; // end of input
    const out = new Uint8Array(avail);
    let written = 0;
    let i = 0;
    while (written < avail) {
      const ch = this.chunks[i];
      const skip = i === 0 ? offset - this.start : 0;
      const take = Math.min(ch.length - skip, avail - written);
      out.set(ch.subarray(skip, skip + take), written);
      written += take;
      i++;
    }
    this.pos = offset + avail;
    return out;
  }

  /** Bytes held in the queue (for tests and the memory story). */
  bufferedBytes(): number {
    return this.pulled - this.start;
  }
}
