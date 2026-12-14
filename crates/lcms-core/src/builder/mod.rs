// The `.lcms` builder (PLAN.md Part B5, normative): bounded-memory strips, node
// recursion into grid/exact tiles, root pyramid, breadth-first index at the end.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::error::Error as StdError;
use std::io::Read;
use std::time::Instant;

/// C4 phase timers. `std::time::Instant` panics at runtime on
/// wasm32-unknown-unknown, so the wasm build measures nothing (all phase
/// durations stay 0 there); native builds keep the C4 timing exactly.
struct Timer(Option<Instant>);

#[cfg(not(target_arch = "wasm32"))]
impl Timer {
    fn start() -> Timer {
        Timer(Some(Instant::now()))
    }
    fn elapsed(&self) -> f64 {
        self.0.unwrap().elapsed().as_secs_f64()
    }
}

#[cfg(target_arch = "wasm32")]
impl Timer {
    fn start() -> Timer {
        Timer(None)
    }
    fn elapsed(&self) -> f64 {
        0.0
    }
}

use thiserror::Error;

use crate::consts;
use crate::format::{
    self, DiaWindow, DirEntry, ExactScan, ExactTile, GridTile, Header, Meta, MetaAcquisition,
    MetaMobility, MetaMs1Selection, MetaMs2, MetaOptions, MetaSource, MetaStorage, MobilityInfo,
    MobilityRecord, Ms2Acquisition, Ms2Block, Ms2PeaksMode, Ms2Record, NativeId, ProvisionalInfo,
    ScanRecord, SpectrumMode as MetaMode, TileRecord, ENCODING_RAW, ENCODING_ZLIB,
    FLAG_BUILD_COMPLETE, MS2_FLAG_CENTROID, MS2_FLAG_PEAKS, MS2_FLAG_TARGET, MS2_NO_BLOCK,
    MS2_NO_PARENT, MS2_NO_WINDOW, TAG_M2BK, TAG_M2IX, TAG_M2WN, TAG_META, TAG_MOBX, TAG_MOIM,
    TAG_SCAN, TAG_SIDS, TAG_TIDX, TILE_KIND_EXACT, TILE_KIND_GRID,
};
use crate::mzml::{MzmlReader, Scan, SpectrumMode};
use crate::pack;
use crate::scanstream::ScanStreamReader;

#[derive(Debug, Error)]
pub enum BuildError {
    #[error("input has no MS1 data (no scans with points)")]
    NoMs1Data,
    #[error(
        "spectrum {spectrum_index}: retention time {rt} is not later than the previous scan's"
    )]
    NotSequential { spectrum_index: u32, rt: f64 },
    #[error("input source failed: {0}")]
    Source(String),
    #[error("write failed: {0}")]
    Io(String),
    #[error("format error: {0}")]
    Format(#[from] format::FormatError),
}

/// Error wrapper so `ScanSource` can carry any reader error (e.g. `MzmlError`).
pub struct SourceError(pub Box<dyn StdError + Send + Sync>);

/// Input side: the builder reads scans through this trait, not the mzML reader directly,
/// so phase 5 can add a pipe source. (PLAN.md S4 step 1.)
pub trait ScanSource {
    fn next_scan(&mut self) -> Result<Option<Scan>, SourceError>;
    /// MS2 plan 1.11: spectra of every level (MS2/MS3 included). The default
    /// falls back to `next_scan`, so pre-MS2 sources keep working.
    fn next_spectrum(&mut self) -> Result<Option<Scan>, SourceError> {
        self.next_scan()
    }
    fn bytes_consumed(&self) -> u64;
    /// K2b part C: JSON object describing the original source file, called once
    /// in `finish()`; `Some` text that parses as an object is stored as the
    /// `SRCM` section. A build never fails because of this text.
    fn source_metadata(&mut self) -> Option<String> {
        None
    }
    /// MS2 plan 1.10: acquisition hints a scan-stream META may carry
    /// (`scan_range`, `planned_rt_max`); the builder copies them into
    /// `META.acquisition`.
    fn acquisition_hint(&self) -> (Option<[f64; 2]>, Option<f64>) {
        (None, None)
    }
    /// MS2 plan 1.7: the source decodes MS2 peak arrays only when asked;
    /// the builder asks once, before reading.
    fn set_ms2_peaks(&mut self, _on: bool) {}
    /// PLAN_MOBILITY 2.1: run-wide ion-mobility metadata when the source produces mobility blocks.
    fn mobility_info(&self) -> Option<MobilityInfo> {
        None
    }
}

