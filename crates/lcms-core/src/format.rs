// The `.lcms` v1 file format: header, directory, META, TIDX, SCAN and tile payloads
// (PLAN.md Part B4, normative). All multi-byte values are little-endian.

use std::io::{Read, Write};

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::consts;
use crate::pack;

#[derive(Debug, Error)]
pub enum FormatError {
    #[error("{what}: expected {need} bytes, got {have}")]
    Truncated {
        what: &'static str,
        need: usize,
        have: usize,
    },
    #[error("bad magic: not an LCMSWEB file")]
    BadMagic,
    #[error("this file needs a newer viewer (format {0})")]
    NeedsNewerViewer(u32),
    #[error("unsupported format version {0}")]
    UnsupportedVersion(u32),
    #[error("bad header size {0} (expected {expected})", expected = consts::HEADER_SIZE)]
    BadHeaderSize(u32),
    #[error("{section}: record_size {got}, expected {expected}")]
    BadRecordSize {
        section: &'static str,
        expected: u32,
        got: u32,
    },
    #[error(
        "directory length {0} is not a multiple of {size}",
        size = consts::DIR_ENTRY_SIZE
    )]
    BadDirLength(usize),
    #[error("{what}: declared count {declared} does not match data length {actual}")]
    CountMismatch {
        what: &'static str,
        declared: u64,
        actual: u64,
    },
    #[error("tile kind {0} is not one of grid/exact")]
    BadTileKind(u8),
    #[error("encoding {0} is not one of raw/zlib")]
    BadEncoding(u32),
    #[error("stored in a newer packing ({0})")]
    NewerPacking(u8),
    #[error("packed payload length {got}, expected {expected} for this header")]
    PackedLengthMismatch { got: usize, expected: usize },
    #[error("grid tile with zero width or height")]
    EmptyGrid,
    #[error("grid tile values length {values} does not match {w}x{h}")]
    BadGridValues { values: usize, w: usize, h: usize },
    #[error("exact tile scan ids are not ascending")]
    ScanNotAscending,
    #[error("{section}: {field} values are not ascending and unique")]
    NotSorted {
        section: &'static str,
        field: &'static str,
    },
    #[error(
        "exact tile scan point range [{offset}, {offset} + {count}) exceeds {n_points} points"
    )]
    PointRangeOutOfTile {
        offset: u64,
        count: u64,
        n_points: u64,
    },
    #[error("META is not valid: {0}")]
    Meta(String),
    #[error("compressed data is invalid: {0}")]
    Compressed(String),
    #[error("decompressed length {got}, expected {expected}")]
    RawLengthMismatch { got: usize, expected: usize },
    #[error("{0}")]
    Pack(#[from] pack::PackError),
}

pub const MAGIC: [u8; 8] = *b"LCMSWEB\0";

pub const ENCODING_RAW: u32 = 0;
pub const ENCODING_ZLIB: u32 = 1;
/// PLAN_COMPRESS 1.2: packed columns (pack.rs) inside a zlib wrapper, used in
/// `TileRecord.encoding` and `Ms2Block.encoding` only (tail sections unchanged).
pub const ENCODING_PACK: u8 = 2;
/// The only packing layout version readers know (1.4).
pub const PACK_VERSION: u8 = 1;

pub const TILE_KIND_GRID: u8 = 0;
pub const TILE_KIND_EXACT: u8 = 1;

pub const FLAG_BUILD_COMPLETE: u32 = 1;

pub const TAG_META: [u8; 4] = *b"META";
pub const TAG_TIDX: [u8; 4] = *b"TIDX";
pub const TAG_SCAN: [u8; 4] = *b"SCAN";
/// K2b part C: source-metadata JSON section (final tail only).
pub const TAG_SRCM: [u8; 4] = *b"SRCM";
/// MS2 plan 1.5: native spectrum IDs (MS1 kept + every MS2 in M2IX).
pub const TAG_SIDS: [u8; 4] = *b"SIDS";
/// MS2 plan 1.5: MS2 index, one record per MS2 spectrum.
pub const TAG_M2IX: [u8; 4] = *b"M2IX";
/// MS2 plan 1.5: DIA window table (only when ms2.acquisition == "dia").
pub const TAG_M2WN: [u8; 4] = *b"M2WN";
/// MS2 plan 1.5: MS2 peak block table.
pub const TAG_M2BK: [u8; 4] = *b"M2BK";

/// MS2 plan 1.3: CRC-32 (IEEE 802.3, the zlib crc32) of a byte slice.
pub fn crc32(data: &[u8]) -> u32 {
    let mut crc = flate2::Crc::new();
    crc.update(data);
    crc.sum()
}

/// Cursor over a byte slice that turns every read into a bounds-checked fallible read.
struct Cursor<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Cursor { buf, pos: 0 }
    }

    fn take(&mut self, n: usize, what: &'static str) -> Result<&'a [u8], FormatError> {
        let end = self.pos.saturating_add(n);
        if end > self.buf.len() {
            return Err(FormatError::Truncated {
                what,
                need: n,
                have: self.buf.len() - self.pos,
            });
        }
        let s = &self.buf[self.pos..end];
        self.pos = end;
        Ok(s)
    }

    fn u8(&mut self, what: &'static str) -> Result<u8, FormatError> {
        Ok(self.take(1, what)?[0])
    }

    fn u16(&mut self, what: &'static str) -> Result<u16, FormatError> {
        let s = self.take(2, what)?;
        let mut a = [0u8; 2];
        a.copy_from_slice(s);
        Ok(u16::from_le_bytes(a))
    }

    fn u32(&mut self, what: &'static str) -> Result<u32, FormatError> {
        let s = self.take(4, what)?;
        let mut a = [0u8; 4];
        a.copy_from_slice(s);
        Ok(u32::from_le_bytes(a))
    }

    fn u64(&mut self, what: &'static str) -> Result<u64, FormatError> {
        let s = self.take(8, what)?;
        let mut a = [0u8; 8];
        a.copy_from_slice(s);
        Ok(u64::from_le_bytes(a))
    }

    fn f32(&mut self, what: &'static str) -> Result<f32, FormatError> {
        let s = self.take(4, what)?;
        let mut a = [0u8; 4];
        a.copy_from_slice(s);
        Ok(f32::from_le_bytes(a))
    }

    fn f64(&mut self, what: &'static str) -> Result<f64, FormatError> {
        let s = self.take(8, what)?;
        let mut a = [0u8; 8];
        a.copy_from_slice(s);
        Ok(f64::from_le_bytes(a))
    }

    fn remaining(&self) -> usize {
        self.buf.len() - self.pos
    }
}

// --- Header -----------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Header {
    pub version: u32,
    pub header_size: u32,
    pub directory_offset: u64,
    pub directory_length: u32,
    pub section_count: u32,
    pub file_length: u64,
    pub flags: u32,
    pub tail_offset: u64,
    pub minor_version: u32,
    /// MS2 plan 1.3: 1 for the first tail written, +1 for every later tail
    /// (checkpoints, then the final one). 0 in files older than minor 2.
    pub generation: u32,
    /// MS2 plan 1.3: CRC-32 (zlib) of the directory bytes; 0 before minor 2.
    pub dir_crc32: u32,
}

