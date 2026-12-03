## PLAN_EMBED - an embeddable viewer driven by a host application (2026-12-03)

Stages E0-E6 in order. The two optional stages were dropped by the user on 2026-12-03
(E7 needs a Windows machine and a toolchain install; E8 needs a design), so the plan
closed at E6. Plan: `plans/PLAN_EMBED.md`. Per-stage gates and measured numbers in each
section.

## 2026-12-03 — PLAN_EMBED E0: baseline ★

Plan started: `PLAN_EMBED.md` (E0–E8), embeddable viewer driven by a host application.
Hard constraint: the standalone viewer does not change.

- Baseline before any change (tree with only the new e2e spec added):
  - `npx vitest run`: **533 passed** (40 files). After E2/E4 unit tests were added later
    the same day: 563 passed; the pre-existing 533 never changed.
  - `npm run build`: main chunk `dist/assets/index-ExNfjBg7.js` **232,583 B** (gzip 82.99 kB);
    `dist/assets` total **984,881 B**; `dist` total 3,764,743,301 B (includes the copied
    `public/fixtures` and `local` trees; **3,192,656 B** excluding them). The E1 budget is
    the main chunk growing < 2 KB from 232,583 B.
  - `npx playwright test` (full suite): **104 passed, 1 skipped, 1 failed**. The failure is
    the known load flake `flight.spec.ts:183` (ring game; `waitPhase` timed out after 400 s;
    the file alone took 33.6 min in the run). Re-run alone: **pass** (`e2e/flight.spec.ts
    -g "ring game"`, exit 0, 3.5 min). Same family as recorded in
    `archive/progress-8-organize.md` (flight ring game flakes under load) and
    `archive/progress-9-fragments.md:160`.
- New e2e spec `viewer/e2e/embed-standalone.spec.ts`: opens the standalone page, walks every
  top-level menu (labels + item labels), records landing visibility and whether the document
  `drop` event is preventDefault'ed, and compares byte for byte against the committed
  `viewer/e2e/fixtures/embed/standalone-menus.json` (first run writes it). Passes in the full
  run above.
- Done when: all existing tests pass (counts above) — **pass** (the one failure is the
  pre-existing flake, clean solo re-run); snapshot file exists — **pass**; sizes recorded —
  **pass** (this section).
- Cargo: not run (no Rust changes).
- For E1: `viewer/vite.config.ts` carries an uncommitted user change (testdataOut range
  middleware); it is not mine and must stay out of these commits.

## 2026-12-03 — PLAN_EMBED E1: the switch and the empty chunk ★

- Standalone change is the seam only (plan 3.3): `embed = { hooks }` in `app/state.ts`
  (typed by `embed/hooks.ts`), one-line `embed.hooks?.x(...)` call sites (annotation
  labels/panel rows via the flyTo wrappers, surface click -> `pointPicked`, MS2
  `paintSelection`, render's view change), boot guards (camLink, plugins, drop/Ctrl+O/
  flyby/`?url=`, flight), `useSettingsKey()` (settings.ts) and `setViewStoreEnabled()`
  (store.ts), `showFile(..., { silent })` (open.ts). `boot()` is async now but takes no
  await without `?embed=1`, so standalone start-up is unchanged; DECISIONS.md has the
  call-site choices.
- `embed/index.ts` (new chunk, lazy): hooks installed, EMBED_SETTINGS_KEY swap,
  `ready` on the console transport stub the plan names for E1 (E2 replaces it).
- Done when:
  - every existing test passes unchanged — **pass**: `npx vitest run` 563/563 (the new
    fit/protocol unit tests included; they pass but commit with their stages), full
    `npx playwright test` **106 passed / 1 skipped / 0 failed** in 1.3 h (the E2 spec was
    parked outside e2e/ for the run: its stage is not implemented yet);
  - `embed-standalone.spec.ts` passes — **pass** (2 tests): the menu/landing/drop
    snapshot matches E0's byte for byte, and the network log shows the embed chunk
    requested with `?embed=1` and never without;
  - main chunk grows < 2 KB — **pass**: 232,583 -> 233,272 B = **+689 B**;
    the chunk `embed-*.js` is 552 B.
- typecheck / lint / build: clean. Cargo: not run (no Rust change).

## 2026-12-03 — PLAN_EMBED E2: transports and the protocol core ★★

