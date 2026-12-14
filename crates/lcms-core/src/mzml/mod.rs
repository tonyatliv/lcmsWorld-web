// Streaming mzML reader (PLAN.md S2). Yields MS1 scans one at a time with bounded memory:
// the document is never loaded whole, skipped (non-MS1) spectra are never base64-decoded,
// and only one scan's binary data is in memory at a time.
//
// Behaviour follows the C++ reference (MzmlLoader.cpp:263-381, MzmlLoader2.cpp:190):
// MS level 1 only; RT defaults to minutes when the unit is absent; arrays default to
// 32-bit and uncompressed when those params are absent (MzmlLoader.h:31-34).

use std::collections::HashMap;
use std::io::{BufReader, Read};

use base64::Engine as _;
use flate2::read::ZlibDecoder;
use quick_xml::events::Event;
use quick_xml::Reader;
use thiserror::Error;

mod numpress;
use numpress::*;

#[derive(Debug, Error)]
pub enum MzmlError {
    #[error("I/O error reading mzML: {0}")]
    Io(#[from] std::io::Error),
    #[error("mzML XML error: {message}")]
    Xml { message: String },
    #[error("mzML ended unexpectedly while inside a spectrum")]
    UnexpectedEof,
    #[error("spectrum {spectrum_index}: {message}")]
    Numpress {
        spectrum_index: u32,
        message: String,
    },
    #[error(
        "spectrum {spectrum_index}: m/z array has {mz_len} points but intensity array has {int_len}"
    )]
    LengthMismatch {
        spectrum_index: u32,
        mz_len: usize,
        int_len: usize,
    },
    #[error("spectrum {spectrum_index}: binary data is not valid base64: {message}")]
    Base64 {
        spectrum_index: u32,
        message: String,
    },
    #[error("spectrum {spectrum_index}: zlib-compressed data is corrupt: {message}")]
    Inflate {
        spectrum_index: u32,
        message: String,
    },
    #[error("spectrum {spectrum_index}: binary array is {bytes} bytes, not a whole number of {width}-bit floats")]
    MalformedArray {
        spectrum_index: u32,
        bytes: usize,
        width: u32,
    },
    #[error("spectrum {spectrum_index}: has MS1 data but no scan start time (MS:1000016)")]
    MissingRt { spectrum_index: u32 },
    #[error("spectrum {spectrum_index}: scan start time value \"{value}\" is not a number")]
    BadRt { spectrum_index: u32, value: String },
    #[error("spectrum {spectrum_index}: ms level value \"{value}\" is not a number")]
    BadMsLevel { spectrum_index: u32, value: String },
    #[error("this file has ion-mobility data (for example timsTOF PASEF), which cannot be converted yet")]
    IonMobility,
}

/// MS2 precursor metadata (MS2 plan 1.11).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ms2Info {
    /// Selected ion m/z; else the isolation target; NaN if neither.
    pub precursor_mz: f64,
    /// Isolation window bounds, absolute m/z (NaN if unknown).
    pub iso_lo: f64,
    pub iso_hi: f64,
    /// True when precursor_mz is the isolation target (no selected ion was present).
    pub precursor_is_target: bool,
    /// spectrum_index of the precursor MS1 scan; u32::MAX = unknown.
    pub parent_index: u32,
    /// 0 = unknown.
    pub charge: u32,
    pub collision_energy: f64,
    pub precursor_intensity: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpectrumMode {
    Profile,
    Centroid,
    Unknown,
}

