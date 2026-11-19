// PLAN_COMPRESS 1.3: the packed column codecs, shared by encoding-2 tiles and
// MS2 blocks. Pure: no I/O, no zlib; ln/exp come from libm so native and WASM
// builds produce identical bytes.

use thiserror::Error;

pub const MZ_KIND_F64: u8 = 0;
pub const MZ_KIND_F32: u8 = 1;
pub const INT_KIND_LOSSLESS: u8 = 0;
pub const INT_KIND_LOG16: u8 = 1;

/// The relative intensity error of the default scheme1 log16 scale (1.6).
pub const SCHEME1_REL_ERROR: f64 = 0.001;

/// How the builder stores intensities (PLAN_COMPRESS 1.5): log16 by default,
/// lossless with `--lossless`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum IntensityStorage {
    Log { rel_error: f64 },
    Lossless,
}

#[derive(Error, Debug)]
pub enum PackError {
    #[error("packed column length mismatch: expected {need} bytes, got {have}")]
    LengthMismatch { need: usize, have: usize },
    #[error("unknown packed column kind {0}")]
    BadKind(u8),
}

fn planes_u16(codes: &[u16]) -> Vec<u8> {
    let n = codes.len();
    let mut b = vec![0u8; n * 2];
    for (i, c) in codes.iter().enumerate() {
        let w = c.to_le_bytes();
        b[i] = w[0];
        b[n + i] = w[1];
    }
    b
}

fn unplanes_u16(b: &[u8], n: usize) -> Vec<u16> {
    (0..n)
        .map(|i| u16::from_le_bytes([b[i], b[n + i]]))
        .collect()
}

fn planes_u32(words: &[u32]) -> Vec<u8> {
    let n = words.len();
    let mut b = vec![0u8; n * 4];
    for (i, w) in words.iter().enumerate() {
        let wb = w.to_le_bytes();
        for p in 0..4 {
            b[p * n + i] = wb[p];
        }
    }
    b
}

fn planes_u64(words: &[u64]) -> Vec<u8> {
    let n = words.len();
    let mut b = vec![0u8; n * 8];
    for (i, w) in words.iter().enumerate() {
        let wb = w.to_le_bytes();
        for p in 0..8 {
            b[p * n + i] = wb[p];
        }
    }
    b
}

// --- m/z column ---------------------------------------------------------------

/// Encodes an m/z column (1.3): f32 words when every value is finite and an
/// exact f32, f64 words otherwise; delta over the whole column (wrapping),
/// then byte planes. Returns `(mz_kind, bytes)`.
pub fn encode_mz_column(values: &[f64]) -> (u8, Vec<u8>) {
    let f32_ok = values
        .iter()
        .all(|v| v.is_finite() && (*v as f32) as f64 == *v);
    if f32_ok {
        let words: Vec<u32> = values.iter().map(|v| (*v as f32).to_bits()).collect();
        let mut prev = 0u32;
        let deltas: Vec<u32> = words
            .iter()
            .map(|w| {
                let d = w.wrapping_sub(prev);
                prev = *w;
                d
            })
            .collect();
        (MZ_KIND_F32, planes_u32(&deltas))
    } else {
        let words: Vec<u64> = values.iter().map(|v| v.to_bits()).collect();
        let mut prev = 0u64;
        let deltas: Vec<u64> = words
            .iter()
            .map(|w| {
                let d = w.wrapping_sub(prev);
                prev = *w;
                d
            })
            .collect();
        (MZ_KIND_F64, planes_u64(&deltas))
    }
}