- `embed/transport.ts` (webview2 + parent carriers, origin gate, 3.4),
  `embed/protocol.ts` (validation naming the bad field, exactly-one-reply dispatch,
  3.5/3.6), `embed/hostids.ts` (annId <-> Annotation binding), `embed/index.ts` becomes
  the real chunk: `ready`, `config`, `open` (same-origin rule, meta after the root tiles
  are drawn), `close`, `getView` (pose only until E4), the 250 ms `viewChanged` gate,
  `error` on tile-worker failures and WebGL loss. DECISIONS.md: allowCrossOrigin, the
  one-warning origin gate, landing-in-E2, the LNA launch flag.
- Done when (e2e `viewer/e2e/embed-protocol.spec.ts`, both carriers; host fixture
  served only through page.route; webview2 faked by addInitScript):
  - `open` of small_ms2.lcms replies ok with the meta `lcms info` reports — **pass** on
    the parent transport and on the fake webview2 (compared to the CLI's own output);
  - a 200-only server -> `ok: false` naming "range requests" — **pass**;
  - cross-origin open refused, and no request reaches example.com — **pass**;
  - wrong-origin messages dropped with exactly one console warning — **pass**;
  - bad message -> error reply naming the field (`url`, `v`) — **pass** (e2e + vitest);
  - `close` -> landing says "Waiting for data…" — **pass** (both carriers).
- `npx vitest run` 563 passed (42 files) incl. 14 new protocol tests through the fake
  transport; full `embed-protocol` + `embed-standalone` 7/7; typecheck/lint clean.
- Build: `embed-*.js` 8,210 B (gzip 3.31 kB); main chunk 233,313 B = **+730 B** over the
  E0 baseline (budget < 2 KB), still fetched only with ?embed=1.
- Cargo: not run (no Rust change).

## 2026-12-03 — PLAN_EMBED E3: the embedded page ★

- `wireMenus(actions, embed)` drops the File menu and the Load-annotations / Load-matching
  items when embedded (main.ts passes `embedMod !== null`); the embedded About says it runs
  inside another application. `config` now applies all of 3.2: `menus` none/view toggles
  `#menubar` display, `infoPanel` via `setting("showInfoPanel")`, `ms2Pane`/`annotationPanel`
  via two new EmbedDeps setters (DECISIONS.md). The landing Open row is hidden by the chunk.
- New e2e `viewer/e2e/embed-page.spec.ts` (2 tests, fake webview2 carrier) — Done when:
  every 3.2 item checked in embedded mode — **pass**:
  - menu bar is exactly View/Annotations/Help, no Load-annotations items, About says so;
  - landing shows "Waiting for data…", Open row hidden;
  - dropping an .mzML does nothing (no preventDefault, no banner, landing intact);
  - flyby typed -> no /flight/ request and no window.lcmsFlight; no BroadcastChannel built;
  - a `config` panel switch writes `lcmsworld.embed.settings` and leaves `lcmsworld.settings`
    null; no `lcmsworld.view.*` keys; OPFS root empty (`navigator.storage.getDirectory()`);
  - `config menus:none` hides `#menubar`, `view` shows it; `infoPanel` false/true toggles.
- Standalone still matches: `embed-standalone` snapshot byte-identical; full embed set 9/9
  (standalone 2 + protocol 5 + page 2); `npx vitest run` 563 passed; typecheck/lint clean.
- Build: `embed-*.js` 8.44 kB; main chunk 233,592 B = **+1009 B** over the E0 baseline
  (< 2 KB budget). Cargo: not run (no Rust change).

## 2026-12-03 — PLAN_EMBED E4: navigation ★★

- New `viewer/src/camera/fit.ts` (pure, no DOM): `fitRegion` bisects the camera distance
  for the smallest one that keeps all four region corners at |NDC| <= 0.95 (the plan's
  "viewport and the 5 % margin", DECISIONS.md), and `visibleGroundRect` clips the ground
  plane to the viewport and clamps to the file. `embed` executors: `region`, `goto`
  (point keeps angles, flyTo zoom rule; spans fit), `reset`, `getView` with the full
  `view` (ground rect + Pose, `null` with no file); `navTo` eases distance via
  `distanceTarget` when animate, `setDistance` otherwise. The `viewChanged` throttle now
  guarantees "at most every 250 ms + once after" (always-armed re-checking trailer).
- `viewer/tests/cameraFit.test.ts` (16 tests) — Done when, vitest part — **pass**: centre
  and 2-corner regions x 3 angle pairs keep every corner within the viewport + 5 % margin,
  the target is the region centre, and the fit is <= 10 % looser than needed (1.1001 x dMz
  pushes a corner out unless at the clamp); region larger than the file; huge region
  clamps to the far distance limit; zero-width spans; target clamp; `visibleGroundRect`
  contains/clamps.
- e2e `viewer/e2e/embed-nav.spec.ts` (3 tests) — Done when, e2e part — **pass**:
  - after `region` the reported view contains the region and is <= 1.25x per axis at the
    default angle (region m/z 120-480, RT 5-485: 1.111x/1.021x; DECISIONS.md on why the
    bound needs a screen-shaped near-file region);
  - `goto` then `reset`: view returns to the file extent;
  - scripted ~0.6 s drag: all `viewChanged` gaps >= 240 ms, >= 2 during the drag, and a
    trailing one within 700 ms of mouse-up.
- Full embed set 12/12 (standalone 2 + protocol 5 + page 2 + nav 3), standalone snapshot
  byte-identical; `npm test` 563 passed / 42 files (16 new cameraFit); `npm run build`
  (tsc included) and `npm run lint` clean.
- Build: `embed-*.js` 11.41 kB; main chunk 233,930 B = **+1347 B** over the E0 baseline
  (< 2 KB budget). Cargo: not run (no Rust change).
- Next (E5): host annotations (`annotations` message, `select`, `show`,
  `annotationClicked` with host ids from the committed `embed/hostids.ts`); re-apply
  `config.annotationPanel` once data arrives.

## 2026-12-03 — PLAN_EMBED E5: annotations from the host ★★

- `annotations` message (3.7): items become ordinary `Annotation`s with the parser's
  rules (`embed/hostAnn.ts`, pure, 11 vitest), then take today's path - placement by
  native ID (slice-chunked), range filter, `makeAnnotationSet`, draw. Bad items are
  skipped and counted; the reply says `loaded/skipped/outside` + the first 5 reasons.
  The annId<->Annotation map is rebuilt after placement (two-pointer over the
  order-preserving output; `sameAnnotation` recognises `placeBySpectrum`'s spread
  copies; DECISIONS.md). `select` = flyTo + MS2 selection + DIA labelling without the
  echo; `show` = the panel's setShown/showOnly; `config.annotationPanel` true is
  re-applied when data arrives. New `AnnotationFormat` member "host"; `tolerance` ->
  the pane's fragTolerance.
- e2e `viewer/e2e/embed-annotations.spec.ts` (3 tests) — Done when — **pass**:
  - host-loaded rows deep-equal the same rows loaded as a CSV via ?ann= (label, m/z,
    rt, score, accession, mods, charge, seq, modDeltas, spectrumId, spectrumIndex);
    a bad item answers `skipped:1` with the named reason, FARAWAY is `outside:1`;
  - clicking the label sends `annotationClicked` with the right annId; `select` sets
    the M2IX row (ms2Sel 199) and aims the view (pose within 0.01); `show only:true`
    leaves exactly the two listed shown, then `only:false` adds one back
    (`applied`/`notFound` reported);
  - 200,000 generated items: **696 ms** to the ok reply, **no main-thread task over
    200 ms** (long-animation-frame scripts, 16 ms threshold: worst task 59 ms, worst
    frame 62 ms), 25 rAF frames during the load. Measurement notes in DECISIONS.md.
- Full embed set 15/15 (standalone 2 + protocol 5 + page 2 + nav 3 + annotations 3),
  snapshot byte-identical; `npm test` 574 passed / 43 files; build (tsc) and lint clean.
- Build: `embed-*.js` 15.86 kB; eager standalone `index` 225.54 kB + `shaders` 9.18 kB
  (shared chunk created by rollup when the chunk shares annotation modules with the
  entry; both are static loads) = 234.72 kB, +790 B over E4, +2137 B over E0.
  Cargo: not run (no Rust change).
- Next (E6): nativeIds on pointPicked/spectrumSelected, `selectSpectrum`, `settings`,
  docs/embedding.md + docs/reference/embed-protocol.md, the final full e2e.

## 2026-12-03 — PLAN_EMBED E6: picks, spectra, settings, and the host contract ★

- `pointPicked` (3.3 hook at the click site, E3) and `spectrumSelected` (3.6): the
  MS2 hook now carries `rows` + `nativeIds` (parallel, `""` where the file has no
  SIDS entry). `selectSpectrum` (3.5): by M2IX `row` or by `nativeId`, resolved then
  run through today's `selectAnnotationSpectrum`; unknown names answer a named error.
  `settings` (3.5): the 8-key allow-list, values shape-checked in the protocol,
  applied through the menu's own `saveSettings` path and saved under
  `lcmsworld.embed.settings`; unknown key / bad value / empty message are errors.
  DECISIONS.md has the notes (echo rule for selectSpectrum, `""` ids, 206 not run).
- e2e `viewer/e2e/embed-spectra.spec.ts` (4 tests) — Done when — **pass**:
  - a surface click sends `pointPicked` whose m/z (5 dp) and RT match the Cursor
    section of the info panel at the same point (mz to 1e-4, rt to 0.1 s);
  - `selectSpectrum` by row 199 -> reply `row:199`, `spectrumSelected` rows [199] /
    nativeIds ["controllerType=0 controllerNumber=1 scan=240"]; by native ID
    scan=480 -> row 399; row 999999 and "no such id" answer named errors, as do
    no-selector and row:-2;
  - `[` / `]` produce `spectrumSelected` events; the native ID reported for the
    stepped row resolves back through `selectSpectrum` to the same row, and `]`
    steps back to 199;
  - `settings` applied reply, canvas ratio 0.59 after `resolution:"low"` (0.6
    expected), stored under the embed key, standalone key untouched; `bogus`,
    `resolution:"huge"` and a keyless message refused.
- Docs: `docs/embedding.md` (host guide: transports, what the host must provide, the
  conversation, unbuilt C# WinForms WebView2 example incl. the Range->206
  `WebResourceRequested` handler) and `docs/reference/embed-protocol.md` (3.5-3.7
  tables + envelope + HostAnnotation; links the plan for rules); both linked from
  `docs/README.md`. **WebView2 virtual-host 206 check: not run** — no Windows
  machine available; the docs say so and show the `WebResourceRequested` route.
- Full embed set 19/19 (standalone 2 + protocol 5 + page 2 + nav 3 + annotations 3 +
  spectra 4), snapshot byte-identical. The 200k annotations test re-ran green here:
  858 ms to the reply, 26 frames, and this run recorded **no** long-animation-frame
  entries at the 16 ms threshold (E5 recorded worst task 59 ms; the <200 ms assert
  is against recorded entries).
- Checks: `npm run build` (tsc + vite) clean, `npm test` 574 passed / 43 files, lint
  clean; cargo build/test/clippy(-D warnings)/fmt/doc all pass, `cargo doc` 0
  warnings (no Rust code changed — E6 Done-when names the AGENTS.md checks).
- Build: `embed-*.js` 16.54 kB (+675 B over E5); eager standalone `index` 225.95 kB +
  `shaders` 9.18 kB = 235.14 kB, +415 B over E5 (234.72 kB). The embed chunk is still
  one lazy file and no new eager chunk appeared.
- Next (E7): optional Windows `lcms.exe` — ask the user before installing anything.
  E8: not implemented (user decision). When the user calls the plan complete: move
  PLAN_EMBED.md to plans/, its PROGRESS sections to archive/progress-N-embed.md, and
  add the finished-plans table row.

## 2026-12-03 — PLAN_EMBED complete (E0-E6)

- The standalone viewer is unchanged end to end: the E0 baseline snapshot matched byte for
  byte at every stage, and the embed chunk is fetched only with `?embed=1`.
- The embedded page speaks a small JSON protocol over WebView2 `postMessage` or `postMessage`
  to the parent frame: `config`, `open`/`close`, `annotations`, navigation
  (`goto`/`region`/`reset`/`getView` + throttled `viewChanged`), `select`/`show`/
  `selectSpectrum`/`settings`, and the events `annotationClicked`, `pointPicked`,
  `spectrumSelected`. e2e: 19 tests across five `embed-*.spec.ts` files, all green;
  vitest 574; embed chunk a single lazy 16.5 kB file, eager standalone +415 B over E0.
- Host contract documented: `docs/embedding.md` and `docs/reference/embed-protocol.md`.
- Not run anywhere in the plan: the WebView2 virtual-host Range/206 check (no Windows
  machine available); the docs present the `WebResourceRequested` route until someone
  checks the mapping on Windows.
- E7 (Windows `lcms.exe`) and E8 (build from a host stream): dropped by the user,
  2026-12-03 — see DECISIONS.md.