/// One spectrum (MS1, MS2 or MS3+; see `ms_level`).
#[derive(Debug, Clone, PartialEq)]
pub struct Scan {
    /// 0-based position of this spectrum in the mzML spectrum list.
    pub spectrum_index: u32,
    /// Retention time in seconds.
    pub rt_seconds: f64,
    pub mode: SpectrumMode,
    /// Ascending m/z values (64-bit; a 32-bit source array is widened).
    /// Empty for MS3+ spectra (their arrays are never decoded).
    pub mz: Vec<f64>,
    /// Intensities paired with mz (32-bit; a 64-bit source array is narrowed).
    pub intensity: Vec<f32>,
    /// 1, 2 or 3+ (MS2 plan 1.11).
    pub ms_level: u8,
    /// The mzML `id` attribute (native spectrum ID).
    pub native_id: String,
    /// MS1 scan type key (MS2 plan 1.8); "" when the source says nothing.
    pub type_key: String,
    /// Instrument MS1 scan window from MS:1000500/MS:1000501, when present
    /// (META.acquisition.scan_range, MS2 plan 1.4).
    pub scan_window: Option<[f64; 2]>,
    /// MS2 precursor metadata. None for MS1 and MS3+, and for an MS2 spectrum
    /// with no precursor information at all (a "bare" MS2, which the builder
    /// does not index; see DECISIONS C4).
    pub ms2: Option<Ms2Info>,
    /// PLAN_MOBILITY 2.1: raw encoded mobility block (before zlib) for an MS1 frame.
    pub mobility: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArrayKind {
    Mz,
    Intensity,
    Other,
}

#[derive(Debug)]
struct ArrayState {
    kind: ArrayKind,
    bit64: Option<bool>,
    compressed: Option<bool>,
    numpress: Option<NumpressKind>,
    /// MS:1002746-8: Numpress "followed by zlib" (inflate before decoding)
    numpress_zlib: bool,
    b64: String,
}

impl Default for ArrayState {
    fn default() -> Self {
        ArrayState {
            kind: ArrayKind::Other,
            bit64: None,
            compressed: None,
            numpress: None,
            numpress_zlib: false,
            b64: String::new(),
        }
    }
}

#[derive(Debug, Default)]
struct Ms2State {
    iso_target: Option<f64>,
    iso_lo_off: Option<f64>,
    iso_hi_off: Option<f64>,
    sel_mz: Option<f64>,
    sel_charge: Option<u32>,
    sel_intensity: Option<f64>,
    ce: Option<f64>,
    spectrum_ref: Option<String>,
}

#[derive(Debug)]
struct SpectrumState {
    index: u32,
    level: Option<i64>,
    mode: SpectrumMode,
    rt: Option<f64>,
    mz: Option<Vec<f64>>,
    intensity: Option<Vec<f32>>,
    array: Option<ArrayState>,
    id: String,
    polarity: Option<bool>,
    sim: bool,
    filter: Option<String>,
    faims: Option<String>,
    scan_lo: Option<f64>,
    scan_hi: Option<f64>,
    ms2: Ms2State,
    ion_mobility: bool,
    ms2_peaks: bool,
}

impl SpectrumState {
    fn new(index: u32, ms2_peaks: bool) -> Self {
        SpectrumState {
            index,
            level: None,
            mode: SpectrumMode::Unknown,
            rt: None,
            mz: None,
            intensity: None,
            array: None,
            id: String::new(),
            polarity: None,
            sim: false,
            filter: None,
            faims: None,
            scan_lo: None,
            scan_hi: None,
            ms2: Ms2State::default(),
            ion_mobility: false,
            ms2_peaks,
        }
    }

    /// Accumulate base64 unless this spectrum's arrays are definitely unwanted:
    /// MS1 always, MS2 only when the builder asked for MS2 peaks. Unknown level =>
    /// accumulate (the spectrum is skipped at its end anyway, so this only costs
    /// memory on odd files).
    fn accumulating(&self) -> bool {
        match self.level {
            None => true,
            Some(1) => true,
            Some(2) => self.ms2_peaks,
            Some(_) => false,
        }
    }

