# PLAN_ANNOTATIONS2 — Annotations menu, panel, matching files, and speed with many annotations

Stages N0–N7. Run them in order. This plan finishes the annotation work of
PLAN_ANNOTATIONS (M0–M5, done). Read this whole file before starting.

**Unsupervised run.** The user is away and will not review this work before it is
committed. Commit every stage as soon as its checks pass; do not wait for review. When
N7 is finished, go straight on to `PLAN_SERVER.md` stages K0–K8 in the same session,
under the same rules, without stopping to ask. Read PLAN_SERVER.md's notes for N6
(K5 and K6) as part of that plan.

## Part 1 — What the user gets, and why

### Problems with the current version
1. **Slow with many annotations.** `drawAnnotations()` (main.ts) passes the *whole*
   list (often 15,000–200,000) to `layoutLabels` on every rendered frame. For each
   one, `projectData` builds a new world transform and a new view-projection matrix.
   That is hundreds of thousands of matrix builds per frame. It also rebuilds every
   DOM element every frame.
2. **No way to choose what is shown** other than a text filter in the Find dialog.

### The new behaviour (modelled on the C++ annotation panel, `gui_lcms.cpp`
`annotationSelector`, simplified)
- On loading, annotations outside the file's m/z and time range are dropped, and the
  rest are **sorted once, best first** (highest score first; annotations without a
  score last). This is done by the supplied `makeAnnotationSet` (N1).
- Every annotation has a **shown** flag. After loading, all are shown.
- **Show best N** (slider): only the best N *shown* entries are ever drawn. The slider
  steps through 0, 10, 25, 50, 100, 200, 500, 1000. **1000 is a hard cap**
  (`MAX_SHOWN`), whatever is stored in settings or asked for (the C++ capped at 999).
  The default is 50.
- **Merge same idents** (check, default off, as in the C++): annotations with the same
  label (the same peptide, ignoring case) become one entry. That entry counts once
  towards N, is drawn once (at its best-scoring shown member), has one row in the
  list, and its checkbox shows or hides all its members.
- **Annotations panel**: a non-modal panel (the view stays usable while it is open).
  It has a **filter** box for an amino-acid subsequence, a peptide, or a protein name
  or accession, and these buttons:
  - **Show**: show every filtered entry.
  - **Hide**: hide every filtered entry.
  - **Show only these**: hide everything else, then show the filtered entries.
  With an empty filter they act on everything (Show all, Hide all).

  Below the buttons is the list of filtered entries, best first, each with a
  checkbox (shown or hidden). Clicking a row's text flies the camera to it and makes
  it shown.
- The filter only affects the panel's list and its buttons. What is drawn is decided
  by the shown flags and N. So "show me albumin peptides" is: type `albu`, press
  **Show only these**.
