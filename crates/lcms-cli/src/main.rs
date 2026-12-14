//! `lcms` — build, inspect and prove `.lcms` files (PLAN.md S5 step 3).

use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{bail, Context, Result};

use clap::{Parser, Subcommand, ValueEnum};
use lcms_core::builder::{self, BuilderOptions, FileSink, ScanSource};
use lcms_core::format;
use lcms_core::mzml::{MzmlReader, Scan};
use lcms_core::reader::{FileSource, LcmsFile, Tile};
use lcms_core::scanstream::{ScanStreamReader, ScanStreamWriter, MAGIC as SCAN_MAGIC};
use lcms_core::synth;
use lcms_core::verify;

/// K3 step 2: run the scan source on its own thread; scans cross a bounded
/// channel to the builder, `bytes_consumed` lives in an atomic the reader
/// thread updates, and the source's `SRCM` text is handed back the same way.
struct ThreadedSource {
    rx: std::sync::mpsc::Receiver<Result<Scan, lcms_core::builder::SourceError>>,
    consumed: std::sync::Arc<std::sync::atomic::AtomicU64>,
    meta: std::sync::Arc<std::sync::Mutex<Option<String>>>,
    mobility: Option<format::MobilityInfo>,
}

impl ThreadedSource {
    fn spawn<S>(mut src: S, ms2_peaks: bool) -> Self
    where
        S: ScanSource + Send + 'static,
    {
        use std::sync::atomic::Ordering;
        // MS2 plan 1.7: ask for MS2 peak arrays before the reader thread starts
        src.set_ms2_peaks(ms2_peaks);
        let mobility = src.mobility_info();
        let (tx, rx) = std::sync::mpsc::sync_channel(64);
        let consumed = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let meta = std::sync::Arc::new(std::sync::Mutex::new(None));
        {
            let consumed = std::sync::Arc::clone(&consumed);
            let meta = std::sync::Arc::clone(&meta);
            std::thread::spawn(move || {
                loop {
                    match src.next_spectrum() {
                        Ok(Some(sc)) => {
                            consumed.store(src.bytes_consumed(), Ordering::Relaxed);
                            if tx.send(Ok(sc)).is_err() {
                                break; // builder went away
                            }
                        }
                        Ok(None) => break,
                        Err(e) => {
                            let _ = tx.send(Err(e));
                            break;
                        }
                    }
                }
                *meta.lock().unwrap() = src.source_metadata();
                drop(tx);
            });
        }
        Self {
            rx,
            consumed,
            meta,
            mobility,
        }
    }
}

impl ScanSource for ThreadedSource {
    fn next_scan(&mut self) -> Result<Option<Scan>, lcms_core::builder::SourceError> {
        match self.rx.recv() {
            Ok(Ok(scan)) => Ok(Some(scan)),
            Ok(Err(e)) => Err(e),
            Err(_) => Ok(None), // sender dropped: the reader finished or failed
        }
    }
    fn bytes_consumed(&self) -> u64 {
        self.consumed.load(std::sync::atomic::Ordering::Relaxed)
    }
    // clone, not take: acquisition_hint is consulted later (in write_tail) and
    // needs the same text
    fn source_metadata(&mut self) -> Option<String> {
        self.meta.lock().unwrap().clone()
    }
    fn acquisition_hint(&self) -> (Option<[f64; 2]>, Option<f64>) {
        // the reader thread stores the META text when it finishes, which is
        // before the builder ever writes the tail
        let guard = self.meta.lock().unwrap();
        lcms_core::scanstream::meta_acquisition(guard.as_deref().unwrap_or(""))
    }
    fn mobility_info(&self) -> Option<format::MobilityInfo> {
        self.mobility.clone()
    }
}

#[derive(Parser)]
#[command(name = "lcms", about = "lcmsWorld Web file tool")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, clap::ValueEnum)]
enum Preset {
    Tiny,
    Small,
    Big,
    SmallDda,
    SmallDia,
    SmallMixed,
    SmallIm,
}

#[derive(Clone, ValueEnum)]
enum FormatOpt {
    Auto,
    Mzml,
    Stream,
}

#[derive(Clone, Copy, ValueEnum)]
enum OnOff {
    On,
    Off,
}