    /// MS1 scan type key (MS2 plan 1.8): join with `|` whichever of polarity,
    /// SIM, filter string, FAIMS value and scan window the source provides.
    fn type_key(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        if let Some(p) = self.polarity {
            parts.push(if p { "+".to_string() } else { "-".to_string() });
        }
        if self.sim {
            parts.push("SIM".to_string());
        }
        if let Some(f) = &self.filter {
            parts.push(f.clone());
        }
        if let Some(f) = &self.faims {
            parts.push(f.clone());
        }
        if let (Some(lo), Some(hi)) = (self.scan_lo, self.scan_hi) {
            parts.push(format!("{lo:.2}-{hi:.2}"));
        }
        parts.join("|")
    }
}

/// A cvParam as declared (possibly inside a referenceableParamGroup).
#[derive(Debug, Clone)]
struct GroupParam {
    accession: String,
    value: Option<String>,
    unit: Option<String>,
    name: Option<String>,
}

/// K2b part C: a `Read` passthrough that keeps a copy of the first 1 MiB that
/// went through, so the mzML header (everything before `<spectrumList`) can be
/// stored as source metadata without re-reading the input.
pub const HEAD_CAPTURE_LIMIT: usize = 1 << 20;

pub struct HeadCapture<R: Read> {
    inner: R,
    head: Vec<u8>,
}

impl<R: Read> HeadCapture<R> {
    pub fn new(inner: R) -> Self {
        Self {
            inner,
            head: Vec::new(),
        }
    }
    pub fn head(&self) -> &[u8] {
        &self.head
    }
}

impl<R: Read> Read for HeadCapture<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        let room = HEAD_CAPTURE_LIMIT.saturating_sub(self.head.len());
        let take = n.min(room);
        if take > 0 {
            self.head.extend_from_slice(&buf[..take]);
        }
        Ok(n)
    }
}

impl<R: Read> MzmlReader<HeadCapture<R>> {
    pub fn captured_head(&self) -> &[u8] {
        self.xml.get_ref().get_ref().head()
    }
}

/// K2b part C: mzML input plus header capture, the source used by `lcms build`
/// and the browser builder when the source metadata should be recorded.
pub struct MzmlSource<R: Read> {
    pub reader: MzmlReader<HeadCapture<R>>,
}

impl<R: Read> MzmlSource<R> {
    pub fn new(inner: R) -> Result<Self, MzmlError> {
        Ok(Self {
            reader: MzmlReader::new(HeadCapture::new(inner))?,
        })
    }

    fn header_json(&self) -> String {
        let head = self.reader.captured_head();
        let needle = b"<spectrumList";
        let cut = head
            .windows(needle.len())
            .position(|w| w == needle)
            .unwrap_or(head.len());
        let mut map = serde_json::Map::new();
        map.insert(
            "source_format".to_string(),
            serde_json::Value::String("mzML".to_string()),
        );
        map.insert(
            "mzml_header".to_string(),
            serde_json::Value::String(String::from_utf8_lossy(&head[..cut]).into_owned()),
        );
        serde_json::to_string(&serde_json::Value::Object(map)).unwrap_or_else(|_| "{}".to_string())
    }
}

impl<R: Read> crate::builder::ScanSource for MzmlSource<R> {
    fn next_scan(&mut self) -> Result<Option<Scan>, crate::builder::SourceError> {
        self.reader
            .next_scan()
            .map_err(|e| crate::builder::SourceError(Box::new(e)))
    }
    fn next_spectrum(&mut self) -> Result<Option<Scan>, crate::builder::SourceError> {
        self.reader
            .next_spectrum()
            .map_err(|e| crate::builder::SourceError(Box::new(e)))
    }
    fn bytes_consumed(&self) -> u64 {
        self.reader.bytes_consumed()
    }
    fn source_metadata(&mut self) -> Option<String> {
        Some(self.header_json())
    }
    fn set_ms2_peaks(&mut self, on: bool) {
        self.reader.set_ms2_peaks(on);
    }
}

pub struct MzmlReader<R: Read> {
    xml: Reader<BufReader<R>>,
    buf: Vec<u8>,
    next_spectrum_index: u32,
    pub warnings: usize,
    group_defs: HashMap<String, Vec<GroupParam>>,
    /// Some while reading a `<referenceableParamGroup>` definition.
    collecting: Option<(String, Vec<GroupParam>)>,
    in_binary: bool,
    /// MS2 plan 1.11: decode MS2 binary arrays (set by the builder when MS2
    /// peaks are wanted; MS2 spectra are always returned either way).
    ms2_peaks: bool,
    /// MS2 spectra whose arrays were actually decoded (test/telemetry hook).
    pub ms2_arrays_decoded: u64,
    /// Native ID -> spectrum_index of the MS1 scans seen so far (1.11 parent).
    ms1_ids: HashMap<String, u32>,
    last_ms1: Option<(u32, f64)>,
}

