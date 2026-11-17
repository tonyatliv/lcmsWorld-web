// Scan stream format v1 (PLAN_SERVER.md 1.4): a simple binary pipe format for MS1 scans,
// produced by tools/raw2scans (Thermo .raw) or `lcms export-stream`, consumed by
// `lcms build -`. All integers and floats little-endian.
//
//   header, 24 bytes: "LCMSSCAN", u32 version = 1, u32 flags = 0, u64 expected_scans
//   optionally ONE META record right after the header:
//     u32 tag = "META", u32 length (<= 4,194,304), length bytes of UTF-8 JSON text
//   then scan records:
//     u32 tag = "SCAN", u32 spectrum_index, f64 rt_seconds, u32 mode (0 profile, 1 centroid),
//     u32 n, n x f64 mz (ascending), n x f32 intensity
//   then the end record:
//     u32 tag = "END ", u64 scan_count
//
// A stream that ends without the end record, or whose scan_count is wrong, is truncated.

use std::io::{Read, Write};

use thiserror::Error;

use crate::mzml::{Scan, SpectrumMode};

pub const MAGIC: [u8; 8] = *b"LCMSSCAN";
pub const VERSION: u32 = 1;
pub const TAG_SCAN: u32 = 0x4E41_4353; // "SCAN" little-endian
pub const TAG_END: u32 = 0x2044_4E45; // "END " little-endian
pub const TAG_META: u32 = 0x4154_454D; // "META" little-endian

/// Largest META record (bytes of JSON text).
pub const MAX_META_BYTES: u32 = 4_194_304;
/// Corrupt-input guard: refuse scan records claiming more points than this.
pub const MAX_SCAN_POINTS: u32 = 50_000_000;

#[derive(Debug, Error)]
pub enum ScanStreamError {
    #[error("I/O error in scan stream: {0}")]
    Io(#[from] std::io::Error),
    #[error("not a scan stream (bad magic)")]
    BadMagic,
    #[error("unsupported scan stream version {version} (this build reads version {expected})")]
    UnsupportedVersion { version: u32, expected: u32 },
    #[error("scan stream has an unknown record tag 0x{tag:08X}")]
    UnknownTag { tag: u32 },
    #[error("scan stream META record is {length} bytes, over the limit of {limit}")]
    MetaTooLong { length: u32, limit: u32 },
    #[error("scan stream META record appears after scan data has started")]
    MetaMisplaced,
    #[error("scan stream record has mode {mode}, which is not 0 (profile) or 1 (centroid)")]
    BadMode { mode: u32 },
    #[error("scan stream scan record claims {n} points, over the guard of {limit}")]
    TooManyPoints { n: u32, limit: u32 },
    #[error("truncated stream: scan stream ended without its end record")]
    Truncated,
    #[error("scan stream end record says {declared} scans but {actual} were read")]
    EndCountMismatch { declared: u64, actual: u64 },
}

fn read_u32<R: Read>(r: &mut R) -> Result<u32, ScanStreamError> {
    let mut b = [0u8; 4];
    match r.read_exact(&mut b) {
        Ok(()) => Ok(u32::from_le_bytes(b)),
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Err(ScanStreamError::Truncated),
        Err(e) => Err(ScanStreamError::Io(e)),
    }
}

fn read_u64<R: Read>(r: &mut R) -> Result<u64, ScanStreamError> {
    let mut b = [0u8; 8];
    match r.read_exact(&mut b) {
        Ok(()) => Ok(u64::from_le_bytes(b)),
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Err(ScanStreamError::Truncated),
        Err(e) => Err(ScanStreamError::Io(e)),
    }
}

// --------------------------------------------------------------------------- writer

pub struct ScanStreamWriter<W: Write> {
    w: W,
    scans: u64,
    meta_written: bool,
    finished: bool,
}

impl<W: Write> ScanStreamWriter<W> {
    pub fn new(mut w: W, expected_scans: u64) -> std::io::Result<Self> {
        w.write_all(&MAGIC)?;
        w.write_all(&VERSION.to_le_bytes())?;
        w.write_all(&0u32.to_le_bytes())?; // flags
        w.write_all(&expected_scans.to_le_bytes())?;
        Ok(Self {
            w,
            scans: 0,
            meta_written: false,
            finished: false,
        })
    }

    /// The optional META record; only before any scan, and only once.
    pub fn write_metadata(&mut self, json: &str) -> std::io::Result<()> {
        if self.scans > 0 || self.meta_written || self.finished {
            return Err(std::io::Error::other(
                "scan stream META record must come once, before any scan",
            ));
        }
        let bytes = json.as_bytes();
        if bytes.len() > MAX_META_BYTES as usize {
            return Err(std::io::Error::other(format!(
                "scan stream META record is {} bytes, over the limit",
                bytes.len()
            )));
        }
        self.w.write_all(&TAG_META.to_le_bytes())?;
        self.w.write_all(&(bytes.len() as u32).to_le_bytes())?;
        self.w.write_all(bytes)?;
        self.meta_written = true;
        Ok(())
    }

