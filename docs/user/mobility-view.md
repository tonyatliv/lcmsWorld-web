# The ion-mobility view

_Audience: users._

For `.lcms` files built from Bruker timsTOF `.d` run folders with mobility blocks enabled
(`lcms build <run.d> -o <out.lcms>`), the viewer opens a second 3D view beside the main
landscape: **m/z × 1/K0 × intensity** for the MS1 frame at the screen centre of the main view.
(Code: `viewer/src/app/mobility.ts`, worker `viewer/src/workers/mobilityWorker.ts`, pure maths
`viewer/src/mobility/`.)

## What the view shows

- **Main view:** the summed MS1 landscape (detector counts summed per TOF bin across all
  mobility scans of each MS1 frame, stored as profile spectra so adjacent TOF bins join into
  smooth chromatographic ridges). One orange ground line across m/z marks the retention time of
  the shown MS1 frame (or two orange lines marking the first and last frame when summing several
  frames).
- **Mobility view:** the 3D ion-mobility surface (`m/z × 1/K0 × intensity`) for the MS1 frame
  nearest the main camera's orbit target (screen centre). As you pan the main view along time,
  the mobility view follows automatically without blank frames.
- **Grid lines and axis numbers:** the same ground grid, numbers and axis titles as the main
  view, with `1/K0` in place of time. **View > Show > Grid lines** and
  **View > Show > Axis numbering** switch them in both views at once.
- **Cross-view m/z marker:** hovering a point in the main view draws an orange ground line along
  `1/K0` at that m/z in the mobility view.
- **Title and hover read-out:** the top line shows the retention time, number of summed frames,
  scans per slab, m/z span and `1/K0` span (appending `· loading…` while a frame is being
  fetched). Hovering a peak in the mobility view shows `m/z · 1/K0 · intensity (scans a–b)` at
  the bottom left.
- **Independent camera:** left-drag rotates, right-drag pans, scroll wheel zooms, and
  double-click aims and zooms inside the mobility view without moving the main view. **View >
  Reset view** refits both views.

## Controls and menu items

All controls live under **View > Ion mobility view** (disabled when the open file has no
mobility sections or when the viewer is embedded inside another application) and are
remembered across sessions:

| Group | Control | Options / shortcut | Default |
|---|---|---|---|
| Window | **Show mobility view** | Shortcut **`i`** (when not typing in a field) | On |
| | **Position** | Right, Left, Top, Bottom | Right |
| | **Size** | 25 %, 50 %, 75 %, or drag the divider (`15 % – 85 %`) | 50 % |
| Data | **Frames summed** | 1, 3, 5, 9 neighbouring MS1 frames centred on the target RT | 1 |
| | **Scans per slab** | 1, 2, 4, 8, 16 mobility scans summed per rendered slab | 4 |
| | **m/z binning (TOF bins)** | 1 (none), 2, 4, 8, 16, 32 TOF bins summed into one point, drawn at the bin centre | 1 |
| | **Prefetch neighbouring frames** | Preload ±1 frame around the current window into the 32-frame cache | On |
| Surface | **Smooth surface** | No wireframe; lighting smoothed along m/z within each slab (the steps between slabs stay flat) | Off |
| | **Noise floor** | Heights drawn as intensity minus the floor, never below zero (off, or 1 to 10⁷) | Off |
| Scale | **m/z stretch**, **1/K0 stretch**, **Intensity stretch** | This view only; double-click returns a stretch to x1 | x1 |

| Magnify | **Magnify in main view** | Shortcut **`m`**; see below | Off |
| | **Frames magnified** | 1, 3, 5, 7 MS1 frames inside the lens | 5 |
| | **Magnification** | x1 – x1000 time stretch inside the lens; also **Shift+wheel** over the main view | x20 |
| | **Slab height gain** | x0.1 – x100 on top of the slab height normalisation (below) | x1 |

The intensity transform, uniform lighting and background colour are shared with the main
view (**View > Both views**).

## Magnify lens (main view)

An alternative to the split view: **Magnify in main view** (`m`) opens a lens around the
screen centre of the main view. Inside it the time axis is stretched (by **Magnification**)
over a few MS1 frames, and each frame's summed spectrum is replaced by its mobility slabs,
laid side by side across the frame's own time interval with 1/K0 increasing with time. The
data beyond the lens is pushed outwards, so the landscape stays continuous; panning along
time moves the data through the lens. **Shift+wheel** over the main view sets how far it is
stretched, from x1 (flat: the plain landscape) to x1000, opening the lens if it was closed;
`m` opens and closes it at the last stretch, smoothly. Each frame splits gradually as the
stretch grows: at xM into about M slabs (at least 2), so a slab stays about as wide on screen
as one unstretched frame, never finer than **Scans per slab**; while a new split loads, the
frame keeps showing the closest one it has. While the lens is open, panning along time is
divided by the stretch, so the data moves at its stretched scale.
The slabs also use **m/z binning** and the mobility **Noise floor**. Heights are normalised per frame: each
frame's slabs are scaled so that its tallest slab point equals the tallest point of its
summed spectrum, so slab peaks sit on the same scale as the landscape (**Slab height gain**
adjusts on top of that). The slabs are drawn with their own colour map (purple through
orange to yellow) on their own ground (pale purple strips, alternating shade frame by frame so each MS1
frame's place is visible), so the lens's mobility data
is not mistaken for the summed MS1 around it. Each frame's slabs are kept on the GPU (up
to 24 frames), and the frames just beyond each side of the lens are fetched ahead, so while
panning only the frames entering the lens are loaded. Code: `viewer/src/app/magnify.ts`; the warp is `WARP_FN` in
`viewer/src/render/shaders.ts`.

Not yet placed through the lens (a prototype): the time-axis numbers and the annotation
labels are hidden while it is open, and the cursor's retention time in the information
panel is not corrected for the stretch. Zoomed-out tiles cover many frames per row, so
the edges of the lens look ragged until you zoom in.

**Why peaks look broken along m/z.** Within one mobility scan the data behaves like
centroids: on the measured dia-PASEF run, a strong peak is a single TOF bin in each scan, and
neighbouring points in a scan are almost never in adjacent TOF bins (frame 1600: 0.0 % of gaps
are 1 bin, 77 % are more than 50 bins). Each point is therefore drawn as a separate spike.
**m/z binning** sums neighbouring TOF bins (the m/z counterpart of **Scans per slab**), so
a peak becomes one block.

## Scope and calibration notes

- **MS1 frames only:** MS2 frames (PASEF / dia-PASEF fragmentation) are not converted; `lcms build`
  counts and skips them (`timsTOF: <n> MS1 frames converted, <m> MS2 frames skipped (not converted)`).
- **CLI conversion only:** `.d` folders are converted with the native `lcms build` command-line
  tool (see [../cli.md](../cli.md)), not by dropping a `.d` folder into the browser tab. Pass
  `--mobility off` to `lcms build` if you want only the summed MS1 landscape without storing
  per-frame mobility blocks.
- **`1/K0` and `m/z` calibration:** conversions use `timsrust`'s default TDF calibration. On the
  measured timsTOF Pro 2 dia-PASEF run (`PXD029836`), `timsrust`'s default `m/z` sits
  within +8.4 ppm median of DIA-NN theoretical precursor masses, while its default `1/K0` reads
  about `0.03` (`0.026`) lower than DIA-NN's calibrated `1/K0` values (~2.6 % of the `0.6–1.6`
  range).
