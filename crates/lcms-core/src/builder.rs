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
    MetaMs1Selection, MetaMs2, MetaOptions, MetaSource, MetaStorage, Ms2Acquisition, Ms2Block,
    Ms2PeaksMode, Ms2Record, NativeId, ProvisionalInfo, ScanRecord, SpectrumMode as MetaMode,
    TileRecord, ENCODING_RAW, ENCODING_ZLIB, FLAG_BUILD_COMPLETE, MS2_FLAG_CENTROID,
    MS2_FLAG_PEAKS, MS2_FLAG_TARGET, MS2_NO_BLOCK, MS2_NO_PARENT, MS2_NO_WINDOW, TAG_M2BK,
    TAG_M2IX, TAG_M2WN, TAG_META, TAG_SCAN, TAG_SIDS, TAG_TIDX, TILE_KIND_EXACT, TILE_KIND_GRID,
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
    children: Vec<usize>,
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

impl<S: ScanSource, K: Sink, P: FnMut(u64, u64)> Builder<S, K, P> {
    fn new(mut source: S, sink: K, options: BuilderOptions, progress: P) -> Self {
        // MS2 plan 1.7: decode MS2 peak arrays only when the mode wants them.
        source.set_ms2_peaks(options.ms2 != Ms2Mode::Off);
        Builder {
            source,
            sink,
            options,
            progress,
            payload_pos: consts::HEADER_SIZE as u64,
            nodes: Vec::new(),
            scans: Vec::new(),
            roots: Vec::new(),
            strip: Vec::new(),
            strip_points: 0,
            strip_mz_min: f64::MAX,
            strip_mz_max: f64::MIN,
            mz_min: f64::MAX,
            mz_max: f64::MIN,
            rt_min: 0.0,
            last_rt_end: 0.0,
            intensity_max: 0.0f32,
            point_count: 0,
            written_point_count: 0,
            any_profile: false,
            any_centroid: false,
            gap_samples: Vec::new(),
            dropped_points: false,
            last_scan_rt: None,
            prev_strip_last_rt: None,
            scans_seen: 0,
            slice_lo: 0.0,
            slice_w: 0.0,
            strips_built: 0,
            srcm: None,
            srcm_invalid: false,
            t_read_s: 0.0,
            t_tiles_s: 0.0,
            t_compress_s: 0.0,
            t_write_s: 0.0,
            ms1_pending: VecDeque::new(),
            ms1_key: None,
            ms1_kept: 0,
            ms1_skipped: 0,
            ms1_others: BTreeMap::new(),
            ms1_first_window: None,
            ms2_decided: None,
            ms2_pending: Vec::new(),
            ms2_bounds_seen: 0,
            ms2_pair_index: HashMap::new(),
            ms2_pair_order: Vec::new(),
            ms2_pair_count: Vec::new(),
            m2ix: Vec::new(),
            m2bk: Vec::new(),
            open_block: None,
            sids: Vec::new(),
            ms2_peaks_source: 0,
            ms2_peaks_stored: 0,
            ms3plus_seen: 0,
            ms2_bare_seen: 0,
            generation: 0,
        }
    }

    /// Pull at most `max_scans` scans. Returns early when a strip has been built
    /// or the input has ended (the final partial strip is built before
    /// InputEnded) (D5). MS2 plan 1.8: the first `MS1_TYPE_BUFFER` MS1 scans are
    /// buffered to pick the kept scan-type key; MS2 spectra (1.11) go to the
    /// MS2 store; MS3+ are counted and ignored.
    fn step(&mut self, max_scans: usize) -> Result<StepStatus, BuildError> {
        for _ in 0..max_scans {
            // Replay buffered MS1 scans first (their type key is already decided).
            if self.ms1_key.is_some() && !self.ms1_pending.is_empty() {
                let scan = self.ms1_pending.pop_front().unwrap();
                if Some(&scan.type_key) != self.ms1_key.as_ref() {
                    self.count_ms1_skipped(&scan.type_key);
                    continue;
                }
                if self.process_ms1(&scan)? {
                    return Ok(StepStatus::StripBuilt);
                }
                continue;
            }
            let t0 = Timer::start();
            let next = self
                .source
                .next_spectrum()
                .map_err(|e| BuildError::Source(e.0.to_string()))?;
            self.t_read_s += t0.elapsed();
            let scan = match next {
                None => {
                    // decide MS1 selection and MS2 DDA/DIA from what was seen
                    if self.ms1_key.is_none() && !self.ms1_pending.is_empty() {
                        self.decide_ms1_key();
                    }
                    while let Some(scan) = self.ms1_pending.pop_front() {
                        if Some(&scan.type_key) != self.ms1_key.as_ref() {
                            self.count_ms1_skipped(&scan.type_key);
                            continue;
                        }
                        self.process_ms1(&scan)?;
                    }
                    if !self.strip.is_empty() {
                        self.build_strip(None)?;
                    }
                    self.finish_ms2_input()?;
                    return Ok(StepStatus::InputEnded);
                }
                Some(mut scan) => {
                    if scan.ms_level == 1 {
                        scan.type_key = normalize_ms1_key(&scan.type_key);
                    }
                    scan
                }
            };
            match scan.ms_level {
                1 => {
                    if self.ms1_key.is_none() {
                        self.ms1_pending.push_back(scan);
                        if self.ms1_pending.len() >= consts::MS1_TYPE_BUFFER {
                            self.decide_ms1_key();
                        }
                        continue;
                    }
                    if Some(&scan.type_key) != self.ms1_key.as_ref() {
                        self.count_ms1_skipped(&scan.type_key);
                        continue;
                    }
                    if self.process_ms1(&scan)? {
                        return Ok(StepStatus::StripBuilt);
                    }
                }
                2 => {
                    // DECISION (C4): an MS2 with no precursor information at all
                    // ("bare", e.g. the legacy synth preset) is not indexed.
                    if scan.ms2.is_none() {
                        self.ms2_bare_seen += 1;
                        continue;
                    }
                    self.add_ms2(scan)?;
                }
                _ => {
                    self.ms3plus_seen += 1;
                }
            }
        }
        Ok(StepStatus::Working)
    }

    /// The MS1 pipeline for a kept scan. Returns true when a strip was built.
    fn process_ms1(&mut self, scan: &Scan) -> Result<bool, BuildError> {
        if let Some(l) = self.last_scan_rt {
            if scan.rt_seconds <= l {
                return Err(BuildError::NotSequential {
                    spectrum_index: scan.spectrum_index,
                    rt: scan.rt_seconds,
                });
            }
        }
        if self.last_scan_rt.is_none() {
            self.rt_min = scan.rt_seconds;
            if self.ms1_first_window.is_none() {
                self.ms1_first_window = scan.scan_window;
            }
        }
        self.last_scan_rt = Some(scan.rt_seconds);
        self.scans_seen += 1;
        self.ms1_kept += 1;
        if !scan.native_id.is_empty() {
            self.sids.push(NativeId {
                spectrum_index: scan.spectrum_index,
                id: scan.native_id.as_bytes().to_vec(),
            });
        }
        if scan.mode == SpectrumMode::Profile {
            self.any_profile = true;
        }
        if scan.mode == SpectrumMode::Centroid {
            self.any_centroid = true;
        }
        self.collect_gap_samples(scan);

        let n = self.filter_and_count(scan);
        let would_exceed = !self.strip.is_empty()
            && (self.strip_points + n > self.options.strip_max_points
                || self.strip.len() + 1 > self.options.strip_max_scans);
        if would_exceed {
            // finish the current strip; `scan` supplies its last rt_end
            self.build_strip(Some(scan.rt_seconds))?;
            let ss = self.take_strip_scan(scan);
            if !ss.mz.is_empty() {
                self.strip_mz_min = self.strip_mz_min.min(ss.mz[0]);
                self.strip_mz_max = self.strip_mz_max.max(ss.mz[ss.mz.len() - 1]);
                self.strip_points += ss.mz.len();
            }
            self.strip.push(ss);
            return Ok(true);
        }
        let ss = self.take_strip_scan(scan);
        if !ss.mz.is_empty() {
            let lo = ss.mz[0];
            let hi = ss.mz[ss.mz.len() - 1];
            self.strip_mz_min = self.strip_mz_min.min(lo);
            self.strip_mz_max = self.strip_mz_max.max(hi);
            self.strip_points += ss.mz.len();
        }
        self.strip.push(ss);
        Ok(false)
    }

    fn count_ms1_skipped(&mut self, key: &str) {
        self.ms1_skipped += 1;
        *self.ms1_others.entry(key.to_string()).or_insert(0) += 1;
    }

    /// 1.8: most common type key among the buffered scans wins; the first seen
    /// key wins a tie.
    fn decide_ms1_key(&mut self) {
        let mut order: Vec<&String> = Vec::new();
        let mut counts: BTreeMap<&String, u64> = BTreeMap::new();
        for s in &self.ms1_pending {
            if !counts.contains_key(&s.type_key) {
                order.push(&s.type_key);
            }
            *counts.entry(&s.type_key).or_insert(0) += 1;
        }
        let mut best: Option<(&String, u64)> = None;
        for k in order {
            let c = counts[k];
            if best.is_none_or(|(_, bc)| c > bc) {
                best = Some((k, c));
            }
        }
        self.ms1_key = Some(best.map(|(k, _)| k.clone()).unwrap_or_default());
    }
}

impl<S: ScanSource, K: Sink, P: FnMut(u64, u64)> Builder<S, K, P> {
    fn filter_and_count(&mut self, scan: &Scan) -> usize {
        match self.options.min_intensity {
            None => scan.mz.len(),
            Some(t) => {
                let kept = scan.intensity.iter().filter(|i| **i >= t).count();
                if kept != scan.mz.len() {
                    self.dropped_points = true;
                }
                kept
            }
        }
    }

    fn take_strip_scan(&mut self, scan: &Scan) -> StripScan {
        let (mz, intensity) = match self.options.min_intensity {
            None => (scan.mz.clone(), scan.intensity.clone()),
            Some(t) => {
                let mut mz = Vec::new();
                let mut intensity = Vec::new();
                for (x, i) in scan.mz.iter().zip(&scan.intensity) {
                    if *i >= t {
                        mz.push(*x);
                        intensity.push(*i);
                    }
                }
                (mz, intensity)
            }
        };
        for (i, x) in intensity.iter().zip(mz.iter()) {
            self.intensity_max = self.intensity_max.max(*i);
            self.mz_min = self.mz_min.min(*x);
            self.mz_max = self.mz_max.max(*x);
            self.point_count += 1;
        }
        StripScan {
            spectrum_index: scan.spectrum_index,
            mode: scan.mode,
            rt: scan.rt_seconds,
            rt_end: scan.rt_seconds, // replaced at strip build
            mz,
            intensity,
        }
    }

    fn collect_gap_samples(&mut self, scan: &Scan) {
        if self.gap_samples.len() >= 1_000_000 || self.scans_seen > 100 {
            return; // first 100 MS1 scans only, with a memory cap
        }
        let diffs = scan.mz.len().saturating_sub(1);
        let stride = (diffs / 10_000).max(1);
        for w in scan.mz.windows(2).step_by(stride) {
            self.gap_samples.push((w[1] - w[0]) as f32);
        }
    }

    fn build_strip(&mut self, next_rt: Option<f64>) -> Result<(), BuildError> {
        let t_start = Timer::start();
        let comp0 = self.t_compress_s;
        let write0 = self.t_write_s;
        let r = self.build_strip_inner(next_rt);
        let el = t_start.elapsed();
        self.t_tiles_s += el - (self.t_compress_s - comp0) - (self.t_write_s - write0);
        r
    }

