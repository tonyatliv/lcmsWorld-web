//! Input plugin plan A1: the build path used by lcms-wasm for scan-stream input
//! (a boxed `ScanSource` over a chunked `read(offset, len)`-style reader, driven
//! through `BuildSession` in slices of 16) must produce exactly the same bytes as
//! `lcms build -` on the same stream.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

use lcms_core::builder::{self, BuildSession, BuilderOptions, ScanSource, VecSink};
use lcms_core::mzml::{Ms2Info, Scan};
use lcms_core::scanstream::{ScanStreamReader, ScanStreamWriter};
use lcms_core::synth;

/// A synthetic scan stream: the `small` synth preset as MS1 records, an MS2
/// record after every 7th, and a META record. Deterministic.
fn stream_bytes() -> Vec<u8> {
    let scans = synth::generate(&synth::presets::small());
    let mut records: Vec<Scan> = Vec::new();
    for (i, sc) in scans.iter().enumerate() {
        let rt = i as f64 * 3.0;
        records.push(Scan {
            spectrum_index: records.len() as u32,
            rt_seconds: rt,
            mode: sc.mode,
            mz: sc.mz.clone(),
            intensity: sc.intensity.clone(),
            ms_level: 1,
            native_id: format!("controllerType=0 controllerNumber=1 scan={}", i + 1),
            type_key: String::new(),
            scan_window: None,
            ms2: None,
            mobility: None,
        });
        if i > 0 && i % 7 == 3 {
            let half = sc.mz.len() / 2;
            records.push(Scan {
                spectrum_index: records.len() as u32,
                rt_seconds: rt + 1.0,
                mode: sc.mode,
                mz: sc.mz[half..].to_vec(),
                intensity: sc.intensity[half..].to_vec(),
                ms_level: 2,
                native_id: format!("controllerType=0 controllerNumber=1 scan={}.1", i + 1),
                type_key: String::new(),
                scan_window: None,
                ms2: Some(Ms2Info {
                    precursor_mz: sc.mz[half],
                    iso_lo: sc.mz[half] - 1.0,
                    iso_hi: sc.mz[half] + 1.0,
                    precursor_is_target: true,
                    parent_index: records.len() as u32 - 1,
                    charge: 2,
                    collision_energy: 30.0,
                    precursor_intensity: 1.0e6,
                }),
                mobility: None,
            });
        }
    }
    let has_ms2 = records.iter().any(|s| s.ms_level > 1);
    let mut w = ScanStreamWriter::new(Vec::new(), records.len() as u64, has_ms2).unwrap();
    w.write_metadata(r#"{"source_format":"scanstream-test","file_name":"stream-test"}"#)
        .unwrap();
    for s in &records {
        if s.ms_level > 1 {
            w.write_ms2(s).unwrap();
        } else {
            w.write_scan(s).unwrap();
        }
    }
    w.finish().unwrap()
}

/// A `Read` over a slice that hands out at most 1024 bytes per call, the way
/// lcms-wasm's `ReadAdapter` calls the JS `read(offset, len)` callback.
struct ChunkedReader {
    bytes: Vec<u8>,
    pos: usize,
}

impl Read for ChunkedReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = buf.len().min(1024).min(self.bytes.len() - self.pos);
        buf[..n].copy_from_slice(&self.bytes[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("lcms-scanstream-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn wasm_style_scanstream_build_equals_lcms_build_stdin() {
    let stream = stream_bytes();

    // reference: the real binary, `lcms build - -o ref.lcms < stream`
    let dir = temp_dir("ref");
    let mut child = Command::new(env!("CARGO_BIN_EXE_lcms"))
        .args(["build", "-", "-o", "ref.lcms"])
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(&stream).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(
        out.status.success(),
        "lcms build - failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let reference = std::fs::read(dir.join("ref.lcms")).unwrap();

    // the lcms-wasm path: Box<dyn ScanSource> over the chunked reader, built in
    // BuildSession slices of 16, same BuilderOptions the CLI uses for stdin
    let source: Box<dyn ScanSource + '_> = Box::new(
        ScanStreamReader::new(ChunkedReader {
            bytes: stream.clone(),
            pos: 0,
        })
        .unwrap(),
    );
    let options = BuilderOptions {
        source_name: "stdin".to_string(),
        source_size_bytes: 0,
        ..BuilderOptions::default()
    };
    let mut session = BuildSession::new(source, VecSink::default(), options);
    loop {
        let st = session.step(16).unwrap();
        if st == builder::StepStatus::InputEnded {
            break;
        }
    }
    let (summary, sink) = session.finish_with_sink().unwrap();
    assert!(summary.scan_count > 0);
    assert_eq!(sink.bytes, reference, "wasm path != lcms build -");
    let _ = std::fs::remove_dir_all(&dir);
}
