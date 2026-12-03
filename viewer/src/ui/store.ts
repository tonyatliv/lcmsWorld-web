/** Per-file view persistence (S12 step 4). localStorage, best-effort. */

export interface SavedView {
  ui: {
    sx: number;
    sz: number;
    sy: number;
    gain: number;
    clampN: number;
    mode: number;
    flatLighting: boolean;
    zeroGap: number;
  };
  detail: number;
  camera: { azimuth: number; elevation: number; distance: number };
  target: { mz: number; rt: number };
  /** 2 = saved after uniform lighting became off by default. Older saved views
   * all carry flatLighting = true (the old default), so theirs is ignored. */
  lightingVersion?: number;
}

function keyFor(fileName: string): string {
  return `lcmsworld.view.${fileName}`;
}

// PLAN_EMBED 3.2: per-file view persistence is off in embedded mode (the host owns the
// view); the embed chunk calls setViewStoreEnabled(false) at install. Standalone never
// touches this, so behaviour is unchanged there.
let viewStoreEnabled = true;
export function setViewStoreEnabled(on: boolean): void {
  viewStoreEnabled = on;
}

export function loadView(fileName: string): SavedView | null {
  if (!viewStoreEnabled) return null;
  try {
    const raw = localStorage.getItem(keyFor(fileName));
    if (!raw) return null;
    const v = JSON.parse(raw) as SavedView;
    if (typeof v?.ui?.gain !== "number" || typeof v?.camera?.distance !== "number") return null;
    if (v.lightingVersion !== 2) delete (v.ui as Partial<SavedView["ui"]>).flatLighting;
    return v;
  } catch {
    return null;
  }
}

export function saveView(fileName: string, view: SavedView): void {
  try {
    localStorage.setItem(keyFor(fileName), JSON.stringify({ ...view, lightingVersion: 2 }));
  } catch {
    /* private mode / quota: persistence is optional */
  }
}
