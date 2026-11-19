# PLAN_CAMERA — linked cameras between windows, Shift+drag box-select fix (stages L0–L5)

Read `AGENTS.md` first. The "Autonomous run" rules in `PLAN_FINISH.md` Part 1 apply: stages in
order, one commit per finished stage, never push, never run `scripts/save-to-dropbox.sh`,
three attempts then BLOCKED, never fake or weaken a test, summary at the end. Never
`git add -A` / `git add .` (add files by name). Never commit anything under `RawFileReader/`,
`testdata/` or `viewer/public/local/`.

The code is NOT supplied. Every behaviour, message and interface is fixed below; write the code
to match. Where something is not covered, choose the simplest thing that fits, and record it in
`DECISIONS.md` and `PROGRESS.md`.

The user’s guiding rule: *linked cameras are a niche feature — keep them small; no feature is
better than a risky or costly one.* If anything here needs more machinery than described,
stop and report rather than build it.

## Part 1 — Linked cameras (decisions are final; agreed with the user 2026-11-19)

### 1.1 What the user sees

- **View ▸ Link cameras across windows** (check item). Ticking it in any viewer window links
  every viewer window of the same site in the same browser (tabs or separate windows). Each can
  show a different file, e.g. two replicates. Unticking it in any window unlinks all of them.
- While linked, moving the camera in one window (drag, wheel, arrow keys, W/S, double-click
  retarget, annotation fly-to, Reset view, …) moves the others to the same place **in data
  units**: same m/z and RT at the centre, same rotation, same visible m/z width.
- **Alt+drag and Alt+wheel move only this window.** The difference between this window and the
  shared view is kept as this window's **offset** (typical use: shift one run in RT to line up
  chromatography). Later normal moves in any window keep each window's offset.
- **View ▸ Reset camera offset** (action, enabled while linked): this window's offset → zero;
  it jumps to the shared view.
- A small menu-bar label `#cam-link`, hidden when unlinked, reads `linked` or
  `linked (offset)`, with the title "Cameras linked across windows. Alt+drag / Alt+wheel moves
  this window only."
- Display settings (stretch, gain, colours, …) are never shared. The link is not remembered
  across reloads.
- Limits (state in Help): same browser and same site only; a private window does not link to
  a normal one.

### 1.2 The pose and the offset

A **pose** is `{ mz, rt, az, el, dMz }`:
- `mz`, `rt`: `state.target` (data units).
- `az`, `el`: `state.camera.azimuth`, `state.camera.elevation`.
- `dMz = distance / (t.kx * t.sx)`, with `t = makeTransform(viewMeta(), ui.sx, ui.sz)`: the
  camera distance expressed in m/z units, so files with different m/z ranges or m/z stretch
  show the same m/z width. Applying: `distance = clamp(dMz * t.kx * t.sx, MIN_DISTANCE,
  MAX_DISTANCE)` via `setDistance` (instant; not the wheel animation).

An **offset** is `{ mz, rt, az, el, logD }`, zero by default:
- `shared = local − offset` for mz, rt, el; `az` wrapped to [0, 2π); `dMz_shared =
  dMz_local · exp(−logD)`.
- `local = shared + offset` (inverse), then `clampTarget` for mz/rt, `setElevation`/
  `setAzimuth` clamp/wrap, distance clamp as above.
- Differences of `az` are wrapped to (−π, π].

All pose/offset arithmetic lives in pure functions in `viewer/src/camera/link.ts` (no DOM).

### 1.3 Detecting local moves: once per frame, by comparison

Do **not** hook individual input paths. In `render()` in `main.ts`, after `stepZoom()` and
`cameraStep(...)`, call `camLink.frame()`. When unlinked or no file is open it returns at once.
When linked:
1. `now = currentPose()`. If `now` equals `lastPose` exactly (all five numbers `===`), return.
2. If `localOnly` (1.4): `offset += now − lastPose` (component-wise as 1.2); update the label.
   Otherwise post `{ t: "pose", pose: toShared(now, offset) }`.