impl<R: Read> MzmlReader<R> {
    pub fn new(reader: R) -> Result<Self, MzmlError> {
        let mut xml = Reader::from_reader(BufReader::with_capacity(1 << 20, reader));
        xml.config_mut().check_end_names = true;
        Ok(MzmlReader {
            xml,
            buf: Vec::with_capacity(8192),
            next_spectrum_index: 0,
            warnings: 0,
            group_defs: HashMap::new(),
            collecting: None,
            in_binary: false,
            ms2_peaks: false,
            ms2_arrays_decoded: 0,
            ms1_ids: HashMap::new(),
            last_ms1: None,
        })
    }

    /// MS2 plan 1.11: decode MS2 binary arrays too. MS1-only reading stays
    /// as fast as before when this is not called (MS2 arrays stay undecoded).
    pub fn set_ms2_peaks(&mut self, on: bool) {
        self.ms2_peaks = on;
    }

    /// Bytes of input consumed so far (progress; the buffered reader may be up to
    /// 1 MB ahead of the last parsed event).
    pub fn bytes_consumed(&self) -> u64 {
        self.xml.buffer_position()
    }

    /// The next MS1 spectrum (pre-MS2-plan behaviour; filters out MS2 and higher).
    pub fn next_scan(&mut self) -> Result<Option<Scan>, MzmlError> {
        loop {
            match self.next_spectrum()? {
                None => return Ok(None),
                Some(s) if s.ms_level == 1 => return Ok(Some(s)),
                Some(_) => {}
            }
        }
    }

    /// The next spectrum of any level >= 1 (MS2 plan 1.11). MS2 arrays are
    /// decoded only after `set_ms2_peaks(true)`; MS3+ arrays never are.
    pub fn next_spectrum(&mut self) -> Result<Option<Scan>, MzmlError> {
        let mut buf = std::mem::take(&mut self.buf);
        let result = self.next_spectrum_buf(&mut buf);
        self.buf = buf;
        result
    }

