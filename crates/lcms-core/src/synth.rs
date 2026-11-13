// Deterministic synthetic data and an mzML writer for tests (PLAN.md S3).
// No external random crate: a small xorshift64 seeded PRNG; same seed => same bytes.

use std::io::{Result as IoResult, Write};

use base64::Engine as _;
use flate2::write::ZlibEncoder;
use flate2::Compression;

use crate::mzml::SpectrumMode;

/// One generated spectrum (MS1 or MS2), before it is written to mzML.
#[derive(Debug, Clone, PartialEq)]
pub struct SynthScan {
    pub ms_level: u8,
    pub rt_seconds: f64,
    pub mode: SpectrumMode,
    pub mz: Vec<f64>,
    pub intensity: Vec<f32>,
}

/// A gaussian feature in both m/z and RT (the ground truth of the data set).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Feature {
    pub mz: f64,
    pub rt_seconds: f64,
    pub mz_sigma: f64,
    pub rt_sigma_seconds: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Profile,
    Centroid,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SynthParams {
    pub seed: u64,
    /// Number of MS1 scans.
    pub n_scans: usize,
    pub mz_range: (f64, f64),
    pub mode: Mode,
    pub features: Vec<Feature>,
    /// m/z grid step for profile spectra.
    pub mz_step: f64,
    /// Scan spacing in seconds and relative jitter (±30 % when set).
    pub scan_spacing_seconds: f64,
    pub jitter: bool,
    /// When Some(n), insert one MS2 spectrum after every n-th MS1 spectrum.
    pub ms2_every: Option<usize>,
}

struct Rng(u64);

impl Rng {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    /// Uniform in [0, 1).
    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
}

pub fn generate(params: &SynthParams) -> Vec<SynthScan> {
    let mut rng = Rng(params.seed | 1); // xorshift must never be 0
    let mut scans = Vec::new();
    let mut rt = 0.0f64;
    for i in 0..params.n_scans {
        if i > 0 {
            let mut step = params.scan_spacing_seconds;
            if params.jitter {
                step *= 1.0 + (rng.next_f64() * 0.6 - 0.3);
                // keep two decimals of minutes so the value round-trips text exactly
                step = (step * 100.0).round() / 100.0;
            }
            rt += step;
        }
        scans.push(match params.mode {
            Mode::Profile => profile_scan(params, &mut rng, rt),
            Mode::Centroid => centroid_scan(params, &mut rng, rt),
        });
        if let Some(every) = params.ms2_every {
            if every > 0 && (i + 1) % every == 0 {
                scans.push(ms2_scan(params, &mut rng, rt));
            }
        }
    }
    scans
}

fn feature_intensity(params: &SynthParams, mz: f64, rt: f64) -> f64 {
    let mut sum = 0.0f64;
    for f in &params.features {
        let dm = (mz - f.mz) / f.mz_sigma;
        let dr = (rt - f.rt_seconds) / f.rt_sigma_seconds;
        let e = (dm * dm + dr * dr) * -0.5;
        if e > -20.0 {
            sum += f.height * e.exp();
        }
    }
    sum
}

fn profile_scan(params: &SynthParams, rng: &mut Rng, rt: f64) -> SynthScan {
    let (mz_min, mz_max) = params.mz_range;
    let mut mz = Vec::new();
    let mut intensity = Vec::new();
    let n = ((mz_max - mz_min) / params.mz_step).floor() as usize + 1;
    for k in 0..n {
        let x = mz_min + k as f64 * params.mz_step;
        // small positive noise; points whose value rounds to the floor are removed,
        // which is what creates the zero-intensity gaps of profile spectra.
        let value = feature_intensity(params, x, rt) + rng.next_f64() * 8.0;
        if value >= 1.0 {
            mz.push(x);
            intensity.push(value as f32);
        }
    }
    SynthScan {
        ms_level: 1,
        rt_seconds: rt,
        mode: SpectrumMode::Profile,
        mz,
        intensity,
    }
}

