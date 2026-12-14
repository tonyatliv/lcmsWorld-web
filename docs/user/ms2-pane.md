# The MS2 spectrum pane

_Audience: users._

For `.lcms` files built with MS2 spectra (`lcms build --ms2 …`), the viewer can show MS2
spectra next to the 3D view. The menu items are **View > MS2 spectrum pane > Show MS2 spectrum
pane** and **View > Show > MS2 precursors**; both are available only when the open file has MS2 data. (Code:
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

For DIA files the box works window-wise: as soon as it touches an isolation window in
m/z, that window's spectra within the box's time range are all selected — the window is
the object, and at high zoom it can be wider than the screen. A box selects at most 500
spectra, the ones nearest its centre in time, and the information panel says
"500 of N" when it cuts.

## Precursor markers

With **Show MS2 precursors** on, DDA files show a cross and diamond at each precursor,
thinned by screen spacing so they do not pile up; they fade out while the view moves and
come back once it is still. DIA files show the edges of the isolation windows that are wide
enough on screen to tell apart.

## Merging neighbours

With one spectrum selected, the buttons in the bar under the pane title add or remove
neighbouring spectra before and after it (`{` and `}` add one earlier / later): the same DIA window in adjacent cycles, or
the same DDA precursor (10 ppm, same charge, within 60 s). The merged spectrum sums the
peaks in 10 ppm bins; peaks seen in few of the spectra are drawn fainter. A merge takes
at most 500 spectra — a low or no-gradient run concentrates a peptide across many cycles,
so averaging over hundreds of them is useful. The reset button goes back to one spectrum.

When several spectra are selected (box or Shift+click), the **Overlay / Merged** button
switches between drawing them on top of each other and one merged spectrum.

## Fragment ion labels

With identifications loaded (see [annotations](annotations.md)), a single spectrum or a
merged spectrum is drawn with its peptide's fragment ions: peaks an ion explains are
drawn and labelled in the ion's colour (`b` blue, `y` red, `a` light blue — at most 30
labels, most intense first, never overlapping), on top of the rest, and peaks none explains
are drawn faint grey; an overlay of several spectra has
no labels. The line under the title names the peptide with modification masses in
brackets, the charge, how many ions matched ("18 of 46 ions"), where the ions came from,
and how the identification was picked for that spectrum (its spectrum ID,
a `scan=` number in it, or m/z and time together). When several identifications fit a
spectrum that has no ID link, no ions are drawn and the line says so. Hovering a labelled
peak shows the ion, its calculated m/z and its error in ppm. The m/z numbers and the ion
labels share the line above the peaks; a labelled peak's m/z value, when shown, is printed
one line above its ion label. (Rules: `PLAN.md` and
`plans/PLAN_FRAGMENTS.md` 3.3–3.9; code `viewer/src/ms2/fragLabels.ts`.)

Ions are usually calculated from the peptide's sequence and modifications — the line then
says "ions calculated". An mzIdentML file that stores the ions it searched for (its
`Fragmentation` block) is used as it stands instead, and the line says "ions from the
file". Ion types the file names beyond a/b/y (immonium ions, for instance) are drawn in
grey under the name the file gives them, without an ion number.

Menu (View): **Fragment labels** turns the labels off; **a ions** off leaves only b and
y; **Fragment tolerance** picks the m/z window a peak may sit off its ion by — 10/20/50
ppm or 0.02/0.5 Da (low-resolution data need the wide ones) — or leaves it "From file or
default": the tolerance the identification file states, else 20 ppm.

With **IDs from merged selection** on (off by default), a merged multi-selection or an
overlay also gets an identification — the peptide all selected spectra agree on by their
spectrum IDs, else the one that fits their merged precursor and time. Its ions are drawn
as a strip of ticks and short labels along the top, each at the m/z it *should* appear
at; nothing is claimed about the plotted peaks, so the peaks stay undimmed. If the
identification had to be inferred from the merged data, an orange ⚠ follows the title —
hover it for the warning that the labels are not of the plotted spectra.

## The DIA peptide list

A DIA spectrum mixes everything in its isolation window, so it is only labelled for a
peptide you choose — never automatically. While a DIA spectrum (or a merge of one
window's cycles) is shown, a drop-down under the title holds **every** identification
whose m/z lies in the window and whose elution time covers the spectrum's time, sorted by
how much of the spectrum's intensity their fragment ions explain. The popup scrolls, so
all of them are reachable; each entry names the peptide with its charge and its matched
ion count. The drop-down is one line tall, so the spectrum keeps the same plot size from
one selection to the next; it shows the peptide currently labelling the spectrum, and
choosing its first line ("label the spectrum with a peptide…") clears the labels.
Pick an entry to label the spectrum with that peptide — the line
under the title says so, with the time from the peptide's apex ("+4.3 s from apex").
Clicking an annotation label or panel row does the same and selects the nearest
spectrum whose window contains that m/z; that peptide then shows as the drop-down's
current choice even when its elution limits do not cover the shown spectrum's time, so
the control always names the peptide on screen. If no window contains it, a banner says
so. The peptide is kept while you step through the window's cycles or widen the merge,
and dropped when you select a spectrum by click or box, or show a spectrum of a
different window. Turning **Fragment labels** off hides the drop-down too. (Rules:
`plans/PLAN_FRAGMENTS.md` 3.11; code `viewer/src/ms2/fragList.ts`.)

Every peptide you select — a drop-down entry, a clicked annotation label, a panel
row — **draws as an annotation** in the 3D view: the last 25 selections, newest first,
whatever the **Show best** slider says. They head the label placement, so they win the
crowded spots; two selections at the same place (a SILAC pair) share a spot — the
later keeps its dot without a label. A row you hid (Show/Hide) stays hidden. Once two or
more are selected, a small **"recent id"** drop-down appears at the bottom right of
the 3D view; choosing a row shows that peptide's spectrum again (the pane line says
"peptide from a recent pick") and moves it to the front of the list. The list is
history: it survives a 3D click that clears the labels, but it names rows of one
identification set, so a new file or a new annotation file empties it. (Code
`viewer/src/app/recents.ts`, `viewer/src/annotations/selection.ts`.)

## In the pane

- Wheel over the spectrum: zoom the m/z axis about the cursor; zooming out past the full
  range, or double-clicking, returns to the full range.
- Drag the title lines to scroll them when they are longer than the pane.
- Drag the bar above the pane to set its height (15–70 % of the view).
- The × button closes the pane. On portrait screens the information panel hides while the
  pane is open.
