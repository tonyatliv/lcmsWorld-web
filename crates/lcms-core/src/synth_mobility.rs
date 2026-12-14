// Deterministic synthetic ion-mobility source for tests and `small_mobility.lcms`
// (PLAN_MOBILITY I2).

use crate::builder::{ScanSource, SourceError};
use crate::format::{self, MobilityFrame, MobilityInfo};
use crate::mzml::{Scan, SpectrumMode};

const N_FRAMES: usize = 60;
const SCAN_COUNT: usize = 100;
const MZ_INTERCEPT: f64 = 10.0;
const MZ_SLOPE: f64 = 7.853768e-5;
const K0_FIRST: f64 = 1.6;
const K0_LAST: f64 = 0.6;
const SEED: u64 = 0x517c_c1b7_2722_0a95;

// Same xorshift64 PRNG as `synth.rs` so output is platform-independent and deterministic.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed | 1)
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
}

#[derive(Clone, Copy)]
struct Peptide {
    mz: f64,
    z: u8,
    rt_center: f64,
    scan_center: f64,
}

fn mz_of_tof(t: u32) -> f64 {
    (MZ_INTERCEPT + MZ_SLOPE * f64::from(t)).powi(2)
}

fn tof_of_mz(mz: f64) -> f64 {
    (mz.sqrt() - MZ_INTERCEPT) / MZ_SLOPE
}

pub struct SynthMobilitySource {
    peptides: Vec<Peptide>,
    one_over_k0: Vec<f64>,
    rng: Rng,
    next_frame: usize,
    acc: Vec<u64>,
    touched: Vec<u32>,
}

impl Default for SynthMobilitySource {
    fn default() -> Self {
        Self::new()
    }
}

impl SynthMobilitySource {
    pub fn new() -> Self {
        let mut rng = Rng::new(SEED);
        let mut peptides = Vec::with_capacity(12);
        for p in 0..12 {
            let mz = 400.0 + rng.next_f64() * 800.0;
            let z: u8 = if p % 2 == 0 { 2 } else { 3 };
            let rt_center = 20.0 + rng.next_f64() * 90.0;
            let band_slope = if z == 2 { 0.08 } else { 0.055 };
            let scan_center = (99.0 - (mz - 300.0) * band_slope).round().clamp(5.0, 94.0);
            peptides.push(Peptide {
                mz,
                z,
                rt_center,
                scan_center,
            });
        }
        let one_over_k0 = (0..SCAN_COUNT)
            .map(|s| K0_FIRST - (K0_FIRST - K0_LAST) * (s as f64) / ((SCAN_COUNT - 1) as f64))
            .collect();
        SynthMobilitySource {
            peptides,
            one_over_k0,
            rng,
            next_frame: 0,
            acc: Vec::new(),
            touched: Vec::new(),
        }
    }
}

impl ScanSource for SynthMobilitySource {
    fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
        if self.next_frame >= N_FRAMES {
            return Ok(None);
        }
        let k = self.next_frame;
        self.next_frame += 1;
        let rt_seconds = 10.0 + 1.8 * (k as f64);

        let mut per_scan: Vec<Vec<(u32, u32)>> = vec![Vec::new(); SCAN_COUNT];
        let rt_sigma = 4.0;
        let scan_sigma = 3.0;
        let tof_sigma = 1.2;
        let iso_heights = [1.0, 0.6, 0.25];

