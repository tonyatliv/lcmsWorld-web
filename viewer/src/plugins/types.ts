// The input plugin contract. A plugin is an ES module listed in
// plugins/manifest.json; the build worker imports it (only when one of the
// plugin's files is opened), calls open() once per file, then pulls the scan
// stream (scanstream.rs, LCMSSCAN v1/v2) from the returned source.
//
// Plugin authors: copy this file; it is the whole contract.

export interface ScanSource {
  /** SYNCHRONOUS. Next bytes of an LCMSSCAN v1/v2 stream (scanstream.rs), in
   *  order. Non-empty while data remains; null once, at the end. */
  pull(): Uint8Array | null;
  /** 0..1, for the progress bar. */
  fraction(): number;
  /** Release everything. Called after the end, after an error, and on cancel.
   *  Must not throw. */
  close(): Promise<void>;
}

export interface PluginModule {
  /** Called once per file. May be async (runtime start, warm-up). */
  open(file: File, log: (msg: string) => void): Promise<ScanSource>;
}
