# Embed protocol reference

_Audience: developers of a host application driving the embedded viewer._

The tables of message types, fields and reply payloads. The rules behind them — the switch,
the transports' origin checks, how host annotations are validated and placed, how a region
is fitted, what `viewChanged` guarantees — are `plans/PLAN_EMBED.md` §3.1–3.8; this page only
lists what is on the wire. The guide for hosts is [Embedding the viewer](../embedding.md).

All times in every message are **seconds** of absolute retention time. (The viewer stores RT
in seconds; a host that works in minutes converts at the boundary.)

## Envelope

Every message is a JSON object with `v: 1`, a `type`, and an optional `id` (string). A message
with an `id` gets exactly one reply: `{v: 1, type: "reply", re: <id>, ok, error?, …}`. An
unknown `type`, a wrong `v` or a bad field answers `ok: false` with an `error` naming the
field (nothing is thrown into the page and the view does not change); a message with no `id`
that cannot be understood is dropped with one console warning. The transport is the
`webview2` or `parent` carrier chosen by the page URL (§3.4 of the plan); the envelope is the
same over both.

## Host → viewer

| type | fields | effect | reply extras |
|---|---|---|---|
| `config` | `menus: "view" \| "none"`, `infoPanel`, `annotationPanel`, `ms2Pane` (booleans), `viewEvents` (boolean, default false), `allowCrossOrigin` (boolean, default false) | start state of the page; may be sent again at any time; only the fields present change | – |
| `open` | `url`, `label` (strings) | close any open file, then open the `.lcms` at `url` (same-origin with the page unless `config.allowCrossOrigin`) through ranged reads | `meta {mzMin, mzMax, rtMin, rtMax, ms1Scans, ms2: null \| {spectra, acquisition}}`, once the root tiles are drawn |
| `close` | – | close the file, back to "Waiting for data…" | – |
| `annotations` | `items: HostAnnotation[]` (below), `replace` (boolean, default true), `tolerance?: {unit: "ppm"\|"da", value}` | set the identifications; `tolerance` sets the fragment-label tolerance | `loaded`, `skipped`, `outside` (counts), `reasons` (first five) |
| `goto` | `mz`, `rt`, optional `mzSpan`, `rtSpan`, `animate` (default true) | aim at a point; with spans, fit that region on screen | – |
| `region` | `mzMin`, `mzMax`, `rtMin`, `rtMax`, `animate` | fit the region (same as `goto` with spans) | – |
| `reset` | – | the whole-file view | – |
| `select` | `annId` | as clicking that identification's label: fly, MS2 selection, DIA labelling | – |
| `show` | `annIds: string[]`, `only` (boolean) | set the shown flags; `only` hides all others | `applied`, `notFound` (counts) |
| `selectSpectrum` | exactly one of `row` (M2IX row, whole number ≥ 0) or `nativeId` (non-empty string) | select that MS2 spectrum | `row` (the row selected) |
| `settings` | any of: `background` (`#rrggbb`), `showGridLines`, `showAxisNumbers`, `showAnnotations` (booleans), `annotationLabels` (number), `mergeIdents` (boolean), `renderDistance` (`"auto"\|"full"\|"long"\|"medium"\|"short"`), `resolution` (`"auto"\|"full"\|"standard"\|"low"`) | apply and save under the embed key (`lcmsworld.embed.settings`); an unknown key, a wrong value or no allowed key at all is an error | `applied` (the keys applied) |
| `getView` | – | ask for the current view | `view` (below), or `null` with no file open |
| `ions` | `annId`, `ions: [{mz, name, color?: "#rrggbb", labelColor?: "#rrggbb"}]` | the host's fragment ions for that identification, used in the MS2 pane instead of the viewer's calculated or stored ones: matched to the shown peaks by m/z within the fragment tolerance (`annotations.tolerance`), each matched peak drawn in `color` and labelled with `name` in `labelColor` (else `color`, else grey). An empty list goes back to the viewer's own ions; a new `annotations` list drops them. At most 5000 ions | `ions` (count kept) |
| `overlay3d` | `lines: [{points: [[mz, rt, height], …], color?: "#rrggbb", width?: number}]` | replace the host 3D overlay: each message is the whole set (an empty `lines` array clears it). Drawn as received on a 2D canvas above the view, never through the tile/LOD pipeline; bounds 1000 lines / 50000 points | `lines`, `points` (counts drawn) |

Navigation and `reset` answer an error while no file is open.

## Viewer → host

| type | fields | when |
|---|---|---|
| `ready` | `version` (build commit), `capabilities: string[]` | once, after the embed chunk has loaded and the transport works; the `type`s this build answers |
| `reply` | `re` (the request `id`), `ok`, `error?`, plus the table above | the answer to a request with an `id` |
| `error` | `message` | an error with no request to answer (a tile read fails, WebGL is lost); a banner shows it too |
| `annotationClicked` | `annId` | a label or an Annotations-panel row was clicked (host items only) |
| `pointPicked` | `mz`, `rt`, `intensity` | the user clicked the 3D surface (the same pick the info panel shows) |
| `pointerMoved` | `x`, `y`, `mz`, `rt`, `intensity` | the pointer moved over the 3D view, at most every 50 ms plus once after it stops: `x`/`y` are canvas CSS pixels, `mz`/`rt`/`intensity` the pick under the cursor (`null` where there is no data). Leaving the canvas sends the null form once (`x: null`, …) so a host highlight clears |
| `spectrumSelected` | `rows: number[]`, `nativeIds: string[]` | the MS2 selection changed; the id is `""` for a row the file gave no SIDS entry for |
| `viewChanged` | `view` | only if `config.viewEvents`; at most every 250 ms, and once more after movement stops |

`view` is `{mzMin, mzMax, rtMin, rtMax}` — the visible ground rectangle clamped to the file —
plus `pose {mz, rt, az, el, dMz}` (the camera `Pose`).

## Host annotations (`annotations.items`)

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
  spectrumId?: string;    // native ID, used by the viewer's own placement
  rtStart?: number; rtStop?: number;
  color?: string;         // "#rrggbb": its 3D label's dot, stem and border, and a stripe on its
                          // Annotations-panel row. Absent = the viewer's red.
  labelColor?: string;    // "#rrggbb": its 3D label's text. Absent = the viewer's text colour.
}
```

Items take the viewer's ordinary annotation path; validation follows the parser's rules
(`charge`/`seq`/`modDeltas` together or not at all, residues from the standard 20, unique
`annId`), bad items are skipped and counted in the reply, and items outside the file's m/z
and RT range are not drawn. The rules are `plans/PLAN_EMBED.md` §3.7.
