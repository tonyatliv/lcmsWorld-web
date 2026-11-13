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
/// The root pyramid groups this many consecutive roots per parent.
pub const ROOT_FANOUT: usize = 4;
/// While there are more than this many roots, the pyramid is merged.
pub const ROOT_MAX: usize = 8;
/// Maximum node recursion depth.
pub const MAX_DEPTH: u16 = 24;
/// zlib compression level for tile payloads and tail sections.
pub const TILE_ZLIB_LEVEL: u32 = 4;

/// File format version (`.lcms` v1).
pub const FORMAT_VERSION: u32 = 1;
/// Header size in bytes.
pub const HEADER_SIZE: usize = 64;
/// Directory entry size in bytes.
pub const DIR_ENTRY_SIZE: usize = 32;
/// TIDX record size in bytes.
pub const TIDX_RECORD_SIZE: u32 = 80;
/// SCAN record size in bytes.
pub const SCAN_RECORD_SIZE: u32 = 32;
