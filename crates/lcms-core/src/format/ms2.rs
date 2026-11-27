// MS2 sections: SIDS, M2IX, M2WN, M2BK (MS2 plan 1.5).

use super::*;

// --- SIDS: native spectrum IDs (MS2 plan 1.5) -------------------------------------

/// One native spectrum ID. `id` is UTF-8 bytes, cut to 1000 bytes when writing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeId {
    pub spectrum_index: u32,
    pub id: Vec<u8>,
}

/// Encodes the whole SIDS section (8-byte prefix + variable-length records).
pub fn encode_sids(items: &[NativeId]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&(items.len() as u32).to_le_bytes());
    b.extend_from_slice(&consts::SIDS_RECORD_SIZE.to_le_bytes()); // 0 = variable-length
    for it in items {
        b.extend_from_slice(&it.spectrum_index.to_le_bytes());
        b.extend_from_slice(&(it.id.len() as u16).to_le_bytes());
        b.extend_from_slice(&it.id);
    }
    b
}

/// Decodes the whole SIDS section; checks ascending unique indices and full coverage.
pub fn decode_sids(buf: &[u8]) -> Result<Vec<NativeId>, FormatError> {
    let mut c = Cursor::new(buf);
    let count = c.u32("sids count")?;
    let record_size = c.u32("sids record_size")?;
    if record_size != consts::SIDS_RECORD_SIZE {
        return Err(FormatError::BadRecordSize {
            section: "SIDS",
            expected: consts::SIDS_RECORD_SIZE,
            got: record_size,
        });
    }
    let mut items: Vec<NativeId> = Vec::with_capacity((count as usize).min(buf.len() / 6));
    for _ in 0..count {
        let spectrum_index = c.u32("sids spectrum_index")?;
        let len = c.u16("sids byte_length")? as usize;
        if !items.is_empty() && spectrum_index <= items[items.len() - 1].spectrum_index {
            return Err(FormatError::NotSorted {
                section: "SIDS",
                field: "spectrum_index",
            });
        }
        items.push(NativeId {
            spectrum_index,
            id: c.take(len, "sids id bytes")?.to_vec(),
        });
    }
    if c.remaining() != 0 {
        return Err(FormatError::CountMismatch {
            what: "SIDS trailing bytes",
            declared: 0,
            actual: c.remaining() as u64,
        });
    }
    Ok(items)
}

// --- M2IX: MS2 index (MS2 plan 1.5) -----------------------------------------------

pub const MS2_FLAG_CENTROID: u8 = 1;
pub const MS2_FLAG_PEAKS: u8 = 2;
/// The precursor_mz is the isolation target; the source had no selected ion.
pub const MS2_FLAG_TARGET: u8 = 4;
pub const MS2_NO_WINDOW: u16 = 0xFFFF;
pub const MS2_NO_PARENT: u32 = 0xFFFF_FFFF;
pub const MS2_NO_BLOCK: u32 = 0xFFFF_FFFF;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ms2Record {
    pub rt: f64,
    /// Selected ion m/z; else the isolation target; NaN if neither.
    pub precursor_mz: f64,
    /// Isolation window bounds, absolute m/z (NaN if unknown).
    pub iso_lo: f32,
    pub iso_hi: f32,
    pub spectrum_index: u32,
    /// spectrum_index of the precursor MS1 scan; `MS2_NO_PARENT` unknown.
    pub parent_index: u32,
    /// Index into M2WN; `MS2_NO_WINDOW` = none.
    pub window: u16,
    pub charge: u8,
    /// bit0 centroid; bit1 peaks stored; bit2 precursor_mz is the isolation target.
    pub flags: u8,
    /// Index into M2BK; `MS2_NO_BLOCK` when no peaks are stored.
    pub block: u32,
    pub first_peak: u32,
    pub n_peaks: u32,
    pub collision_energy: f32,
    pub precursor_intensity: f32,
}

impl Ms2Record {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::M2IX_RECORD_SIZE as usize);
        b.extend_from_slice(&self.rt.to_le_bytes());
        b.extend_from_slice(&self.precursor_mz.to_le_bytes());
        b.extend_from_slice(&self.iso_lo.to_le_bytes());
        b.extend_from_slice(&self.iso_hi.to_le_bytes());
        b.extend_from_slice(&self.spectrum_index.to_le_bytes());
        b.extend_from_slice(&self.parent_index.to_le_bytes());
        b.extend_from_slice(&self.window.to_le_bytes());
        b.push(self.charge);
        b.push(self.flags);
        b.extend_from_slice(&self.block.to_le_bytes());
        b.extend_from_slice(&self.first_peak.to_le_bytes());
        b.extend_from_slice(&self.n_peaks.to_le_bytes());
        b.extend_from_slice(&self.collision_energy.to_le_bytes());
        b.extend_from_slice(&self.precursor_intensity.to_le_bytes());
        debug_assert_eq!(b.len(), consts::M2IX_RECORD_SIZE as usize);
        b
    }

    pub fn decode(buf: &[u8]) -> Result<Ms2Record, FormatError> {
        let mut c = Cursor::new(buf);
        Ok(Ms2Record {
            rt: c.f64("m2ix rt")?,
            precursor_mz: c.f64("m2ix precursor_mz")?,
            iso_lo: c.f32("m2ix iso_lo")?,
            iso_hi: c.f32("m2ix iso_hi")?,
            spectrum_index: c.u32("m2ix spectrum_index")?,
            parent_index: c.u32("m2ix parent_index")?,
            window: c.u16("m2ix window")?,
            charge: c.u8("m2ix charge")?,
            flags: c.u8("m2ix flags")?,
            block: c.u32("m2ix block")?,
            first_peak: c.u32("m2ix first_peak")?,
            n_peaks: c.u32("m2ix n_peaks")?,
            collision_energy: c.f32("m2ix collision_energy")?,
            precursor_intensity: c.f32("m2ix precursor_intensity")?,
        })
    }
}

