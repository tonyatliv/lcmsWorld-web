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

test("smallValueDecimals: clamped to 1..8, non-numbers fall back", () => {
  for (const [stored, want] of [
    [0, 1],
    [12, 8],
    [3.5, 3.5],
    ["x", 3.5],
    [null, 3.5],
  ] as [unknown, number][]) {
    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ smallValueDecimals: stored }) });
    expect(loadSettings().smallValueDecimals).toBe(want);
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

test("render distance: automatic is short on touch screens (with a draw limit), medium elsewhere", async () => {
  const { renderDistanceOf, DEFAULT_SETTINGS: D } = await import("../src/ui/settings.ts");
  expect(D.renderDistance).toBe("auto");
  expect(renderDistanceOf("auto", true)).toEqual({ detail: 4, draw: 8 });
  expect(renderDistanceOf("auto", false)).toEqual({ detail: 6, draw: Infinity });
  expect(renderDistanceOf("full", true)).toEqual({ detail: Infinity, draw: Infinity });
});

test("resolution: automatic is at most 1 on touch screens and the screen's own elsewhere", async () => {
  const { resolutionOf, DEFAULT_SETTINGS: D } = await import("../src/ui/settings.ts");
  expect(D.resolution).toBe("auto");
  expect(resolutionOf("auto", true, 3)).toBe(1);
  expect(resolutionOf("auto", false, 2)).toBe(2);
  expect(resolutionOf("full", true, 3)).toBe(3);
  expect(resolutionOf("standard", false, 0.8)).toBe(0.8);
  expect(resolutionOf("low", false, 2)).toBe(0.6);
  expect(resolutionOf("full", false, 0)).toBe(1);
});

test("unknown render distance or resolution values fall back to automatic", () => {
  localStorage.setItem("lcmsworld.settings", JSON.stringify({ renderDistance: "huge", resolution: 7 }));
  const s = loadSettings();
  expect(s.renderDistance).toBe("auto");
  expect(s.resolution).toBe("auto");
});

test("mobility settings: defaults, round trip, frac clamping, and invalid fallbacks (PLAN_MOBILITY 3.3)", () => {
  const d = loadSettings();
  expect(d.mobilityView).toBe(true);
  expect(d.mobilitySide).toBe("right");
  expect(d.mobilityFrac).toBe(0.5);
  expect(d.mobilityFrames).toBe(1);
  expect(d.mobilityGroup).toBe(4);
  expect(d.mobilityPrefetch).toBe(true);

  saveSettings({
    ...DEFAULT_SETTINGS,
    mobilityView: false,
    mobilitySide: "bottom",
    mobilityFrac: 0.3,
    mobilityFrames: 5,
    mobilityGroup: 16,
    mobilityPrefetch: false,
  });
  const rt = loadSettings();
  expect(rt.mobilityView).toBe(false);
  expect(rt.mobilitySide).toBe("bottom");
  expect(rt.mobilityFrac).toBeCloseTo(0.3, 6);
  expect(rt.mobilityFrames).toBe(5);
  expect(rt.mobilityGroup).toBe(16);
  expect(rt.mobilityPrefetch).toBe(false);

  for (const [stored, want] of [
    [-1, 0.15],
    [0.05, 0.15],
    [0.15, 0.15],
    [0.62, 0.62],
    [0.85, 0.85],
    [0.99, 0.85],
    ["wide", 0.5],
    [null, 0.5],
  ] as [unknown, number][]) {
    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ mobilityFrac: stored }) });
    expect(loadSettings().mobilityFrac).toBeCloseTo(want, 6);
  }

  stubStorage({
    [SETTINGS_KEY]: JSON.stringify({
      mobilityView: "yes",
      mobilitySide: "diagonal",
      mobilityFrames: 7,
      mobilityGroup: 3,
      mobilityPrefetch: 1,
    }),
  });
  const bad = loadSettings();
  expect(bad.mobilityView).toBe(true);
  expect(bad.mobilitySide).toBe("right");
  expect(bad.mobilityFrames).toBe(1);
  expect(bad.mobilityGroup).toBe(4);
  expect(bad.mobilityPrefetch).toBe(true);
});