    fn build_strip_inner(&mut self, next_rt: Option<f64>) -> Result<(), BuildError> {
        let mut strip = std::mem::take(&mut self.strip);
        if strip.is_empty() {
            self.strip = strip;
            return Ok(());
        }
        let (strip_mz_min, strip_mz_max) = (self.strip_mz_min, self.strip_mz_max);
        // rt_end: every scan ends where the next begins (B4).
        for i in 0..strip.len() - 1 {
            strip[i].rt_end = strip[i + 1].rt;
        }
        let prev_rt = if strip.len() >= 2 {
            Some(strip[strip.len() - 2].rt)
        } else {
            self.prev_strip_last_rt
        };
        let li = strip.len() - 1;
        let last_rt = strip[li].rt;
        strip[li].rt_end = match next_rt {
            Some(rt) => rt,
            None => match prev_rt {
                Some(p) if last_rt > p => last_rt + (last_rt - p),
                _ => last_rt + 1.0,
            },
        };
        self.last_rt_end = strip[li].rt_end;
        self.prev_strip_last_rt = Some(last_rt);

        // SCAN table (B4): one record per MS1 scan, in file order.
        self.written_point_count += strip.iter().map(|s| s.mz.len() as u64).sum::<u64>();
        for s in strip.iter() {
            let tic: f64 = s.intensity.iter().map(|&i| i as f64).sum();
            // K2b part B: record the per-scan mode; bit 0 says the flags are valid.
            let flags = 1u32
                | if s.mode == SpectrumMode::Centroid {
                    2
                } else {
                    0
                };
            self.scans.push(ScanRecord {
                rt: s.rt,
                rt_end: s.rt_end,
                spectrum_index: s.spectrum_index,
                n_points: s.mz.len() as u32,
                tic: tic as f32,
                flags,
            });
        }
        (self.progress)(self.source.bytes_consumed(), self.scans.len() as u64);

        if strip_mz_min > strip_mz_max {
            return Ok(()); // no points in this strip: no tiles
        }
        let base = (self.scans.len() - strip.len()) as u32;
        // PLAN_FIX5: cut the strip into m/z slices on a lattice shared by all strips.
        if self.slice_w <= 0.0 {
            let slices = self.options.strip_mz_slices.max(1);
            self.slice_lo = strip_mz_min;
            self.slice_w = (root_hi(strip_mz_min, strip_mz_max) - strip_mz_min) / slices as f64;
        }
        let (slice_lo, slice_w) = (self.slice_lo, self.slice_w);
        let edge = |j: i64| slice_lo + (j as f64) * slice_w;
        // first and last slice that hold points of this strip (a later strip may reach
        // outside the first strip's range: the lattice simply continues)
        let mut j0 = ((strip_mz_min - slice_lo) / slice_w).floor() as i64;
        while edge(j0) > strip_mz_min {
            j0 -= 1;
        }
        while edge(j0 + 1) <= strip_mz_min {
            j0 += 1;
        }
        let mut j1 = ((strip_mz_max - slice_lo) / slice_w).floor() as i64;
        while edge(j1) > strip_mz_max {
            j1 -= 1;
        }
        while edge(j1 + 1) <= strip_mz_max {
            j1 += 1;
        }
        let ti = self.strips_built;
        self.strips_built += 1;
        // K3 step 3: the slices of a strip are independent. Build each one into a
        // SliceOutput (binning, sorting and payload compression included) - with
        // the `parallel` feature across rayon workers, in slice order - then
        // merge them here with the existing sequential code. The merge order is
        // the order the sequential builder used, so the file is identical.
        let js: Vec<i64> = (j0..=j1).collect();
        let ctx = SliceCtx {
            options: &self.options,
        };
        #[cfg(feature = "parallel")]
        let slice_outputs: Vec<SliceOutput> = {
            use rayon::prelude::*;
            js.into_par_iter()
                .map(|j| build_slice(&ctx, &strip, base, edge(j), edge(j + 1)))
                .collect::<Result<Vec<_>, BuildError>>()?
        };
        #[cfg(not(feature = "parallel"))]
        let slice_outputs: Vec<SliceOutput> = {
            let mut v = Vec::with_capacity(js.len());
            for j in js {
                v.push(build_slice(&ctx, &strip, base, edge(j), edge(j + 1))?);
            }
            v
        };
        for (out, j) in slice_outputs.into_iter().zip(j0..=j1) {
            let Some(root_local) = out.root else {
                continue;
            };
            let node_base = self.nodes.len();
            for (li, mut node) in out.nodes.into_iter().enumerate() {
                for c in &mut node.children {
                    *c += node_base;
                }
                let payload = &out.payloads[li];
                let offset = self.payload_pos;
                let tw = Timer::start();
                self.sink.write_at(offset, payload)?;
                self.t_write_s += tw.elapsed();
                self.payload_pos += payload.len() as u64;
                node.offset = offset;
                self.nodes.push(node);
            }
            let id = node_base + root_local;
            let n = &self.nodes[id];
            self.roots.push(RootRep {
                mz_min: edge(j),
                mz_max: edge(j + 1),
                rt_min: n.rt_min,
                rt_max: n.rt_max,
                max_intensity: n.max_intensity,
                n_points: n.n_points as u64,
                node: id,
                rows: out.rows,
                ti,
                cj: j,
            });
        }
        {
            strip.clear();
            self.strip = strip;
            self.strip_points = 0;
            self.strip_mz_min = f64::MAX;
            self.strip_mz_max = f64::MIN;
            Ok(())
        }
    }

    fn put_payload(&mut self, raw: &[u8]) -> Result<(u64, u32, u32), BuildError> {
        let tc = Timer::start();
        let z = format::compress(raw);
        self.t_compress_s += tc.elapsed();
        let offset = self.payload_pos;
        let tw = Timer::start();
        self.sink.write_at(offset, &z)?;
        self.t_write_s += tw.elapsed();
        self.payload_pos += z.len() as u64;
        Ok((offset, z.len() as u32, raw.len() as u32))
    }

    /// Root pyramid (B5 step 5, PLAN_FIX5). The roots form a table: one row per strip
    /// (time index `ti`), one column per m/z slice (`cj`). Each round halves the table
    /// along ONE axis by merging neighbouring pairs into a new parent tile:
    ///   time round: (ti, cj) and (ti ^ 1, cj) -> (ti / 2, cj)
    ///   m/z round:  (ti, cj) and (ti, cj ^ 1) -> (ti, cj / 2)
    /// The axis is the one whose grid cells are currently the smaller on the ground
    /// plane (which is 16/9 wide in m/z and 1 deep in time), so the cells of every level
    /// stay roughly square on screen and each level is one gentle step coarser.
    fn merge_roots(&mut self) -> Result<(), BuildError> {
        let mz_span = (self.mz_max - self.mz_min).max(1e-12);
        let rt_span = (self.last_rt_end - self.rt_min).max(1e-12);
        let w = self.options.grid_w as f64;
        while self.roots.len() > self.options.root_max.max(1) {
            let old = std::mem::take(&mut self.roots);
            let mut tis: Vec<usize> = old.iter().map(|r| r.ti).collect();
            tis.sort_unstable();
            tis.dedup();
            let mut cjs: Vec<i64> = old.iter().map(|r| r.cj).collect();
            cjs.sort_unstable();
            cjs.dedup();
            // mean size of one grid cell on the ground plane, per axis
            let mut cell_w = 0.0f64;
            let mut cell_d = 0.0f64;
            for r in &old {
                cell_w += (r.mz_max - r.mz_min) / mz_span * (16.0 / 9.0) / w;
                cell_d += (r.rt_max - r.rt_min) / rt_span / (r.rows.len().max(1) as f64);
            }
            let merge_time = if tis.len() <= 1 {
                false
            } else if cjs.len() <= 1 {
                true
            } else {
                cell_d <= cell_w
            };
            // group the pairs; BTreeMap keeps the result in (column, time) order
            let mut groups: std::collections::BTreeMap<(i64, usize), Vec<RootRep>> =
                std::collections::BTreeMap::new();
            for r in old {
                let key = if merge_time {
                    (r.cj, r.ti / 2)
                } else {
                    (r.cj.div_euclid(2), r.ti)
                };
                groups.entry(key).or_default().push(r);
            }
            let mut new_roots = Vec::with_capacity(groups.len());
            for ((cj, ti), chunk) in groups {
                let mut rep = if chunk.len() == 1 {
                    chunk.into_iter().next().unwrap() // no partner: carried up unchanged
                } else {
                    self.merge_reps(&chunk)?
                };
                rep.ti = ti;
                rep.cj = cj;
                new_roots.push(rep);
            }
            self.roots = new_roots;
        }
        Ok(())
    }

    /// One pyramid parent: a grid tile over the union of `chunk` (2 roots, side by side
    /// in time or in m/z), computed from the children's grid rows by maximum.
    fn merge_reps(&mut self, chunk: &[RootRep]) -> Result<RootRep, BuildError> {
        let mz_min = chunk.iter().map(|r| r.mz_min).fold(f64::INFINITY, f64::min);
        let mz_max = chunk
            .iter()
            .map(|r| r.mz_max)
            .fold(f64::NEG_INFINITY, f64::max);
        let rt_min = chunk.iter().map(|r| r.rt_min).fold(f64::INFINITY, f64::min);
        let rt_max = chunk
            .iter()
            .map(|r| r.rt_max)
            .fold(f64::NEG_INFINITY, f64::max);
        let n_points: u64 = chunk.iter().map(|r| r.n_points).sum();
        let max_intensity = chunk.iter().map(|r| r.max_intensity).fold(0.0f32, f32::max);

        // every child row, tagged with its child, in time order
        let mut src: Vec<(usize, &GridRow)> = Vec::new();
        for (ci, r) in chunk.iter().enumerate() {
            for row in &r.rows {
                src.push((ci, row));
            }
        }
        src.sort_by(|a, b| a.1.start.total_cmp(&b.1.start));
        // a slot = the child rows that start at the same time. Children side by side in
        // time give one row per slot; children side by side in m/z give one row of each
        // child per slot (they come from the same scans).
        let mut slot_first: Vec<usize> = Vec::new();
        for i in 0..src.len() {
            if i == 0 || src[i].1.start != src[i - 1].1.start {
                slot_first.push(i);
            }
        }
        let total = slot_first.len();
        let w = self.options.grid_w as usize;
        let h = (self.options.grid_h as usize).min(total).max(1);
        // consecutive slots are merged (max) down to at most grid_h rows; row_rt is the
        // midpoint of the merged span (B5 step 5)
        let mut row_rt = vec![0.0f32; h];
        let mut values = vec![0.0f32; w * h];
        let mut merged_rows = Vec::with_capacity(h);
        let pd = (mz_max - mz_min) / (w as f64);
        for g in 0..h {
            let a = slot_first[(total * g) / h];
            let b = if g + 1 == h {
                src.len()
            } else {
                slot_first[(total * (g + 1)) / h]
            };
            let mut start = f64::INFINITY;
            let mut end = f64::NEG_INFINITY;
            for (ci, row) in &src[a..b] {
                let child = &chunk[*ci];
                let cd = (child.mz_max - child.mz_min) / (w as f64);
                for c in 0..w {
                    let v = row.vals[c];
                    if v == 0.0 {
                        continue;
                    }
                    // map each child cell's centre m/z to a parent column, take max
                    let center = child.mz_min + (c as f64 + 0.5) * cd;
                    let col = (((center - mz_min) / pd) as usize).min(w - 1);
                    if v > values[g * w + col] {
                        values[g * w + col] = v;
                    }
                }
                start = start.min(row.start);
                end = end.max(row.end);
            }
            row_rt[g] = ((start + end) * 0.5 - rt_min) as f32;
            let mut vals = vec![0.0f32; w];
            vals.copy_from_slice(&values[g * w..g * w + w]);
            merged_rows.push(GridRow { start, end, vals });
        }

        let tile = GridTile::new(self.options.grid_w, h as u16, row_rt, values)?;
        let (payload, enc) = grid_payload(&self.options, &tile);
        let (offset, length, raw_length) = self.put_payload(&payload)?;
        let children: Vec<usize> = chunk.iter().map(|r| r.node).collect();
        self.nodes.push(NodeDraft {
            kind: TILE_KIND_GRID,
            mz_min,
            mz_max,
            rt_min,
            rt_max,
            max_intensity,
            n_points: n_points as u32,
            grid_w: self.options.grid_w,
            grid_h: h as u16,
            offset,
            length,
            raw_length,
            encoding: enc,
            children,
            level: 0,
        });
        Ok(RootRep {
            mz_min,
            mz_max,
            rt_min,
            rt_max,
            max_intensity,
            n_points,
            node: self.nodes.len() - 1,
            rows: merged_rows,
            ti: 0,
            cj: 0,
        })
    }

