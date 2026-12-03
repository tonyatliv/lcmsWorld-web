// PLAN_EMBED E2: the protocol core (validation and exactly-one-reply dispatch),
// driven through a fake transport — no DOM, no page (3.4: "so Vitest can drive the
// protocol through a fake").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OK,
  checkFields,
  checkMessage,
  makeProtocol,
  type Executor,
  type HostType,
} from "../src/embed/protocol.ts";

interface Sent {
  [k: string]: unknown;
}

function fake(exec: Partial<Record<HostType, Executor>> = {}) {
  const sent: Sent[] = [];
  const proto = makeProtocol((m) => sent.push(m), exec);
  return { sent, proto };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

describe("checkMessage", () => {
  it("accepts a well-formed message with an id", () => {
    expect(checkMessage({ v: 1, type: "reset", id: "a" })).toBeNull();
  });
  it("rejects non-objects and wrong versions, naming v", () => {
    expect(checkMessage(null)).toContain("object");
    expect(checkMessage("hi")).toContain("object");
    expect(checkMessage([1, 2])).toContain("object");
    expect(checkMessage({ type: "reset" })).toContain("v");
    expect(checkMessage({ v: 2, type: "reset" })).toContain("v");
  });
  it("rejects unknown and missing types", () => {
    expect(checkMessage({ v: 1 })).toContain("type");
    expect(checkMessage({ v: 1, type: "fly" })).toContain("fly");
  });
  it("rejects a non-string id", () => {
    expect(checkMessage({ v: 1, type: "reset", id: 5 })).toContain("id");
  });
  it("names the bad field of each message type", () => {
    expect(checkMessage({ v: 1, type: "open", label: "x" })).toContain("url");
    expect(checkMessage({ v: 1, type: "open", url: "/a.lcms" })).toContain("label");
    expect(checkMessage({ v: 1, type: "goto", rt: 1 })).toContain("mz");
    expect(checkMessage({ v: 1, type: "goto", mz: 1, rt: -1 })).toBeNull();
    expect(checkMessage({ v: 1, type: "goto", mz: 1, rt: 1, mzSpan: -2 })).toContain("mzSpan");
    expect(checkMessage({ v: 1, type: "region", mzMin: 2, mzMax: 1, rtMin: 0, rtMax: 1 })).toContain("mzMin");
    expect(checkMessage({ v: 1, type: "select", annId: "" })).toContain("annId");
    expect(checkMessage({ v: 1, type: "selectSpectrum", row: 1, nativeId: "x" })).toContain("row");
    expect(checkMessage({ v: 1, type: "selectSpectrum" })).toContain("row");
    expect(checkMessage({ v: 1, type: "show", annIds: "a" })).toContain("annIds");
    expect(checkMessage({ v: 1, type: "annotations", items: {} })).toContain("items");
    expect(checkMessage({ v: 1, type: "annotations", items: [], tolerance: { unit: "ns", value: 1 } })).toContain(
      "tolerance",
    );
    expect(checkMessage({ v: 1, type: "config", menus: "all" })).toContain("menus");
    expect(checkMessage({ v: 1, type: "config", infoPanel: "yes" })).toContain("infoPanel");
    expect(checkMessage({ v: 1, type: "settings", wireframe: true })).toContain("wireframe"); // not on the list
    expect(checkMessage({ v: 1, type: "settings", background: "red" })).toContain("background");
    expect(checkMessage({ v: 1, type: "settings", background: "#0a0b0c", annotationLabels: 20 })).toBeNull();
  });
  it("accepts the empty-payload types", () => {
    for (const t of ["close", "reset", "getView"]) expect(checkFields(t as never, {})).toBeNull();
  });
});

describe("makeProtocol", () => {
  it("replies once to a good request, merging the executor extras", async () => {
    const { sent, proto } = fake({ getView: () => ({ ok: true, extra: { view: { pose: null } } }) });
    proto.handle({ v: 1, type: "getView", id: "a" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([{ v: 1, type: "reply", re: "a", ok: true, view: { pose: null } }]);
  });
  it("names the field and replies once when the message is bad", async () => {
    const { sent, proto } = fake({ open: () => OK });
    proto.handle({ v: 1, type: "open", id: "b", label: "x" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ type: "reply", re: "b", ok: false });
    expect(String(sent[0].error)).toContain("url");
  });
  it("replies to a wrong-v message that carries an id", async () => {
    const { sent, proto } = fake();
    proto.handle({ v: 2, type: "getView", id: "c" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent[0]).toMatchObject({ re: "c", ok: false });
    expect(String(sent[0].error)).toContain("v");
  });
  it("warns and answers nothing when the message has no id", () => {
    const { sent, proto } = fake();
    proto.handle({ v: 1, type: "open", url: 4 });
    expect(sent).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
  it("answers an unknown executor type as unsupported", async () => {
    const { sent, proto } = fake({});
    proto.handle({ v: 1, type: "goto", mz: 1, rt: 1, id: "d" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent[0]).toMatchObject({ re: "d", ok: false });
    expect(String(sent[0].error)).toContain("goto");
    expect(String(sent[0].error)).toContain("not supported");
  });
  it("turns a throwing or rejecting executor into one error reply", async () => {
    const { sent, proto } = fake({
      reset: () => {
        throw new Error("no file");
      },
      close: async () => {
        throw new Error("async boom");
      },
    });
    proto.handle({ v: 1, type: "reset", id: "e" });
    proto.handle({ v: 1, type: "close", id: "f" });
    await new Promise((r) => setTimeout(r, 0));
    const replies = sent.filter((s) => s.type === "reply");
    expect(replies.length).toBe(2);
    expect(replies).toEqual([
      { v: 1, type: "reply", re: "e", ok: false, error: "no file" },
      { v: 1, type: "reply", re: "f", ok: false, error: "async boom" },
    ]);
  });
  it("sends no reply at all to a message without an id, even on success", async () => {
    const { sent, proto } = fake({ reset: () => OK });
    proto.handle({ v: 1, type: "reset" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([]);
  });
  it("drops a message whose id is not a string with a warning", () => {
    const { sent, proto } = fake({ reset: () => OK });
    proto.handle({ v: 1, type: "reset", id: 7 });
    expect(sent).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("id");
  });
});
