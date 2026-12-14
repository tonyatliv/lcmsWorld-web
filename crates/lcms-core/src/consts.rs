// Constants that define the builder algorithm and the on-disk format (PLAN.md Part B5/B4).

/// Grid tiles are always this many columns wide.
pub const GRID_W: u16 = 128;
/// Grid tiles are at most this many rows tall.
pub const GRID_H: u16 = 64;
/// A node with at most this many points becomes an exact tile.
pub const LEAF_MAX_POINTS: usize = 16_384;
/// A strip holds at most this many points before being built.
pub const STRIP_MAX_POINTS: usize = 6_000_000;
/// A strip holds at most this many scans before being built.
pub const STRIP_MAX_SCANS: usize = 512;
/// Kept for old callers; the root pyramid always merges in pairs (PLAN_FIX5).
pub const ROOT_FANOUT: usize = 2;
/// Every strip is cut into this many equal m/z slices; each slice is the root of its
/// own tile tree, and the root pyramid merges slices both in time and in m/z.
pub const STRIP_MZ_SLICES: usize = 8;
/// While there are more than this many roots, the pyramid is merged.
pub const ROOT_MAX: usize = 8;
/// Maximum node recursion depth.
pub const MAX_DEPTH: u16 = 24;
/// zlib compression level for tile payloads and tail sections.
pub const TILE_ZLIB_LEVEL: u32 = 4;

/// File format version (`.lcms` v1).
pub const FORMAT_VERSION: u32 = 1;
/// K2b: minor format version. Readers accept ANY minor version of a known major
/// version; the builder writes this one. Old files have 0.
/// MS2 plan 1.2: minor 2 adds SIDS/M2IX/M2WN/M2BK, header generation/dir_crc32
/// and the META acquisition/ms1_selection/ms2 keys.
/// PLAN_MOBILITY Part 1: minor 4 adds optional MOBX/MOIM and META.mobility.
pub const FORMAT_MINOR: u32 = 4;
/// Header size in bytes.
pub const HEADER_SIZE: usize = 64;
/// Directory entry size in bytes.
pub const DIR_ENTRY_SIZE: usize = 32;
/// TIDX record size in bytes.
pub const TIDX_RECORD_SIZE: u32 = 80;
/// SCAN record size in bytes.
pub const SCAN_RECORD_SIZE: u32 = 32;
/// MS2 plan 1.5: SIDS records are variable-length (record_size marker 0).
pub const SIDS_RECORD_SIZE: u32 = 0;
/// MS2 index record size in bytes.
pub const M2IX_RECORD_SIZE: u32 = 56;
/// DIA window table record size in bytes.
pub const M2WN_RECORD_SIZE: u32 = 16;
/// MS2 peak block table record size in bytes.
pub const M2BK_RECORD_SIZE: u32 = 32;
/// Mobility frame index record size in bytes (PLAN_MOBILITY 1.3).
pub const MOBX_RECORD_SIZE: u32 = 32;
/// MS2 peak block closes at 2048 spectra or 1,000,000 peaks (MS2 plan 1.5).
pub const M2BK_MAX_SPECTRA: usize = 2048;
pub const M2BK_MAX_PEAKS: usize = 1_000_000;
/// SIDS native IDs longer than this are cut (MS2 plan 1.5).
pub const SIDS_MAX_ID_BYTES: usize = 1000;
/// The DDA/DIA decision buffers this many MS2 spectra with isolation bounds (1.6).
pub const MS2_DECIDE_BUFFER: usize = 500;
/// MS1 type selection buffers this many MS1 scans (1.8).
pub const MS1_TYPE_BUFFER: usize = 50;
/// m/z window width for the top-N MS2 peak filter (1.7).
pub const MS2_WINDOW_MZ: f64 = 100.0;
