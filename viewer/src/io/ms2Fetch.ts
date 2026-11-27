// MS2 view 1.2: main-thread client for the tile worker's "ms2block" message.
import type { Ms2Block } from "../format/ms2.ts";
import type { Ms2BlockPeaks } from "../format/open.ts";
import type { LoaderSource } from "../tiles/Loader.ts";
import type { Ms2BlockOk } from "../workers/tileWorker.ts";

type Descriptor = { url: string } | { blob: Blob } | { port: true };

export class Ms2BlockFetcher {
  private readonly worker: Worker;
  private readonly descriptor: Descriptor;
  private nextId = 1;
  private readonly pending = new Map<number, {
    resolve: (v: Ms2BlockPeaks) => void;
    reject: (e: Error) => void;
  }>();

  constructor(source: LoaderSource, portFactory?: () => MessagePort) {
    this.descriptor = portFactory ? { port: true } : (source as Descriptor);
    if (portFactory && "portFactory" in source) {
      // port reads are served after an init message carries the port
      this.workerPortInit = portFactory();
    }
    this.worker = new Worker(new URL("../workers/tileWorker.ts", import.meta.url), {
      type: "module",
    });
    if (this.workerPortInit) {
      this.worker.postMessage(
        {
          kind: "init",
          scanIds: new Int32Array(0),
          rtStart: new Float32Array(0),
          rtEnd: new Float32Array(0),
          port: this.workerPortInit,
        },
        [this.workerPortInit],
      );
    }
    this.worker.onmessage = (ev: MessageEvent) => {
      const r = ev.data as Ms2BlockOk | { id: number; ok: false; err: string };
      const slot = this.pending.get(r.id);
      if (!slot) return;
      this.pending.delete(r.id);
      if ("mz" in r) slot.resolve({ mz: r.mz, inten: r.inten });
      else slot.reject(new Error(r.err));
    };
  }

  private workerPortInit?: MessagePort;

  fetch(blk: Ms2Block): Promise<Ms2BlockPeaks> {
    const id = this.nextId++;
    return new Promise<Ms2BlockPeaks>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.onerror = () => reject(new Error("ms2 block worker died"));
      this.worker.postMessage({
        kind: "ms2block",
        req: {
          id,
          encoding: blk.encoding,
          offset: blk.offset,
          length: blk.length,
          rawLength: blk.rawLength,
          peakCount: blk.peakCount,
          source: this.descriptor,
        },
      });
    });
  }

  dispose(): void {
    this.worker.terminate();
  }
}
