/**
 * Shared number formatting (F1/R2): one convention everywhere.
 * Times are ABSOLUTE retention time (seconds in the file, B3).
 */

/** m/z with 5 decimals. */
export function fmtMz(x: number): string {
  return x.toFixed(5);
}

/** Retention time in minutes, 3 decimals, from seconds. */
export function fmtRtMin(seconds: number): string {
  return (seconds / 60).toFixed(3);
}

/** Retention time in seconds, 2 decimals. */
export function fmtRtSec(seconds: number): string {
  return seconds.toFixed(2);
}

/** Intensity in scientific notation (4 decimals). */
export function fmtIntensity(x: number): string {
  return x.toExponential(4);
}
