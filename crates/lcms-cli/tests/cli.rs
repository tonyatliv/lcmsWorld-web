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
    std::fs::remove_dir_all(&dir).unwrap();
}