    pub fn write_scan(&mut self, scan: &Scan) -> std::io::Result<()> {
        if self.finished {
            return Err(std::io::Error::other("scan stream writer is finished"));
        }
        let mode: u32 = match scan.mode {
            SpectrumMode::Centroid => 1,
            _ => 0, // profile and unknown both write as profile
        };
        self.w.write_all(&TAG_SCAN.to_le_bytes())?;
        self.w.write_all(&scan.spectrum_index.to_le_bytes())?;
        self.w.write_all(&scan.rt_seconds.to_le_bytes())?;
        self.w.write_all(&mode.to_le_bytes())?;
        let n = scan.mz.len() as u32;
        self.w.write_all(&n.to_le_bytes())?;
        for v in &scan.mz {
            self.w.write_all(&v.to_le_bytes())?;
        }
        for v in &scan.intensity {
            self.w.write_all(&v.to_le_bytes())?;
        }
        self.scans += 1;
        Ok(())
    }

    pub fn finish(mut self) -> std::io::Result<W> {
        self.w.write_all(&TAG_END.to_le_bytes())?;
        self.w.write_all(&self.scans.to_le_bytes())?;
        self.w.flush()?;
        self.finished = true;
        Ok(self.w)
    }
}

// --------------------------------------------------------------------------- reader

#[derive(Debug)]
pub struct ScanStreamReader<R: Read> {
    r: R,
    consumed: u64,
    expected_scans: u64,
    metadata: Option<String>,
    meta_seen: bool,
    scans_read: u64,
    done: bool,
}

impl<R: Read> ScanStreamReader<R> {
    pub fn new(mut r: R) -> Result<Self, ScanStreamError> {
        let mut magic = [0u8; 8];
        match r.read_exact(&mut magic) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                return Err(ScanStreamError::Truncated)
            }
            Err(e) => return Err(ScanStreamError::Io(e)),
        }
        if magic != MAGIC {
            return Err(ScanStreamError::BadMagic);
        }
        let version = read_u32(&mut r)?;
        if version != VERSION {
            return Err(ScanStreamError::UnsupportedVersion {
                version,
                expected: VERSION,
            });
        }
        let _flags = read_u32(&mut r)?;
        let expected_scans = read_u64(&mut r)?;
        Ok(Self {
            r,
            consumed: 24,
            expected_scans,
            metadata: None,
            meta_seen: false,
            scans_read: 0,
            done: false,
        })
    }

    pub fn expected_scans(&self) -> u64 {
        self.expected_scans
    }

    pub fn bytes_consumed(&self) -> u64 {
        self.consumed
    }

    /// The META record's text; present once the record after the header has been read.
    pub fn metadata(&self) -> Option<&str> {
        self.metadata.as_deref()
    }

    pub fn next_scan(&mut self) -> Result<Option<Scan>, ScanStreamError> {
        if self.done {
            return Ok(None);
        }
        loop {
            let tag = read_u32(&mut self.r)?;
            match tag {
                TAG_META => {
                    if self.scans_read > 0 {
                        return Err(ScanStreamError::MetaMisplaced);
                    }
                    if self.meta_seen {
                        return Err(ScanStreamError::MetaMisplaced);
                    }
                    let length = read_u32(&mut self.r)?;
                    if length > MAX_META_BYTES {
                        return Err(ScanStreamError::MetaTooLong {
                            length,
                            limit: MAX_META_BYTES,
                        });
                    }
                    let mut buf = vec![0u8; length as usize];
                    match self.r.read_exact(&mut buf) {
                        Ok(()) => {}
                        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                            return Err(ScanStreamError::Truncated)
                        }
                        Err(e) => return Err(ScanStreamError::Io(e)),
                    }
                    self.consumed += 8 + u64::from(length);
                    self.metadata = Some(String::from_utf8_lossy(&buf).into_owned());
                    self.meta_seen = true;
                }
                TAG_SCAN => {
                    let scan = self.read_scan()?;
                    self.scans_read += 1;
                    return Ok(Some(scan));
                }
                TAG_END => {
                    self.consumed += 4 + 8;
                    let declared = read_u64(&mut self.r)?;
                    if declared != self.scans_read {
                        return Err(ScanStreamError::EndCountMismatch {
                            declared,
                            actual: self.scans_read,
                        });
                    }
                    self.done = true;
                    return Ok(None);
                }
                other => return Err(ScanStreamError::UnknownTag { tag: other }),
            }
        }
    }

    fn read_scan(&mut self) -> Result<Scan, ScanStreamError> {
        let spectrum_index = read_u32(&mut self.r)?;
        let mut rtb = [0u8; 8];
        match self.r.read_exact(&mut rtb) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                return Err(ScanStreamError::Truncated)
            }
            Err(e) => return Err(ScanStreamError::Io(e)),
        }
        let rt_seconds = f64::from_le_bytes(rtb);
        let mode = read_u32(&mut self.r)?;
        let mode = match mode {
            0 => SpectrumMode::Profile,
            1 => SpectrumMode::Centroid,
            m => return Err(ScanStreamError::BadMode { mode: m }),
        };
        let n = read_u32(&mut self.r)?;
        if n > MAX_SCAN_POINTS {
            return Err(ScanStreamError::TooManyPoints {
                n,
                limit: MAX_SCAN_POINTS,
            });
        }
        let mut mz_buf = vec![
            0u8;
            usize::try_from(n).map_err(|_| ScanStreamError::TooManyPoints {
                n,
                limit: MAX_SCAN_POINTS
            })? * 8
        ];
        self.read_exact_truncated(&mut mz_buf)?;
        let mz: Vec<f64> = mz_buf
            .as_chunks::<8>()
            .0
            .iter()
            .copied()
            .map(f64::from_le_bytes)
            .collect();
        let mut int_buf = vec![0u8; n as usize * 4];
        self.read_exact_truncated(&mut int_buf)?;
        let intensity: Vec<f32> = int_buf
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .map(f32::from_le_bytes)
            .collect();
        self.consumed += 24; // arrays are counted by read_exact_truncated
        Ok(Scan {
            spectrum_index,
            rt_seconds,
            mode,
            mz,
            intensity,
        })
    }

    fn read_exact_truncated(&mut self, buf: &mut [u8]) -> Result<(), ScanStreamError> {
        match self.r.read_exact(buf) {
            Ok(()) => {
                self.consumed += buf.len() as u64;
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                Err(ScanStreamError::Truncated)
            }
            Err(e) => Err(ScanStreamError::Io(e)),
        }
    }
}

