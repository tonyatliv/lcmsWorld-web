# Menus and controls

_Audience: users._

The menus are defined in `viewer/src/app/menus.ts`; the mouse and keyboard controls are the
ones listed in **Help > Controls and shortcuts**.

## Mouse and keyboard

| Input | Action |
|---|---|
| Left-drag | Rotate |
| Right-drag | Pan |
| Wheel | Zoom toward the target |
| Double-click | Aim the view at the point under the cursor |
| Arrow keys | Pan |
| W / S | Zoom in / out |
| Ctrl+O | Open a file |
| Ctrl+Left / Ctrl+Right | m/z stretch down / up |
| Ctrl+Up / Ctrl+Down | Intensity stretch up / down |
| Ctrl+Shift+Up / Ctrl+Shift+Down | Time stretch up / down |
| Ctrl+wheel, Ctrl+Shift+wheel | m/z stretch, time stretch |
| `i` | Show / hide the ion-mobility split view (when the file has mobility data) |
| `m` | Open / close the magnify lens in the main view (when the file has mobility data) |
| Shift+wheel | Stretch the magnify lens (opens it if closed) |

MS2 selection keys (click, Shift+click, Shift+drag, `[` `]` `{` `}`) are described in
[ms2-pane.md](ms2-pane.md); the ion-mobility split view in
[mobility-view.md](mobility-view.md); Alt+drag and Alt+wheel with linked cameras in
[cameras.md](cameras.md).

## File

- **Open…** (Ctrl+O), **Open from URL…**, **Open demo**.
- With a server bundle (see [../reference/server-json.md](../reference/server-json.md)):
  **Open from server…** (the server's files, newest first) and **Copy link to this view**
  (available when the file was opened from a link).
- **Stored files**: files built in this browser; each can be opened or deleted.
- **Save a copy of the .lcms…** (for a stored file), **Properties…** (header, tile and scan
  counts, META, and the source file's metadata when present), **Close**.

## View

- **Reset view** (both views).
- **Link cameras across windows**, **Reset camera offset**: see [cameras.md](cameras.md).
- **Show**: **Grid lines**, **Axis numbering** (both apply to the main view and the
  ion-mobility view), **Information panel**, **Orientation marker**,
  **MS2 precursors** (files with MS2 data).
- **Main view** (the main 3D landscape only):
  - surface: **Wireframe**, **Smooth surface**, **Show small values**, **Small-value
    decimals** (when small values are hidden);
  - scale: **m/z stretch**, **Time stretch**, **Intensity stretch** (double-click a stretch
    to return it to x1), **Intensity gain**, **Max peak height**, **Noise floor**;
  - detail: **Zero gap (m/z)**, **Amount of detail**, **Render distance** and
    **Resolution** (Automatic, chosen for this device, or a fixed level).
- **Ion mobility view** (files with ion-mobility data; see [mobility-view.md](mobility-view.md)):
  window, what is summed, surface and scale of the mobility view, and the **Magnify in main
  view** lens.
- **MS2 spectrum pane** (files with MS2 data; see [ms2-pane.md](ms2-pane.md)): **Show MS2
  spectrum pane**, **Fragment labels**, **a ions**, **Fragment tolerance**, **IDs from
  merged selection**.
- **Both views**: **Intensity transform** (Linear, Square root, Log), **Uniform lighting**,
  **Background colour** (five presets or a custom colour).

**Smooth surface** draws no wireframe in that view and lights the surface with normals
averaged between neighbouring faces: in both directions on zoomed-out tiles, along m/z only
on exact peaks (each scan is a separate step in time, so the steps between scans stay
flat-shaded). **Noise floor** draws heights as intensity minus the floor (never below zero),
so data under the floor lies flat; zoomed-out tiles hold the largest value of each cell, so
the same floor removes less there than on exact peaks.

## Annotations

Load and clear annotation files, show or hide them, and open the Annotation panel: see
[annotations.md](annotations.md).

## Plugins

Present only when the server lists input plugins: see [../plugins.md](../plugins.md).

## Help

**Controls and shortcuts…**, **About…** (version and installed plugins), and the version
line (click to copy it).
