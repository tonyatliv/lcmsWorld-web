// The `.lcms` v1 file format: header, directory, META, TIDX, SCAN and tile payloads
// (PLAN.md Part B4, normative). All multi-byte values are little-endian.

use std::io::Read;

use flate2::read::ZlibDecoder;
use miniz_oxide::deflate::core::CompressorOxide;
use miniz_oxide::deflate::stream::deflate;
use miniz_oxide::{DataFormat, MZFlush, MZStatus};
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
    #[error("mobility block: varint runs past the end")]
    MobilityVarintEof,
    #[error("mobility block: varint longer than 5 bytes")]
    MobilityVarintTooLong,
    #[error("mobility block: varint above u32")]
    MobilityVarintOverflow,
    #[error("mobility frame: array lengths disagree")]
    MobilityArrayLength,
    #[error("mobility frame: scan {scan} has {count} points (> 65535)")]
    MobilityScanTooManyPoints { scan: usize, count: u32 },
    #[error("mobility frame: scan {scan}: TOF {tof} not above {prev}")]
    MobilityTofNotAscending { scan: usize, tof: u32, prev: u32 },
    #[error("mobility block: shorter than its header")]
    MobilityHeaderShort,
    #[error("mobility block: scan counts run past the end")]
    MobilityCountsEof,
    #[error("mobility block: scan counts do not add up to n_points")]
    MobilityCountsSum,
    #[error("mobility block: TOF overflow")]
    MobilityTofOverflow,
    #[error("mobility block: {0} bytes left over")]
    MobilityTrailingBytes(usize),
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
/// PLAN_MOBILITY 1.3: mobility frame index.
pub const TAG_MOBX: [u8; 4] = *b"MOBX";
/// PLAN_MOBILITY 1.2: 1/K0 per mobility scan.
pub const TAG_MOIM: [u8; 4] = *b"MOIM";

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

// --- zlib compression --------------------------------------------------------------

/// Wraps `data` in a zlib stream (so browsers and `fflate.unzlibSync` can read it).
///
/// Calls `miniz_oxide` directly with the same 32 KiB streaming chunks as `flate2`'s
/// `rust_backend`, so Cargo feature unification with `timsrust` (`parquet` -> `flate2/zlib-rs`)
/// never alters compressed bytes between native CLI and WASM builds.
pub fn compress(data: &[u8]) -> Vec<u8> {
    let mut comp = Box::<CompressorOxide>::default();
    comp.set_format_and_level(DataFormat::Zlib, consts::TILE_ZLIB_LEVEL as u8);
    let mut out = Vec::new();
    let mut buf = vec![0u8; 32 * 1024];
    let mut rest = data;
    while !rest.is_empty() {
        let res = deflate(&mut comp, rest, &mut buf, MZFlush::None);
        match res.status {
            Ok(MZStatus::Ok | MZStatus::StreamEnd) | Err(miniz_oxide::MZError::Buf) => {
                out.extend_from_slice(&buf[..res.bytes_written]);
                rest = &rest[res.bytes_consumed..];
            }
            Err(e) => panic!("impossible: in-memory zlib compression failed: {e:?}"),
            Ok(s) => panic!("impossible: unexpected deflate status: {s:?}"),
        }
    }
    loop {
        let res = deflate(&mut comp, &[], &mut buf, MZFlush::Finish);
        match res.status {
            Ok(MZStatus::StreamEnd) => {
                out.extend_from_slice(&buf[..res.bytes_written]);
                break;
            }
            Ok(MZStatus::Ok) | Err(miniz_oxide::MZError::Buf) => {
                out.extend_from_slice(&buf[..res.bytes_written]);
            }
            Err(e) => panic!("impossible: in-memory zlib finish failed: {e:?}"),
            Ok(s) => panic!("impossible: unexpected deflate finish status: {s:?}"),
        }
    }
    out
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

mod container;
pub use container::*;
mod meta;
pub use meta::*;
mod tidx;
pub use tidx::*;
mod scan;
pub use scan::*;
mod ms2;
pub use ms2::*;
mod mobility;
pub use mobility::*;
mod tiles;
pub use tiles::*;
mod packed;
pub use packed::*;

#[cfg(test)]
mod tests;
