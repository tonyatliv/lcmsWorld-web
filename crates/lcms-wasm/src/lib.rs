// lcms-wasm: wasm-bindgen wrapper around the lcms-core builder (stage S13).
// JS supplies the mzML bytes (`read(offset, len) -> Uint8Array`) and receives the
// .lcms bytes (`write(offset, bytes)`); offsets cross the boundary as f64 so the
// pipeline handles inputs and outputs beyond 4 GB.

use js_sys::{Date, Float64Array, Function, Uint8Array};
use std::io::Read;

use lcms_core::builder::{self, BuildError, BuilderOptions, ScanSource, Sink};
use lcms_core::mzml::MzmlSource;
use lcms_core::scanstream::ScanStreamReader;
use wasm_bindgen::{prelude::*, JsCast};

#[derive(serde::Deserialize)]
#[serde(default)]
struct BuildOpts {
    source_name: String,
    min_intensity: Option<f64>,
    strip_max_points: Option<usize>,
    strip_max_scans: Option<usize>,
    leaf_max_points: Option<usize>,
    max_depth: Option<u16>,
    grid_w: Option<u16>,
    grid_h: Option<u16>,
    root_fanout: Option<usize>,
    root_max: Option<usize>,
    /// PLAN_COMPRESS 1.5: keep exact intensities (default false = log16)
    #[serde(default)]
    lossless: Option<bool>,
    /// input plugin hook: "mzml" (default) or "scanstream" (LCMSSCAN v1/v2 bytes)
    input: Option<String>,
    /// scanstream input: `input_len` is unknown (JS passes Infinity), so the
    /// dropped file's size comes in as `source_size` for `source_size_bytes`
    source_size: Option<f64>,
}

impl Default for BuildOpts {
    fn default() -> Self {
        BuildOpts {
            source_name: "input.mzML".to_string(),
            min_intensity: None,
            strip_max_points: None,
            strip_max_scans: None,
            leaf_max_points: None,
            max_depth: None,
            grid_w: None,
            grid_h: None,
            root_fanout: None,
            root_max: None,
            lossless: None,
            input: None,
            source_size: None,
        }
    }
}

struct ReadAdapter {
    read: Function,
    offset: f64,
    total: f64,
}

impl Read for ReadAdapter {
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, std::io::Error> {
        let want = buf.len() as f64;
        let remaining = self.total - self.offset;
        if remaining <= 0.0 {
            return Ok(0);
        }
        let n = if want < remaining { want } else { remaining };
        let got = self
            .read
            .call2(&JsValue::NULL, &self.offset.into(), &n.into())
            .map_err(js_io)?;
        if !got.is_object() {
            return Ok(0);
        }
        let arr = Uint8Array::unchecked_from_js(got);
        let v = arr.to_vec();
        let copied = v.len().min(buf.len());
        buf[..copied].copy_from_slice(&v[..copied]);
        if copied == 0 {
            return Ok(0);
        }
        self.offset += copied as f64;
        Ok(copied)
    }
}

struct JsSink {
    write: Function,
    truncate: Function,
}

impl Sink for JsSink {
    fn write_at(&mut self, offset: u64, data: &[u8]) -> Result<(), BuildError> {
        let arr = Uint8Array::from(data);
        self.write
            .call2(&JsValue::NULL, &(offset as f64).into(), &arr.into())
            .map_err(|e| BuildError::Io(js_text(&e)))?;
        Ok(())
    }

    fn truncate(&mut self, len: u64) -> Result<(), BuildError> {
        self.truncate
            .call1(&JsValue::NULL, &(len as f64).into())
            .map_err(|e| BuildError::Io(js_text(&e)))?;
        Ok(())
    }
}

fn js_io(e: JsValue) -> std::io::Error {
    let text = js_text(&e);
    // NOT ErrorKind::Interrupted: the XML parser retries those forever (S13).
    std::io::Error::other(text)
}

fn js_text(v: &JsValue) -> String {
    if let Some(s) = v.as_string() {
        return s;
    }
    if let Ok(err) = v.clone().dyn_into::<js_sys::Error>() {
        return format!("{}: {}", err.name(), err.message());
    }
    js_sys::JSON::stringify(v)
        .map(String::from)
        .unwrap_or_else(|_| "error".into())
}

