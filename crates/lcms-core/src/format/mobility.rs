// Ion-mobility sections: MOBX, MOIM, META.mobility and mobility frame blocks
// (PLAN_MOBILITY Part 1 & 2.1).

use super::*;

/// META `mz_model`: m/z of TOF index `t` = `(intercept + slope * t)^2` (PLAN_MOBILITY 1.1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MzModel {
    pub kind: String,
    pub intercept: f64,
    pub slope: f64,
}

/// Optional `META.mobility` key, present only when the file has mobility sections (1.1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaMobility {
    pub source: String,
    pub scan_count: u32,
    pub frame_count: u32,
    pub point_count: u64,
    pub mz_model: MzModel,
    pub one_over_k0_min: f64,
    pub one_over_k0_max: f64,
    pub ms2_frames_skipped: u64,
}

/// Run-wide mobility metadata reported by a `ScanSource` (PLAN_MOBILITY 2.1).
#[derive(Debug, Clone, PartialEq)]
pub struct MobilityInfo {
    pub source: String,
    pub scan_count: u32,
    pub mz_intercept: f64,
    pub mz_slope: f64,
    pub one_over_k0: Vec<f64>,
    pub ms2_frames_skipped: u64,
}

// --- MOIM: 1/K0 per mobility scan (PLAN_MOBILITY 1.2) ------------------------------

pub fn encode_moim(values: &[f64]) -> Vec<u8> {
    let mut b = Vec::with_capacity(values.len() * 8);
    for &v in values {
        b.extend_from_slice(&v.to_le_bytes());
    }
    b
}

pub fn decode_moim(buf: &[u8]) -> Result<Vec<f64>, FormatError> {
    let mut c = Cursor::new(buf);
    let mut out = Vec::with_capacity(buf.len() / 8);
    while c.remaining() > 0 {
        out.push(c.f64("moim 1/K0")?);
    }
    Ok(out)
}

// --- MOBX: mobility frame index (PLAN_MOBILITY 1.3) --------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MobilityRecord {
    /// Row of the SCAN table (the MS1 scan this frame was summed into).
    pub scan_id: u32,
    pub n_points: u32,
    /// Offset of the block payload in the file.
    pub offset: u64,
    /// Stored bytes in the file.
    pub length: u32,
    /// Bytes after inflating.
    pub raw_length: u32,
    /// Largest single point value in the block.
    pub max_intensity: f32,
    /// 1 = zlib.
    pub encoding: u8,
}

impl MobilityRecord {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::MOBX_RECORD_SIZE as usize);
        b.extend_from_slice(&self.scan_id.to_le_bytes());
        b.extend_from_slice(&self.n_points.to_le_bytes());
        b.extend_from_slice(&self.offset.to_le_bytes());
        b.extend_from_slice(&self.length.to_le_bytes());
        b.extend_from_slice(&self.raw_length.to_le_bytes());
        b.extend_from_slice(&self.max_intensity.to_le_bytes());
        b.push(self.encoding);
        b.extend_from_slice(&[0u8; 3]); // zero
        debug_assert_eq!(b.len(), consts::MOBX_RECORD_SIZE as usize);
        b
    }

    pub fn decode(buf: &[u8]) -> Result<MobilityRecord, FormatError> {
        let mut c = Cursor::new(buf);
        Ok(MobilityRecord {
            scan_id: c.u32("mobx scan_id")?,
            n_points: c.u32("mobx n_points")?,
            offset: c.u64("mobx offset")?,
            length: c.u32("mobx length")?,
            raw_length: c.u32("mobx raw_length")?,
            max_intensity: c.f32("mobx max_intensity")?,
            encoding: c.u8("mobx encoding")?,
        })
    }
}

pub fn encode_mobx(records: &[MobilityRecord]) -> Vec<u8> {
    let mut b = Vec::with_capacity(8 + records.len() * consts::MOBX_RECORD_SIZE as usize);
    b.extend_from_slice(&(records.len() as u32).to_le_bytes());
    b.extend_from_slice(&consts::MOBX_RECORD_SIZE.to_le_bytes());
    for r in records {
        b.extend_from_slice(&r.encode());
    }
    b
}

pub fn decode_mobx(buf: &[u8]) -> Result<Vec<MobilityRecord>, FormatError> {
    decode_fixed_section(
        buf,
        "MOBX",
        consts::MOBX_RECORD_SIZE,
        MobilityRecord::decode,
    )
}

// --- Mobility frame block (PLAN_MOBILITY 1.4), before zlib -------------------------
//   u32 n_scans, u32 n_points, u16 count[n_scans],
//   varint tof_delta[n_points]  (per scan: first value is the TOF index itself, then the
//                                 difference to the previous point of the same scan; > 0)
//   varint intensity[n_points]  (raw detector values, u32)
// Varint = unsigned LEB128: 7 bits per byte, low bits first, high bit set on all but the last.