// --------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    fn scan(i: u32, rt: f64, mode: SpectrumMode, mz: &[f64], ints: &[f32]) -> Scan {
        Scan {
            spectrum_index: i,
            rt_seconds: rt,
            mode,
            mz: mz.to_vec(),
            intensity: ints.to_vec(),
        }
    }

    fn sample_scans() -> Vec<Scan> {
        vec![
            scan(
                0,
                1.0,
                SpectrumMode::Profile,
                &[10.0, 20.5, 30.0],
                &[1.5, 2.5, 3.5],
            ),
            scan(1, 2.0, SpectrumMode::Centroid, &[], &[]),
            scan(2, 3.25, SpectrumMode::Profile, &[7.0], &[42.0]),
        ]
    }

    fn write_stream(scans: &[Scan], meta: Option<&str>, expected: u64) -> Vec<u8> {
        let mut w = ScanStreamWriter::new(Vec::new(), expected).unwrap();
        if let Some(m) = meta {
            w.write_metadata(m).unwrap();
        }
        for s in scans {
            w.write_scan(s).unwrap();
        }
        w.finish().unwrap()
    }

    #[test]
    fn round_trip_three_scans_without_meta() {
        let scans = sample_scans();
        let bytes = write_stream(&scans, None, 3);
        let mut r = ScanStreamReader::new(&bytes[..]).unwrap();
        assert_eq!(r.expected_scans(), 3);
        assert!(r.metadata().is_none());
        for want in &scans {
            let got = r.next_scan().unwrap().expect("scan present");
            assert_eq!(&got, want);
        }
        assert_eq!(r.next_scan().unwrap(), None);
        assert_eq!(r.bytes_consumed(), bytes.len() as u64);
    }

    #[test]
    fn round_trip_with_meta_record() {
        let scans = sample_scans();
        let meta = "{\"source_format\":\"thermo-raw\",\"file_name\":\"x.raw\"}";
        let bytes = write_stream(&scans, Some(meta), 3);
        let mut r = ScanStreamReader::new(&bytes[..]).unwrap();
        let first = r.next_scan().unwrap().unwrap();
        assert_eq!(first.spectrum_index, 0);
        assert_eq!(r.metadata(), Some(meta));
        r.next_scan().unwrap().unwrap();
        r.next_scan().unwrap().unwrap();
        assert_eq!(r.next_scan().unwrap(), None);
    }

    #[test]
    fn meta_twice_is_rejected_by_the_writer() {
        let mut w = ScanStreamWriter::new(Vec::new(), 0).unwrap();
        w.write_metadata("{}").unwrap();
        assert!(w.write_metadata("{}").is_err());
    }

    #[test]
    fn meta_after_scan_is_rejected_by_the_writer() {
        let mut w = ScanStreamWriter::new(Vec::new(), 1).unwrap();
        w.write_scan(&sample_scans()[0]).unwrap();
        assert!(w.write_metadata("{}").is_err());
    }

    fn header() -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(&MAGIC);
        v.extend_from_slice(&1u32.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&0u64.to_le_bytes());
        v
    }

    #[test]
    fn bad_magic() {
        let mut v = header();
        v[3] = b'X';
        match ScanStreamReader::new(&v[..]).unwrap_err() {
            ScanStreamError::BadMagic => {}
            e => panic!("expected BadMagic, got {e}"),
        }
    }

    #[test]
    fn unsupported_version() {
        let mut v = header();
        v[8..12].copy_from_slice(&2u32.to_le_bytes());
        match ScanStreamReader::new(&v[..]).unwrap_err() {
            ScanStreamError::UnsupportedVersion { version: 2, .. } => {}
            e => panic!("expected UnsupportedVersion, got {e}"),
        }
    }

    #[test]
    fn unknown_tag() {
        let mut v = header();
        v.extend_from_slice(&0xDEAD_BEEFu32.to_le_bytes());
        let mut r = ScanStreamReader::new(&v[..]).unwrap();
        match r.next_scan().unwrap_err() {
            ScanStreamError::UnknownTag { tag } => assert_eq!(tag, 0xDEAD_BEEF),
            e => panic!("expected UnknownTag, got {e}"),
        }
    }

    #[test]
    fn bad_mode() {
        let mut v = header();
        v.extend_from_slice(&TAG_SCAN.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes()); // spectrum_index
        v.extend_from_slice(&1.0f64.to_le_bytes()); // rt
        v.extend_from_slice(&7u32.to_le_bytes()); // mode
        v.extend_from_slice(&0u32.to_le_bytes()); // n
        let mut r = ScanStreamReader::new(&v[..]).unwrap();
        match r.next_scan().unwrap_err() {
            ScanStreamError::BadMode { mode } => assert_eq!(mode, 7),
            e => panic!("expected BadMode, got {e}"),
        }
    }

    #[test]
    fn truncated_stream_cut_one_byte_short() {
        let bytes = write_stream(&sample_scans(), None, 3);
        let cut = &bytes[..bytes.len() - 1];
        let mut r = ScanStreamReader::new(cut).unwrap();
        for _ in 0..3 {
            r.next_scan().unwrap().unwrap();
        }
        match r.next_scan().unwrap_err() {
            ScanStreamError::Truncated => {}
            e => panic!("expected Truncated, got {e}"),
        }
    }

    #[test]
    fn truncated_mid_array() {
        let mut v = header();
        v.extend_from_slice(&TAG_SCAN.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&1.0f64.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&2u32.to_le_bytes()); // n = 2
        v.extend_from_slice(&1.0f64.to_le_bytes()); // only one mz
        let mut r = ScanStreamReader::new(&v[..]).unwrap();
        match r.next_scan().unwrap_err() {
            ScanStreamError::Truncated => {}
            e => panic!("expected Truncated, got {e}"),
        }
    }

    #[test]
    fn end_count_mismatch() {
        let bytes = write_stream(&sample_scans(), None, 0);
        let mut v = bytes;
        let end = v.len() - 8;
        v[end..].copy_from_slice(&99u64.to_le_bytes());
        let mut r = ScanStreamReader::new(&v[..]).unwrap();
        for _ in 0..3 {
            r.next_scan().unwrap().unwrap();
        }
        match r.next_scan().unwrap_err() {
            ScanStreamError::EndCountMismatch {
                declared: 99,
                actual: 3,
            } => {}
            e => panic!("expected EndCountMismatch, got {e}"),
        }
    }

    #[test]
    fn meta_midstream_is_an_error() {
        let mut bytes = write_stream(&sample_scans()[..1], None, 0);
        bytes.truncate(bytes.len() - 12); // drop the end record: the META comes next
        bytes.extend_from_slice(&TAG_META.to_le_bytes());
        bytes.extend_from_slice(&2u32.to_le_bytes());
        bytes.extend_from_slice(b"{}");
        let mut r = ScanStreamReader::new(&bytes[..]).unwrap();
        r.next_scan().unwrap().unwrap();
        match r.next_scan().unwrap_err() {
            ScanStreamError::MetaMisplaced => {}
            e => panic!("expected MetaMisplaced, got {e}"),
        }
    }

    #[test]
    fn too_many_points_guard() {
        let mut v = header();
        v.extend_from_slice(&TAG_SCAN.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&1.0f64.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&(MAX_SCAN_POINTS + 1).to_le_bytes());
        let mut r = ScanStreamReader::new(&v[..]).unwrap();
        match r.next_scan().unwrap_err() {
            ScanStreamError::TooManyPoints { .. } => {}
            e => panic!("expected TooManyPoints, got {e}"),
        }
    }
}