/// The input plugin hook: the same `read(offset, len)` callback carries either
/// mzML bytes or LCMSSCAN v1/v2 stream bytes, depending on `input`. Boxed so
/// `WasmBuild` holds one session type for both.
fn make_source(
    scanstream: bool,
    read: &Function,
    input_len: f64,
) -> Result<Box<dyn ScanSource>, JsValue> {
    let adapter = ReadAdapter {
        read: read.clone(),
        offset: 0.0,
        total: input_len,
    };
    if scanstream {
        let reader = ScanStreamReader::new(adapter)
            .map_err(|e| JsError::new(&format!("scan stream header: {e}")))?;
        Ok(Box::new(reader))
    } else {
        let reader =
            MzmlSource::new(adapter).map_err(|e| JsError::new(&format!("mzML header: {e}")))?;
        Ok(Box::new(reader))
    }
}

/// Build a .lcms entirely in wasm. `read(offset, len) -> Uint8Array | undefined`,
/// `write(offset, bytes)`, `progress(bytes, scans, mbytes_per_s)`. Returns the
/// build summary as JSON. Cancel by throwing "cancelled" from read/write.
#[wasm_bindgen]
pub fn build(
    read: &Function,
    input_len: f64,
    write: &Function,
    progress: &Function,
    options_json: &str,
) -> Result<String, JsValue> {
    let (options, scanstream) = options_from_json(options_json, input_len)?;

    let source = make_source(scanstream, read, input_len)?;
    let sink = JsSink {
        write: write.clone(),
        // one-shot path: nothing is ever written past file_length
        truncate: write.clone(),
    };

    let started = Date::now();
    let mut last_emit = 0.0f64;
    let mut progress_err: Option<String> = None;
    let result = builder::build(source, sink, &options, &mut |bytes, scans| {
        if progress_err.is_some() {
            return;
        }
        let now = Date::now();
        if now - last_emit < 200.0 {
            return; // at most 5 progress callbacks per second (S13 step 2)
        }
        last_emit = now;
        let secs = (now - started) / 1000.0;
        let mbps = if secs > 0.0 {
            bytes as f64 / 1e6 / secs
        } else {
            0.0
        };
        let vals = [bytes as f64, scans as f64, mbps];
        let args = Float64Array::from(&vals[..]);
        if let Err(e) = progress.call1(&JsValue::NULL, &args.into()) {
            progress_err = Some(js_text(&e));
        }
    });
    match result {
        Ok((summary, _sink)) => {
            serde_json::to_string(&summary).map_err(|e| JsValue::from(JsError::new(&e.to_string())))
        }
        Err(e) => {
            let msg = e.to_string();
            if let Some(pe) = progress_err {
                return Err(JsValue::from(JsError::new(&format!(
                    "{msg}; progress: {pe}"
                ))));
            }
            Err(JsValue::from(JsError::new(&msg)))
        }
    }
}

/// Install the panic hook so Rust panics reach the console (S13 step 1).
#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

fn options_from_json(
    options_json: &str,
    input_len: f64,
) -> Result<(BuilderOptions, bool), JsValue> {
    let opts: BuildOpts = serde_json::from_str(options_json)
        .map_err(|e| JsError::new(&format!("options_json: {e}")))?;
    let scanstream = match opts.input.as_deref() {
        None | Some("mzml") => false,
        Some("scanstream") => true,
        Some(other) => {
            return Err(JsValue::from(JsError::new(&format!(
                "options_json: unknown input \"{other}\""
            ))))
        }
    };
    let defaults = BuilderOptions::default();
    let source_size_bytes = if scanstream {
        opts.source_size.unwrap_or(0.0).max(0.0) as u64
    } else {
        input_len as u64
    };
    Ok((
        BuilderOptions {
            source_name: opts.source_name,
            source_size_bytes,
            min_intensity: opts.min_intensity.map(|x| x as f32),
            strip_max_points: opts.strip_max_points.unwrap_or(defaults.strip_max_points),
            strip_max_scans: opts.strip_max_scans.unwrap_or(defaults.strip_max_scans),
            leaf_max_points: opts.leaf_max_points.unwrap_or(defaults.leaf_max_points),
            max_depth: opts.max_depth.unwrap_or(defaults.max_depth),
            grid_w: opts.grid_w.unwrap_or(defaults.grid_w),
            grid_h: opts.grid_h.unwrap_or(defaults.grid_h),
            root_fanout: opts.root_fanout.unwrap_or(defaults.root_fanout),
            root_max: opts.root_max.unwrap_or(defaults.root_max),
            strip_mz_slices: defaults.strip_mz_slices,
            // MS2 plan 1.11: the WASM build always uses the default `top` mode
            ms2: defaults.ms2,
            m2bk_max_spectra: defaults.m2bk_max_spectra,
            m2bk_max_peaks: defaults.m2bk_max_peaks,
            intensity: if opts.lossless.unwrap_or(false) {
                lcms_core::pack::IntensityStorage::Lossless
            } else {
                defaults.intensity
            },
            encoding_override: defaults.encoding_override,
            mobility: defaults.mobility,
        },
        scanstream,
    ))
}

