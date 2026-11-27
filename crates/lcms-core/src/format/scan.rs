// SCAN: one record per MS1 scan (PLAN.md Part B4).

use super::*;

// --- SCAN ----------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScanRecord {
    pub rt: f64,
    pub rt_end: f64,
    pub spectrum_index: u32,
    pub n_points: u32,
    pub tic: f32,
    /// K2b part B. Bit 0: the flags are valid. Bit 1: the scan is centroid.
    pub flags: u32,
}

/// K2b part B: which acquisition mode a scan used. Valid per-scan flags win;
/// otherwise the file-level META mode applies, with `Mixed` read as profile.
pub fn scan_mode(rec: &ScanRecord, file_mode: SpectrumMode) -> SpectrumMode {
    if rec.flags & 1 != 0 {
        if rec.flags & 2 != 0 {
            SpectrumMode::Centroid
        } else {
            SpectrumMode::Profile
        }
    } else {
        match file_mode {
            SpectrumMode::Centroid => SpectrumMode::Centroid,
            SpectrumMode::Profile | SpectrumMode::Mixed => SpectrumMode::Profile,
        }
    }
}

impl ScanRecord {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::SCAN_RECORD_SIZE as usize);
        b.extend_from_slice(&self.rt.to_le_bytes());
        b.extend_from_slice(&self.rt_end.to_le_bytes());
        b.extend_from_slice(&self.spectrum_index.to_le_bytes());
        b.extend_from_slice(&self.n_points.to_le_bytes());
        b.extend_from_slice(&self.tic.to_le_bytes());
        b.extend_from_slice(&self.flags.to_le_bytes());
        debug_assert_eq!(b.len(), consts::SCAN_RECORD_SIZE as usize);
        b
    }

    pub fn decode(buf: &[u8]) -> Result<ScanRecord, FormatError> {
        let mut c = Cursor::new(buf);
        Ok(ScanRecord {
            rt: c.f64("rt")?,
            rt_end: c.f64("rt_end")?,
            spectrum_index: c.u32("spectrum_index")?,
            n_points: c.u32("n_points")?,
            tic: c.f32("tic")?,
            flags: c.u32("flags")?,
        })
    }
}

/// Encodes the whole SCAN section (8-byte prefix + records).
pub fn encode_scans(records: &[ScanRecord]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&(records.len() as u32).to_le_bytes());
    b.extend_from_slice(&consts::SCAN_RECORD_SIZE.to_le_bytes());
    for r in records {
        b.extend_from_slice(&r.encode());
    }
    b
}

/// Decodes the whole SCAN section.
pub fn decode_scans(buf: &[u8]) -> Result<Vec<ScanRecord>, FormatError> {
    let mut c = Cursor::new(buf);
    let scan_count = c.u32("scan_count")?;
    let record_size = c.u32("record_size")?;
    if record_size < consts::SCAN_RECORD_SIZE {
        return Err(FormatError::BadRecordSize {
            section: "SCAN",
            expected: consts::SCAN_RECORD_SIZE,
            got: record_size,
        });
    }
    let want =
        (scan_count as u64)
            .checked_mul(record_size as u64)
            .ok_or(FormatError::CountMismatch {
                what: "SCAN",
                declared: u64::MAX,
                actual: 0,
            })?;
    if c.remaining() as u64 != want {
        return Err(FormatError::CountMismatch {
            what: "SCAN",
            declared: scan_count as u64,
            actual: c.remaining() as u64 / record_size as u64,
        });
    }
    buf[c.pos..]
        .chunks(record_size as usize)
        .map(|r| ScanRecord::decode(&r[..consts::SCAN_RECORD_SIZE as usize]))
        .collect::<Result<Vec<_>, _>>()
}
