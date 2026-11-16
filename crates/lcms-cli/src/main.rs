//! `lcms` — build, inspect and prove `.lcms` files (PLAN.md S5 step 3).

use std::io::{BufReader, Write as _};
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{bail, Context, Result};

use clap::{Parser, Subcommand};
use lcms_core::builder::{self, BuilderOptions, FileSink};
use lcms_core::format;
use lcms_core::mzml::MzmlReader;
use lcms_core::reader::{FileSource, LcmsFile, Tile};
use lcms_core::synth;
use lcms_core::verify;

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

#[derive(Subcommand)]
enum Command {
    /// Build a .lcms file from an mzML file
    Build {
        input: PathBuf,
        /// Output path (default: input with .lcms extension)
        #[arg(short, long)]
        out: Option<PathBuf>,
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
    },
    /// Print META, tile counts and compression ratio
    Info { file: PathBuf },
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
            min_intensity,
            checkpoint_secs,
            strip_max_scans,
        } => cmd_build(input, out, min_intensity, checkpoint_secs, strip_max_scans),
        Command::Info { file } => cmd_info(file),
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
    }
}

fn cmd_build(
    input: PathBuf,
    out: Option<PathBuf>,
    min_intensity: Option<f32>,
    checkpoint_secs: Option<f64>,
    strip_max_scans: Option<usize>,
) -> Result<()> {
    let out = out.unwrap_or_else(|| input.with_extension("lcms"));
    let size = std::fs::metadata(&input)
        .with_context(|| format!("open {}", input.display()))?
        .len();
    let file = std::fs::File::open(&input).with_context(|| input.display().to_string())?;
    let reader = MzmlReader::new(BufReader::new(file)).context("parse mzML header")?;
    let sink = FileSink::create(&out).with_context(|| out.display().to_string())?;
    let mut options = BuilderOptions {
        source_name: input
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| input.display().to_string()),
        source_size_bytes: size,
        min_intensity,
        ..Default::default()
    };
    if let Some(n) = strip_max_scans {
        options.strip_max_scans = n;
    }
    let started = Instant::now();
    let mut last_print = Instant::now();
    let mut last_ckpt = Instant::now();
    let started_p = started;
    let mut session =
        builder::BuildSession::with_progress(reader, sink, options, move |bytes, scans| {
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
    let mut summary;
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
    summary = session.finish()?;
    let secs = started.elapsed().as_secs_f64();
    eprint!("\r");
    summary.file_length = std::fs::metadata(&out)?.len();
    println!("wrote {}", out.display());
    println!(
        "  source: {} MB in {secs:.2} s ({:.1} MB/s)",
        size as f64 / 1e6,
        size as f64 / 1e6 / secs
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

fn open(file: &Path) -> Result<LcmsFile<FileSource>> {
    open_with(file, false)
}

fn open_with(file: &Path, allow_incomplete: bool) -> Result<LcmsFile<FileSource>> {
    let src = FileSource::open(file).with_context(|| file.display().to_string())?;
    LcmsFile::open_with(src, allow_incomplete).with_context(|| file.display().to_string())
}

fn cmd_info(file: PathBuf) -> Result<()> {
    let f = open(&file)?;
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