/// F12/D5: a resumable build that JS drives one time-slice at a time, so the
/// worker can serve tile reads between steps and open the .lcms file while it
/// is still being written.
#[wasm_bindgen]
pub struct WasmBuild {
    session: Option<builder::BuildSession<Box<dyn ScanSource>, JsSink>>,
}

#[wasm_bindgen]
impl WasmBuild {
    /// `read(offset, len) -> Uint8Array | undefined`, `write(offset, bytes)`,
    /// `truncate(len)`, options as JSON (same keys as `build`).
    #[wasm_bindgen(constructor)]
    pub fn new(
        read: &Function,
        input_len: f64,
        write: &Function,
        truncate: &Function,
        options_json: &str,
    ) -> Result<WasmBuild, JsValue> {
        let (options, scanstream) = options_from_json(options_json, input_len)?;
        let source = make_source(scanstream, read, input_len)?;
        let sink = JsSink {
            write: write.clone(),
            truncate: truncate.clone(),
        };
        Ok(WasmBuild {
            session: Some(builder::BuildSession::new(source, sink, options)),
        })
    }

    /// Pull scans for at most `max_ms` milliseconds (in slices of 16 scans).
    /// Returns 0 = Working, 1 = StripBuilt, 2 = InputEnded (the final partial
    /// strip is built before InputEnded).
    pub fn step(&mut self, max_ms: f64) -> Result<u32, JsValue> {
        let session = self.session()?;
        let started = Date::now();
        loop {
            let st = session
                .step(16)
                .map_err(|e| JsError::new(&format!("build step: {e}")))?;
            match st {
                builder::StepStatus::Working => {
                    if Date::now() - started >= max_ms {
                        return Ok(0);
                    }
                }
                builder::StepStatus::StripBuilt => return Ok(1),
                builder::StepStatus::InputEnded => return Ok(2),
            }
        }
    }

    /// Write the provisional tail (D5). JSON CheckpointInfo.
    pub fn checkpoint(&mut self) -> Result<String, JsValue> {
        let info = self
            .session()?
            .checkpoint()
            .map_err(|e| JsError::new(&format!("checkpoint: {e}")))?;
        serde_json::to_string(&info).map_err(|e| JsValue::from(JsError::new(&e.to_string())))
    }

    pub fn finish(&mut self) -> Result<String, JsValue> {
        let session = self
            .session
            .take()
            .ok_or_else(|| JsError::new("build already finished"))?;
        let summary = session
            .finish()
            .map_err(|e| JsError::new(&format!("finish: {e}")))?;
        serde_json::to_string(&summary).map_err(|e| JsValue::from(JsError::new(&e.to_string())))
    }

    #[wasm_bindgen(getter)]
    pub fn bytes_consumed(&self) -> f64 {
        self.session
            .as_ref()
            .map(|s| s.bytes_consumed())
            .unwrap_or(0) as f64
    }

    #[wasm_bindgen(getter)]
    pub fn scans_done(&self) -> f64 {
        self.session.as_ref().map(|s| s.scans_done()).unwrap_or(0) as f64
    }
}

impl WasmBuild {
    fn session(
        &mut self,
    ) -> Result<&mut builder::BuildSession<Box<dyn ScanSource>, JsSink>, JsValue> {
        self.session
            .as_mut()
            .ok_or_else(|| JsValue::from(JsError::new("build already finished")))
    }
}
