import { describe, expect, it } from "vitest";
import {
  addOffsets,
  CameraLink,
  fromShared,
  offsetIsZero,
  poseDelta,
  samePose,
  toShared,
  wrapAz,
  wrapPi,
  zeroOffset,
  type LinkAccessors,
  type LinkChannel,
  type Offset,
  type Pose,
} from "../src/camera/link.ts";

// ---------- pure pose/offset maths (1.2) ----------

describe("pose/offset maths", () => {
  const pose = (): Pose => ({ mz: 400, rt: 10, az: 0.2, el: 0.7, dMz: 3.3 });
  const off = (): Offset => ({ mz: 120.5, rt: -7.25, az: 5.9, el: -0.3, logD: 0.7 });

  it("toShared(fromShared(p, o), o) round-trips (az wrap, logD)", () => {
    const p = pose();
    const o = off();
    const back = toShared(fromShared(p, o), o);
    expect(back.mz).toBeCloseTo(p.mz, 9);
    expect(back.rt).toBeCloseTo(p.rt, 9);
    expect(back.az).toBeCloseTo(p.az, 9);
    expect(back.el).toBeCloseTo(p.el, 9);
    expect(back.dMz).toBeCloseTo(p.dMz, 9);
  });

  it("shared az stays in [0, 2pi)", () => {
    const s = toShared(pose(), off());
    expect(s.az).toBeGreaterThanOrEqual(0);
    expect(s.az).toBeLessThan(2 * Math.PI);
    const l = fromShared(pose(), off());
    expect(l.az).toBeGreaterThanOrEqual(0);
    expect(l.az).toBeLessThan(2 * Math.PI);
  });

  it("az differences wrap to (-pi, pi]", () => {
    const a: Pose = { ...pose(), az: 0.1 };
    const b: Pose = { ...pose(), az: 6.0 }; // 6.0 is just under 2pi
    const d = poseDelta(a, b);
    expect(d.az).toBeGreaterThan(-Math.PI);
    expect(d.az).toBeLessThanOrEqual(Math.PI);
    expect(d.az).toBeCloseTo(0.1 - 6.0 + 2 * Math.PI, 12);
    expect(wrapPi(Math.PI)).toBe(Math.PI);
    expect(wrapPi(-Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAz(-0.5)).toBeCloseTo(2 * Math.PI - 0.5, 12);
  });

  it("dMz offset is the log ratio, and offsets add", () => {
    const a: Pose = { ...pose(), dMz: 5 };
    const b: Pose = { ...pose(), dMz: 2 };
    const d = poseDelta(a, b);
    expect(Math.exp(d.logD)).toBeCloseTo(5 / 2, 12);
    const o = addOffsets(zeroOffset(), d);
    expect(toShared(a, o).dMz).toBeCloseTo(b.dMz, 12);
  });

  it("samePose is exact on all five numbers", () => {
    const p = pose();
    expect(samePose(p, { ...p })).toBe(true);
    expect(samePose(p, { ...p, dMz: p.dMz * (1 + 1e-15) })).toBe(false);
  });
});

// ---------- the link over a fake in-memory bus ----------

interface FakeWindow {
  link: CameraLink;
  st: Pose;
  hasFile: boolean;
}

class FakeBus {
  messages: unknown[] = [];
  private chans: LinkChannel[] = [];
  add(): LinkChannel {
    const ch: LinkChannel = {
      postMessage: (m) => {
        this.messages.push(m);
        // a channel never delivers a window its own messages (1.5)
        for (const c of this.chans) if (c !== ch) c.onmessage?.({ data: m });
      },
      onmessage: null,
    };
    this.chans.push(ch);
    return ch;
  }
  /** deliver straight to one window, as a foreign window's message would */
  deliver(index: number, m: unknown): void {
    this.chans[index].onmessage?.({ data: m });
  }
  poseCount(): number {
    return this.messages.filter((m) => (m as { t?: string }).t === "pose").length;
  }
}

/** fake state mirroring main.ts: target clamps to meta, az wraps, and dMz
 * round-trips through a distance with rounding (K is not a power of two) */
function makeWindow(
  bus: FakeBus,
  meta = { mzMin: 0, mzMax: 1000, rtMin: 0, rtMax: 60 },
  st?: Partial<Pose>,
): FakeWindow {
  const win: FakeWindow = { st: { mz: 500, rt: 30, az: 0.175, el: 0.7, dMz: 3, ...st }, hasFile: true, link: null as unknown as CameraLink };
  const ax: LinkAccessors = {
    currentPose: () => (win.hasFile ? { ...win.st } : null),
    applyPose: (p) => {
      win.st.mz = Math.min(Math.max(p.mz, meta.mzMin), meta.mzMax);
      win.st.rt = Math.min(Math.max(p.rt, meta.rtMin), meta.rtMax);
      win.st.az = wrapAz(p.az);
      win.st.el = Math.min(Math.max(p.el, 0.0349), 1.5533);
      const K = 0.35711; // kx * sx: makes the distance round trip lose bits, like the real viewer
      const d = Math.min(Math.max(p.dMz * K, 0.001), 100);
      win.st.dMz = d / K;
    },
  };
  win.link = new CameraLink(bus.add(), ax);
  return win;
}

describe("CameraLink over a fake bus", () => {
  it("lock in A locks B and C with zero offsets and A's pose", () => {
    const bus = new FakeBus();
    const a = makeWindow(bus, undefined, { mz: 350, rt: 12 });
    const b = makeWindow(bus);
    const c = makeWindow(bus);
    a.link.setLinked(true);
    expect(b.link.locked).toBe(true);
    expect(c.link.locked).toBe(true);
    expect(offsetIsZero(b.link.offset)).toBe(true);
    expect(offsetIsZero(c.link.offset)).toBe(true);
    expect(b.st.mz).toBe(350);
    expect(b.st.rt).toBe(12);
    expect(c.st.mz).toBe(350);
    expect(c.st.dMz).toBeCloseTo(3, 9);
    expect(a.link.locked).toBe(true);
    expect(offsetIsZero(a.link.offset)).toBe(true);
  });

  it("move A: B and C apply it; B's next frame posts nothing (no echo), clamping and dMz rounding included", () => {
    const bus = new FakeBus();
    const a = makeWindow(bus);
    const b = makeWindow(bus, { mzMin: 0, mzMax: 400, rtMin: 0, rtMax: 60 }); // B clamps mz
    const c = makeWindow(bus);
    a.link.setLinked(true);
    a.st.mz = 900; // beyond B's m/z maximum
    a.st.dMz = 2 * Math.SQRT2; // dMz that does not round-trip the distance exactly
    a.link.frame();
    expect(bus.poseCount()).toBe(1);
    expect(b.st.mz).toBe(400); // clamped
    expect(c.st.mz).toBe(900);
    expect(c.st.dMz).not.toBe(2 * Math.SQRT2); // it did round-trip with rounding
    // a pose received on B is applied on receipt, so B's own frame must post nothing
    b.link.frame();
    c.link.frame();
    a.link.frame();
    expect(bus.poseCount()).toBe(1);
    // and B keeps clamping without echoing over several frames
    b.link.frame();
    expect(bus.poseCount()).toBe(1);
  });

  it("Alt move in B: offset changes, nothing posted; then a move in A lands at A + offset", () => {
    const bus = new FakeBus();
    const a = makeWindow(bus);
    const b = makeWindow(bus);
    a.link.setLinked(true);
    b.link.localOnly = true; // set by the Alt listeners (1.4)
    b.st.rt = 40; // 10 minutes later than the shared view
    b.link.frame();
    expect(bus.poseCount()).toBe(0); // Alt moves never post
    expect(b.link.offset.rt).toBeCloseTo(10, 9);
    // the move settled (pose unchanged, pointer up): localOnly clears
    b.link.pointerHeld = false;
    b.link.frame();
    expect(b.link.localOnly).toBe(false);
    // a normal move in A: B follows to A + offset
    a.st.rt = 10;
    a.link.frame();
    expect(b.st.rt).toBeCloseTo(20, 9);
    expect(b.link.offset.rt).toBeCloseTo(10, 9); // the offset is kept
  });

  it("hello from a new D while A and B are locked: D joins with the shared pose; A/B offsets untouched", () => {
    const bus = new FakeBus();
    const a = makeWindow(bus, undefined, { mz: 300 });
    const b = makeWindow(bus, undefined, { mz: 300 });
    a.link.setLinked(true);
    // an Alt move in B gives it an offset
    b.link.localOnly = true;
    b.st.rt = 45;
    b.link.frame();
    const offsetBefore = { ...b.link.offset };
    const d = makeWindow(bus, undefined, { mz: 10, rt: 59 }); // D had its own view
    expect(d.link.locked).toBe(true);
    expect(d.st.mz).toBe(300); // A's shared pose (A replies to hello first)
    expect(d.st.rt).toBe(30);
    expect(offsetIsZero(d.link.offset)).toBe(true);
    expect(b.link.offset).toEqual(offsetBefore);
    expect(offsetIsZero(a.link.offset)).toBe(true);
  });

  it("unlock from C: all unlock with zero offsets; later moves post nothing", () => {
    const bus = new FakeBus();
    const a = makeWindow(bus);
    const b = makeWindow(bus);
    const c = makeWindow(bus);
    a.link.setLinked(true);
    c.link.localOnly = true;
    c.st.mz = 100;
    c.link.frame();
    expect(offsetIsZero(c.link.offset)).toBe(false);
    c.link.setLinked(false);
    for (const w of [a, b, c]) {
      expect(w.link.locked).toBe(false);
      expect(offsetIsZero(w.link.offset)).toBe(true);
    }
    a.st.mz = 200;
    a.link.frame();
    b.link.frame();
    expect(bus.poseCount()).toBe(0);
    expect(b.st.mz).not.toBe(200);
  });

  it("a pose received with no file open is applied when a file opens", () => {
    const bus = new FakeBus();
    const a = makeWindow(bus, undefined, { mz: 250, rt: 5, dMz: 2 });
    const e = makeWindow(bus, undefined, { mz: 999, rt: 55 });
    e.hasFile = false; // open D before any file is loaded
    a.link.setLinked(true); // locks E (its pose cannot apply yet)
    expect(e.hasFile).toBe(false);
    // A moves while E still has no file
    a.st.mz = 400;
    a.link.frame();
    e.hasFile = true; // showFile has installed the file
    e.link.fileOpened(); // the end of showFile
    expect(e.st.mz).toBe(400);
    expect(e.st.rt).toBe(5);
    expect(offsetIsZero(e.link.offset)).toBe(true);
    expect(e.link.lastPose).not.toBeNull();
  });

  it("opening a file while linked with no shared pose seen posts this window's pose", () => {
    const bus = new FakeBus();
    const e = makeWindow(bus, undefined, { mz: 7, rt: 7 });
    e.hasFile = false;
    e.link.setLinked(true); // ticked with no file open: links without a pose (no other window)
    expect(bus.messages.filter((m) => (m as { t?: string }).t === "lock").length).toBe(1);
    e.hasFile = true;
    e.link.fileOpened(); // end of showFile: no shared pose seen, so post our own
    expect(bus.poseCount()).toBe(1);
    const msg = bus.messages.find((m) => (m as { t?: string }).t === "pose") as { v: number; t: string; pose: Pose };
    expect(msg.v).toBe(1);
    expect(msg.pose).toEqual({ mz: 7, rt: 7, az: 0.175, el: 0.7, dMz: 3 });
    expect(e.link.lastPose).not.toBeNull();
  });

  it("invalid messages are ignored", () => {
    const bus = new FakeBus();
    const a = makeWindow(bus);
    const b = makeWindow(bus);
    a.link.setLinked(true);
    const before = { ...b.st };
    const deliver = (m: unknown): void => bus.deliver(1, m);
    deliver({ t: "pose", pose: { mz: 1, rt: 1, az: 0, el: 0, dMz: 1 } }); // no v
    deliver({ v: 2, t: "pose", pose: { mz: 1, rt: 1, az: 0, el: 0, dMz: 1 } }); // wrong version
    deliver({ v: 1, t: "pose", pose: { mz: NaN, rt: 1, az: 0, el: 0, dMz: 1 } }); // NaN
    deliver({ v: 1, t: "pose", pose: { mz: 1, rt: 1, az: 0, el: 0 } }); // dMz missing
    deliver({ v: 1, t: "lock", on: true, pose: { mz: Infinity, rt: 1, az: 0, el: 0, dMz: 1 } }); // not finite
    deliver("not an object");
    expect(b.st).toEqual(before);
  });
});