/// One MS1 frame's mobility scans: scan `s` holds points `offsets[s]..offsets[s+1]`.
#[derive(Debug, Clone, PartialEq)]
pub struct MobilityFrame {
    pub offsets: Vec<u32>, // length n_scans + 1, offsets[0] = 0
    pub tof: Vec<u32>,     // ascending within each scan
    pub intensity: Vec<u32>,
}

fn put_varint(out: &mut Vec<u8>, mut v: u32) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn get_varint(buf: &[u8], pos: &mut usize) -> Result<u32, FormatError> {
    let mut v: u64 = 0;
    let mut shift = 0;
    loop {
        let b = *buf.get(*pos).ok_or(FormatError::MobilityVarintEof)?;
        *pos += 1;
        v |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            break;
        }
        shift += 7;
        if shift > 28 {
            return Err(FormatError::MobilityVarintTooLong);
        }
    }
    u32::try_from(v).map_err(|_| FormatError::MobilityVarintOverflow)
}

pub fn encode_frame(f: &MobilityFrame) -> Result<Vec<u8>, FormatError> {
    let n_scans = f.offsets.len() - 1;
    let n_points = f.tof.len();
    if f.intensity.len() != n_points || f.offsets[n_scans] as usize != n_points {
        return Err(FormatError::MobilityArrayLength);
    }
    let mut out = Vec::with_capacity(8 + 2 * n_scans + 3 * n_points);
    out.extend_from_slice(&(n_scans as u32).to_le_bytes());
    out.extend_from_slice(&(n_points as u32).to_le_bytes());
    for s in 0..n_scans {
        let c = f.offsets[s + 1] - f.offsets[s];
        let c16 = u16::try_from(c)
            .map_err(|_| FormatError::MobilityScanTooManyPoints { scan: s, count: c })?;
        out.extend_from_slice(&c16.to_le_bytes());
    }
    for s in 0..n_scans {
        let mut prev: Option<u32> = None;
        for i in f.offsets[s] as usize..f.offsets[s + 1] as usize {
            let t = f.tof[i];
            let d = match prev {
                None => t,
                Some(p) if t > p => t - p,
                Some(p) => {
                    return Err(FormatError::MobilityTofNotAscending {
                        scan: s,
                        tof: t,
                        prev: p,
                    });
                }
            };
            put_varint(&mut out, d);
            prev = Some(t);
        }
    }
    for &v in &f.intensity {
        put_varint(&mut out, v);
    }
    Ok(out)
}

pub fn decode_frame(buf: &[u8]) -> Result<MobilityFrame, FormatError> {
    if buf.len() < 8 {
        return Err(FormatError::MobilityHeaderShort);
    }
    let n_scans = u32::from_le_bytes(buf[0..4].try_into().unwrap()) as usize;
    let n_points = u32::from_le_bytes(buf[4..8].try_into().unwrap()) as usize;
    let mut pos = 8 + 2 * n_scans;
    if buf.len() < pos {
        return Err(FormatError::MobilityCountsEof);
    }
    let mut offsets = Vec::with_capacity(n_scans + 1);
    offsets.push(0u32);
    for s in 0..n_scans {
        let c = u16::from_le_bytes(buf[8 + 2 * s..10 + 2 * s].try_into().unwrap()) as u32;
        offsets.push(offsets[s] + c);
    }
    if offsets[n_scans] as usize != n_points {
        return Err(FormatError::MobilityCountsSum);
    }
    let mut tof = Vec::with_capacity(n_points);
    for s in 0..n_scans {
        let mut t = 0u32;
        for k in 0..(offsets[s + 1] - offsets[s]) {
            let d = get_varint(buf, &mut pos)?;
            t = if k == 0 {
                d
            } else {
                t.checked_add(d).ok_or(FormatError::MobilityTofOverflow)?
            };
            tof.push(t);
        }
    }
    let mut intensity = Vec::with_capacity(n_points);
    for _ in 0..n_points {
        intensity.push(get_varint(buf, &mut pos)?);
    }
    if pos != buf.len() {
        return Err(FormatError::MobilityTrailingBytes(buf.len() - pos));
    }
    Ok(MobilityFrame {
        offsets,
        tof,
        intensity,
    })
}

/// Decodes `raw` and returns `(n_points, max_intensity)` (PLAN_MOBILITY 2.1).
pub fn frame_summary(raw: &[u8]) -> Result<(u32, u32), FormatError> {
    let frame = decode_frame(raw)?;
    let n_points = frame.intensity.len() as u32;
    let max_intensity = frame.intensity.into_iter().max().unwrap_or(0);
    Ok((n_points, max_intensity))
}