/// Encodes the whole M2IX section (8-byte prefix + records).
pub fn encode_m2ix(records: &[Ms2Record]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&(records.len() as u32).to_le_bytes());
    b.extend_from_slice(&consts::M2IX_RECORD_SIZE.to_le_bytes());
    for r in records {
        b.extend_from_slice(&r.encode());
    }
    b
}

/// Decodes the whole M2IX section (tolerant: a larger record_size is walked past).
pub fn decode_m2ix(buf: &[u8]) -> Result<Vec<Ms2Record>, FormatError> {
    decode_fixed_section(buf, "M2IX", consts::M2IX_RECORD_SIZE, Ms2Record::decode)
}

// --- M2WN: DIA window table (MS2 plan 1.5) ----------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DiaWindow {
    pub lo: f64,
    pub hi: f64,
}

pub fn encode_m2wn(windows: &[DiaWindow]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&(windows.len() as u32).to_le_bytes());
    b.extend_from_slice(&consts::M2WN_RECORD_SIZE.to_le_bytes());
    for w in windows {
        b.extend_from_slice(&w.lo.to_le_bytes());
        b.extend_from_slice(&w.hi.to_le_bytes());
    }
    b
}

pub fn decode_m2wn(buf: &[u8]) -> Result<Vec<DiaWindow>, FormatError> {
    decode_fixed_section(buf, "M2WN", consts::M2WN_RECORD_SIZE, |r| {
        let mut c = Cursor::new(r);
        Ok(DiaWindow {
            lo: c.f64("m2wn lo")?,
            hi: c.f64("m2wn hi")?,
        })
    })
}

// --- M2BK: MS2 peak block table (MS2 plan 1.5) ------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ms2Block {
    /// Offset of the block payload in the file.
    pub offset: u64,
    /// Bytes in the file.
    pub length: u32,
    /// Bytes after decoding.
    pub raw_length: u32,
    /// Index into M2IX of the first spectrum in the block.
    pub first_spectrum: u32,
    pub spectrum_count: u32,
    pub peak_count: u32,
    /// 1 = zlib of [peak_count x f64 m/z, then peak_count x f32 intensity].
    pub encoding: u8,
}

impl Ms2Block {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::M2BK_RECORD_SIZE as usize);
        b.extend_from_slice(&self.offset.to_le_bytes());
        b.extend_from_slice(&self.length.to_le_bytes());
        b.extend_from_slice(&self.raw_length.to_le_bytes());
        b.extend_from_slice(&self.first_spectrum.to_le_bytes());
        b.extend_from_slice(&self.spectrum_count.to_le_bytes());
        b.extend_from_slice(&self.peak_count.to_le_bytes());
        b.push(self.encoding);
        b.extend_from_slice(&[0u8; 3]); // zero
        debug_assert_eq!(b.len(), consts::M2BK_RECORD_SIZE as usize);
        b
    }

    pub fn decode(buf: &[u8]) -> Result<Ms2Block, FormatError> {
        let mut c = Cursor::new(buf);
        Ok(Ms2Block {
            offset: c.u64("m2bk offset")?,
            length: c.u32("m2bk length")?,
            raw_length: c.u32("m2bk raw_length")?,
            first_spectrum: c.u32("m2bk first_spectrum")?,
            spectrum_count: c.u32("m2bk spectrum_count")?,
            peak_count: c.u32("m2bk peak_count")?,
            encoding: c.u8("m2bk encoding")?,
        })
    }
}

pub fn encode_m2bk(blocks: &[Ms2Block]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&(blocks.len() as u32).to_le_bytes());
    b.extend_from_slice(&consts::M2BK_RECORD_SIZE.to_le_bytes());
    for r in blocks {
        b.extend_from_slice(&r.encode());
    }
    b
}

pub fn decode_m2bk(buf: &[u8]) -> Result<Vec<Ms2Block>, FormatError> {
    decode_fixed_section(buf, "M2BK", consts::M2BK_RECORD_SIZE, Ms2Block::decode)
}
