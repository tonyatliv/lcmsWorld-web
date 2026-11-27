import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginEntry } from "../src/plugins/manifest.ts";

function entry(id: string): PluginEntry {
  return { id, name: id, extensions: [`.${id}`], module: `http://x/${id}.js`, about: id };
}

// a fresh module (and session map) plus an in-memory localStorage per test
async function load(store: Map<string, string> | null) {
  vi.resetModules();
  vi.stubGlobal(
    "localStorage",
    store
      ? {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => void store.set(k, v),
          removeItem: (k: string) => void store.delete(k),
        }
      : {
          getItem: () => {
            throw new Error("blocked");
          },
          setItem: () => {
            throw new Error("blocked");
          },
          removeItem: () => {
            throw new Error("blocked");
          },
        },
  );
  return import("../src/plugins/enabled.ts");
}

describe("plugin on/off switch", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("an installed plugin is on by default", async () => {
    const m = await load(new Map());
    expect(m.pluginEnabled("a")).toBe(true);
    expect(m.enabledPlugins([entry("a"), entry("b")]).map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("switching off is remembered across page loads, switching on clears it", async () => {
    const store = new Map<string, string>();
    let m = await load(store);
    m.setPluginEnabled("a", false);
    expect(store.get("lcms.plugin.a.enabled")).toBe("0");
    m = await load(store); // next page load
    expect(m.pluginEnabled("a")).toBe(false);
    expect(m.enabledPlugins([entry("a"), entry("b")]).map((p) => p.id)).toEqual(["b"]);
    m.setPluginEnabled("a", true);
    expect(store.has("lcms.plugin.a.enabled")).toBe(false);
    expect(m.pluginEnabled("a")).toBe(true);
  });

  it("without storage: on by default, and a switch still holds for this page", async () => {
    const m = await load(null);
    expect(m.pluginEnabled("a")).toBe(true);
    m.setPluginEnabled("a", false);
    expect(m.pluginEnabled("a")).toBe(false);
  });
});
