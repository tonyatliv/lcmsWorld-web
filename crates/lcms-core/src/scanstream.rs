// Scan stream format v1 (PLAN_SERVER.md 1.4) extended to v2 (MS2 plan 1.10):
// a simple binary pipe format for spectra, produced by tools/raw2scans
// (Thermo .raw) or `lcms export-stream`, consumed by `lcms build -`.
// Writers produce version 2; readers accept 1 and 2. All integers and floats
// little-endian.
//
//   header, 24 bytes: "LCMSSCAN", u32 version (1 or 2), u32 flags
//     (v2 bit0 = the stream contains MS2 records), u64 expected_scans
//   optionally ONE META record right after the header:
//     u32 tag = "META", u32 length (<= 4,194,304), length bytes of UTF-8 JSON text
//     (v2: may carry "scan_range": [lo, hi] and "planned_rt_max": seconds)
//   then scan records:
//     u32 tag = "SCAN", u32 spectrum_index, f64 rt_seconds, u32 mode (0 profile, 1 centroid),
//     u32 n, n x f64 mz (ascending), n x f32 intensity
//     v2 additionally: u32 id_len, id bytes, u32 key_len, key bytes
//   v2 MS2 and higher-order records:
//     u32 tag = "MS2 ", u32 spectrum_index, f64 rt_seconds, u32 mode, f64 precursor_mz,
//     f32 iso_lo, f32 iso_hi, u32 parent_index (0xFFFFFFFF none), u8 charge, u8 ms_level,
//     u16 zero, f32 collision_energy, f32 precursor_intensity, u32 id_len, id bytes,
//     u32 n, n x f64 mz, n x f32 intensity
//   then the end record:
//     u32 tag = "END ", u64 scan_count (v2 counts SCAN and MS2 records together)
//
// A stream that ends without the end record, or whose scan_count is wrong, is truncated.

use std::io::{Read, Write};

use thiserror::Error;

use crate::mzml::{Scan, SpectrumMode};

pub const MAGIC: [u8; 8] = *b"LCMSSCAN";
/// Version written by this build; readers also accept 1.
pub const VERSION: u32 = 2;
pub const TAG_SCAN: u32 = 0x4E41_4353; // "SCAN" little-endian
pub const TAG_MS2: u32 = 0x2032_534D; // "MS2 " little-endian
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
    #[error("unsupported scan stream version {version} (this build reads versions 1 and 2)")]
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

