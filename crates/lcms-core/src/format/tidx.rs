// TIDX: the tile index (PLAN.md Part B4).

use super::*;

// --- TIDX ---------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TileRecord {
    pub offset: u64,
    pub length: u32,
    pub raw_length: u32,
    pub kind: u8,
    pub encoding: u8,
    pub level: u16,
    pub first_child: u32,
    pub child_count: u16,
    pub grid_w: u16,
    pub grid_h: u16,
    pub mz_min: f64,
    pub mz_max: f64,
    pub rt_min: f64,
    pub rt_max: f64,
    pub max_intensity: f32,
    pub n_points: u32,
}

pub const NO_CHILD: u32 = 0xFFFF_FFFF;

impl TileRecord {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::TIDX_RECORD_SIZE as usize);
        self.encode_into(&mut b);
        b
    }

    /// Appends the 80-byte record to `b` (no per-record allocation).
    pub fn encode_into(&self, b: &mut Vec<u8>) {
        let start = b.len();
        b.extend_from_slice(&self.offset.to_le_bytes());
        b.extend_from_slice(&self.length.to_le_bytes());
        b.extend_from_slice(&self.raw_length.to_le_bytes());
        b.push(self.kind);
        b.push(self.encoding);
        b.extend_from_slice(&self.level.to_le_bytes());
        b.extend_from_slice(&self.first_child.to_le_bytes());
        b.extend_from_slice(&self.child_count.to_le_bytes());
        b.extend_from_slice(&self.grid_w.to_le_bytes());
        b.extend_from_slice(&self.grid_h.to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes()); // reserved
        b.extend_from_slice(&self.mz_min.to_le_bytes());
        b.extend_from_slice(&self.mz_max.to_le_bytes());
        b.extend_from_slice(&self.rt_min.to_le_bytes());
        b.extend_from_slice(&self.rt_max.to_le_bytes());
        b.extend_from_slice(&self.max_intensity.to_le_bytes());
        b.extend_from_slice(&self.n_points.to_le_bytes());
        b.extend_from_slice(&[0u8; 8]); // reserved
        debug_assert_eq!(b.len() - start, consts::TIDX_RECORD_SIZE as usize);
    }

    pub fn decode(buf: &[u8]) -> Result<TileRecord, FormatError> {
        let mut c = Cursor::new(buf);
        let offset = c.u64("offset")?;
        let length = c.u32("length")?;
        let raw_length = c.u32("raw_length")?;
        // K2b rule A4: unknown kinds and encodings are kept in the record; the
        // tile reader decides per tile (UnknownTileKind), so one future tile does
        // not make the file unreadable.
        let kind = c.u8("kind")?;
        let encoding = c.u8("encoding")?;
        let level = c.u16("level")?;
        let first_child = c.u32("first_child")?;
        let child_count = c.u16("child_count")?;
        let grid_w = c.u16("grid_w")?;
        let grid_h = c.u16("grid_h")?;
        c.take(2, "tidx reserved")?;
        Ok(TileRecord {
            offset,
            length,
            raw_length,
            kind,
            encoding,
            level,
            first_child,
            child_count,
            grid_w,
            grid_h,
            mz_min: c.f64("mz_min")?,
            mz_max: c.f64("mz_max")?,
            rt_min: c.f64("rt_min")?,
            rt_max: c.f64("rt_max")?,
            max_intensity: c.f32("max_intensity")?,
            n_points: c.u32("n_points")?,
        })
    }
}

/// Encodes the whole TIDX section (16-byte prefix + records).
pub fn encode_tidx(root_count: u32, records: &[TileRecord]) -> Vec<u8> {
    let mut b = tidx_header(records.len() as u32, root_count);
    b.reserve_exact(records.len() * consts::TIDX_RECORD_SIZE as usize);
    for r in records {
        r.encode_into(&mut b);
    }
    b
}

/// The 16-byte TIDX section header; records are appended with
/// [`TileRecord::encode_into`].
pub fn tidx_header(tile_count: u32, root_count: u32) -> Vec<u8> {
    let mut b = Vec::with_capacity(16);
    b.extend_from_slice(&tile_count.to_le_bytes());
    b.extend_from_slice(&root_count.to_le_bytes());
    b.extend_from_slice(&consts::TIDX_RECORD_SIZE.to_le_bytes());
    b.extend_from_slice(&0u32.to_le_bytes()); // reserved
    b
}

/// Decodes the whole TIDX section: returns (root_count, records).
pub fn decode_tidx(buf: &[u8]) -> Result<(u32, Vec<TileRecord>), FormatError> {
    let mut c = Cursor::new(buf);
    let tile_count = c.u32("tile_count")?;
    let root_count = c.u32("root_count")?;
    let record_size = c.u32("record_size")?;
    // K2b: a LARGER record size means future fields; walk with the stored size
    // and read only the first 80 bytes of each record (tolerant reader rule A2).
    if record_size < consts::TIDX_RECORD_SIZE {
        return Err(FormatError::BadRecordSize {
            section: "TIDX",
            expected: consts::TIDX_RECORD_SIZE,
            got: record_size,
        });
    }
    c.take(4, "reserved")?;
    let want =
        (tile_count as u64)
            .checked_mul(record_size as u64)
            .ok_or(FormatError::CountMismatch {
                what: "TIDX",
                declared: u64::MAX,
                actual: 0,
            })?;
    if c.remaining() as u64 != want {
        return Err(FormatError::CountMismatch {
            what: "TIDX",
            declared: tile_count as u64,
            actual: c.remaining() as u64 / record_size as u64,
        });
    }
    if root_count > tile_count {
        return Err(FormatError::CountMismatch {
            what: "TIDX root_count",
            declared: root_count as u64,
            actual: tile_count as u64,
        });
    }
    let records = buf[c.pos..]
        .chunks(record_size as usize)
        .map(|r| TileRecord::decode(&r[..consts::TIDX_RECORD_SIZE as usize]))
        .collect::<Result<Vec<_>, _>>()?;
    Ok((root_count, records))
}