#[derive(Subcommand)]
enum Command {
    /// Build a .lcms file from an mzML file, a Bruker timsTOF .d folder, or a scan stream ("-" = standard input)
    Build {
        input: PathBuf,
        /// Output path (default: input with .lcms extension; required for "-")
        #[arg(short, long)]
        out: Option<PathBuf>,
        /// Input format (auto peeks the first bytes for the stream magic)
        #[arg(long, value_enum, default_value = "auto")]
        format: FormatOpt,
        /// K2b: name stored in META source.name instead of the input path
        /// (needed when the input is `-`)
        #[arg(long)]
        source_name: Option<String>,
        /// Value recorded in META source.size_bytes; without it an input of `-`
        /// records 0 (a browser build records the dropped file's size instead)
        #[arg(long)]
        source_size: Option<u64>,
        /// Write a JSON progress object to this file at most once per second
        #[arg(long)]
        progress_file: Option<PathBuf>,
        /// Drop points with intensity below this value
        #[arg(long)]
        min_intensity: Option<f32>,
        /// Write a checkpoint (provisional tail + header) after a strip when at
        /// least n seconds have passed since the last one (F11/D5)
        #[arg(long)]
        checkpoint_secs: Option<f64>,
        /// Strip size override (F12 e2e compares browser builds built with the
        /// same strip layout)
        #[arg(long)]
        strip_max_scans: Option<usize>,
        /// K3 step 1: print phase timings to standard error (hidden)
        #[arg(long, hide = true)]
        timing: bool,
        /// K3 step 3: thread count for the parallel slice builder
        /// (default: all cores; 1 = no parallelism)
        #[arg(long)]
        threads: Option<usize>,
        /// MS2 plan 1.7: how MS2 peaks are stored (default `top`)
        #[arg(long, value_parser = parse_ms2_mode, default_value = "top")]
        ms2: lcms_core::builder::Ms2Mode,
        /// PLAN_COMPRESS 1.5: keep exact intensities (byte-shuffled f32)
        /// instead of the default log-scaled 0.1 % storage
        #[arg(long)]
        lossless: bool,
        /// PLAN_MOBILITY 2.3: store ion-mobility blocks when the source provides them
        #[arg(long, value_enum, default_value = "on")]
        mobility: OnOff,
    },
    /// Print META, tile counts and compression ratio
    Info {
        file: PathBuf,
        /// Print the SRCM source-metadata JSON and nothing else (K2b)
        #[arg(long)]
        source_metadata: bool,
    },
    /// Print the stored native spectrum IDs (spectrum_index TAB id); hidden
    #[command(hide = true)]
    Ids { file: PathBuf },
    /// hidden: print one MS2 spectrum's stored peaks as JSON (fixture generation)
    #[command(hide = true)]
    Ms2Peaks { file: PathBuf, index: usize },
    /// hidden: print every decoded tile and MS2 block as JSON (fixture generation)
    #[command(hide = true)]
    Values { file: PathBuf },
    /// Check structure, and fidelity when --source is given
    Verify {
        file: PathBuf,
        /// Source mzML to check point-for-point fidelity against
        #[arg(long)]
        source: Option<PathBuf>,
        /// Accept a checkpointed (incomplete) file: clear build flag, provisional
        /// META key, strip roots as roots (F11 step 4)
        #[arg(long)]
        allow_incomplete: bool,
    },
    /// Generate a synthetic mzML file
    GenMzml {
        #[command(flatten)]
        args: GenMzmlArgs,
    },
    /// Generate a synthetic ion-mobility .lcms file (PLAN_MOBILITY I2)
    SynthMobility {
        #[arg(short, long)]
        out: PathBuf,
    },
    /// Dump a tile's record and first values
    DumpTile { file: PathBuf, index: usize },
    /// Write an mzML or .lcms file back out as a scan stream (default: stdout).
    /// From a .lcms this re-indexes the file from itself (K2b part D).
    ExportStream {
        input: PathBuf,
        /// Output path (default: standard output)
        #[arg(short, long)]
        out: Option<PathBuf>,
        /// Accept a .lcms whose META faithful flag is false
        #[arg(long)]
        allow_filtered: bool,
    },
}

fn main() -> Result<()> {
    match real_main(Cli::parse()) {
        Ok(()) => Ok(()),
        Err(e) => {
            eprintln!("error: {e:#}");
            std::process::exit(1);
        }
    }
}

fn real_main(cli: Cli) -> Result<()> {
    match cli.command {
        Command::Build {
            input,
            out,
            format,
            progress_file,
            source_name,
            source_size,
            min_intensity,
            checkpoint_secs,
            strip_max_scans,
            timing,
            threads,
            ms2,
            lossless,
            mobility,
        } => cmd_build(
            input,
            out,
            format,
            progress_file,
            source_name,
            source_size,
            min_intensity,
            checkpoint_secs,
            strip_max_scans,
            timing,
            threads,
            ms2,
            lossless,
            mobility,
        ),
        Command::Ids { file } => cmd_ids(file),
        Command::Ms2Peaks { file, index } => cmd_ms2_peaks(file, index),
        Command::Values { file } => cmd_values(file),
        Command::Info {
            file,
            source_metadata,
        } => cmd_info(file, source_metadata),
        Command::Verify {
            file,
            source,
            allow_incomplete,
        } => cmd_verify(file, source, allow_incomplete),
        Command::GenMzml { args } => cmd_gen_mzml(args),
        Command::SynthMobility { out } => cmd_synth_mobility(out),
        Command::DumpTile { file, index } => cmd_dump_tile(file, index),
        Command::ExportStream {
            input,
            out,
            allow_filtered,
        } => cmd_export_stream(input, out, allow_filtered),
    }
}

fn part_path(out: &Path) -> PathBuf {
    let name = format!(
        "{}.part",
        out.file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "out.lcms".to_string())
    );
    out.with_file_name(name)
}

/// The K5 progress file: `<PATH>.tmp` then rename, so readers never see a half-written object.
#[allow(clippy::too_many_arguments)]
fn write_progress_file(
    path: &Path,
    state: &str,
    scans: u64,
    expected_scans: u64,
    bytes: u64,
    input_bytes: u64,
    elapsed_s: f64,
    ms2_spectra: u64,
    error: Option<&str>,
) -> Result<()> {
    let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    let err = error
        .map(|e| format!(",\"error\":\"{}\"", esc(e)))
        .unwrap_or_default();
    let json = format!(
        "{{\"state\":\"{state}\",\"scans\":{scans},\"expected_scans\":{expected_scans},\"bytes\":{bytes},\"input_bytes\":{input_bytes},\"elapsed_s\":{elapsed_s:.1},\"ms2_spectra\":{ms2_spectra}{err}}}"
    );
    let tmp = {
        let mut t = path.as_os_str().to_os_string();
        t.push(".tmp");
        PathBuf::from(t)
    };
    std::fs::write(&tmp, json.as_bytes()).with_context(|| tmp.display().to_string())?;
    std::fs::rename(&tmp, path).with_context(|| path.display().to_string())
}