- **Matching annotation files load automatically.** When a `.lcms` file is opened
  from a server (`?url=`, Open from URL, and later PLAN_SERVER's `?file=`) or from
  the browser's stored files, the viewer looks for an annotation file with the same
  root name: `run1.mzML.lcms` → `run1.mzML.mzid`, … then `run1.mzid`, `run1.mzid.gz`,
  `run1.mzTab`, `run1.mztab`, `run1.csv`, `run1.tsv`, `run1.csv.gz`. The first one found
  that loads is used. A file that is found but cannot be read (for example a CSV
  without the needed columns) is rejected with a banner message, and the next
  candidate is tried. **It must never crash or stop the .lcms file from opening.**
  Files opened from the local disk (Open…, drag and drop) cannot do this, because a
  browser cannot look at neighbouring files. For stored files, an annotation file
  loaded by hand is saved next to the stored `.lcms`, so it loads again next time.
- Not included, as before: the C++ "annotation highlight size", "mark annotations",
  and proximity colouring.

### Filter matching (supplied in `makeMatcher`; do not change it)
The text matches, ignoring case, anywhere in the label or the accession. Text made
only of letters also matches inside the bare amino-acid sequence, so `PEPM` finds
`PEPM(ox)TIDE` and `K.PEPM[+16]TIDE.R`.

### Speed rules (N3)
- Per frame, at most `MAX_SHOWN` annotations are looked at, never the full list.
- The world transform, view-projection matrix and surface-height context are built
  **once per overlay update**, not once per annotation.
- The overlay is not rebuilt when nothing it depends on has changed.
- DOM elements are reused (a pool), not recreated every frame.

## Part 2 — Supplied, tested code (`fix7/`)

- `fix7/selection.ts` → `viewer/src/annotations/selection.ts`
- `fix7/selection.test.ts` → `viewer/tests/selection.test.ts`
- `fix7/companion.ts` → `viewer/src/annotations/companion.ts`
- `fix7/companion.test.ts` → `viewer/tests/companion.test.ts`

These have been tested: 17 tests pass (10 selection, 7 companion), and typecheck and
lint are clean against the current tree. A 200,000-entry set is built and filtered in
about 0.6 s. **Copy them verbatim. Do not rewrite or "improve" them.**

`companion.ts` API (used in N6):

| Export | Use |
|---|---|
| `companionUrls(lcmsUrl)` → `{name, url}[]` | candidate URLs in the order to try; handles `.../run1.lcms` and `api.php?action=read&file=run1.lcms`; `[]` if not a .lcms URL |
| `pickCompanion(lcmsName, availableNames)` | first candidate present in a directory listing (case-insensitive), or null |
| `allCompanions(lcmsName, availableNames)` | every companion present (for deleting) |
| `companionStoreName(lcmsName, loadedName, format)` | the name to save a hand-loaded file under, next to a stored .lcms |
| `looksLikeHtml(bytes)` | a server "not found" page or the dev server's index.html fallback |
| `MAX_COMPANION_BYTES` | 512 MB; larger companions are not loaded automatically |

`selection.ts` API:

| Export | Use |
|---|---|
| `MAX_SHOWN` (1000), `SHOWN_STEPS` | cap and slider values |
| `makeAnnotationSet(list)` → `AnnotationSet` | once, at load; sorts best first, groups, all shown |
| `set.list` | the sorted annotations; **all indices below are into this** |
| `set.version` | bumped by every shown change |
| `filteredEntries(set, filter, merge)` | entries matching the filter, best first (annotation indices, or group indices when `merge`) |
| `entryMembers(set, e, merge)` / `entryLead(set, e, merge)` | members of an entry / the annotation that stands for it |
| `entryState(set, e, merge)` | `"all"`, `"some"` or `"none"` shown (checkbox: checked / indeterminate / unchecked) |
| `setShown(set, entries, merge, on)` / `showOnly(set, entries, merge)` | the panel buttons and checkboxes |
| `shownEntryCount(set, merge)` | for the status line |
| `drawList(set, merge, limit)` | annotation indices to draw, best first, ≤ min(limit, 1000); cached |
| `nearestStep(value)` | slider position for a stored count |

`layout.ts` and `parse.ts` stay as they are.

## Part 3 — Stages

### Autonomous run rules
Follow the "Autonomous run" rules in PLAN_FINISH.md Part 1. In addition:
- Never `git add -A` or `git add .`. Add files by name. Never commit anything under
  `RawFileReader/`. Never push. Never run `save-to-dropbox.sh`.
- If a stage cannot be completed after three attempts, mark it BLOCKED in PROGRESS.md
  with the exact error and go on.
- Record each stage in PROGRESS.md under `## N<k> - <title> - DONE <date>`, as for M0–M5.

### N0 — Start
1. `git status --short`. The minor fixes from `fixes.md` (F1–F5) have been reviewed
   by the user. If they are still uncommitted, commit them first, on their own, by
   name:
   `git add PROGRESS.md fixes.md viewer/src/camera/input.ts viewer/src/main.ts viewer/src/render/shaders.ts viewer/src/ui/axes.ts viewer/tests/axes.test.ts`
   with the message `fixes.md minor fixes F1-F5 (reviewed by the user)`. Do not add
   `.fixes.md.swp`. If other tracked files are modified, do not commit them; note
   them in PROGRESS.md and go on.
2. `git add PLAN_ANNOTATIONS2.md fix7/selection.ts fix7/selection.test.ts fix7/companion.ts fix7/companion.test.ts AGENTS.md PLAN_SERVER.md`;
   commit `Annotation plan 2 + supplied selection and companion code`.

### N1 — Install the supplied module
1. Copy the four `fix7/` files to the places in Part 2, verbatim.
2. Done when: `npm run typecheck`, `npm run lint`, `npm test` pass (17 more tests than
   before).

### N2 — State, loading, settings
1. **settings.ts**
   - `annotationLabels`: keep the name. Default stays 50. Clamp to `0..MAX_SHOWN`
     (import `MAX_SHOWN` from `../annotations/selection.ts`) instead of `0..300`.
   - New boolean `mergeIdents`, default `false`, sanitised like the other booleans.
   - Update `tests/settings.test.ts`: defaults include `mergeIdents: false`. Round-trip
     includes `mergeIdents: true`. Clamp cases become -5→0, 5000→1000, 1000→1000,
     "x"→50, null→50, 40.4→40, 17.6→18.
2. **main.ts `state.annotations`**: the new shape is
   ```ts
   annotations: null as null | {
     name: string;
     format: string;
     rtUnit: string;
     skipped: number;
     outside: number;   // dropped because outside the file's range
     set: AnnotationSet;
     filter: string;    // the panel's filter text, as typed
   },
   ```
   Remove the old `list` field and replace every use:
   - `drawAnnotations` is rewritten in N3.
   - The info panel count becomes `state.annotations.set.list.length`.
   - `showFindDialog` is removed in N5.
3. **`loadAnnotations`**: after parsing, keep only the annotations inside the file's
   m/z and time range (the existing `inside` test). If none are left, give the same
   banner as now and return. Otherwise build `set = makeAnnotationSet(insideList)` and
   store `outside = n - inside`. Keep the existing banner text; it already reports the
   outside count. Then call `annotationPanelRefresh()` (N5; until N5 exists, leave this
   call out and add it in N5).
4. Done when: typecheck, lint and `npm test` pass.

### N3 — Fast overlay
All of this is in main.ts.
1. **Projector built once.** Replace the body of `projectData` with a factory:
   ```ts
   /** Projection of data positions to stage pixels, with the transform and matrix built once. */
   function makeProjector(): ((mz: number, rt: number, y: number) => [number, number] | null) | null {
     if (!canvas || !state.file) return null;
     const t = makeTransform(viewMeta(), state.ui.sx, state.ui.sz);
     const cw = canvas.clientWidth;
     const ch = canvas.clientHeight;
     const vp = state.camera.viewProjection(cw, ch);
     const tmz = state.target.mz;
     const trt = state.target.rt;
     return (mz, rt, y) => {
       const x = mzToWorld(mz, tmz, t);
       const z = rtToWorld(rt, trt, t);
       const px = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
       const py = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
       const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
       if (!(w > 0)) return null;
       return [((px / w) * 0.5 + 0.5) * cw, (1 - ((py / w) * 0.5 + 0.5)) * ch];
     };
   }
   function projectData(mz: number, rt: number, y: number): [number, number] | null {
     return makeProjector()?.(mz, rt, y) ?? null;
   }
   ```
   Do the same for the surface height:
   ```ts
   function makeSurfaceTop(): ((mz: number, rt: number) => number | null) | null {
     const t = state.file ? makeTransform(viewMeta(), state.ui.sx, state.ui.sz) : null;
     const ctx = t ? pickSurfaceCtx(t.kx * t.sx) : null;
     if (!ctx) return null;
     return (mz, rt) => heightAt(ctx, mz, rt)?.y ?? null;
   }
   function surfaceTopY(mz: number, rt: number): number | null {
     return makeSurfaceTop()?.(mz, rt) ?? null;
   }
   ```
   The e2e hooks `window.lcmsProject` and `window.lcmsSurfaceAt` keep calling
   `projectData` and `surfaceTopY`, so their behaviour does not change.
2. **Skip when unchanged.** At module level: `let annKey = "";`. In
   `drawAnnotations`, after the early-out checks, build
   ```ts
   const s = settings();
   const cache = state.cache;
   const key = [
     state.camSig, a.set.version, s.mergeIdents ? 1 : 0, s.annotationLabels,
     canvas?.clientWidth ?? 0, canvas?.clientHeight ?? 0,
     cache ? cache.gridResident + cache.exactResident : 0, // label heights change as tiles arrive
   ].join("|");
   if (key === annKey) return;
   annKey = key;
   ```
   (`a` is `state.annotations`.) In the early-out branch that clears the overlay
   (no file, no annotations, or Show annotations off), also set `annKey = ""`.
   Also set `annKey = ""` wherever `state.annotations` is set or cleared.
3. **Only the draw list is laid out.**
   ```ts
   const idx = drawList(a.set, s.mergeIdents, s.annotationLabels);
   const drawn = idx.map((i) => a.set.list[i]);
   const proj = makeProjector();
   const top = makeSurfaceTop();
   if (!proj) { /* clear the overlay as in the early-out, and return */ }
   const placed = layoutLabels({
     annotations: drawn,
     filter: "",                       // the filter no longer affects drawing
     maxLabels: idx.length,
     viewW: canvas?.clientWidth ?? 0,
     viewH: canvas?.clientHeight ?? 0,
     projectGround: (mz, rt) => proj(mz, rt, 0),
     projectTop: (mz, rt) => proj(mz, rt, top?.(mz, rt) ?? 0),
     textWidth: (str) => str.length * charW,
   });
   ```
   `p.index` now indexes `drawn`, so the annotation for a placed label is `drawn[p.index]`.
4. **Element pool.** Keep a module-level `const annPool: { dot: HTMLDivElement; stem: HTMLDivElement; lab: HTMLDivElement; ann: Annotation | null }[] = [];`.
   - For placed label k: if `annPool[k]` does not exist, create its three elements
     (classes `ann-dot`, `ann-stem`, `ann-label`) and append them to `#annotations`.
     Add one click listener to `lab` that calls `flyTo(entry.ann)` when `entry.ann`
     is not null.
   - Then set `left`, `top`, `height` and `width` as the current code does. Set
     `textContent` and `title` only when `entry.ann !== annotation`, and then set
     `entry.ann = annotation`. Set `display = ""` on all three elements.
   - For pool entries k ≥ placed.length: set `display = "none"` on the three elements
     and `ann = null`.
   - The early-out "clear" branch hides all pool entries; it does not use
     `replaceChildren`.
   - The `title` text is unchanged, with one line added when merged and the entry has
     more than one member: `${n} identifications of this peptide`. Get n from
     `a.set.groups[a.set.groupOf[i]].length`, where `i` is the annotation's index in
     `a.set.list` (`idx[p.index]`).
5. **Measure.** Write a small e2e probe (not committed; or extend `m3.spec.ts` if that
   is easy) that loads `demo/small.lcms` and a generated CSV of 100,000 random
   annotations inside its range (labels `P<n>`, random scores), sets
   `annotationLabels` to 1000, orbits the camera with `window.lcmsSetCamera` (or the
   existing camera hook) for 30 frames, and records the average `state.lastRenderMs`
   and the time inside `drawAnnotations`. Record the numbers before (on the N2 tree,
   with `git stash` of N3 changes) and after, in PROGRESS.md. Expect the after value
   to be a few ms and independent of the 100,000.
6. Done when: typecheck, lint and `npm test` pass; `e2e/m3.spec.ts` still passes except
   the Find-dialog test, which N7 rewrites.

### N4 — The Annotations menu
1. In `wireMenus`, add a top-level menu between View and Help:
   `{ label: "Annotations", items: annotationItems }`.
2. `annotationItems(): MenuItem[]` returns, in this order:
   1. action **Load annotations…**: `annInput?.click()`, enabled when a file is open.
   2. action **Clear annotations**: sets `state.annotations = null`, `annKey = ""`,
      then `infoRefresh?.()`, `annotationPanelRefresh()` and `requestRender()`.
      Enabled when annotations are loaded.
   3. separator
   4. check **Show annotations**: `setting("showAnnotations")`.
   5. slider **Show best**: `min: 0`, `max: SHOWN_STEPS.length - 1`, `step: 1`.
      `get` is `nearestStep(settings().annotationLabels)`. `set: (k) =>
      saveSettings({ ...settings(), annotationLabels: SHOWN_STEPS[k] })`.
      `format: (k) => String(SHOWN_STEPS[k])`.
   6. check **Merge same idents**: a new `setting("mergeIdents")` (add
      `"mergeIdents"` to the key union of `setting`). It also calls
      `annotationPanelRefresh()` (N5): write it as its own `set` that saves and then
      refreshes.
   7. separator
   8. action **Show all**: `setShown(set, filteredEntries(set, "", false), false, true)`,
      then `annotationPanelRefresh()` and `requestRender()`. Enabled when loaded.
   9. action **Hide all**: the same with `false`.
   10. check **Annotation panel**: `get` is "the panel is open". `set` opens or closes
       it (N5). Enabled when loaded.
3. Remove the old View > Annotations submenu entirely. Remove "Load annotations…" and
   "Clear annotations" from the File menu (they have moved).
4. The settings subscriber must call `requestRender()` when `annotationLabels`,
   `mergeIdents` or `showAnnotations` change. Check that it already re-renders on any
   settings change; the M4 notes say it does.
5. Done when: typecheck, lint, `npm test` pass; `e2e/f2.spec.ts` passes. The new
   top-level menu shifts the menu bar, so re-check any test that clicks menus by
   position.

### N5 — The Annotations panel (replaces the Find dialog)
1. New file `viewer/src/ui/annotationPanel.ts`, exporting
   ```ts
   export interface AnnotationPanelCtx {
     get(): { set: AnnotationSet; filter: string } | null; // null when nothing is loaded
     setFilter(text: string): void;   // stores the text in state.annotations.filter
     merge(): boolean;                // settings().mergeIdents
     limit(): number;                 // settings().annotationLabels
     changed(): void;                 // after a shown change: annKey = "" and requestRender()
     flyTo(a: Annotation): void;
   }
   export function attachAnnotationPanel(root: HTMLElement, ctx: AnnotationPanelCtx): {
     open(): void; close(): void; isOpen(): boolean; refresh(): void;
   };
   ```
   main.ts creates it once: `const annPanel = attachAnnotationPanel(...)` and defines
   `function annotationPanelRefresh(): void { annPanel.refresh(); }`. Add that call to
   `loadAnnotations` now (see N2 step 3).
2. **DOM** (built by `attachAnnotationPanel`, hidden until opened):
   ```
   <div id="ann-panel" hidden>
     <div class="ann-head">Annotations <button class="ann-close" title="Close">×</button></div>
     <input class="ann-filter" type="text" placeholder="Peptide, AA subsequence, protein or accession">
     <div class="ann-buttons">
       <button data-act="show">Show</button>
       <button data-act="hide">Hide</button>
       <button data-act="only">Show only these</button>
     </div>
     <div class="ann-status"></div>
     <div class="ann-list"></div>
   </div>
   ```
   Append it to `#stage` in index.html, next to `#annotations`. CSS in index.html:
   ```css
   #ann-panel { position: absolute; right: 8px; top: 8px; width: 340px; max-height: calc(100% - 16px);
     display: flex; flex-direction: column; gap: 6px; padding: 8px; box-sizing: border-box;
     background: var(--bg); color: var(--ink); font: 12px system-ui, sans-serif;
     border: 1px solid color-mix(in srgb, var(--bg) 60%, var(--ink) 40%); border-radius: 6px;
     box-shadow: 0 4px 16px rgba(0,0,0,.25); z-index: 5; }
   #ann-panel[hidden] { display: none; }
   .ann-head { display: flex; justify-content: space-between; font-weight: 600; }
   .ann-close { border: none; background: none; color: inherit; cursor: pointer; font-size: 14px; }
   .ann-buttons { display: flex; gap: 6px; }
   .ann-status { opacity: .75; }
   .ann-list { overflow: auto; min-height: 60px; }
   .ann-row { display: flex; align-items: baseline; gap: 6px; white-space: nowrap; padding: 1px 2px; }
   .ann-row:hover { background: color-mix(in srgb, var(--bg) 85%, var(--ink) 15%); }
   .ann-text { font-family: monospace; cursor: pointer; overflow: hidden; text-overflow: ellipsis; }
   .ann-meta { opacity: .6; overflow: hidden; text-overflow: ellipsis; }
   ```
   If the info panel sits at the top right and overlaps the panel, move `#ann-panel`
   to `left: 8px` instead. Check with a screenshot, and record which side was used.
3. **Behaviour**
   - Filter input: on `input`, call `ctx.setFilter(value)`, then `refresh()`
     debounced by 150 ms (use one `setTimeout` handle).
   - `refresh()`: if `ctx.get()` is null, close the panel and return. Otherwise
     `entries = filteredEntries(set, filter, ctx.merge())` and rebuild the list.
     - Status line: `${entries.length} matching · ${shownEntryCount(set, merge)} shown · best ${Math.min(ctx.limit(), MAX_SHOWN)} drawn`.
       When the filter is empty, the first part reads `${entries.length} in total`.
     - Rows: the first **300** entries only. If there are more, add a last row
       (class `ann-status`) reading `… ${entries.length - 300} more; type to narrow the list`.
     - Each row is a checkbox, then `.ann-text` with the lead's label, then `.ann-meta`:
       `m/z ${mz.toFixed(3)} · ${(rt / 60).toFixed(2)} min`. When merged and there
       is more than one member, add ` · ×${members}`. Add ` · ${accession}` when it
       is not empty. Here `lead = set.list[entryLead(set, e, merge)]`.
     - Checkbox: `checked = state === "all"` and `indeterminate = state === "some"`,
       from `entryState`. On change, call `setShown(set, [e], merge, checkbox.checked)`,
       then `ctx.changed()` and `refresh()`.
     - `.ann-text` click: `setShown(set, [e], merge, true)`, `ctx.changed()`,
       `ctx.flyTo(lead)`, `refresh()`.
   - Buttons: `show` runs `setShown(set, entries, merge, true)`; `hide` runs
     `setShown(..., false)`; `only` runs `showOnly(set, entries, merge)`. Each is
     followed by `ctx.changed()` and `refresh()`. With an empty filter, relabel the
     buttons "Show all" and "Hide all", and disable "Show only these".
   - Escape inside the panel closes it. Keys typed in the filter must not move the
     camera: the camera key handler already ignores INPUT elements; check it.
   - `open()` shows the panel, puts the filter input's text from `ctx.get().filter`,
     calls `refresh()`, and focuses the input.
4. **Remove** `showFindDialog`, the `.find-*` CSS, and the Find menu item. Keep
   `flyTo` and the label click.
5. Done when: typecheck, lint, `npm test` pass.

### N6 — Matching annotation files load automatically
All in main.ts unless named otherwise. Imports come from `./annotations/companion.ts`.
1. **Setting.** Add the boolean `autoAnnotations` to settings.ts, default `true`, with a
   test as for `mergeIdents`. In the Annotations menu, after "Merge same idents", add
   the check **Load matching annotation files**, using `setting("autoAnnotations")`.
2. **`loadAnnotations(name, bytes, auto = false): Promise<boolean>`.** It returns true
   only when annotations were loaded.
   - Wrap the whole body after the `state.file` check in `try { … } catch (e) { …; return false; }`.
     *Any* exception, not only `AnnotationError`, must end in a banner and `false`,
     never an uncaught error.
   - When `auto` is true, failure banners read
     `Annotations: found ${name} next to the file but did not load it: ${reason}`.
     `reason` is the error message, or `none of its ${n} entries fall inside this file's range`.
     The success banner starts `Annotations: ${n} loaded automatically from ${name}`
     and continues as now.
   - When `auto` is false, the banners are unchanged.
   - **Keep a copy for stored files.** When `auto` is false, the load succeeded, and
     `state.storedName` is not null:
     `keep = companionStoreName(state.storedName, name, parsed.format)`. If `keep` is
     not null, in a `try`:
     1. list the browser storage directory (`navigator.storage.getDirectory()`, `entries()`);
     2. remove every name in `allCompanions(state.storedName, names)`;
     3. write `bytes` to `keep` (`getFileHandle(keep, { create: true })`, `createWritable()`,
        `write`, `close`).

     On failure (some browsers lack `createWritable`), add ` (could not keep a copy
     with the stored file)` to the banner and go on.
3. **From a URL**: add this function:
   ```ts
   /** N6: look for an annotation file with the same root name next to a .lcms URL. */
   async function loadCompanionFromUrl(lcmsUrl: string, label: string): Promise<void> {
     if (!settings().autoAnnotations) return;
     const file = state.file;
     if (!file || state.label !== label) return; // the open failed: do not attach to another file
     for (const c of companionUrls(lcmsUrl)) {
       try {
         const resp = await fetch(c.url, { cache: "no-cache" });
         if (state.file !== file || state.annotations) return; // another file, or loaded by hand meanwhile
         if (!resp.ok) continue;
         const len = Number(resp.headers.get("content-length") ?? "0");
         if (len > MAX_COMPANION_BYTES) {
           void resp.body?.cancel();
           showBanner(`Annotations: ${c.name} is larger than ${MAX_COMPANION_BYTES / 2 ** 20} MB; load it with Annotations > Load annotations….`);
           continue;
         }
         const bytes = new Uint8Array(await resp.arrayBuffer());
         if (state.file !== file || state.annotations) return;
         if (bytes.length === 0 || bytes.length > MAX_COMPANION_BYTES || looksLikeHtml(bytes)) continue;
         if (await loadAnnotations(c.name, bytes, true)) return;
       } catch {
         // network error, CORS refusal, aborted: try the next name
       }
     }
   }
   ```
   Check what `showFile` stores in `state.label` for a URL open, and pass that same
   value as `label`. Missing candidates show as 404 lines in the browser console;
   that is expected. Do not use HEAD requests, because some static servers and
   PHP setups answer them badly.
4. **From stored files**: add this function:
   ```ts
   /** N6: look for an annotation file with the same root name in the browser's stored files. */
   async function loadCompanionFromStore(storedName: string): Promise<void> {
     if (!settings().autoAnnotations) return;
     const file = state.file;
     if (!file || state.storedName !== storedName) return;
     try {
       const dir = await navigator.storage.getDirectory();
       let names: string[] = [];
       for await (const [n] of dir.entries()) names.push(n);
       for (;;) {
         const pick = pickCompanion(storedName, names);
         if (pick === null) return;
         names = names.filter((n) => n !== pick);
         const f = await (await dir.getFileHandle(pick)).getFile();
         if (state.file !== file || state.annotations) return;
         if (f.size === 0 || f.size > MAX_COMPANION_BYTES) continue;
         if (await loadAnnotations(pick, new Uint8Array(await f.arrayBuffer()), true)) return;
       }
     } catch {
       // storage unavailable: nothing to load
     }
   }
   ```
   If TypeScript's DOM types reject `dir.entries()`, use the same form `build.ts`
   `refreshStored` already uses.
5. **Call sites.** Every call is `void`-ed or awaited after the file has opened, and
   never blocks or fails the open.
   - `boot`, `?url=`: when `params.get("ann")` is given, keep the current behaviour;
     otherwise `.then(() => loadCompanionFromUrl(abs, <label>))`.
   - `openUrlDialog`: `void showFile(...).then(() => loadCompanionFromUrl(abs, <label>))`.
   - `openStored(name)`: after `await showFile(...)`, `await loadCompanionFromStore(name)`.
   - Local Open… and drag-and-drop of a `.lcms`: no lookup.
6. **Clearing and deleting.**
   - "Clear annotations" also removes the stored companions when `state.storedName`
     is set (`allCompanions` over the directory listing, `removeEntry` each, in a
     `try`), so they do not come back next time.
   - `build.ts` `deleteStored(name)` also removes `allCompanions(name, names)`.
   - `refreshStored` already lists only `.lcms` names, so companions never appear as
     stored files. Check that.
7. **e2e `viewer/e2e/n6.spec.ts`**. Serve the companion files with Playwright
   `page.route`, not files in `public/`, so that other tests opening the demo get no
   annotations. Record `pageerror` events in every test and assert there are none.
   1. Route `**/demo/small.csv` to the contents of
      `public/demo/small-annotations.csv`. Open `?url=demo/small.lcms`; labels appear,
      and the information panel's annotations row reads `12 (csv)`.
   2. Route `**/demo/small.mzid` to the body `hello` and `small.csv` as above. The
      labels still appear (the bad file is rejected and the next candidate is used).
   3. Route only `small.csv`, with the body `foo,bar\n1,2\n`. No labels; the banner
      contains `did not load`; the file is still open (`window.lcmsProject` returns
      a point).
   4. With `autoAnnotations: false` saved first (via `addInitScript` setting the
      stored settings, as g3/h4 do for the wireframe): no request is made for any
      `demo/small.` name other than `small.lcms`.
   5. With `?url=demo/small.lcms&ann=demo/small-annotations.csv`: no companion
      requests are made.
   6. Stored file: in `page.evaluate`, fetch `demo/small.lcms` and the demo CSV and
      write them to the browser storage as `small.lcms` and `small.csv`. Open it
      through File > Stored files > small.lcms > Open; labels appear. If headless
      Chromium refuses the storage write, record that in PROGRESS.md and mark only
      this sub-test `test.skip` with the reason.
8. Done when: typecheck, lint, `npm test` pass; `e2e/n6.spec.ts` passes.

### N7 — Tests, docs, full check, summary
1. **e2e** — rewrite the Find-dialog test in `e2e/m3.spec.ts` as an "Annotations
   panel" test, on `?url=demo/small.lcms&ann=demo/small-annotations.csv`:
   - The menu bar has an "Annotations" menu. Annotations > Annotation panel opens
     `#ann-panel`.
   - Typing `peak 1` gives a status line starting `4 matching` (Peak 1, 10, 11, 12)
     and 4 rows, with Peak 1 first.
   - "Show only these": the visible `.ann-label` elements (display not `none`) all
     contain "Peak 1". Sample it after zooming out so all are on screen, as M4 did.
   - Clear the filter and press "Show all": the label count is back to the earlier
     value.
   - Uncheck the first row: that label's text is no longer among the visible labels.
   - Clicking a row's text flies there (the same assertion as the old test).
   - The slider: `window.lcmsSaveSettings({ annotationLabels: 10 })` → at most 10
     visible labels; `annotationLabels: 5000` → the setting reads back as 1000.
   - Merge: with an extra test CSV (write it in the test to a temp route, or add
     `viewer/public/demo/merge-test.csv` with 3 rows labelled `SAMEPEP` at different
     RTs within the demo's range, plus 2 other labels). With merge off, up to 3
     `SAMEPEP` labels; with merge on, at most 1. The panel shows one `SAMEPEP` row
     with `×3`.
   Remove the parts of the old test that are now covered. Keep the timing
   allowances M4 needed for the deep zoom.
2. **README**: update the "Annotations" section with the menu, the panel, Show best
   (cap 1000), Merge same idents, the filter rules, and the matching-file names from
   Part 1. Also say how to deploy a demo with annotations: put `run1.csv` next to
   `run1.lcms` on the web server.
3. **Full check**: `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`,
   `cargo test --workspace`, `npm run typecheck`, `npm run lint`, `npm test`,
   `npm run build`, `npm run e2e:fast`.
4. AGENTS.md "Current work": PLAN_ANNOTATIONS2 (N0–N7) complete; current work is
   PLAN_SERVER.md (K0–K8).
5. PROGRESS.md: write `## Annotations plan 2 - summary`, in the same form as the
   M-plan summary. Include the N3 before and after timings. Include any deviations
   and the side the panel ended up on. Under "Needs the user", list:
   - a visual check in a Windows browser with a large real file (`datasetB` +
     `peptide.csv` or the `.mzid` from `$LCMS_TESTDATA`) of the panel, filter, Show
     only these, Merge, Show best 1000, and that orbiting stays smooth;
   - a matching-file check on a real web server.
6. Commit `N7: annotations plan 2 complete`, then **go straight on to PLAN_SERVER.md
   K0–K8** (see the top of this file). Do not stop to ask.
