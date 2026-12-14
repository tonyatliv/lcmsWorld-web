/**
 * Application settings (F0, PLAN_FINISH D4): one object persisted to
 * localStorage key `lcmsworld.settings`. Not per file — per-file view state
 * lives in store.ts. All storage access is best-effort (try/catch), and a
 * corrupt stored value falls back to the default for that key only.
 */

import { MAX_SHOWN } from "../annotations/selection.ts";
import type { FragTolerance } from "../annotations/fragments.ts";
import { MOBILITY_CONFIG } from "../mobility/config.ts";

export type MobilitySide = "right" | "left" | "top" | "bottom";
export const MOBILITY_SIDES: readonly MobilitySide[] = ["right", "left", "top", "bottom"];
export type MobilityFramesChoice = (typeof MOBILITY_CONFIG.frameChoices)[number];
export type MobilityGroupChoice = (typeof MOBILITY_CONFIG.groupChoices)[number];
export type MobilityMzBinChoice = (typeof MOBILITY_CONFIG.mzBinChoices)[number];
/** MS1 frames the magnify lens covers (app/magnify.ts MAGNIFY_CONFIG.frameChoices) */
export const MAGNIFY_FRAME_CHOICES = [1, 3, 5, 7] as const;

/** PLAN_FRAGMENTS 3.4: the MS2-menu tolerance options; "file" means "not chosen". */
export type FragTolChoice = "file" | "ppm10" | "ppm20" | "ppm50" | "da002" | "da05";
export const FRAG_TOL_CHOICES: { value: FragTolChoice; label: string; tol: FragTolerance | null }[] = [
  { value: "file", label: "From file or default", tol: null },
  { value: "ppm10", label: "10 ppm", tol: { unit: "ppm", value: 10 } },
  { value: "ppm20", label: "20 ppm", tol: { unit: "ppm", value: 20 } },
  { value: "ppm50", label: "50 ppm", tol: { unit: "ppm", value: 50 } },
  { value: "da002", label: "0.02 Da", tol: { unit: "da", value: 0.02 } },
  { value: "da05", label: "0.5 Da", tol: { unit: "da", value: 0.5 } },
];

/** the chosen tolerance, null when the file's value (or the default) applies */
export function fragTolSetting(choice: FragTolChoice): FragTolerance | null {
  return FRAG_TOL_CHOICES.find((c) => c.value === choice)?.tol ?? null;
}

export interface AppSettings {
  showGridLines: boolean;
  showAxisNumbers: boolean;
  showInfoPanel: boolean;
  showOrientation: boolean;
  wireframe: boolean;
  /** "Smooth surface" for the main view: no wireframe, and lighting normals averaged
   * between neighbouring faces (render/shaders.ts litColour). */
  smoothMain: boolean;
  /** "Smooth surface" for the mobility view (same as smoothMain, that window only). */
  smoothMobility: boolean;
  /** Noise floor, main view: heights are drawn as max(0, intensity - floor); 0 = off. */
  floorMain: number;
  /** Noise floor, mobility view (raw point intensities); 0 = off. */
  floorMobility: number;
  showSmallValues: boolean;
  /** Wireframe cutoff while "Show small values" is off: lines are left off data
   * below 10^-d of the height scale (d = this, the displayed "decimals"). */
  smallValueDecimals: number;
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
  /** PLAN_FRAGMENTS 3.7: draw fragment-ion labels in the pane. */
  ms2FragLabels: boolean;
  /** 3.3: calculate and show a ions too (the user asked for the switch). */
  ms2FragA: boolean;
  /** 3.4: the user's fragment tolerance; "file" = the file's value, else 20 ppm. */
  ms2FragTol: FragTolChoice;
  /** 3.9 amendment: borrowed IDs (ion strip + warning) on merged selections and overlays. */
  ms2FragBorrowed: boolean;
  /** Render distance (detail falls away beyond it; see renderDistanceOf). "auto": by device. */
  renderDistance: RenderDistance;
  /** Drawing resolution against the screen's (see resolutionOf). "auto": by device. */
  resolution: Resolution;
  /** PLAN_MOBILITY 3.3: show the ion-mobility split view when the file has mobility data. */
  mobilityView: boolean;
  /** Which side of the main view the mobility split view sits on. */
  mobilitySide: MobilitySide;
  /** Width/height fraction of `#views` occupied by `#mobview` (clamped fracMin..fracMax). */
  mobilityFrac: number;
  /** Number of neighbouring MS1 frames summed in the mobility view. */
  mobilityFrames: MobilityFramesChoice;
  /** Number of mobility scans summed per rendered slab. */
  mobilityGroup: MobilityGroupChoice;
  /** TOF bins summed into one drawn point in the mobility view (1 = none). */
  mobilityMzBin: MobilityMzBinChoice;
  /** Stretches of the mobility view's axes, in the same units as the main view's
   * ui.sx / ui.sz / ui.sy (0 = x1): m/z, 1/K0 (in place of time) and intensity. */
  mobilityStretchMz: number;
  mobilityStretchIm: number;
  mobilityStretchInt: number;
  /** "Magnify" lens in the main view (app/magnify.ts): on/off, time stretch inside the
   * lens, MS1 frames it covers, and the slab height gain */
  magnify: boolean;
  magnifyFactor: number;
  magnifyFrames: (typeof MAGNIFY_FRAME_CHOICES)[number];
  magnifyGain: number;
  /** Whether to prefetch +-1 frame around the shown window. */
  mobilityPrefetch: boolean;
}