        for pep in &self.peptides {
            let drt = (rt_seconds - pep.rt_center) / rt_sigma;
            let rt_weight = (-0.5 * drt * drt).exp();
            if 5000.0 * rt_weight < 9.0 {
                continue;
            }
            let s_lo = ((pep.scan_center - 3.0 * scan_sigma).ceil() as i32).max(0) as usize;
            let s_hi = ((pep.scan_center + 3.0 * scan_sigma).floor() as i32)
                .min((SCAN_COUNT - 1) as i32) as usize;
            for (iso, &rel_h) in iso_heights.iter().enumerate() {
                let top = 5000.0 * rel_h * rt_weight;
                if top < 9.0 {
                    continue;
                }
                let iso_mz = pep.mz + (iso as f64) * 1.00336 / f64::from(pep.z);
                let tof_center = tof_of_mz(iso_mz);
                let t_lo = ((tof_center - 3.0 * tof_sigma).ceil() as i64).max(0) as u32;
                let t_hi = ((tof_center + 3.0 * tof_sigma).floor() as i64).max(0) as u32;
                for (s, scan_pts) in per_scan.iter_mut().enumerate().take(s_hi + 1).skip(s_lo) {
                    let ds = (s as f64 - pep.scan_center) / scan_sigma;
                    if ds.abs() > 3.0 {
                        continue;
                    }
                    for t in t_lo..=t_hi {
                        let dt = (f64::from(t) - tof_center) / tof_sigma;
                        if dt.abs() > 3.0 {
                            continue;
                        }
                        let val = (top * (-0.5 * (ds * ds + dt * dt)).exp()).round() as u32;
                        if val >= 9 {
                            scan_pts.push((t, val));
                        }
                    }
                }
            }
        }

        // 200 noise points per frame in 400..1200 m/z, intensity 9..=20
        let tof_noise_lo = tof_of_mz(400.0).ceil() as u32;
        let tof_noise_hi = tof_of_mz(1200.0).floor() as u32;
        let tof_span = u64::from(tof_noise_hi - tof_noise_lo + 1);
        for _ in 0..200 {
            let s = (self.rng.next_u64() % (SCAN_COUNT as u64)) as usize;
            let t = tof_noise_lo + (self.rng.next_u64() % tof_span) as u32;
            let val = 9 + (self.rng.next_u64() % 12) as u32;
            per_scan[s].push((t, val));
        }

        // Sort by TOF within each scan, sum equal TOFs, and build MobilityFrame + summed MS1
        let mut offsets = Vec::with_capacity(SCAN_COUNT + 1);
        offsets.push(0u32);
        let mut tof = Vec::new();
        let mut intensity = Vec::new();
        for pts in &mut per_scan {
            pts.sort_unstable_by_key(|p| p.0);
            let mut i = 0;
            while i < pts.len() {
                let t = pts[i].0;
                let mut sum: u64 = u64::from(pts[i].1);
                i += 1;
                while i < pts.len() && pts[i].0 == t {
                    sum += u64::from(pts[i].1);
                    i += 1;
                }
                let v = sum.min(u64::from(u32::MAX)) as u32;
                tof.push(t);
                intensity.push(v);

                let ti = t as usize;
                if ti >= self.acc.len() {
                    self.acc.resize(ti + 1, 0);
                }
                if self.acc[ti] == 0 {
                    self.touched.push(t);
                }
                self.acc[ti] += u64::from(v);
            }
            offsets.push(tof.len() as u32);
        }

        self.touched.sort_unstable();
        let mut summed_mz = Vec::with_capacity(self.touched.len());
        let mut summed_intensity = Vec::with_capacity(self.touched.len());
        for &t in &self.touched {
            summed_mz.push(mz_of_tof(t));
            summed_intensity.push(self.acc[t as usize] as f32);
            self.acc[t as usize] = 0;
        }
        self.touched.clear();

        let raw_block = format::encode_frame(&MobilityFrame {
            offsets,
            tof,
            intensity,
        })
        .map_err(|e| SourceError(Box::new(e)))?;

        Ok(Some(Scan {
            spectrum_index: k as u32,
            rt_seconds,
            mode: SpectrumMode::Profile,
            mz: summed_mz,
            intensity: summed_intensity,
            ms_level: 1,
            native_id: String::new(),
            type_key: String::new(),
            scan_window: None,
            ms2: None,
            mobility: Some(raw_block),
        }))
    }

    fn bytes_consumed(&self) -> u64 {
        (self.next_frame as u64) * 4096
    }

    fn mobility_info(&self) -> Option<MobilityInfo> {
        Some(MobilityInfo {
            source: "synthetic".to_string(),
            scan_count: SCAN_COUNT as u32,
            mz_intercept: MZ_INTERCEPT,
            mz_slope: MZ_SLOPE,
            one_over_k0: self.one_over_k0.clone(),
            ms2_frames_skipped: 0,
        })
    }
}