/// Decodes an m/z column: undo planes, prefix-sum (wrapping), reinterpret bits.
pub fn decode_mz_column(kind: u8, n: usize, b: &[u8]) -> Result<Vec<f64>, PackError> {
    match kind {
        MZ_KIND_F32 => {
            if b.len() != n * 4 {
                return Err(PackError::LengthMismatch {
                    need: n * 4,
                    have: b.len(),
                });
            }
            let mut out = Vec::with_capacity(n);
            let mut prev = 0u32;
            for i in 0..n {
                let d = u32::from_le_bytes([b[i], b[n + i], b[2 * n + i], b[3 * n + i]]);
                let w = prev.wrapping_add(d);
                prev = w;
                out.push(f32::from_bits(w) as f64);
            }
            Ok(out)
        }
        MZ_KIND_F64 => {
            if b.len() != n * 8 {
                return Err(PackError::LengthMismatch {
                    need: n * 8,
                    have: b.len(),
                });
            }
            let mut out = Vec::with_capacity(n);
            let mut prev = 0u64;
            for i in 0..n {
                let mut wb = [0u8; 8];
                for p in 0..8 {
                    wb[p] = b[p * n + i];
                }
                let w = prev.wrapping_add(u64::from_le_bytes(wb));
                prev = w;
                out.push(f64::from_bits(w));
            }
            Ok(out)
        }
        other => Err(PackError::BadKind(other)),
    }
}

// --- intensity / grid value column --------------------------------------------

/// An encoded intensity (or grid value) column: `kind` selects how `bytes`
/// reads; log16 also carries the two header f64s (1.4).
#[derive(Debug, Clone, PartialEq)]
pub struct IntColumn {
    pub kind: u8,
    pub l0: f64,
    pub step: f64,
    pub bytes: Vec<u8>,
}

/// Encodes an intensity column (1.3). log16 is used when every value is a
/// finite, non-negative f32 and the codes fit in u16; otherwise lossless
/// (f32 words, byte planes, no delta). An empty column is lossless.
pub fn encode_int_column(values: &[f32], rel_error: f64) -> IntColumn {
    let lossless = |v: &[f32]| IntColumn {
        kind: INT_KIND_LOSSLESS,
        l0: 0.0,
        step: 0.0,
        bytes: planes_u32(&v.iter().map(|x| x.to_bits()).collect::<Vec<u32>>()),
    };
    if values.is_empty() || values.iter().any(|v| !v.is_finite() || *v < 0.0) {
        return lossless(values);
    }
    let step = 2.0 * libm::log(1.0 + rel_error);
    let l0 = values
        .iter()
        .filter(|v| **v > 0.0)
        .map(|v| libm::log(f64::from(*v)))
        .fold(f64::INFINITY, f64::min);
    if !l0.is_finite() {
        return lossless(values); // all zeros
    }
    let mut max_code = 0u32;
    let codes: Vec<u32> = values
        .iter()
        .map(|v| {
            if *v == 0.0 {
                0
            } else {
                1u32.saturating_add(libm::round((libm::log(f64::from(*v)) - l0) / step) as u32)
            }
        })
        .collect();
    for c in &codes {
        max_code = max_code.max(*c);
    }
    if max_code > u16::MAX as u32 {
        return lossless(values);
    }
    let codes16: Vec<u16> = codes.iter().map(|c| *c as u16).collect();
    IntColumn {
        kind: INT_KIND_LOG16,
        l0,
        step,
        bytes: planes_u16(&codes16),
    }
}

/// Encodes an intensity column for a builder storage mode: `Lossless` forces
/// kind 0; `Log` tries log16 with the fallback rules of 1.3.
pub fn encode_int_column_mode(values: &[f32], storage: IntensityStorage) -> IntColumn {
    match storage {
        IntensityStorage::Lossless => IntColumn {
            kind: INT_KIND_LOSSLESS,
            l0: 0.0,
            step: 0.0,
            bytes: planes_u32(&values.iter().map(|x| x.to_bits()).collect::<Vec<u32>>()),
        },
        IntensityStorage::Log { rel_error } => encode_int_column(values, rel_error),
    }
}