impl ScanSource for Box<dyn ScanSource + Send + '_> {
    fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
        (**self).next_scan()
    }
    fn next_spectrum(&mut self) -> Result<Option<Scan>, SourceError> {
        (**self).next_spectrum()
    }
    fn bytes_consumed(&self) -> u64 {
        (**self).bytes_consumed()
    }
    fn source_metadata(&mut self) -> Option<String> {
        (**self).source_metadata()
    }
    fn acquisition_hint(&self) -> (Option<[f64; 2]>, Option<f64>) {
        (**self).acquisition_hint()
    }
    fn set_ms2_peaks(&mut self, on: bool) {
        (**self).set_ms2_peaks(on)
    }
    fn mobility_info(&self) -> Option<MobilityInfo> {
        (**self).mobility_info()
    }
}

impl ScanSource for Box<dyn ScanSource + '_> {
    fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
        (**self).next_scan()
    }
    fn next_spectrum(&mut self) -> Result<Option<Scan>, SourceError> {
        (**self).next_spectrum()
    }
    fn bytes_consumed(&self) -> u64 {
        (**self).bytes_consumed()
    }
    fn source_metadata(&mut self) -> Option<String> {
        (**self).source_metadata()
    }
    fn acquisition_hint(&self) -> (Option<[f64; 2]>, Option<f64>) {
        (**self).acquisition_hint()
    }
    fn set_ms2_peaks(&mut self, on: bool) {
        (**self).set_ms2_peaks(on)
    }
    fn mobility_info(&self) -> Option<MobilityInfo> {
        (**self).mobility_info()
    }
}

impl<R: Read> ScanSource for MzmlReader<R> {
    fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
        crate::mzml::MzmlReader::next_scan(self).map_err(|e| SourceError(Box::new(e)))
    }
    fn next_spectrum(&mut self) -> Result<Option<Scan>, SourceError> {
        crate::mzml::MzmlReader::next_spectrum(self).map_err(|e| SourceError(Box::new(e)))
    }
    fn bytes_consumed(&self) -> u64 {
        crate::mzml::MzmlReader::bytes_consumed(self)
    }
    fn set_ms2_peaks(&mut self, on: bool) {
        crate::mzml::MzmlReader::set_ms2_peaks(self, on);
    }
}

impl<R: Read> ScanSource for ScanStreamReader<R> {
    fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
        ScanStreamReader::next_scan(self).map_err(|e| SourceError(Box::new(e)))
    }
    fn next_spectrum(&mut self) -> Result<Option<Scan>, SourceError> {
        ScanStreamReader::next_spectrum(self).map_err(|e| SourceError(Box::new(e)))
    }
    fn bytes_consumed(&self) -> u64 {
        ScanStreamReader::bytes_consumed(self)
    }
    // K2b part C: the stream's META record text is the source metadata verbatim.
    fn source_metadata(&mut self) -> Option<String> {
        self.metadata().map(|s| s.to_string())
    }
    fn acquisition_hint(&self) -> (Option<[f64; 2]>, Option<f64>) {
        ScanStreamReader::acquisition_hint(self)
    }
}

/// Output side: neither the builder nor the format assumes a filesystem.
pub trait Sink {
    fn write_at(&mut self, offset: u64, data: &[u8]) -> Result<(), BuildError>;
    fn truncate(&mut self, len: u64) -> Result<(), BuildError>;
}

/// In-memory sink for tests.
#[derive(Debug, Default)]
pub struct VecSink {
    pub bytes: Vec<u8>,
}

impl Sink for VecSink {
    fn write_at(&mut self, offset: u64, data: &[u8]) -> Result<(), BuildError> {
        let start = offset as usize;
        let end = start + data.len();
        if end > self.bytes.len() {
            self.bytes.resize(end, 0);
        }
        self.bytes[start..end].copy_from_slice(data);
        Ok(())
    }

