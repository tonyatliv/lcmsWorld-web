//! `ScanSource` implementation over a Bruker TDF `.d` run (PLAN_MOBILITY 2.2).

use lcms_core::builder::{ScanSource, SourceError};
use lcms_core::format::{encode_frame, MobilityFrame, MobilityInfo};
use lcms_core::mzml::{Scan, SpectrumMode};

use crate::read::{read_ms1_frame, TimsRun};

pub struct TimsSource {
    run: TimsRun,
    next: usize,
    acc: Vec<u64>,
    touched: Vec<u32>,
    mobility: bool,
    bytes_total: u64,
}

impl TimsSource {
    pub(crate) fn new(run: TimsRun, mobility: bool, bytes_total: u64) -> Self {
        TimsSource {
            run,
            next: 0,
            acc: Vec::new(),
            touched: Vec::new(),
            mobility,
            bytes_total,
        }
    }

    pub fn bytes_total(&self) -> u64 {
        self.bytes_total
    }

    pub fn ms1_frame_count(&self) -> u64 {
        self.run.ms1.len() as u64
    }

    pub fn ms2_frame_count(&self) -> u64 {
        self.run.ms2_frames as u64
    }
}

impl ScanSource for TimsSource {
    fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
        if self.next == self.run.ms1.len() {
            return Ok(None);
        }
        let k = self.next;
        let (frame_index, rt_seconds) = self.run.ms1[k];
        let frame = read_ms1_frame(&self.run, k, &mut self.acc, &mut self.touched)
            .map_err(|e| SourceError(Box::new(e)))?;
        let mobility = if self.mobility {
            let raw = encode_frame(&MobilityFrame {
                offsets: frame.offsets,
                tof: frame.tof,
                intensity: frame.intensity,
            })
            .map_err(|e| SourceError(Box::new(e)))?;
            Some(raw)
        } else {
            None
        };
        self.next += 1;
        Ok(Some(Scan {
            spectrum_index: frame_index as u32,
            rt_seconds,
            mode: SpectrumMode::Profile,
            mz: frame.summed_mz,
            intensity: frame.summed_intensity,
            ms_level: 1,
            native_id: String::new(),
            type_key: String::new(),
            scan_window: None,
            ms2: None,
            mobility,
        }))
    }

    fn bytes_consumed(&self) -> u64 {
        if self.run.ms1.is_empty() {
            return 0;
        }
        ((u128::from(self.bytes_total) * (self.next as u128)) / (self.run.ms1.len() as u128)) as u64
    }

    fn mobility_info(&self) -> Option<MobilityInfo> {
        Some(MobilityInfo {
            source: "bruker-tdf".to_string(),
            scan_count: self.run.scan_count as u32,
            mz_intercept: self.run.mz_intercept,
            mz_slope: self.run.mz_slope,
            one_over_k0: self.run.one_over_k0.clone(),
            ms2_frames_skipped: self.run.ms2_frames as u64,
        })
    }
}
