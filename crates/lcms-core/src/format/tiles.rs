// Grid and exact tile payloads, raw/zlib encodings (PLAN.md Part B4).

use super::*;

// --- Grid tile payload -----------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct GridTile {
    pub w: u16,
    pub h: u16,
    pub row_rt: Vec<f32>,
    pub value: Vec<f32>,
}

impl GridTile {
    /// Builds a validated grid tile (values must be exactly w*h).
    pub fn new(w: u16, h: u16, row_rt: Vec<f32>, value: Vec<f32>) -> Result<GridTile, FormatError> {
        if w == 0 || h == 0 {
            return Err(FormatError::EmptyGrid);
        }
        if row_rt.len() != h as usize {
            return Err(FormatError::Truncated {
                what: "grid row_rt",
                need: h as usize,
                have: row_rt.len(),
            });
        }
        let cells = (w as usize) * (h as usize);
        if value.len() != cells {
            return Err(FormatError::BadGridValues {
                values: value.len(),
                w: w as usize,
                h: h as usize,
            });
        }
        Ok(GridTile {
            w,
            h,
            row_rt,
            value,
        })
    }

    pub fn encode(&self) -> Vec<u8> {
        let cells = (self.w as usize) * (self.h as usize);
        let mut b = Vec::with_capacity(8 + 4 * (self.row_rt.len() + cells));
        b.extend_from_slice(&self.w.to_le_bytes());
        b.extend_from_slice(&self.h.to_le_bytes());
        b.extend_from_slice(&0u32.to_le_bytes()); // reserved
        for v in &self.row_rt {
            b.extend_from_slice(&v.to_le_bytes());
        }
        for v in &self.value {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b
    }

    pub fn decode(buf: &[u8]) -> Result<GridTile, FormatError> {
        let mut c = Cursor::new(buf);
        let w = c.u16("grid w")?;
        let h = c.u16("grid h")?;
        if w == 0 || h == 0 {
            return Err(FormatError::EmptyGrid);
        }
        c.take(4, "grid reserved")?;
        let row_rt = (0..h as usize)
            .map(|_| c.f32("grid row_rt"))
            .collect::<Result<Vec<_>, _>>()?;
        let cells = (w as u64)
            .checked_mul(h as u64)
            .ok_or(FormatError::EmptyGrid)?;
        let need = cells.checked_mul(4).ok_or(FormatError::EmptyGrid)?;
        if c.remaining() as u64 != need {
            return Err(FormatError::BadGridValues {
                values: c.remaining() / 4,
                w: w as usize,
                h: h as usize,
            });
        }
        let value = (0..cells as usize)
            .map(|_| c.f32("grid value"))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(GridTile {
            w,
            h,
            row_rt,
            value,
        })
    }
}

// --- Exact tile payload -----------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExactScan {
    pub scan_id: u32,
    pub point_offset: u32,
    pub point_count: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExactTile {
    pub scans: Vec<ExactScan>,
    pub mz: Vec<f64>,
    pub intensity: Vec<f32>,
    /// E3: per scan, the next point of that scan beyond this tile (NaN m/z = none).
    /// Both empty = old format without ghosts; otherwise both have `scans.len()` entries.
    pub ghost_mz: Vec<f64>,
    pub ghost_intensity: Vec<f32>,
}

impl ExactTile {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::new();
        b.extend_from_slice(&(self.scans.len() as u32).to_le_bytes());
        b.extend_from_slice(&(self.mz.len() as u32).to_le_bytes());
        for s in &self.scans {
            b.extend_from_slice(&s.scan_id.to_le_bytes());
            b.extend_from_slice(&s.point_offset.to_le_bytes());
            b.extend_from_slice(&s.point_count.to_le_bytes());
        }
        let records_end = b.len();
        b.resize(records_end.div_ceil(8) * 8, 0); // zero padding, scans end 8-aligned
        for v in &self.mz {
            b.extend_from_slice(&v.to_le_bytes());
        }
        for v in &self.intensity {
            b.extend_from_slice(&v.to_le_bytes());
        }
        if !self.ghost_mz.is_empty() {
            debug_assert_eq!(self.ghost_mz.len(), self.scans.len());
            debug_assert_eq!(self.ghost_intensity.len(), self.scans.len());
            let end = b.len();
            b.resize(end.div_ceil(8) * 8, 0);
            for v in &self.ghost_mz {
                b.extend_from_slice(&v.to_le_bytes());
            }
            for v in &self.ghost_intensity {
                b.extend_from_slice(&v.to_le_bytes());
            }
        }
        b
    }

    pub fn decode(buf: &[u8]) -> Result<ExactTile, FormatError> {
        let mut c = Cursor::new(buf);
        let n_scans = c.u32("exact n_scans")?;
        let n_points = c.u32("exact n_points")?;
        let rec_bytes = (n_scans as u64)
            .checked_mul(12)
            .ok_or(FormatError::CountMismatch {
                what: "exact scans",
                declared: u64::MAX,
                actual: 0,
            })?;
        if (c.remaining() as u64) < rec_bytes {
            return Err(FormatError::Truncated {
                what: "exact scan records",
                need: rec_bytes as usize,
                have: c.remaining(),
            });
        }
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
        let target = c.pos.div_ceil(8) * 8;
        while c.pos < target {
            if c.u8("exact padding")? != 0 {
                return Err(FormatError::CountMismatch {
                    what: "exact padding",
                    declared: 0,
                    actual: 1,
                });
            }
        }
        let mz = (0..n_points as usize)
            .map(|_| c.f64("exact mz"))
            .collect::<Result<Vec<_>, _>>()?;
        let intensity = (0..n_points as usize)
            .map(|_| c.f32("exact intensity"))
            .collect::<Result<Vec<_>, _>>()?;
        let mut ghost_mz = Vec::new();
        let mut ghost_intensity = Vec::new();
        if c.remaining() != 0 {
            let target = c.pos.div_ceil(8) * 8;
            while c.pos < target {
                if c.u8("exact ghost padding")? != 0 {
                    return Err(FormatError::CountMismatch {
                        what: "exact ghost padding",
                        declared: 0,
                        actual: 1,
                    });
                }
            }
            ghost_mz = (0..n_scans as usize)
                .map(|_| c.f64("exact ghost mz"))
                .collect::<Result<Vec<_>, _>>()?;
            ghost_intensity = (0..n_scans as usize)
                .map(|_| c.f32("exact ghost intensity"))
                .collect::<Result<Vec<_>, _>>()?;
            if c.remaining() != 0 {
                return Err(FormatError::CountMismatch {
                    what: "exact tile trailing bytes",
                    declared: 0,
                    actual: c.remaining() as u64,
                });
            }
        }
        Ok(ExactTile {
            scans,
            mz,
            intensity,
            ghost_mz,
            ghost_intensity,
        })
    }
}