impl Header {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::HEADER_SIZE);
        b.extend_from_slice(&MAGIC);
        b.extend_from_slice(&self.version.to_le_bytes());
        b.extend_from_slice(&self.header_size.to_le_bytes());
        b.extend_from_slice(&self.directory_offset.to_le_bytes());
        b.extend_from_slice(&self.directory_length.to_le_bytes());
        b.extend_from_slice(&self.section_count.to_le_bytes());
        b.extend_from_slice(&self.file_length.to_le_bytes());
        b.extend_from_slice(&self.flags.to_le_bytes());
        b.extend_from_slice(&self.tail_offset.to_le_bytes());
        b.extend_from_slice(&self.minor_version.to_le_bytes());
        b.extend_from_slice(&self.generation.to_le_bytes());
        b.extend_from_slice(&self.dir_crc32.to_le_bytes());
        debug_assert_eq!(b.len(), consts::HEADER_SIZE);
        b
    }

    pub fn decode(buf: &[u8]) -> Result<Header, FormatError> {
        if buf.len() < consts::HEADER_SIZE {
            return Err(FormatError::Truncated {
                what: "header",
                need: consts::HEADER_SIZE,
                have: buf.len(),
            });
        }
        let mut c = Cursor::new(buf);
        if c.take(8, "magic")? != MAGIC {
            return Err(FormatError::BadMagic);
        }
        let version = c.u32("version")?;
        // K2b: a major version we know nothing about is refused; ANY minor version
        // of a known major version is accepted (tolerant reader rule A1).
        if version > consts::FORMAT_VERSION {
            return Err(FormatError::NeedsNewerViewer(version));
        }
        if version != consts::FORMAT_VERSION {
            return Err(FormatError::UnsupportedVersion(version));
        }
        let header_size = c.u32("header_size")?;
        if header_size != consts::HEADER_SIZE as u32 {
            return Err(FormatError::BadHeaderSize(header_size));
        }
        Ok(Header {
            version,
            header_size,
            directory_offset: c.u64("directory_offset")?,
            directory_length: c.u32("directory_length")?,
            section_count: c.u32("section_count")?,
            file_length: c.u64("file_length")?,
            flags: c.u32("flags")?,
            tail_offset: c.u64("tail_offset")?,
            minor_version: c.u32("minor_version")?,
            generation: c.u32("generation")?,
            dir_crc32: c.u32("dir_crc32")?,
        })
    }
}

// --- Directory ---------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DirEntry {
    pub tag: [u8; 4],
    pub encoding: u32,
    pub offset: u64,
    pub length: u64,
    pub raw_length: u64,
}

impl DirEntry {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::DIR_ENTRY_SIZE);
        b.extend_from_slice(&self.tag);
        b.extend_from_slice(&self.encoding.to_le_bytes());
        b.extend_from_slice(&self.offset.to_le_bytes());
        b.extend_from_slice(&self.length.to_le_bytes());
        b.extend_from_slice(&self.raw_length.to_le_bytes());
        debug_assert_eq!(b.len(), consts::DIR_ENTRY_SIZE);
        b
    }

    pub fn decode(buf: &[u8]) -> Result<DirEntry, FormatError> {
        let mut c = Cursor::new(buf);
        let tag_slice = c.take(4, "tag")?;
        let mut tag = [0u8; 4];
        tag.copy_from_slice(tag_slice);
        let encoding = c.u32("encoding")?;
        match encoding {
            ENCODING_RAW | ENCODING_ZLIB => {}
            other => return Err(FormatError::BadEncoding(other)),
        }
        Ok(DirEntry {
            tag,
            encoding,
            offset: c.u64("offset")?,
            length: c.u64("length")?,
            raw_length: c.u64("raw_length")?,
        })
    }
}

pub fn encode_dir(entries: &[DirEntry]) -> Vec<u8> {
    let mut b = Vec::with_capacity(entries.len() * consts::DIR_ENTRY_SIZE);
    for e in entries {
        b.extend_from_slice(&e.encode());
    }
    b
}

pub fn decode_dir(buf: &[u8]) -> Result<Vec<DirEntry>, FormatError> {
    if !buf.len().is_multiple_of(consts::DIR_ENTRY_SIZE) {
        return Err(FormatError::BadDirLength(buf.len()));
    }
    const REC: usize = consts::DIR_ENTRY_SIZE;
    let (chunks, rest) = buf.as_chunks::<REC>();
    debug_assert!(rest.is_empty());
    chunks.iter().map(|r| DirEntry::decode(r)).collect()
}

// --- META --------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SpectrumMode {
    Profile,
    Centroid,
    Mixed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaSource {
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaOptions {
    pub min_intensity: Option<f32>,
    pub ms_level: u32,
}

/// D5: present only in the provisional META of a file still being built.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ProvisionalInfo {
    pub bytes_consumed: u64,
    pub source_size_bytes: u64,
}

/// MS2 plan 1.4: acquisition details, so a later live view can fix its axes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaAcquisition {
    /// "complete" now; "acquiring" is reserved for live viewing.
    pub status: String,
    /// Instrument MS1 scan window, m/z; null if unknown.
    pub scan_range: Option<[f64; 2]>,
    /// Seconds; null if unknown.
    pub planned_rt_max: Option<f64>,
}

/// MS2 plan 1.8: which MS1 scan type was kept, and what was skipped.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaMs1Selection {
    pub key: String,
    pub kept: u64,
    pub skipped: u64,
    /// At most 10 entries, counted per skipped type key.
    pub others: std::collections::BTreeMap<String, u64>,
}