export type Resolution = "auto" | "full" | "standard" | "low";
export const RESOLUTIONS: { value: Resolution; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "full", label: "Full" },
  { value: "standard", label: "Standard" },
  { value: "low", label: "Low" },
];

/**
 * Canvas pixels per CSS pixel. Full: the screen's own (2 to 3 on phones: 4 to 9 times the
 * pixels to fill); standard: at most 1; low: 0.6. Automatic: standard on touch screens,
 * full elsewhere.
 */
export function resolutionOf(v: Resolution, touch: boolean, devicePixelRatio: number): number {
  const choice = v === "auto" ? (touch ? "standard" : "full") : v;
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return choice === "full" ? dpr : choice === "standard" ? Math.min(1, dpr) : 0.6;
}

export type RenderDistance = "auto" | "full" | "long" | "medium" | "short";
export const RENDER_DISTANCES: { value: RenderDistance; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "full", label: "Full" },
  { value: "long", label: "Long" },
  { value: "medium", label: "Medium" },
  { value: "short", label: "Short" },
];

/**
 * The render distance in camera distances: further than `detail` tiles must be blockier before
 * they are refined, and nothing further than `draw` is drawn (Infinity: no limit).
 * Automatic: short on touch screens (phones and tablets, mostly low-power graphics), medium
 * elsewhere. That far away, detail can hardly be seen: it only matters at shallow angles.
 */
export function renderDistanceOf(v: RenderDistance, touch: boolean): { detail: number; draw: number } {
  const choice = v === "auto" ? (touch ? "short" : "medium") : v;
  return {
    full: { detail: Infinity, draw: Infinity },
    long: { detail: 12, draw: Infinity },
    medium: { detail: 6, draw: Infinity },
    short: { detail: 4, draw: 8 }, // was 3: a little too blocky in the background (user, 2026-11-27)
  }[choice];
}

export const SETTINGS_KEY = "lcmsworld.settings";

// PLAN_EMBED 3.2: embedded mode reads and saves under a different key so an embedded
// copy on the same origin never touches the standalone settings; the embed chunk calls
// useSettingsKey() before loadSettings(). Standalone keeps SETTINGS_KEY.
let storageKey = SETTINGS_KEY;
export function useSettingsKey(key: string): void {
  storageKey = key;
}

