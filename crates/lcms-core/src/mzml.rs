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

#[derive(Debug, Error)]
pub enum MzmlError {
    #[error("I/O error reading mzML: {0}")]
    Io(#[from] std::io::Error),
    #[error("mzML XML error: {message}")]
    Xml { message: String },
    #[error("mzML ended unexpectedly while inside a spectrum")]
    UnexpectedEof,
    #[error("spectrum {spectrum_index}: unsupported MS-Numpress compression")]
    Numpress { spectrum_index: u32 },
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
    numpress: bool,
    b64: String,
}

impl Default for ArrayState {
    fn default() -> Self {
        ArrayState {
            kind: ArrayKind::Other,
            bit64: None,
            compressed: None,
            numpress: false,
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
    /// Some while reading a <referenceableParamGroup> definition.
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
                    arr.numpress = true;
                    return Ok(());
                }
                _ => {}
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
    if arr.numpress {
        return Err(MzmlError::Numpress {
            spectrum_index: cur.index,
        });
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
    let bytes = if arr.compressed == Some(true) {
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

// --- Tests ---------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;

    const MZ: &str = "MS:1000514";
    const INT: &str = "MS:1000515";
    const F64: &str = "MS:1000523";
    const F32: &str = "MS:1000521";
    const ZLIB: &str = "MS:1000574";
    const NONE: &str = "MS:1000576";

    fn f64_bytes(v: &[f64]) -> Vec<u8> {
        v.iter().flat_map(|x| x.to_le_bytes()).collect()
    }

    fn f32_bytes(v: &[f32]) -> Vec<u8> {
        v.iter().flat_map(|x| x.to_le_bytes()).collect()
    }

    /// Intensity values stored in a 64-bit array (a 64-bit source array is narrowed).
    fn i64_bytes(v: &[f32]) -> Vec<u8> {
        f64_bytes(&v.iter().map(|&x| x as f64).collect::<Vec<f64>>())
    }

    fn zlib_bytes(v: &[u8]) -> Vec<u8> {
        let mut e = ZlibEncoder::new(Vec::new(), Compression::new(4));
        e.write_all(v).expect("in-memory");
        e.finish().expect("in-memory")
    }

    fn b64(v: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(v)
    }

    fn array(kind: &str, width: &str, comp: &str, data: &[u8]) -> String {
        format!(
            "<binaryDataArray><cvParam accession=\"{kind}\"/>\
             <cvParam accession=\"{width}\"/><cvParam accession=\"{comp}\"/>\
             <binary>{}</binary></binaryDataArray>",
            b64(data)
        )
    }

    /// Wraps spectra in an indexed mzML document (tests the index wrapper handling).
    fn doc(spectra: &str, extra_run_content: &str) -> String {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<indexedmzML xmlns="http://psi.hupo.org/ms/mzml"><mzML>
<run>
{extra_run_content}
<spectrumList count="9" spectrumRef="true">
{spectra}
</spectrumList>
<indexList count="1"><index id="spectrum" name="Spectrum ID"><offset ref="index">100</offset></index></indexList>
</run>
</mzML></indexedmzML>"#
        )
    }

    fn spectrum(level: &str, mode: &str, rt: &str, unit: Option<&str>, arrays: &str) -> String {
        let unit_attr = match unit {
            Some(u) => format!(" unitAccession=\"{u}\""),
            None => String::new(),
        };
        format!(
            r#"<spectrum index="x" id="S">
<cvParam accession="MS:1000511" name="ms level" value="{level}"/>
<cvParam accession="{mode}" name="spectrum"/>
<scanList count="1"><scan><cvParam accession="MS:1000016" name="scan start time" value="{rt}"{unit_attr}/></scan></scanList>
<binaryDataArrayList count="2">{arrays}</binaryDataArrayList>
</spectrum>"#
        )
    }

    fn reader_of(xml: &str) -> MzmlReader<&[u8]> {
        MzmlReader::new(xml.as_bytes()).unwrap()
    }

    #[test]
    fn profile_64bit_zlib() {
        let mz = [100.25, 200.5, 1000.75];
        let int = [1.5f32, 2.25, 3.0];
        let xml = doc(
            &spectrum(
                "1",
                "MS:1000128",
                "1.5",
                Some("UO:0000031"),
                &(array(MZ, F64, ZLIB, &zlib_bytes(&f64_bytes(&mz)))
                    + &array(INT, F64, ZLIB, &zlib_bytes(&i64_bytes(&int)))),
            ),
            "",
        );
        let mut r = reader_of(&xml);
        let scan = r.next_scan().unwrap().unwrap();
        assert_eq!(scan.spectrum_index, 0);
        assert_eq!(scan.rt_seconds, 90.0); // 1.5 minutes
        assert_eq!(scan.mode, SpectrumMode::Profile);
        assert_eq!(scan.mz, mz);
        assert_eq!(scan.intensity, int);
        assert!(r.next_scan().unwrap().is_none());
        assert!(r.bytes_consumed() > 0);
    }

    #[test]
    fn centroid_32bit_uncompressed_plain_doc() {
        // Plain (non-indexed) mzML: no indexedmzML wrapper, no indexList.
        let mz32 = [50.0f32, 60.5, 70.25];
        let xml = format!(
            r#"<?xml version="1.0"?>
<mzML><run><spectrumList count="1">
{}
</spectrumList></run></mzML>"#,
            spectrum(
                "1",
                "MS:1000127",
                "2",
                Some("UO:0000010"),
                &(array(MZ, F32, NONE, &f32_bytes(&mz32))
                    + &array(INT, F32, NONE, &f32_bytes(&[7.0f32, 8.0, 9.0]))),
            )
        );
        let mut r = reader_of(&xml);
        let scan = r.next_scan().unwrap().unwrap();
        assert_eq!(scan.rt_seconds, 2.0); // seconds unit honoured
        assert_eq!(scan.mode, SpectrumMode::Centroid);
        assert_eq!(
            scan.mz,
            mz32.iter().map(|&x| x as f64).collect::<Vec<f64>>()
        );
        assert_eq!(scan.intensity, [7.0, 8.0, 9.0]);
    }

    #[test]
    fn ms2_is_skipped_without_decoding() {
        // The MS2 spectrum's binary is garbage: any decode attempt would fail.
        let good = spectrum(
            "1",
            "MS:1000128",
            "1",
            Some("UO:0000031"),
            &(array(MZ, F64, NONE, &f64_bytes(&[1.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[2.0]))),
        );
        let ms2 = r#"<spectrum index="y" id="S2">
<cvParam accession="MS:1000511" value="2"/>
<binaryDataArrayList count="2"><binaryDataArray>
<cvParam accession="MS:1000514"/><cvParam accession="MS:1000523"/><cvParam accession="MS:1000574"/>
<binary>###not-valid-base64###</binary></binaryDataArray></binaryDataArrayList>
</spectrum>"#;
        let third = spectrum(
            "1",
            "MS:1000128",
            "2",
            Some("UO:0000031"),
            &(array(MZ, F64, NONE, &f64_bytes(&[3.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[4.0]))),
        );
        let xml = doc(&format!("{good}{ms2}{third}"), "");
        let mut r = reader_of(&xml);
        let s1 = r.next_scan().unwrap().unwrap();
        let s2 = r.next_scan().unwrap().unwrap();
        assert_eq!((s1.spectrum_index, s2.spectrum_index), (0, 2)); // list positions
        assert_eq!(s2.rt_seconds, 120.0);
        assert!(r.next_scan().unwrap().is_none());
    }

    #[test]
    fn time_units_minutes_default_and_seconds() {
        let a = spectrum(
            "1",
            "MS:1000128",
            "10",
            Some("UO:0000031"),
            &(array(MZ, F64, NONE, &f64_bytes(&[1.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
        );
        let b = spectrum(
            "1",
            "MS:1000128",
            "30",
            Some("UO:0000010"),
            &(array(MZ, F64, NONE, &f64_bytes(&[1.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
        );
        let c = spectrum(
            "1",
            "MS:1000128",
            "5",
            None, // no unit => minutes (C++ default)
            &(array(MZ, F64, NONE, &f64_bytes(&[1.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
        );
        let xml = doc(&format!("{a}{b}{c}"), "");
        let mut r = reader_of(&xml);
        assert_eq!(r.next_scan().unwrap().unwrap().rt_seconds, 600.0);
        assert_eq!(r.next_scan().unwrap().unwrap().rt_seconds, 30.0);
        assert_eq!(r.next_scan().unwrap().unwrap().rt_seconds, 300.0);
    }

    #[test]
    fn referenceable_param_groups() {
        // ms level + mode + rt come from a group; array properties come from a group.
        let groups = r#"<paramGroupList count="2">
<referenceableParamGroup id="ms1">
<cvParam accession="MS:1000511" value="1"/>
<cvParam accession="MS:1000128"/>
</referenceableParamGroup>
<referenceableParamGroup id="arr64zlib">
<cvParam accession="MS:1000523"/>
<cvParam accession="MS:1000574"/>
</referenceableParamGroup>
</paramGroupList>"#;
        let sp = format!(
            r#"<spectrum index="0" id="S">
<referenceableParamGroupRef ref="ms1"/>
<scanList count="1"><scan><cvParam accession="MS:1000016" value="3" unitAccession="UO:0000031"/></scan></scanList>
<binaryDataArrayList count="2">
<binaryDataArray><cvParam accession="MS:1000514"/><referenceableParamGroupRef ref="arr64zlib"/><binary>{}</binary></binaryDataArray>
<binaryDataArray><cvParam accession="MS:1000515"/><referenceableParamGroupRef ref="arr64zlib"/><binary>{}</binary></binaryDataArray>
</binaryDataArrayList></spectrum>"#,
            b64(&zlib_bytes(&f64_bytes(&[9.5, 10.5]))),
            b64(&zlib_bytes(&i64_bytes(&[1.0, 2.0]))),
        );
        let xml = doc(&sp, groups);
        let mut r = reader_of(&xml);
        let scan = r.next_scan().unwrap().unwrap();
        assert_eq!(scan.rt_seconds, 180.0);
        assert_eq!(scan.mode, SpectrumMode::Profile);
        assert_eq!(scan.mz, [9.5, 10.5]);
        assert_eq!(scan.intensity, [1.0, 2.0]);
    }

    #[test]
    fn numpress_is_an_error() {
        let sp = spectrum(
            "1",
            "MS:1000127",
            "1",
            Some("UO:0000031"),
            &(format!(
                "<binaryDataArray><cvParam accession=\"{MZ}\"/><cvParam accession=\"MS:1002313\"/><binary>{}</binary></binaryDataArray>",
                b64(&[1u8, 2, 3, 4])
            ) + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
        );
        let xml = doc(&sp, "");
        let mut r = reader_of(&xml);
        let err = r.next_scan().unwrap_err();
        assert!(matches!(err, MzmlError::Numpress { spectrum_index: 0 }));
        assert!(err.to_string().contains("MS-Numpress"));
    }

    #[test]
    fn length_mismatch_names_the_spectrum() {
        let sp = spectrum(
            "1",
            "MS:1000127",
            "1",
            Some("UO:0000031"),
            &(array(MZ, F64, NONE, &f64_bytes(&[1.0, 2.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
        );
        let xml = doc(&sp, "");
        let mut r = reader_of(&xml);
        let err = r.next_scan().unwrap_err();
        assert!(matches!(
            err,
            MzmlError::LengthMismatch {
                spectrum_index: 0,
                mz_len: 2,
                int_len: 1
            }
        ));
    }

    #[test]
    fn empty_ms1_spectrum_is_yielded() {
        let sp = spectrum(
            "1",
            "MS:1000127",
            "1",
            Some("UO:0000031"),
            &(format!(
                "<binaryDataArray><cvParam accession=\"{MZ}\"/><cvParam accession=\"{F64}\"/>\
                 <cvParam accession=\"{NONE}\"/><binary></binary></binaryDataArray>",
            ) + &format!(
                "<binaryDataArray><cvParam accession=\"{INT}\"/><cvParam accession=\"{F64}\"/>\
                 <cvParam accession=\"{NONE}\"/><binary/></binaryDataArray>",
            )),
        );
        let xml = doc(&sp, "");
        let mut r = reader_of(&xml);
        let scan = r.next_scan().unwrap().unwrap();
        assert!(scan.mz.is_empty() && scan.intensity.is_empty());
    }

    #[test]
    fn unsorted_mz_is_sorted_with_warning() {
        let sp = spectrum(
            "1",
            "MS:1000127",
            "1",
            Some("UO:0000031"),
            &(array(MZ, F64, NONE, &f64_bytes(&[300.0, 100.0, 200.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[3.0, 1.0, 2.0]))),
        );
        let xml = doc(&sp, "");
        let mut r = reader_of(&xml);
        let scan = r.next_scan().unwrap().unwrap();
        assert_eq!(scan.mz, [100.0, 200.0, 300.0]);
        assert_eq!(scan.intensity, [1.0, 2.0, 3.0]);
        assert_eq!(r.warnings, 1);
    }

    #[test]
    fn missing_scan_start_time_is_an_error() {
        let sp = r#"<spectrum index="0" id="S">
<cvParam accession="MS:1000511" value="1"/>
<binaryDataArrayList count="2">{a}{b}</binaryDataArrayList>
</spectrum>"#
            .replace("{a}", &array(MZ, F64, NONE, &f64_bytes(&[1.0])).to_string())
            .replace(
                "{b}",
                &array(INT, F64, NONE, &i64_bytes(&[1.0])).to_string(),
            );
        let xml = doc(&sp, "");
        let mut r = reader_of(&xml);
        assert!(matches!(
            r.next_scan().unwrap_err(),
            MzmlError::MissingRt { spectrum_index: 0 }
        ));
    }

    #[test]
    fn truncated_document_errors_not_hangs() {
        let full = doc(
            &spectrum(
                "1",
                "MS:1000128",
                "1",
                Some("UO:0000031"),
                &(array(MZ, F64, NONE, &f64_bytes(&[1.0]))
                    + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
            ),
            "",
        );
        // Cut inside the base64 payload of the (only) spectrum.
        let p = full.find("<binary>").unwrap() + 10;
        let mut r = reader_of(&full[..p]);
        assert!(r.next_scan().is_err(), "cut in payload did not error");
        // Cut in the middle of a start tag.
        let q = full.find("scanList").unwrap() + 3;
        let mut r = reader_of(&full[..q]);
        assert!(r.next_scan().is_err(), "cut in tag did not error");
    }

    #[test]
    fn malformed_float_array_is_an_error() {
        let sp = spectrum(
            "1",
            "MS:1000127",
            "1",
            Some("UO:0000031"),
            &(array(MZ, F32, NONE, &[1u8, 2, 3, 4, 5]) + &array(INT, F32, NONE, &[6u8, 7, 8, 9])),
        );
        let xml = doc(&sp, "");
        let mut r = reader_of(&xml);
        assert!(matches!(
            r.next_scan().unwrap_err(),
            MzmlError::MalformedArray {
                spectrum_index: 0,
                bytes: 5,
                width: 32
            }
        ));
    }

    // --- C3: MS2, native IDs, type keys, ion mobility (synthetic files) -------

    fn synth_doc(preset: crate::synth::SynthParams) -> Vec<u8> {
        let mut bytes = Vec::new();
        crate::synth::write_mzml(
            &crate::synth::generate(&preset),
            &mut bytes,
            &crate::synth::WriteOptions::default(),
        )
        .unwrap();
        bytes
    }

    #[test]
    fn ms2_dda_metadata_round_trips() {
        let mut p = crate::synth::presets::small_dda();
        p.n_scans = 3;
        let d = synth_doc(p);
        let mut r = MzmlReader::new(&d[..]).unwrap();
        r.set_ms2_peaks(true);
        let mut ms1 = 0u32;
        let mut ms2 = 0usize;
        while let Some(s) = r.next_spectrum().unwrap() {
            assert!(!s.native_id.is_empty());
            if s.ms_level == 1 {
                ms1 += 1;
                assert!(s.ms2.is_none());
                continue;
            }
            assert_eq!(s.ms_level, 2);
            ms2 += 1;
            let m = s.ms2.unwrap();
            assert!(m.precursor_mz.is_finite());
            assert!(!m.precursor_is_target);
            assert!((m.iso_lo - (m.precursor_mz - 1.0)).abs() < 1e-9);
            assert!((m.iso_hi - (m.precursor_mz + 1.0)).abs() < 1e-9);
            assert_eq!(m.charge, 2);
            // spectrumRef points at the preceding MS1 scan (index 0-based in the
            // full spectrum list: scan 1 -> 0, scans 2-6 -> 1, etc.)
            // spectrum list: MS1 at 0, MS2 at 1..5, MS1 at 6, ... (groups of 6)
            let expect_parent = 6 * (ms1 - 1);
            assert_eq!(m.parent_index, expect_parent, "ms2 #{ms2}");
            assert_eq!(m.collision_energy, 30.0);
            assert!(!s.mz.is_empty());
            assert_eq!(s.mz.len(), s.intensity.len());
        }
        assert_eq!((ms1, ms2), (3, 15));
        assert_eq!(r.ms2_arrays_decoded, 15);
    }

    #[test]
    fn native_ids_are_the_written_ones() {
        let mut p = crate::synth::presets::small_dda();
        p.n_scans = 2;
        let d = synth_doc(p);
        let mut r = MzmlReader::new(&d[..]).unwrap();
        let mut n = 0u32;
        while let Some(s) = r.next_spectrum().unwrap() {
            n += 1;
            assert_eq!(
                s.native_id,
                format!("controllerType=0 controllerNumber=1 scan={n}")
            );
        }
        assert_eq!(n, 12); // 2 MS1 + 10 MS2
    }

    #[test]
    fn ms2_dia_windows_and_no_selected_ion() {
        let mut p = crate::synth::presets::small_dia();
        p.n_scans = 2;
        let d = synth_doc(p);
        let mut r = MzmlReader::new(&d[..]).unwrap();
        r.set_ms2_peaks(true);
        let mut j = 0usize;
        let mut ms2 = 0usize;
        while let Some(s) = r.next_spectrum().unwrap() {
            if s.ms_level != 2 {
                continue;
            }
            ms2 += 1;
            let m = s.ms2.unwrap();
            let wlo = 400.0 + 20.0 * j as f64;
            assert!((m.iso_lo - wlo).abs() < 1e-9, "lo {} vs {wlo}", m.iso_lo);
            assert!((m.iso_hi - (wlo + 20.0)).abs() < 1e-9);
            assert!((m.precursor_mz - (wlo + 10.0)).abs() < 1e-9);
            assert!(m.precursor_is_target); // target + offsets, no selected ion
            assert_eq!(m.charge, 0);
            assert!(m.collision_energy.is_nan());
            assert!(!s.mz.is_empty());
            j = (j + 1) % 20;
        }
        assert_eq!(ms2, 40);
    }

    #[test]
    fn mixed_polarity_type_keys() {
        let mut p = crate::synth::presets::small_mixed();
        p.n_scans = 4;
        let d = synth_doc(p);
        let mut r = MzmlReader::new(&d[..]).unwrap();
        for i in 0..4 {
            let s = r.next_spectrum().unwrap().unwrap();
            assert_eq!(s.type_key, if i % 2 == 0 { "+" } else { "-" });
        }
        assert!(r.next_spectrum().unwrap().is_none());
    }

    #[test]
    fn ion_mobility_is_refused_with_the_plan_message() {
        let doc = synth_doc(crate::synth::presets::small_im());
        let mut r = MzmlReader::new(&doc[..]).unwrap();
        let e = r.next_scan().unwrap_err();
        assert_eq!(
            e.to_string(),
            "this file has ion-mobility data (for example timsTOF PASEF), which cannot be converted yet"
        );
        assert!(matches!(e, MzmlError::IonMobility));
    }

    #[test]
    fn ion_mobility_name_or_array_type_is_refused() {
        let sp = r#"<spectrum index="0" id="S0">
<cvParam accession="MS:1000511" value="1"/>
<scanList count="1"><scan><cvParam accession="MS:1000016" value="1" unitAccession="UO:0000031"/>
<cvParam accession="MS:9999999" name="Some Ion Mobility thing" value="1"/></scan></scanList>
<binaryDataArrayList count="2">{a}{b}</binaryDataArrayList></spectrum>"#
            .replace("{a}", &array(MZ, F64, NONE, &f64_bytes(&[1.0])))
            .replace("{b}", &array(INT, F64, NONE, &i64_bytes(&[1.0])));
        let xml = doc(&sp, "");
        let mut r = reader_of(&xml);
        assert!(matches!(r.next_scan().unwrap_err(), MzmlError::IonMobility));
        // an ion-mobility binary array type on an otherwise plain spectrum
        let sp2 = r#"<spectrum index="0" id="S0">
<cvParam accession="MS:1000511" value="1"/>
<scanList count="1"><scan><cvParam accession="MS:1000016" value="1" unitAccession="UO:0000031"/></scan></scanList>
<binaryDataArrayList count="1"><binaryDataArray>
<cvParam accession="MS:1002816"/><cvParam accession="MS:1000523"/><cvParam accession="MS:1000576"/>
<binary>{b64_empty}</binary></binaryDataArray></binaryDataArrayList></spectrum>"#
            .replace("{b64_empty}", "");
        let xml2 = doc(&sp2, "");
        let mut r = reader_of(&xml2);
        assert!(matches!(r.next_scan().unwrap_err(), MzmlError::IonMobility));
    }

    #[test]
    fn ms2_arrays_undecoded_when_peaks_off() {
        let mut p = crate::synth::presets::small_dda();
        p.n_scans = 4;
        let d = synth_doc(p);
        // default (peaks off): MS2 spectra are still yielded, arrays not decoded
        let mut r = MzmlReader::new(&d[..]).unwrap();
        let mut ms2 = 0;
        while let Some(s) = r.next_spectrum().unwrap() {
            if s.ms_level == 2 {
                ms2 += 1;
                assert!(s.mz.is_empty() && s.intensity.is_empty());
                assert!(s.ms2.is_some());
            }
        }
        assert_eq!(ms2, 20);
        assert_eq!(r.ms2_arrays_decoded, 0);
    }

    #[test]
    fn ms3_plus_is_returned_without_arrays() {
        let sp_ms1 = spectrum(
            "1",
            "MS:1000128",
            "1",
            Some("UO:0000031"),
            &(array(MZ, F64, NONE, &f64_bytes(&[1.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
        );
        // The MS3 arrays contain garbage: any decode attempt would fail.
        let sp_ms3 = r#"<spectrum index="1" id="S3">
<cvParam accession="MS:1000511" value="3"/>
<scanList count="1"><scan><cvParam accession="MS:1000016" value="2" unitAccession="UO:0000031"/></scan></scanList>
<binaryDataArrayList count="2"><binaryDataArray>
<cvParam accession="MS:1000514"/><cvParam accession="MS:1000523"/><cvParam accession="MS:1000574"/>
<binary>###not-base64###</binary></binaryDataArray></binaryDataArrayList></spectrum>"#;
        let xml = doc(&format!("{sp_ms1}{sp_ms3}"), "");
        let mut r = reader_of(&xml);
        r.set_ms2_peaks(true);
        let a = r.next_spectrum().unwrap().unwrap();
        assert_eq!(a.ms_level, 1);
        let b = r.next_spectrum().unwrap().unwrap();
        assert_eq!(b.ms_level, 3);
        assert!(b.mz.is_empty() && b.ms2.is_none());
        assert_eq!(r.ms2_arrays_decoded, 0);
        // next_scan still yields MS1 only
        assert_eq!(b.spectrum_index, 1);
        assert!(r.next_scan().unwrap().is_none());
    }

    #[test]
    fn ms2_without_rt_inherits_the_previous_ms1() {
        let sp_ms1 = spectrum(
            "1",
            "MS:1000128",
            "5",
            Some("UO:0000031"),
            &(array(MZ, F64, NONE, &f64_bytes(&[1.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
        );
        let sp_ms2 = r#"<spectrum index="1" id="S2">
<cvParam accession="MS:1000511" value="2"/>
<precursorList count="1"><precursor>
<isolationWindow>
<cvParam accession="MS:1000827" value="500.0"/>
<cvParam accession="MS:1000828" value="1.0"/>
</isolationWindow></precursor></precursorList>
<binaryDataArrayList count="0"/></spectrum>"#;
        let xml = doc(&format!("{sp_ms1}{sp_ms2}"), "");
        let mut r = reader_of(&xml);
        r.next_scan().unwrap().unwrap();
        let s = r.next_spectrum().unwrap().unwrap();
        assert_eq!(s.ms_level, 2);
        assert_eq!(s.rt_seconds, 300.0);
        assert_eq!(s.ms2.unwrap().parent_index, 0);

        // C4 decision: an MS2 with no precursor information at all is "bare"
        // and gets no ms2 struct, so the builder does not index it.
        let sp_bare = r#"<spectrum index="2" id="S3">
<cvParam accession="MS:1000511" value="2"/>
<binaryDataArrayList count="0"/></spectrum>"#;
        let xml = doc(&format!("{sp_ms1}{sp_bare}"), "");
        let mut r = reader_of(&xml);
        r.next_scan().unwrap().unwrap();
        let s = r.next_spectrum().unwrap().unwrap();
        assert_eq!(s.ms_level, 2);
        assert!(s.ms2.is_none());
    }

    #[test]
    fn ms2_only_file_yields_nothing() {
        let sp = spectrum(
            "2",
            "MS:1000127",
            "1",
            Some("UO:0000031"),
            &(array(MZ, F64, NONE, &f64_bytes(&[1.0]))
                + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
        );
        let xml = doc(&sp, "");
        let mut r = reader_of(&xml);
        assert!(r.next_scan().unwrap().is_none());
    }
}
