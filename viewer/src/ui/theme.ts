/**
 * F2: background-colour theme maths (D4). The stage derives text/tick colour
 * from the chosen background's luminance; the ground fill is the background
 * shifted 6 % toward mid-grey; the ground outline is the text colour at 50 %.
 */

import { settings } from "./settings.ts";

export type Rgb = [number, number, number];

/** MS2 view 1.4: the selection highlight, saturated orange, reads on both themes. */
export const HIGHLIGHT = "#e8590c";

export function parseHex(hex: string): Rgb {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) return [0xe6, 0xe7, 0xe9];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex(c: Rgb): string {
  return "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

/** WCAG-ish relative luminance, 0..1. */
export function luminance(c: Rgb): number {
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
}

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

/** Dark ink on pale backgrounds, light ink on dark ones. */
export function inkColor(bgHex: string): string {
  return luminance(parseHex(bgHex)) > 0.55 ? "#22262b" : "#d5dbe2";
}

export function groundOutlineColor(bgHex: string): Rgb {
  return mix(parseHex(bgHex), parseHex(inkColor(bgHex)), 0.5);
}

/** Push the current settings onto the CSS custom properties. */
export function applyTheme(): void {
  const root = document.documentElement;
  root.style.setProperty("--bg", settings().background);
  root.style.setProperty("--ink", inkColor(settings().background));
}
