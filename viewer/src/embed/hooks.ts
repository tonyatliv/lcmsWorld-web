// PLAN_EMBED 3.3: the hook seam. The standalone code calls these one-liners at the
// few points where an embedded copy must tell its host something; they are null unless
// the embed chunk installed them (embed/index.ts, loaded only with ?embed=1).
// The only import is a type (erased at build), so app/state.ts can type the seam
// without a runtime cycle.
import type { Annotation } from "../annotations/parse.ts";
import type { PickResult } from "../pick/nearest.ts";

/** the pointer over the 3D view: canvas CSS pixels plus the pick under the cursor
 * (null where there is no data); `null` as the whole payload means the pointer left */
export interface PointerMoved {
  x: number;
  y: number;
  mz: number | null;
  rt: number | null;
  intensity: number | null;
}

export interface EmbedHooks {
  /** the user clicked an annotation label (canvas) or panel row */
  annotationClicked(a: Annotation): void;
  /** the user clicked the 3D view; the point picked under the cursor, in data units */
  pointPicked(p: PickResult): void;
  /** the pointer moved over the 3D view (or left it: null), at most every 50 ms */
  pointerMoved(p: PointerMoved | null): void;
  /** the MS2 selection changed: the selected M2IX rows and their native IDs
   * (3.6); the id is "" for a row the file gave no SIDS entry for */
  spectrumSelected(rows: number[], nativeIds: string[]): void;
  /** the view changed (a rendered frame whose camera signature differs) */
  viewChanged(): void;
}
