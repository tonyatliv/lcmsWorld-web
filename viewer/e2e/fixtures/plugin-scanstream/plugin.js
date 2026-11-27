/* global FileReaderSync */

// A3 test plugin: a .lcmsscan file is already an LCMSSCAN v1/v2 scan stream,
// so open()/pull() just hand out 1 MiB slices of the dropped file read with
// FileReaderSync. Close counts on a worker global (globalThis) so the e2e
// test can see it, and logs the call through the worker's pluginlog channel.

const SLICE = 1024 * 1024;

let closeCount = 0;

export default {
  async open(file, log) {
    const reader = new FileReaderSync();
    let off = 0;
    log(`open ${file.name} (${file.size} bytes)`);
    return {
      pull() {
        if (off >= file.size) return null;
        const end = Math.min(off + SLICE, file.size);
        const buf = reader.readAsArrayBuffer(file.slice(off, end));
        off = end;
        return new Uint8Array(buf);
      },
      fraction() {
        return file.size === 0 ? 1 : off / file.size;
      },
      async close() {
        closeCount += 1;
        globalThis.__lcmsPluginScanstreamCloses = closeCount;
        log(`close #${closeCount}`);
      },
    };
  },
};