/// Decodes an intensity (or grid value) column.
pub fn decode_int_column(
    kind: u8,
    n: usize,
    l0: f64,
    step: f64,
    b: &[u8],
) -> Result<Vec<f32>, PackError> {
    match kind {
        INT_KIND_LOSSLESS => {
            if b.len() != n * 4 {
                return Err(PackError::LengthMismatch {
                    need: n * 4,
                    have: b.len(),
                });
            }
            Ok((0..n)
                .map(|i| f32::from_le_bytes([b[i], b[n + i], b[2 * n + i], b[3 * n + i]]))
                .collect())
        }
        INT_KIND_LOG16 => {
            if b.len() != n * 2 {
                return Err(PackError::LengthMismatch {
                    need: n * 2,
                    have: b.len(),
                });
            }
            let codes = unplanes_u16(b, n);
            Ok(codes
                .iter()
                .map(|c| {
                    if *c == 0 {
                        0.0
                    } else {
                        libm::exp(l0 + (f64::from(*c) - 1.0) * step) as f32
                    }
                })
                .collect())
        }
        other => Err(PackError::BadKind(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tiny deterministic generator (no rand dependency): xorshift64+.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
            let mut z = self.0;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
            z ^ (z >> 31)
        }
        fn uniform(&mut self) -> f64 {
            (self.next() >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    #[test]
    fn mz_round_trip_exact_all_kinds_and_sizes() {
        let mut rng = Rng(7);
        for n in [0usize, 1, 2, 100_000] {
            // f32-valued column (also covers 0/1/2 of any kind)
            let f32s: Vec<f64> = (0..n)
                .map(|_| f64::from((rng.uniform() * 2000.0 - 1000.0) as f32))
                .collect();
            let (kind, bytes) = encode_mz_column(&f32s);
            assert_eq!(
                kind, MZ_KIND_F32,
                "f32-exact columns must use kind 1 (n={n})"
            );
            assert_eq!(bytes.len(), n * 4);
            assert_eq!(decode_mz_column(kind, n, &bytes).unwrap(), f32s);

            // f64 column (not f32-exact)
            let f64s: Vec<f64> = (0..n).map(|i| (i as f64) * 1.0000000001 + 500.1).collect();
            if n > 0 {
                let (kind, bytes) = encode_mz_column(&f64s);
                assert_eq!(kind, MZ_KIND_F64);
                assert_eq!(bytes.len(), n * 8);
                assert_eq!(decode_mz_column(kind, n, &bytes).unwrap(), f64s);
            }
        }
    }

    #[test]
    fn mz_kind_choice_special_values() {
        // NaN and infinite force kind 0 and round-trip exactly
        let v = vec![1.5f64, f64::NAN, 2.5, f64::INFINITY];
        let (kind, bytes) = encode_mz_column(&v);
        assert_eq!(kind, MZ_KIND_F64);
        let d = decode_mz_column(kind, v.len(), &bytes).unwrap();
        assert!(d[1].is_nan() && d[3] == f64::INFINITY);
        // one value not f32-exact forces kind 0
        let v = vec![1.0f64, 1.0000000000000002];
        assert_eq!(encode_mz_column(&v).0, MZ_KIND_F64);
        // all exactly f32 (ints, halves) -> kind 1
        let v = vec![1.0f64, 2.0, -3.5, 0.0];
        assert_eq!(encode_mz_column(&v).0, MZ_KIND_F32);
    }

    #[test]
    fn intensity_lossless_round_trip_exact() {
        let mut rng = Rng(11);
        for n in [0usize, 1, 2, 100_000] {
            let v: Vec<f32> = (0..n)
                .map(|_| {
                    let r = rng.next();
                    f32::from_bits((r as u32) & 0x7F7FFFFF) // finite, non-negative bits
                })
                .collect();
            let c = encode_int_column(&v, SCHEME1_REL_ERROR);
            // these can exceed the log16 range; kind 0 then keeps exactness
            let d = decode_int_column(c.kind, n, c.l0, c.step, &c.bytes).unwrap();
            if c.kind == INT_KIND_LOSSLESS {
                assert_eq!(d, v);
            }
        }
        // a known-in-range column must round-trip exactly when lossless
        let v: Vec<f32> = (0..1000).map(|i| 1e-6 * i as f32).collect();
        let c = encode_int_column(&v, 0.0); // e=0: step=0 would divide by zero range
        assert_eq!(c.kind, INT_KIND_LOSSLESS); // range over 1e-6..=1e-3 needs >65535 steps
        assert_eq!(
            decode_int_column(c.kind, v.len(), c.l0, c.step, &c.bytes).unwrap(),
            v
        );
    }

    #[test]
    fn log16_bounds_zeros_and_monotonic() {
        let mut rng = Rng(23);
        let e = SCHEME1_REL_ERROR;
        // 100 000 log-uniform values in [1e-3, 1e12], ~10 % exact zeros
        let v: Vec<f32> = (0..100_000)
            .map(|i| {
                if i % 10 == 0 {
                    0.0
                } else {
                    let u = rng.uniform();
                    (1e-3f64 * (1e12f64 / 1e-3).powf(u)) as f32
                }
            })
            .collect();
        let c = encode_int_column(&v, e);
        assert_eq!(c.kind, INT_KIND_LOG16);
        assert_eq!(c.bytes.len(), v.len() * 2);
        let d = decode_int_column(c.kind, v.len(), c.l0, c.step, &c.bytes).unwrap();
        assert_eq!(d.len(), v.len());
        let bound = e + 2f64.powi(-24) + 1e-15;
        for (orig, dec) in v.iter().zip(d.iter()) {
            if *orig == 0.0 {
                assert_eq!(*dec, 0.0, "zeros must stay exact zeros");
            } else {
                let rel = (f64::from(*dec) / f64::from(*orig) - 1.0).abs();
                assert!(rel <= bound, "orig {orig} decoded {dec}: rel {rel}");
            }
        }
        // codes monotonic in v: re-encode prefixes of sorted distinct values
        let mut uniq: Vec<f32> = v.iter().copied().filter(|x| *x > 0.0).collect();
        uniq.sort_by(|a, b| a.partial_cmp(b).unwrap());
        uniq.dedup();
        let c2 = encode_int_column(&uniq, e);
        assert_eq!(c2.kind, INT_KIND_LOG16);
        let codes = unplanes_u16(&c2.bytes, uniq.len());
        assert!(
            codes.windows(2).all(|w| w[0] <= w[1]),
            "codes must be monotonic"
        );
    }

    #[test]
    fn fallbacks_pick_lossless() {
        // negative, NaN, infinite each force kind 0
        for bad in [-1.0f32, f32::NAN, f32::INFINITY] {
            let v = vec![1.0f32, bad, 2.0];
            assert_eq!(
                encode_int_column(&v, SCHEME1_REL_ERROR).kind,
                INT_KIND_LOSSLESS
            );
        }
        // empty column -> kind 0
        assert_eq!(
            encode_int_column(&[], SCHEME1_REL_ERROR).kind,
            INT_KIND_LOSSLESS
        );
        // range > 65535 codes: 1 and 1e9 with e=0.001 is >2e4 steps? ln(1e9)/ln(1.001)
        let wide = vec![1.0f32, 1e12];
        assert_eq!(encode_int_column(&wide, 1e-5).kind, INT_KIND_LOSSLESS);
        // all-zero column: no positive values -> lossless
        assert_eq!(
            encode_int_column(&[0.0, 0.0], SCHEME1_REL_ERROR).kind,
            INT_KIND_LOSSLESS
        );
    }

    #[test]
    fn determinism_same_input_same_bytes() {
        let v: Vec<f32> = (0..5000).map(|i| 1.0 + (i % 997) as f32).collect();
        let a = encode_int_column(&v, SCHEME1_REL_ERROR);
        let b = encode_int_column(&v, SCHEME1_REL_ERROR);
        assert_eq!(a, b);
        let mz: Vec<f64> = (0..5000).map(|i| 400.0 + i as f64 * 0.0003).collect();
        assert_eq!(encode_mz_column(&mz), encode_mz_column(&mz));
    }

    #[test]
    fn decode_length_and_kind_errors() {
        assert!(matches!(
            decode_mz_column(MZ_KIND_F32, 4, &[0u8; 12]),
            Err(PackError::LengthMismatch { need: 16, have: 12 })
        ));
        assert!(matches!(
            decode_int_column(INT_KIND_LOG16, 4, 0.0, 1.0, &[0u8; 7]),
            Err(PackError::LengthMismatch { need: 8, have: 7 })
        ));
        assert!(matches!(
            decode_mz_column(9, 0, &[]),
            Err(PackError::BadKind(9))
        ));
        assert!(matches!(
            decode_int_column(7, 0, 0.0, 0.0, &[]),
            Err(PackError::BadKind(7))
        ));
    }
}
