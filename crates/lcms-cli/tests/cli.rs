//! K2: the build path through a scan stream, safe output and the progress file,
//! exercised through the real `lcms` binary.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn lcms() -> Command {
    Command::new(env!("CARGO_BIN_EXE_lcms"))
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("lcms-k2-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn run(dir: &Path, args: &[&str]) -> std::process::Output {
    let out = lcms().current_dir(dir).args(args).output().unwrap();
    assert!(
        out.status.success(),
        "lcms {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out
}

fn gen_mzml(dir: &Path) {
    run(dir, &["gen-mzml", "--preset", "small", "-o", "x.mzML"]);
}

fn info_counts(dir: &Path, file: &str) -> (u64, u64, u64) {
    let out = run(dir, &["info", file]);
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let mut tiles = 0;
    let mut roots = 0;
    let mut points = 0;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("tiles:    ") {
            tiles = rest.split_whitespace().next().unwrap().parse().unwrap();
            roots = rest
                .split("(roots ")
                .nth(1)
                .unwrap()
                .trim_end_matches(')')
                .parse()
                .unwrap();
        } else if let Some(rest) = line.strip_prefix("points:   ") {
            points = rest.trim().parse().unwrap();
        }
    }
    (tiles, roots, points)
}

#[test]
fn build_through_a_stream_matches_a_direct_build() {
    let dir = temp_dir("match");
    gen_mzml(&dir);
    run(&dir, &["build", "x.mzML", "-o", "a.lcms"]);
    // the pipe, as the server will use it
    let status = Command::new("sh")
        .current_dir(&dir)
        .arg("-c")
        .arg(format!(
            "'{}' export-stream x.mzML | '{}' build - -o b.lcms",
            env!("CARGO_BIN_EXE_lcms"),
            env!("CARGO_BIN_EXE_lcms")
        ))
        .status()
        .unwrap();
    assert!(status.success());
    for f in ["a.lcms", "b.lcms"] {
        run(&dir, &["verify", f, "--source", "x.mzML"]);
    }
    let (ta, ra, pa) = info_counts(&dir, "a.lcms");
    let (tb, rb, pb) = info_counts(&dir, "b.lcms");
    assert_eq!(ta, tb, "tile counts differ");
    assert_eq!(ra, rb, "root counts differ");
    assert_eq!(pa, pb, "point counts differ");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_cut_stream_fails_and_leaves_no_output() {
    let dir = temp_dir("cut");
    gen_mzml(&dir);
    run(&dir, &["export-stream", "x.mzML", "-o", "s.bin"]);
    let bytes = std::fs::read(dir.join("s.bin")).unwrap();
    std::fs::write(dir.join("cut.bin"), &bytes[..bytes.len() - 5]).unwrap();
    let stdin = std::fs::File::open(dir.join("cut.bin")).unwrap();
    let out = lcms()
        .current_dir(&dir)
        .args(["build", "-", "-o", "b.lcms"])
        .stdin(Stdio::from(stdin))
        .output()
        .unwrap();
    assert!(!out.status.success(), "expected a non-zero exit code");
    assert!(!dir.join("b.lcms").exists(), "b.lcms must not exist");
    assert!(
        !dir.join("b.lcms.part").exists(),
        "b.lcms.part must not exist"
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn progress_file_ends_done() {
    let dir = temp_dir("prog");
    gen_mzml(&dir);
    run(&dir, &["build", "x.mzML", "-o", "a.lcms"]);
    run(
        &dir,
        &[
            "build",
            "x.mzML",
            "-o",
            "c.lcms",
            "--progress-file",
            "p.json",
        ],
    );
    let text = std::fs::read_to_string(dir.join("p.json")).unwrap();
    assert!(text.contains(r#""state":"done""#), "progress was: {text}");
    assert!(
        text.contains(r#""ms2_spectra""#),
        "progress JSON lacks ms2_spectra: {text}"
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

fn info_line(dir: &Path, file: &str, prefix: &str) -> String {
    let out = run(dir, &["info", file]);
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    for line in text.lines() {
        if line.starts_with(prefix) {
            return line.to_string();
        }
    }
    panic!("no info line starting with {prefix:?} in {file}");
}

#[test]
fn reindex_from_lcms_round_trips() {
    let dir = temp_dir("reindex");
    gen_mzml(&dir);
    run(&dir, &["build", "x.mzML", "-o", "a.lcms"]);
    let status = Command::new("sh")
        .current_dir(&dir)
        .arg("-c")
        .arg(format!(
            "'{}' export-stream a.lcms | '{}' build - -o b.lcms --source-name x.mzML",
            env!("CARGO_BIN_EXE_lcms"),
            env!("CARGO_BIN_EXE_lcms")
        ))
        .status()
        .unwrap();
    assert!(status.success());
    run(&dir, &["verify", "b.lcms", "--source", "x.mzML"]);
    for prefix in ["scans:", "points:", "tiles:", "m/z:  "] {
        let a = info_line(&dir, "a.lcms", prefix);
        let b = info_line(&dir, "b.lcms", prefix);
        assert_eq!(
            a, b,
            "info line {prefix:?} differs between a.lcms and b.lcms"
        );
    }
    // SRCM text survives the round trip
    let sa = run(&dir, &["info", "--source-metadata", "a.lcms"]);
    let sb = run(&dir, &["info", "--source-metadata", "b.lcms"]);
    assert_eq!(sa.stdout, sb.stdout);
    assert!(!sa.stdout.is_empty());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn filtered_file_is_refused_without_allow_filtered() {
    let dir = temp_dir("filtered");
    gen_mzml(&dir);
    run(
        &dir,
        &[
            "build",
            "x.mzML",
            "-o",
            "f.lcms",
            "--min-intensity",
            "100000",
        ],
    );
    let out = lcms()
        .current_dir(&dir)
        .args(["export-stream", "f.lcms", "-o", "s.bin"])
        .output()
        .unwrap();
    assert!(!out.status.success(), "faithful=false file must be refused");
    assert!(
        String::from_utf8_lossy(&out.stderr).contains("--allow-filtered"),
        "error must name the flag"
    );
    let out = lcms()
        .current_dir(&dir)
        .args(["export-stream", "f.lcms", "-o", "s.bin", "--allow-filtered"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn ms2_flag_values_on_small_dda() {
    let dir = temp_dir("ms2flags");
    run(&dir, &["gen-mzml", "--preset", "small-dda", "-o", "d.mzML"]);
    let cases = [
        ("off", "peaks off"),
        ("top", "top 20/100 m/z"),
        ("top:5", "top 5/100 m/z"),
        ("all", "peaks all"),
    ];
    for (flag, want) in cases {
        run(&dir, &["build", "d.mzML", "-o", "m.lcms", "--ms2", flag]);
        let line = info_line(&dir, "m.lcms", "MS2:");
        assert!(
            line.contains(want),
            "--ms2 {flag}: line {line:?} lacks {want:?}"
        );
    }
    // off stores no blocks
    run(&dir, &["build", "d.mzML", "-o", "m0.lcms", "--ms2", "off"]);
    let line = info_line(&dir, "m0.lcms", "MS2:");
    assert!(line.contains("0 blocks"), "{line}");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn v1_streams_still_build() {
    // a hand-written v1 scan stream (PLAN_SERVER 1.4) must still build (C6)
    let dir = temp_dir("v1stream");
    let mut v: Vec<u8> = Vec::new();
    v.extend_from_slice(b"LCMSSCAN");
    v.extend_from_slice(&1u32.to_le_bytes());
    v.extend_from_slice(&0u32.to_le_bytes());
    v.extend_from_slice(&2u64.to_le_bytes());
    for (idx, rt) in [(0u32, 1.0f64), (1, 2.0)] {
        v.extend_from_slice(&0x4E41_4353u32.to_le_bytes()); // "SCAN"
        v.extend_from_slice(&idx.to_le_bytes());
        v.extend_from_slice(&rt.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes()); // profile
        v.extend_from_slice(&3u32.to_le_bytes()); // n
        for x in [100.0f64, 200.0, 300.0] {
            v.extend_from_slice(&x.to_le_bytes());
        }
        for x in [1.0f32, 2.0, 3.0] {
            v.extend_from_slice(&x.to_le_bytes());
        }
    }
    v.extend_from_slice(&0x2044_4E45u32.to_le_bytes()); // "END "
    v.extend_from_slice(&2u64.to_le_bytes());
    std::fs::write(dir.join("old.stream"), &v).unwrap();
    run(&dir, &["build", "old.stream", "-o", "o.lcms"]);
    let out = run(&dir, &["info", "o.lcms"]);
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    assert!(text.contains("scans:    2"), "{text}");
    assert!(!text.contains("MS2:"), "v1 stream built no MS2");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn export_stream_round_trip_keeps_ms2_records() {
    let dir = temp_dir("ms2stream");
    run(&dir, &["gen-mzml", "--preset", "small-dda", "-o", "d.mzML"]);
    run(&dir, &["build", "d.mzML", "-o", "orig.lcms"]);
    let status = Command::new("sh")
        .current_dir(&dir)
        .arg("-c")
        .arg(format!(
            "'{}' export-stream orig.lcms | '{}' build - -o again.lcms",
            env!("CARGO_BIN_EXE_lcms"),
            env!("CARGO_BIN_EXE_lcms")
        ))
        .status()
        .unwrap();
    assert!(status.success());
    let a = run(&dir, &["ids", "orig.lcms"]);
    let b = run(&dir, &["ids", "again.lcms"]);
    assert_eq!(a.stdout, b.stdout, "native IDs differ after round trip");
    let la = info_line(&dir, "orig.lcms", "MS2:");
    let lb = info_line(&dir, "again.lcms", "MS2:");
    // the rebuilt file's peaks_source is the already-filtered stream count, so
    // compare the stored peak count, spectra, acquisition and block count
    for pat in [
        "1500 spectra (dda)",
        "top 20/100 m/z",
        "107903 of",
        "1 blocks",
    ] {
        assert!(
            la.contains(pat) && lb.contains(pat),
            "round trip lines differ:\n{la}\n{lb}"
        );
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn thread_count_does_not_change_the_bytes() {
    let dir = temp_dir("threads");
    gen_mzml(&dir);
    run(
        &dir,
        &["build", "x.mzML", "-o", "t1.lcms", "--threads", "1"],
    );
    run(
        &dir,
        &["build", "x.mzML", "-o", "t4.lcms", "--threads", "4"],
    );
    let a = std::fs::read(dir.join("t1.lcms")).unwrap();
    let b = std::fs::read(dir.join("t4.lcms")).unwrap();
    assert_eq!(a.len(), b.len(), "file lengths differ");
    assert_eq!(a, b, "bytes differ between --threads 1 and --threads 4");

    // MS2 plan C4: the same with MS2 spectra flowing through the pipeline
    run(&dir, &["gen-mzml", "--preset", "small-dda", "-o", "d.mzML"]);
    run(
        &dir,
        &["build", "d.mzML", "-o", "d1.lcms", "--threads", "1"],
    );
    run(
        &dir,
        &["build", "d.mzML", "-o", "d4.lcms", "--threads", "4"],
    );
    let a = std::fs::read(dir.join("d1.lcms")).unwrap();
    let b = std::fs::read(dir.join("d4.lcms")).unwrap();
    assert_eq!(a, b, "MS2 bytes differ between --threads 1 and --threads 4");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn lossless_flag_summary_info_and_verify() {
    // PLAN_COMPRESS P3: --lossless switch, storage line and bytes per kind
    let dir = temp_dir("pack");
    gen_mzml(&dir);
    let def = run(&dir, &["build", "x.mzML", "-o", "def.lcms"]);
    let loss = run(&dir, &["build", "x.mzML", "-o", "loss.lcms", "--lossless"]);
    let def_out = String::from_utf8_lossy(&def.stdout).into_owned();
    let loss_out = String::from_utf8_lossy(&loss.stdout).into_owned();
    assert!(
        def_out.contains("intensities +/-0.1 % (scheme1)"),
        "{def_out}"
    );
    assert!(loss_out.contains("intensities exact (none)"), "{loss_out}");
    for out in [&def_out, &loss_out] {
        assert!(out.contains("bytes:    grid"), "{out}");
        assert!(out.contains("ms2"), "{out}");
        assert!(out.contains("tail"), "{out}");
    }
    let info = String::from_utf8_lossy(&run(&dir, &["info", "def.lcms"]).stdout).into_owned();
    assert!(
        info.contains("storage:  intensities +/-0.1 % (scheme1)"),
        "{info}"
    );
    run(&dir, &["verify", "def.lcms", "--source", "x.mzML"]);
    run(&dir, &["verify", "loss.lcms", "--source", "x.mzML"]);
    std::fs::remove_dir_all(&dir).unwrap();
}
