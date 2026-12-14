/// <reference lib="webworker" />
// Mobility frame fetch/decode/sum/instance worker (PLAN_MOBILITY 3.1).
// Never throws at message level: errors are posted back with the request id.

import type { MobilityRecord } from "../format/mobility.ts";
import { decodeMobilityFrame, type MobilityFrame } from "../format/mobilityBlock.ts";
import { MOBILITY_CONFIG } from "../mobility/config.ts";
import { buildInstances, buildLensInstances, imBounds, mzOfTof, type LensFrame } from "../mobility/instances.ts";
import { binSlabsTof, maxIntensity, scaleSlabsTo, sumSlabs, type Slabs } from "../mobility/sum.ts";
import { inflate } from "./inflate.ts";
import { readRange, type RangeSource } from "./readRange.ts";

export interface MobilityInitMsg {
  kind: "init";
  source: { url: string } | { blob: Blob } | { port: true };
  mzIntercept: number;
  mzSlope: number;
  oneOverK0: Float64Array;
  records: MobilityRecord[];
}

export interface MobilityViewMsg {
  kind: "view";
  id: number;
  scanIds: number[];
  group: number;
  /** TOF bins summed into one point (1 = none); see binSlabsTof */
  mzBin: number;
  prefetch: number[];
}

export interface MobilityViewOk {
  id: number;
  ok: true;
  instances: Float32Array;
  slabData: Slabs;
  mzMin: number;
  mzMax: number;
  imLo: number;
  imHi: number;
  intensityMax: number;
  nPoints: number;
  slabs: number;
  fetchMs: number;
  buildMs: number;
}

export interface MobilityViewErr {
  id: number;
  ok: false;
  err: string;
}

export type MobilityViewReply = MobilityViewOk | MobilityViewErr;

let source: RangeSource | null = null;
let initError: string | null = "mobility worker: not initialized";
let mzIntercept = 10;
let mzSlope = 7.853768e-5;
let oneOverK0: Float64Array = new Float64Array(0);
const recordByScan = new Map<number, MobilityRecord>();
const frameCache = new Map<number, MobilityFrame>();
const inFlight = new Map<number, Promise<MobilityFrame>>();

function touchCache(scanId: number, frame: MobilityFrame): void {
  frameCache.delete(scanId);
  frameCache.set(scanId, frame);
  while (frameCache.size > MOBILITY_CONFIG.cacheFrames) {
    const oldest = frameCache.keys().next().value;
    if (oldest !== undefined) frameCache.delete(oldest);
  }
}

async function fetchFrame(scanId: number): Promise<MobilityFrame> {
  const cached = frameCache.get(scanId);
  if (cached) {
    touchCache(scanId, cached);
    return cached;
  }
  const running = inFlight.get(scanId);
  if (running) return running;

  if (!source) throw new Error(initError ?? "mobility worker: no byte source");
  const rec = recordByScan.get(scanId);
  if (!rec) throw new Error(`mobility worker: scan ${scanId} has no MOBX record`);
  if (rec.encoding !== 0 && rec.encoding !== 1) {
    throw new Error(`mobility worker: scan ${scanId} has unknown encoding ${rec.encoding}`);
  }

  const src = source;
  const task = (async (): Promise<MobilityFrame> => {
    const ctrl = new AbortController();
    const raw0 = await readRange(rec.offset, rec.length, src, ctrl);
    const payload = rec.encoding === 0 ? raw0 : await inflate(raw0, rec.rawLength);
    const frame = decodeMobilityFrame(payload);
    touchCache(scanId, frame);
    return frame;
  })();

  inFlight.set(scanId, task);
  try {
    return await task;
  } finally {
    inFlight.delete(scanId);
  }
}

