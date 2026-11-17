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
}

impl ThreadedSource {
    fn spawn<S>(mut src: S) -> Self
    where
        S: ScanSource + Send + 'static,
    {
        use std::sync::atomic::Ordering;
        let (tx, rx) = std::sync::mpsc::sync_channel(64);
        let consumed = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let meta = std::sync::Arc::new(std::sync::Mutex::new(None));
        {
            let consumed = std::sync::Arc::clone(&consumed);
            let meta = std::sync::Arc::clone(&meta);
            std::thread::spawn(move || {
                loop {
                    match src.next_scan() {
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
        Self { rx, consumed, meta }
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
    fn source_metadata(&mut self) -> Option<String> {
        self.meta.lock().unwrap().take()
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
}

#[derive(Clone, ValueEnum)]
enum FormatOpt {
    Auto,
    Mzml,
    Stream,
}

#[derive(Subcommand)]
enum Command {
    /// Build a .lcms file from an mzML file or a scan stream ("-" = standard input)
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
    },
    /// Print META, tile counts and compression ratio
    Info {
        file: PathBuf,
        /// Print the SRCM source-metadata JSON and nothing else (K2b)
        #[arg(long)]
        source_metadata: bool,
    },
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
        #[arg(long, value_enum, default_value = "small")]
        preset: Preset,
        /// Size in MB for the big preset
        #[arg(long)]
        mb: Option<u64>,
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
            min_intensity,
            checkpoint_secs,
            strip_max_scans,
            timing,
            threads,
        } => cmd_build(
            input,
            out,
            format,
            progress_file,
            source_name,
            min_intensity,
            checkpoint_secs,
            strip_max_scans,
            timing,
            threads,
        ),
        Command::Info {
            file,
            source_metadata,
        } => cmd_info(file, source_metadata),
        Command::Verify {
            file,
            source,
            allow_incomplete,
        } => cmd_verify(file, source, allow_incomplete),
        Command::GenMzml {
            preset,
            mb,
            centroid,
            f32,
            no_zlib,
            indexed,
            out,
        } => cmd_gen_mzml(preset, mb, centroid, f32, no_zlib, indexed, out),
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

/// The K5 progress file: <PATH>.tmp then rename, so readers never see a half-written object.
#[allow(clippy::too_many_arguments)]
fn write_progress_file(
    path: &Path,
    state: &str,
    scans: u64,
    expected_scans: u64,
    bytes: u64,
    input_bytes: u64,
    elapsed_s: f64,
    error: Option<&str>,
) -> Result<()> {
    let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    let err = error
        .map(|e| format!(",\"error\":\"{}\"", esc(e)))
        .unwrap_or_default();
    let json = format!(
        "{{\"state\":\"{state}\",\"scans\":{scans},\"expected_scans\":{expected_scans},\"bytes\":{bytes},\"input_bytes\":{input_bytes},\"elapsed_s\":{elapsed_s:.1}{err}}}"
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
    min_intensity: Option<f32>,
    checkpoint_secs: Option<f64>,
    strip_max_scans: Option<usize>,
    timing: bool,
    threads: Option<usize>,
) -> Result<()> {
    let stdin_in = input == Path::new("-");
    let out = match out {
        Some(o) => o,
        None if stdin_in => bail!("an output path (-o) is required when the input is -"),
        None => input.with_extension("lcms"),
    };
    let part = part_path(&out);

    // K2: input may be standard input ("-"); auto peeks the stream magic without consuming it
    let boxed: Box<dyn Read + Send> = if stdin_in {
        Box::new(std::io::stdin())
    } else {
        Box::new(std::fs::File::open(&input).with_context(|| input.display().to_string())?)
    };
    let input_bytes = if stdin_in {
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

    let mut options = BuilderOptions {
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
        source_size_bytes: input_bytes,
        min_intensity,
        ..Default::default()
    };
    if let Some(n) = strip_max_scans {
        options.strip_max_scans = n;
    }

    let expected_scans;
    // K3 step 2: the reader runs on its own thread (CLI only)
    let source: Box<dyn ScanSource + Send> = if is_stream {
        let r = ScanStreamReader::new(br).context("read scan stream header")?;
        expected_scans = r.expected_scans();
        Box::new(ThreadedSource::spawn(r))
    } else {
        expected_scans = 0;
        // K2b: HeadCapture wrapper records the mzML header for the SRCM section
        let m = lcms_core::mzml::MzmlSource::new(br).context("parse mzML header")?;
        Box::new(ThreadedSource::spawn(m))
    };
    let started = Instant::now();
    let run = || -> Result<builder::BuildSummary> {
        if let Some(p) = &progress_file {
            write_progress_file(p, "running", 0, expected_scans, 0, input_bytes, 0.0, None)?;
        }
        let sink = FileSink::create(&part).with_context(|| part.display().to_string())?;
        let mut last_print = Instant::now();
        let mut last_prog = Instant::now();
        let started_p = started;
        let prog_path = progress_file.clone();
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
                if let Some(p) = &prog_path {
                    if last_prog.elapsed().as_secs_f64() >= 1.0 {
                        last_prog = Instant::now();
                        let _ = write_progress_file(
                            p,
                            "running",
                            scans,
                            expected_scans,
                            bytes,
                            input_bytes,
                            started_p.elapsed().as_secs_f64(),
                            None,
                        );
                    }
                }
            });
        let mut last_ckpt = Instant::now();
        loop {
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
    Ok(())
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
    let mut sw = ScanStreamWriter::new(w, f.meta.scan_count).context("write scan stream header")?;
    if let Some(text) = &f.srcm {
        sw.write_metadata(text)
            .context("write scan stream META record")?;
    }
    let mut ri = ScanReindex::new(&mut f);
    let mut scans = 0u64;
    while let Some(sc) = ri.next_scan().context("re-index scans")? {
        sw.write_scan(&sc).context("write scan stream record")?;
        scans += 1;
    }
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
    let mut sw = ScanStreamWriter::new(w, 0).context("write scan stream header")?;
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

fn open(file: &Path) -> Result<LcmsFile<FileSource>> {
    open_with(file, false)
}

fn open_with(file: &Path, allow_incomplete: bool) -> Result<LcmsFile<FileSource>> {
    let src = FileSource::open(file).with_context(|| file.display().to_string())?;
    LcmsFile::open_with(src, allow_incomplete).with_context(|| file.display().to_string())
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

fn cmd_gen_mzml(
    preset: Preset,
    mb: Option<u64>,
    centroid: bool,
    f32: bool,
    no_zlib: bool,
    indexed: bool,
    out: PathBuf,
) -> Result<()> {
    let params = match preset {
        Preset::Tiny => synth::presets::tiny(),
        Preset::Small => synth::presets::small(),
        Preset::Big => synth::presets::big(mb.context("--big needs --mb N")?),
    };
    let mut params = params;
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
