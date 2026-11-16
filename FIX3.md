# Fix plan 3 — three rendering issues (one at a time)

User instructions (paraphrase, follow this if context is compacted):
Attempt to fix these three problems, ONE AT A TIME. They are hard for me to test
(fine screenshot detail). If I can see the logic error in the code, fix it; if I
see nothing wrong, DO NOT fix — just note it for later and move on.

1. **Wireframe**: does not work; lines do not follow the contours of the polygon,
   and are usually *perpendicular* to the polygon. Very thin -> cannot verify by
   render. Fix from code reading only. Do NOT examine resulting render.
2. **m/z and time axis labels**: location is wrong depending on camera position —
   sometimes appear in the middle of the screen. Examine/understand code; do not
   expect to verify by render.
3. **Grid line spacing**: sometimes fewer than 10 lines; a small camera movement
   can produce hundreds. If the root cause is not evident, at minimum clamp the
   number of lines rendered to <= 100 per axis.

Method:
- Read the relevant code first (viewer/src/main.ts drawWire, viewer/src/render/*,
  viewer/src/ui/axes.ts, any grid-line spacing code).
- For each problem: state the suspected logic error, apply a minimal fix, or write
  "no fault found — noted" in this file.
- Regression after each fix: `npm run typecheck && npm run lint && npm test` in
  viewer/ (plus build at the end). No full e2e; visual detail is unverifiable here.
- Record every finding/fix/deviation in this file. Do not commit unless the user
  asks.

Progress log:
- [x] Problem 1 (wireframe) - FIXED 2026-11-16: GridRenderer VERT_SRC line pass
  parked small-value vertices at clip-space (2,2,2,1) while the line indices
  still paired them with normal vertices; the segment is then clipped to the
  SCREEN EDGE -> long straight lines perpendicular to the surface (matches the
  complaint). Now the hidden vertex stays at its ground position with vFade=0
  (both-small segments alpha 0, half-small ones drop to the floor).
  ExactRenderer checked: its hide() is per-instance and line edges only connect
  corners of the same instance -> no such pairing bug there. typecheck clean.
- [~] Problem 2 (axis labels) - IN PROGRESS. Diagnosis: label endpoints come
  from the visible-region BBOX corners (axes.ts place() farOf = rt0/rt1, mz0/
  mz1 from visibleRegion). With any camera yaw the visible floor quad is
  rotated; the axis-aligned bbox corners are not on the floor edge -> an
  unclipped end projects in the middle of the screen -> label mid-screen.
  Planned fix: farOf = the META (data) bbox edges (meta.rt_min/rt_max,
  meta.mz_min/mz_max); the existing Liang-Barsky stage-rect clip then puts the
  label at the data edge when visible, else just inside the stage border.
  Checked: only viewer/tests/axes.test.ts touches layoutAxes/visibleRegion.
- [x] Problem 3 (grid line spacing) - FIXED 2026-11-16 (supervisor asked whether
  camera ROTATION was the cause: it was, see below). gridlines.ts just draws
  what axes.ts pickStep enumerates. Root cause: pickStep measured the 70 px
  line gap at ONE midpoint of the visible-region bbox edge; with camera yaw
  that point is off the visible floor quad and can project right next to the
  camera (every tiny step passes -> hundreds of lines) or far from it (too
  few). Fix in axes.ts: onScreenGap() frustum-clips both candidate lines to
  their on-screen ground segments and takes the min px distance over five
  shared samples; pickStep picks the smallest 1/2/5*10^k step whose on-screen
  gap is >= 70, with a hard floor step = span/99 (=> max 100 lines/axis).
  Probe (viewer tests, transient): 54 camera combos d 3..0.12, el 0.3..1.2,
  az 0..2.2: counts now 3..21 per axis, smooth across small camera moves,
  cap <= 100 (old: up to 81 with interim fix, unbounded before).
  Shared frustumSpan also feeds the label placement (P2). axes tests 4/4,
  vitest 86/86, typecheck+lint clean, e2e s12 "axis labels" green.

## Round 2 (user feedback 2026-11-16, after round-1 fixes committed? no - uncommitted)

User observations (they can see the real render, I cannot judge pixels):
- Wireframe: fixed at normal zoom, but INVISIBLE at the highest zoom level
  (that is exact-tile territory -> ExactRenderer.drawLines / main.ts drawWire).
- Gridlines: improved but still not perspective-consistent: high camera angle
  somewhat too sparse (acceptable); LOW elevation only 3-4 lines on screen.
  My min-gap-over-whole-span rule is too strict at grazing angles (far side
  compresses and forbids smaller steps). Likely fix: judge the 70 px gap at
  the end of the shared visible span NEARER the camera (perspective-correct:
  near lines ~70 px, far lines compress visually). Check C++ Landscape.cpp
  $LCMS_CPP_SRC (Part F map) for the original rule and record in DECISIONS.md
  if consulted. Keep the <=100/axis cap.
- Labels at mid-screen zoom: wildly wrong, move/rotate inconsistently with the
  camera. USER SUGGESTED TEST: make small camera movements in the browser and
  read the on-screen label coordinates (dev server localhost:5173; labels are
  DOM .label-mz / .label-rt + .axis-title inside #axes... container - find it).
- Controls: dragging should be REVERSED (drag right pans view right?), and the
  mouse pointer should not be able to leave the window during a drag
  (setPointerCapture / dragstart prevent).

Round-1 changes so far (uncommitted): GridRenderer line-hide fix; axes.ts
frustumSpan/onScreenGap/pickStep + place() rewrite. vitest 86, e2e s12 green.

## Round 3 (user, 2026-11-16)

- P8 NEW (do after P4-P7): a submenu stays open when you pick another option.
  View > "view controls" while the background-colour menu is shown: the colour
  submenu never closes, no way to dismiss. Fix in viewer/src/ui/menu.ts: any
  menu-row click / opening another (sub)menu must close the previously open
  submenu (single-open invariant), plus close on outside click/Escape if that
  is missing.
- C++ drag semantics (user supplied): ROTATION is a grab about the target:
  pointer in LOWER half: drag left -> world clockwise; UPPER half reversed.
  PAN: drag right -> world moves right with the cursor (camera moves left).
  Implemented in input.ts (half-plane sign flip + panPixels sign fix).
  "Pointer should not leave the window": added requestPointerLock during
  drags - but headless chromium in e2e may crash on pointer lock (probe4
  page-closed during a drag): MUST verify; if headless-crashy, gate the lock
  on !navigator.webdriver and record the decision.
- Probe status: P5 counts at grazing el now 15/3 labels (better, but
  max-over-samples gap made HIGH-angle grids too sparse: use the gap at the
  sample NEAREST the eye, not the max). P6 d=0.25 labels stable except
  lines crossing one stage edge twice (e.g. "330" jumped 80px at the right
  edge when both clipped ends have ~equal depth): tiebreak equal-depth
  clipped ends by lower screen y, then larger x.

### Round 3 results (2026-11-16)

- P4 fixed: exact-tile wireframe edges were exactly coplanar with the fill
  box faces; the drawn-after line pass failed the default LESS depth test and
  every fragment was rejected. Line vertices now lift by 0.0006*uHEIGHT*uSy
  and drawLines uses LEQUAL (draw() restores LESS).
- P5 fixed: pickStep now judges the 70 px gap at the sample NEAREST the eye
  (perspective-correct; far side compresses naturally). Probe: grazing
  el=0.15 now 15 mz labels (was 3-4); top-down el=1.2 stays 4-5 (user said
  acceptable). Cap span/99 (<=100/axis) unchanged.
- P6 fixed: place() tiebreak - when both clipped ends are ~equal depth (a
  line crossing one stage edge twice) prefer lower screen y, then larger x.
  Probe at d=0.25 az 0.40..0.43: all labels move continuously now.
- P7 fixed (input.ts): rotate = grab about the target with half-screen sign
  flip (lower: az -= dx, el += dy; upper reversed); pan sign corrected (world
  follows the cursor, verified by anchor-point screen deltas in probes).
  Pointer lock added during drags but gated on !navigator.webdriver (headless
  chromium crashes/misbehaves under lock; capture alone keeps e2e working).
- P8 fixed (menu.ts rebuildLevel): clicking a check/radio row in a menu while
  a submenu was open truncated the stack but never removed the submenu's DOM
  popup - orphaned on screen forever. closeDeeperThan(level) first. Browser
  probe: 2 popups -> 1 after parent-check toggle; submenu radio keeps both;
  top-menu switch and Escape clean up.
- P9 done: shaders.ts shaded(): amb/diff split 0.45/0.55 -> 0.32/0.68 plus a
  fixed point light (POINT_LIGHT, pos (-0.5,1.2,0.6) w 0.9, 1/(1+2.5d^2)
  falloff); flatLighting collapses the whole thing to exactly 1.0 (g3 and the
  f4 screenshot tests unaffected). main.ts CPU ground-fill formula updated to
  match. Uniform wired in both renderers.
- Checks: typecheck/lint clean; vitest 86/86; e2e:fast 38/38 (22 min).
  NOT run this round: full e2e incl @slow; P9 look is user-judged.

## Round 4 (user, 2026-11-16)

1. m/z gridlines STILL very sparse when camera lowered w/ perspective: with
   the whole data view ~1/2 screen, looking forward along the m/z axis:
   0 or 1 m/z lines. (0/1 == the pickStep fallback -> onScreenGap returns 0
   for every step in that view: debug by exposing layoutAxes on window.)
2. Axis title markers ("m/z", "time (min)") still erratic with camera moves.
3. Number placement makes a 90-degree bend: some numbers along bottom edge,
   others run up the left edge. USER RULE: per axis pick the stage edge with
   the most numbers and label ONLY there (the others not displayed). Titles
   then follow the number chain.
4. Right-edge numbers too close to window edge, partially visible -> anchor
   labels inside the stage per edge (text-align/transform per side).
5. Wheel zoom: smooth (animate distance toward target over frames).

### Round 4 results

1. DONE. Reproduced with the lcmsAxesLayout hook + a vitest repro of
   layoutAxes internals: all lines were on-screen (frustumSpan fine) but the
   shared-parameter "gap" measured 8-45 px in along-axis views because the
   sample points lie ON THE SIGHT LINE. Replaced with the C++ rule
   (Landscape.cpp:1041-1057, get2d = full projection): screen distance from
   the projected camera TARGET to one step away along the axis; first
   1/2/5*10^k candidate >= 30 px wins; hard cap <= 100 lines/axis; step
   re-pick throttled to 250 ms (C++ caches its range between frames).
   Browser probe: az=pi/2 el=0.52 (the "looking along m/z" case): 2-4 lines
   before -> 8 (d=1.5 and d=3), 20 at az=1.2 el=0.9. el=0.15 keeps 4 (step
   100): that is C++ parity - the C++ get2d rule collapses the same way at
   grazing elevation; depth-compressed spacing is real perspective.
2+3. DONE together. Numbers now form ONE chain per axis: each line's
   camera-near end is keyed by end IDENTITY (data/floor end it runs to, or
   the stage border a clipped end sits on); only the edge with the most
   numbers is labeled (user rule), no corner bend; equidistant-end ties
   prefer rightward-then-lower deterministically; previous chain edge kept
   while within one line of the leader. Titles follow the chain (they were
   erratic because the chain jumped edges between frames). Nudge probe (az
   pi/2, +0.01..0.03 rad): same chain keys, label positions drift
   continuously - no jumps; every probe case has 0 labels outside the stage.
4. DONE: labels get edge/flipX; renderAxesDom applies translateX(-100%) when
   x > viewW-60 (and titles flipX the same way) - right-side numbers now
   grow leftward into the stage.
5. DONE: OrbitCamera.distanceTarget + zoomToward/stepZoom (lerp 0.2 per
   frame); render() calls stepZoom and keeps frames coming while animating;
   setDistance stays instant (tests/hooks). Wheel probe: 3 fast notches from
   d=3 -> sampled 2.67, 2.34, 2.02, 1.66 (previously instant jumps).
- Checks: typecheck/lint clean; vitest 86/86 (axes.test.ts gained
  beforeEach(resetAxesState) for the new throttle); s12 "axis labels" e2e
  green; e2e:fast 38/38 (15.7 min). NOT run: full e2e incl @slow.
  Look/density feel is user-judged.
