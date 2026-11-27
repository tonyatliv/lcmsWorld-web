# The MS2 spectrum pane

_Audience: users._

For `.lcms` files built with MS2 spectra (`lcms build --ms2 …`), the viewer can show MS2
spectra next to the 3D view. The menu items are **View > MS2 spectrum pane** and **View >
Show MS2 precursors**; both are available only when the open file has MS2 data. (Code:
`viewer/src/app/ms2pane.ts`, the pane widget `viewer/src/ui/spectrumPane.ts`.)

## Selecting spectra

| Input | Selects |
|---|---|
| Click | The spectrum nearest the ground point under the cursor |
| Shift+click | Adds or removes one spectrum |
| Shift+drag | All spectra in a box on the ground |
| `[` / `]` | The previous / next spectrum |
| Tap (touch screens) | The nearest spectrum, and opens the pane |
| Clicking an annotation label | The spectrum that identification belongs to, when it was placed by spectrum ID |

Selected spectra are drawn on the ground as their isolation window across their time span,
with a marker at the precursor. The information panel shows the selection.

## Precursor markers

With **Show MS2 precursors** on, DDA files show a cross and diamond at each precursor,
thinned by screen spacing so they do not pile up; they fade out while the view moves and
come back once it is still. DIA files show the edges of the isolation windows that are wide
enough on screen to tell apart.

## Merging neighbours

With one spectrum selected, the buttons in the bar under the pane title add or remove
neighbouring spectra before and after it (`{` and `}` add one earlier / later): the same DIA window in adjacent cycles, or
the same DDA precursor (10 ppm, same charge, within 60 s). The merged spectrum sums the
peaks in 10 ppm bins; peaks seen in few of the spectra are drawn fainter. The reset button
goes back to one spectrum.

When several spectra are selected (box or Shift+click), the **Overlay / Merged** button
switches between drawing them on top of each other and one merged spectrum.

## In the pane

- Wheel over the spectrum: zoom the m/z axis about the cursor; zooming out past the full
  range, or double-clicking, returns to the full range.
- Drag the title lines to scroll them when they are longer than the pane.
- The × button closes the pane. On portrait screens the information panel hides while the
  pane is open.
