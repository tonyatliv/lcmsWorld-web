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
  ] as const) {
    if (typeof src[key] === "boolean") out[key] = src[key] as boolean;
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
