/**
 * PLAN_CAMERA: linked cameras across viewer windows.
 *
 * All pose/offset arithmetic is in the pure functions here (no DOM); the
 * CameraLink class talks to the window only through a channel-like object and
 * accessors, so Vitest can connect instances through a fake in-memory bus.
 */

export const CAMERA_CHANNEL_NAME = "lcmsworld-camera-v1";

/** Camera position in data units (PLAN_CAMERA 1.2). */
export interface Pose {
  mz: number;
  rt: number;
  az: number;
  el: number;
  /** camera distance expressed in m/z units: distance / (kx * sx) */
  dMz: number;
}

/** This window's difference from the shared view, zero by default (1.2). */
export interface Offset {
  mz: number;
  rt: number;
  az: number;
  el: number;
  logD: number;
}

/** BroadcastChannel, or a fake bus for tests. */
export interface LinkChannel {
  postMessage(msg: unknown): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export interface LinkAccessors {
  /** the current pose, or null when no file is open */
  currentPose(): Pose | null;
  /** apply a LOCAL pose (clamping/wrapping happens here, in the caller) */
  applyPose(p: Pose): void;
  /** refresh the #cam-link label */
  updateLabel?(): void;
}

export function zeroOffset(): Offset {
  return { mz: 0, rt: 0, az: 0, el: 0, logD: 0 };
}

export function wrapAz(a: number): number {
  let x = a % (2 * Math.PI);
  if (x < 0) x += 2 * Math.PI;
  return x;
}

/** wrap a difference into (-pi, pi] */
export function wrapPi(d: number): number {
  let x = d % (2 * Math.PI);
  if (x > Math.PI) x -= 2 * Math.PI;
  else if (x <= -Math.PI) x += 2 * Math.PI;
  return x;
}

export function toShared(p: Pose, o: Offset): Pose {
  return {
    mz: p.mz - o.mz,
    rt: p.rt - o.rt,
    az: wrapAz(p.az - o.az),
    el: p.el - o.el,
    dMz: p.dMz * Math.exp(-o.logD),
  };
}

export function fromShared(p: Pose, o: Offset): Pose {
  return {
    mz: p.mz + o.mz,
    rt: p.rt + o.rt,
    az: wrapAz(p.az + o.az),
    el: p.el + o.el,
    dMz: p.dMz * Math.exp(o.logD),
  };
}

/** component-wise difference of two poses, in Offset space (az wrapped) */
export function poseDelta(a: Pose, b: Pose): Offset {
  return {
    mz: a.mz - b.mz,
    rt: a.rt - b.rt,
    az: wrapPi(a.az - b.az),
    el: a.el - b.el,
    logD: Math.log(a.dMz / b.dMz),
  };
}

export function addOffsets(o: Offset, d: Offset): Offset {
  return {
    mz: o.mz + d.mz,
    rt: o.rt + d.rt,
    az: wrapAz(o.az + d.az),
    el: o.el + d.el,
    logD: o.logD + d.logD,
  };
}

export function offsetIsZero(o: Offset): boolean {
  return o.mz === 0 && o.rt === 0 && o.az === 0 && o.el === 0 && o.logD === 0;
}

/** exact equality: every number === (1.3 step 1) */
export function samePose(a: Pose, b: Pose): boolean {
  return a.mz === b.mz && a.rt === b.rt && a.az === b.az && a.el === b.el && a.dMz === b.dMz;
}

export function isFinitePose(x: unknown): x is Pose {
  if (!x || typeof x !== "object") return false;
  const p = x as Record<string, unknown>;
  return (
    typeof p.mz === "number" &&
    typeof p.rt === "number" &&
    typeof p.az === "number" &&
    typeof p.el === "number" &&
    typeof p.dMz === "number" &&
    Number.isFinite(p.mz) &&
    Number.isFinite(p.rt) &&
    Number.isFinite(p.az) &&
    Number.isFinite(p.el) &&
    Number.isFinite(p.dMz)
  );
}

/**
 * One window's side of the link (1.3–1.5). Detect local moves once per frame by
 * comparison, never through the input paths; `frame()` posts at most one
 * message per frame per moving window.
 */
export class CameraLink {
  locked = false;
  offset: Offset = zeroOffset();
  /** Alt+drag/Alt+wheel: this window moves alone, the difference becomes the offset (1.4) */
  localOnly = false;
  /** set by the input wiring while a pointer is down */
  pointerHeld = false;
  /** the pose seen on the previous frame, always read back from the state (1.3) */
  lastPose: Pose | null = null;
  /** the latest shared pose seen (pendingShared while no file is open, 1.5) */
  lastShared: Pose | null = null;
  private ch: LinkChannel;
  private ax: LinkAccessors;

  constructor(ch: LinkChannel, ax: LinkAccessors) {
    this.ch = ch;
    this.ax = ax;
    ch.onmessage = (ev) => this.receive(ev.data);
    ch.postMessage({ v: 1, t: "hello" }); // boot (1.5)
  }

  /** the View menu check item toggles this (1.5: lock on/off) */
  setLinked(on: boolean): void {
    if (on === this.locked) return;
    this.locked = on;
    this.offset = zeroOffset();
    this.localOnly = false;
    if (on) {
      const p = this.ax.currentPose();
      // a window with no file open cannot carry a pose: lock without one, the
      // others keep their own views until a file opens (decision, PROGRESS)
      this.ch.postMessage(p ? { v: 1, t: "lock", on: true, pose: p } : { v: 1, t: "lock", on: true });
    } else {
      this.lastShared = null;
      this.ch.postMessage({ v: 1, t: "lock", on: false });
    }
    this.lastPose = this.ax.currentPose();
    this.ax.updateLabel?.();
  }

