// Packed payloads, encoding 2 (PLAN_COMPRESS 1.4).

use super::*;

// --- packed (encoding 2) payloads (PLAN_COMPRESS 1.4) -------------------------------

fn check_pack_version(b: &[u8], what: &'static str) -> Result<(), FormatError> {
    if b.is_empty() {
        return Err(FormatError::Truncated {
            what,
            need: 1,
            have: 0,
        });
    }
    if b[0] != PACK_VERSION {
        return Err(FormatError::NewerPacking(b[0]));
    }
    Ok(())
}

fn packed_len_check(got: usize, expected: usize) -> Result<(), FormatError> {
    if got != expected {
        return Err(FormatError::PackedLengthMismatch { got, expected });
    }
    Ok(())
}

fn mz_col_len(kind: u8, n: usize) -> Result<usize, FormatError> {
    match kind {
        pack::MZ_KIND_F32 => Ok(n * 4),
        pack::MZ_KIND_F64 => Ok(n * 8),
        other => Err(FormatError::BadEncoding(u32::from(other))),
    }
}

fn int_col_len(kind: u8, n: usize) -> Result<usize, FormatError> {
    match kind {
        pack::INT_KIND_LOSSLESS => Ok(n * 4),
        pack::INT_KIND_LOG16 => Ok(n * 2),
        other => Err(FormatError::BadEncoding(u32::from(other))),
    }
}

/// Encodes an exact tile payload as encoding 2 (1.4): packed columns, ghost
/// arrays plain. No padding anywhere.
pub fn encode_exact_packed(t: &ExactTile, storage: pack::IntensityStorage) -> Vec<u8> {
    let (mz_kind, mz_bytes) = pack::encode_mz_column(&t.mz);
    let ic = pack::encode_int_column_mode(&t.intensity, storage);
    let has_ghost = !t.ghost_mz.is_empty();
    let mut b = Vec::with_capacity(12 + mz_bytes.len() + ic.bytes.len());
    b.push(PACK_VERSION);
    b.push(mz_kind);
    b.push(ic.kind);
    b.push(if has_ghost { 1 } else { 0 });
    b.extend_from_slice(&(t.scans.len() as u32).to_le_bytes());
    b.extend_from_slice(&(t.mz.len() as u32).to_le_bytes());
    for s in &t.scans {
        b.extend_from_slice(&s.scan_id.to_le_bytes());
        b.extend_from_slice(&s.point_offset.to_le_bytes());
        b.extend_from_slice(&s.point_count.to_le_bytes());
    }
    if ic.kind == pack::INT_KIND_LOG16 {
        b.extend_from_slice(&ic.l0.to_le_bytes());
        b.extend_from_slice(&ic.step.to_le_bytes());
    }
    b.extend_from_slice(&mz_bytes);
    b.extend_from_slice(&ic.bytes);
    if has_ghost {
        debug_assert_eq!(t.ghost_mz.len(), t.scans.len());
        debug_assert_eq!(t.ghost_intensity.len(), t.scans.len());
        for v in &t.ghost_mz {
            b.extend_from_slice(&v.to_le_bytes());
        }
        for v in &t.ghost_intensity {
            b.extend_from_slice(&v.to_le_bytes());
        }
    }
    b
}

