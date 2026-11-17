import { describe, expect, it } from "vitest";
import {
  ANNOTATION_EXTS,
  allCompanions,
  companionNames,
  companionRoots,
  companionStoreName,
  companionUrls,
  looksLikeHtml,
  pickCompanion,
} from "../src/annotations/companion.ts";

describe("companion annotation files (PLAN_ANNOTATIONS2 N6)", () => {
  it("roots: with and without the source extension", () => {
    expect(companionRoots("run1.lcms")).toEqual(["run1"]);
    expect(companionRoots("run1.mzML.lcms")).toEqual(["run1.mzML", "run1"]);
    expect(companionRoots("Run1.RAW.LCMS")).toEqual(["Run1.RAW", "Run1"]);
    expect(companionRoots("run1.mzML.gz.lcms")).toEqual(["run1.mzML.gz", "run1"]);
    expect(companionRoots("run1.mzML")).toEqual([]);
    expect(companionRoots(".lcms")).toEqual([]);
  });

  it("names: every extension for the first root, then the second", () => {
    const n = companionNames("a.raw.lcms");
    expect(n.length).toBe(2 * ANNOTATION_EXTS.length);
    expect(n[0]).toBe("a.raw.mzid");
    expect(n[ANNOTATION_EXTS.length]).toBe("a.mzid");
    expect(n).toContain("a.csv");
  });

  it("urls: plain path, query kept, encoded names", () => {
    const u = companionUrls("https://h/demo/My%20run.lcms?v=2");
    expect(u[0]).toEqual({ name: "My run.mzid", url: "https://h/demo/My%20run.mzid?v=2" });
    expect(u.map((x) => x.name)).toContain("My run.csv");
    expect(companionUrls("https://h/demo/x.mzML")).toEqual([]);
    expect(companionUrls("not a url")).toEqual([]);
  });

  it("urls: the api.php read form swaps the file parameter", () => {
    const u = companionUrls("https://h/lcms/api.php?action=read&file=run1.mzML.lcms");
    expect(u[0].name).toBe("run1.mzML.mzid");
    expect(new URL(u[0].url).searchParams.get("file")).toBe("run1.mzML.mzid");
    expect(new URL(u[0].url).searchParams.get("action")).toBe("read");
    expect(u[u.length - 1].name).toBe("run1.csv.gz");
  });

  it("pick: first candidate present, case-insensitive, spelled as stored", () => {
    expect(pickCompanion("run1.mzML.lcms", ["other.csv", "RUN1.CSV", "run1.mzid"])).toBe("run1.mzid");
    expect(pickCompanion("run1.lcms", ["RUN1.CSV"])).toBe("RUN1.CSV");
    expect(pickCompanion("run1.lcms", ["run1.lcms", "run10.csv"])).toBeNull();
    expect(allCompanions("run1.mzML.lcms", ["run1.csv", "run1.mzML.mzid", "run1.lcms", "x.csv"])).toEqual(["run1.csv", "run1.mzML.mzid"]);
  });

  it("store name: own extension, else from the format", () => {
    expect(companionStoreName("run1.mzML.lcms", "hits.mzid.gz", "mzid")).toBe("run1.mzML.mzid.gz");
    expect(companionStoreName("run1.lcms", "peptides.CSV", "csv")).toBe("run1.csv");
    expect(companionStoreName("run1.lcms", "results.txt", "tsv")).toBe("run1.tsv");
    expect(companionStoreName("run1.lcms", "results.xml", "mzid")).toBe("run1.mzid");
    expect(companionStoreName("run1.mzML", "a.csv", "csv")).toBeNull();
  });

  it("recognises an HTML page", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(looksLikeHtml(enc("\n  <!DOCTYPE html><html>"))).toBe(true);
    expect(looksLikeHtml(enc("<html><body>404"))).toBe(true);
    expect(looksLikeHtml(enc("peptide,m/z,rt\n"))).toBe(false);
    expect(looksLikeHtml(enc('<?xml version="1.0"?><MzIdentML>'))).toBe(false);
  });
});
