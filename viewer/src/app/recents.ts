// Recent peptide picks (user, 2026-12-02): every identification the user selects -
// through the fragment drop-down, a clicked annotation label, a panel row or a re-show
// here - is remembered, newest first, the last 25. The list has two faces: the
// annotation overlay draws these rows as annotations beside the best-"show best" set
// (annotations/draw.ts reads this module's getter), and a small "recent id" drop-down
// at the bottom right of the 3D view lists them for a re-pick - only once there is
// more than one to choose between (user: a whole panel would take too much space).
// Selections arrive through noteRecentPick(); a new file or annotation set clears the
// list, since its rows name objects of the set they came from. The list is history:
// it survives every action that merely clears the current labels.
import type { Annotation } from "../annotations/parse.ts";

/** the annotation overlay and the drop-down list at most this many recent picks */
export const RECENT_MAX = 25;

/** newest first, one row per identification (a re-pick moves it up), max RECENT_MAX;
 * pure so the rules are unit-tested apart from the DOM */
export function addRecentPick(list: Annotation[], a: Annotation): Annotation[] {
  const out = [a, ...list.filter((x) => x !== a)];
  return out.length > RECENT_MAX ? out.slice(0, RECENT_MAX) : out;
}

let picks: Annotation[] = [];
/** bumped by every change: the annotation overlay's cache key and repaint check use it */
let version = 0;
let sel: HTMLSelectElement | null = null;
let onPick: ((a: Annotation) => void) | null = null;

/** the picks, newest first (the annotation overlay; the array is replaced, never
 * mutated, so a held reference stays valid until the next change) */
export function recentPicks(): Annotation[] {
  return picks;
}

/** changes on every pick/clear (the annotation overlay's cache key) */
export function recentVersion(): number {
  return version;
}

/** create the re-pick drop-down in the main view (bottom right, above the MS2 pane);
 * `onPick` shows a row's identification again. Called once at start-up. */
export function attachRecentPicks(opts: { onPick: (a: Annotation) => void }): void {
  const stage = document.querySelector<HTMLElement>("#stage");
  if (!stage) return;
  onPick = opts.onPick;
  sel = document.createElement("select");
  sel.className = "recents-select";
  sel.title = "re-show a peptide picked in the fragment pane";
  sel.addEventListener("change", () => {
    const i = sel!.selectedIndex - 1;
    sel!.selectedIndex = 0; // back to the label line: re-picking the same row must fire again
    if (i >= 0 && i < picks.length) onPick?.(picks[i]);
  });
  stage.append(sel);
  render();
}

/** a drop-down pick joins the list (dedup, newest first, last RECENT_MAX) */
export function noteRecentPick(a: Annotation): void {
  picks = addRecentPick(picks, a);
  version++;
  render();
}

/** forget all picks: they identify rows of the set they came from */
export function clearRecentPicks(): void {
  if (picks.length === 0) return;
  picks = [];
  version++;
  render();
}

/** the labels, newest first (test hook) */
export function recentPickLabels(): string[] {
  return picks.map((a) => a.label);
}

function render(): void {
  if (!sel) return;
  sel.replaceChildren();
  // one pick needs no chooser: it stands out as an annotation on its own (user request)
  sel.hidden = picks.length < 2;
  if (sel.hidden) return;
  const ph = document.createElement("option");
  ph.value = "";
  ph.textContent = "recent id";
  sel.append(ph);
  for (const a of picks) {
    const item = document.createElement("option");
    item.textContent = `${a.label}${a.charge !== undefined && a.charge > 0 ? ` ${a.charge}+` : ""}`;
    item.title = item.textContent; // the narrow control and its popup clip long idents
    sel.append(item);
  }
  sel.selectedIndex = 0;
}