fn centroid_scan(params: &SynthParams, rng: &mut Rng, rt: f64) -> SynthScan {
    let (mz_min, mz_max) = params.mz_range;
    let mut points: Vec<(f64, f32)> = Vec::new();
    // background peaks
    let n_bg = 30 + (rng.next_f64() * 40.0) as usize;
    for _ in 0..n_bg {
        let x = mz_min + rng.next_f64() * (mz_max - mz_min);
        points.push((round_mz(x), (1.0 + rng.next_f64() * 100.0) as f32));
    }
    // feature peaks
    for f in &params.features {
        let dr = (rt - f.rt_seconds) / f.rt_sigma_seconds;
        let at = (dr * dr * -0.5).exp();
        if at > 0.05 {
            points.push((round_mz(f.mz), (f.height * at) as f32));
        }
    }
    points.sort_by(|a, b| a.0.total_cmp(&b.0));
    points.dedup_by(|a, b| a.0 == b.0);
    let (mz, intensity) = unzip(points);
    SynthScan {
        ms_level: 1,
        rt_seconds: rt,
        mode: SpectrumMode::Centroid,
        mz,
        intensity,
    }
}

fn ms2_scan(params: &SynthParams, rng: &mut Rng, rt: f64) -> SynthScan {
    let (mz_min, mz_max) = params.mz_range;
    let mut points: Vec<(f64, f32)> = Vec::new();
    let n = 20 + (rng.next_f64() * 40.0) as usize;
    for _ in 0..n {
        let x = mz_min + rng.next_f64() * (mz_max - mz_min);
        points.push((round_mz(x), (10.0 + rng.next_f64() * 1000.0) as f32));
    }
    points.sort_by(|a, b| a.0.total_cmp(&b.0));
    points.dedup_by(|a, b| a.0 == b.0);
    let (mz, intensity) = unzip(points);
    SynthScan {
        ms_level: 2,
        rt_seconds: rt,
        mode: SpectrumMode::Centroid,
        mz,
        intensity,
    }
}

fn round_mz(x: f64) -> f64 {
    (x * 10000.0).round() / 10000.0
}

fn unzip(points: Vec<(f64, f32)>) -> (Vec<f64>, Vec<f32>) {
    let mut mz = Vec::with_capacity(points.len());
    let mut intensity = Vec::with_capacity(points.len());
    for (a, b) in points {
        mz.push(a);
        intensity.push(b);
    }
    (mz, intensity)
}

// --- mzML writer ------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WriteOptions {
    /// 64-bit float arrays when true, 32-bit when false.
    pub bits64: bool,
    pub zlib: bool,
    /// Wrap in <indexedmzML> with a trailing (dummy) index list.
    pub indexed: bool,
    /// Write scan start times in minutes (with the minute unit) instead of seconds.
    pub rt_minutes: bool,
}

impl Default for WriteOptions {
    fn default() -> Self {
        WriteOptions {
            bits64: true,
            zlib: true,
            indexed: true,
            rt_minutes: true,
        }
    }
}

pub fn write_mzml<W: Write>(scans: &[SynthScan], mut w: W, options: &WriteOptions) -> IoResult<()> {
    let mode_acc = |m: SpectrumMode| match m {
        SpectrumMode::Profile => "MS:1000128",
        SpectrumMode::Centroid => "MS:1000127",
        SpectrumMode::Unknown => "MS:1000127",
    };
    let (rt_unit_acc, rt_scale) = if options.rt_minutes {
        ("UO:0000031", 1.0 / 60.0)
    } else {
        ("UO:0000010", 1.0)
    };
    if options.indexed {
        w.write_all(b"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<indexedmzML xmlns=\"http://psi.hupo.org/ms/mzml\">\n<mzML xmlns=\"http://psi.hupo.org/ms/mzml\">\n")?;
    } else {
        w.write_all(b"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<mzML xmlns=\"http://psi.hupo.org/ms/mzml\">\n")?;
    }
    w.write_all(b"<run id=\"synth\" startTime=\"1970-01-01T00:00:00\">\n<spectrumList count=\"")?;
    w.write_all(scans.len().to_string().as_bytes())?;
    w.write_all(b"\" spectrumRef=\"true\">\n")?;
    let float_acc = if options.bits64 {
        "MS:1000523"
    } else {
        "MS:1000521"
    };
    let comp_acc = if options.zlib {
        "MS:1000574"
    } else {
        "MS:1000576"
    };
    for (i, s) in scans.iter().enumerate() {
        w.write_all(
            format!(
                "<spectrum index=\"{i}\" id=\"S{i}\">\n\
                 <cvParam accession=\"MS:1000511\" name=\"ms level\" value=\"{}\"/>\n\
                 <cvParam accession=\"{}\"/>\n\
                 <scanList count=\"1\"><scan>\
                 <cvParam accession=\"MS:1000016\" name=\"scan start time\" value=\"{}\" unitAccession=\"{rt_unit_acc}\"/>\
                 </scan></scanList>\n\
                 <binaryDataArrayList count=\"2\">\n",
                s.ms_level,
                mode_acc(s.mode),
                (s.rt_seconds * rt_scale),
            )
            .as_bytes(),
        )?;
        write_f64_array(&mut w, "MS:1000514", float_acc, comp_acc, &s.mz, options)?;
        write_f32_array(
            &mut w,
            "MS:1000515",
            float_acc,
            comp_acc,
            &s.intensity,
            options,
        )?;
        w.write_all(b"</binaryDataArrayList>\n</spectrum>\n")?;
    }
    w.write_all(b"</spectrumList>\n</run>\n")?;
    if options.indexed {
        w.write_all(
            b"<indexList count=\"1\"><index id=\"spectrum\" name=\"Spectrum ID\">              <offset ref=\"index\">0</offset></index></indexList>\n</mzML>\n</indexedmzML>\n",
        )?;
    } else {
        w.write_all(b"</mzML>\n")?;
    }
    Ok(())
}