    /// Write the tail (META, TIDX, SCAN, Directory) and rewrite the header
    /// (B5 step 6, D5). `roots` are the current root node ids; levels are
    /// computed into a local vector so a checkpoint must not mutate the
    /// builder. Returns (tail_offset, file_length, tile_count).
    fn write_tail(
        &mut self,
        roots: &[usize],
        complete: bool,
    ) -> Result<(u64, u64, u64), BuildError> {
        // MS2 plan 1.3: 1 for the first tail written, +1 for every later tail.
        self.generation += 1;
        // BFS order and levels (local; the checkpoint must not change the builder)
        let mut order: Vec<usize> = Vec::with_capacity(self.nodes.len());
        let mut queue: VecDeque<(usize, u16)> = roots.iter().map(|&r| (r, 0u16)).collect();
        while let Some((id, level)) = queue.pop_front() {
            self.nodes[id].level = level;
            order.push(id);
            for c in &self.nodes[id].children {
                queue.push_back((*c, level + 1));
            }
        }
        debug_assert_eq!(order.len(), self.nodes.len());
        let pos_of: Vec<u32> = {
            let mut p = vec![u32::MAX; self.nodes.len()];
            for (i, id) in order.iter().enumerate() {
                p[*id] = i as u32;
            }
            p
        };
        let mut records: Vec<TileRecord> = Vec::with_capacity(self.nodes.len());
        let mut max_level = 0u16;
        for &id in &order {
            let n = &self.nodes[id];
            let first_child = if n.children.is_empty() {
                format::NO_CHILD
            } else {
                let f = pos_of[n.children[0]];
                for (a, b) in n.children.iter().zip(n.children.iter().skip(1)) {
                    debug_assert_eq!(pos_of[*b], pos_of[*a] + 1, "children not contiguous");
                }
                f
            };
            let level = n.level;
            max_level = max_level.max(level);
            records.push(TileRecord {
                offset: n.offset,
                length: n.length,
                raw_length: n.raw_length,
                kind: n.kind,
                encoding: n.encoding,
                level,
                first_child,
                child_count: n.children.len() as u16,
                grid_w: n.grid_w,
                grid_h: n.grid_h,
                mz_min: n.mz_min,
                mz_max: n.mz_max,
                rt_min: n.rt_min,
                rt_max: n.rt_max,
                max_intensity: n.max_intensity,
                n_points: n.n_points,
            });
        }

        let spectrum_mode = match (self.any_profile, self.any_centroid) {
            (true, false) => MetaMode::Profile,
            (false, true) => MetaMode::Centroid,
            _ => MetaMode::Mixed,
        };
        let gap_mz = self.gap_mz(spectrum_mode);

        // MS2 plan 1.4/1.8: META additions (all optional keys).
        let (hint_range, hint_planned) = self.source.acquisition_hint();
        let acquisition = MetaAcquisition {
            status: "complete".to_string(),
            scan_range: hint_range.or(self.ms1_first_window),
            planned_rt_max: hint_planned,
        };
        let ms1_selection = if self.ms1_skipped > 0 {
            let mut by_count: Vec<(&String, u64)> =
                self.ms1_others.iter().map(|(k, v)| (k, *v)).collect();
            by_count.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let others: BTreeMap<String, u64> = by_count
                .into_iter()
                .take(10)
                .map(|(k, c)| (k.clone(), c))
                .collect();
            Some(MetaMs1Selection {
                key: self.ms1_key.clone().unwrap_or_default(),
                kept: self.ms1_kept,
                skipped: self.ms1_skipped,
                others,
            })
        } else {
            None
        };
        let ms2_meta = if !self.m2ix.is_empty() {
            Some(MetaMs2 {
                acquisition: self.ms2_decided.unwrap_or(Ms2Acquisition::Unknown),
                peaks: match self.options.ms2 {
                    Ms2Mode::Off => Ms2PeaksMode::Off,
                    Ms2Mode::Top(_) => Ms2PeaksMode::Top,
                    Ms2Mode::All => Ms2PeaksMode::All,
                },
                top_n: self.ms2_top_n(),
                window_mz: consts::MS2_WINDOW_MZ,
                spectra: self.m2ix.len() as u64,
                peaks_source: self.ms2_peaks_source,
                peaks_stored: self.ms2_peaks_stored,
            })
        } else {
            None
        };

        let storage = if payload_encoding(&self.options) == format::ENCODING_PACK {
            Some(match self.options.intensity {
                pack::IntensityStorage::Log { rel_error } => MetaStorage {
                    losstype: "scheme1".to_string(),
                    intensity_rel_error: Some(rel_error),
                    mz: "lossless".to_string(),
                    grid: "log16".to_string(),
                },
                pack::IntensityStorage::Lossless => MetaStorage {
                    losstype: "none".to_string(),
                    intensity_rel_error: None,
                    mz: "lossless".to_string(),
                    grid: "log16".to_string(),
                },
            })
        } else {
            None
        };

        let meta = Meta {
            storage,

            format_version: consts::FORMAT_VERSION,
            builder: format!("lcms-core {}", env!("CARGO_PKG_VERSION")),
            source: MetaSource {
                name: self.options.source_name.clone(),
                size_bytes: self.options.source_size_bytes,
            },
            options: MetaOptions {
                min_intensity: self.options.min_intensity,
                ms_level: 1,
            },
            faithful: !self.dropped_points,
            spectrum_mode,
            mz_min: self.mz_min,
            mz_max: self.mz_max,
            rt_min: self.rt_min,
            rt_max: self.last_rt_end,
            intensity_max: self.intensity_max,
            scan_count: self.scans.len() as u64,
            // D5: a provisional tail only counts scans/tiles that are on disk
            point_count: if complete {
                self.point_count
            } else {
                self.written_point_count
            },
            grid_w: self.options.grid_w as u32,
            grid_h: self.options.grid_h as u32,
            leaf_max_points: self.options.leaf_max_points as u32,
            gap_mz,
            acquisition: Some(acquisition),
            ms1_selection,
            ms2: ms2_meta,
            provisional: if complete {
                None
            } else {
                Some(ProvisionalInfo {
                    bytes_consumed: self.source.bytes_consumed(),
                    source_size_bytes: self.options.source_size_bytes,
                })
            },
        };

        // tail sections
        let mut sids_sorted = self.sids.clone();
        sids_sorted.sort_unstable_by_key(|s| s.spectrum_index);
        let windows = self.ms2_window_table();
        let meta_bytes = meta.encode()?;
        let tidx_raw = format::encode_tidx(roots.len() as u32, &records);
        let sids_raw = format::encode_sids(&sids_sorted);
        let m2ix_raw = format::encode_m2ix(&self.m2ix);
        let m2wn_raw = format::encode_m2wn(&windows);
        let m2bk_raw = format::encode_m2bk(&self.m2bk);
        let tc = Timer::start();
        let tidx_z = format::compress(&tidx_raw);
        let scan_raw = format::encode_scans(&self.scans);
        let scan_z = format::compress(&scan_raw);
        let sids_z = format::compress(&sids_raw);
        let m2ix_z = format::compress(&m2ix_raw);
        let m2wn_z = format::compress(&m2wn_raw);
        let m2bk_z = format::compress(&m2bk_raw);
        self.t_compress_s += tc.elapsed();

        let tail_offset = self.payload_pos;
        let mut pos = tail_offset;
        let tw = Timer::start();
        self.sink.write_at(pos, &meta_bytes)?;
        let mut dir = vec![
            DirEntry {
                tag: TAG_META,
                encoding: ENCODING_RAW,
                offset: pos,
                length: meta_bytes.len() as u64,
                raw_length: meta_bytes.len() as u64,
            },
            DirEntry {
                tag: TAG_TIDX,
                encoding: ENCODING_ZLIB,
                offset: pos + meta_bytes.len() as u64,
                length: tidx_z.len() as u64,
                raw_length: tidx_raw.len() as u64,
            },
            DirEntry {
                tag: TAG_SCAN,
                encoding: ENCODING_ZLIB,
                offset: pos + meta_bytes.len() as u64 + tidx_z.len() as u64,
                length: scan_z.len() as u64,
                raw_length: scan_raw.len() as u64,
            },
        ];
        pos += meta_bytes.len() as u64;
        self.sink.write_at(pos, &tidx_z)?;
        pos += tidx_z.len() as u64;
        self.sink.write_at(pos, &scan_z)?;
        self.t_write_s += tw.elapsed();
        pos += scan_z.len() as u64;
        // MS2 plan 1.5: SIDS, M2IX, M2WN, M2BK after SCAN, before SRCM; only
        // when they hold anything (files without MS2 stay as before).
        let mut extra: Vec<([u8; 4], &[u8], &[u8])> = Vec::new();
        if !sids_sorted.is_empty() {
            extra.push((TAG_SIDS, &sids_z, &sids_raw));
        }
        if !self.m2ix.is_empty() {
            extra.push((TAG_M2IX, &m2ix_z, &m2ix_raw));
        }
        if !windows.is_empty() {
            extra.push((TAG_M2WN, &m2wn_z, &m2wn_raw));
        }
        if !self.m2bk.is_empty() {
            extra.push((TAG_M2BK, &m2bk_z, &m2bk_raw));
        }
        let tw2 = Timer::start();
        for (tag, z, raw) in &extra {
            self.sink.write_at(pos, z)?;
            dir.push(DirEntry {
                tag: *tag,
                encoding: ENCODING_ZLIB,
                offset: pos,
                length: z.len() as u64,
                raw_length: raw.len() as u64,
            });
            pos += z.len() as u64;
        }
        self.t_write_s += tw2.elapsed();
        // K2b part C: SRCM is written only in the final (complete) tail.
        if complete {
            if let Some(srcm) = &self.srcm {
                let entry = DirEntry {
                    tag: format::TAG_SRCM,
                    encoding: ENCODING_RAW,
                    offset: pos,
                    length: srcm.len() as u64,
                    raw_length: srcm.len() as u64,
                };
                self.sink.write_at(pos, srcm)?;
                pos += srcm.len() as u64;
                dir.push(entry);
            }
        }
        let dir_bytes = format::encode_dir(&dir);
        let directory_offset = pos;
        self.sink.write_at(directory_offset, &dir_bytes)?;
        let file_length = directory_offset + dir_bytes.len() as u64;

        let header = Header {
            version: consts::FORMAT_VERSION,
            minor_version: consts::FORMAT_MINOR,
            header_size: consts::HEADER_SIZE as u32,
            directory_offset,
            directory_length: dir_bytes.len() as u32,
            section_count: dir.len() as u32,
            file_length,
            flags: if complete { FLAG_BUILD_COMPLETE } else { 0 },
            tail_offset,
            generation: self.generation,
            dir_crc32: format::crc32(&dir_bytes),
        };
        self.sink.write_at(0, &header.encode())?;

        Ok((tail_offset, file_length, records.len() as u64))
    }

    /// D5: write a provisional tail and header at the current end of the payload.
    /// The next strip's payloads overwrite this provisional tail (D5), so tile
    /// payload offsets never move and the final file stays byte-identical to an
    /// uncheckpointed build. `tail_offset`/`file_length` in the header always
    /// describe the newest tail a reader should use.
    fn checkpoint(&mut self) -> Result<CheckpointInfo, BuildError> {
        let root_ids: Vec<usize> = self.roots.iter().map(|r| r.node).collect();
        let (tail_offset, file_length, tile_count) = self.write_tail(&root_ids, false)?;
        Ok(CheckpointInfo {
            tail_offset,
            file_length,
            scan_count: self.scans.len() as u64,
            tile_count,
        })
    }

    fn finish(&mut self) -> Result<BuildSummary, BuildError> {
        if self.scans.is_empty() || self.point_count == 0 {
            return Err(BuildError::NoMs1Data);
        }
        // MS2 plan 1.5: the last open peak block closes in finish().
        self.finish_ms2_input()?;
        // K2b part C: ask the source for its metadata once. Never fail the
        // build over it: text that is not a JSON object is skipped.
        self.srcm = None;
        if let Some(md) = self.source.source_metadata() {
            let ok = serde_json::from_str::<serde_json::Value>(&md)
                .map(|v| v.is_object())
                .unwrap_or(false);
            if ok {
                self.srcm = Some(md.into_bytes());
            } else {
                self.srcm_invalid = true;
            }
        }
        self.merge_roots()?;
        let root_ids: Vec<usize> = self.roots.iter().map(|r| r.node).collect();
        let grid_tiles = self
            .nodes
            .iter()
            .filter(|n| n.kind == TILE_KIND_GRID)
            .count() as u64;
        let exact_tiles = self.nodes.len() as u64 - grid_tiles;
        let (_tail_offset, file_length, tile_count) = self.write_tail(&root_ids, true)?;
        self.sink.truncate(file_length)?;

        Ok(BuildSummary {
            scan_count: self.scans.len() as u64,
            point_count: self.point_count,
            tile_count,
            root_count: self.roots.len() as u64,
            grid_tiles,
            exact_tiles,
            max_level: self.nodes.iter().map(|n| n.level).max().unwrap_or(0),
            file_length,
            faithful: !self.dropped_points,
            srcm_invalid: self.srcm_invalid,
            timing: BuildTiming {
                read_s: self.t_read_s,
                tiles_s: self.t_tiles_s,
                compress_s: self.t_compress_s,
                write_s: self.t_write_s,
            },
            ms2_spectra: self.m2ix.len() as u64,
            ms2_blocks: self.m2bk.len() as u64,
            ms3plus: self.ms3plus_seen,
            ms1_skipped: self.ms1_skipped,
            ms2_bare: self.ms2_bare_seen,
        })
    }

    fn gap_mz(&self, mode: MetaMode) -> f64 {
        if mode == MetaMode::Centroid || self.gap_samples.is_empty() {
            return 0.0;
        }
        let mut s = self.gap_samples.clone();
        s.sort_by(|a, b| a.total_cmp(b));
        let median = s[s.len() / 2] as f64;
        5.0 * median
    }
}

// --- MS2 store (MS2 plan 1.5-1.7) ------------------------------------------------

impl<S: ScanSource, K: Sink, P: FnMut(u64, u64)> Builder<S, K, P> {
    /// Index one MS2 spectrum. Peaks are buffered until the DDA/DIA decision,
    /// then filtered and appended to the open peak block.
    fn add_ms2(&mut self, scan: Scan) -> Result<(), BuildError> {
        let info = scan.ms2.unwrap();
        let decoded = !scan.mz.is_empty();
        if decoded {
            self.ms2_peaks_source += scan.mz.len() as u64;
        }
        if info.iso_lo.is_finite() && info.iso_hi.is_finite() {
            self.ms2_bounds_seen += 1;
            self.count_pair(info.iso_lo as f32, info.iso_hi as f32);
        }
        if self.ms2_decided.is_none() {
            self.ms2_pending.push(PendingMs2 { scan });
            if self.ms2_bounds_seen >= consts::MS2_DECIDE_BUFFER {
                self.decide_ms2()?;
            }
            return Ok(());
        }
        self.emit_ms2(scan, info)
    }

    fn count_pair(&mut self, lo: f32, hi: f32) {
        let key = (lo.to_bits(), hi.to_bits());
        let idx = match self.ms2_pair_index.get(&key) {
            Some(&i) => i,
            None => {
                let i = self.ms2_pair_order.len();
                self.ms2_pair_order.push(key);
                self.ms2_pair_count.push(0);
                self.ms2_pair_index.insert(key, i);
                i
            }
        };
        self.ms2_pair_count[idx] += 1;
    }

    /// 1.6: round bounds to 0.01 m/z; DIA when (w <= 1000 and every pair
    /// occurs >= 3 times) or (n / w >= 5); no bounds at all -> Unknown.
    fn decide_ms2(&mut self) -> Result<(), BuildError> {
        let bounds: Vec<(f64, f64)> = self
            .ms2_pending
            .iter()
            .map(|p| {
                let info = p.scan.ms2.unwrap();
                (info.iso_lo, info.iso_hi)
            })
            .collect();
        let acq = classify_ms2(&bounds);
        self.ms2_decided = Some(acq);
        let pending = std::mem::take(&mut self.ms2_pending);
        for p in pending {
            let info = p.scan.ms2.unwrap();
            self.emit_ms2(p.scan, info)?;
        }
        Ok(())
    }

    /// Effective per-window peak cap: explicit `top:N`, else 50 for DIA and
    /// 20 for DDA/unknown (1.7).
    fn ms2_top_n(&self) -> Option<u32> {
        match self.options.ms2 {
            Ms2Mode::Off => None,
            Ms2Mode::All => None,
            Ms2Mode::Top(Some(n)) => Some(n),
            Ms2Mode::Top(None) => Some(match self.ms2_decided {
                Some(Ms2Acquisition::Dia) => 50,
                _ => 20,
            }),
        }
    }

    /// 1.7: drop zero-intensity peaks; top N per 100 m/z window (ties: lower
    /// m/z wins), output in m/z order. Input is m/z-ascending from the reader.
    fn filter_ms2_peaks(&self, mz: &[f64], intensity: &[f32]) -> Option<(Vec<f64>, Vec<f32>)> {
        match self.options.ms2 {
            Ms2Mode::Off => None,
            Ms2Mode::All => {
                let mut m = Vec::new();
                let mut i = Vec::new();
                for (&x, &v) in mz.iter().zip(intensity.iter()) {
                    if v != 0.0 {
                        m.push(x);
                        i.push(v);
                    }
                }
                Some((m, i))
            }
            Ms2Mode::Top(_) => {
                let top_n = self.ms2_top_n().unwrap_or(20) as usize;
                let window_mz = consts::MS2_WINDOW_MZ;
                // window index -> peak indices; keep top_n by (intensity desc,
                // m/z asc) per window
                let mut groups: BTreeMap<i64, Vec<usize>> = BTreeMap::new();
                for (k, (&x, &v)) in mz.iter().zip(intensity.iter()).enumerate() {
                    if v == 0.0 {
                        continue;
                    }
                    groups
                        .entry((x / window_mz).floor() as i64)
                        .or_default()
                        .push(k);
                }
                let mut keep: Vec<usize> = Vec::new();
                for idxs in groups.values() {
                    if idxs.len() <= top_n {
                        keep.extend(idxs);
                    } else {
                        let mut sorted = idxs.clone();
                        sorted.sort_by(|&a, &b| {
                            intensity[b]
                                .total_cmp(&intensity[a])
                                .then_with(|| mz[a].total_cmp(&mz[b]))
                        });
                        keep.extend(sorted.into_iter().take(top_n));
                    }
                }
                keep.sort_unstable();
                let m: Vec<f64> = keep.iter().map(|&k| mz[k]).collect();
                let i: Vec<f32> = keep.iter().map(|&k| intensity[k]).collect();
                Some((m, i))
            }
        }
    }

