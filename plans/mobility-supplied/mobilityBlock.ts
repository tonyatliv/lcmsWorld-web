// Mobility frame block decoder (PLAN_MOBILITY 1.4). Mirrors the Rust decode_frame.
export interface MobilityFrame {
  offsets: Uint32Array; // n_scans + 1 entries; scan s = points offsets[s] .. offsets[s+1]
  tof: Uint32Array;
  intensity: Uint32Array;
}

export function decodeMobilityFrame(buf: Uint8Array): MobilityFrame {
  if (buf.length < 8) throw new Error("mobility block: shorter than its header");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const nScans = dv.getUint32(0, true);
  const nPoints = dv.getUint32(4, true);
  let pos = 8 + 2 * nScans;
  if (buf.length < pos) throw new Error("mobility block: scan counts run past the end");
  const offsets = new Uint32Array(nScans + 1);
  for (let s = 0; s < nScans; s++) offsets[s + 1] = offsets[s] + dv.getUint16(8 + 2 * s, true);
  if (offsets[nScans] !== nPoints) throw new Error("mobility block: scan counts do not add up to n_points");
  // unsigned LEB128, at most 5 bytes, value must fit u32
  const varint = (): number => {
    let v = 0;
    let mul = 1;
    for (let i = 0; i < 5; i++) {
      if (pos >= buf.length) throw new Error("mobility block: varint runs past the end");
      const b = buf[pos++];
      v += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) {
        if (v > 0xffffffff) throw new Error("mobility block: varint above u32");
        return v;
      }
      mul *= 128;
    }
    throw new Error("mobility block: varint longer than 5 bytes");
  };
  const tof = new Uint32Array(nPoints);
  for (let s = 0; s < nScans; s++) {
    let t = 0;
    for (let i = offsets[s]; i < offsets[s + 1]; i++) {
      const d = varint();
      t = i === offsets[s] ? d : t + d;
      tof[i] = t;
    }
  }
  const intensity = new Uint32Array(nPoints);
  for (let i = 0; i < nPoints; i++) intensity[i] = varint();
  if (pos !== buf.length) throw new Error(`mobility block: ${buf.length - pos} bytes left over`);
  return { offsets, tof, intensity };
}
