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
  };
  detail: number;
  camera: { azimuth: number; elevation: number; distance: number };
  target: { mz: number; rt: number };
}

function keyFor(fileName: string): string {
  return `lcmsworld.view.${fileName}`;
}

export function loadView(fileName: string): SavedView | null {
  try {
    const raw = localStorage.getItem(keyFor(fileName));
    if (!raw) return null;
    const v = JSON.parse(raw) as SavedView;
    if (typeof v?.ui?.gain !== "number" || typeof v?.camera?.distance !== "number") return null;
    return v;
  } catch {
    return null;
  }
}

export function saveView(fileName: string, view: SavedView): void {
  try {
    localStorage.setItem(keyFor(fileName), JSON.stringify(view));
  } catch {
    /* private mode / quota: persistence is optional */
  }
}
