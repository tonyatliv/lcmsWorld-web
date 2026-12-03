# PLAN_EMBED — an embeddable viewer driven by a host application (stages E0–E8)

Status: **written 2026-12-02, not started.** Viewer only, apart from the optional stage E7
(a Windows build of the `lcms` tool). No `.lcms` format change; `PLAN.md` Part B is untouched.
No new npm or cargo dependencies. Read `AGENTS.md` first. The "Autonomous run" rules in
`plans/PLAN_FINISH.md` Part 1 apply: stages in order, one commit per finished stage, never
push, never run `scripts/save-to-dropbox.sh`, three attempts then BLOCKED, never fake or
weaken a test, add files by name (never `git add -A` / `git add .`).

Documentation impact: new `docs/embedding.md` (how to embed), new
`docs/reference/embed-protocol.md` (the message table), a line in `docs/README.md`,
`DECISIONS.md` (one entry per stage where a choice was made that this plan does not fix).
`docs/user/*` is unchanged: the standalone viewer does not change.

How to use this plan: do the stages in order, one at a time. Each stage names the design
items (Part 3) it implements; read those in full first. Every "Done when" item is pass/fail;
record the measured value in `PROGRESS.md`. If one cannot be reached, stop and report. Do not
loosen it.

## Part 1 — What this is for

