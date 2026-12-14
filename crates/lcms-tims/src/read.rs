//! Reading a Bruker .d run with timsrust 0.6.8 (PLAN_MOBILITY 2.2). Supplied and tested.

use timsrust::core::{Converter, MSLevel, ScanIndex, TofIndex};
use timsrust::tdf::TdfFrameReader;
use timsrust::TimsTofPath;

#[derive(Debug, thiserror::Error)]
pub enum TimsError {
    #[error("{path}: not a timsTOF .d folder ({err})")]
    NotTdfFolder { path: String, err: String },
    #[error("{path}: cannot read frames ({err})")]
    CannotReadFrames { path: String, err: String },
    #[error("frame {frame}: {err}")]
    Frame { frame: usize, err: String },
    #[error("{path}: no MS1 frames")]
    NoMs1Frames { path: String },
    #[error("{path}: two MS1 frames share a retention time")]
    DuplicateRt { path: String },
    #[error("{0}")]
    FirstFrame(String),
    #[error("no m/z conversion in this run")]
    NoMzConverter,
    #[error("timsrust's m/z conversion is not (a + b*tof)^2 at tof {tof}: {model} vs {actual}")]
    BadMzModel { tof: u32, model: f64, actual: f64 },
    #[error("no ion-mobility conversion in this run")]
    NoImConverter,
    #[error(
        "frame {index} (RT {rt:.2} s) has {got} mobility scans, the first MS1 frame {expected}"
    )]
    ScanCountMismatch {
        index: usize,
        rt: f64,
        got: usize,
        expected: usize,
    },
    #[error("{0}")]
    Format(#[from] lcms_core::format::FormatError),
    #[error("{path}: path is not valid UTF-8")]
    NonUtf8Path { path: String },
    #[error("{path}: {err}")]
    Io { path: String, err: std::io::Error },
}

pub struct TimsRun {
    pub reader: TdfFrameReader,
    /// (timsrust frame index, RT seconds) of every MS1 frame, ascending RT.
    /// timsrust's iter_indices() is NOT in acquisition order: always sort.
    pub ms1: Vec<(usize, f64)>,
    pub ms2_frames: usize,
    pub scan_count: usize,
    /// m/z = (mz_intercept + mz_slope * tof)^2 — timsrust's own TDF conversion, recovered.
    pub mz_intercept: f64,
    pub mz_slope: f64,
    /// 1/K0 of each mobility scan index (scan 0 = highest 1/K0).
    pub one_over_k0: Vec<f64>,
}

pub fn open_run(path_str: &str) -> Result<TimsRun, TimsError> {
    let path = TimsTofPath::new(path_str).map_err(|e| TimsError::NotTdfFolder {
        path: path_str.to_string(),
        err: e.to_string(),
    })?;
    let reader = path
        .frame_reader()
        .map_err(|e| TimsError::CannotReadFrames {
            path: path_str.to_string(),
            err: e.to_string(),
        })?;
    let mut ms1 = Vec::new();
    let mut ms2_frames = 0;
    for i in reader.iter_indices() {
        let info = reader.get_info(i).map_err(|e| TimsError::Frame {
            frame: i,
            err: e.to_string(),
        })?;
        match info.ms_level() {
            MSLevel::MS1 => ms1.push((i, info.rt_in_seconds())),
            _ => ms2_frames += 1,
        }
    }
    if ms1.is_empty() {
        return Err(TimsError::NoMs1Frames {
            path: path_str.to_string(),
        });
    }
    ms1.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap());
    if ms1.windows(2).any(|w| w[1].1 <= w[0].1) {
        return Err(TimsError::DuplicateRt {
            path: path_str.to_string(),
        });
    }
    let scan_count = reader
        .get_frame(ms1[0].0)
        .map_err(|e| TimsError::FirstFrame(e.to_string()))?
        .ions()
        .scan_count();

    let mzc = path.mz_converter().ok_or(TimsError::NoMzConverter)?;
    let mz_at = |t: u32| f64::from(mzc.convert(TofIndex::try_from(t).unwrap()));
    // recover the sqrt-linear model from two points, then check it at others
    const FAR: u32 = 400_000;
    let mz_intercept = mz_at(0).sqrt();
    let mz_slope = (mz_at(FAR).sqrt() - mz_intercept) / FAR as f64;
    for t in [1u32, 1234, 99_999, 250_000, 399_999] {
        let model = (mz_intercept + mz_slope * t as f64).powi(2);
        let actual = mz_at(t);
        if ((model - actual) / actual).abs() > 1e-12 {
            return Err(TimsError::BadMzModel {
                tof: t,
                model,
                actual,
            });
        }
    }
    let imc = path.im_converter().ok_or(TimsError::NoImConverter)?;
    let one_over_k0 = (0..scan_count as u32)
        .map(|s| f64::from(imc.convert(ScanIndex::try_from(s).unwrap())))
        .collect();
    Ok(TimsRun {
        reader,
        ms1,
        ms2_frames,
        scan_count,
        mz_intercept,
        mz_slope,
        one_over_k0,
    })
}

/// One MS1 frame: its raw ions and the summed spectrum (intensity summed per TOF index over
/// all mobility scans, ascending m/z).
pub struct Ms1Frame {
    pub offsets: Vec<u32>,
    pub tof: Vec<u32>,
    pub intensity: Vec<u32>,
    pub summed_mz: Vec<f64>,
    pub summed_intensity: Vec<f32>,
}

/// `acc` is a reusable accumulator (one u64 per TOF index; grows as needed), `touched` a
/// reusable list; both are left empty/zero on return.
pub fn read_ms1_frame(
    run: &TimsRun,
    k: usize,
    acc: &mut Vec<u64>,
    touched: &mut Vec<u32>,
) -> Result<Ms1Frame, TimsError> {
    let (index, rt) = run.ms1[k];
    let frame = run.reader.get_frame(index).map_err(|e| TimsError::Frame {
        frame: index,
        err: e.to_string(),
    })?;
    let ions = frame.ions();
    if ions.scan_count() != run.scan_count {
        return Err(TimsError::ScanCountMismatch {
            index,
            rt,
            got: ions.scan_count(),
            expected: run.scan_count,
        });
    }
    let offsets: Vec<u32> = ions.scan_offsets().iter().map(|&o| o as u32).collect();
    let tof: Vec<u32> = ions.tof_indices().iter().map(|t| u32::from(*t)).collect();
    let intensity: Vec<u32> = ions.intensities().iter().map(|v| u32::from(*v)).collect();
    for (&t, &v) in tof.iter().zip(&intensity) {
        let t = t as usize;
        if t >= acc.len() {
            acc.resize(t + 1, 0);
        }
        if acc[t] == 0 {
            touched.push(t as u32);
        }
        acc[t] += v as u64;
    }
    touched.sort_unstable();
    let mut summed_mz = Vec::with_capacity(touched.len());
    let mut summed_intensity = Vec::with_capacity(touched.len());
    for &t in touched.iter() {
        summed_mz.push((run.mz_intercept + run.mz_slope * t as f64).powi(2));
        summed_intensity.push(acc[t as usize] as f32);
        acc[t as usize] = 0;
    }
    touched.clear();
    Ok(Ms1Frame {
        offsets,
        tof,
        intensity,
        summed_mz,
        summed_intensity,
    })
}