/// Decodes an encoding-2 exact tile payload; the inflated length must equal
/// the size the header implies, exactly (1.4).
pub fn decode_exact_packed(buf: &[u8]) -> Result<ExactTile, FormatError> {
    check_pack_version(buf, "exact pack version")?;
    if buf.len() < 12 {
        return Err(FormatError::Truncated {
            what: "exact packed header",
            need: 12,
            have: buf.len(),
        });
    }
    let mz_kind = buf[1];
    let int_kind = buf[2];
    let has_ghost = buf[3] & 1 != 0;
    let mut c = Cursor::new(&buf[4..]);
    let n_scans = c.u32("exact n_scans")?;
    let n_points = c.u32("exact n_points")?;
    let rec_bytes = (n_scans as usize)
        .checked_mul(12)
        .ok_or(FormatError::CountMismatch {
            what: "exact scans",
            declared: u64::MAX,
            actual: 0,
        })?;
    let params = if int_kind == pack::INT_KIND_LOG16 {
        16
    } else {
        0
    };
    let mz_len = mz_col_len(mz_kind, n_points as usize)?;
    let ic_len = int_col_len(int_kind, n_points as usize)?;
    let ghost_len = if has_ghost {
        (n_scans as usize) * 12
    } else {
        0
    };
    let expected = 12usize
        .saturating_add(rec_bytes)
        .saturating_add(params)
        .saturating_add(mz_len)
        .saturating_add(ic_len)
        .saturating_add(ghost_len);
    packed_len_check(buf.len(), expected)?;
    let mut scans = Vec::with_capacity(n_scans as usize);
    let mut last_scan_id: Option<u32> = None;
    for _ in 0..n_scans {
        let scan_id = c.u32("exact scan_id")?;
        let point_offset = c.u32("exact point_offset")?;
        let point_count = c.u32("exact point_count")?;
        if let Some(prev) = last_scan_id {
            if scan_id <= prev {
                return Err(FormatError::ScanNotAscending);
            }
        }
        last_scan_id = Some(scan_id);
        if (point_offset as u64) + (point_count as u64) > n_points as u64 {
            return Err(FormatError::PointRangeOutOfTile {
                offset: point_offset as u64,
                count: point_count as u64,
                n_points: n_points as u64,
            });
        }
        scans.push(ExactScan {
            scan_id,
            point_offset,
            point_count,
        });
    }
    let col_start = 12 + rec_bytes;
    let mut off = col_start;
    let (l0, step) = if params != 0 {
        let mut pc = Cursor::new(&buf[off..off + 16]);
        let l0 = pc.f64("int L0")?;
        let step = pc.f64("int step")?;
        (l0, step)
    } else {
        (0.0, 0.0)
    };
    off += params;
    let mz = pack::decode_mz_column(mz_kind, n_points as usize, &buf[off..off + mz_len])?;
    off += mz_len;
    let intensity = pack::decode_int_column(
        int_kind,
        n_points as usize,
        l0,
        step,
        &buf[off..off + ic_len],
    )?;
    off += ic_len;
    let (ghost_mz, ghost_intensity) = if has_ghost {
        let mut gc = Cursor::new(&buf[off..]);
        let gmz = (0..n_scans as usize)
            .map(|_| gc.f64("exact ghost mz"))
            .collect::<Result<Vec<_>, _>>()?;
        let gint = (0..n_scans as usize)
            .map(|_| gc.f32("exact ghost intensity"))
            .collect::<Result<Vec<_>, _>>()?;
        (gmz, gint)
    } else {
        (Vec::new(), Vec::new())
    };
    Ok(ExactTile {
        scans,
        mz,
        intensity,
        ghost_mz,
        ghost_intensity,
    })
}

/// Encodes a grid tile payload as encoding 2 (1.4). Values use the log16
/// intensity codec (0.1 %, 1.3) with the same fallback rules.
pub fn encode_grid_packed(t: &GridTile) -> Vec<u8> {
    let vc = pack::encode_int_column(&t.value, pack::SCHEME1_REL_ERROR);
    let mut b = Vec::with_capacity(8 + 4 * t.row_rt.len() + vc.bytes.len());
    b.push(PACK_VERSION);
    b.push(vc.kind);
    b.extend_from_slice(&0u16.to_le_bytes()); // reserved
    b.extend_from_slice(&t.w.to_le_bytes());
    b.extend_from_slice(&t.h.to_le_bytes());
    for v in &t.row_rt {
        b.extend_from_slice(&v.to_le_bytes());
    }
    if vc.kind == pack::INT_KIND_LOG16 {
        b.extend_from_slice(&vc.l0.to_le_bytes());
        b.extend_from_slice(&vc.step.to_le_bytes());
    }
    b.extend_from_slice(&vc.bytes);
    b
}