async function handleView(msg: MobilityViewMsg): Promise<MobilityViewReply> {
  try {
    if (initError !== null) throw new Error(initError);
    if (msg.scanIds.length === 0) throw new Error("mobility worker: empty scanIds");

    const fetchT0 = performance.now();
    const frames = await Promise.all(msg.scanIds.map((s) => fetchFrame(s)));
    const fetchMs = performance.now() - fetchT0;

    const buildT0 = performance.now();
    const slabData = binSlabsTof(sumSlabs(frames, oneOverK0.length, msg.group), msg.mzBin);
    const { imLo, imHi } = imBounds(oneOverK0);
    const model = { intercept: mzIntercept, slope: mzSlope };
    const nPoints = slabData.tof.length;
    const nSlabs = slabData.scan0.length;

    let mzMin = Infinity;
    let mzMax = -Infinity;
    let intensityMax = 0;
    for (let g = 0; g < nSlabs; g++) {
      const p0 = slabData.slabOffset[g];
      const p1 = slabData.slabOffset[g + 1];
      if (p0 >= p1) continue;
      const loMz = mzOfTof(slabData.tof[p0], model);
      const hiMz = mzOfTof(slabData.tof[p1 - 1], model);
      if (loMz < mzMin) mzMin = loMz;
      if (hiMz > mzMax) mzMax = hiMz;
    }
    for (let p = 0; p < nPoints; p++) {
      const v = slabData.intensity[p];
      if (v > intensityMax) intensityMax = v;
    }
    if (!Number.isFinite(mzMin) || !Number.isFinite(mzMax)) {
      mzMin = mzOfTof(0, model);
      mzMax = mzOfTof(400_000, model);
    }

    const instances = buildInstances(slabData, model, oneOverK0, mzMin, imLo);
    const buildMs = performance.now() - buildT0;

    return {
      id: msg.id,
      ok: true,
      instances,
      slabData,
      mzMin,
      mzMax,
      imLo,
      imHi,
      intensityMax,
      nPoints,
      slabs: nSlabs,
      fetchMs,
      buildMs,
    };
  } catch (err) {
    return {
      id: msg.id,
      ok: false,
      err: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Magnify lens (app/magnify.ts): each frame's slabs laid across its own time interval. */
export interface MobilityLensMsg {
  kind: "lens";
  id: number;
  frames: { scanId: number; rt0: number; rt1: number }[];
  group: number;
  mzBin: number;
}

/** One frame's lens slabs; instances are relative to (mzOrigin, rt0 of the frame). */
export interface LensFrameReply {
  scanId: number;
  instances: Float32Array;
  mzOrigin: number;
  nPoints: number;
}

export interface MobilityLensOk {
  id: number;
  ok: true;
  frames: LensFrameReply[];
}

export type MobilityLensReply = MobilityLensOk | MobilityViewErr;

async function handleLens(msg: MobilityLensMsg): Promise<MobilityLensReply> {
  try {
    if (initError !== null) throw new Error(initError);
    const raw = await Promise.all(msg.frames.map((f) => fetchFrame(f.scanId)));
    const model = { intercept: mzIntercept, slope: mzSlope };
    const nScans = oneOverK0.length;
    const frames = raw.map((fr, i): LensFrameReply => {
      const want = msg.frames[i];
      const slabs = binSlabsTof(sumSlabs([fr], nScans, msg.group), msg.mzBin);
      // heights: the frame's tallest slab point = its tallest summed (all scans) point
      scaleSlabsTo(slabs, maxIntensity(sumSlabs([fr], nScans, nScans)));
      const mzOrigin = slabs.tof.length > 0 ? mzOfTof(Math.min(...slabsMinTof(slabs)), model) : 0;
      const lens: LensFrame = { slabs, rt0: want.rt0, rt1: want.rt1 };
      const instances = buildLensInstances([lens], model, oneOverK0, mzOrigin, want.rt0);
      return { scanId: want.scanId, instances, mzOrigin, nPoints: slabs.tof.length };
    });
    return { id: msg.id, ok: true, frames };
  } catch (err) {
    return { id: msg.id, ok: false, err: err instanceof Error ? err.message : String(err) };
  }
}

/** the first TOF of each slab (slabs are sorted by TOF), for the smallest m/z */
function slabsMinTof(slabs: Slabs): number[] {
  const out: number[] = [];
  for (let g = 0; g < slabs.scan0.length; g++) {
    if (slabs.slabOffset[g] < slabs.slabOffset[g + 1]) out.push(slabs.tof[slabs.slabOffset[g]]);
  }
  return out;
}

self.onmessage = (ev: MessageEvent<MobilityInitMsg | MobilityViewMsg | MobilityLensMsg>) => {
  const msg = ev.data;
  if (msg.kind === "lens") {
    void handleLens(msg).then((reply) => {
      if ("frames" in reply) {
        (self as unknown as Worker).postMessage(reply, reply.frames.map((f) => f.instances.buffer as ArrayBuffer));
      } else (self as unknown as Worker).postMessage(reply);
    });
    return;
  }
  if (msg.kind === "init") {
    frameCache.clear();
    inFlight.clear();
    recordByScan.clear();
    if (!msg.source || "port" in msg.source) {
      source = null;
      initError = "mobility worker: in-browser port sources are not supported";
      return;
    }
    source = msg.source;
    mzIntercept = msg.mzIntercept;
    mzSlope = msg.mzSlope;
    oneOverK0 = msg.oneOverK0;
    for (const r of msg.records) {
      recordByScan.set(r.scanId, r);
    }
    initError = null;
    return;
  }
  if (msg.kind === "view") {
    void handleView(msg).then((reply) => {
      if (reply.ok) {
        const transfer: Transferable[] = [
          reply.instances.buffer as ArrayBuffer,
          reply.slabData.tof.buffer as ArrayBuffer,
          reply.slabData.intensity.buffer as ArrayBuffer,
          reply.slabData.slabOffset.buffer as ArrayBuffer,
          reply.slabData.scan0.buffer as ArrayBuffer,
          reply.slabData.scan1.buffer as ArrayBuffer,
        ];
        (self as unknown as Worker).postMessage(reply, transfer);
      } else {
        (self as unknown as Worker).postMessage(reply);
      }
      if (initError === null) {
        for (const id of msg.prefetch) {
          if (!frameCache.has(id) && !inFlight.has(id) && recordByScan.has(id)) {
            void fetchFrame(id).catch(() => {});
          }
        }
      }
    });
  }
};