/// The META record JSON's acquisition keys (plan 1.10). Empty/invalid text
/// gives (None, None).
pub fn meta_acquisition(text: &str) -> (Option<[f64; 2]>, Option<f64>) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else {
        return (None, None);
    };
    let range = v
        .get("scan_range")
        .and_then(|r| r.as_array())
        .and_then(|a| {
            if a.len() == 2 {
                Some([a[0].as_f64()?, a[1].as_f64()?])
            } else {
                None
            }
        });
    let planned = v.get("planned_rt_max").and_then(|p| p.as_f64());
    (range, planned)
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
    /// `has_ms2` sets header flags bit0 (v2): the stream contains MS2 records.
    pub fn new(mut w: W, expected_scans: u64, has_ms2: bool) -> std::io::Result<Self> {
        w.write_all(&MAGIC)?;
        w.write_all(&VERSION.to_le_bytes())?;
        w.write_all(&(has_ms2 as u32).to_le_bytes())?; // flags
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
        // v2: native ID and MS1 type key
        let id = scan.native_id.as_bytes();
        self.w.write_all(&(id.len() as u32).to_le_bytes())?;
        self.w.write_all(id)?;
        let key = scan.type_key.as_bytes();
        self.w.write_all(&(key.len() as u32).to_le_bytes())?;
        self.w.write_all(key)?;
        self.scans += 1;
        Ok(())
    }

    /// MS2 and higher-order records (ms_level >= 2), written per plan 1.10.
    pub fn write_ms2(&mut self, scan: &Scan) -> std::io::Result<()> {
        if self.finished {
            return Err(std::io::Error::other("scan stream writer is finished"));
        }
        let mode: u32 = match scan.mode {
            SpectrumMode::Centroid => 1,
            _ => 0,
        };
        let ms2 = scan
            .ms2
            .ok_or_else(|| std::io::Error::other("write_ms2 needs scan.ms2"))?;
        self.w.write_all(&TAG_MS2.to_le_bytes())?;
        self.w.write_all(&scan.spectrum_index.to_le_bytes())?;
        self.w.write_all(&scan.rt_seconds.to_le_bytes())?;
        self.w.write_all(&mode.to_le_bytes())?;
        self.w.write_all(&ms2.precursor_mz.to_le_bytes())?;
        self.w.write_all(&(ms2.iso_lo as f32).to_le_bytes())?;
        self.w.write_all(&(ms2.iso_hi as f32).to_le_bytes())?;
        self.w.write_all(&ms2.parent_index.to_le_bytes())?;
        self.w
            .write_all(&(ms2.charge.min(255) as u8).to_le_bytes())?;
        self.w.write_all(&scan.ms_level.to_le_bytes())?;
        self.w.write_all(&0u16.to_le_bytes())?;
        self.w
            .write_all(&(ms2.collision_energy as f32).to_le_bytes())?;
        self.w
            .write_all(&(ms2.precursor_intensity as f32).to_le_bytes())?;
        let id = scan.native_id.as_bytes();
        self.w.write_all(&(id.len() as u32).to_le_bytes())?;
        self.w.write_all(id)?;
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
    version: u32,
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
        if !(1..=VERSION).contains(&version) {
            return Err(ScanStreamError::UnsupportedVersion {
                version,
                expected: VERSION,
            });
        }
        let _flags = read_u32(&mut r)?;
        let expected_scans = read_u64(&mut r)?;
        Ok(Self {
            r,
            version,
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

    /// MS2 plan 1.10: `"scan_range"` / `"planned_rt_max"` from the META record.
    pub fn acquisition_hint(&self) -> (Option<[f64; 2]>, Option<f64>) {
        meta_acquisition(self.metadata.as_deref().unwrap_or(""))
    }

    /// MS1 records only; MS2 records are read and skipped.
    pub fn next_scan(&mut self) -> Result<Option<Scan>, ScanStreamError> {
        loop {
            let sc = self.next_spectrum()?;
            match sc {
                None => return Ok(None),
                Some(sc) if sc.ms_level == 1 => return Ok(Some(sc)),
                Some(_) => continue,
            }
        }
    }

    /// Records of every level (MS2 plan 1.10).
    pub fn next_spectrum(&mut self) -> Result<Option<Scan>, ScanStreamError> {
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
                TAG_MS2 => {
                    if self.version < 2 {
                        return Err(ScanStreamError::UnknownTag { tag: TAG_MS2 });
                    }
                    let scan = self.read_ms2()?;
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
        let native_id = if self.version >= 2 {
            self.read_string()?
        } else {
            String::new()
        };
        let type_key = if self.version >= 2 {
            self.read_string()?
        } else {
            String::new()
        };
        Ok(Scan {
            spectrum_index,
            rt_seconds,
            mode,
            mz,
            intensity,
            ms_level: 1,
            native_id,
            type_key,
            scan_window: None,
            ms2: None,
            mobility: None,
        })
    }

    fn read_string(&mut self) -> Result<String, ScanStreamError> {
        let len = read_u32(&mut self.r)?;
        self.consumed += 4;
        if len > MAX_SCAN_POINTS {
            return Err(ScanStreamError::TooManyPoints {
                n: len,
                limit: MAX_SCAN_POINTS,
            });
        }
        let mut buf = vec![0u8; len as usize];
        self.read_exact_truncated(&mut buf)?;
        Ok(String::from_utf8_lossy(&buf).into_owned())
    }

    fn read_ms2(&mut self) -> Result<Scan, ScanStreamError> {
        let spectrum_index = read_u32(&mut self.r)?;
        let mut rtb = [0u8; 8];
        self.read_exact_truncated(&mut rtb)?;
        let rt_seconds = f64::from_le_bytes(rtb);
        let mode = match read_u32(&mut self.r)? {
            0 => SpectrumMode::Profile,
            1 => SpectrumMode::Centroid,
            m => return Err(ScanStreamError::BadMode { mode: m }),
        };
        let mut f8 = [0u8; 8];
        self.read_exact_truncated(&mut f8)?;
        let precursor_mz = f64::from_le_bytes(f8);
        let mut f4 = [0u8; 4];
        self.read_exact_truncated(&mut f4)?;
        let iso_lo = f32::from_le_bytes(f4) as f64;
        self.read_exact_truncated(&mut f4)?;
        let iso_hi = f32::from_le_bytes(f4) as f64;
        let parent_index = read_u32(&mut self.r)?;
        let charge = {
            let mut b = [0u8; 1];
            self.read_exact_truncated(&mut b)?;
            u32::from(b[0])
        };
        let ms_level = {
            let mut b = [0u8; 1];
            self.read_exact_truncated(&mut b)?;
            b[0]
        };
        let mut z2 = [0u8; 2];
        self.read_exact_truncated(&mut z2)?; // reserved u16
        self.read_exact_truncated(&mut f4)?;
        let collision_energy = f32::from_le_bytes(f4) as f64;
        self.read_exact_truncated(&mut f4)?;
        let precursor_intensity = f32::from_le_bytes(f4) as f64;
        let native_id = self.read_string()?;
        let n = read_u32(&mut self.r)?;
        if n > MAX_SCAN_POINTS {
            return Err(ScanStreamError::TooManyPoints {
                n,
                limit: MAX_SCAN_POINTS,
            });
        }
        let mut mz_buf = vec![0u8; n as usize * 8];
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
        self.consumed += 8 + 8 + 4 + 8 + 4 + 4 + 4 + 1 + 1 + 2 + 4 + 4 + 4; // fixed part minus strings/arrays
                                                                            // 1.10: no target flag on the wire; precursor_mz at the window centre means target
        let centre = (iso_lo + iso_hi) / 2.0;
        let precursor_is_target =
            iso_lo.is_finite() && (precursor_mz - centre).abs() <= 1e-3 * centre.max(1.0);
        Ok(Scan {
            spectrum_index,
            rt_seconds,
            mode,
            mz,
            intensity,
            ms_level,
            native_id,
            type_key: String::new(),
            scan_window: None,
            ms2: Some(crate::mzml::Ms2Info {
                precursor_mz,
                iso_lo,
                iso_hi,
                precursor_is_target,
                parent_index,
                charge,
                collision_energy,
                precursor_intensity,
            }),
            mobility: None,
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
            ms_level: 1,
            native_id: String::new(),
            type_key: String::new(),
            scan_window: None,
            ms2: None,
            mobility: None,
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
        let has_ms2 = scans.iter().any(|x| x.ms_level > 1);
        let mut w = ScanStreamWriter::new(Vec::new(), expected, has_ms2).unwrap();
        if let Some(m) = meta {
            w.write_metadata(m).unwrap();
        }
        for s in scans {
            if s.ms_level > 1 {
                w.write_ms2(s).unwrap();
            } else {
                w.write_scan(s).unwrap();
            }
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
        let mut w = ScanStreamWriter::new(Vec::new(), 0, false).unwrap();
        w.write_metadata("{}").unwrap();
        assert!(w.write_metadata("{}").is_err());
    }

    #[test]
    fn meta_after_scan_is_rejected_by_the_writer() {
        let mut w = ScanStreamWriter::new(Vec::new(), 1, false).unwrap();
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
        v[8..12].copy_from_slice(&3u32.to_le_bytes());
        match ScanStreamReader::new(&v[..]).unwrap_err() {
            ScanStreamError::UnsupportedVersion { version: 3, .. } => {}
            e => panic!("expected UnsupportedVersion, got {e}"),
        }
    }

    #[test]
    fn v1_streams_still_read() {
        // a v1 header + v1 SCAN record (no id/key) must still parse
        let mut v = Vec::new();
        v.extend_from_slice(&MAGIC);
        v.extend_from_slice(&1u32.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&1u64.to_le_bytes());
        v.extend_from_slice(&TAG_SCAN.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&1.5f64.to_le_bytes());
        v.extend_from_slice(&1u32.to_le_bytes());
        v.extend_from_slice(&1u32.to_le_bytes());
        v.extend_from_slice(&50.0f64.to_le_bytes());
        v.extend_from_slice(&7.0f32.to_le_bytes());
        v.extend_from_slice(&TAG_END.to_le_bytes());
        v.extend_from_slice(&1u64.to_le_bytes());
        let mut r = ScanStreamReader::new(&v[..]).unwrap();
        let sc = r.next_scan().unwrap().unwrap();
        assert_eq!(sc.rt_seconds, 1.5);
        assert_eq!(sc.mz, vec![50.0]);
        assert_eq!(sc.intensity, vec![7.0]);
        assert!(sc.native_id.is_empty());
        assert_eq!(r.next_scan().unwrap(), None);
        assert_eq!(r.bytes_consumed(), v.len() as u64);
    }

    #[test]
    fn v2_round_trip_ids_keys_and_ms2_records() {
        let mut ms2 = scan(3, 4.0, SpectrumMode::Centroid, &[101.0, 102.0], &[5.0, 6.0]);
        ms2.ms_level = 2;
        ms2.native_id = "controllerType=0 controllerNumber=1 scan=4".to_string();
        ms2.ms2 = Some(crate::mzml::Ms2Info {
            precursor_mz: 101.5,
            iso_lo: 100.5,
            iso_hi: 102.5,
            precursor_is_target: true,
            parent_index: 0,
            charge: 2,
            collision_energy: 30.0,
            precursor_intensity: 900.0,
        });
        let mut ms3 = scan(4, 4.5, SpectrumMode::Centroid, &[103.0], &[1.0]);
        ms3.ms_level = 3;
        ms3.ms2 = ms2.ms2;
        let mut ms1 = sample_scans()[0].clone();
        ms1.native_id = "id0".to_string();
        ms1.type_key = "+|SIM".to_string();
        let scans = vec![ms1.clone(), ms2.clone(), ms3.clone()];
        let bytes = write_stream(
            &scans,
            Some("{\"scan_range\":[400.0, 1200.0],\"planned_rt_max\":3600.0}"),
            3,
        );
        assert_eq!(bytes[12..16], 1u32.to_le_bytes()); // flags bit0
        let mut r = ScanStreamReader::new(&bytes[..]).unwrap();
        assert_eq!(r.expected_scans(), 3);
        let got1 = r.next_spectrum().unwrap().unwrap();
        assert_eq!(r.acquisition_hint(), (Some([400.0, 1200.0]), Some(3600.0)));
        assert_eq!(got1, ms1);
        let got2 = r.next_spectrum().unwrap().unwrap();
        assert_eq!(got2, ms2);
        // MS2-peak-free target check: precursor at window centre
        assert!(got2.ms2.unwrap().precursor_is_target);
        // next_scan keeps MS1-only semantics
        let mut r2 = ScanStreamReader::new(&bytes[..]).unwrap();
        let only = r2.next_scan().unwrap().unwrap();
        assert_eq!(only.spectrum_index, 0);
        assert_eq!(r2.next_scan().unwrap(), None); // END says 3, r2 counted SCAN+MS2 records
    }

    #[test]
    fn ms2_record_truncation_is_caught() {
        let mut v = header_v2();
        v.extend_from_slice(&TAG_MS2.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&1.0f64.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&100.0f64.to_le_bytes());
        v.extend_from_slice(&99.0f32.to_le_bytes());
        let mut r = ScanStreamReader::new(&v[..]).unwrap();
        match r.next_spectrum().unwrap_err() {
            ScanStreamError::Truncated => {}
            e => panic!("expected Truncated, got {e}"),
        }
    }

    fn header_v2() -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(&MAGIC);
        v.extend_from_slice(&2u32.to_le_bytes());
        v.extend_from_slice(&1u32.to_le_bytes());
        v.extend_from_slice(&0u64.to_le_bytes());
        v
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