    fn truncate(&mut self, len: u64) -> Result<(), BuildError> {
        self.bytes.truncate(len as usize);
        Ok(())
    }
}

/// Native filesystem sink.
#[cfg(not(target_arch = "wasm32"))]
pub struct FileSink {
    file: std::fs::File,
}

#[cfg(not(target_arch = "wasm32"))]
impl FileSink {
    pub fn create(path: &std::path::Path) -> Result<FileSink, BuildError> {
        let file = std::fs::File::create(path).map_err(|e| BuildError::Io(e.to_string()))?;
        Ok(FileSink { file })
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Sink for FileSink {
    fn write_at(&mut self, offset: u64, data: &[u8]) -> Result<(), BuildError> {
        use std::io::{Seek, SeekFrom, Write};
        self.file
            .seek(SeekFrom::Start(offset))
            .map_err(|e| BuildError::Io(e.to_string()))?;
        self.file
            .write_all(data)
            .map_err(|e| BuildError::Io(e.to_string()))?;
        Ok(())
    }

    fn truncate(&mut self, len: u64) -> Result<(), BuildError> {
        use std::io::Write;
        self.file
            .flush()
            .map_err(|e| BuildError::Io(e.to_string()))?;
        self.file
            .set_len(len)
            .map_err(|e| BuildError::Io(e.to_string()))?;
        Ok(())
    }
}

/// MS2 plan 1.7: how MS2 peaks are stored (`--ms2 off|top|top:N|all`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ms2Mode {
    /// `M2IX` and `SIDS` are written, but no peaks and no `M2BK`.
    Off,
    /// Top N peaks per 100 m/z window; None = 20 (DDA/unknown) or 50 (DIA).
    Top(Option<u32>),
    /// Every peak except exact zeros.
    All,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BuilderOptions {
    pub source_name: String,
    pub source_size_bytes: u64,
    /// Drop points with intensity below this value (sets `faithful = false`).
    pub min_intensity: Option<f32>,
    // Overridable constants (tests use small values); defaults are in consts.
    pub strip_max_points: usize,
    pub strip_max_scans: usize,
    pub leaf_max_points: usize,
    pub max_depth: u16,
    pub grid_w: u16,
    pub grid_h: u16,
    pub root_fanout: usize,
    pub root_max: usize,
    /// m/z slices per strip (PLAN_FIX5). 1 = one full-width root per strip.
    pub strip_mz_slices: usize,
    /// MS2 plan 1.7: MS2 peak storage mode.
    pub ms2: Ms2Mode,
    /// MS2 plan 1.5: block close limits (overridable for tests).
    pub m2bk_max_spectra: usize,
    pub m2bk_max_peaks: usize,
    /// PLAN_COMPRESS 1.5: intensity storage for tiles and MS2 blocks
    /// (grids are always log-scaled).
    pub intensity: pack::IntensityStorage,
    /// Test-only: force the tile/block payload encoding (1 = the pre-P3
    /// encoding, for bit-identity tests). None = encoding 2 (PLAN_COMPRESS).
    pub encoding_override: Option<u8>,
    /// PLAN_MOBILITY 2.1: store mobility blocks and MOBX/MOIM sections when present (default true).
    pub mobility: bool,
}

impl Default for BuilderOptions {
    fn default() -> Self {
        BuilderOptions {
            source_name: "unknown".to_string(),
            source_size_bytes: 0,
            min_intensity: None,
            strip_max_points: consts::STRIP_MAX_POINTS,
            strip_max_scans: consts::STRIP_MAX_SCANS,
            leaf_max_points: consts::LEAF_MAX_POINTS,
            max_depth: consts::MAX_DEPTH,
            grid_w: consts::GRID_W,
            grid_h: consts::GRID_H,
            root_fanout: consts::ROOT_FANOUT,
            root_max: consts::ROOT_MAX,
            strip_mz_slices: consts::STRIP_MZ_SLICES,
            ms2: Ms2Mode::Top(None),
            m2bk_max_spectra: consts::M2BK_MAX_SPECTRA,
            m2bk_max_peaks: consts::M2BK_MAX_PEAKS,
            intensity: pack::IntensityStorage::Log {
                rel_error: pack::SCHEME1_REL_ERROR,
            },
            encoding_override: None,
            mobility: true,
        }
    }
}

/// K3 step 1: wall-clock seconds spent in each phase of the build, for
/// `lcms build --timing`.
#[derive(Debug, Clone, Copy, Default, PartialEq, serde::Serialize)]
pub struct BuildTiming {
    pub read_s: f64,
    pub tiles_s: f64,
    pub compress_s: f64,
    pub write_s: f64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct BuildSummary {
    pub scan_count: u64,
    pub point_count: u64,
    pub tile_count: u64,
    pub root_count: u64,
    pub grid_tiles: u64,
    pub exact_tiles: u64,
    pub max_level: u16,
    pub file_length: u64,
    pub faithful: bool,
    /// K2b part C: true when the source supplied metadata text that is not a
    /// JSON object; the SRCM section was skipped (never fails the build).
    pub srcm_invalid: bool,
    /// K3 step 1: phase timings.
    pub timing: BuildTiming,
    /// MS2 plan: MS2 spectra indexed (M2IX length), blocks written, MS3+ skipped,
    /// MS1 scans skipped by the scan-type selection, bare MS2 ignored.
    pub ms2_spectra: u64,
    pub ms2_blocks: u64,
    pub ms3plus: u64,
    pub ms1_skipped: u64,
    pub ms2_bare: u64,
}

struct StripScan {
    spectrum_index: u32,
    mode: SpectrumMode, // K2b part B: carried to the SCAN record's flags
    rt: f64,
    rt_end: f64,
    mz: Vec<f64>,
    intensity: Vec<f32>,
    mobx_index: Option<usize>,
}

struct NodeDraft {
    kind: u8,
    mz_min: f64,
    mz_max: f64,
    rt_min: f64,
    rt_max: f64,
    max_intensity: f32,
    n_points: u32,
    grid_w: u16,
    grid_h: u16,
    offset: u64,
    length: u32,
    raw_length: u32,
    encoding: u8,
    /// Children: `child_ids[child_start .. child_start + child_count]` of the
    /// owning arena (Builder or SliceOutput). One flat array instead of a heap
    /// Vec per node keeps the per-tile build memory small on huge inputs.
    child_start: u32,
    child_count: u16,
    level: u16,
}

#[derive(Clone)]
struct GridRow {
    start: f64,
    end: f64,
    vals: Vec<f32>,
}

struct NodeRange {
    s0: usize,
    s1: usize,
    lo: f64,
    hi: f64,
}

#[derive(Clone)]
struct RootRep {
    mz_min: f64,
    mz_max: f64,
    rt_min: f64,
    rt_max: f64,
    max_intensity: f32,
    n_points: u64,
    node: usize,
    rows: Vec<GridRow>,
    /// position in the root pyramid: time index (strip number, halved by every time
    /// merge) and m/z column (slice number, halved by every m/z merge)
    ti: usize,
    cj: i64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum StepStatus {
    /// More input may be pulled.
    Working,
    /// A strip was built during this step (checkpoint point).
    StripBuilt,
    /// The input ended; the final partial strip was built.
    InputEnded,
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct CheckpointInfo {
    pub tail_offset: u64,
    pub file_length: u64,
    pub scan_count: u64,
    pub tile_count: u64,
}

struct Builder<S: ScanSource, K: Sink, P: FnMut(u64, u64)> {
    source: S,
    sink: K,
    options: BuilderOptions,
    progress: P,
    payload_pos: u64,
    nodes: Vec<NodeDraft>,
    /// Child-list arena for `nodes` (see `NodeDraft::child_start`).
    child_ids: Vec<u32>,
    scans: Vec<ScanRecord>,
    roots: Vec<RootRep>,
    // current strip (D5: owned so `step` can be incremental)
    strip: Vec<StripScan>,
    strip_points: usize,
    strip_mz_min: f64,
    strip_mz_max: f64,
    // global stats
    mz_min: f64,
    mz_max: f64,
    rt_min: f64,
    last_rt_end: f64,
    intensity_max: f32,
    point_count: u64,
    written_point_count: u64,
    any_profile: bool,
    any_centroid: bool,
    gap_samples: Vec<f32>,
    dropped_points: bool,
    last_scan_rt: Option<f64>,
    prev_strip_last_rt: Option<f64>,
    scans_seen: usize,
    // m/z slice lattice (PLAN_FIX5): slice j covers
    // [slice_lo + j * slice_w, slice_lo + (j + 1) * slice_w). Fixed by the first strip
    // that has points, so the slices of all strips line up exactly.
    slice_lo: f64,
    slice_w: f64,
    strips_built: usize,
    // K2b part C: source metadata for the final tail only (SRCM section)
    srcm: Option<Vec<u8>>,
    srcm_invalid: bool,
    // K3 step 1: phase timings (wall-clock seconds)
    t_read_s: f64,
    t_tiles_s: f64,
    t_compress_s: f64,
    t_write_s: f64,
    // --- MS2 plan 1.5-1.8 -----------------------------------------------------
    /// MS1 scans buffered until the kept type key is decided (1.8).
    ms1_pending: VecDeque<Scan>,
    ms1_key: Option<String>,
    ms1_kept: u64,
    ms1_skipped: u64,
    ms1_others: BTreeMap<String, u64>,
    ms1_first_window: Option<[f64; 2]>,
    /// DDA/DIA decision, made from the first `MS2_DECIDE_BUFFER` MS2 spectra
    /// with isolation bounds (1.6).
    ms2_decided: Option<Ms2Acquisition>,
    ms2_pending: Vec<PendingMs2>,
    ms2_bounds_seen: usize,
    /// Whole-run isolation-pair counts, first-seen order (M2WN at finish).
    ms2_pair_index: HashMap<(u32, u32), usize>,
    ms2_pair_order: Vec<(u32, u32)>,
    ms2_pair_count: Vec<u64>,
    m2ix: Vec<Ms2Record>,
    m2bk: Vec<Ms2Block>,
    open_block: Option<OpenBlock>,
    sids: Vec<NativeId>,
    ms2_peaks_source: u64,
    ms2_peaks_stored: u64,
    ms3plus_seen: u64,
    ms2_bare_seen: u64,
    /// MS2 plan 1.3: header generation, +1 for every tail written.
    generation: u32,
    /// PLAN_MOBILITY 2.1: per-frame mobility block records (MOBX).
    mobx: Vec<MobilityRecord>,
}

/// One MS2 spectrum held until the DDA/DIA decision is made (MS2 plan 1.6).
struct PendingMs2 {
    scan: Scan,
}

/// The open MS2 peak block (MS2 plan 1.5).
struct OpenBlock {
    first_ix: usize,
    mz: Vec<f64>,
    intensity: Vec<f32>,
}

type BoxedProgress = Box<dyn FnMut(u64, u64)>;

/// Resumable, checkpointable build (D5). `build()` is this on rails.
pub struct BuildSession<S: ScanSource, K: Sink> {
    b: Builder<S, K, BoxedProgress>,
}

impl<S: ScanSource, K: Sink> BuildSession<S, K> {
    pub fn new(source: S, sink: K, options: BuilderOptions) -> Self {
        BuildSession {
            b: Builder::new(source, sink, options, Box::new(|_, _| {})),
        }
    }

    pub fn with_progress(
        source: S,
        sink: K,
        options: BuilderOptions,
        progress: impl FnMut(u64, u64) + 'static,
    ) -> Self {
        BuildSession {
            b: Builder::new(source, sink, options, Box::new(progress)),
        }
    }

    /// Pull at most `max_scans` scans, returning early at a strip boundary.
    pub fn step(&mut self, max_scans: usize) -> Result<StepStatus, BuildError> {
        self.b.step(max_scans)
    }

    /// Write a provisional tail and header (D5). Does not change builder state.
    pub fn checkpoint(&mut self) -> Result<CheckpointInfo, BuildError> {
        self.b.checkpoint()
    }

    pub fn finish(mut self) -> Result<BuildSummary, BuildError> {
        self.b.finish()
    }

    /// Take the sink back (use instead of `finish` when the sink is needed after).
    pub fn finish_with_sink(self) -> Result<(BuildSummary, K), BuildError> {
        let mut b = self.b;
        let summary = b.finish()?;
        Ok((summary, b.sink))
    }

    /// The scan source (borrowed): used by tests that inspect reader warnings.
    pub fn source(&self) -> &S {
        &self.b.source
    }

    pub fn bytes_consumed(&self) -> u64 {
        self.b.source.bytes_consumed()
    }

    pub fn scans_done(&self) -> u64 {
        self.b.scans.len() as u64
    }

    /// MS2 plan C6: MS2 index records stored so far (for the progress file).
    pub fn ms2_done(&self) -> u64 {
        self.b.m2ix.len() as u64
    }
}

pub fn build<S: ScanSource, K: Sink, P: FnMut(u64, u64)>(
    source: S,
    sink: K,
    options: &BuilderOptions,
    progress: &mut P,
) -> Result<(BuildSummary, K), BuildError> {
    let mut b = Builder::new(source, sink, options.clone(), progress);
    loop {
        if let StepStatus::InputEnded = b.step(usize::MAX)? {
            break;
        }
    }
    let summary = b.finish()?;
    Ok((summary, b.sink))
}

/// MS1 type keys differ between scans of one scan type in ways that do not
/// matter: Thermo filter strings say `lock` only on scans where the lock mass
/// was found ("FTMS + p NSI Full lock ms [400-1000]" vs "... Full ms ..."), so
/// that token is removed before keys are compared (user check, 2026-11-18:
/// without this a DIA run kept 1186 of 2920 MS1 scans).
pub fn normalize_ms1_key(key: &str) -> String {
    key.split(' ')
        .filter(|t| !t.eq_ignore_ascii_case("lock"))
        .collect::<Vec<_>>()
        .join(" ")
}

/// MS2 plan 1.6 DDA/DIA decision from the buffered spectra's isolation bounds.
/// Bounds are rounded to 0.01 m/z; `w` = distinct pairs, `n` = spectra with bounds.
/// DIA needs the windows to repeat ((w <= 1000 and every pair >= 3 times) or
/// n / w >= 5) AND to tile the m/z range they span: the union of the distinct
/// windows covers at least half of [min lo, max hi]. The coverage test was
/// added after a DDA run (datasetB 2011, +-0.8 m/z windows) picked the same
/// background ions again and again at the start of the gradient: 98 distinct
/// windows in 500 spectra passed the repeat test alone.
pub fn classify_ms2(bounds: &[(f64, f64)]) -> Ms2Acquisition {
    let mut round: HashMap<(i64, i64), u32> = HashMap::new();
    let mut n = 0usize;
    for &(lo, hi) in bounds {
        if lo.is_finite() && hi.is_finite() && hi > lo {
            n += 1;
            *round
                .entry(((lo * 100.0).round() as i64, (hi * 100.0).round() as i64))
                .or_insert(0) += 1;
        }
    }
    let w = round.len();
    if n == 0 || w == 0 {
        return Ms2Acquisition::Unknown;
    }
    let repeats = (w <= 1000 && round.values().all(|c| *c >= 3)) || n / w >= 5;
    if !repeats {
        return Ms2Acquisition::Dda;
    }
    let mut pairs: Vec<(i64, i64)> = round.keys().copied().collect();
    pairs.sort();
    let span = (pairs.iter().map(|p| p.1).max().unwrap() - pairs[0].0) as f64;
    let mut covered = 0i64;
    let (mut cur_lo, mut cur_hi) = pairs[0];
    for &(lo, hi) in &pairs[1..] {
        if lo <= cur_hi {
            cur_hi = cur_hi.max(hi);
        } else {
            covered += cur_hi - cur_lo;
            cur_lo = lo;
            cur_hi = hi;
        }
    }
    covered += cur_hi - cur_lo;
    if span > 0.0 && covered as f64 >= 0.5 * span {
        Ms2Acquisition::Dia
    } else {
        Ms2Acquisition::Dda
    }
}

mod intake;
mod ms2;
mod slice;
mod strips;
use slice::*;

#[cfg(test)]
mod tests;