export const DEFAULT_SETTINGS: AppSettings = {
  showGridLines: true,
  showAxisNumbers: true,
  showInfoPanel: true,
  showOrientation: true,
  wireframe: true,
  smoothMain: false,
  smoothMobility: false,
  floorMain: 0,
  floorMobility: 0,
  showSmallValues: false,
  smallValueDecimals: 3.5, // 10^-3.5 ~ 0.00032, the old WIREFRAME_CONFIG.smallCutoff (0.00033)
  background: "#e6e7e9",
  showAnnotations: true,
  annotationLabels: 50,
  mergeIdents: false,
  autoAnnotations: true,
  ms2Pane: true,
  ms2PaneFrac: 0.3,
  ms2Overlay: true,
  ms2Dots: false,
  ms2FragLabels: true,
  ms2FragA: true,
  ms2FragTol: "file",
  ms2FragBorrowed: false,
  renderDistance: "auto",
  resolution: "auto",
  mobilityView: true,
  mobilitySide: "right",
  mobilityFrac: 0.5,
  mobilityFrames: 1,
  mobilityGroup: 4,
  mobilityMzBin: 1,
  mobilityStretchMz: 0,
  mobilityStretchIm: 0,
  mobilityStretchInt: 0,
  magnify: false,
  magnifyFactor: 20,
  magnifyFrames: 5,
  magnifyGain: 1,
  mobilityPrefetch: true,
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
    "smoothMain",
    "smoothMobility",
    "magnify",
    "showSmallValues",
    "showAnnotations",
    "mergeIdents",
    "autoAnnotations",
    "ms2Pane",
    "ms2Overlay",
    "ms2Dots",
    "ms2FragLabels",
    "ms2FragA",
    "ms2FragBorrowed",
    "mobilityView",
    "mobilityPrefetch",
  ] as const) {
    if (typeof src[key] === "boolean") out[key] = src[key] as boolean;
  }
  if (
    typeof src.mobilitySide === "string" &&
    (MOBILITY_SIDES as readonly string[]).includes(src.mobilitySide)
  ) {
    out.mobilitySide = src.mobilitySide as MobilitySide;
  }
  if (typeof src.mobilityFrac === "number" && Number.isFinite(src.mobilityFrac)) {
    out.mobilityFrac = Math.min(
      MOBILITY_CONFIG.fracMax,
      Math.max(MOBILITY_CONFIG.fracMin, src.mobilityFrac),
    );
  }
  if (
    typeof src.mobilityFrames === "number" &&
    (MOBILITY_CONFIG.frameChoices as readonly number[]).includes(src.mobilityFrames)
  ) {
    out.mobilityFrames = src.mobilityFrames as MobilityFramesChoice;
  }
  if (
    typeof src.mobilityGroup === "number" &&
    (MOBILITY_CONFIG.groupChoices as readonly number[]).includes(src.mobilityGroup)
  ) {
    out.mobilityGroup = src.mobilityGroup as MobilityGroupChoice;
  }
  if (
    typeof src.mobilityMzBin === "number" &&
    (MOBILITY_CONFIG.mzBinChoices as readonly number[]).includes(src.mobilityMzBin)
  ) {
    out.mobilityMzBin = src.mobilityMzBin as MobilityMzBinChoice;
  }
  for (const key of ["floorMain", "floorMobility", "mobilityStretchMz", "mobilityStretchIm", "mobilityStretchInt"] as const) {
    const v = src[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
  }
  out.floorMain = Math.max(0, out.floorMain);
  out.floorMobility = Math.max(0, out.floorMobility);
  for (const key of ["mobilityStretchMz", "mobilityStretchIm", "mobilityStretchInt"] as const) {
    out[key] = Math.min(10, Math.max(-10, out[key]));
  }
  if (typeof src.magnifyFactor === "number" && Number.isFinite(src.magnifyFactor)) {
    out.magnifyFactor = Math.min(1000, Math.max(1, src.magnifyFactor));
  }
  if (typeof src.magnifyGain === "number" && Number.isFinite(src.magnifyGain) && src.magnifyGain > 0) {
    out.magnifyGain = Math.min(1000, Math.max(0.01, src.magnifyGain));
  }
  if (typeof src.magnifyFrames === "number" && (MAGNIFY_FRAME_CHOICES as readonly number[]).includes(src.magnifyFrames)) {
    out.magnifyFrames = src.magnifyFrames as (typeof MAGNIFY_FRAME_CHOICES)[number];
  }
  if (typeof src.ms2FragTol === "string" && FRAG_TOL_CHOICES.some((c) => c.value === src.ms2FragTol)) {
    out.ms2FragTol = src.ms2FragTol as FragTolChoice;
  }
  if (typeof src.ms2PaneFrac === "number" && Number.isFinite(src.ms2PaneFrac)) {
    out.ms2PaneFrac = Math.min(0.7, Math.max(0.15, src.ms2PaneFrac));
  }
  if (typeof src.smallValueDecimals === "number" && Number.isFinite(src.smallValueDecimals)) {
    out.smallValueDecimals = Math.min(8, Math.max(1, src.smallValueDecimals));
  }
  if (typeof src.annotationLabels === "number" && Number.isFinite(src.annotationLabels)) {
    out.annotationLabels = Math.min(MAX_SHOWN, Math.max(0, Math.round(src.annotationLabels)));
  }
  if (typeof src.renderDistance === "string" && RENDER_DISTANCES.some((r) => r.value === src.renderDistance)) {
    out.renderDistance = src.renderDistance as RenderDistance;
  }
  if (typeof src.resolution === "string" && RESOLUTIONS.some((r) => r.value === src.resolution)) {
    out.resolution = src.resolution as Resolution;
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
    raw = storage()?.getItem(storageKey) ?? null;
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
    storage()?.setItem(storageKey, JSON.stringify(current));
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

/** a setter for one on/off setting, for menu check items */
export function setting(
  key:
    | "showGridLines"
    | "showAxisNumbers"
    | "showInfoPanel"
    | "showOrientation"
    | "wireframe"
    | "smoothMain"
    | "smoothMobility"
    | "magnify"
    | "showSmallValues"
    | "showAnnotations"
    | "mergeIdents"
    | "autoAnnotations"
    | "ms2Dots"
    | "ms2FragLabels"
    | "ms2FragA"
    | "ms2FragBorrowed"
    | "mobilityView"
    | "mobilityPrefetch",
) {
  return (v: boolean): void => {
    saveSettings({ ...settings(), [key]: v });
  };
}
