//! Mobility frame block (PLAN_MOBILITY 1.4), before zlib:
//!   u32 n_scans, u32 n_points, u16 count[n_scans],
//!   varint tof_delta[n_points]  (per scan: first value is the TOF index itself, then the
//!                                 difference to the previous point of the same scan; > 0)
//!   varint intensity[n_points]  (raw detector values, u32)
//! Varint = unsigned LEB128: 7 bits per byte, low bits first, high bit set on all but the last.

/// One MS1 frame's mobility scans: scan s holds points offsets[s]..offsets[s+1].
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

fn get_varint(buf: &[u8], pos: &mut usize) -> Result<u32, String> {
    let mut v: u64 = 0;
    let mut shift = 0;
    loop {
        let b = *buf.get(*pos).ok_or("mobility block: varint runs past the end")?;
        *pos += 1;
        v |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            break;
        }
        shift += 7;
        if shift > 28 {
            return Err("mobility block: varint longer than 5 bytes".into());
        }
    }
    u32::try_from(v).map_err(|_| "mobility block: varint above u32".to_string())
}

pub fn encode_frame(f: &MobilityFrame) -> Result<Vec<u8>, String> {
    let n_scans = f.offsets.len() - 1;
    let n_points = f.tof.len();
    if f.intensity.len() != n_points || f.offsets[n_scans] as usize != n_points {
        return Err("mobility frame: array lengths disagree".into());
    }
    let mut out = Vec::with_capacity(8 + 2 * n_scans + 3 * n_points);
    out.extend_from_slice(&(n_scans as u32).to_le_bytes());
    out.extend_from_slice(&(n_points as u32).to_le_bytes());
    for s in 0..n_scans {
        let c = f.offsets[s + 1] - f.offsets[s];
        let c16 = u16::try_from(c).map_err(|_| format!("mobility frame: scan {s} has {c} points (> 65535)"))?;
        out.extend_from_slice(&c16.to_le_bytes());
    }
    for s in 0..n_scans {
        let mut prev: Option<u32> = None;
        for i in f.offsets[s] as usize..f.offsets[s + 1] as usize {
            let t = f.tof[i];
            let d = match prev {
                None => t,
                Some(p) if t > p => t - p,
                Some(p) => return Err(format!("mobility frame: scan {s}: TOF {t} not above {p}")),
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

pub fn decode_frame(buf: &[u8]) -> Result<MobilityFrame, String> {
    if buf.len() < 8 {
        return Err("mobility block: shorter than its header".into());
    }
    let n_scans = u32::from_le_bytes(buf[0..4].try_into().unwrap()) as usize;
    let n_points = u32::from_le_bytes(buf[4..8].try_into().unwrap()) as usize;
    let mut pos = 8 + 2 * n_scans;
    if buf.len() < pos {
        return Err("mobility block: scan counts run past the end".into());
    }
    let mut offsets = Vec::with_capacity(n_scans + 1);
    offsets.push(0u32);
    for s in 0..n_scans {
        let c = u16::from_le_bytes(buf[8 + 2 * s..10 + 2 * s].try_into().unwrap()) as u32;
        offsets.push(offsets[s] + c);
    }
    if offsets[n_scans] as usize != n_points {
        return Err("mobility block: scan counts do not add up to n_points".into());
    }
    let mut tof = Vec::with_capacity(n_points);
    for s in 0..n_scans {
        let mut t = 0u32;
        for k in 0..(offsets[s + 1] - offsets[s]) {
            let d = get_varint(buf, &mut pos)?;
            t = if k == 0 { d } else { t.checked_add(d).ok_or("mobility block: TOF overflow")? };
            tof.push(t);
        }
    }
    let mut intensity = Vec::with_capacity(n_points);
    for _ in 0..n_points {
        intensity.push(get_varint(buf, &mut pos)?);
    }
    if pos != buf.len() {
        return Err(format!("mobility block: {} bytes left over", buf.len() - pos));
    }
    Ok(MobilityFrame { offsets, tof, intensity })
}