/// MS2 plan 1.4/1.7: how MS2 was acquired and filtered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaMs2 {
    pub acquisition: Ms2Acquisition,
    pub peaks: Ms2PeaksMode,
    /// Per 100 m/z window; null unless peaks == Top.
    pub top_n: Option<u32>,
    pub window_mz: f64,
    /// MS2 spectra in the index.
    pub spectra: u64,
    /// Peaks before filtering.
    pub peaks_source: u64,
    pub peaks_stored: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ms2Acquisition {
    Dda,
    Dia,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ms2PeaksMode {
    Top,
    All,
    Off,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Meta {
    pub format_version: u32,
    pub builder: String,
    pub source: MetaSource,
    pub options: MetaOptions,
    pub faithful: bool,
    pub spectrum_mode: SpectrumMode,
    pub mz_min: f64,
    pub mz_max: f64,
    pub rt_min: f64,
    pub rt_max: f64,
    pub intensity_max: f32,
    pub scan_count: u64,
    pub point_count: u64,
    pub grid_w: u32,
    pub grid_h: u32,
    pub leaf_max_points: u32,
    pub gap_mz: f64,
    /// D5: set on provisional (checkpoint) META; absent (not serialized) in final files.
    /// Decoders must ignore unknown keys; serde's default handles missing here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provisional: Option<ProvisionalInfo>,
    /// MS2 plan 1.4: absent in old files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acquisition: Option<MetaAcquisition>,
    /// MS2 plan 1.8: absent when no MS1 scan was skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms1_selection: Option<MetaMs1Selection>,
    /// MS2 plan 1.4: absent in files without MS2.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms2: Option<MetaMs2>,
    /// PLAN_COMPRESS 1.6: absent in files older than minor 3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage: Option<MetaStorage>,
}

/// PLAN_COMPRESS 1.6: how intensities and grids are stored in the file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaStorage {
    pub losstype: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intensity_rel_error: Option<f64>,
    pub mz: String,
    pub grid: String,
}

impl Meta {
    pub fn encode(&self) -> Result<Vec<u8>, FormatError> {
        serde_json::to_vec(self).map_err(|e| FormatError::Meta(e.to_string()))
    }

    pub fn decode(buf: &[u8]) -> Result<Meta, FormatError> {
        serde_json::from_slice(buf).map_err(|e| FormatError::Meta(e.to_string()))
    }
}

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
        debug_assert_eq!(b.len(), consts::TIDX_RECORD_SIZE as usize);
        b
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
    let mut b = Vec::new();
    b.extend_from_slice(&(records.len() as u32).to_le_bytes());
    b.extend_from_slice(&root_count.to_le_bytes());
    b.extend_from_slice(&consts::TIDX_RECORD_SIZE.to_le_bytes());
    b.extend_from_slice(&0u32.to_le_bytes()); // reserved
    for r in records {
        b.extend_from_slice(&r.encode());
    }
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

/// Shared codec for the fixed-record MS2 sections (same tolerant rules as TIDX/SCAN:
/// a smaller record_size is refused, a larger one is walked with the stored size).
fn decode_fixed_section<T>(
    buf: &[u8],
    section: &'static str,
    record_size: u32,
    decode_record: fn(&[u8]) -> Result<T, FormatError>,
) -> Result<Vec<T>, FormatError> {
    let mut c = Cursor::new(buf);
    let count = c.u32("count")?;
    let stored = c.u32("record_size")?;
    if stored < record_size {
        return Err(FormatError::BadRecordSize {
            section,
            expected: record_size,
            got: stored,
        });
    }
    let want = (count as u64)
        .checked_mul(stored as u64)
        .ok_or(FormatError::CountMismatch {
            what: section,
            declared: u64::MAX,
            actual: 0,
        })?;
    if c.remaining() as u64 != want {
        return Err(FormatError::CountMismatch {
            what: section,
            declared: count as u64,
            actual: c.remaining() as u64 / stored as u64,
        });
    }
    buf[c.pos..]
        .chunks(stored as usize)
        .map(|r| decode_record(&r[..record_size as usize]))
        .collect::<Result<Vec<_>, _>>()
}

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

// --- zlib compression --------------------------------------------------------------

/// Wraps `data` in a zlib stream (so browsers and `fflate.unzlibSync` can read it).
///
/// The destination is an in-memory `Vec`, so the `io::Error` path cannot occur; if it
/// somehow did, panicking is deliberate: a silent fallback would write corrupt files.
pub fn compress(data: &[u8]) -> Vec<u8> {
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::new(consts::TILE_ZLIB_LEVEL));
    match enc.write_all(data).and_then(|_| enc.finish()) {
        Ok(v) => v,
        Err(e) => panic!("impossible: in-memory zlib compression failed: {e}"),
    }
}

/// Inflates a zlib stream and checks the result is exactly `raw_len` bytes.
pub fn decompress(data: &[u8], raw_len: usize) -> Result<Vec<u8>, FormatError> {
    let mut out = Vec::with_capacity(raw_len);
    let mut dec = ZlibDecoder::new(data).take((raw_len as u64) + 1);
    dec.read_to_end(&mut out)
        .map_err(|e| FormatError::Compressed(e.to_string()))?;
    if out.len() != raw_len {
        return Err(FormatError::RawLengthMismatch {
            got: out.len(),
            expected: raw_len,
        });
    }
    Ok(out)
}

