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

MS2 selection keys (click, Shift+click, Shift+drag, `[` `]` `{` `}`) are described in
[ms2-pane.md](ms2-pane.md); Alt+drag and Alt+wheel with linked cameras in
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

- **Reset view**.
- **Link cameras across windows**, **Reset camera offset**: see [cameras.md](cameras.md).
- **Show grid lines**, **Show axis numbering**, **Show information panel**, **Show
  orientation marker**.
- **Wireframe**, **Show small values**, **Small-value decimals** (when small values are
  hidden).
- **Render distance** and **Resolution**: Automatic (chosen for this device), or a fixed
  level.
- **MS2 spectrum pane**, **Show MS2 precursors** (for files with MS2 data).
- **Uniform lighting**.
- **Intensity transform**: Linear, Square root, Log.
- **Background colour**: five presets or a custom colour.
- **View controls**: sliders for m/z, time and intensity stretch (double-click returns a
  stretch to x1), intensity gain, maximum peak height, zero gap (m/z) and amount of detail.

## Annotations

Load and clear annotation files, show or hide them, and open the Annotation panel: see
[annotations.md](annotations.md).

## Plugins

Present only when the server lists input plugins: see [../plugins.md](../plugins.md).

## Help

**Controls and shortcuts…**, **About…** (version and installed plugins), and the version
line (click to copy it).