// options follow the CLI flags; eight small arguments is fine here
#[allow(clippy::too_many_arguments)]
fn cmd_build(
    input: PathBuf,
    out: Option<PathBuf>,
    format: FormatOpt,
    progress_file: Option<PathBuf>,
    source_name: Option<String>,
    source_size: Option<u64>,
    min_intensity: Option<f32>,
    checkpoint_secs: Option<f64>,
    strip_max_scans: Option<usize>,
    timing: bool,
    threads: Option<usize>,
    ms2: lcms_core::builder::Ms2Mode,
    lossless: bool,
    mobility: OnOff,
) -> Result<()> {
    let stdin_in = input == Path::new("-");
    let out = match out {
        Some(o) => o,
        None if stdin_in => bail!("an output path (-o) is required when the input is -"),
        None => input.with_extension("lcms"),
    };
    let part = part_path(&out);
    let mob_on = matches!(mobility, OnOff::On);
    let ms2_on = ms2 != lcms_core::builder::Ms2Mode::Off;
    let is_tdf = !stdin_in && lcms_tims::is_tdf_folder(&input);

    let input_bytes;
    let expected_scans;
    let tims_counts: Option<(u64, u64)>;
    // K3 step 2: the reader runs on its own thread (CLI only)
    let source: Box<dyn ScanSource + Send> = if is_tdf {
        let tims = lcms_tims::open(&input, mob_on).with_context(|| input.display().to_string())?;
        input_bytes = tims.bytes_total();
        expected_scans = tims.ms1_frame_count();
        tims_counts = Some((tims.ms1_frame_count(), tims.ms2_frame_count()));
        Box::new(ThreadedSource::spawn(tims, ms2_on))
    } else {
        tims_counts = None;
        // K2: input may be standard input ("-"); auto peeks the stream magic without consuming it
        let boxed: Box<dyn Read + Send> = if stdin_in {
            Box::new(std::io::stdin())
        } else {
            Box::new(std::fs::File::open(&input).with_context(|| input.display().to_string())?)
        };
        input_bytes = if stdin_in {
            0
        } else {
            std::fs::metadata(&input)
                .with_context(|| format!("open {}", input.display()))?
                .len()
        };
        let mut br = BufReader::new(boxed);
        let is_stream = match format {
            FormatOpt::Mzml => false,
            FormatOpt::Stream => true,
            FormatOpt::Auto => {
                let peeked = br.fill_buf().context("read first bytes of input")?;
                peeked.starts_with(&SCAN_MAGIC)
            }
        };
        if is_stream {
            let r = ScanStreamReader::new(br).context("read scan stream header")?;
            expected_scans = r.expected_scans();
            Box::new(ThreadedSource::spawn(r, ms2_on))
        } else {
            expected_scans = 0;
            // K2b: HeadCapture wrapper records the mzML header for the SRCM section
            let m = lcms_core::mzml::MzmlSource::new(br).context("parse mzML header")?;
            Box::new(ThreadedSource::spawn(m, ms2_on))
        }
    };

    let mut options = BuilderOptions {
        ms2,
        source_name: source_name.unwrap_or_else(|| {
            if stdin_in {
                "stdin".to_string()
            } else {
                input
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| input.display().to_string())
            }
        }),
        source_size_bytes: source_size.unwrap_or(input_bytes),
        min_intensity,
        intensity: if lossless {
            lcms_core::pack::IntensityStorage::Lossless
        } else {
            lcms_core::pack::IntensityStorage::Log {
                rel_error: lcms_core::pack::SCHEME1_REL_ERROR,
            }
        },
        mobility: mob_on,
        ..Default::default()
    };
    if let Some(n) = strip_max_scans {
        options.strip_max_scans = n;
    }
    let started = Instant::now();
    let run = || -> Result<builder::BuildSummary> {
        if let Some(p) = &progress_file {
            write_progress_file(
                p,
                "running",
                0,
                expected_scans,
                0,
                input_bytes,
                0.0,
                0,
                None,
            )?;
        }
        let sink = FileSink::create(&part).with_context(|| part.display().to_string())?;
        let mut last_print = Instant::now();
        let mut last_prog = Instant::now();
        let started_p = started;
        let mut session =
            builder::BuildSession::with_progress(source, sink, options, move |bytes, scans| {
                if last_print.elapsed().as_secs_f64() >= 1.0 {
                    let secs = started_p.elapsed().as_secs_f64();
                    eprint!(
                        "\r{:.0} MB, {scans} scans, {:.1} MB/s   ",
                        bytes as f64 / 1e6,
                        bytes as f64 / 1e6 / secs
                    );
                    let _ = std::io::stderr().flush();
                    last_print = Instant::now();
                }
            });
        let mut last_ckpt = Instant::now();
        loop {
            if let Some(p) = &progress_file {
                if last_prog.elapsed().as_secs_f64() >= 1.0 {
                    last_prog = Instant::now();
                    let _ = write_progress_file(
                        p,
                        "running",
                        session.scans_done(),
                        expected_scans,
                        session.bytes_consumed(),
                        input_bytes,
                        started_p.elapsed().as_secs_f64(),
                        session.ms2_done(),
                        None,
                    );
                }
            }
            let st = session.step(16)?;
            if st == builder::StepStatus::StripBuilt {
                // D5: write a checkpoint after a strip when enough time has passed
                if let Some(secs) = checkpoint_secs {
                    if last_ckpt.elapsed().as_secs_f64() >= secs {
                        session.checkpoint()?;
                        last_ckpt = Instant::now();
                    }
                }
            } else if st == builder::StepStatus::InputEnded {
                break;
            }
        }
        session.finish().context("finish build")
    };

    // K3 step 3: the build body runs inside a rayon pool sized by --threads
    // (1 disables parallelism; the default uses the global pool = all cores)
    let mut summary = match match threads {
        Some(n) => {
            let pool = rayon::ThreadPoolBuilder::new()
                .num_threads(n.max(1))
                .build()
                .context("create thread pool")?;
            pool.install(run)
        }
        None => run(),
    } {
        Ok(v) => v,
        Err(e) => {
            // K2: never leave a finished-looking file: delete the .part and report
            let _ = std::fs::remove_file(&part);
            if let Some(p) = &progress_file {
                let _ = write_progress_file(
                    p,
                    "failed",
                    0,
                    expected_scans,
                    0,
                    input_bytes,
                    started.elapsed().as_secs_f64(),
                    0,
                    Some(&format!("{e:#}")),
                );
            }
            return Err(e);
        }
    };
    // K2: safe output - the real name appears only after a successful finish
    std::fs::rename(&part, &out)
        .with_context(|| format!("rename {} to {}", part.display(), out.display()))?;
    let secs = started.elapsed().as_secs_f64();
    eprint!("\r");
    summary.file_length = std::fs::metadata(&out)?.len();
    if let Some(p) = &progress_file {
        write_progress_file(
            p,
            "done",
            summary.scan_count,
            expected_scans,
            summary.point_count,
            input_bytes,
            secs,
            summary.ms2_spectra,
            None,
        )?;
    }
    if timing {
        eprintln!(
            "timing: read {:.2} s, tiles {:.2} s, compress {:.2} s, write {:.2} s",
            summary.timing.read_s,
            summary.timing.tiles_s,
            summary.timing.compress_s,
            summary.timing.write_s
        );
    }
    if summary.srcm_invalid {
        eprintln!("warning: source metadata was not a JSON object; the SRCM section was skipped");
    }
    if let Some((ms1_n, ms2_m)) = tims_counts {
        eprintln!(
            "timsTOF: {ms1_n} MS1 frames converted, {ms2_m} MS2 frames skipped (not converted)"
        );
    }
    println!("wrote {}", out.display());
    println!(
        "  source: {} MB in {secs:.2} s ({:.1} MB/s)",
        input_bytes as f64 / 1e6,
        input_bytes as f64 / 1e6 / secs
    );
    println!(
        "  scans {} points {} tiles {} roots {} grid {} exact {}",
        summary.scan_count,
        summary.point_count,
        summary.tile_count,
        summary.root_count,
        summary.grid_tiles,
        summary.exact_tiles
    );
    println!(
        "  max tree level {}  output {} MB  {}",
        summary.max_level,
        summary.file_length as f64 / 1e6,
        if summary.faithful {
            "faithful"
        } else {
            "filtered (not faithful)"
        }
    );
    // C6: MS1 selection, MS2 and MS3+ counts on the summary line
    println!(
        "  ms2 {} spectra ({} blocks), ms1 kept {} skipped {}, ms3+ {}",
        summary.ms2_spectra,
        summary.ms2_blocks,
        summary.scan_count,
        summary.ms1_skipped,
        summary.ms3plus
    );
    // PLAN_COMPRESS 1.5: storage line + stored bytes per kind
    {
        let src = FileSource::open(&out).with_context(|| out.display().to_string())?;
        let f = LcmsFile::open(src).with_context(|| out.display().to_string())?;
        print_storage_and_bytes(&f.tiles, &f.dir, &f.m2bk, &f.meta.storage);
    }
    Ok(())
}

