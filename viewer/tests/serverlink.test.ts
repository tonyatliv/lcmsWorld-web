import { describe, expect, it } from "vitest";

import { nameOk, parseServerConfig, serverReadUrl } from "../src/server/link.ts";

describe("parseServerConfig", () => {
  it("accepts the shipped shape", () => {
    const cfg = parseServerConfig('{"api":"api.php","data":"data/","useApiRead":false}');
    expect(cfg).toEqual({ api: "api.php", data: "data/", useApiRead: false });
  });
  it("rejects junk", () => {
    expect(parseServerConfig("not json")).toBeNull();
    expect(parseServerConfig("[1,2]")).toBeNull();
    expect(parseServerConfig('{"api":1,"data":"x"}')).toBeNull();
  });
});

describe("nameOk (PLAN_SERVER 1.6)", () => {
  it("accepts plain names", () => {
    expect(nameOk("x.lcms")).toBe(true);
    expect(nameOk("run-1_2.mzML.lcms")).toBe(true);
  });
  it("rejects path tricks and other characters", () => {
    expect(nameOk("")).toBe(false);
    expect(nameOk("..")).toBe(false);
    expect(nameOk("a/../b")).toBe(false);
    expect(nameOk("/abs")).toBe(false);
    expect(nameOk("-lead")).toBe(false);
    expect(nameOk("a b")).toBe(false);
    expect(nameOk("a/../b.lcms")).toBe(false);
  });
});

describe("serverReadUrl", () => {
  const page = "https://example.org/app/index.html";
  const cfgPlain = { api: "api.php", data: "data/", useApiRead: false };
  const cfgApi = { api: "api.php", data: "data/", useApiRead: true };

  it("useApiRead false: data directory", () => {
    expect(serverReadUrl(cfgPlain, page, "My-run.lcms")).toBe("https://example.org/app/data/My-run.lcms");
  });
  it("useApiRead true: api.php?action=read&file=NAME", () => {
    expect(serverReadUrl(cfgApi, page, "run-1.lcms")).toBe(
      "https://example.org/app/api.php?action=read&file=run-1.lcms",
    );
  });
  it("bad names give null", () => {
    expect(serverReadUrl(cfgPlain, page, "../secret")).toBeNull();
    expect(serverReadUrl(cfgApi, page, "")).toBeNull();
    expect(serverReadUrl(cfgApi, page, "my run.lcms")).toBeNull(); // spaces fail 1.6
  });
  it("data without a trailing slash still works", () => {
    expect(serverReadUrl({ ...cfgPlain, data: "data" }, page, "x.lcms")).toBe(
      "https://example.org/app/data/x.lcms",
    );
  });
});