// --- Tests ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::consts;

    fn unhex(s: &str) -> Vec<u8> {
        let s: String = s.chars().filter(|c| !c.is_whitespace()).collect();
        (0..s.len() / 2)
            .map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap())
            .collect()
    }

    fn sample_header() -> Header {
        Header {
            version: consts::FORMAT_VERSION,
            header_size: consts::HEADER_SIZE as u32,
            directory_offset: 4096,
            directory_length: 32,
            section_count: 1,
            file_length: 4128,
            flags: FLAG_BUILD_COMPLETE,
            tail_offset: 4096,
            minor_version: 0, // K2b: a pre-K2b file has 0 here
            generation: 0,    // MS2 plan 1.3: 0 here keeps the golden hex (all-zero tail)
            dir_crc32: 0,
        }
    }

    #[test]
    fn header_round_trip() {
        let h = sample_header();
        let b = h.encode();
        assert_eq!(b.len(), consts::HEADER_SIZE);
        assert_eq!(Header::decode(&b).unwrap(), h);
    }

    #[test]
    fn header_golden_hex() {
        // Hand-built from B4: magic, version 1, header_size 64, dir 4096/32, 1 section,
        // file_length 4128, flags 1, tail 4096, 12 reserved zero bytes.
        let hex = "4c434d5357454200 \
                   01000000 40000000 \
                   0010000000000000 20000000 01000000 \
                   2010000000000000 01000000 \
                   0010000000000000 \
                   000000000000000000000000";
        let expected = unhex(hex);
        assert_eq!(sample_header().encode(), expected);
        let d = Header::decode(&expected).unwrap();
        assert_eq!(d.directory_offset, 4096);
        assert_eq!(d.file_length, 4128);
        assert_eq!(d.tail_offset, 4096);
    }

    #[test]
    fn header_bad_magic() {
        let mut b = sample_header().encode();
        b[0] = b'X';
        assert!(matches!(Header::decode(&b), Err(FormatError::BadMagic)));
    }

    #[test]
    fn header_bad_version() {
        let mut b = sample_header().encode();
        b[8] = 2;
        assert!(matches!(
            Header::decode(&b),
            Err(FormatError::NeedsNewerViewer(2))
        ));
        assert_eq!(
            format!("{}", FormatError::NeedsNewerViewer(2)),
            "this file needs a newer viewer (format 2)"
        );
    }

    #[test]
    fn header_minor_version_any_is_accepted() {
        // K2b rule A1: ANY minor version of a known major version opens.
        let mut b = sample_header().encode();
        let off = 52; // magic8 ver4 hdrsz4 dir8 dirlen4 sec4 flen8 flags4 tail8 = 52
        b[off] = 7;
        b[off + 1] = 0;
        let d = Header::decode(&b).unwrap();
        assert_eq!(d.minor_version, 7);
    }

    #[test]
    fn header_bad_header_size() {
        let mut b = sample_header().encode();
        b[12] = 32;
        assert!(matches!(
            Header::decode(&b),
            Err(FormatError::BadHeaderSize(32))
        ));
    }

    #[test]
    fn header_truncated_never_panics() {
        let b = sample_header().encode();
        for cut in 0..b.len() {
            assert!(Header::decode(&b[..cut]).is_err(), "cut {cut} accepted");
        }
    }

    #[test]
    fn direntry_round_trip_and_dir() {
        let entries = vec![
            DirEntry {
                tag: TAG_META,
                encoding: ENCODING_RAW,
                offset: 1000,
                length: 512,
                raw_length: 512,
            },
            DirEntry {
                tag: TAG_TIDX,
                encoding: ENCODING_ZLIB,
                offset: 1512,
                length: 400,
                raw_length: 8016,
            },
        ];
        let b = encode_dir(&entries);
        assert_eq!(b.len(), 64);
        assert_eq!(decode_dir(&b).unwrap(), entries);
        assert!(decode_dir(&b[..63]).is_err());
        assert!(decode_dir(&b[..62]).is_err());
    }

    #[test]
    fn direntry_bad_encoding() {
        let mut b = DirEntry {
            tag: TAG_META,
            encoding: ENCODING_RAW,
            offset: 0,
            length: 0,
            raw_length: 0,
        }
        .encode();
        b[4] = 9;
        assert!(matches!(
            DirEntry::decode(&b),
            Err(FormatError::BadEncoding(9))
        ));
    }

    fn meta_samples() -> Meta {
        Meta {
            storage: None,
            format_version: consts::FORMAT_VERSION,
            builder: "lcms-core 0.1.0".to_string(),
            source: MetaSource {
                name: "x.mzML".to_string(),
                size_bytes: 341_000_000,
            },
            options: MetaOptions {
                min_intensity: Some(1.5),
                ms_level: 1,
            },
            faithful: true,
            spectrum_mode: SpectrumMode::Profile,
            mz_min: 100.5,
            mz_max: 1200.25,
            rt_min: 0.0,
            rt_max: 1800.0,
            intensity_max: 4.2e6,
            scan_count: 5002,
            point_count: 60_000_000,
            grid_w: consts::GRID_W as u32,
            grid_h: consts::GRID_H as u32,
            leaf_max_points: consts::LEAF_MAX_POINTS as u32,
            gap_mz: 0.03,
            provisional: None,
            acquisition: None,
            ms1_selection: None,
            ms2: None,
        }
    }

    #[test]
    fn meta_round_trip() {
        let m = meta_samples();
        let b = m.encode().unwrap();
        assert_eq!(Meta::decode(&b).unwrap(), m);
        // null min_intensity round-trips as None
        let mut m2 = m.clone();
        m2.options.min_intensity = None;
        m2.spectrum_mode = SpectrumMode::Mixed;
        m2.faithful = false;
        let b2 = m2.encode().unwrap();
        assert_eq!(Meta::decode(&b2).unwrap(), m2);
        let text = String::from_utf8(b2).unwrap();
        assert!(text.contains("\"spectrum_mode\":\"mixed\""));
        assert!(text.contains("\"min_intensity\":null"));
    }

    #[test]
    fn meta_missing_key_errors() {
        assert!(Meta::decode(br#"{"format_version":1}"#).is_err());
        assert!(Meta::decode(b"not json").is_err());
    }

    #[test]
    fn header_round_trip_keeps_generation_and_crc() {
        let mut h = sample_header();
        h.minor_version = consts::FORMAT_MINOR;
        h.generation = 4;
        h.dir_crc32 = 0xDEAD_BEEF;
        let b = h.encode();
        assert_eq!(Header::decode(&b).unwrap(), h);
        // offsets: minor 52, generation 56, dir_crc32 60 (MS2 plan 1.3)
        assert_eq!(&b[56..60], &4u32.to_le_bytes());
        assert_eq!(&b[60..64], &0xDEAD_BEEFu32.to_le_bytes());
    }

    #[test]
    fn crc32_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
    }

    #[test]
    fn meta_without_new_keys_decodes_and_unknown_keys_are_ignored() {
        let m = meta_samples();
        let b = m.encode().unwrap();
        let d = Meta::decode(&b).unwrap();
        assert!(d.acquisition.is_none() && d.ms1_selection.is_none() && d.ms2.is_none());
        // an unknown extra key must not break the decoder
        let text = String::from_utf8(b.clone()).unwrap();
        let extended = text.replacen(
            "\"format_version\"",
            "\"future_key\":{\"a\":1},\"format_version\"",
            1,
        );
        let d2 = Meta::decode(extended.as_bytes()).unwrap();
        assert_eq!(d2, m);
    }

    #[test]
    fn meta_ms2_new_keys_round_trip() {
        let mut m = meta_samples();
        m.acquisition = Some(MetaAcquisition {
            status: "complete".to_string(),
            scan_range: Some([350.0, 1800.0]),
            planned_rt_max: Some(7200.0),
        });
        m.ms1_selection = Some(MetaMs1Selection {
            key: "FTMS + p NSI Full ms [350.0000-1800.0000]".to_string(),
            kept: 8530,
            skipped: 8529,
            others: [(
                "FTMS - p NSI Full ms [350.0000-1800.0000]".to_string(),
                8529,
            )]
            .into_iter()
            .collect(),
        });
        m.ms2 = Some(MetaMs2 {
            acquisition: Ms2Acquisition::Dda,
            peaks: Ms2PeaksMode::Top,
            top_n: Some(20),
            window_mz: 100.0,
            spectra: 78836,
            peaks_source: 170_000_000,
            peaks_stored: 12_000_000,
        });
        let b = m.encode().unwrap();
        assert_eq!(Meta::decode(&b).unwrap(), m);
        let text = String::from_utf8(b).unwrap();
        assert!(text.contains("\"acquisition\":\"dda\""));
        assert!(text.contains("\"peaks\":\"top\""));
        assert!(text.contains("\"status\":\"complete\""));
    }

    #[test]
    fn sids_round_trip_and_rules() {
        let items = vec![
            NativeId {
                spectrum_index: 0,
                id: b"controllerType=0 controllerNumber=1 scan=1".to_vec(),
            },
            NativeId {
                spectrum_index: 5,
                id: "id with é (two bytes)".as_bytes().to_vec(),
            },
            NativeId {
                spectrum_index: 9000,
                id: vec![],
            },
        ];
        let b = encode_sids(&items);
        assert_eq!(decode_sids(&b).unwrap(), items);
        assert!(decode_sids(&b[..b.len() - 1]).is_err());
        // not ascending / duplicate index
        let bad = encode_sids(&[items[1].clone(), items[0].clone()]);
        assert!(matches!(
            decode_sids(&bad),
            Err(FormatError::NotSorted { .. })
        ));
        let dup = encode_sids(&[items[0].clone(), items[0].clone()]);
        assert!(matches!(
            decode_sids(&dup),
            Err(FormatError::NotSorted { .. })
        ));
        // a non-zero record_size is refused for the variable-length section
        let mut padded = b.clone();
        padded[4] = 8;
        assert!(matches!(
            decode_sids(&padded),
            Err(FormatError::BadRecordSize { .. })
        ));
    }

    fn sample_m2ix() -> Ms2Record {
        Ms2Record {
            rt: 1234.5,
            precursor_mz: 456.78,
            iso_lo: 455.78,
            iso_hi: 457.78,
            spectrum_index: 17,
            parent_index: 3,
            window: MS2_NO_WINDOW,
            charge: 2,
            flags: MS2_FLAG_CENTROID | MS2_FLAG_PEAKS,
            block: 9,
            first_peak: 4096,
            n_peaks: 20,
            collision_energy: f32::NAN,
            precursor_intensity: 1.5e6,
        }
    }

    #[test]
    fn m2ix_round_trip() {
        let records = vec![
            sample_m2ix(),
            Ms2Record {
                precursor_mz: f64::NAN,
                iso_lo: f32::NAN,
                iso_hi: f32::NAN,
                parent_index: MS2_NO_PARENT,
                window: 3,
                charge: 0,
                flags: MS2_FLAG_TARGET,
                block: MS2_NO_BLOCK,
                first_peak: 0,
                n_peaks: 0,
                precursor_intensity: f32::NAN,
                ..sample_m2ix()
            },
        ];
        let b = encode_m2ix(&records);
        assert_eq!(b.len(), 8 + 2 * 56);
        let d = decode_m2ix(&b).unwrap();
        assert_eq!(d.len(), 2);
        for (a, e) in d.iter().zip(&records) {
            assert_eq!(a.rt.to_bits(), e.rt.to_bits());
            assert_eq!(a.precursor_mz.to_bits(), e.precursor_mz.to_bits());
            assert_eq!(a.iso_lo.to_bits(), e.iso_lo.to_bits());
            assert_eq!(a.collision_energy.to_bits(), e.collision_energy.to_bits());
            assert_eq!(a.spectrum_index, e.spectrum_index);
            assert_eq!(a.parent_index, e.parent_index);
            assert_eq!(a.window, e.window);
            assert_eq!(a.charge, e.charge);
            assert_eq!(a.flags, e.flags);
            assert_eq!(a.block, e.block);
            assert_eq!(a.first_peak, e.first_peak);
            assert_eq!(a.n_peaks, e.n_peaks);
        }
        assert!(decode_m2ix(&b[..b.len() - 1]).is_err());
    }

    #[test]
    fn m2ix_padded_record_size_decodes_the_same() {
        // record_size 64 (8 unknown bytes per record) must decode (K2b rule A2).
        let records = vec![sample_m2ix()];
        let plain = encode_m2ix(&records);
        let mut padded = plain[..8].to_vec();
        padded[4] = 64;
        for r in &records {
            padded.extend_from_slice(&r.encode());
            padded.extend_from_slice(&[0u8; 8]);
        }
        let d = decode_m2ix(&padded).unwrap();
        assert_eq!(d[0].rt.to_bits(), records[0].rt.to_bits());
        assert_eq!(
            d[0].collision_energy.to_bits(),
            records[0].collision_energy.to_bits()
        );
        assert_eq!(d[0].flags, records[0].flags);
        // smaller record size refused
        let mut small = plain.clone();
        small[4] = 48;
        assert!(matches!(
            decode_m2ix(&small),
            Err(FormatError::BadRecordSize {
                section: "M2IX",
                expected: 56,
                got: 48
            })
        ));
    }

    #[test]
    fn m2wn_round_trip() {
        let windows = vec![
            DiaWindow {
                lo: 400.0,
                hi: 420.0,
            },
            DiaWindow {
                lo: 420.0,
                hi: 440.0,
            },
        ];
        let b = encode_m2wn(&windows);
        assert_eq!(b.len(), 8 + 2 * 16);
        assert_eq!(decode_m2wn(&b).unwrap(), windows);
        assert!(decode_m2wn(&b[..b.len() - 2]).is_err());
    }

    #[test]
    fn m2bk_round_trip() {
        let blocks = vec![
            Ms2Block {
                offset: 1_099_511_627_776,
                length: 123_456,
                raw_length: 654_321,
                first_spectrum: 0,
                spectrum_count: 2048,
                peak_count: 999_999,
                encoding: 1,
            },
            Ms2Block {
                offset: 0,
                length: 0,
                raw_length: 0,
                first_spectrum: 2048,
                spectrum_count: 1,
                peak_count: 1,
                encoding: 0,
            },
        ];
        let b = encode_m2bk(&blocks);
        assert_eq!(b.len(), 8 + 2 * 32);
        assert_eq!(&b[8 + 32 - 3..8 + 32], &[0, 0, 0]); // 3 zero bytes
        assert_eq!(decode_m2bk(&b).unwrap(), blocks);
        assert!(decode_m2bk(&b[..b.len() - 1]).is_err());
    }

    fn sample_tile_record() -> TileRecord {
        TileRecord {
            offset: 1_099_511_627_776, // > 2^40, exercises u64
            length: 12_345,
            raw_length: 54_321,
            kind: TILE_KIND_GRID,
            encoding: 1,
            level: 3,
            first_child: 7,
            child_count: 4,
            grid_w: consts::GRID_W,
            grid_h: 40,
            mz_min: 100.5,
            mz_max: 999.75,
            rt_min: 12.25,
            rt_max: 60.5,
            max_intensity: 1.5e7,
            n_points: 987_654,
        }
    }

    #[test]
    fn tidx_padded_record_size_decodes_the_same() {
        // K2b rule A2: record_size 96 (16 extra padding bytes per record) must
        // decode to exactly the same records as the unpadded section.
        let records = vec![sample_tile_record(), {
            let mut r = sample_tile_record();
            r.kind = TILE_KIND_EXACT;
            r.child_count = 0;
            r.first_child = NO_CHILD;
            r
        }];
        let plain = encode_tidx(1, &records);
        let mut padded: Vec<u8> = plain[..16].to_vec();
        padded[8] = 96; // record_size
        padded[12] = 0;
        for r in &records {
            padded.extend_from_slice(&r.encode());
            padded.extend_from_slice(&[0u8; 16]); // future fields
        }
        let (roots, decoded) = decode_tidx(&padded).unwrap();
        assert_eq!(roots, 1);
        assert_eq!(decoded, records);
    }

    #[test]
    fn tidx_round_trip() {
        let records = vec![
            sample_tile_record(),
            TileRecord {
                first_child: NO_CHILD,
                child_count: 0,
                kind: TILE_KIND_EXACT,
                ..sample_tile_record()
            },
        ];
        let b = encode_tidx(1, &records);
        assert_eq!(b.len(), 16 + 2 * consts::TIDX_RECORD_SIZE as usize);
        let (roots, decoded) = decode_tidx(&b).unwrap();
        assert_eq!(roots, 1);
        assert_eq!(decoded, records);
    }

    #[test]
    fn tidx_bad_inputs() {
        let good = encode_tidx(1, &[sample_tile_record()]);
        // truncated record
        assert!(decode_tidx(&good[..good.len() - 1]).is_err());
        // wrong declared tile_count
        let mut b = good.clone();
        b[0] = 2;
        assert!(decode_tidx(&b).is_err());
        // wrong record_size
        let mut b = good.clone();
        b[8] = 64;
        assert!(matches!(
            decode_tidx(&b),
            Err(FormatError::BadRecordSize { .. })
        ));
        // K2b rule A4: an unknown kind byte is kept, not refused here;
        // the tile reader decides per tile.
        let mut b = good.clone();
        b[16 + 16] = 5;
        let (roots, recs) = decode_tidx(&b).unwrap();
        assert_eq!(roots, 1);
        assert_eq!(recs[0].kind, 5);
        // root_count > tile_count
        let mut b = good.clone();
        b[4] = 2;
        assert!(decode_tidx(&b).is_err());
    }

    #[test]
    fn scan_round_trip() {
        let records = vec![
            ScanRecord {
                rt: 12.25,
                rt_end: 12.85,
                spectrum_index: 0,
                n_points: 12_345,
                tic: 1.5e6,
                flags: 3,
            },
            ScanRecord {
                rt: 12.85,
                rt_end: 13.45,
                spectrum_index: 4,
                n_points: 0,
                tic: 0.0,
                flags: 0, // an old file: flags not valid
            },
        ];
        let b = encode_scans(&records);
        assert_eq!(b.len(), 8 + 2 * consts::SCAN_RECORD_SIZE as usize);
        assert_eq!(decode_scans(&b).unwrap(), records);
        assert!(decode_scans(&b[..b.len() - 1]).is_err());
        let mut bad = b.clone();
        bad[4] = 16; // record_size
        assert!(matches!(
            decode_scans(&bad),
            Err(FormatError::BadRecordSize { .. })
        ));
    }

    #[test]
    fn scans_padded_record_size_decodes_the_same() {
        // K2b rule A2: record_size 40 (8 extra bytes per record) still decodes.
        let records = vec![ScanRecord {
            rt: 1.5,
            rt_end: 2.5,
            spectrum_index: 3,
            n_points: 7,
            tic: 2.0,
            flags: 3,
        }];
        let plain = encode_scans(&records);
        let mut padded = plain[..8].to_vec();
        padded[4] = 40; // record_size
        padded[5] = 0;
        for r in &records {
            padded.extend_from_slice(&r.encode());
            padded.extend_from_slice(&[0u8; 8]); // future fields
        }
        assert_eq!(decode_scans(&padded).unwrap(), records);
    }

    #[test]
    fn scan_mode_helper() {
        // K2b part B: valid flags decide; otherwise the file mode, Mixed = profile.
        let base = ScanRecord {
            flags: 3,
            rt: 0.0,
            rt_end: 0.0,
            spectrum_index: 0,
            n_points: 0,
            tic: 0.0,
        };
        let centroid = SpectrumMode::Centroid;
        let profile = SpectrumMode::Profile;
        let mixed = SpectrumMode::Mixed;
        let mut r = base;
        r.flags = 1; // valid, profile
        assert_eq!(scan_mode(&r, centroid), profile);
        r.flags = 3; // valid, centroid
        assert_eq!(scan_mode(&r, profile), centroid);
        r.flags = 0; // old file: fall back to the file mode
        assert_eq!(scan_mode(&r, centroid), centroid);
        assert_eq!(scan_mode(&r, mixed), profile);
    }

    #[test]
    fn grid_round_trip() {
        let t = GridTile::new(
            4,
            3,
            vec![0.1, 0.2, 0.3],
            vec![0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0],
        )
        .unwrap();
        let b = t.encode();
        assert_eq!(b.len(), 8 + 4 * (3 + 12));
        assert_eq!(GridTile::decode(&b).unwrap(), t);
    }

    #[test]
    fn grid_bad_inputs() {
        let t = GridTile::new(2, 2, vec![0.0, 1.0], vec![1.0, 2.0, 3.0, 4.0]).unwrap();
        let b = t.encode();
        assert!(GridTile::decode(&b[..b.len() - 1]).is_err());
        let mut bad = b.clone();
        bad[0] = 3; // w now 3, but only 4 values follow
        assert!(GridTile::decode(&bad).is_err());
        let mut zero = b.clone();
        zero[2] = 0; // h = 0
        assert!(matches!(
            GridTile::decode(&zero),
            Err(FormatError::EmptyGrid)
        ));
        assert!(GridTile::new(1, 1, vec![], vec![]).is_err());
        assert!(GridTile::new(1, 1, vec![0.0], vec![0.0, 0.0]).is_err());
        // huge w*h cannot overflow
        let mut huge = Vec::new();
        huge.extend_from_slice(&65535u16.to_le_bytes());
        huge.extend_from_slice(&65535u16.to_le_bytes());
        huge.extend_from_slice(&0u32.to_le_bytes());
        assert!(GridTile::decode(&huge).is_err());
    }

    fn sample_exact() -> ExactTile {
        ExactTile {
            scans: vec![
                ExactScan {
                    scan_id: 3,
                    point_offset: 0,
                    point_count: 2,
                },
                ExactScan {
                    scan_id: 9,
                    point_offset: 2,
                    point_count: 1,
                },
            ],
            mz: vec![100.25, 200.5, 300.75],
            intensity: vec![1.0, 2.5, -3.25],
            ghost_mz: Vec::new(),
            ghost_intensity: Vec::new(),
        }
    }

    #[test]
    fn exact_round_trip_with_padding() {
        let t = sample_exact();
        let b = t.encode();
        // 8 + 2*12 = 32 -> already a multiple of 8; check a case with padding too:
        assert_eq!(b.len(), 8 + 24 + 3 * 8 + 3 * 4);
        assert_eq!(ExactTile::decode(&b).unwrap(), t);
        let t1 = ExactTile {
            scans: vec![ExactScan {
                scan_id: 0,
                point_offset: 0,
                point_count: 1,
            }],
            mz: vec![1.0],
            intensity: vec![2.0],
            ghost_mz: Vec::new(),
            ghost_intensity: Vec::new(),
        };
        let b1 = t1.encode();
        // 8 + 12 = 20 -> padded with 4 zeros to 24, then 8 + 4 bytes of point data.
        assert_eq!(&b1[20..24], &[0, 0, 0, 0]);
        assert_eq!(b1.len(), 24 + 8 + 4);
        assert_eq!(ExactTile::decode(&b1).unwrap(), t1);
        let t0 = ExactTile {
            scans: vec![],
            mz: vec![],
            intensity: vec![],
            ghost_mz: Vec::new(),
            ghost_intensity: Vec::new(),
        };
        assert_eq!(ExactTile::decode(&t0.encode()).unwrap(), t0);
    }

    #[test]
    fn exact_bad_inputs() {
        let t = sample_exact();
        let b = t.encode();
        assert!(ExactTile::decode(&b[..b.len() - 1]).is_err());
        // scan ids not ascending
        let mut t2 = sample_exact();
        t2.scans[1].scan_id = 3;
        assert!(matches!(
            ExactTile::decode(&t2.encode()),
            Err(FormatError::ScanNotAscending)
        ));
        // point range exceeds n_points
        let mut t3 = sample_exact();
        t3.scans[1].point_offset = 3;
        t3.scans[1].point_count = 1;
        assert!(matches!(
            ExactTile::decode(&t3.encode()),
            Err(FormatError::PointRangeOutOfTile { .. })
        ));
        // trailing garbage
        let mut b2 = b.clone();
        b2.extend_from_slice(&[0; 4]);
        assert!(ExactTile::decode(&b2).is_err());
        // bad padding byte
        let t4 = ExactTile {
            scans: vec![ExactScan {
                scan_id: 0,
                point_offset: 0,
                point_count: 0,
            }],
            mz: vec![],
            intensity: vec![],
            ghost_mz: Vec::new(),
            ghost_intensity: Vec::new(),
        };
        let mut b4 = t4.encode();
        let pad = 8 + 12; // first padding position
        b4[pad] = 1;
        assert!(ExactTile::decode(&b4).is_err());
    }

    #[test]
    fn exact_round_trip_with_ghosts() {
        let t = ExactTile {
            scans: vec![
                ExactScan {
                    scan_id: 1,
                    point_offset: 0,
                    point_count: 1,
                },
                ExactScan {
                    scan_id: 2,
                    point_offset: 1,
                    point_count: 1,
                },
                ExactScan {
                    scan_id: 3,
                    point_offset: 2,
                    point_count: 1,
                },
            ],
            mz: vec![100.0, 200.0, 300.0],
            intensity: vec![5.0, 6.0, 7.0],
            ghost_mz: vec![101.5, f64::NAN, 300.25],
            ghost_intensity: vec![1.5, 0.0, 2.25],
        };
        let b = t.encode();
        let d = ExactTile::decode(&b).unwrap();
        assert_eq!(d.scans, t.scans);
        assert_eq!(d.mz, t.mz);
        assert_eq!(d.intensity, t.intensity);
        assert_eq!(d.ghost_mz.len(), 3);
        assert_eq!(d.ghost_intensity, t.ghost_intensity);
        for (a, e) in d.ghost_mz.iter().zip(&t.ghost_mz) {
            assert_eq!(a.to_bits(), e.to_bits());
        }
    }

    #[test]
    fn exact_old_format_has_empty_ghosts() {
        let t = sample_exact();
        let d = ExactTile::decode(&t.encode()).unwrap();
        assert!(d.ghost_mz.is_empty());
        assert!(d.ghost_intensity.is_empty());
    }

    #[test]
    fn exact_extra_byte_after_ghosts_is_error() {
        let t = ExactTile {
            scans: vec![ExactScan {
                scan_id: 0,
                point_offset: 0,
                point_count: 1,
            }],
            mz: vec![1.0],
            intensity: vec![2.0],
            ghost_mz: vec![f64::NAN],
            ghost_intensity: vec![0.0],
        };
        let mut b = t.encode();
        b.push(0);
        assert!(ExactTile::decode(&b).is_err());
    }

    #[test]
    fn compress_decompress_round_trip() {
        let data: Vec<u8> = (0..50_000u32)
            .flat_map(|i| (i * 7919).to_le_bytes())
            .collect();
        let z = compress(&data);
        assert_eq!(z[0], 0x78); // zlib header byte, as fflate.unzlibSync expects
        assert_eq!(u16::from_be_bytes([z[0], z[1]]) % 31, 0); // zlib header checksum
        assert!(z.len() < data.len()); // the pattern compresses
        assert_eq!(decompress(&z, data.len()).unwrap(), data);
    }

    #[test]
    fn decompress_detects_corruption_and_wrong_length() {
        let data = vec![7u8; 1000];
        let z = compress(&data);
        assert!(decompress(&z, 999).is_err());
        assert!(decompress(&z, 1001).is_err());
        assert!(decompress(&z[..4], 1000).is_err());
        let mut bad = z.clone();
        bad[3] ^= 0xFF;
        assert!(decompress(&bad, 1000).is_err());
        assert!(decompress(b"definitely not zlib", 10).is_err());
    }

    #[test]
    fn truncated_sections_never_panic() {
        // Every decoder must survive any truncation of any encoded sample.
        let samples: Vec<Vec<u8>> = vec![
            sample_header().encode(),
            encode_dir(&[DirEntry {
                tag: TAG_SCAN,
                encoding: ENCODING_ZLIB,
                offset: 9,
                length: 8,
                raw_length: 32,
            }]),
            encode_tidx(1, &[sample_tile_record()]),
            encode_scans(&[ScanRecord {
                rt: 1.0,
                rt_end: 2.0,
                spectrum_index: 0,
                n_points: 1,
                tic: 1.0,
                flags: 3,
            }]),
            GridTile::new(2, 2, vec![0.0, 1.0], vec![1.0, 2.0, 3.0, 4.0])
                .unwrap()
                .encode(),
            sample_exact().encode(),
        ];
        for s in &samples {
            for cut in 0..s.len() {
                let _ = (
                    Header::decode(&s[..cut]),
                    decode_dir(&s[..cut]),
                    decode_tidx(&s[..cut]),
                    decode_scans(&s[..cut]),
                    GridTile::decode(&s[..cut]),
                    ExactTile::decode(&s[..cut]),
                );
            }
        }
    }

    // --- packed (encoding 2) payload tests (PLAN_COMPRESS P2) ------------------------

    #[test]
    fn packed_exact_round_trip_lossless_and_ghosts() {
        use crate::pack::{self, IntensityStorage};
        // sample_exact: m/z are exact f32, one negative intensity
        let t = sample_exact();
        let b = encode_exact_packed(&t, IntensityStorage::Lossless);
        assert_eq!(b[0], PACK_VERSION);
        assert_eq!(b[1], pack::MZ_KIND_F32);
        assert_eq!(b[2], pack::INT_KIND_LOSSLESS);
        assert_eq!(b[3] & 1, 0);
        assert_eq!(decode_exact_packed(&b).unwrap(), t);

        // f64 m/z column + log intensities + ghost arrays
        let t2 = ExactTile {
            scans: vec![
                ExactScan {
                    scan_id: 5,
                    point_offset: 0,
                    point_count: 3,
                },
                ExactScan {
                    scan_id: 6,
                    point_offset: 3,
                    point_count: 2,
                },
            ],
            mz: vec![100.25, 200.5, 300.75, 400.9999999999999, 500.1],
            intensity: vec![1.0, 2.5, 4.0, 8.0, 16.0],
            ghost_mz: vec![600.5, 700.25],
            ghost_intensity: vec![3.5, 9.25],
        };
        let b = encode_exact_packed(&t2, IntensityStorage::Log { rel_error: 0.001 });
        assert_eq!(b[1], pack::MZ_KIND_F64);
        assert_eq!(b[2], pack::INT_KIND_LOG16);
        assert_eq!(b[3] & 1, 1);
        let d = decode_exact_packed(&b).unwrap();
        assert_eq!(d.mz, t2.mz); // lossless m/z, bit-identical
        assert_eq!(d.ghost_mz, t2.ghost_mz);
        assert_eq!(d.ghost_intensity, t2.ghost_intensity);
        let bound = 0.001 + 2f64.powi(-24) + 1e-15;
        for (o, v) in t2.intensity.iter().zip(d.intensity.iter()) {
            assert!(
                (f64::from(*v) / f64::from(*o) - 1.0).abs() <= bound,
                "{o} -> {v}"
            );
        }

        // log16 falls back to lossless (negative value), still a valid tile
        let b = encode_exact_packed(&t, IntensityStorage::Log { rel_error: 0.001 });
        assert_eq!(b[2], pack::INT_KIND_LOSSLESS);
        assert_eq!(decode_exact_packed(&b).unwrap(), t);
    }

    #[test]
    fn packed_grid_round_trip_log_and_fallback() {
        use crate::pack;
        let g = GridTile::new(
            4,
            3,
            vec![1.0, 2.0, 3.0],
            (1..13).map(|i| i as f32).collect(),
        )
        .unwrap();
        let b = encode_grid_packed(&g);
        assert_eq!(b[0], PACK_VERSION);
        assert_eq!(b[1], pack::INT_KIND_LOG16);
        assert_eq!(&b[2..4], &[0, 0]); // reserved
        let d = decode_grid_packed(&b).unwrap();
        assert_eq!((d.w, d.h), (4, 3));
        assert_eq!(d.row_rt, g.row_rt);
        let bound = 0.001 + 2f64.powi(-24) + 1e-15;
        for (o, v) in g.value.iter().zip(d.value.iter()) {
            assert!(
                (f64::from(*v) / f64::from(*o) - 1.0).abs() <= bound,
                "{o} -> {v}"
            );
        }
        // wide range -> val_kind 0, exact
        let g2 = GridTile::new(2, 2, vec![0.0, 1.0], vec![1e-30, 1e30, 2.0, 3.0]).unwrap();
        let b = encode_grid_packed(&g2);
        assert_eq!(b[1], pack::INT_KIND_LOSSLESS);
        assert_eq!(decode_grid_packed(&b).unwrap(), g2);
        // all-zero grid -> lossless fallback, exact
        let g3 = GridTile::new(2, 1, vec![0.0], vec![0.0, 0.0]).unwrap();
        assert_eq!(encode_grid_packed(&g3)[1], pack::INT_KIND_LOSSLESS);
        assert_eq!(decode_grid_packed(&encode_grid_packed(&g3)).unwrap(), g3);
    }

    #[test]
    fn packed_ms2_round_trip_both_column_kinds() {
        use crate::pack::{self, IntensityStorage};
        let mz: Vec<f64> = (0..200).map(|i| 200.0 + i as f64 * 0.5).collect(); // exact f32
        let ints: Vec<f32> = (1..201).map(|i| i as f32).collect();
        let b = encode_ms2_packed(&mz, &ints, IntensityStorage::Log { rel_error: 0.001 });
        assert_eq!(b[0], PACK_VERSION);
        assert_eq!(b[1], pack::MZ_KIND_F32);
        assert_eq!(b[2], pack::INT_KIND_LOG16);
        assert_eq!(b[3], 0);
        let (dm, di) = decode_ms2_packed(200, &b).unwrap();
        assert_eq!(dm, mz);
        let bound = 0.001 + 2f64.powi(-24) + 1e-15;
        for (o, v) in ints.iter().zip(di.iter()) {
            assert!(
                (f64::from(*v) / f64::from(*o) - 1.0).abs() <= bound,
                "{o} -> {v}"
            );
        }
        let b = encode_ms2_packed(&mz, &ints, IntensityStorage::Lossless);
        assert_eq!(b[2], pack::INT_KIND_LOSSLESS);
        let (dm, di) = decode_ms2_packed(200, &b).unwrap();
        assert_eq!(dm, mz);
        assert_eq!(di, ints);
    }

    #[test]
    fn packed_payload_errors_are_clear() {
        // pack_version 2 -> "newer packing" naming the version (1.2)
        let fake = vec![2u8, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        for msg in [
            decode_exact_packed(&fake)
                .map(|_| ())
                .unwrap_err()
                .to_string(),
            decode_ms2_packed(0, &fake)
                .map(|_| ())
                .unwrap_err()
                .to_string(),
        ] {
            assert!(msg.contains("stored in a newer packing (2)"), "{msg}");
        }
        let g = encode_grid_packed(&GridTile::new(2, 1, vec![0.0], vec![1.0, 2.0]).unwrap());
        let msg = format!("{}", decode_grid_packed(&vec![2u8; g.len()]).unwrap_err());
        assert!(msg.contains("stored in a newer packing (2)"), "{msg}");
        // inflated length must equal the implied size exactly
        let mut bad = encode_ms2_packed(
            &[1.0, 2.0],
            &[1.0, 2.0],
            crate::pack::IntensityStorage::Lossless,
        );
        bad.push(0);
        assert!(matches!(
            decode_ms2_packed(2, &bad),
            Err(FormatError::PackedLengthMismatch {
                got: _,
                expected: _
            })
        ));
        // a header that promises more than the buffer holds
        assert!(matches!(
            decode_ms2_packed(9, &[1, 1, 0, 0, 9, 0, 0, 0]),
            Err(FormatError::PackedLengthMismatch { .. })
        ));
        // peak_count in the payload must match the M2BK record
        let good = encode_ms2_packed(&[1.0], &[1.0], crate::pack::IntensityStorage::Lossless);
        assert!(matches!(
            decode_ms2_packed(2, &good),
            Err(FormatError::CountMismatch { .. })
        ));
    }

    #[test]
    fn meta_storage_key_round_trips() {
        let mut m = meta_samples();
        assert!(m.storage.is_none());
        m.storage = Some(MetaStorage {
            losstype: "scheme1".into(),
            intensity_rel_error: Some(0.001),
            mz: "lossless".into(),
            grid: "log16".into(),
        });
        let b = m.encode().unwrap();
        let text = String::from_utf8(b.clone()).unwrap();
        assert!(text.contains("\"losstype\":\"scheme1\""), "{text}");
        assert!(text.contains("\"intensity_rel_error\":0.001"));
        assert_eq!(Meta::decode(&b).unwrap(), m);
        // --lossless form: no rel error
        m.storage = Some(MetaStorage {
            losstype: "none".into(),
            intensity_rel_error: None,
            mz: "lossless".into(),
            grid: "log16".into(),
        });
        let b = m.encode().unwrap();
        assert!(!String::from_utf8(b.clone())
            .unwrap()
            .contains("intensity_rel_error"));
        assert_eq!(Meta::decode(&b).unwrap(), m);
    }
}