    /// Write one MS2 index record and append its (filtered) peaks to the open
    /// peak block.
    fn emit_ms2(&mut self, scan: Scan, info: crate::mzml::Ms2Info) -> Result<(), BuildError> {
        let peaks = if scan.mz.is_empty() {
            None
        } else {
            self.filter_ms2_peaks(&scan.mz, &scan.intensity)
        };
        // close the open block before this spectrum when a limit is reached
        if let Some(open) = &self.open_block {
            let spectra = self.m2ix.len() - open.first_ix;
            if spectra >= self.options.m2bk_max_spectra
                || open.mz.len() >= self.options.m2bk_max_peaks
            {
                self.close_ms2_block()?;
            }
        }
        let mut flags = 0u8;
        if scan.mode == SpectrumMode::Centroid {
            flags |= MS2_FLAG_CENTROID;
        }
        if info.precursor_is_target {
            flags |= MS2_FLAG_TARGET;
        }
        let rec = Ms2Record {
            rt: scan.rt_seconds,
            precursor_mz: info.precursor_mz,
            iso_lo: info.iso_lo as f32,
            iso_hi: info.iso_hi as f32,
            spectrum_index: scan.spectrum_index,
            parent_index: if info.parent_index == u32::MAX {
                MS2_NO_PARENT
            } else {
                info.parent_index
            },
            window: MS2_NO_WINDOW, // filled when the tail is written (DIA)
            charge: info.charge.min(255) as u8,
            flags,
            block: MS2_NO_BLOCK,
            first_peak: 0,
            n_peaks: 0,
            collision_energy: info.collision_energy as f32,
            precursor_intensity: info.precursor_intensity as f32,
        };
        let ix = self.m2ix.len();
        self.m2ix.push(rec);
        if !scan.native_id.is_empty() {
            let mut id = scan.native_id.as_bytes().to_vec();
            id.truncate(consts::SIDS_MAX_ID_BYTES);
            self.sids.push(NativeId {
                spectrum_index: scan.spectrum_index,
                id,
            });
        }
        let Some((mz, intensity)) = peaks else {
            return Ok(());
        };
        let open = self.open_block.get_or_insert(OpenBlock {
            first_ix: ix,
            mz: Vec::new(),
            intensity: Vec::new(),
        });
        let first_peak = open.mz.len() as u32;
        let n_peaks = mz.len() as u32;
        open.mz.extend_from_slice(&mz);
        open.intensity.extend_from_slice(&intensity);
        debug_assert!(self.m2ix.len() - open.first_ix <= self.options.m2bk_max_spectra);
        self.ms2_peaks_stored += n_peaks as u64;
        let rec = &mut self.m2ix[ix];
        rec.first_peak = first_peak;
        rec.n_peaks = n_peaks;
        Ok(())
    }

    /// Write the open block's payload (interleaved with tile payloads) and
    /// point its M2IX records at it.
    fn close_ms2_block(&mut self) -> Result<(), BuildError> {
        let Some(open) = self.open_block.take() else {
            return Ok(());
        };
        if open.first_ix >= self.m2ix.len() {
            return Ok(()); // no spectra in the block
        }
        let (raw, enc) = if payload_encoding(&self.options) == format::ENCODING_PACK {
            (
                format::encode_ms2_packed(&open.mz, &open.intensity, self.options.intensity),
                format::ENCODING_PACK,
            )
        } else {
            let raw_len = open.mz.len() * 8 + open.intensity.len() * 4;
            let mut raw = Vec::with_capacity(raw_len);
            for v in &open.mz {
                raw.extend_from_slice(&v.to_le_bytes());
            }
            for v in &open.intensity {
                raw.extend_from_slice(&v.to_le_bytes());
            }
            (raw, 1)
        };
        let (offset, length, raw_length) = self.put_payload(&raw)?;
        let spectrum_count = (self.m2ix.len() - open.first_ix) as u32;
        let peak_count = open.mz.len() as u32;
        debug_assert_eq!(open.mz.len(), open.intensity.len());
        debug_assert!((spectrum_count as usize) <= self.options.m2bk_max_spectra);
        let block_ix = self.m2bk.len() as u32;
        for rec in &mut self.m2ix[open.first_ix..open.first_ix + spectrum_count as usize] {
            rec.block = block_ix;
            rec.flags |= MS2_FLAG_PEAKS;
        }
        self.m2bk.push(Ms2Block {
            offset,
            length,
            raw_length,
            first_spectrum: open.first_ix as u32,
            spectrum_count,
            peak_count,
            encoding: enc,
        });
        Ok(())
    }

    /// Input ended: decide from whatever was buffered, emit it, close the last
    /// open block (1.5: "the last open block is closed in finish()").
    fn finish_ms2_input(&mut self) -> Result<(), BuildError> {
        if self.ms2_decided.is_none() && !self.ms2_pending.is_empty() {
            self.decide_ms2()?;
        } else if self.ms2_decided.is_none() {
            self.ms2_decided = Some(Ms2Acquisition::Unknown);
        }
        self.close_ms2_block()
    }

    /// 1.5: DIA window table from the whole run's pairs (count >= 3, first-seen
    /// order, cap 4096), sorted by lo; also fills every record's `window`.
    fn ms2_window_table(&mut self) -> Vec<DiaWindow> {
        if self.ms2_decided != Some(Ms2Acquisition::Dia) {
            return Vec::new();
        }
        let mut chosen: Vec<(u32, u32)> = Vec::new();
        for (i, &key) in self.ms2_pair_order.iter().enumerate() {
            if self.ms2_pair_count[i] >= 3 && chosen.len() < 4096 {
                chosen.push(key);
            }
        }
        chosen.sort_by(|a, b| {
            f32::from_bits(a.0)
                .total_cmp(&f32::from_bits(b.0))
                .then_with(|| f32::from_bits(a.1).total_cmp(&f32::from_bits(b.1)))
        });
        let index: HashMap<(u32, u32), u16> = chosen
            .iter()
            .enumerate()
            .map(|(i, k)| (*k, i as u16))
            .collect();
        for rec in &mut self.m2ix {
            let key = (rec.iso_lo.to_bits(), rec.iso_hi.to_bits());
            rec.window = index.get(&key).copied().unwrap_or(MS2_NO_WINDOW);
        }
        chosen
            .iter()
            .map(|&(lo, hi)| DiaWindow {
                lo: f32::from_bits(lo) as f64,
                hi: f32::from_bits(hi) as f64,
            })
            .collect()
    }
}
/// PLAN_COMPRESS 1.2: encoding 2 for tiles and MS2 blocks unless the
/// test-only override asks for the old encoding 1.
fn payload_encoding(options: &BuilderOptions) -> u8 {
    options.encoding_override.unwrap_or(format::ENCODING_PACK)
}

fn grid_payload(options: &BuilderOptions, tile: &GridTile) -> (Vec<u8>, u8) {
    if payload_encoding(options) == format::ENCODING_PACK {
        (format::encode_grid_packed(tile), format::ENCODING_PACK)
    } else {
        (tile.encode(), 1)
    }
}

fn exact_payload(options: &BuilderOptions, tile: &ExactTile) -> (Vec<u8>, u8) {
    if payload_encoding(options) == format::ENCODING_PACK {
        (
            format::encode_exact_packed(tile, options.intensity),
            format::ENCODING_PACK,
        )
    } else {
        (tile.encode(), 1)
    }
}

/// K3 step 3: the context for building one strip slice without touching the
/// builder's shared state (only `&BuilderOptions`).
#[derive(Clone, Copy)]
struct SliceCtx<'a> {
    options: &'a BuilderOptions,
}

/// K3 step 3: the result of building one slice. Node indices (and child
/// indices) are local to the slice; `payloads[i]` is the already-compressed
/// payload of local node `i`; `offset` is left 0 for the merge step.
#[derive(Default)]
struct SliceOutput {
    nodes: Vec<NodeDraft>,
    payloads: Vec<Vec<u8>>,
    root: Option<usize>,
    rows: Vec<GridRow>,
}

fn build_slice(
    ctx: &SliceCtx<'_>,
    strip: &[StripScan],
    base: u32,
    lo: f64,
    hi: f64,
) -> Result<SliceOutput, BuildError> {
    let mut out = SliceOutput::default();
    let range = NodeRange {
        s0: 0,
        s1: strip.len(),
        lo,
        hi,
    };
    out.root = ctx.build_node(strip, range, 0, base, &mut out)?;
    if out.root.is_some() {
        out.rows = ctx.grid_rows(strip, lo, hi);
    }
    Ok(out)
}

impl SliceCtx<'_> {
    /// Node recursion (B5 step 3). `base` is the scan-table index of strip scan 0.
    fn build_node(
        &self,
        strip: &[StripScan],
        r: NodeRange,
        depth: u16,
        base: u32,
        out: &mut SliceOutput,
    ) -> Result<Option<usize>, BuildError> {
        let (s0, s1, lo, hi) = (r.s0, r.s1, r.lo, r.hi);
        // point sub-ranges inside [lo, hi) by binary search
        let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(s1 - s0);
        let mut n: usize = 0;
        for ss in &strip[s0..s1] {
            let a = ss.mz.partition_point(|x| *x < lo);
            let b = ss.mz.partition_point(|x| *x < hi);
            ranges.push((a, b));
            n += b - a;
        }
        if n == 0 {
            return Ok(None);
        }
        if n <= self.options.leaf_max_points || depth >= self.options.max_depth {
            return Ok(Some(self.write_exact(strip, &ranges, s0, base, out)?));
        }
        let id = self.write_grid(strip, &ranges, r, n, out)?;
        // PLAN_FIX4 H1: split in two, along the axis on which this tile's grid merges
        // the most data. time_merge = scans per grid row; mz_merge = points per scan
        // per grid column. Each level therefore doubles the resolution of the coarser
        // axis: many gentle levels of detail instead of a few 4x4 jumps.
        let count = s1 - s0;
        let rows = (self.options.grid_h as usize).min(count).max(1);
        let time_merge = count as f64 / rows as f64;
        let mz_merge = (n as f64 / count as f64) / self.options.grid_w as f64;
        let (st, sm): (usize, usize) = if count >= 2 && time_merge > mz_merge {
            (2, 1)
        } else {
            (1, 2)
        };
        let mut children = Vec::new();
        for t in 0..st {
            let a = s0 + (count * t) / st;
            let b = s0 + (count * (t + 1)) / st;
            for m in 0..sm {
                let mlo = lo + (hi - lo) * (m as f64) / (sm as f64);
                let mhi = lo + (hi - lo) * ((m + 1) as f64) / (sm as f64);
                let child = NodeRange {
                    s0: a,
                    s1: b,
                    lo: mlo,
                    hi: mhi,
                };
                if let Some(c) = self.build_node(strip, child, depth + 1, base, out)? {
                    children.push(c);
                }
            }
        }
        out.nodes[id].children = children;
        Ok(Some(id))
    }

    fn write_grid(
        &self,
        strip: &[StripScan],
        ranges: &[(usize, usize)],
        r: NodeRange,
        n: usize,
        out: &mut SliceOutput,
    ) -> Result<usize, BuildError> {
        let (s0, s1, lo, hi) = (r.s0, r.s1, r.lo, r.hi);
        let w = self.options.grid_w as usize;
        let h = self.options.grid_h as usize;
        let count = s1 - s0;
        let h = h.min(count).max(1);
        let mut values = vec![0.0f32; w * h];
        let mut row_rt = vec![0.0f32; h];
        let rt_min = strip[s0].rt;
        let d = (hi - lo) / (w as f64);
        for r in 0..h {
            let a = s0 + (count * r) / h;
            let b = s0 + (count * (r + 1)) / h;
            for (i, ss) in strip[a..b].iter().enumerate() {
                let gi = (a - s0) + i;
                for p in ranges[gi].0..ranges[gi].1 {
                    let col = (((ss.mz[p] - lo) / d) as usize).min(w - 1);
                    let v = ss.intensity[p];
                    let cell = &mut values[r * w + col];
                    if v > *cell {
                        *cell = v;
                    }
                }
            }
            row_rt[r] = ((strip[a].rt + strip[b - 1].rt_end) * 0.5 - rt_min) as f32;
        }
        let tile = GridTile::new(self.options.grid_w, h as u16, row_rt, values.clone())?;
        let (raw, enc) = grid_payload(self.options, &tile);
        let z = format::compress(&raw);
        let length = z.len() as u32;
        let raw_length = raw.len() as u32;
        out.payloads.push(z);
        let max_intensity = values.iter().fold(0.0f32, |a, &b| a.max(b));
        out.nodes.push(NodeDraft {
            kind: TILE_KIND_GRID,
            mz_min: lo,
            mz_max: hi,
            rt_min,
            rt_max: strip[s1 - 1].rt_end,
            max_intensity,
            n_points: n as u32,
            grid_w: self.options.grid_w,
            grid_h: h as u16,
            offset: 0, // assigned at merge time
            length,
            raw_length,
            encoding: enc,
            children: Vec::new(),
            level: 0,
        });
        Ok(out.nodes.len() - 1)
    }

    fn write_exact(
        &self,
        strip: &[StripScan],
        ranges: &[(usize, usize)],
        s0: usize,
        base: u32,
        out: &mut SliceOutput,
    ) -> Result<usize, BuildError> {
        let mut scans = Vec::new();
        let mut mz = Vec::new();
        let mut intensity = Vec::new();
        let mut ghost_mz = Vec::new();
        let mut ghost_intensity = Vec::new();
        for (i, (a, b)) in ranges.iter().enumerate() {
            if a == b {
                continue;
            }
            scans.push(ExactScan {
                scan_id: base + (s0 + i) as u32,
                point_offset: mz.len() as u32,
                point_count: (b - a) as u32,
            });
            let ss = &strip[s0 + i];
            mz.extend_from_slice(&ss.mz[*a..*b]);
            intensity.extend_from_slice(&ss.intensity[*a..*b]);
            // E3 ghost: the next point of this scan beyond the tile, if any
            if *b < ss.mz.len() {
                ghost_mz.push(ss.mz[*b]);
                ghost_intensity.push(ss.intensity[*b]);
            } else {
                ghost_mz.push(f64::NAN);
                ghost_intensity.push(0.0);
            }
        }
        let tile = ExactTile {
            scans,
            mz,
            intensity,
            ghost_mz,
            ghost_intensity,
        };
        let (raw, enc) = exact_payload(self.options, &tile);
        let z = format::compress(&raw);
        let length = z.len() as u32;
        let raw_length = raw.len() as u32;
        out.payloads.push(z);
        let max_intensity = tile.intensity.iter().copied().fold(0.0f32, f32::max);
        let first_scan = s0
            + ranges
                .iter()
                .position(|(a, b)| a != b)
                .expect("points exist");
        let last_scan = s0
            + ranges
                .iter()
                .rposition(|(a, b)| a != b)
                .expect("points exist");
        // bbox m/z spans every point in the tile (scans may cover different
        // sub-ranges, so the arrays are not globally sorted)
        let mz_lo = tile.mz.iter().copied().fold(f64::INFINITY, f64::min);
        let mz_hi = tile.mz.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        out.nodes.push(NodeDraft {
            kind: TILE_KIND_EXACT,
            mz_min: mz_lo,
            mz_max: mz_hi,
            rt_min: strip[first_scan].rt,
            rt_max: strip[last_scan].rt_end,
            max_intensity,
            n_points: tile.scans.iter().map(|s| s.point_count).sum(),
            grid_w: 0,
            grid_h: 0,
            offset: 0, // assigned at merge time
            length,
            raw_length,
            encoding: enc,
            children: Vec::new(),
            level: 0,
        });
        Ok(out.nodes.len() - 1)
    }

    /// Grid rows for a strip root (used by the root pyramid). Recomputed from the
    /// strip; only one row set per strip is ever in memory (B5 step 5).
    fn grid_rows(&self, strip: &[StripScan], lo: f64, hi: f64) -> Vec<GridRow> {
        let w = self.options.grid_w as usize;
        let count = strip.len();
        let h = (self.options.grid_h as usize).min(count).max(1);
        let d = (hi - lo) / (w as f64);
        let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(count);
        for ss in strip {
            let a = ss.mz.partition_point(|x| *x < lo);
            let b = ss.mz.partition_point(|x| *x < hi);
            ranges.push((a, b));
        }
        let mut rows = Vec::with_capacity(h);
        for r in 0..h {
            let a = (count * r) / h;
            let b = (count * (r + 1)) / h;
            let mut vals = vec![0.0f32; w];
            for i in a..b {
                for p in ranges[i].0..ranges[i].1 {
                    let col = (((strip[i].mz[p] - lo) / d) as usize).min(w - 1);
                    if strip[i].intensity[p] > vals[col] {
                        vals[col] = strip[i].intensity[p];
                    }
                }
            }
            rows.push(GridRow {
                start: strip[a].rt,
                end: strip[b - 1].rt_end,
                vals,
            });
        }
        rows
    }
}