/// PLAN_COMPRESS 1.6: the storage line and stored bytes per kind, for
/// `lcms build`'s summary and `lcms info`.
fn print_storage_and_bytes(
    tiles: &[lcms_core::format::TileRecord],
    dir: &[lcms_core::format::DirEntry],
    m2bk: &Option<Vec<lcms_core::format::Ms2Block>>,
    storage: &Option<lcms_core::format::MetaStorage>,
) {
    match storage {
        Some(st) if st.losstype == "none" => {
            println!("  storage:  intensities exact (none); m/z lossless; grids log16")
        }
        Some(st) => println!(
            "  storage:  intensities +/-{} % ({}); m/z lossless; grids log16",
            st.intensity_rel_error.unwrap_or(0.001) * 100.0,
            st.losstype
        ),
        None => println!("  storage:  exact (no storage key: pre-v0.3 file)"),
    }
    let mut grid = 0u64;
    let mut exact = 0u64;
    for t in tiles {
        match t.kind {
            lcms_core::format::TILE_KIND_GRID => grid += u64::from(t.length),
            lcms_core::format::TILE_KIND_EXACT => exact += u64::from(t.length),
            _ => {}
        }
    }
    let ms2: u64 = m2bk
        .as_ref()
        .map_or(0, |b| b.iter().map(|b| u64::from(b.length)).sum());
    let tail: u64 = dir.iter().map(|e| e.length).sum();
    println!(
        "  bytes:    grid {} MB  exact {} MB  ms2 {} MB  tail {} MB",
        grid as f64 / 1e6,
        exact as f64 / 1e6,
        ms2 as f64 / 1e6,
        tail as f64 / 1e6
    );
}

