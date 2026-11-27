# Input plugins

_Audience: plugin authors and developers._

The viewer has a generic input-plugin hook: an optional `plugins/manifest.json` beside the
deployed page lists ES-module plugins whose file extensions join the Open/drop routing and
feed the existing build path. With no manifest the viewer behaves exactly as before, and the
built `dist/` bundle contains no plugin code. No vendor-specific code lives in this repository.

This page describes the mechanism. The full key-by-key schema is the table in
[`reference/plugin-manifest.md`](reference/plugin-manifest.md).

## How plugins are loaded

On load the viewer fetches `plugins/manifest.json` beside the page and validates it
(`viewer/src/plugins/manifest.ts`). A missing or unparsable manifest means "no plugins": no
warnings, no changes. An entry with an unknown key, a wrong `v`, or a cross-origin module URL
is rejected with a console warning rather than silently accepted. Module and notice URLs are
resolved against the manifest and must be same-origin as the page.

## Extensions join Open / drop

Each entry's `extensions` (lowercase, `".ext"`) add to the set of file types the Open dialog and
drag-and-drop accept. Opening (or dropping) such a file routes it to the same in-browser build
path as mzML (`viewer/src/workers/buildWorker.ts`), which imports the plugin's module and calls
it instead of using the built-in mzML reader.

## The notice dialog

A plugin may carry a `notice` (`title`, `text`, `url`). Before that plugin is used, the viewer
shows the notice once per browser; accepting is remembered in `localStorage` under
`lcms.plugin.<id>.accepted` and the file is not opened until it is accepted. If storage is
unavailable the dialog simply reappears next time (`viewer/src/plugins/notice.ts`).

## The module contract — what a plugin must produce

A plugin is an ES module whose default export has an `async open(file, log)` returning a
`ScanSource`. `open` is called once per file; the build worker then pulls the stream from it
(the whole contract is `viewer/src/plugins/types.ts`):

- `pull(): Uint8Array | null` — **synchronous**. Next bytes of an **`LCMSSCAN` v1/v2 scan
  stream**, in order. Non-empty while data remains, `null` once, at the end.
- `fraction(): number` — `0..1`, for the progress bar.
- `close(): Promise<void>` — release everything; called after the end, after an error and on
  cancel; must not throw.

The bytes `pull()` yields must be a scan stream; the format is specified in
`plans/PLAN_SERVER.md` §1.4 (scan stream format, version 1) and is not repeated here. A plugin
that reads a vendor format converts it to that stream on the fly; a plugin whose input is
already a stream simply hands it out.

## Walk-through: the bundled test plugin

`viewer/e2e/fixtures/plugin-scanstream/` is a small plain-JS plugin used by `e2e/plugin.spec.ts`.

- `manifest.json` declares `v: 1` and one plugin: `id` `scanstream-test`, name,
  `extensions: [".lcmsscan"]`, `module: "plugin.js"`, a `notice`, and `about`.
- A `.lcmsscan` file is *already* an `LCMSSCAN` v1/v2 stream (the fixture was made with
  `cargo run -p lcms-cli -- export-stream viewer/public/fixtures/small_ms2.lcms -o …`). So
  `plugin.js` `open()` hands out 1 MiB slices of the dropped file with `FileReaderSync`:
  `pull()` returns the next slice and `null` at the end, `fraction()` is bytes-consumed over
  size, and `close()` counts calls for the test to assert on.
- The e2e test serves these files only through `page.route` on `/plugins/`, never from
  `public/`, so the production build stays plugin-free.

## See also

- [`reference/plugin-manifest.md`](reference/plugin-manifest.md) — the manifest schema table.
- [`architecture.md`](architecture.md) — where the build worker sits in the pipeline.