  /** View ▸ Reset camera offset: this window's offset → zero, jump to the shared view (1.1) */
  resetOffset(): void {
    if (!this.locked) return;
    this.offset = zeroOffset();
    if (this.lastShared && this.ax.currentPose()) this.applyShared(this.lastShared);
    this.lastPose = this.ax.currentPose();
    this.ax.updateLabel?.();
  }

  /** once per frame, after stepZoom and cameraStep (1.3) */
  frame(): void {
    if (!this.locked) return;
    const now = this.ax.currentPose();
    if (!now) return;
    if (!this.lastPose) {
      this.lastPose = now;
      return;
    }
    if (samePose(now, this.lastPose)) {
      // an Alt move has settled: later moves are shared again (1.4)
      if (this.localOnly && !this.pointerHeld) this.localOnly = false;
      return;
    }
    if (this.localOnly) {
      this.offset = addOffsets(this.offset, poseDelta(now, this.lastPose));
      this.ax.updateLabel?.();
    } else {
      const shared = toShared(now, this.offset);
      this.lastShared = shared;
      this.ch.postMessage({ v: 1, t: "pose", pose: shared });
    }
    this.lastPose = now;
  }

  /** end of showFile, after the saved view is restored (1.5) */
  fileOpened(): void {
    if (!this.locked) return;
    this.offset = zeroOffset();
    if (this.lastShared) {
      this.applyShared(this.lastShared); // pendingShared or the last applied one
    } else {
      const now = this.ax.currentPose();
      if (now) {
        this.lastShared = now;
        this.lastPose = now;
        this.ch.postMessage({ v: 1, t: "pose", pose: now });
      }
    }
    this.ax.updateLabel?.();
  }

  private applyShared(pose: Pose): void {
    this.ax.applyPose(fromShared(pose, this.offset));
    // read back from the state, never the computed or received numbers: this is
    // what stops echo loops when dMz rounds or the target clamps (1.3)
    this.lastPose = this.ax.currentPose();
  }

  private receive(data: unknown): void {
    if (!data || typeof data !== "object") return;
    const m = data as { v?: unknown; t?: unknown; on?: unknown; pose?: unknown };
    if (m.v !== 1) return;
    switch (m.t) {
      case "lock": {
        if (m.on === true) {
          this.locked = true;
          this.offset = zeroOffset();
          this.localOnly = false;
          if (isFinitePose(m.pose)) {
            this.lastShared = m.pose;
            if (this.ax.currentPose()) this.applyShared(m.pose);
          }
          if (!this.lastPose) this.lastPose = this.ax.currentPose();
        } else if (m.on === false) {
          this.locked = false;
          this.offset = zeroOffset();
          this.localOnly = false;
          this.lastPose = null;
          this.lastShared = null;
        } else {
          return;
        }
        this.ax.updateLabel?.();
        return;
      }
      case "pose": {
        if (!this.locked || !isFinitePose(m.pose)) return;
        this.lastShared = m.pose;
        if (this.ax.currentPose()) this.applyShared(m.pose); // no file: stored until open
        return;
      }
      case "hello": {
        if (!this.locked) return;
        const now = this.ax.currentPose();
        if (now) this.ch.postMessage({ v: 1, t: "state", pose: toShared(now, this.offset) });
        return;
      }
      case "state": {
        if (this.locked) return; // several windows may reply: first wins
        if (!isFinitePose(m.pose)) return;
        this.locked = true;
        this.offset = zeroOffset();
        this.lastShared = m.pose;
        if (this.ax.currentPose()) this.applyShared(m.pose);
        else this.lastPose = null;
        this.ax.updateLabel?.();
        return;
      }
    }
  }
}

/**
 * 1.4: the link's own passive input listeners. They change nothing about the
 * input handling itself; they only tell the link whether this window's next
 * move is an Alt move.
 */
export function wireCameraLinkInput(canvas: HTMLElement, link: CameraLink): void {
  canvas.addEventListener(
    "pointerdown",
    (e: PointerEvent) => {
      link.localOnly = e.altKey;
      link.pointerHeld = true;
    },
    { passive: true },
  );
  const up = (): void => {
    link.pointerHeld = false;
  };
  canvas.addEventListener("pointerup", up, { passive: true });
  canvas.addEventListener("pointercancel", up, { passive: true });
  canvas.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      link.localOnly = e.altKey;
    },
    { passive: true },
  );

  // Alt on Windows/Firefox: releasing Alt after an Alt+drag can put focus on
  // the browser menu bar. Consume the keyup when an Alt move happened.
  let altDown = false;
  let altMoved = false;
  window.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (e.key === "Alt") {
        altDown = true;
        altMoved = false;
      }
    },
    { passive: true },
  );
  const markAltMove = (e: { altKey: boolean }): void => {
    if (altDown && e.altKey) altMoved = true;
  };
  canvas.addEventListener("pointerdown", (e: PointerEvent) => markAltMove(e), { passive: true });
  canvas.addEventListener("wheel", (e: WheelEvent) => markAltMove(e), { passive: true });
  window.addEventListener("keyup", (e: KeyboardEvent) => {
    if (e.key !== "Alt") return;
    if (altMoved) e.preventDefault(); // stops Firefox/Windows focusing the menu
    altDown = false;
    altMoved = false;
  });
}