fn write_f64_array<W: Write>(
    w: &mut W,
    kind_acc: &str,
    float_acc: &str,
    comp_acc: &str,
    values: &[f64],
    options: &WriteOptions,
) -> IoResult<()> {
    let bytes: Vec<u8> = if options.bits64 {
        values.iter().flat_map(|x| x.to_le_bytes()).collect()
    } else {
        values
            .iter()
            .flat_map(|x| (*x as f32).to_le_bytes())
            .collect()
    };
    write_binary_element(w, kind_acc, float_acc, comp_acc, &bytes)
}

fn write_f32_array<W: Write>(
    w: &mut W,
    kind_acc: &str,
    float_acc: &str,
    comp_acc: &str,
    values: &[f32],
    options: &WriteOptions,
) -> IoResult<()> {
    let bytes: Vec<u8> = if options.bits64 {
        values
            .iter()
            .flat_map(|x| (*x as f64).to_le_bytes())
            .collect()
    } else {
        values.iter().flat_map(|x| x.to_le_bytes()).collect()
    };
    write_binary_element(w, kind_acc, float_acc, comp_acc, &bytes)
}

fn write_binary_element<W: Write>(
    w: &mut W,
    kind_acc: &str,
    float_acc: &str,
    comp_acc: &str,
    raw: &[u8],
) -> IoResult<()> {
    let payload = if comp_acc == "MS:1000574" {
        let mut e = ZlibEncoder::new(Vec::new(), Compression::new(crate::consts::TILE_ZLIB_LEVEL));
        use std::io::Write as _;
        e.write_all(raw).map_err(std::io::Error::other)?;
        e.finish()?
    } else {
        raw.to_vec()
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(&payload);
    w.write_all(
        format!(
            "<binaryDataArray><cvParam accession=\"{kind_acc}\"/>\
             <cvParam accession=\"{float_acc}\"/><cvParam accession=\"{comp_acc}\"/>\n<binary>"
        )
        .as_bytes(),
    )?;
    // wrap at 76 chars so readers must tolerate whitespace inside base64
    for chunk in b64.as_bytes().chunks(76) {
        w.write_all(chunk)?;
        w.write_all(b"\n")?;
    }
    w.write_all(b"</binary></binaryDataArray>\n")?;
    Ok(())
}

// --- Presets -----------------------------------------------------------------------

pub mod presets {
    use super::*;

    /// A fixed feature set (the ground truth tests can rely on).
    pub fn features(mz_min: f64, mz_max: f64, rt_max_seconds: f64) -> Vec<Feature> {
        [
            (0.15, 0.20, 0.020, 0.12),
            (0.35, 0.45, 0.015, 0.10),
            (0.50, 0.75, 0.010, 0.06),
            (0.62, 0.30, 0.020, 0.25),
            (0.80, 0.60, 0.012, 0.15),
        ]
        .iter()
        .map(|(fm, fr, wm, wr)| Feature {
            mz: mz_min + fm * (mz_max - mz_min),
            rt_seconds: fr * rt_max_seconds,
            mz_sigma: wm * (mz_max - mz_min),
            rt_sigma_seconds: wr * rt_max_seconds,
            height: 1.0e6,
        })
        .collect()
    }

    /// 20 scans, about two thousand points.
    pub fn tiny() -> SynthParams {
        SynthParams {
            seed: 0x2E69_4B4A_0D32_1F77,
            n_scans: 20,
            mz_range: (100.0, 300.0),
            mode: Mode::Profile,
            features: features(100.0, 300.0, 1200.0),
            mz_step: 0.5,
            scan_spacing_seconds: 60.0,
            jitter: false,
            ms2_every: None,
        }
    }

    /// 300 scans, about one million points, jittered times and interleaved MS2.
    pub fn small() -> SynthParams {
        let p = SynthParams {
            seed: 0x51ED_2701_9C3F_2C45,
            n_scans: 300,
            mz_range: (100.0, 500.0),
            mode: Mode::Profile,
            features: Vec::new(),
            mz_step: 0.12,
            scan_spacing_seconds: 4.0,
            jitter: true,
            ms2_every: Some(25),
        };
        SynthParams {
            features: features(100.0, 500.0, 300.0 * 4.0),
            ..p
        }
    }

    /// Roughly `target_mb` of mzML at profile density.
    pub fn big(target_mb: u64) -> SynthParams {
        // 12 bytes per raw point, ~0.5 after zlib, ~35 % of grid points dropped.
        let bytes_per_point = 12.0 * 0.5 * 0.65;
        let mz_range = (100.0, 1000.0);
        let points_per_scan = (900.0 / 0.02) as usize; // ~45 000
        let scans =
            ((target_mb as f64 * 1e6) / (points_per_scan as f64 * bytes_per_point)) as usize;
        let scans = scans.max(1);
        SynthParams {
            seed: 0xA5A5_F00D_C0DE_0001,
            n_scans: scans,
            mz_range,
            mode: Mode::Profile,
            features: features(mz_range.0, mz_range.1, scans as f64 * 2.0),
            mz_step: 0.02,
            scan_spacing_seconds: 2.0,
            jitter: true,
            ms2_every: None,
        }
    }
}

// --- Tests ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mzml::{MzmlReader, SpectrumMode as RMode};

    fn collect_mzml(scans: &[SynthScan], opts: &WriteOptions) -> Vec<u8> {
        let mut out = Vec::new();
        write_mzml(scans, &mut out, opts).unwrap();
        out
    }

    #[test]
    fn same_seed_gives_byte_identical_output() {
        let a = collect_mzml(&generate(&presets::tiny()), &WriteOptions::default());
        let b = collect_mzml(&generate(&presets::tiny()), &WriteOptions::default());
        assert_eq!(a, b);
        let big_a = collect_mzml(&generate(&presets::small()), &WriteOptions::default());
        let big_b = generate(&presets::small());
        let mut out = Vec::new();
        write_mzml(&big_b, &mut out, &WriteOptions::default()).unwrap();
        assert_eq!(big_a, out);
    }

    #[test]
    fn round_trip_all_option_combinations() {
        for bits64 in [true, false] {
            for zlib in [true, false] {
                for indexed in [true, false] {
                    for rt_minutes in [true, false] {
                        let opts = WriteOptions {
                            bits64,
                            zlib,
                            indexed,
                            rt_minutes,
                        };
                        let mut params = presets::tiny();
                        params.ms2_every = Some(3);
                        let gen = generate(&params);
                        let bytes = collect_mzml(&gen, &opts);
                        let mut reader = MzmlReader::new(&bytes[..]).unwrap();
                        let mut gen_ms1 = Vec::new();
                        for (pos, s) in gen.iter().enumerate() {
                            if s.ms_level == 1 {
                                gen_ms1.push((pos, s));
                            }
                        }
                        assert!(!gen_ms1.iter().any(|(_, s)| s.mz.is_empty()));
                        let mut got = 0;
                        while let Some(scan) = reader.next_scan().unwrap() {
                            let (pos, want) = gen_ms1[got];
                            assert_eq!(scan.spectrum_index, pos as u32, "opts {opts:?}");
                            assert!(
                                (scan.rt_seconds - want.rt_seconds).abs() < 1e-9,
                                "opts {opts:?}: rt {} vs {}",
                                scan.rt_seconds,
                                want.rt_seconds
                            );
                            let want_mz: Vec<f64> = if bits64 {
                                want.mz.clone()
                            } else {
                                // writer narrows to f32; reader widens back exactly
                                want.mz.iter().map(|&x| x as f32 as f64).collect()
                            };
                            assert_eq!(scan.mz, want_mz, "opts {opts:?}");
                            assert_eq!(scan.intensity, want.intensity, "opts {opts:?}");
                            assert_eq!(scan.mode, RMode::Profile);
                            got += 1;
                        }
                        assert_eq!(got, gen_ms1.len(), "opts {opts:?}");
                        assert_eq!(reader.warnings, 0, "opts {opts:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn centroid_mode_round_trips_sorted_and_deduped() {
        let mut params = presets::tiny();
        params.mode = Mode::Centroid;
        let gen = generate(&params);
        for s in gen.iter().filter(|s| s.ms_level == 1) {
            assert!(!s.mz.is_empty());
            assert!(s.mz.windows(2).all(|w| w[0] < w[1]));
            assert_eq!(s.mode, RMode::Centroid);
        }
        let bytes = collect_mzml(&gen, &WriteOptions::default());
        let mut reader = MzmlReader::new(&bytes[..]).unwrap();
        let mut n = 0;
        while let Some(s) = reader.next_scan().unwrap() {
            assert_eq!(s.mode, RMode::Centroid);
            n += 1;
        }
        assert_eq!(n, params.n_scans);
    }

    #[test]
    fn ms2_interleaved_and_skipped_by_reader() {
        let mut params = presets::tiny();
        params.ms2_every = Some(5);
        let gen = generate(&params);
        assert!(gen.iter().any(|s| s.ms_level == 2));
        assert_eq!(
            gen.iter().filter(|s| s.ms_level == 2).count(),
            params.n_scans / 5
        );
        let bytes = collect_mzml(&gen, &WriteOptions::default());
        let mut reader = MzmlReader::new(&bytes[..]).unwrap();
        assert_eq!(reader.next_scan().unwrap().unwrap().spectrum_index, 0);
        assert_eq!(reader.next_scan().unwrap().unwrap().spectrum_index, 1);
        assert_eq!(reader.next_scan().unwrap().unwrap().spectrum_index, 2);
    }

    #[test]
    fn features_are_visible_at_their_ground_truth_positions() {
        let params = presets::tiny();
        let gen = generate(&params);
        let ms1: Vec<&SynthScan> = gen.iter().filter(|s| s.ms_level == 1).collect();
        for f in &params.features {
            let best = ms1
                .iter()
                .min_by(|a, b| {
                    (a.rt_seconds - f.rt_seconds)
                        .abs()
                        .total_cmp(&(b.rt_seconds - f.rt_seconds).abs())
                })
                .unwrap();
            assert!(
                (best.rt_seconds - f.rt_seconds).abs() <= 30.0,
                "no scan close to feature rt {}",
                f.rt_seconds
            );
            let at = best
                .mz
                .iter()
                .zip(best.intensity.iter())
                .filter(|(mz, _)| (**mz - f.mz).abs() < 2.0)
                .map(|(_, i)| *i)
                .fold(0.0f32, |a, b| a.max(b));
            assert!(
                at >= 0.8 * f.height as f32,
                "feature at m/z {} too small: {}",
                f.mz,
                at
            );
        }
        // the last scan (well past every feature's time) is near baseline
        let last = ms1.last().unwrap();
        let baseline = last.intensity.iter().copied().fold(0.0f32, f32::max);
        assert!(
            baseline < 1.0e5,
            "baseline too high at end of run: {baseline}"
        );
    }

    #[test]
    fn preset_sizes() {
        let tiny = generate(&presets::tiny());
        let tiny_points: usize = tiny.iter().map(|s| s.mz.len()).sum();
        assert!((500..20_000).contains(&tiny_points), "tiny {tiny_points}");
        let small = generate(&presets::small());
        let small_points: usize = small
            .iter()
            .filter(|s| s.ms_level == 1)
            .map(|s| s.mz.len())
            .sum();
        assert!(
            (300_000..3_000_000).contains(&small_points),
            "small {small_points}"
        );
        assert!(small.iter().any(|s| s.ms_level == 2));
        // jitter keeps spacing within +-30 %
        let rts: Vec<f64> = small
            .iter()
            .filter(|s| s.ms_level == 1)
            .map(|s| s.rt_seconds)
            .collect();
        for w in rts.windows(2) {
            let d = w[1] - w[0];
            assert!(d > 2.5 && d < 5.5, "spacing {d} outside +-30% of 4 s");
        }
    }
}
