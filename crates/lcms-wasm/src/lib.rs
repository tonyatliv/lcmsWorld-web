// lcms-wasm: wasm-bindgen wrapper around the lcms-core builder (stage S13).
// JS supplies the mzML bytes (`read(offset, len) -> Uint8Array`) and receives the
// .lcms bytes (`write(offset, bytes)`); offsets cross the boundary as f64 so the
// pipeline handles inputs and outputs beyond 4 GB.

use js_sys::{Date, Float64Array, Function, Uint8Array};
use std::io::Read;

use lcms_core::builder::{self, BuildError, BuilderOptions, Sink};
use lcms_core::mzml::MzmlReader;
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
}

impl Sink for JsSink {
    fn write_at(&mut self, offset: u64, data: &[u8]) -> Result<(), BuildError> {
        let arr = Uint8Array::from(data);
        self.write
            .call2(&JsValue::NULL, &(offset as f64).into(), &arr.into())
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
    let opts: BuildOpts = serde_json::from_str(options_json)
        .map_err(|e| JsError::new(&format!("options_json: {e}")))?;
    let defaults = BuilderOptions::default();
    let options = BuilderOptions {
        source_name: opts.source_name,
        source_size_bytes: input_len as u64,
        min_intensity: opts.min_intensity.map(|x| x as f32),
        strip_max_points: opts.strip_max_points.unwrap_or(defaults.strip_max_points),
        strip_max_scans: opts.strip_max_scans.unwrap_or(defaults.strip_max_scans),
        leaf_max_points: opts.leaf_max_points.unwrap_or(defaults.leaf_max_points),
        max_depth: opts.max_depth.unwrap_or(defaults.max_depth),
        grid_w: opts.grid_w.unwrap_or(defaults.grid_w),
        grid_h: opts.grid_h.unwrap_or(defaults.grid_h),
        root_fanout: opts.root_fanout.unwrap_or(defaults.root_fanout),
        root_max: opts.root_max.unwrap_or(defaults.root_max),
    };

    let adapter = ReadAdapter {
        read: read.clone(),
        offset: 0.0,
        total: input_len,
    };
    let mut reader =
        MzmlReader::new(adapter).map_err(|e| JsError::new(&format!("mzML header: {e}")))?;
    let mut sink = JsSink {
        write: write.clone(),
    };

    let started = Date::now();
    let mut last_emit = 0.0f64;
    let mut progress_err: Option<String> = None;
    let result = builder::build(&mut reader, &mut sink, &options, &mut |bytes, scans| {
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
        Ok(summary) => {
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