pub fn decode_grid_packed(buf: &[u8]) -> Result<GridTile, FormatError> {
    check_pack_version(buf, "grid pack version")?;
    if buf.len() < 8 {
        return Err(FormatError::Truncated {
            what: "grid packed header",
            need: 8,
            have: buf.len(),
        });
    }
    let val_kind = buf[1];
    let w = u16::from_le_bytes([buf[4], buf[5]]);
    let h = u16::from_le_bytes([buf[6], buf[7]]);
    if w == 0 || h == 0 {
        return Err(FormatError::EmptyGrid);
    }
    let cells = (w as usize) * (h as usize);
    let params = if val_kind == pack::INT_KIND_LOG16 {
        16
    } else {
        0
    };
    let vc_len = int_col_len(val_kind, cells)?;
    let expected = 8usize
        .saturating_add(h as usize * 4)
        .saturating_add(params)
        .saturating_add(vc_len);
    packed_len_check(buf.len(), expected)?;
    let mut c = Cursor::new(&buf[8..]);
    let row_rt = (0..h as usize)
        .map(|_| c.f32("grid row_rt"))
        .collect::<Result<Vec<_>, _>>()?;
    let off = 8 + h as usize * 4;
    let (l0, step) = if params != 0 {
        let mut pc = Cursor::new(&buf[off..off + 16]);
        let l0 = pc.f64("grid L0")?;
        let step = pc.f64("grid step")?;
        (l0, step)
    } else {
        (0.0, 0.0)
    };
    let value = pack::decode_int_column(
        val_kind,
        cells,
        l0,
        step,
        &buf[off + params..off + params + vc_len],
    )?;
    Ok(GridTile {
        w,
        h,
        row_rt,
        value,
    })
}

/// Encodes an MS2 block peak payload as encoding 2 (1.4): one column pair for
/// the whole block (spectra concatenated as today).
pub fn encode_ms2_packed(
    mz: &[f64],
    intensity: &[f32],
    storage: pack::IntensityStorage,
) -> Vec<u8> {
    debug_assert_eq!(mz.len(), intensity.len());
    let (mz_kind, mz_bytes) = pack::encode_mz_column(mz);
    let ic = pack::encode_int_column_mode(intensity, storage);
    let mut b = Vec::with_capacity(8 + mz_bytes.len() + ic.bytes.len());
    b.push(PACK_VERSION);
    b.push(mz_kind);
    b.push(ic.kind);
    b.push(0u8); // reserved
    b.extend_from_slice(&(mz.len() as u32).to_le_bytes());
    if ic.kind == pack::INT_KIND_LOG16 {
        b.extend_from_slice(&ic.l0.to_le_bytes());
        b.extend_from_slice(&ic.step.to_le_bytes());
    }
    b.extend_from_slice(&mz_bytes);
    b.extend_from_slice(&ic.bytes);
    b
}

pub fn decode_ms2_packed(
    peak_count: usize,
    buf: &[u8],
) -> Result<(Vec<f64>, Vec<f32>), FormatError> {
    check_pack_version(buf, "ms2 pack version")?;
    if buf.len() < 8 {
        return Err(FormatError::Truncated {
            what: "ms2 packed header",
            need: 8,
            have: buf.len(),
        });
    }
    let mz_kind = buf[1];
    let int_kind = buf[2];
    let count = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;
    if count != peak_count {
        return Err(FormatError::CountMismatch {
            what: "M2BK packed peak_count",
            declared: count as u64,
            actual: peak_count as u64,
        });
    }
    let params = if int_kind == pack::INT_KIND_LOG16 {
        16
    } else {
        0
    };
    let mz_len = mz_col_len(mz_kind, peak_count)?;
    let ic_len = int_col_len(int_kind, peak_count)?;
    let expected = 8usize
        .saturating_add(params)
        .saturating_add(mz_len)
        .saturating_add(ic_len);
    packed_len_check(buf.len(), expected)?;
    let mut off = 8;
    let (l0, step) = if params != 0 {
        let mut pc = Cursor::new(&buf[off..off + 16]);
        let l0 = pc.f64("ms2 int L0")?;
        let step = pc.f64("ms2 int step")?;
        (l0, step)
    } else {
        (0.0, 0.0)
    };
    off += params;
    let mz = pack::decode_mz_column(mz_kind, peak_count, &buf[off..off + mz_len])?;
    off += mz_len;
    let intensity =
        pack::decode_int_column(int_kind, peak_count, l0, step, &buf[off..off + ic_len])?;
    Ok((mz, intensity))
}
