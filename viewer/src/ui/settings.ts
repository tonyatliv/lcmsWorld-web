/**
 * Application settings (F0, PLAN_FINISH D4): one object persisted to
 * localStorage key `lcmsworld.settings`. Not per file — per-file view state
 * lives in store.ts. All storage access is best-effort (try/catch), and a
 * corrupt stored value falls back to the default for that key only.
 */

import { MAX_SHOWN } from "../annotations/selection.ts";

export interface AppSettings {
  showGridLines: boolean;
  showAxisNumbers: boolean;
  showInfoPanel: boolean;
  showOrientation: boolean;
  wireframe: boolean;
  showSmallValues: boolean;
  background: string;
  showAnnotations: boolean;
  annotationLabels: number;
  mergeIdents: boolean;
  autoAnnotations: boolean;
  /** MS2 view 1.1: show the spectrum pane when the file has stored MS2 peaks. */
  ms2Pane: boolean;
  /** Pane height as a fraction of the stage (clamped 0.15..0.70). */
  ms2PaneFrac: number;
  /** MS2 view 1.1 item 3: multi-selection default mode. */
  ms2Overlay: boolean;
  /** MS2 view 1.1 item 5: precursor dots (DDA) / DIA window edge lines. */
  ms2Dots: boolean;
}

export const SETTINGS_KEY = "lcmsworld.settings";

export const DEFAULT_SETTINGS: AppSettings = {
  showGridLines: true,
  showAxisNumbers: true,
  showInfoPanel: true,
  showOrientation: true,
  wireframe: true,
  showSmallValues: false,
  background: "#e6e7e9",
  showAnnotations: true,
  annotationLabels: 50,
  mergeIdents: false,
  autoAnnotations: true,
  ms2Pane: true,
  ms2PaneFrac: 0.3,
  ms2Overlay: true,
  ms2Dots: true,
};

export const BACKGROUND_PRESETS: { label: string; value: string }[] = [
  { label: "Pale grey", value: "#e6e7e9" },
  { label: "White", value: "#ffffff" },
  { label: "Warm paper", value: "#f1ece2" },
  { label: "Slate", value: "#788390" },
  { label: "Dark", value: "#14161a" },
];

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // throws e.g. in some sandboxed frames
  }
}

function sanitize(raw: unknown): AppSettings {
  const out = { ...DEFAULT_SETTINGS };
  if (typeof raw !== "object" || raw === null) return out;
  const src = raw as Record<string, unknown>;
  for (const key of [
    "showGridLines",
    "showAxisNumbers",
    "showInfoPanel",
    "showOrientation",
    "wireframe",
    "showSmallValues",
    "showAnnotations",
    "mergeIdents",
    "autoAnnotations",
    "ms2Pane",
    "ms2Overlay",
    "ms2Dots",
  ] as const) {
    if (typeof src[key] === "boolean") out[key] = src[key] as boolean;
  }
  if (typeof src.ms2PaneFrac === "number" && Number.isFinite(src.ms2PaneFrac)) {
    out.ms2PaneFrac = Math.min(0.7, Math.max(0.15, src.ms2PaneFrac));
  }
  if (typeof src.annotationLabels === "number" && Number.isFinite(src.annotationLabels)) {
    out.annotationLabels = Math.min(MAX_SHOWN, Math.max(0, Math.round(src.annotationLabels)));
  }
  if (typeof src.background === "string" && /^#[0-9a-fA-F]{6}$/.test(src.background)) {
    out.background = src.background.toLowerCase();
  }
  return out;
}

let current: AppSettings = { ...DEFAULT_SETTINGS };
const listeners = new Set<() => void>();

/** Read persisted settings (defaults on missing/corrupt input) and make them current. */
export function loadSettings(): AppSettings {
  let raw: string | null;
  try {
    raw = storage()?.getItem(SETTINGS_KEY) ?? null;
  } catch {
    raw = null;
  }
  let parsed: unknown = null;
  if (raw !== null) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  current = sanitize(parsed);
  return { ...current };
}

/** Persist the given settings, make them current and notify subscribers. */
export function saveSettings(next: AppSettings): void {
  current = sanitize(next);
  try {
    storage()?.setItem(SETTINGS_KEY, JSON.stringify(current));
  } catch {
    /* private mode / quota: persistence is optional */
  }
  for (const fn of listeners) fn();
}

/** The current settings object (live view; copy with spread if storing). */
export function settings(): AppSettings {
  return current;
}

/** Called after any settings change. Returns an unsubscribe function. */
export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