/// root hi = strip mz_max + a tiny epsilon so the last point is strictly inside
fn root_hi(lo: f64, hi: f64) -> f64 {
    let span = (hi - lo).max(1.0);
    hi + span * 1e-9
}

// --- Tests -----------------------------------------------------------------------------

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synth::{self, SynthParams};

    /// MS2 plan 1.3: `generation` counts every tail write, so checkpointed
    /// and uncheckpointed builds differ in those four header bytes by design.
    /// Everything else must be byte-identical.
    fn assert_same_except_generation(a: &[u8], b: &[u8]) {
        assert_eq!(a.len(), b.len(), "file lengths differ");
        let mut x = a.to_vec();
        let mut y = b.to_vec();
        x[56..60].fill(0);
        y[56..60].fill(0);
        if x != y {
            let first = (0..x.len()).find(|&i| x[i] != y[i]).unwrap();
            panic!("files differ at byte {first} (outside the generation field)");
        }
    }

    fn build_from_synth(
        params: &SynthParams,
        write_opts: &synth::WriteOptions,
        mut options: BuilderOptions,
    ) -> (Vec<u8>, BuildSummary) {
        let mzml = synth::generate(params);
        let mut buf = Vec::new();
        synth::write_mzml(&mzml, &mut buf, write_opts).unwrap();
        options.source_name = "test.mzml".to_string();
        options.source_size_bytes = buf.len() as u64;
        let reader = MzmlReader::new(&buf[..]).unwrap();
        let sink = VecSink::default();
        let (summary, sink) = build(reader, sink, &options, &mut |_b, _s| {}).unwrap();
        (sink.bytes, summary)
    }

    struct Decoded {
        bytes: Vec<u8>,
        header: Header,
        dir: Vec<DirEntry>,
        meta: Meta,
        root_count: u32,
        tiles: Vec<TileRecord>,
        scans: Vec<ScanRecord>,
    }

    fn decode_file(bytes: Vec<u8>) -> Decoded {
        let header = Header::decode(&bytes[..consts::HEADER_SIZE]).unwrap();
        assert_eq!(header.flags & FLAG_BUILD_COMPLETE, 1, "build not complete");
        assert_eq!(header.file_length as usize, bytes.len(), "file_length");
        let dir = format::decode_dir(
            &bytes[header.directory_offset as usize
                ..header.directory_offset as usize + header.directory_length as usize],
        )
        .unwrap();
        assert_eq!(dir.len(), header.section_count as usize);
        let section = |tag: [u8; 4]| -> Vec<u8> {
            let e = dir.iter().find(|e| e.tag == tag).expect("section");
            let stored = &bytes[e.offset as usize..(e.offset + e.length) as usize];
            if e.encoding == ENCODING_ZLIB {
                format::decompress(stored, e.raw_length as usize).unwrap()
            } else {
                stored.to_vec()
            }
        };
        let meta = Meta::decode(&section(TAG_META)).unwrap();
        let (root_count, tiles) = format::decode_tidx(&section(TAG_TIDX)).unwrap();
        let scans = format::decode_scans(&section(TAG_SCAN)).unwrap();
        assert!(
            header.tail_offset <= header.directory_offset,
            "tail must precede directory"
        );
        Decoded {
            bytes,
            header,
            dir,
            meta,
            root_count,
            tiles,
            scans,
        }
    }

    fn tile_payload(d: &Decoded, t: &TileRecord) -> Vec<u8> {
        assert!(
            (t.offset + t.length as u64) <= d.bytes.len() as u64,
            "payload outside file"
        );
        let stored = &d.bytes[t.offset as usize..(t.offset + t.length as u64) as usize];
        format::decompress(stored, t.raw_length as usize).unwrap()
    }

    fn check_invariants(d: &Decoded, s: &BuildSummary) {
        // sections inside the file and disjoint from tile payloads and each other
        let mut ranges: Vec<(u64, u64)> = d
            .dir
            .iter()
            .map(|e| (e.offset, e.offset + e.length))
            .chain(
                d.tiles
                    .iter()
                    .map(|t| (t.offset, t.offset + t.length as u64)),
            )
            .chain(std::iter::once((0, consts::HEADER_SIZE as u64)))
            .chain(std::iter::once((
                d.header.directory_offset,
                d.header.directory_offset + d.header.directory_length as u64,
            )))
            .collect();
        ranges.sort();
        for w in ranges.windows(2) {
            assert!(w[0].1 <= w[1].0, "overlapping ranges {:?} {:?}", w[0], w[1]);
        }

        assert_eq!(d.tiles.len() as u64, s.tile_count);
        assert_eq!(d.root_count as u64, s.root_count);
        assert_eq!(d.scans.len() as u64, s.scan_count);
        assert_eq!(d.meta.scan_count, s.scan_count);
        assert_eq!(d.meta.point_count, s.point_count);

        // SCAN table: increasing times; rt_end = next rt; final follows the B4 rule
        for w in d.scans.windows(2) {
            assert!(w[1].rt > w[0].rt, "scan rt not increasing");
            assert_eq!(w[0].rt_end, w[1].rt, "rt_end != next rt");
        }
        let last = d.scans.last().unwrap();
        if d.scans.len() >= 2 {
            let prev = d.scans[d.scans.len() - 2].rt;
            assert!((last.rt_end - (last.rt + (last.rt - prev))).abs() < 1e-9);
        } else {
            assert!((last.rt_end - (last.rt + 1.0)).abs() < 1e-9);
        }
        let scan_points: u64 = d.scans.iter().map(|x| x.n_points as u64).sum();
        assert_eq!(scan_points, d.meta.point_count);

        // roots' n_points sum = point_count
        let root_points: u64 = d.tiles[..d.root_count as usize]
            .iter()
            .map(|t| t.n_points as u64)
            .sum();
        assert_eq!(root_points, d.meta.point_count);

        let mut grid_seen = 0;
        let mut exact_seen = 0;
        for (i, t) in d.tiles.iter().enumerate() {
            // payload decodes; kind matches
            let payload = tile_payload(d, t);
            let packed = t.encoding == format::ENCODING_PACK;
            let rel = crate::pack::SCHEME1_REL_ERROR as f32 + 1e-6;
            if t.kind == TILE_KIND_GRID {
                grid_seen += 1;
                let g = if packed {
                    format::decode_grid_packed(&payload).expect("packed grid payload")
                } else {
                    GridTile::decode(&payload).expect("grid payload")
                };
                assert_eq!(g.w, t.grid_w);
                assert_eq!(g.h, t.grid_h);
                let cell_max = g.value.iter().copied().fold(0.0f32, f32::max);
                if packed && t.max_intensity > 0.0 {
                    assert!(
                        (cell_max - t.max_intensity).abs() <= rel * t.max_intensity,
                        "grid cell max {cell_max} vs max_intensity {}",
                        t.max_intensity
                    );
                } else {
                    assert_eq!(cell_max, t.max_intensity, "grid cell max != max_intensity");
                }
                assert!(t.child_count >= 1, "grid tile without children");
            } else {
                exact_seen += 1;
                let e = if packed {
                    format::decode_exact_packed(&payload).expect("packed exact payload")
                } else {
                    ExactTile::decode(&payload).expect("exact payload")
                };
                assert_eq!(t.child_count, 0, "exact tile with children");
                assert_eq!(t.grid_w, 0);
                let n: u32 = e.scans.iter().map(|x| x.point_count).sum();
                assert_eq!(n as usize, e.mz.len());
                assert_eq!(n, t.n_points);
                for w in e.scans.windows(2) {
                    assert!(w[1].scan_id > w[0].scan_id, "scan ids not ascending");
                }
                for sc in &e.scans {
                    for w in e.mz
                        [sc.point_offset as usize..(sc.point_offset + sc.point_count) as usize]
                        .windows(2)
                    {
                        assert!(w[1] > w[0], "mz not ascending in scan {}", sc.scan_id);
                    }
                    for (x, i) in e.mz
                        [sc.point_offset as usize..(sc.point_offset + sc.point_count) as usize]
                        .iter()
                        .zip(
                            &e.intensity[sc.point_offset as usize
                                ..(sc.point_offset + sc.point_count) as usize],
                        )
                    {
                        assert!(
                            *x >= t.mz_min && *x <= t.mz_max,
                            "point {} outside bbox [{}, {}]",
                            x,
                            t.mz_min,
                            t.mz_max
                        );
                        assert!(
                            *i <= t.max_intensity * (1.0 + rel) || packed && *i == 0.0,
                            "point above tile max: {i} > {}",
                            t.max_intensity
                        );
                        let sc_rec = &d.scans[sc.scan_id as usize];
                        assert!(
                            *i <= sc_rec_tic_max(*i, sc_rec) * (1.0 + rel),
                            "point above scan tic max"
                        );
                    }
                }
                let rt0 = d.scans[e.scans[0].scan_id as usize].rt;
                let rt1 = d.scans[e.scans[e.scans.len() - 1].scan_id as usize].rt_end;
                assert!((t.rt_min - rt0).abs() < 1e-9);
                assert!((t.rt_max - rt1).abs() < 1e-9);
            }
            // children contiguous, in range, after parent, inside bbox, and consistent
            if t.child_count > 0 {
                let f = t.first_child as usize;
                assert!(f > i, "children must follow parent in BFS order");
                assert!(f + t.child_count as usize <= d.tiles.len());
                let mut max_child = 0.0f32;
                let mut n_child = 0u64;
                for j in f..f + t.child_count as usize {
                    let c = &d.tiles[j];
                    assert!(
                        c.mz_min >= t.mz_min - 1e-9 && c.mz_max <= t.mz_max + 1e-9,
                        "child mz [{}, {}] outside parent [{}, {}]",
                        c.mz_min,
                        c.mz_max,
                        t.mz_min,
                        t.mz_max
                    );
                    assert!(c.rt_min >= t.rt_min - 1e-9 && c.rt_max <= t.rt_max + 1e-9);
                    assert!(c.level == t.level + 1);
                    max_child = max_child.max(c.max_intensity);
                    n_child += c.n_points as u64;
                }
                assert_eq!(max_child, t.max_intensity, "parent max != max of children");
                assert_eq!(
                    n_child, t.n_points as u64,
                    "parent n_points != sum children"
                );
            }
        }
        assert_eq!(grid_seen, s.grid_tiles);
        assert_eq!(exact_seen, s.exact_tiles);
    }

    fn sc_rec_tic_max(_i: f32, _r: &ScanRecord) -> f32 {
        f32::INFINITY
    }

    #[test]
    fn tiny_profile_build_decodes_with_all_invariants() {
        let (bytes, summary) = build_from_synth(
            &synth::presets::tiny(),
            &synth::WriteOptions::default(),
            BuilderOptions::default(),
        );
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        assert!(summary.tile_count >= 1);
        assert_eq!(summary.scan_count, 20);
        assert!(summary.faithful);
        assert_eq!(
            d.meta.builder,
            format!("lcms-core {}", env!("CARGO_PKG_VERSION"))
        );
        assert_eq!(d.meta.grid_w, 128);
        assert_eq!(d.meta.grid_h, 64);
        // profile data: gap_mz = 5 x median spacing (grid step 0.5)
        assert!(
            (d.meta.gap_mz - 2.5).abs() < 0.3,
            "gap_mz {}",
            d.meta.gap_mz
        );
        assert_eq!(d.meta.spectrum_mode, format::SpectrumMode::Profile);
        // META stats match SCAN table bounds
        assert!((d.meta.rt_min - d.scans[0].rt).abs() < 1e-9);
        assert!((d.meta.rt_max - d.scans.last().unwrap().rt_end).abs() < 1e-9);
    }

    #[test]
    fn tiny_centroid_build() {
        let mut params = synth::presets::tiny();
        params.mode = synth::Mode::Centroid;
        let (bytes, summary) = build_from_synth(
            &params,
            &synth::WriteOptions::default(),
            BuilderOptions::default(),
        );
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        assert_eq!(d.meta.spectrum_mode, format::SpectrumMode::Centroid);
        assert_eq!(d.meta.gap_mz, 0.0);
    }

    #[test]
    fn small_build_with_tiny_constants_deepens_the_tree_and_pyramid() {
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            strip_max_points: 100_000,
            strip_max_scans: 8,
            leaf_max_points: 512,
            root_max: 2,
            root_fanout: 2,
            ..Default::default()
        };
        let (bytes, summary) = build_from_synth(
            &synth::presets::small(),
            &synth::WriteOptions::default(),
            opts,
        );
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        assert!(summary.max_level >= 3, "tree depth {}", summary.max_level);
        // the root pyramid has >= 2 levels: top roots' children are themselves
        // grid roots whose children are strip-root grids
        assert!(summary.root_count <= 2);
        let top = &d.tiles[..summary.root_count as usize];
        assert!(top.iter().all(|t| t.level == 0));
        assert!(top.iter().any(|t| t.child_count >= 2));
        // small preset has MS2 scans interleaved -> spectrum_index skips positions
        assert!(d
            .scans
            .iter()
            .enumerate()
            .any(|(i, s)| s.spectrum_index as usize != i));
    }

    #[test]
    fn every_grid_tile_has_at_most_two_children() {
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            strip_max_points: 100_000,
            strip_max_scans: 8,
            leaf_max_points: 512,
            root_max: 2,
            root_fanout: 2,
            ..Default::default()
        };
        let (bytes, summary) = build_from_synth(
            &synth::presets::small(),
            &synth::WriteOptions::default(),
            opts,
        );
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        let roots = summary.root_count as usize;
        let mut mz_split = false;
        let mut time_split = false;
        for i in roots..d.tiles.len() {
            let t = &d.tiles[i];
            if t.kind != format::TILE_KIND_GRID || t.child_count == 0 {
                continue;
            }
            assert!(
                t.child_count == 1 || t.child_count == 2,
                "grid tile {} has {} children",
                i,
                t.child_count
            );
            let kids =
                &d.tiles[t.first_child as usize..t.first_child as usize + t.child_count as usize];
            if kids.len() == 2 {
                if kids[0].mz_min != kids[1].mz_min || kids[0].mz_max != kids[1].mz_max {
                    mz_split = true;
                }
                if kids[0].rt_min != kids[1].rt_min || kids[0].rt_max != kids[1].rt_max {
                    time_split = true;
                }
            }
        }
        assert!(mz_split, "no grid tile splits its children along m/z");
        assert!(time_split, "no grid tile splits its children along time");
    }

    #[test]
    fn strip_slices_line_up_across_strips() {
        // PLAN_FIX5: no pyramid (root_max huge), so the roots ARE the strip slices
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            strip_max_points: 100_000,
            strip_max_scans: 8,
            leaf_max_points: 512,
            root_max: 1_000_000,
            ..Default::default()
        };
        let (bytes, summary) = build_from_synth(
            &synth::presets::small(),
            &synth::WriteOptions::default(),
            opts,
        );
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        let roots = &d.tiles[..summary.root_count as usize];
        let strips = d.scans.len().div_ceil(8);
        assert!(strips >= 4, "test needs several strips, got {strips}");
        assert!(roots.len() > strips, "expected several slices per strip");
        assert!(roots.len() <= strips * (consts::STRIP_MZ_SLICES + 1));
        // every slice of every strip starts on the same few m/z edges
        let mut edges: Vec<u64> = roots
            .iter()
            .filter(|t| t.kind == TILE_KIND_GRID)
            .map(|t| t.mz_min.to_bits())
            .collect();
        edges.sort_unstable();
        edges.dedup();
        assert!(
            edges.len() <= consts::STRIP_MZ_SLICES + 1,
            "{} different slice edges",
            edges.len()
        );
    }

    #[test]
    fn root_pyramid_merges_in_time_and_in_mz() {
        // PLAN_FIX5: root_max = 1 forces the pyramid all the way up to one root
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            strip_max_points: 100_000,
            strip_max_scans: 8,
            leaf_max_points: 512,
            root_max: 1,
            ..Default::default()
        };
        let (bytes, summary) = build_from_synth(
            &synth::presets::small(),
            &synth::WriteOptions::default(),
            opts,
        );
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        assert_eq!(summary.root_count, 1);
        let root = &d.tiles[0];
        assert!(root.mz_min <= d.meta.mz_min && root.mz_max >= d.meta.mz_max);
        assert!(root.rt_min <= d.meta.rt_min && root.rt_max >= d.meta.rt_max);
        // walk the top 4 levels: they must contain a pair side by side in m/z and a
        // pair side by side in time, and the pairs must tile exactly (no gap, no overlap)
        let mut mz_pair = false;
        let mut time_pair = false;
        for t in d.tiles.iter().filter(|t| t.level < 4 && t.child_count == 2) {
            let a = &d.tiles[t.first_child as usize];
            let b = &d.tiles[t.first_child as usize + 1];
            if a.kind != TILE_KIND_GRID || b.kind != TILE_KIND_GRID {
                continue; // exact tiles have tight bounds
            }
            if a.rt_min == b.rt_min && a.rt_max == b.rt_max {
                assert_eq!(a.mz_max, b.mz_min, "m/z pair does not tile");
                mz_pair = true;
            } else if a.mz_min == b.mz_min && a.mz_max == b.mz_max {
                assert_eq!(a.rt_max, b.rt_min, "time pair does not tile");
                time_pair = true;
            }
        }
        assert!(mz_pair, "no m/z merge near the top of the tree");
        assert!(time_pair, "no time merge near the top of the tree");
    }

    #[test]
    fn ghosts_are_the_next_point_of_the_scan() {
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            strip_max_points: 100_000,
            strip_max_scans: 8,
            leaf_max_points: 512,
            root_max: 2,
            root_fanout: 2,
            ..Default::default()
        };
        let (bytes, _summary) = build_from_synth(
            &synth::presets::small(),
            &synth::WriteOptions::default(),
            opts,
        );
        let d = decode_file(bytes);
        let mut per_scan: std::collections::BTreeMap<u32, Vec<(f64, f32)>> = Default::default();
        let mut exact_count = 0;
        for t in &d.tiles {
            if t.kind != TILE_KIND_EXACT {
                continue;
            }
            exact_count += 1;
            let e = ExactTile::decode(&tile_payload(&d, t)).expect("exact payload");
            assert_eq!(e.ghost_mz.len(), e.scans.len());
            assert_eq!(e.ghost_intensity.len(), e.scans.len());
            for s in &e.scans {
                let a = s.point_offset as usize;
                let b = (s.point_offset + s.point_count) as usize;
                per_scan.entry(s.scan_id).or_default().extend(
                    e.mz[a..b]
                        .iter()
                        .copied()
                        .zip(e.intensity[a..b].iter().copied()),
                );
            }
        }
        assert!(exact_count >= 2, "expected many exact tiles");
        for v in per_scan.values_mut() {
            v.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        }
        let mut any_ghost = false;
        for t in &d.tiles {
            if t.kind != TILE_KIND_EXACT {
                continue;
            }
            let e = ExactTile::decode(&tile_payload(&d, t)).expect("exact payload");
            for (si, s) in e.scans.iter().enumerate() {
                let last = e.mz[(s.point_offset + s.point_count - 1) as usize];
                let pts = &per_scan[&s.scan_id];
                let expect = pts.iter().find(|(m, _)| *m > last);
                let gmz = e.ghost_mz[si];
                match expect {
                    Some((m, i)) => {
                        assert!(!gmz.is_nan(), "scan {} should have a ghost", s.scan_id);
                        assert_eq!(gmz, *m, "ghost m/z for scan {}", s.scan_id);
                        assert_eq!(
                            e.ghost_intensity[si], *i,
                            "ghost intensity for scan {}",
                            s.scan_id
                        );
                        any_ghost = true;
                    }
                    None => assert!(gmz.is_nan(), "scan {} should have no ghost", s.scan_id),
                }
            }
        }
        assert!(any_ghost, "at least one non-NaN ghost expected");
    }

    #[test]
    fn single_scan_file() {
        let params = SynthParams {
            ms2_every: None,
            ..synth::presets::tiny()
        };
        let mut p = params;
        p.n_scans = 1;
        let (bytes, summary) = build_from_synth(
            &p,
            &synth::WriteOptions::default(),
            BuilderOptions::default(),
        );
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        assert_eq!(d.scans.len(), 1);
        // single scan: rt_end = rt + 1.0 is checked in check_invariants
        // one strip = at most STRIP_MZ_SLICES roots (PLAN_FIX5)
        assert!(summary.root_count >= 1 && summary.root_count as usize <= consts::STRIP_MZ_SLICES);
    }

    #[test]
    fn strip_root_can_be_an_exact_tile() {
        // 4 scans of ~150 points, strip capacity 2 scans, leaf_max 4096:
        // every strip root is a single exact tile; root_max=1 forces a pyramid
        // whose parent grids must be computed from exact roots' points.
        let mut p = synth::presets::tiny();
        p.n_scans = 4;
        p.mz_step = 1.5;
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            strip_max_scans: 2,
            strip_max_points: 60_000,
            leaf_max_points: 8192,
            root_max: 1,
            root_fanout: 2,
            strip_mz_slices: 1, // one full-width root per strip, as this test assumes
            ..Default::default()
        };
        let (bytes, summary) = build_from_synth(&p, &synth::WriteOptions::default(), opts);
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        assert_eq!(summary.root_count, 1);
        assert_eq!(d.tiles[0].kind, TILE_KIND_GRID); // pyramid parent
        assert!(d.tiles[0].child_count >= 2);
        // the strip roots are exact tiles
        assert!(d.tiles[1..].iter().all(|t| t.kind == TILE_KIND_EXACT));
    }

    #[test]
    fn all_empty_scans_is_no_ms1_data() {
        // profile preset but min_intensity filters out everything
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            min_intensity: Some(f32::MAX),
            ..Default::default()
        };
        let params = synth::presets::tiny();
        let mzml = synth::generate(&params);
        let mut buf = Vec::new();
        synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
        let reader = MzmlReader::new(&buf[..]).unwrap();
        let sink = VecSink::default();
        let err = build(reader, sink, &opts, &mut |_b, _s| {}).unwrap_err();
        assert!(matches!(err, BuildError::NoMs1Data), "{err}");
    }

    #[test]
    fn non_increasing_rt_is_rejected() {
        let mut mzml = synth::generate(&synth::presets::tiny());
        mzml.iter_mut().for_each(|s| s.rt_seconds = 0.0);
        let mut buf = Vec::new();
        synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
        let reader = MzmlReader::new(&buf[..]).unwrap();
        let sink = VecSink::default();
        let err = build(reader, sink, &BuilderOptions::default(), &mut |_b, _s| {}).unwrap_err();
        assert!(
            matches!(err, BuildError::NotSequential { spectrum_index, .. } if spectrum_index >= 1),
            "{err}"
        );
    }

    // ---- F11 / D5: checkpointed builds -----------------------------------

    fn synth_buf(params: &SynthParams) -> Vec<u8> {
        let mzml = synth::generate(params);
        let mut buf = Vec::new();
        synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
        buf
    }

    fn opts_with_strips(buf_len: usize, strip_max_scans: usize) -> BuilderOptions {
        BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            source_name: "test.mzml".into(),
            source_size_bytes: buf_len as u64,
            strip_max_scans,
            ..Default::default()
        }
    }

    fn checkpoint_tiles(
        bytes: &[u8],
    ) -> (
        crate::reader::LcmsFile<crate::reader::MemSource>,
        Vec<(u64, u32, u32)>,
    ) {
        let f =
            crate::reader::LcmsFile::open_with(crate::reader::MemSource::new(bytes.to_vec()), true)
                .unwrap();
        let set = f
            .tiles
            .iter()
            .map(|t| (t.offset, t.length, t.raw_length))
            .collect();
        (f, set)
    }

    #[test]
    fn checkpoint_tail_is_readable_while_the_build_is_incomplete() {
        let buf = synth_buf(&synth::presets::small());
        let opts = opts_with_strips(buf.len(), 10);
        let mut session = BuildSession::new(
            MzmlReader::new(&buf[..]).unwrap(),
            VecSink::default(),
            opts.clone(),
        );
        let st = session.step(usize::MAX).unwrap();
        assert_eq!(st, StepStatus::StripBuilt);
        let ck = session.checkpoint().unwrap();
        assert!(ck.tail_offset > consts::HEADER_SIZE as u64);
        assert_eq!(ck.file_length, session.b.sink.bytes.len() as u64);
        assert!(ck.tile_count > 0 && ck.scan_count > 0);

        let snap0 = session.b.sink.bytes.clone();
        let (mut f, _) = checkpoint_tiles(&snap0);
        assert_eq!(f.header.flags & FLAG_BUILD_COMPLETE, 0);
        assert_eq!(f.header.file_length, snap0.len() as u64);

        // structure: children contiguous/in range, counts agree with META
        let probs = crate::verify::verify_structure(&mut f);
        assert!(probs.is_empty(), "{probs:?}");
        assert_eq!(f.scans.len() as u64, ck.scan_count);

        // every tile payload in the provisional index inflates and decodes
        for i in 0..f.tiles.len() {
            let t = f.read_tile(i).unwrap();
            match t {
                crate::reader::Tile::Grid { tile, .. } => assert!(tile.w > 0 && tile.h > 0),
                crate::reader::Tile::Exact { tile, .. } => assert!(!tile.scans.is_empty()),
            }
        }

        // D5: the provisional META key records how far the build has read
        let p = f.meta.provisional.expect("provisional META key");
        assert_eq!(p.bytes_consumed, session.bytes_consumed());
        assert_eq!(p.source_size_bytes, opts.source_size_bytes);
        assert!(f.provisional.is_some());

        // the strict open still rejects a checkpoint file (S5 behaviour)
        assert!(
            crate::reader::LcmsFile::open(crate::reader::MemSource::new(snap0.clone())).is_err()
        );

        // checkpoint twice in a row: byte-identical writes apart from the
        // generation counter (MS2 plan 1.3 counts every tail write)
        let before = session.b.sink.bytes[..ck.file_length as usize].to_vec();
        let ck2 = session.checkpoint().unwrap();
        let after = &session.b.sink.bytes[..ck2.file_length as usize];
        assert_same_except_generation(&before, after);
        assert_eq!(ck2.tail_offset, ck.tail_offset);
        assert_eq!(ck2.file_length, ck.file_length);

        // keep building: the snapshot taken at a checkpoint stays openable
        session.step(usize::MAX).unwrap();
        let (mut f0, _) = checkpoint_tiles(&snap0);
        assert!(crate::verify::verify_structure(&mut f0).is_empty());
        let scan_points: u64 = f0.scans.iter().map(|s| u64::from(s.n_points)).sum();
        assert_eq!(f0.meta.point_count, scan_points);

        // the next checkpoint overwrites the provisional tail (D5): tile offsets
        // and payload lengths keep the same contents (except index/first_child/level)
        let ck3 = session.checkpoint().unwrap();
        assert!(ck3.tail_offset > ck.tail_offset);
        let snap3 = session.b.sink.bytes.clone();
        let (_f3, t3) = checkpoint_tiles(&snap3);
        let mut old_tiles = f0.tiles.clone();
        for (i, rec) in old_tiles.iter_mut().enumerate() {
            rec.first_child = 0;
            rec.level = 0;
            // match by payload identity, since BFS index changes between checkpoints
            let matching: Vec<_> = t3
                .iter()
                .filter(|(_, l, rl)| {
                    let _ = i;
                    *l == rec.length && *rl == rec.raw_length
                })
                .collect();
            assert!(
                matching.iter().any(|(o, _, _)| *o == rec.offset),
                "tile {i} payload {}..{} missing at the next checkpoint",
                rec.offset,
                rec.offset + u64::from(rec.length)
            );
        }
    }

    #[test]
    fn checkpointed_builds_are_byte_identical_for_every_preset() {
        let presets = [
            synth::presets::tiny(),
            synth::presets::small(),
            synth::presets::big(3),
        ];
        for params in &presets {
            let buf = synth_buf(params);
            let opts = opts_with_strips(buf.len(), 7);

            let (plain_summary, plain_sink) = build(
                MzmlReader::new(&buf[..]).unwrap(),
                VecSink::default(),
                &opts,
                &mut |_b, _s| {},
            )
            .unwrap();

            let mut session = BuildSession::new(
                MzmlReader::new(&buf[..]).unwrap(),
                VecSink::default(),
                opts.clone(),
            );
            let mut prev_tiles: Option<Vec<TileRecord>> = None;
            loop {
                let st = session.step(7).unwrap();
                match st {
                    StepStatus::InputEnded => break,
                    StepStatus::Working => continue,
                    StepStatus::StripBuilt => {}
                }
                let ck = session.checkpoint().unwrap();
                let (mut f, _) = checkpoint_tiles(&session.b.sink.bytes);
                assert_eq!(f.header.flags & FLAG_BUILD_COMPLETE, 0);
                assert!(crate::verify::verify_structure(&mut f).is_empty());
                assert_eq!(f.scans.len() as u64, ck.scan_count);
                let mut recs = f.tiles.clone();
                for i in 0..f.tiles.len() {
                    f.read_tile(i).unwrap();
                }
                if let Some(prev) = &prev_tiles {
                    // payload identity (offset, length, raw_length) is stable
                    let stable: Vec<(u64, u32, u32)> = recs
                        .iter()
                        .map(|r| (r.offset, r.length, r.raw_length))
                        .collect();
                    for p in prev {
                        assert!(
                            stable.contains(&(p.offset, p.length, p.raw_length)),
                            "preset n_scans={}: tile payload {} moved between checkpoints",
                            params.n_scans,
                            p.offset
                        );
                    }
                    // record contents identical except index/first_child/level
                    for p in prev {
                        let mut q = *p;
                        q.first_child = 0;
                        q.level = 0;
                        let mut q_found = None;
                        for r in &mut recs {
                            let mut c = *r;
                            c.first_child = 0;
                            c.level = 0;
                            if c.offset == q.offset {
                                q_found = Some(c);
                                break;
                            }
                        }
                        let q_found = q_found.expect("checkpoint tile record disappeared entirely");
                        assert_eq!(
                            format!("{q_found:?}"),
                            format!("{q:?}"),
                            "preset: checkpoint tile record contents changed"
                        );
                    }
                }
                prev_tiles = Some(recs);
            }
            let (ck_summary, ck_sink) = session.finish_with_sink().unwrap();
            assert_same_except_generation(&plain_sink.bytes, &ck_sink.bytes);
            assert_eq!(plain_summary.scan_count, ck_summary.scan_count);
            assert_eq!(plain_summary.point_count, ck_summary.point_count);
            assert_eq!(plain_summary.tile_count, ck_summary.tile_count);
            assert_eq!(plain_summary.file_length, ck_summary.file_length);
        }
    }

    #[test]
    fn final_file_is_byte_identical_with_and_without_checkpoints() {
        let buf = synth_buf(&synth::presets::small());
        let opts = opts_with_strips(buf.len(), 10);

        let (plain_summary, plain_sink) = build(
            MzmlReader::new(&buf[..]).unwrap(),
            VecSink::default(),
            &opts,
            &mut |_b, _s| {},
        )
        .unwrap();

        let mut session =
            BuildSession::new(MzmlReader::new(&buf[..]).unwrap(), VecSink::default(), opts);
        loop {
            let st = session.step(usize::MAX).unwrap();
            if st == StepStatus::InputEnded {
                break;
            }
            session.checkpoint().unwrap();
        }
        let (ck_summary, ck_sink) = session.finish_with_sink().unwrap();
        assert_same_except_generation(&plain_sink.bytes, &ck_sink.bytes);
        assert_eq!(plain_summary.scan_count, ck_summary.scan_count);
        assert_eq!(plain_summary.tile_count, ck_summary.tile_count);
        assert_eq!(plain_summary.file_length, ck_summary.file_length);
    }

    #[test]
    fn min_intensity_drops_points_and_clears_faithful() {
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            min_intensity: Some(100.0),
            ..Default::default()
        };
        let (bytes, summary) = build_from_synth(
            &synth::presets::tiny(),
            &synth::WriteOptions::default(),
            opts,
        );
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        assert!(!summary.faithful);
        assert!(!d.meta.faithful);
        assert_eq!(d.meta.options.min_intensity, Some(100.0));
        // every stored point is >= the threshold
        for t in d.tiles.iter().filter(|t| t.kind == TILE_KIND_EXACT) {
            let e = ExactTile::decode(&tile_payload(&d, t)).unwrap();
            assert!(e.intensity.iter().all(|&i| i >= 100.0));
        }
        let (_, s2) = build_from_synth(
            &synth::presets::tiny(),
            &synth::WriteOptions::default(),
            BuilderOptions::default(),
        );
        assert!(summary.point_count < s2.point_count);
    }

    #[test]
    fn progress_is_called_once_per_strip() {
        let params = synth::presets::small();
        let mzml = synth::generate(&params);
        let mut buf = Vec::new();
        synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
        let reader = MzmlReader::new(&buf[..]).unwrap();
        let sink = VecSink::default();
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            strip_max_scans: 10,
            ..Default::default()
        };
        let mut calls: Vec<(u64, u64)> = Vec::new();
        build(reader, sink, &opts, &mut |b, s| calls.push((b, s))).unwrap();
        // 300 scans in strips of <= 10 scans -> >= 30 strips, scans_done non-decreasing
        assert!(calls.len() >= 30, "strips {}", calls.len());
        for w in calls.windows(2) {
            assert!(w[1].1 >= w[0].1);
        }
        assert_eq!(calls.last().unwrap().1, 300);
    }

    #[test]
    fn build_is_deterministic() {
        let (a, sa) = build_from_synth(
            &synth::presets::tiny(),
            &synth::WriteOptions::default(),
            BuilderOptions::default(),
        );
        let (b, sb) = build_from_synth(
            &synth::presets::tiny(),
            &synth::WriteOptions::default(),
            BuilderOptions::default(),
        );
        // K3 step 1: the phase timings are not deterministic; the rest must be
        let mut sa = sa;
        let mut sb = sb;
        sa.timing = BuildTiming::default();
        sb.timing = BuildTiming::default();
        assert_eq!(a, b);
        assert_eq!(sa, sb);
    }

    #[test]
    fn large_point_counts_survive_in_records() {
        // u64 offsets / u32 counts sanity: 1000 scans x ~150 points
        let mut p = synth::presets::tiny();
        p.n_scans = 1000;
        p.scan_spacing_seconds = 1.0;
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            strip_max_scans: 100,
            ..Default::default()
        };
        let (bytes, summary) = build_from_synth(&p, &synth::WriteOptions::default(), opts);
        let d = decode_file(bytes);
        check_invariants(&d, &summary);
        assert_eq!(summary.scan_count, 1000);
    }

    // --- K2b part C: source metadata (SRCM) ---------------------------------

    #[test]
    fn mzml_build_stores_the_header_as_srcm() {
        let buf = synth_buf(&synth::presets::tiny());
        let src = crate::mzml::MzmlSource::new(&buf[..]).unwrap();
        let (_, sink) = build(
            src,
            VecSink::default(),
            &opts_with_strips(buf.len(), 10),
            &mut |_b, _s| {},
        )
        .unwrap();
        let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
        let srcm = f.srcm.clone().expect("SRCM section present");
        let v: serde_json::Value = serde_json::from_str(&srcm).unwrap();
        assert_eq!(v["source_format"], "mzML");
        let head = v["mzml_header"].as_str().unwrap();
        assert!(
            head.starts_with("<?xml")
                || head.starts_with("<mzML")
                || head.starts_with("<indexedmzML"),
            "mzml_header starts with {head:.60}"
        );
        assert!(!head.contains("<spectrumList"));
    }

    #[test]
    fn checkpoint_tails_have_no_srcm() {
        let buf = synth_buf(&synth::presets::tiny());
        let src = crate::mzml::MzmlSource::new(&buf[..]).unwrap();
        let mut session =
            BuildSession::new(src, VecSink::default(), opts_with_strips(buf.len(), 10));
        session.step(usize::MAX).unwrap();
        let ck = session.checkpoint().unwrap();
        let snap = session.b.sink.bytes[..ck.file_length as usize].to_vec();
        let f =
            crate::reader::LcmsFile::open_with(crate::reader::MemSource::new(snap), true).unwrap();
        assert!(
            f.srcm.is_none(),
            "SRCM must not appear in a provisional tail"
        );
    }

    #[test]
    fn stream_meta_record_becomes_srcm_verbatim() {
        use crate::scanstream::ScanStreamWriter;
        let scans = mzml_scans();
        let meta_text = r#"{"source_format":"ThermoRaw","raw_file":"a.raw"}"#;
        let mut stream: Vec<u8> = Vec::new();
        {
            let mut w = ScanStreamWriter::new(&mut stream, 0, false).unwrap();
            w.write_metadata(meta_text).unwrap();
            for s in &scans {
                w.write_scan(s).unwrap();
            }
            w.finish().unwrap();
        }
        let reader = crate::scanstream::ScanStreamReader::new(&stream[..]).unwrap();
        let (_, sink) = build(
            reader,
            VecSink::default(),
            &opts_with_strips(stream.len(), 10),
            &mut |_b, _s| {},
        )
        .unwrap();
        let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
        assert_eq!(f.srcm.as_deref(), Some(meta_text));
    }

    #[test]
    fn stream_without_meta_has_no_srcm_and_opens() {
        use crate::scanstream::ScanStreamWriter;
        let scans = mzml_scans();
        let mut stream: Vec<u8> = Vec::new();
        {
            let mut w = ScanStreamWriter::new(&mut stream, 0, false).unwrap();
            for s in &scans {
                w.write_scan(s).unwrap();
            }
            w.finish().unwrap();
        }
        let reader = crate::scanstream::ScanStreamReader::new(&stream[..]).unwrap();
        let (_, sink) = build(
            reader,
            VecSink::default(),
            &opts_with_strips(stream.len(), 10),
            &mut |_b, _s| {},
        )
        .unwrap();
        let mut f =
            crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
        assert!(f.srcm.is_none());
        assert!(crate::verify::verify_structure(&mut f).is_empty());
    }

    /// tiny synth scans as `mzml::Scan`, RT ascending.
    fn mzml_scans() -> Vec<Scan> {
        synth::generate(&synth::presets::tiny())
            .into_iter()
            .enumerate()
            .map(|(i, sc)| Scan {
                spectrum_index: i as u32,
                rt_seconds: sc.rt_seconds,
                mode: sc.mode,
                mz: sc.mz,
                intensity: sc.intensity,
                ms_level: 1,
                native_id: format!("scan={}", i + 1),
                type_key: String::new(),
                scan_window: None,
                ms2: None,
            })
            .collect()
    }

    #[test]
    fn invalid_source_metadata_is_skipped_not_fatal() {
        struct Bad {
            scans: Vec<Scan>,
        }
        impl ScanSource for Bad {
            fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
                Ok(self.scans.pop())
            }
            fn bytes_consumed(&self) -> u64 {
                0
            }
            fn source_metadata(&mut self) -> Option<String> {
                Some("not json".to_string())
            }
        }
        let mut scans = mzml_scans();
        scans.reverse(); // pop hands them back in ascending RT
        let (summary, sink) = build(
            Bad { scans },
            VecSink::default(),
            &BuilderOptions::default(),
            &mut |_b, _s| {},
        )
        .unwrap();
        assert!(summary.srcm_invalid, "the build must flag the bad text");
        let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
        assert!(f.srcm.is_none(), "no SRCM section for invalid metadata");
    }

    // --- C4: MS2 store tests (MS2 plan 1.5-1.8) -------------------------------

    fn ms2_opts(ms2: Ms2Mode) -> BuilderOptions {
        BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            ms2,
            ..Default::default()
        }
    }

    fn ms2_file(
        preset: impl Fn() -> synth::SynthParams,
        ms2: Ms2Mode,
    ) -> crate::reader::LcmsFile<crate::reader::MemSource> {
        let (bytes, _) =
            build_from_synth(&preset(), &synth::WriteOptions::default(), ms2_opts(ms2));
        crate::reader::LcmsFile::open(crate::reader::MemSource::new(bytes)).unwrap()
    }

    /// (mz, intensity) peaks of every M2IX record, via their blocks.
    fn ms2_peaks_of(
        f: &mut crate::reader::LcmsFile<crate::reader::MemSource>,
    ) -> Vec<(Vec<f64>, Vec<f32>)> {
        let m2ix = f.m2ix.clone().unwrap();
        let mut out = Vec::with_capacity(m2ix.len());
        for rec in &m2ix {
            if rec.flags & MS2_FLAG_PEAKS == 0 {
                out.push((Vec::new(), Vec::new()));
                continue;
            }
            let (mz, ints) = f.read_ms2_block(rec.block as usize).unwrap();
            let a = rec.first_peak as usize;
            let n = rec.n_peaks as usize;
            out.push((mz[a..a + n].to_vec(), ints[a..a + n].to_vec()));
        }
        out
    }

    fn ms2_presets() -> (synth::SynthParams, synth::SynthParams) {
        (synth::presets::small_dda(), synth::presets::small_dia())
    }

    #[test]
    fn ms2_dda_default_index_and_peak_filter() {
        let (preset, _) = ms2_presets();
        let mut f = ms2_file(|| preset.clone(), Ms2Mode::Top(None));
        let m = f.meta.ms2.clone().expect("ms2 meta");
        assert_eq!(m.acquisition, Ms2Acquisition::Dda);
        assert_eq!(m.top_n, Some(20));
        assert_eq!(m.window_mz, 100.0);
        assert_eq!(m.spectra, 1500);
        assert_eq!(f.m2ix.as_ref().unwrap().len(), 1500);
        assert!(f.m2wn.is_none(), "no window table for DDA");

        // native IDs round-trip through SIDS for every spectrum
        let sids = f.sids.clone().unwrap();
        assert_eq!(sids.len(), 1800);
        for s in &sids {
            assert_eq!(
                String::from_utf8(s.id.clone()).unwrap(),
                format!(
                    "controllerType=0 controllerNumber=1 scan={}",
                    s.spectrum_index + 1
                )
            );
        }

        let m2ix = f.m2ix.clone().unwrap();
        let peaks = ms2_peaks_of(&mut f);
        assert_eq!(peaks.len(), 1500);
        let stored: u64 = peaks.iter().map(|p| p.0.len() as u64).sum();
        assert_eq!(stored, m.peaks_stored);
        assert!(
            m.peaks_stored < m.peaks_source,
            "top filter must drop peaks"
        );
        for (i, (mz, ints)) in peaks.iter().enumerate() {
            assert_eq!(mz.len(), m2ix[i].n_peaks as usize);
            assert!(ints.iter().all(|v| *v != 0.0), "record {i} kept a zero");
            if let Some(w) = mz.windows(2).find(|w| w[1] <= w[0]) {
                panic!("record {i}: m/z not ascending: {w:?}");
            }
            let mut per_window: std::collections::BTreeMap<i64, usize> = Default::default();
            for x in mz.iter() {
                *per_window.entry((*x / 100.0).floor() as i64).or_default() += 1;
            }
            if let Some((&w, &n)) = per_window.iter().max_by_key(|(_, n)| **n) {
                assert!(n <= 20, "record {i}: {n} peaks in window {w}");
            }
        }

        // the most intense peak of each source spectrum survives: compare with
        // --ms2 all, whose records cover the same source spectra in the same order
        let (preset, _) = ms2_presets();
        let mut f_all = ms2_file(|| preset.clone(), Ms2Mode::All);
        let m_all = f_all.meta.ms2.clone().unwrap();
        assert_eq!(m_all.top_n, None);
        assert_eq!(m_all.peaks_stored, m.peaks_source);
        let peaks_all = ms2_peaks_of(&mut f_all);
        assert_eq!(peaks_all.len(), 1500);
        for i in 0..1500 {
            let src = peaks_all[i].1.iter().copied().fold(0.0f32, f32::max);
            let kept = peaks[i].1.iter().copied().fold(0.0f32, f32::max);
            assert_eq!(kept, src, "record {i}: brightest source peak lost");
        }
    }

    #[test]
    fn ms1_key_ignores_lock() {
        assert_eq!(
            normalize_ms1_key("FTMS + p NSI Full lock ms [400.0000-1000.0000]"),
            normalize_ms1_key("FTMS + p NSI Full ms [400.0000-1000.0000]")
        );
        assert_eq!(normalize_ms1_key("+|SIM|x"), "+|SIM|x");
        assert_ne!(
            normalize_ms1_key("FTMS + p NSI Full ms [400.0000-1000.0000]"),
            normalize_ms1_key("FTMS - p NSI Full ms [400.0000-1000.0000]")
        );
    }

    #[test]
    fn classify_ms2_repeated_dda_precursors_are_dda() {
        // 500 DDA spectra cycling over 98 background ions, +-0.8 m/z
        let mut b = Vec::new();
        for i in 0..500 {
            let t = 320.0 + 7.3 * (i % 98) as f64;
            b.push((t - 0.8, t + 0.8));
        }
        assert_eq!(classify_ms2(&b), Ms2Acquisition::Dda);
    }

    #[test]
    fn classify_ms2_tiling_windows_are_dia() {
        let mut b = Vec::new();
        for i in 0..500 {
            let lo = 400.0 + 23.0 * (i % 26) as f64;
            b.push((lo, lo + 24.0)); // 1 m/z overlap
        }
        assert_eq!(classify_ms2(&b), Ms2Acquisition::Dia);
        assert_eq!(classify_ms2(&[]), Ms2Acquisition::Unknown);
        assert_eq!(
            classify_ms2(&[(f64::NAN, f64::NAN)]),
            Ms2Acquisition::Unknown
        );
    }

    #[test]
    fn ms2_off_writes_m2ix_and_sids_but_no_blocks() {
        let (preset, _) = ms2_presets();
        let f = ms2_file(|| preset.clone(), Ms2Mode::Off);
        let tags: Vec<[u8; 4]> = f.dir.iter().map(|e| e.tag).collect();
        assert!(tags.contains(&format::TAG_M2IX));
        assert!(tags.contains(&format::TAG_SIDS));
        assert!(!tags.contains(&format::TAG_M2BK));
        assert!(!tags.contains(&format::TAG_M2WN));
        assert!(f.m2bk.is_none());
        let m = f.meta.ms2.clone().unwrap();
        assert_eq!(m.peaks, Ms2PeaksMode::Off);
        assert_eq!(m.top_n, None);
        assert_eq!(m.spectra, 1500);
        for rec in f.m2ix.as_ref().unwrap() {
            assert_eq!(rec.n_peaks, 0);
            assert_eq!(rec.flags & MS2_FLAG_PEAKS, 0);
            assert_eq!(rec.block, MS2_NO_BLOCK);
        }
    }

    #[test]
    fn ms2_dia_windows_and_record_links() {
        let (mut preset, _) = ms2_presets();
        preset.ms2_kind = synth::Ms2Kind::Dia;
        let f = ms2_file(|| preset.clone(), Ms2Mode::Top(None));
        let m = f.meta.ms2.clone().unwrap();
        assert_eq!(m.acquisition, Ms2Acquisition::Dia);
        assert_eq!(m.top_n, Some(50));
        assert_eq!(m.spectra, 6000);
        let wn = f.m2wn.clone().unwrap();
        assert_eq!(wn.len(), 20);
        for (i, w) in wn.iter().enumerate() {
            assert_eq!(w.lo, 400.0 + 20.0 * i as f64);
            assert_eq!(w.hi, w.lo + 20.0);
        }
        for (i, rec) in f.m2ix.clone().unwrap().iter().enumerate() {
            assert_ne!(rec.window, MS2_NO_WINDOW, "record {i} has no window");
            let w = &wn[rec.window as usize];
            assert!(
                (f64::from(rec.iso_lo) - w.lo).abs() < 1e-3
                    && (f64::from(rec.iso_hi) - w.hi).abs() < 1e-3,
                "record {i}: window {} is [{}, {}] not [{}, {}]",
                rec.window,
                w.lo,
                w.hi,
                rec.iso_lo,
                rec.iso_hi
            );
        }
        // every window carries many spectra
        let mut counts = vec![0u32; 20];
        for rec in f.m2ix.as_ref().unwrap() {
            counts[rec.window as usize] += 1;
        }
        assert!(counts.iter().all(|c| *c >= 3), "{counts:?}");
    }

    #[test]
    fn ms2_ms1_selection_for_mixed_polarity() {
        let (_bytes, summary) = build_from_synth(
            &synth::presets::small_mixed(),
            &synth::WriteOptions::default(),
            ms2_opts(Ms2Mode::Top(None)),
        );
        assert_eq!(summary.scan_count, 150);
        assert_eq!(summary.ms1_skipped, 150);
        let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(_bytes)).unwrap();
        let sel = f.meta.ms1_selection.clone().expect("ms1_selection");
        assert_eq!(sel.kept, 150);
        assert_eq!(sel.skipped, 150);
        assert_eq!(f.scans.len(), 150);
        assert_eq!(f.meta.scan_count, 150);
        assert_eq!(sel.others.len(), 1);
        assert_eq!(sel.others.values().sum::<u64>(), 150);
        assert!(f.m2ix.is_none(), "small_mixed has no MS2");
    }

    #[test]
    fn ms2_absent_sections_and_payload_identity_vs_c2() {
        let (bytes, _) = build_from_synth(
            &synth::presets::small(),
            &synth::WriteOptions::default(),
            ms2_opts(Ms2Mode::Top(None)),
        );
        let f =
            crate::reader::LcmsFile::open(crate::reader::MemSource::new(bytes.clone())).unwrap();
        let tags: Vec<[u8; 4]> = f.dir.iter().map(|e| e.tag).collect();
        assert!(!tags.contains(&format::TAG_M2IX));
        assert!(!tags.contains(&format::TAG_M2BK));
        assert!(!tags.contains(&format::TAG_M2WN));
        assert!(tags.contains(&format::TAG_SIDS));
        // the bare legacy MS2 spectra are counted but not indexed
        assert_eq!(f.meta.ms2, None);
        assert!(f.sids.as_ref().unwrap().len() == f.scans.len());
        let baseline_path = format!(
            "{}/../../testdata/out/baseline_small_c2.lcms",
            env!("CARGO_MANIFEST_DIR")
        );
        let base = match std::fs::read(&baseline_path) {
            Ok(b) => b,
            Err(_) => {
                eprintln!("not run: {baseline_path} missing (C2 baseline build)");
                return;
            }
        };
        let new_tail = f.header.tail_offset as usize;
        let base_file =
            crate::reader::LcmsFile::open(crate::reader::MemSource::new(base.clone())).unwrap();
        let base_tail = base_file.header.tail_offset as usize;
        assert_eq!(
            bytes[consts::HEADER_SIZE..new_tail],
            base[consts::HEADER_SIZE..base_tail],
            "MS2 work changed tile payload bytes"
        );
    }

    #[test]
    fn checkpointed_small_dda_matches_and_provisional_blocks_are_closed() {
        let mzml = synth::generate(&synth::presets::small_dda());
        let mut buf = Vec::new();
        synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
        // small block cap so mid-build checkpoints actually list closed blocks
        let opts = BuilderOptions {
            encoding_override: Some(1),
            intensity: pack::IntensityStorage::Lossless,
            m2bk_max_spectra: 50,
            ..opts_with_strips(buf.len(), 10)
        };

        let (plain_summary, plain_sink) = build(
            MzmlReader::new(&buf[..]).unwrap(),
            VecSink::default(),
            &opts,
            &mut |_b, _s| {},
        )
        .unwrap();
        assert_eq!(plain_summary.ms2_spectra, 1500);
        assert_eq!(plain_summary.ms2_blocks, 30);

        let mut session =
            BuildSession::new(MzmlReader::new(&buf[..]).unwrap(), VecSink::default(), opts);
        let mut saw_checkpoint_ms2 = false;
        loop {
            let st = session.step(usize::MAX).unwrap();
            if st == StepStatus::InputEnded {
                break;
            }
            let ck = session.checkpoint().unwrap();
            let (mut f, _) = checkpoint_tiles(&session.b.sink.bytes[..ck.file_length as usize]);
            assert!(crate::verify::verify_structure(&mut f).is_empty());
            if let Some(m2bk) = &f.m2bk {
                assert!(!m2bk.is_empty(), "a mid-build tail must list closed blocks");
                saw_checkpoint_ms2 = true;
                let m2ix = f.m2ix.clone().unwrap();
                let mut covered = 0usize;
                for (i, b) in m2bk.iter().enumerate() {
                    let start = b.first_spectrum as usize;
                    let end = start + b.spectrum_count as usize;
                    for rec in &m2ix[start..end] {
                        assert_eq!(rec.block, i as u32);
                        assert_ne!(rec.flags & MS2_FLAG_PEAKS, 0);
                    }
                    covered += end - start;
                }
                // M2IX records past the covered prefix have peaks only for pending
                // (decided) spectra buffered in this strip - and none of those may
                // claim a block.
                for rec in &m2ix[covered..] {
                    assert_eq!(rec.block, MS2_NO_BLOCK);
                    assert_eq!(rec.flags & MS2_FLAG_PEAKS, 0);
                }
            }
        }
        assert!(saw_checkpoint_ms2);
        let (ck_summary, ck_sink) = session.finish_with_sink().unwrap();
        assert_same_except_generation(&plain_sink.bytes, &ck_sink.bytes);
        assert_eq!(ck_summary.ms2_spectra, 1500);
        assert_eq!(ck_summary.scan_count, 300);
    }
}