3. `lastPose = now`.

When a pose arrives: compute `local = fromShared(pose, offset)`, apply it to the camera and
target, cancel nothing else, `requestRender()`, then set **`lastPose = currentPose()` read back
from the state** (never the computed or received numbers). Reading back is what stops echo
loops: rounding in `dMz` or clamping must not look like a local move on the next frame.

So at most one message per frame per moving window; easing runs only in the window being moved
(receivers jump to each received pose; being slightly behind the mover's easing is fine — agreed
with the user). Nothing is posted while still.

### 1.4 Alt moves (`localOnly`)

`link.ts`'s wiring adds its own **passive** listeners on the canvas (no change to `input.ts`
behaviour except 1.6):
- `pointerdown`: `localOnly = e.altKey`; `pointerHeld = true`.
- `pointerup` / `pointercancel`: `pointerHeld = false`.
- `wheel`: `localOnly = e.altKey`.
- In `frame()`: when `localOnly && !pointerHeld` and the pose did not change this frame (the
  easing or zoom animation has settled), `localOnly = false`.
- `keyup` of `Alt` (on `window`): if an Alt move happened since the Alt keydown,
  `preventDefault()` (stops Firefox/Windows putting focus on the browser menu).
- Keyboard moves are always shared (Alt+arrow is browser back/forward; leave it alone).
- The existing wheel listener already calls `preventDefault()` (Firefox's Alt+wheel = history);
  keep it that way.

### 1.5 Messages

One `BroadcastChannel("lcmsworld-camera-v1")`, opened at boot only if `BroadcastChannel` exists
(otherwise the menu item is disabled with the title "Not supported by this browser"). Every
message carries `v: 1`; anything else is ignored. A channel never delivers a window its own
messages.

| message | sent when | on receipt |
|---|---|---|
| `{t:"lock", on:true, pose}` | this window ticks the item (its offset → 0; `pose` = its pose) | `locked = true`, offset → 0, apply `pose` |
| `{t:"lock", on:false}` | this window unticks | `locked = false`, offset → 0, `localOnly = false` |
| `{t:"pose", pose}` | 1.3 | if locked: apply |
| `{t:"hello"}` | boot | if locked: reply `state` |
| `{t:"state", pose}` | reply to `hello`; `pose = toShared(currentPose, offset)` | if **not** locked: `locked = true`, offset → 0, apply. If already locked: ignore (several windows may reply) |

- A pose received while **no file is open** is stored as `pendingShared` (latest wins).
- **Opening a file while linked** (end of `showFile`, after the saved view is restored): offset
  → 0; apply the latest shared pose seen (`pendingShared` or the last applied one) if any, else
  post this window's pose as `pose`. Files of different ranges simply clamp.
- Messages are applied only after validating that the five numbers are finite.

### 1.6 Shift+drag box select fix (bug found in review 2026-11-19)

`attachCameraInput`'s `pointerdown` calls `canvas.requestPointerLock()` **before** the
Shift+left-drag box branch. In real browsers the cursor disappears and `clientX/Y` freeze, so
the box never grows and release counts as a click. e2e missed it because pointer lock is
skipped under `navigator.webdriver`. Fix: request pointer lock only on the rotate/pan path
(after the box branch). Factor the decision into an exported pure function
`wantsPointerLock(button, shiftKey, hasBoxSelect, webdriver): boolean` and unit-test it.
Shift+click (press–release under 4 px) is unchanged.

### 1.7 Hooks for tests

`window.lcmsCamLink = () => ({ locked, offset, localOnly, lastPose })` and
`window.lcmsCamPose = () => currentPose()`. Under `navigator.webdriver` the input smoothing is
already off (tau = 0), so poses settle immediately except wheel zoom (use `expect.poll`).

## Part 2 — Stages

### L0 — Clean start, commit the plan

1. `git status`: if any tracked file other than `PLAN_CAMERA.md` and `AGENTS.md` is
   modified, **stop: BLOCKED** (the user must commit or discard their work first).
2. Update `AGENTS.md` "Current work" (PLAN_COMPRESS complete; current: this plan).
3. Commit `PLAN_CAMERA.md` and `AGENTS.md`.

### L1 — Shift+drag box select fix (1.6)

`wantsPointerLock` + reorder in `input.ts`; Vitest for it (Shift+left with box select → false;
plain left/right → true unless webdriver). Existing v4 box-select e2e still passes.
Help ▸ Controls gains "Shift+drag: select MS2 spectra in a box  Shift+click: add/remove one".

### L2 — Link logic (pure, `viewer/src/camera/link.ts`)

Pose/offset functions (1.2) and a `CameraLink` class that takes a **channel-like object**
(`postMessage`, `onmessage`) and accessors for the camera state, so Vitest can connect two or
three instances through a fake in-memory bus. Vitest:
- `toShared(fromShared(p, o), o)` round trip (az wrap, logD), clamping cases;
- lock in A → B and C locked with zero offsets and A's pose;
- move A → B and C apply it; B's next `frame()` posts nothing (no echo), including when B
  clamps the target and when `dMz` round-trips with rounding;
- Alt move in B → offset changes, nothing posted; then a move in A → B = A + offset;
- `hello` from a new D while A, B locked → D locked with A/B's shared pose; A and B offsets
  untouched by the `state` replies;
- unlock from C → all unlocked, offsets zero; later moves post nothing;
- pose received with no file open → applied on file open; invalid messages ignored.

### L3 — Wiring and UI

`main.ts`: create the link at boot (`hello`), `frame()` in `render()`, file-open hook in
`showFile`, menu items (1.1), `#cam-link` label, Alt keyup handling (1.4), Help text lines
("Alt+drag / Alt+wheel: move this window only while cameras are linked"), test hooks (1.7).
Cost when unlinked: one boolean check per frame.

### L4 — e2e (`viewer/e2e/l4.spec.ts`, fast)

Two pages from one browser context (`page.context().newPage()`), `small.lcms` in A and
`small_ms2.lcms` in B:
1. Tick the menu item in A → B's menu shows it ticked and `#cam-link` visible in both;
   B's pose equals A's (`lcmsCamPose`, tolerance 1e-9 relative).
2. Right-drag pan and left-drag rotate in A → B follows; wheel in A → B's `dMz` follows
   (`expect.poll`).
3. Alt+right-drag in B → A unchanged, B's offset non-zero, label `linked (offset)`; a further
   pan in A → B's pose = A's + offset.
4. A third page C opened afterwards → linked with the shared pose.
5. Untick in B → all unlinked; a pan in A leaves B unchanged.
6. Ten seconds idle with all linked: no `pose` messages posted (count them via a hook or a
   wrapped `BroadcastChannel.prototype.postMessage` in an init script).
`npm run e2e:fast` stays green.

### L5 — Full check and summary

`cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace`, viewer typecheck, lint,
vitest, build, `npm run e2e:fast`. Summary in `PROGRESS.md` and a
**"What to look at"** list for the user, at least:
1. Two windows side by side (two replicates, e.g. datasetB centroid and its profile file, or any
   two files): View ▸ Link cameras in one → both tick; drag, wheel, arrows and double-click in
   either move both.
2. Alt+drag in one: only it moves; label shows `linked (offset)`; then normal moves keep the
   offset; View ▸ Reset camera offset removes it.
3. **On Windows**: releasing Alt after an Alt+drag does not leave focus in the browser menu
   (Chrome and Firefox); Alt+wheel does not go back in history. Report any problem — the
   fallback is a held key instead of Alt, but only if the user asks.
4. Shift+drag draws the MS2 selection box again (cursor visible); Shift+click still adds one.

## Part 3 — Not in this plan

Split-screen panels in one window; `#cam=` camera links in URLs; linking across browsers or
computers; sharing display settings; remembering the link across reloads; automatic RT
alignment.