A desktop program (for example a C# WinForms application) shows the 3D MS1 view
in a panel, using Microsoft WebView2 (Edge's embedded browser). The host already reads the raw
data itself. It gives the viewer a ready `.lcms` file, the identifications, and instructions
("show this region", "select this identification"). The viewer reports what the user clicks.
The same mechanism must work in a plain `<iframe>` (a web host) so it can be tested in
Playwright without WebView2.

**Hard constraint (the user, 2026-12-02): the standalone viewer does not change.** Without
the embed switch (3.1), the viewer looks and behaves exactly as today, and every existing test
passes unchanged. The embed code lives in its own chunk. That chunk is never fetched in
standalone use, the same way the flight mode is loaded (`main.ts`, "Secret flight mode").

In embedded use the viewer is a viewer only. It does not open, build or store files, does not
load annotation files, and does not look for companion files. The host does all of that.

Not included: building `.lcms` inside the embedded viewer from a host stream (optional stage
E8); editing identifications; any change to the MS2 pane's own logic; a C# library (the docs
show the host side as an example only).

## Part 2 — Facts this rests on (read from the code, 2026-12-02)

| Item | Where |
|---|---|
| URL start-up parameters (`?url=`, `?file=`, `?ann=`) | `viewer/src/main.ts` `boot()`, end of the function |
| Opening a `.lcms` by URL: `showFile(new HttpRangeSource(abs), label)` | `main.ts`, `app/open.ts` (`createOpener`) |
| `HttpRangeSource` **requires** HTTP 206 range answers and throws "server does not support range requests" on 200 | `viewer/src/io/ByteSource.ts` |
| Loading annotations from bytes: `loadAnnotations(name, bytes, auto)`; the `Annotation` type (m/z, rt **seconds**, label, score, accession, mods, spectrumId, charge, seq, modDeltas, rtStart/rtStop) | `app/annotations.ts`, `annotations/parse.ts` |
| Flying to an identification (also selects its spectrum, DIA labelling): `flyTo(a, how)` | `app/annotations.ts` |
| A clicked annotation label calls `flyTo` through `annotationDeps()` → `drawAnnotations` | `main.ts`, `annotations/draw.ts` |
| Camera pose in data units, and applying one: `Pose {mz, rt, az, el, dMz}`, `camPose()`, `applyCamPose()` | `camera/link.ts`, `main.ts` |
| Whole-file view: `resetView()` | `main.ts` |
| Cursor pick: `doPick(px, py)` → `PickResult` | `app/pick.ts` |
| MS2 selection: `pickSpectrumAt`, `selectAnnotationSpectrum(row)`, `stepMs2Selection` | `app/ms2pane.ts` |
| Menus are built from `MenuActions`: Open, Open from URL, stored files, demo, plugins, close… | `app/menus.ts` |
| Landing page with an Open button; drag and drop wired in `wireUi()` | `index.html` `#landing`, `main.ts` |
| Settings in `localStorage` key `lcmsworld.settings`; per-file views (`ui/store.ts`); OPFS for builds and stored companions | `ui/settings.ts`, `ui/store.ts`, `ui/build.ts`, `app/annotations.ts` |
| Linked cameras over `BroadcastChannel` (`lcmsworld-camera-v1`) | `main.ts` `initCamLink()` |
| Lazy chunk precedent: flight mode is imported only after "flyby" is typed | `main.ts` |
| Test-only files are served through `page.route`, never from `public/` (the plugin e2e test) | `e2e/plugin.spec.ts` |

## Part 3 — Design

### 3.1 The switch

- Embedded mode is on only when the page URL has `embed=1`. Any other value, or none, means
  standalone. There is no setting, menu item or stored flag for it.
- `main.ts` `boot()` checks the parameter once. In standalone it does nothing more: one
  `URLSearchParams` lookup. In embedded mode it does `import("./embed/index.ts")`, a separate
  chunk, and hands it the hooks in 3.3. The URL parameters `url`, `file` and `ann` are
  **ignored** in embedded mode; the host uses `open` (3.5).
- The transport (3.4) is chosen from `transport=webview2|parent` (default `webview2` if
  `window.chrome?.webview` exists, else `parent`).

### 3.2 What embedded mode changes in the page

All of it is done by the embed chunk at start-up, through the hooks in 3.3; none of it is a
condition scattered through standalone code.

- **Menus:** only the View and Annotations menus stay, minus every item that opens, builds,
  stores or loads a file: Open, Open from URL, stored files, demo, plugins, Load annotations,
  Load matching annotation files. Help keeps About, which says "embedded". The host may hide
  the menu bar completely (`config.menus: "none"`).
- **Landing page:** replaced by a one-line "Waiting for data…" until the first `open`.
- **Drag and drop, the file input and `?url=`:** off.
- **Companion annotation lookup, OPFS writes, per-file view saving:** off.
- **Linked cameras (BroadcastChannel) and flight mode:** off.
- **Settings:** read and saved under a separate key, `lcmsworld.embed.settings`, so an
  embedded copy served from the same origin as a standalone copy never changes the
  standalone settings. The host can also set them (3.5 `settings`).
- **Panels** (info panel, annotation panel, MS2 pane): available as today. The host sets
  their start state with `config` (a host with its own MS2 view will normally hide
  the pane).

### 3.3 Hook points in standalone code (the only standalone change)

A single object in `app/state.ts`:

```ts
export const embed: {
  /** set only by the embed chunk; null in standalone */
  hooks: null | {
    annotationClicked(a: Annotation): void;
    pointPicked(p: PickResult): void;
    spectrumSelected(rows: number[]): void;
    viewChanged(): void;
  };
} = { hooks: null };
```

The call sites (`flyTo` when a label or panel row is clicked; the pick after a click on the
surface; the MS2 selection change; `scheduleSave`/the view-change path) each get one line:
`embed.hooks?.x(...)`. In standalone `hooks` is null, so the cost is one null check, and the
behaviour is unchanged. `MenuActions` and `wireUi()` get the means to omit items and to skip
wiring drop/landing, used only by the chunk. If an omission needs more than a flag, put the
logic in the chunk, not in `menus.ts`.

### 3.4 Transport

One JSON protocol, two carriers, chosen by 3.1:

- **webview2:** receive with `window.chrome.webview.addEventListener("message", e => e.data)`.
  Send with `window.chrome.webview.postMessage(obj)`. The host side is
  `CoreWebView2.PostWebMessageAsJson` / `WebMessageReceived`.
- **parent:** receive `message` events on `window` and send with
  `window.parent.postMessage(obj, parentOrigin)`. `parentOrigin` comes from the URL parameter
  `parentOrigin=` and is **required**; messages from any other origin are dropped with one
  console warning. Without `parentOrigin` the parent transport refuses to start and shows the
  error in the banner.

The transport is an interface in `embed/transport.ts` (`send(msg)`, `onMessage(fn)`), so
Vitest can drive the protocol through a fake.

### 3.5 Messages, host → viewer

Every message is an object with `v: 1`, a `type` and an optional `id` (string). A message with
an `id` gets exactly one `reply` (3.6). Unknown `type`, wrong `v`, or bad fields: a `reply`
with `ok: false` and a message that names the field. Nothing is thrown into the page, and the
view is not changed.

| type | fields | effect |
|---|---|---|
| `config` | `menus: "view" \| "none"`, `infoPanel`, `annotationPanel`, `ms2Pane` (booleans), `viewEvents` (boolean, default false) | start state of the page (3.2); may be sent again at any time |
| `open` | `url` (string), `label` (string) | close any open file, then open `.lcms` at `url` through `HttpRangeSource`. The URL is resolved against the page, and must be **same-origin with the page** unless `config.allowCrossOrigin` was set. Replies `ok` once the root tiles are drawn, with `meta` (3.6) |
| `close` | – | close the file, back to "Waiting for data…" |
| `annotations` | `items: HostAnnotation[]`, `replace` (boolean, default true), `tolerance?: {unit: "ppm"\|"da", value}` | set the identifications (3.7) |
| `goto` | `mz`, `rt` (seconds), optional `mzSpan`, `rtSpan`, `animate` (default true) | aim at a point; with spans, fit that region on screen (3.8) |
| `region` | `mzMin`, `mzMax`, `rtMin`, `rtMax`, `animate` | fit the region (3.8); same as `goto` with spans |
| `reset` | – | `resetView()` |
| `select` | `annId` | as clicking that identification's label: `flyTo`, MS2 selection, DIA labelling (today's rules) |
| `show` | `annIds: string[]`, `only` (boolean) | set the shown flags; `only` hides all others (as "Show only these") |
| `selectSpectrum` | `row` (M2IX row) or `nativeId` | select that MS2 spectrum (as today's `selectAnnotationSpectrum`) |
| `settings` | a partial of an allow-list: `background`, `showGridLines`, `showAxisNumbers`, `showAnnotations`, `annotationLabels`, `mergeIdents`, `renderDistance`, `resolution` | apply, and save under the embed key |
| `getView` | – | reply with the current view (3.6) |

### 3.6 Messages, viewer → host

| type | fields | when |
|---|---|---|
| `ready` | `v: 1`, `version` (build commit), `capabilities: string[]` (the `type`s supported) | once, after the chunk has loaded and the transport works |
| `reply` | `re` (the request `id`), `ok`, `error?`, plus per type: `open` → `meta {mzMin, mzMax, rtMin, rtMax, ms1Scans, ms2: null \| {spectra, acquisition}}`; `getView` → `view` | answer to a request with an `id` |
| `error` | `message` | an error with no request to answer (a tile read fails, WebGL lost). The banner also shows it |
| `annotationClicked` | `annId` | a label or annotation-panel row was clicked |
| `pointPicked` | `mz`, `rt`, `intensity` | the user clicked the surface (the existing pick) |
| `spectrumSelected` | `rows: number[]`, `nativeIds: string[]` | the MS2 selection changed |
| `viewChanged` | `view` | only if `config.viewEvents`; at most every 250 ms, and once after movement stops |

`view` is `{mzMin, mzMax, rtMin, rtMax}` of the ground area on screen (the visible ground
rectangle, clamped to the file) plus the `Pose` from `camera/link.ts`.

### 3.7 Host annotations

```ts
interface HostAnnotation {
  annId: string;          // the host's key; unique; returned in annotationClicked
  label: string;          // shown text, e.g. the modified sequence
  mz: number;             // precursor m/z
  rt: number;             // seconds
  charge?: number;
  seq?: string;           // stripped sequence, 20 standard residues
  modDeltas?: [number, number][]; // as Annotation.modDeltas (0 = N-term, n+1 = C-term)
  score?: number;         // higher = better
  accession?: string;
  mods?: string;
  spectrumId?: string;    // native ID, used by today's placement (3.6 of PLAN_FRAGMENTS)
  rtStart?: number; rtStop?: number;
}
```

- These become ordinary `Annotation` objects and take today's path after parsing: range
  filter, sort, placement by spectrum ID, merge, drawing. The `annId` is kept in a
  `Map<Annotation, string>` inside the embed chunk. **The `Annotation` type does not change.**
- Validation follows today's parser rules: `charge`, `seq` and `modDeltas` are set together or
  not at all (`parse.ts` 3.1 note), and a residue outside the 20 is an error for that item.
  Bad items are skipped and counted, and the reply says how many and why (first 5 reasons).
- 200,000 items must load. That is a DIA-scale list.

### 3.8 Fitting a region

A new pure function (no DOM, Vitest) in `coords.ts` or `camera/`:
`fitRegion(meta, region, viewport, camera angles, stretch) → Pose`. It chooses target = region
centre and the largest `dMz` that keeps the region's four ground corners inside the viewport
with a 5 % margin, at the current azimuth and elevation, clamped like every move. `goto`
without spans keeps the current distance unless it is larger than 0.15 (the `flyTo` rule) and
aims at the point. `animate: false` applies the pose at once (`applyCamPose`); `animate: true`
uses the same eased move as `flyTo`.

### 3.9 What the host must provide (for `docs/embedding.md`)

- The viewer's `dist/` files, served over https at a stable origin. In WebView2:
  `SetVirtualHostNameToFolderMapping("lcmsviewer.local", folder, Allow)`, page
  `https://lcmsviewer.local/index.html?embed=1`.
- Each `.lcms` file under a URL that answers **Range requests with 206** and
  `Content-Range`. If the virtual-host mapping does not answer 206 (to be checked in E6), the
  host serves the file from a `WebResourceRequested` handler. The docs give a short C#
  example. E6 measures which way is needed.
- RT in **seconds** in every message (a host that works in minutes converts at the boundary).

## Part 4 — Stages

### E0 — Baseline ★
Before any change, record: the full Vitest and Playwright results (counts), the `npm run
build` output sizes of `dist/` (total and the main chunk), and a **standalone snapshot**: the
menu bar as a JSON list of every menu and item label, plus whether the landing page and
drag-and-drop are present. Make it with a new e2e spec `e2e/embed-standalone.spec.ts` that
writes `e2e/fixtures/embed/standalone-menus.json`. Commit the snapshot.
**Done when:** all existing tests pass (counts recorded); the snapshot file exists; sizes
recorded in `PROGRESS.md`.

### E1 — The switch and the empty chunk ★
3.1 and 3.3: the `embed` object in `state.ts`, the one-line call sites, `embed/index.ts` loaded
only with `embed=1`, `ready` sent over a transport stub that logs to the console.
**Done when:** every existing test passes unchanged; `embed-standalone.spec.ts` passes. That
spec now also checks: (a) without `embed=1` no request is made for any `embed` chunk (from the
network log), and the menu snapshot equals E0's byte for byte; (b) with `embed=1` the chunk
loads. The main chunk grows by less than 2 KB (measured).

### E2 — Transports and the protocol core ★★
3.4, and from 3.5/3.6: `config`, `open`, `close`, `reply`, `error`, `ready`, `getView` (pose
only for now). Add a test host page `e2e/fixtures/embed/host.html` with an iframe and a log of
messages, served only through `page.route` (as the plugin test does). The webview2 transport
is tested with an `addInitScript` fake `window.chrome.webview` that records `postMessage`
calls and can dispatch `message` events.
**Done when:** e2e, through both transports: `open` of `public/fixtures/small_ms2.lcms`
replies `ok` with the right `meta` (compared with `lcms info`); `open` of a URL whose server
answers 200 replies `ok: false` with the range error; `open` of a cross-origin URL is refused;
messages from a wrong origin are dropped; a bad message gets an error reply naming the field;
`close` returns to "Waiting for data…". Vitest covers message validation through the fake
transport.

### E3 — Embedded page ★
3.2: menu trimming, landing replacement, no drop/file input/companions/OPFS/per-file
save/camera link/flight, separate settings key, `config` for panels and `menus: "none"`.
**Done when:** an e2e spec checks every item in the 3.2 list in embedded mode (for example:
dropping an `.mzML` does nothing; no OPFS directory is created, checked with
`navigator.storage.getDirectory()` listing; `localStorage` key `lcmsworld.settings` is
untouched after changing a setting). The standalone snapshot still matches.

### E4 — Navigation ★
3.8 and the `goto`, `region`, `reset`, `getView` (full `view`), `viewChanged` messages.
**Done when:** Vitest for `fitRegion` (regions at the corners and centre of a file, a region
larger than the file, zero-width spans, three camera angles: all corners within the viewport
and the 5 % margin, and the fit not more than 10 % looser than needed); e2e: after
`region` the reported `view` contains the region, and is at most 1.25× its size in each axis
at the default angle; `viewChanged` arrives at most every 250 ms during a scripted drag, and
once after.

### E5 — Annotations from the host ★★
3.7, `select`, `show`, `annotationClicked`.
**Done when:** e2e with `small_ms2.lcms`: items loaded from the host draw the same labels as
the same rows loaded today as a CSV file (compare the label list, the test hook in
`testHooks.ts`); clicking a label sends `annotationClicked` with the right `annId`;
`select` flies to it and selects its spectrum, as a click does today; `show` with `only`
leaves just those shown; bad items are skipped and counted in the reply. Load time for
200,000 generated items is recorded, and the page stays responsive: no main-thread task over
200 ms (recorded).

### E6 — Picks, spectra, and the host contract ★
`pointPicked`, `spectrumSelected`, `selectSpectrum`. Then write `docs/embedding.md` and
`docs/reference/embed-protocol.md`. The protocol reference is the tables of 3.5–3.7; it links
to this plan for the rules. Add an example C# host (WebView2, WinForms) as a code block in the
docs, not built. Check whether a WebView2 virtual-host mapping answers Range requests with
206. If no Windows machine is available to the agent, this is "not run" and the docs say so
and show the `WebResourceRequested` route.
**Done when:** e2e for the three messages (a click on the surface reports the same m/z/RT as
the info panel; `[`/`]` produce `spectrumSelected`); docs written; `docs/README.md` links them;
the standalone snapshot still matches; all checks in `AGENTS.md` pass.

### E7 — Windows `lcms.exe` (optional; needs the user) ★
The host converts its data with `lcms build -` (scan stream on stdin). A Windows host
needs a Windows build. **Ask the user before installing anything.** The
cross-compile route from WSL needs `rustup target add x86_64-pc-windows-gnu` and the
`mingw-w64` package; the other route is building with Rust on Windows itself.
**Done when:** `lcms.exe build - -o x.lcms < stream` on Windows gives a file that `lcms
verify` accepts and that is byte-identical to the Linux build of the same stream; the build
command is in `docs/cli.md`.

### E8 — Build from a host stream (optional; not planned in detail)
For a host without `lcms.exe`: `openStream {url}` builds a `.lcms` in the embedded viewer from
an `LCMSSCAN` stream URL, through the existing build worker. It needs OPFS, which 3.2 turns
off, so it needs a decision from the user first (Part 5, item 1).

## Part 5 — Open decisions (defaults the agent uses unless the user says otherwise)

1. **Who builds the `.lcms`:** the host, with `lcms.exe` (default; the file is built once and
   cached, and opens instantly later), or the viewer from a stream (E8).
2. **Menus in embedded mode:** View and Annotations kept (default), or none.
3. **MS2 pane in embedded mode:** available, start hidden (default). A host may have its own
   MS2 view.
4. **Settings key:** separate `lcmsworld.embed.settings` (default), or shared with standalone.
