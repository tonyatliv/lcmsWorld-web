import { FormatError } from "./header.ts";

export type SpectrumMode = "profile" | "centroid" | "mixed";

/** PLAN_MS2_CONVERT 1.4: all three blocks are optional META keys (minor 2+). */
export interface AcquisitionMeta {
  status: string; // "complete" now; "acquiring" reserved for live viewing
  scan_range: [number, number] | null;
  planned_rt_max: number | null;
}

export interface Ms1SelectionMeta {
  key: string;
  kept: number;
  skipped: number;
  others?: Record<string, number>;
}

export interface Ms2Meta {
  acquisition: "dda" | "dia" | "unknown";
  peaks: "top" | "all" | "off";
  top_n: number | null;
  window_mz: number;
  spectra: number;
  peaks_source: number;
  peaks_stored: number;
}

export interface StorageMeta {
  losstype: string;
  intensity_rel_error?: number;
  mz: string;
  grid: string;
}

export interface MzModelMeta {
  kind: string;
  intercept: number;
  slope: number;
}

export interface MetaMobility {
  source: string;
  scan_count: number;
  frame_count: number;
  point_count: number;
  mz_model: MzModelMeta;
  one_over_k0_min: number;
  one_over_k0_max: number;
  ms2_frames_skipped: number;
}

export interface Meta {
  format_version: number;
  builder: string;
  source: { name: string; size_bytes: number };
  options: { min_intensity: number | null; ms_level: number };
  faithful: boolean;
  spectrum_mode: SpectrumMode;
  mz_min: number;
  mz_max: number;
  rt_min: number;
  rt_max: number;
  intensity_max: number;
  scan_count: number;
  point_count: number;
  grid_w: number;
  grid_h: number;
  leaf_max_points: number;
  gap_mz: number;
  /** D5: present on a checkpoint (provisional) file. */
  provisional?: { bytes_consumed: number; source_size_bytes: number };
  acquisition?: AcquisitionMeta;
  ms1_selection?: Ms1SelectionMeta;
  ms2?: Ms2Meta;
  storage?: StorageMeta;
  /** PLAN_MOBILITY 1.1: present only when the file carries MOBX/MOIM sections. */
  mobility?: MetaMobility;
}

export function decodeMeta(buf: ArrayBuffer): Meta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(buf));
  } catch (e) {
    throw new FormatError(`META: invalid JSON (${e})`);
  }
  const m = parsed as Meta;
  for (const k of [
    "format_version",
    "builder",
    "source",
    "options",
    "faithful",
    "spectrum_mode",
    "mz_min",
    "mz_max",
    "rt_min",
    "rt_max",
    "intensity_max",
    "scan_count",
    "point_count",
    "grid_w",
    "grid_h",
    "leaf_max_points",
    "gap_mz",
  ] as const) {
    if (m[k] === undefined) throw new FormatError(`META: missing field ${k}`);
  }
  if (m.mobility !== undefined) {
    const mob = m.mobility;
    if (typeof mob !== "object" || mob === null) {
      throw new FormatError("META: mobility must be an object");
    }
    if (typeof mob.source !== "string") {
      throw new FormatError("META: mobility.source must be a string");
    }
    for (const k of [
      "scan_count",
      "frame_count",
      "point_count",
      "one_over_k0_min",
      "one_over_k0_max",
      "ms2_frames_skipped",
    ] as const) {
      if (typeof mob[k] !== "number" || !Number.isFinite(mob[k])) {
        throw new FormatError(`META: mobility.${k} must be a finite number`);
      }
    }
    const mdl = mob.mz_model;
    if (
      typeof mdl !== "object" ||
      mdl === null ||
      mdl.kind !== "sqrt-linear" ||
      typeof mdl.intercept !== "number" ||
      !Number.isFinite(mdl.intercept) ||
      typeof mdl.slope !== "number" ||
      !Number.isFinite(mdl.slope)
    ) {
      throw new FormatError("META: mobility.mz_model must be a sqrt-linear model");
    }
  }
  return m;
}

function storagePct(rel: number): string {
  return String(Math.round(rel * 10000) / 100);
}

export function intensityStorageText(storage?: StorageMeta): string {
  if (!storage || storage.losstype === "none") return "exact";
  return `±${storagePct(storage.intensity_rel_error ?? 0.001)} % (${storage.losstype})`;
}

export function storageLine(storage?: StorageMeta): string {
  if (!storage) return "exact (no storage key: pre-v0.3 file)";
  if (storage.losstype === "none") return "intensities exact (none); m/z lossless; grids log16";
  return `intensities ±${storagePct(storage.intensity_rel_error ?? 0.001)} % (${storage.losstype}); m/z lossless; grids log16`;
}

export function metaText(m: Meta): string {
  const lines = [
    `source:   ${m.source.name} (${m.source.size_bytes} bytes)`,
    `builder:  ${m.builder}`,
    `faithful: ${m.faithful}`,
    `mode:     ${m.spectrum_mode}`,
    `m/z:      [${m.mz_min}, ${m.mz_max}]   RT: [${m.rt_min}, ${m.rt_max}]`,
    `max int:  ${m.intensity_max}`,
    `scans:    ${m.scan_count}`,
    `points:   ${m.point_count}`,
      `grid ${m.grid_w}x${m.grid_h}  leaf_max ${m.leaf_max_points}  gap_mz ${m.gap_mz}  ` +
      `min_intensity ${m.options.min_intensity}`,
    `storage:  ${storageLine(m.storage)}`,
  ];
  if (m.ms1_selection) {
    const s = m.ms1_selection;
    lines.push(`MS1 selection: kept ${s.kept}, skipped ${s.skipped} - ${s.key}`);
  }
  if (m.ms2) {
    const s = m.ms2;
    const peaks = s.peaks === "top" ? `top ${s.top_n}/${s.window_mz} m/z` : s.peaks;
    lines.push(
      `MS2: ${s.spectra} spectra (${s.acquisition}), peaks ${peaks}: ` +
        `${s.peaks_stored} of ${s.peaks_source} stored`,
    );
  }
  if (m.mobility) {
    const mob = m.mobility;
    lines.push(
      `mobility: ${mob.frame_count} frames × ${mob.scan_count} scans, ` +
        `1/K0 ${mob.one_over_k0_min.toFixed(4)}–${mob.one_over_k0_max.toFixed(4)}, ` +
        `${mob.point_count} points`,
    );
  }
  return lines.join("\n");
}
