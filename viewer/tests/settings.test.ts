import { beforeEach, expect, test, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  loadSettings,
  saveSettings,
  settings,
  subscribe,
} from "../src/ui/settings";

/** Minimal localStorage stub (vitest runs in node, no DOM). */
function stubStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  });
  return map;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  stubStorage();
});

test("defaults when nothing is stored", () => {
  const s = loadSettings();
  expect(s).toEqual(DEFAULT_SETTINGS);
  expect(s.wireframe).toBe(true);
  expect(s.showSmallValues).toBe(false);
  expect(s.background).toBe("#e6e7e9");
  expect(s.showAnnotations).toBe(true);
  expect(s.annotationLabels).toBe(50);
  expect(s.mergeIdents).toBe(false);
  expect(s.autoAnnotations).toBe(true);
});

test("round trip: saved values are read back", () => {
  saveSettings({
    ...DEFAULT_SETTINGS,
    showGridLines: false,
    wireframe: false,
    background: "#14161a",
    showAnnotations: false,
    annotationLabels: 120,
    mergeIdents: true,
    autoAnnotations: false,
  });
  const s = loadSettings();
  expect(s.showGridLines).toBe(false);
  expect(s.wireframe).toBe(false);
  expect(s.background).toBe("#14161a");
  expect(s.showAnnotations).toBe(false);
  expect(s.annotationLabels).toBe(120);
  expect(s.mergeIdents).toBe(true);
  expect(s.autoAnnotations).toBe(false);
  expect(s.showInfoPanel).toBe(true); // untouched default survives
});

test("annotationLabels: clamped, rounded, non-numbers fall back", () => {
  for (const [stored, want] of [
    [-5, 0],
    [5000, 1000],
    [1000, 1000],
    ["x", 50],
    [null, 50],
    [40.4, 40],
    [17.6, 18],
  ] as [unknown, number][]) {
    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ annotationLabels: stored }) });
    expect(loadSettings().annotationLabels).toBe(want);
  }
});

test("corrupt stored value falls back to defaults", () => {
  for (const bad of ["not json at all", "null", '"a string"', "[1,2]"]) {
    stubStorage({ [SETTINGS_KEY]: bad });
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  }
});

test("corrupt individual fields fall back per key, good fields survive", () => {
  stubStorage({
    [SETTINGS_KEY]: JSON.stringify({
      showGridLines: "no", // wrong type -> default
      background: "red", // invalid colour -> default
      wireframe: false, // valid
      extraJunk: 7, // unknown key ignored
    }),
  });
  const s = loadSettings();
  expect(s.showGridLines).toBe(true); // default restored
  expect(s.background).toBe("#e6e7e9"); // default restored
  expect(s.wireframe).toBe(false); // kept
  expect((s as unknown as Record<string, unknown>).extraJunk).toBeUndefined();
});

test("subscribe fires on save and can be unsubscribed", () => {
  loadSettings();
  let calls = 0;
  const off = subscribe(() => calls++);
  saveSettings({ ...DEFAULT_SETTINGS, showOrientation: false });
  expect(calls).toBe(1);
  expect(settings().showOrientation).toBe(false);
  off();
  saveSettings({ ...DEFAULT_SETTINGS });
  expect(calls).toBe(1);
});