fn cmd_export_stream_from_lcms(
    input: PathBuf,
    out: Option<PathBuf>,
    allow_filtered: bool,
) -> Result<()> {
    use lcms_core::reader::ScanReindex;
    let src = FileSource::open(&input).with_context(|| input.display().to_string())?;
    let mut f = LcmsFile::open(src).with_context(|| input.display().to_string())?;
    if !f.meta.faithful && !allow_filtered {
        bail!(
            "{}: META says points were filtered out (faithful=false); \
             pass --allow-filtered to re-index it anyway",
            input.display()
        );
    }
    let w: Box<dyn Write> = match &out {
        Some(p) => Box::new(BufWriter::new(
            std::fs::File::create(p).with_context(|| p.display().to_string())?,
        )),
        None => Box::new(BufWriter::new(std::io::stdout())),
    };
    // C6: v2 export re-emits the stored MS2 spectra as MS2 records
    let m2n = f.m2ix.as_ref().map_or(0, |v| v.len()) as u64;
    let mut sw = ScanStreamWriter::new(w, f.meta.scan_count + m2n, m2n > 0)
        .context("write stream header")?;
    if let Some(text) = &f.srcm {
        sw.write_metadata(text)
            .context("write scan stream META record")?;
    }
    let mut scans = 0u64;
    {
        let mut ri = ScanReindex::new(&mut f);
        while let Some(sc) = ri.next_scan().context("re-index scans")? {
            sw.write_scan(&sc).context("write scan stream record")?;
            scans += 1;
        }
    }
    let mut ms2out = 0u64;
    if let Some(m2ix) = f.m2ix.clone() {
        let sidmap: std::collections::HashMap<u32, String> = f
            .sids
            .as_ref()
            .map(|v| {
                v.iter()
                    .map(|n| {
                        (
                            n.spectrum_index,
                            String::from_utf8_lossy(&n.id).into_owned(),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut cache: std::collections::HashMap<u32, (Vec<f64>, Vec<f32>)> = Default::default();
        for rec in &m2ix {
            let (mz, intensity) = if rec.flags & lcms_core::format::MS2_FLAG_PEAKS != 0 {
                use std::collections::hash_map::Entry;
                if let Entry::Vacant(v) = cache.entry(rec.block) {
                    let pair = f
                        .read_ms2_block(rec.block as usize)
                        .map_err(|e| anyhow::anyhow!("read MS2 block {}: {e}", rec.block))?;
                    v.insert(pair);
                }
                let (m, i) = &cache[&rec.block];
                let a = rec.first_peak as usize;
                let n = rec.n_peaks as usize;
                (m[a..a + n].to_vec(), i[a..a + n].to_vec())
            } else {
                (Vec::new(), Vec::new())
            };
            let has_bounds = f64::from(rec.iso_lo).is_finite() && f64::from(rec.iso_hi).is_finite();
            let sc = lcms_core::mzml::Scan {
                spectrum_index: rec.spectrum_index,
                rt_seconds: rec.rt,
                mode: if rec.flags & lcms_core::format::MS2_FLAG_CENTROID != 0 {
                    lcms_core::mzml::SpectrumMode::Centroid
                } else {
                    lcms_core::mzml::SpectrumMode::Profile
                },
                mz,
                intensity,
                ms_level: 2,
                native_id: sidmap.get(&rec.spectrum_index).cloned().unwrap_or_default(),
                type_key: String::new(),
                scan_window: None,
                ms2: Some(lcms_core::mzml::Ms2Info {
                    precursor_mz: rec.precursor_mz,
                    iso_lo: if has_bounds {
                        f64::from(rec.iso_lo)
                    } else {
                        f64::NAN
                    },
                    iso_hi: if has_bounds {
                        f64::from(rec.iso_hi)
                    } else {
                        f64::NAN
                    },
                    precursor_is_target: rec.flags & lcms_core::format::MS2_FLAG_TARGET != 0,
                    parent_index: if rec.parent_index == lcms_core::format::MS2_NO_PARENT {
                        u32::MAX
                    } else {
                        rec.parent_index
                    },
                    charge: u32::from(rec.charge),
                    collision_energy: f64::from(rec.collision_energy),
                    precursor_intensity: f64::from(rec.precursor_intensity),
                }),
                mobility: None,
            };
            sw.write_ms2(&sc).context("write scan stream MS2 record")?;
            ms2out += 1;
        }
    }
    scans += ms2out;
    sw.finish().context("write scan stream end record")?;
    if let Some(p) = &out {
        eprintln!("wrote {p} ({scans} scans)", p = p.display());
    }
    Ok(())
}

fn cmd_export_stream(input: PathBuf, out: Option<PathBuf>, allow_filtered: bool) -> Result<()> {
    // K2b part D: an .lcms input is re-indexed from itself; otherwise mzML.
    let mut probe = [0u8; 8];
    {
        use std::io::Read as _;
        let mut pf = std::fs::File::open(&input).with_context(|| input.display().to_string())?;
        pf.read_exact(&mut probe)
            .context("read first bytes of input")?;
    }
    if probe == lcms_core::format::MAGIC {
        return cmd_export_stream_from_lcms(input, out, allow_filtered);
    }
    let file = std::fs::File::open(&input).with_context(|| input.display().to_string())?;
    let mut reader = MzmlReader::new(BufReader::new(file)).context("parse mzML header")?;
    let w: Box<dyn Write> = match &out {
        Some(p) => Box::new(BufWriter::new(
            std::fs::File::create(p).with_context(|| p.display().to_string())?,
        )),
        None => Box::new(BufWriter::new(std::io::stdout())),
    };
    let mut sw = ScanStreamWriter::new(w, 0, false).context("write scan stream header")?;
    let mut scans = 0u64;
    while let Some(s) = reader.next_scan().context("read mzML scans")? {
        sw.write_scan(&s).context("write scan stream record")?;
        scans += 1;
    }
    sw.finish().context("write scan stream end record")?;
    if let Some(p) = &out {
        eprintln!("wrote {p} ({scans} scans)", p = p.display());
    }
    Ok(())
}

fn cmd_ids(file: PathBuf) -> Result<()> {
    let f = open(&file)?;
    let sids = match &f.sids {
        Some(s) => s.clone(),
        None => anyhow::bail!("no SIDS section in {}", file.display()),
    };
    for s in &sids {
        println!("{}\t{}", s.spectrum_index, String::from_utf8_lossy(&s.id));
    }
    Ok(())
}

fn cmd_ms2_peaks(file: PathBuf, index: usize) -> Result<()> {
    let mut f = open(&file)?;
    let ix = match &f.m2ix {
        Some(v) => v.clone(),
        None => anyhow::bail!("no M2IX section in {}", file.display()),
    };
    let rec = ix
        .get(index)
        .ok_or_else(|| anyhow::anyhow!("MS2 index {} out of range", index))?;
    let (mz_all, inten_all) = if rec.block == format::MS2_NO_BLOCK {
        (Vec::new(), Vec::new())
    } else {
        f.read_ms2_block(rec.block as usize)?
    };
    let lo = rec.first_peak as usize;
    let hi = lo + rec.n_peaks as usize;
    let out = serde_json::json!({
        "i": index,
        "rt": rec.rt,
        "precursor_mz": rec.precursor_mz,
        "iso_lo": rec.iso_lo,
        "iso_hi": rec.iso_hi,
        "spectrum_index": rec.spectrum_index,
        "parent_index": rec.parent_index,
        "window": rec.window,
        "charge": rec.charge,
        "flags": rec.flags,
        "block": rec.block,
        "first_peak": rec.first_peak,
        "n_peaks": rec.n_peaks,
        "collision_energy": rec.collision_energy,
        "precursor_intensity": rec.precursor_intensity,
        "mz": &mz_all[lo..hi],
        "inten": &inten_all[lo..hi],
    });
    println!("{}", serde_json::to_string(&out)?);
    Ok(())
}

fn finite_f64(values: &[f64]) -> Vec<serde_json::Value> {
    values
        .iter()
        .map(|v| {
            serde_json::Number::from_f64(*v)
                .map(serde_json::Value::Number)
                .unwrap_or(serde_json::Value::Null)
        })
        .collect()
}

fn finite_f32(values: &[f32]) -> Vec<serde_json::Value> {
    values
        .iter()
        .map(|v| {
            serde_json::Number::from_f64(f64::from(*v))
                .map(serde_json::Value::Number)
                .unwrap_or(serde_json::Value::Null)
        })
        .collect()
}

fn cmd_values(file: PathBuf) -> Result<()> {
    let mut f = open(&file)?;
    let mut tiles = Vec::with_capacity(f.tiles.len());
    for index in 0..f.tiles.len() {
        let record = f.tiles[index];
        match f.read_tile(index)? {
            Tile::Exact { tile, .. } => {
                let mut obj = serde_json::json!({
                    "index": index,
                    "kind": "exact",
                    "encoding": record.encoding,
                    "scans": tile
                        .scans
                        .iter()
                        .map(|s| serde_json::json!({
                            "scanId": s.scan_id,
                            "pointOffset": s.point_offset,
                            "pointCount": s.point_count,
                        }))
                        .collect::<Vec<_>>(),
                    "mz": finite_f64(&tile.mz),
                    "intensity": finite_f32(&tile.intensity),
                });
                if !tile.ghost_mz.is_empty() {
                    obj["ghostMz"] = serde_json::json!(finite_f64(&tile.ghost_mz));
                    obj["ghostIntensity"] = serde_json::json!(finite_f32(&tile.ghost_intensity));
                }
                tiles.push(obj);
            }
            Tile::Grid { tile, .. } => {
                tiles.push(serde_json::json!({
                    "index": index,
                    "kind": "grid",
                    "encoding": record.encoding,
                    "w": tile.w,
                    "h": tile.h,
                    "rowRt": finite_f32(&tile.row_rt),
                    "value": finite_f32(&tile.value),
                }));
            }
        }
    }
    let blocks = f.m2bk.clone().unwrap_or_default();
    let mut ms2_blocks = Vec::with_capacity(blocks.len());
    for (index, block) in blocks.iter().enumerate() {
        let (mz, inten) = f.read_ms2_block(index)?;
        ms2_blocks.push(serde_json::json!({
            "index": index,
            "encoding": block.encoding,
            "peakCount": block.peak_count,
            "mz": finite_f64(&mz),
            "inten": finite_f32(&inten),
        }));
    }
    let out = serde_json::json!({
        "tiles": tiles,
        "ms2Blocks": ms2_blocks,
    });
    println!("{}", serde_json::to_string(&out)?);
    Ok(())
}

fn open(file: &Path) -> Result<LcmsFile<FileSource>> {
    open_with(file, false)
}

fn open_with(file: &Path, allow_incomplete: bool) -> Result<LcmsFile<FileSource>> {
    let src = FileSource::open(file).with_context(|| file.display().to_string())?;
    LcmsFile::open_with(src, allow_incomplete).with_context(|| file.display().to_string())
}

/// `--ms2 off|top|top:N|all` (plan 1.7).
fn parse_ms2_mode(v: &str) -> Result<lcms_core::builder::Ms2Mode> {
    use lcms_core::builder::Ms2Mode;
    if v == "off" {
        return Ok(Ms2Mode::Off);
    }
    if v == "all" {
        return Ok(Ms2Mode::All);
    }
    if v == "top" {
        return Ok(Ms2Mode::Top(None));
    }
    if let Some(rest) = v.strip_prefix("top:") {
        let n: u32 = rest
            .parse()
            .map_err(|_| anyhow::anyhow!("--ms2 top:N needs an integer N, got {v:?}"))?;
        if n == 0 {
            anyhow::bail!("--ms2 top:0 makes no sense; use --ms2 off");
        }
        return Ok(Ms2Mode::Top(Some(n)));
    }
    anyhow::bail!("--ms2 must be off, top, top:N or all, got {v:?}")
}

fn serde_ms2_acq(a: &lcms_core::format::Ms2Acquisition) -> &'static str {
    use lcms_core::format::Ms2Acquisition::*;
    match a {
        Dda => "dda",
        Dia => "dia",
        Unknown => "unknown",
    }
}

fn human_millions(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1e6)
    } else {
        n.to_string()
    }
}

fn cmd_info(file: PathBuf, source_metadata: bool) -> Result<()> {
    let f = open(&file)?;
    if source_metadata {
        match &f.srcm {
            Some(text) => println!("{text}"),
            None => println!("none"),
        }
        return Ok(());
    }
    println!("source:   {}", f.meta.source.name);
    println!("builder:  {}", f.meta.builder);
    println!("faithful: {}", f.meta.faithful);
    println!("mode:     {:?}", f.meta.spectrum_mode);
    println!(
        "m/z:      [{}, {}]   RT: [{}, {}]",
        f.meta.mz_min, f.meta.mz_max, f.meta.rt_min, f.meta.rt_max
    );
    println!("max int:  {}", f.meta.intensity_max);
    println!("scans:    {}", f.meta.scan_count);
    println!("points:   {}", f.meta.point_count);
    println!(
        "grid {}x{}  leaf_max {}  gap_mz {}  min_intensity {:?}",
        f.meta.grid_w,
        f.meta.grid_h,
        f.meta.leaf_max_points,
        f.meta.gap_mz,
        f.meta.options.min_intensity
    );
    match &f.srcm {
        Some(text) => {
            let v: serde_json::Value =
                serde_json::from_str(text).unwrap_or(serde_json::Value::Null);
            let fmt = v
                .get("source_format")
                .and_then(|s| s.as_str())
                .unwrap_or("?");
            println!("source metadata: {fmt}, {} bytes", text.len());
        }
        None => println!("source metadata: none"),
    }
    // MS2 plan 1.11: acquisition, MS1 selection and MS2 lines
    let a = &f.meta.acquisition;
    println!(
        "acquisition: status {}{}{}",
        a.as_ref().map(|x| x.status.as_str()).unwrap_or("-"),
        match a.as_ref().and_then(|x| x.scan_range) {
            Some([lo, hi]) => format!(", m/z [{lo}, {hi}]"),
            None => String::new(),
        },
        match a.as_ref().and_then(|x| x.planned_rt_max) {
            Some(t) => format!(", planned RT {t:.0} s"),
            None => String::new(),
        }
    );
    if let Some(sel) = &f.meta.ms1_selection {
        println!(
            "MS1: kept {} scans of type \"{}\", skipped {} of {} other type(s)",
            sel.kept,
            sel.key,
            sel.skipped,
            sel.others.len()
        );
    }
    if let Some(m) = &f.meta.ms2 {
        let nblocks = f.m2bk.as_ref().map_or(0, |b| b.len());
        let peaks = match m.peaks {
            format::Ms2PeaksMode::Top => {
                format!("top {}/{} m/z", m.top_n.unwrap_or(0), m.window_mz)
            }
            format::Ms2PeaksMode::All => "all".to_string(),
            format::Ms2PeaksMode::Off => "off".to_string(),
        };
        let windows = match &f.m2wn {
            Some(w) if !w.is_empty() => {
                let lo = w.first().unwrap().lo;
                let hi = w.last().unwrap().hi;
                // windows are uniform only in synthetic data; report the span
                format!(", {} windows [{lo}..{hi}]", w.len())
            }
            _ => String::new(),
        };
        println!(
            "MS2: {} spectra ({}), peaks {}: {} of {} stored, {} blocks{}",
            m.spectra,
            serde_ms2_acq(&m.acquisition),
            peaks,
            human_millions(m.peaks_stored),
            human_millions(m.peaks_source),
            nblocks,
            windows
        );
    }
    if let Some(m) = &f.meta.mobility {
        let mob_bytes: u64 = f
            .mobx
            .as_ref()
            .map_or(0, |v| v.iter().map(|r| u64::from(r.length)).sum());
        println!(
            "mobility: {} frames × {} scans, 1/K0 {:.4}–{:.4}, {} points, {} bytes in blocks",
            m.frame_count,
            m.scan_count,
            m.one_over_k0_min,
            m.one_over_k0_max,
            m.point_count,
            mob_bytes
        );
    }
    println!("tiles:    {} (roots {})", f.tiles.len(), f.root_count);
    let mut by_kind = [0u64; 2];
    let mut max_level = 0u16;
    let mut by_level: Vec<u64> = Vec::new();
    for t in &f.tiles {
        by_kind[t.kind as usize] += 1;
        let l = t.level as usize;
        if by_level.len() <= l {
            by_level.resize(l + 1, 0);
        }
        by_level[l] += 1;
        max_level = max_level.max(t.level);
    }
    println!(
        "  grid {}  exact {}  levels 0..{max_level}",
        by_kind[format::TILE_KIND_GRID as usize],
        by_kind[format::TILE_KIND_EXACT as usize]
    );
    for (l, n) in by_level.iter().enumerate() {
        println!("  level {l}: {n}");
    }
    let mut stored = 0u64;
    let mut raw = 0u64;
    for t in &f.tiles {
        stored += u64::from(t.length);
        raw += u64::from(t.raw_length);
    }
    for e in &f.dir {
        stored += e.length;
        raw += e.raw_length;
    }
    println!(
        "compression: {:.2}x stored ({} MB stored / {} MB raw)",
        raw as f64 / stored as f64,
        stored as f64 / 1e6,
        raw as f64 / 1e6
    );
    print_storage_and_bytes(&f.tiles, &f.dir, &f.m2bk, &f.meta.storage);
    Ok(())
}

fn cmd_verify(file: PathBuf, source: Option<PathBuf>, allow_incomplete: bool) -> Result<()> {
    let mut f = open_with(&file, allow_incomplete)?;
    if allow_incomplete {
        println!(
            "checkpoint: provisional {:?}",
            f.provisional
                .map(|p| (p.bytes_consumed, p.source_size_bytes))
        );
    }
    let problems = verify::verify_structure(&mut f);
    for p in &problems {
        println!("STRUCTURE: {p}");
    }
    if !problems.is_empty() {
        bail!("{} structural problems", problems.len());
    }
    let unknown = verify::unknown_tile_count(&f);
    if unknown > 0 {
        println!(
            "WARNING: {unknown} tile(s) of unknown kind/encoding were skipped (newer writer?)"
        );
    }
    println!(
        "structure: OK ({} tiles, {} scans)",
        f.tiles.len(),
        f.scans.len()
    );
    if let Some(src_path) = source {
        let src = std::fs::File::open(&src_path).with_context(|| src_path.display().to_string())?;
        let matched = verify::verify_fidelity(&mut f, BufReader::new(src))?;
        println!("fidelity: OK ({matched} scans matched, points and RT bit-exact)");
    } else {
        println!("fidelity: not checked (no --source given)");
    }
    Ok(())
}

/// gen-mzml options (clap flattened; 8 fields would trip clippy's arg limit)
#[derive(clap::Args)]
struct GenMzmlArgs {
    #[arg(long, value_enum, default_value = "small")]
    preset: Preset,
    /// Size in MB for the big preset
    #[arg(long)]
    mb: Option<u64>,
    /// MS1 scan count override for any preset (C8: small MS2 fixture)
    #[arg(long)]
    scans: Option<usize>,
    #[arg(long)]
    centroid: bool,
    #[arg(long)]
    f32: bool,
    #[arg(long)]
    no_zlib: bool,
    #[arg(long)]
    indexed: bool,
    #[arg(short, long)]
    out: PathBuf,
}

fn cmd_gen_mzml(args: GenMzmlArgs) -> Result<()> {
    let GenMzmlArgs {
        preset,
        mb,
        scans,
        centroid,
        f32,
        no_zlib,
        indexed,
        out,
    } = args;
    let params = match preset {
        Preset::Tiny => synth::presets::tiny(),
        Preset::Small => synth::presets::small(),
        Preset::Big => synth::presets::big(mb.context("--big needs --mb N")?),
        Preset::SmallDda => synth::presets::small_dda(),
        Preset::SmallDia => synth::presets::small_dia(),
        Preset::SmallMixed => synth::presets::small_mixed(),
        Preset::SmallIm => synth::presets::small_im(),
    };
    let mut params = params;
    if let Some(n) = scans {
        params.n_scans = n;
    }
    if centroid {
        params.mode = synth::Mode::Centroid;
    }
    let scans = synth::generate(&params);
    let wopts = synth::WriteOptions {
        bits64: !f32,
        zlib: !no_zlib,
        indexed,
        ..Default::default()
    };
    let file = std::fs::File::create(&out).with_context(|| out.display().to_string())?;
    let mut w = std::io::BufWriter::new(file);
    synth::write_mzml(&scans, &mut w, &wopts)?;
    w.flush()?;
    let len = std::fs::metadata(&out)?.len();
    println!(
        "wrote {} ({} scans, {} MB)",
        out.display(),
        scans.len(),
        len as f64 / 1e6
    );
    Ok(())
}

fn cmd_synth_mobility(out: PathBuf) -> Result<()> {
    let part = part_path(&out);
    let source = lcms_core::synth_mobility::SynthMobilitySource::new();
    let sink = FileSink::create(&part).with_context(|| part.display().to_string())?;
    let options = BuilderOptions {
        source_name: "synthetic_mobility".to_string(),
        ..Default::default()
    };
    let res = builder::build(source, sink, &options, &mut |_b, _s| {});
    let (summary, _sink) = match res {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            return Err(e.into());
        }
    };
    std::fs::rename(&part, &out)
        .with_context(|| format!("rename {} to {}", part.display(), out.display()))?;
    let len = std::fs::metadata(&out)?.len();
    println!(
        "wrote {} ({} scans, {:.2} MB)",
        out.display(),
        summary.scan_count,
        len as f64 / 1e6
    );
    Ok(())
}

fn cmd_dump_tile(file: PathBuf, index: usize) -> Result<()> {
    let mut f = open(&file)?;
    if index >= f.tiles.len() {
        bail!("tile index {index} >= {}", f.tiles.len());
    }
    let t = f.tiles[index];
    println!("tile {index}:");
    println!(
        "  kind {}  level {}  children {} ({})  grid {}x{}",
        if t.kind == format::TILE_KIND_GRID {
            "grid"
        } else {
            "exact"
        },
        t.level,
        t.child_count,
        t.first_child,
        t.grid_w,
        t.grid_h
    );
    println!(
        "  m/z [{}, {}]  rt [{}, {}]  max {}  points {}  payload {}..{} ({}, raw {})",
        t.mz_min,
        t.mz_max,
        t.rt_min,
        t.rt_max,
        t.max_intensity,
        t.n_points,
        t.offset,
        t.offset + u64::from(t.length),
        if t.encoding == format::ENCODING_ZLIB as u8 {
            "zlib"
        } else {
            "raw"
        },
        t.raw_length
    );
    match f.read_tile(index)? {
        Tile::Grid { tile, .. } => {
            println!(
                "  row_rt[0..4]: {:?}",
                &tile.row_rt[..tile.row_rt.len().min(4)]
            );
            let nonzeros: Vec<(usize, usize, f32)> = tile
                .value
                .iter()
                .enumerate()
                .filter(|(_, v)| **v != 0.0)
                .take(20)
                .map(|(i, v)| (i / tile.w as usize, i % tile.w as usize, *v))
                .collect();
            println!(
                "  first {n} non-zero (row, col, value):",
                n = nonzeros.len()
            );
            for (r, c, v) in nonzeros {
                println!("    [{r:3}, {c:3}] {v}");
            }
        }
        Tile::Exact { tile, .. } => {
            println!("  scans {}:", tile.scans.len());
            for (si, sc) in tile.scans.iter().enumerate() {
                println!(
                    "    scan {} offset {} count {}",
                    sc.scan_id, sc.point_offset, sc.point_count
                );
                if si < tile.ghost_mz.len() {
                    let gmz = tile.ghost_mz[si];
                    if gmz.is_nan() {
                        println!("      ghost none");
                    } else {
                        println!("      ghost {} {}", gmz, tile.ghost_intensity[si]);
                    }
                }
            }
            let pairs: Vec<(f64, f32)> = tile
                .mz
                .iter()
                .zip(tile.intensity.iter())
                .take(20)
                .map(|(x, i)| (*x, *i))
                .collect();
            println!("  first {} points (m/z, intensity):", pairs.len());
            for (x, i) in pairs {
                println!("    {x:.5}  {i}");
            }
        }
    }
    Ok(())
}
