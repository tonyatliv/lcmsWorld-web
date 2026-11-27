import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  findPlugin,
  mergeAccept,
  parseManifest,
  type PluginEntry,
} from "../src/plugins/manifest.ts";

const MANIFEST_URL = "http://localhost:5173/plugins/manifest.json";
const ORIGIN = "http://localhost:5173";

function entry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "p1",
    name: "Plugin One",
    extensions: [".xyz"],
    module: "p1/plugin.js",
    about: "Plugin One turns .xyz into scans",
    ...over,
  };
}

describe("manifest validation", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("good manifest with one entry, module resolved against the manifest", () => {
    const out = parseManifest({ v: 1, plugins: [entry()] }, MANIFEST_URL, ORIGIN);
    expect(out).toHaveLength(1);
    const p: PluginEntry = out[0];
    expect(p.id).toBe("p1");
    expect(p.module).toBe("http://localhost:5173/plugins/p1/plugin.js");
    expect(p.extensions).toEqual([".xyz"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("an optional unlock word (lowercase letters) is kept; anything else rejects the entry", () => {
    const ok = parseManifest({ v: 1, plugins: [entry({ unlock: "secret" })] }, MANIFEST_URL, ORIGIN);
    expect(ok[0].unlock).toBe("secret");
    expect(parseManifest({ v: 1, plugins: [entry()] }, MANIFEST_URL, ORIGIN)[0].unlock).toBeUndefined();
    for (const bad of ["", "ab", "Secret", "with space", 7]) {
      expect(parseManifest({ v: 1, plugins: [entry({ unlock: bad })] }, MANIFEST_URL, ORIGIN)).toHaveLength(0);
    }
    expect(warn).toHaveBeenCalled();
  });

  it("notice.url resolved against the manifest", () => {
    const out = parseManifest(
      { v: 1, plugins: [entry({ notice: { title: "T", text: "X", url: "p1/LICENSE.txt" } })] },
      MANIFEST_URL,
      ORIGIN,
    );
    expect(out[0].notice?.url).toBe("http://localhost:5173/plugins/p1/LICENSE.txt");
  });

  it("unknown key in an entry rejects that entry (with a warning)", () => {
    const out = parseManifest({ v: 1, plugins: [entry({ extra: 1 })] }, MANIFEST_URL, ORIGIN);
    expect(out).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("wrong v rejects the whole manifest (with a warning)", () => {
    const out = parseManifest({ v: 2, plugins: [entry()] }, MANIFEST_URL, ORIGIN);
    expect(out).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("missing v rejects the whole manifest (with a warning)", () => {
    const out = parseManifest({ plugins: [entry()] }, MANIFEST_URL, ORIGIN);
    expect(out).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("cross-origin module URL rejects that entry", () => {
    const out = parseManifest(
      { v: 1, plugins: [entry({ module: "http://evil.example/p.js" })] },
      MANIFEST_URL,
      ORIGIN,
    );
    expect(out).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("bad extension (no leading dot) rejects that entry", () => {
    const out = parseManifest(
      { v: 1, plugins: [entry({ extensions: ["xyz"] })] },
      MANIFEST_URL,
      ORIGIN,
    );
    expect(out).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("one bad entry does not drop the good ones", () => {
    const out = parseManifest(
      { v: 1, plugins: [entry({ id: "ok", extensions: [".ok"] }), entry({ id: "bad", extra: 1 })] },
      MANIFEST_URL,
      ORIGIN,
    );
    expect(out.map((p) => p.id)).toEqual(["ok"]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("accept-list merge and routing", () => {
  it("merges plugin extensions, lowercased and de-duplicated", () => {
    const base = ".lcms,.mzML,.xml";
    const plugins: PluginEntry[] = [
      { id: "a", name: "A", extensions: [".xyz"], module: "m", about: "" },
      { id: "b", name: "B", extensions: [".XYZ", ".abc"], module: "m", about: "" },
    ];
    expect(mergeAccept(base, plugins)).toBe(".lcms,.mzML,.xml,.xyz,.abc");
  });

  it("findPlugin matches by extension, case-insensitively", () => {
    const plugins: PluginEntry[] = [
      { id: "a", name: "A", extensions: [".xyz"], module: "m", about: "" },
    ];
    expect(findPlugin("run.XYZ", plugins)?.id).toBe("a");
    expect(findPlugin("run.lcms", plugins)).toBeNull();
  });
});