    fn next_spectrum_buf(&mut self, buf: &mut Vec<u8>) -> Result<Option<Scan>, MzmlError> {
        let mut spectrum: Option<SpectrumState> = None;
        loop {
            // quick-xml appends each event's raw bytes to `buf` and does not clear
            // it (its examples clear at the end of the loop): not clearing here
            // would retain the whole document.
            buf.clear();
            let event = self.xml.read_event_into(buf).map_err(|e| MzmlError::Xml {
                message: format!("{e} (at byte {})", self.xml.buffer_position()),
            })?;
            match event {
                Event::Eof => {
                    if spectrum.is_some() || self.collecting.is_some() || self.in_binary {
                        return Err(MzmlError::UnexpectedEof);
                    }
                    return Ok(None);
                }
                Event::Start(e) => match e.name().into_inner() {
                    "spectrum" => {
                        let index = self.next_spectrum_index;
                        self.next_spectrum_index += 1;
                        let mut st = SpectrumState::new(index, self.ms2_peaks);
                        st.id = attr(&e, "id")?.unwrap_or_default();
                        spectrum = Some(st);
                    }
                    "binaryDataArray" => {
                        if let Some(cur) = &mut spectrum {
                            cur.array = Some(ArrayState::default());
                        }
                    }
                    "binary" => self.in_binary = true,
                    "referenceableParamGroup" => {
                        let id = attr(&e, "id")?.unwrap_or_default();
                        self.collecting = Some((id, Vec::new()));
                    }
                    "referenceableParamGroupRef" => {
                        let id = attr(&e, "ref")?.unwrap_or_default();
                        if let Some(params) = self.group_defs.get(&id).cloned() {
                            for p in params {
                                self.apply_param(
                                    &p.accession,
                                    p.value.as_deref(),
                                    p.unit.as_deref(),
                                    p.name.as_deref(),
                                    &mut spectrum,
                                )?;
                            }
                        }
                    }
                    "cvParam" => self.read_cv_param(&e, &mut spectrum)?,
                    "spectrumRef" => {
                        if let Some(cur) = &mut spectrum {
                            let id = attr(&e, "spectrumID")?.unwrap_or_default();
                            if !id.is_empty() {
                                cur.ms2.spectrum_ref = Some(id);
                            }
                        }
                    }
                    _ => {}
                },
                Event::Empty(e) => match e.name().into_inner() {
                    "cvParam" => self.read_cv_param(&e, &mut spectrum)?,
                    "spectrumRef" => {
                        if let Some(cur) = &mut spectrum {
                            let id = attr(&e, "spectrumID")?.unwrap_or_default();
                            if !id.is_empty() {
                                cur.ms2.spectrum_ref = Some(id);
                            }
                        }
                    }
                    "referenceableParamGroupRef" => {
                        let id = attr(&e, "ref")?.unwrap_or_default();
                        if let Some(params) = self.group_defs.get(&id).cloned() {
                            for p in params {
                                self.apply_param(
                                    &p.accession,
                                    p.value.as_deref(),
                                    p.unit.as_deref(),
                                    p.name.as_deref(),
                                    &mut spectrum,
                                )?;
                            }
                        }
                    }
                    _ => {}
                },
                Event::End(e) => match e.name().into_inner() {
                    "binary" => self.in_binary = false,
                    "binaryDataArray" => {
                        if let Some(cur) = &mut spectrum {
                            if let Some(arr) = cur.array.take() {
                                finish_array(cur, arr)?;
                            }
                        }
                    }
                    "referenceableParamGroup" => {
                        if let Some((id, params)) = self.collecting.take() {
                            self.group_defs.insert(id, params);
                        }
                    }
                    "spectrum" => {
                        if let Some(cur) = spectrum.take() {
                            if let Some(scan) = self.finish_spectrum(cur)? {
                                return Ok(Some(scan));
                            }
                        }
                    }
                    _ => {}
                },
                Event::Text(t) if self.in_binary => {
                    if let Some(cur) = &mut spectrum {
                        if cur.accumulating() {
                            if let Some(arr) = &mut cur.array {
                                arr.b64.push_str(&t);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn read_cv_param(
        &mut self,
        e: &quick_xml::events::BytesStart,
        spectrum: &mut Option<SpectrumState>,
    ) -> Result<(), MzmlError> {
        let accession = attr(e, "accession")?.unwrap_or_default();
        let value = attr(e, "value")?;
        let unit = attr(e, "unitAccession")?;
        let name = attr(e, "name")?;
        if let Some((_, params)) = &mut self.collecting {
            params.push(GroupParam {
                accession,
                value: value.clone(),
                unit: unit.clone(),
                name: name.clone(),
            });
            return Ok(());
        }
        self.apply_param(
            &accession,
            value.as_deref(),
            unit.as_deref(),
            name.as_deref(),
            spectrum,
        )
    }

    fn apply_param(
        &mut self,
        accession: &str,
        value: Option<&str>,
        unit: Option<&str>,
        name: Option<&str>,
        spectrum: &mut Option<SpectrumState>,
    ) -> Result<(), MzmlError> {
        let cur = match spectrum {
            Some(cur) => cur,
            None => return Ok(()), // param outside a spectrum: nothing to do
        };
        // MS2 plan 1.9: ion-mobility markers refuse the whole build (FAIMS
        // MS:1001581 is not one of them; it belongs to the MS1 type key).
        if matches!(accession, "MS:1002476" | "MS:1002815")
            || name.is_some_and(|n| n.to_lowercase().contains("ion mobility"))
        {
            cur.ion_mobility = true;
        }
        // Parameters inside a binaryDataArray update the open array.
        if let Some(arr) = &mut cur.array {
            match accession {
                "MS:1000514" => {
                    arr.kind = ArrayKind::Mz;
                    return Ok(());
                }
                "MS:1000515" => {
                    arr.kind = ArrayKind::Intensity;
                    return Ok(());
                }
                "MS:1002816" | "MS:1003006" | "MS:1003007" | "MS:1003008" | "MS:1002893" => {
                    cur.ion_mobility = true;
                    return Ok(());
                }
                "MS:1000523" => {
                    arr.bit64 = Some(true);
                    return Ok(());
                }
                "MS:1000521" => {
                    arr.bit64 = Some(false);
                    return Ok(());
                }
                "MS:1000574" => {
                    arr.compressed = Some(true);
                    return Ok(());
                }
                "MS:1000576" => {
                    arr.compressed = Some(false);
                    return Ok(());
                }
                "MS:1002312" | "MS:1002313" | "MS:1002314" | "MS:1002746" | "MS:1002747"
                | "MS:1002748" => {
                    let (kind, zlib) = numpress_from_accession(accession);
                    arr.numpress = Some(kind);
                    arr.numpress_zlib = zlib;
                    return Ok(());
                }
                _ => {
                    // an MS-Numpress term this reader does not know by accession
                    if let Some((kind, zlib)) = numpress_from_name(name) {
                        arr.numpress = Some(kind);
                        arr.numpress_zlib = zlib;
                        return Ok(());
                    }
                }
            }
        }
        match accession {
            "MS:1000511" => {
                let v = value.unwrap_or_default();
                cur.level = Some(v.trim().parse::<i64>().map_err(|_| MzmlError::BadMsLevel {
                    spectrum_index: cur.index,
                    value: v.to_string(),
                })?);
            }
            "MS:1000016" => {
                let v = value.unwrap_or_default();
                let num: f64 = v.trim().parse().map_err(|_| MzmlError::BadRt {
                    spectrum_index: cur.index,
                    value: v.to_string(),
                })?;
                // UO:0000010 = second; anything else (including absent) = minute, as
                // the C++ does (MzmlLoader.h:34: useSeconds defaults to false).
                cur.rt = Some(if unit == Some("UO:0000010") {
                    num
                } else {
                    num * 60.0
                });
            }
            "MS:1000127" if cur.mode == SpectrumMode::Unknown => {
                cur.mode = SpectrumMode::Centroid;
            }
            "MS:1000128" if cur.mode == SpectrumMode::Unknown => {
                cur.mode = SpectrumMode::Profile;
            }
            // MS1 type key parts (MS2 plan 1.8)
            "MS:1000130" => cur.polarity = Some(true),
            "MS:1000129" => cur.polarity = Some(false),
            "MS:1000582" => cur.sim = true,
            "MS:1000512" => cur.filter = value.map(|v| v.to_string()),
            "MS:1001581" => cur.faims = value.map(|v| v.to_string()),
            "MS:1000501" => cur.scan_lo = value.and_then(|v| v.trim().parse().ok()),
            "MS:1000500" => cur.scan_hi = value.and_then(|v| v.trim().parse().ok()),
            // MS2 precursor metadata (MS2 plan 1.11 / 1.5)
            "MS:1000827" => cur.ms2.iso_target = parse_num(value),
            "MS:1000828" => cur.ms2.iso_lo_off = parse_num(value),
            "MS:1000829" => cur.ms2.iso_hi_off = parse_num(value),
            "MS:1000744" => cur.ms2.sel_mz = parse_num(value),
            "MS:1000041" => {
                cur.ms2.sel_charge = value
                    .and_then(|v| v.trim().parse::<u32>().ok())
                    .filter(|c| *c > 0);
            }
            "MS:1000042" => cur.ms2.sel_intensity = parse_num(value),
            "MS:1000045" => cur.ms2.ce = parse_num(value),
            _ => {}
        }
        Ok(())
    }

    fn finish_spectrum(&mut self, cur: SpectrumState) -> Result<Option<Scan>, MzmlError> {
        if cur.ion_mobility {
            // MS2 plan 1.9: refuse the whole build, naming the reason.
            return Err(MzmlError::IonMobility);
        }
        let level = match cur.level {
            Some(l) if l >= 1 => l,
            _ => return Ok(None), // unknown or MS0: skip as before
        };
        let rt = match cur.rt {
            Some(r) => r,
            None => match self.last_ms1 {
                // An MS2/MS3 without its own scan time inherits the previous
                // MS1's (real exports always carry one; mzID has none at all).
                Some((_, r)) => r,
                None => {
                    return Err(MzmlError::MissingRt {
                        spectrum_index: cur.index,
                    })
                }
            },
        };
        let ms3plus = level >= 3;
        let type_key = cur.type_key();
        let scan_window = match (cur.scan_lo, cur.scan_hi) {
            (Some(lo), Some(hi)) => Some([lo, hi]),
            _ => None,
        };
        let bare = level == 2
            && cur.ms2.iso_target.is_none()
            && cur.ms2.sel_mz.is_none()
            && cur.ms2.ce.is_none()
            && cur.ms2.sel_charge.is_none()
            && cur.ms2.sel_intensity.is_none()
            && cur.ms2.spectrum_ref.is_none();
        let ms2 = if level == 2 && !bare {
            if self.ms2_peaks {
                self.ms2_arrays_decoded += 1;
            }
            let target = cur.ms2.iso_target;
            let (precursor_mz, is_target) = match cur.ms2.sel_mz {
                Some(m) => (m, false),
                None => (target.unwrap_or(f64::NAN), target.is_some()),
            };
            let iso_lo = match (target, cur.ms2.iso_lo_off) {
                (Some(t), Some(o)) => t - o,
                _ => f64::NAN,
            };
            let iso_hi = match (target, cur.ms2.iso_hi_off) {
                (Some(t), Some(o)) => t + o,
                _ => f64::NAN,
            };
            // 1.11: spectrumRef through the map of MS1 IDs seen so far, else the
            // last MS1 spectrum before it, else unknown.
            let parent_index = match &cur.ms2.spectrum_ref {
                Some(r) => self
                    .ms1_ids
                    .get(r)
                    .copied()
                    .or_else(|| self.last_ms1.map(|(i, _)| i))
                    .unwrap_or(u32::MAX),
                None => self.last_ms1.map(|(i, _)| i).unwrap_or(u32::MAX),
            };
            Some(Ms2Info {
                precursor_mz,
                iso_lo,
                iso_hi,
                precursor_is_target: is_target,
                parent_index,
                charge: cur.ms2.sel_charge.unwrap_or(0),
                collision_energy: cur.ms2.ce.unwrap_or(f64::NAN),
                precursor_intensity: cur.ms2.sel_intensity.unwrap_or(f64::NAN),
            })
        } else {
            None
        };
        let mut mz = if ms3plus {
            Vec::new()
        } else {
            cur.mz.unwrap_or_default()
        };
        let mut intensity = if ms3plus {
            Vec::new()
        } else {
            cur.intensity.unwrap_or_default()
        };
        if mz.len() != intensity.len() {
            return Err(MzmlError::LengthMismatch {
                spectrum_index: cur.index,
                mz_len: mz.len(),
                int_len: intensity.len(),
            });
        }
        // m/z must be ascending for the builder's binary searches; sort (and count a
        // warning) rather than fail, as planned in S2 step 4.
        if mz.windows(2).any(|w| w[1] < w[0]) {
            self.warnings += 1;
            let mut pairs: Vec<(f64, f32)> = mz.drain(..).zip(intensity.drain(..)).collect();
            pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
            mz = pairs.iter().map(|p| p.0).collect();
            intensity = pairs.iter().map(|p| p.1).collect();
        }
        if level == 1 {
            if !cur.id.is_empty() {
                self.ms1_ids.entry(cur.id.clone()).or_insert(cur.index);
            }
            self.last_ms1 = Some((cur.index, rt));
        }
        Ok(Some(Scan {
            spectrum_index: cur.index,
            rt_seconds: rt,
            mode: cur.mode,
            mz,
            intensity,
            ms_level: level as u8,
            native_id: cur.id,
            type_key,
            scan_window,
            ms2,
            mobility: None,
        }))
    }
}

fn parse_num(value: Option<&str>) -> Option<f64> {
    value.and_then(|v| v.trim().parse().ok())
}

fn attr(e: &quick_xml::events::BytesStart<'_>, key: &str) -> Result<Option<String>, MzmlError> {
    let found = e.try_get_attribute(key).map_err(|e| MzmlError::Xml {
        message: e.to_string(),
    })?;
    Ok(found.map(|a| a.value.into_owned()))
}

fn finish_array(cur: &mut SpectrumState, arr: ArrayState) -> Result<(), MzmlError> {
    let wanted = match cur.level {
        None => true,
        Some(1) => true,
        Some(2) => cur.ms2_peaks,
        Some(_) => false,
    };
    if !wanted {
        return Ok(()); // skipped spectrum: never decoded
    }
    if arr.kind == ArrayKind::Other {
        return Ok(());
    }
    let already = match arr.kind {
        ArrayKind::Mz => cur.mz.is_some(),
        ArrayKind::Intensity => cur.intensity.is_some(),
        ArrayKind::Other => true,
    };
    if already {
        return Ok(()); // duplicate array of the same kind: first one wins
    }
    let cleaned: String = arr
        .b64
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let raw = base64::engine::general_purpose::STANDARD
        .decode(&cleaned)
        .map_err(|e| MzmlError::Base64 {
            spectrum_index: cur.index,
            message: e.to_string(),
        })?;
    // Defaults when the params are absent follow the C++ (MzmlLoader.h:31-34).
    let bytes = if arr.compressed == Some(true) || arr.numpress_zlib {
        let mut out = Vec::new();
        let mut dec = ZlibDecoder::new(&raw[..]);
        dec.read_to_end(&mut out).map_err(|e| MzmlError::Inflate {
            spectrum_index: cur.index,
            message: e.to_string(),
        })?;
        out
    } else {
        raw
    };
    if let Some(kind) = arr.numpress {
        let vals = decode_numpress(kind, &bytes).map_err(|message| MzmlError::Numpress {
            spectrum_index: cur.index,
            message,
        })?;
        match arr.kind {
            ArrayKind::Mz => cur.mz = Some(vals),
            ArrayKind::Intensity => {
                cur.intensity = Some(vals.into_iter().map(|x| x as f32).collect())
            }
            ArrayKind::Other => {}
        }
        return Ok(());
    }
    if arr.bit64 == Some(true) {
        let (chunks, rest) = bytes.as_chunks::<8>();
        if !rest.is_empty() {
            return Err(MzmlError::MalformedArray {
                spectrum_index: cur.index,
                bytes: bytes.len(),
                width: 64,
            });
        }
        let vals: Vec<f64> = chunks
            .iter()
            .map(|c| {
                let mut a = [0u8; 8];
                a.copy_from_slice(c);
                f64::from_le_bytes(a)
            })
            .collect();
        match arr.kind {
            ArrayKind::Mz => cur.mz = Some(vals),
            ArrayKind::Intensity => {
                cur.intensity = Some(vals.into_iter().map(|x| x as f32).collect())
            }
            ArrayKind::Other => {}
        }
    } else {
        let (chunks, rest) = bytes.as_chunks::<4>();
        if !rest.is_empty() {
            return Err(MzmlError::MalformedArray {
                spectrum_index: cur.index,
                bytes: bytes.len(),
                width: 32,
            });
        }
        let vals: Vec<f32> = chunks
            .iter()
            .map(|c| {
                let mut a = [0u8; 4];
                a.copy_from_slice(c);
                f32::from_le_bytes(a)
            })
            .collect();
        match arr.kind {
            // A 32-bit source array is widened to f64 (B3); every f32 is exact in f64.
            ArrayKind::Mz => cur.mz = Some(vals.into_iter().map(f64::from).collect()),
            ArrayKind::Intensity => cur.intensity = Some(vals),
            ArrayKind::Other => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
