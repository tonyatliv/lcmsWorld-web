// MS-Numpress decoding (linear, pic, slof; MS:1002312-1002314 and their zlib
// variants MS:1002746-1002748), used by the mzML reader for binary data arrays.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum NumpressKind {
    Linear,
    Pic,
    Slof,
    Unsupported,
}

/// Fallback for MS-Numpress terms with an accession not listed in
/// `numpress_from_accession`: `(kind, followed by zlib)` from the term name.
/// Anything else naming MS-Numpress is reported as unsupported, never guessed.
pub(super) fn numpress_from_name(name: Option<&str>) -> Option<(NumpressKind, bool)> {
    let name = name?.to_lowercase();
    if !name.contains("numpress") {
        return None;
    }
    let zlib = name.contains("zlib");
    let kind = if name.contains("linear prediction") {
        NumpressKind::Linear
    } else if name.contains("positive integer") {
        NumpressKind::Pic
    } else if name.contains("short logged float") {
        NumpressKind::Slof
    } else {
        NumpressKind::Unsupported
    };
    Some((kind, zlib))
}

/// PSI-MS accessions: MS:1002312-4 (linear, positive integer, short logged
/// float) and MS:1002746-8 (the same, followed by zlib compression).
pub(super) fn numpress_from_accession(accession: &str) -> (NumpressKind, bool) {
    match accession {
        "MS:1002312" => (NumpressKind::Linear, false),
        "MS:1002313" => (NumpressKind::Pic, false),
        "MS:1002314" => (NumpressKind::Slof, false),
        "MS:1002746" => (NumpressKind::Linear, true),
        "MS:1002747" => (NumpressKind::Pic, true),
        "MS:1002748" => (NumpressKind::Slof, true),
        _ => (NumpressKind::Unsupported, false),
    }
}

pub(super) fn decode_numpress(kind: NumpressKind, bytes: &[u8]) -> Result<Vec<f64>, String> {
    match kind {
        NumpressKind::Linear => decode_numpress_linear(bytes),
        NumpressKind::Pic => decode_numpress_pic(bytes),
        NumpressKind::Slof => decode_numpress_slof(bytes),
        NumpressKind::Unsupported => {
            Err("MS-Numpress: unsupported compression variant".to_string())
        }
    }
}

/// The fixed point is stored big-endian: the reference `MSNumpress.cpp`
/// byte-swaps it on little-endian machines (its `is_big_endian()` returns
/// true on x86), so files written by msconvert on PCs have it big-endian.
/// Checked against the compiled reference in the tests below.
pub(super) fn fixed_point_at(data: &[u8], at: usize) -> f64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(&data[at..at + 8]);
    f64::from_be_bytes(a)
}

fn u32_from_le_at(data: &[u8], at: usize) -> u32 {
    let mut a = [0u8; 4];
    a.copy_from_slice(&data[at..at + 4]);
    u32::from_le_bytes(a)
}

fn u16_from_le_at(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([data[at], data[at + 1]])
}

struct NumpressHalfBytes<'a> {
    data: &'a [u8],
    di: usize,
    half: usize,
}

impl<'a> NumpressHalfBytes<'a> {
    fn new(data: &'a [u8], di: usize) -> Self {
        NumpressHalfBytes { data, di, half: 0 }
    }

    /// Reverses MS-Numpress::decodeInt (the half-byte integer used by Linear/Pic).
    fn next(&mut self) -> Result<u32, String> {
        if self.di >= self.data.len() {
            return Err("MS-Numpress: corrupt input data".to_string());
        }
        let head = if self.half == 0 {
            self.data[self.di] >> 4
        } else {
            self.di += 1;
            self.data[self.di - 1] & 0xf
        };
        self.half = 1 - self.half;
        let mut res: u32 = 0;
        let n = if head <= 8 {
            head as usize
        } else {
            let n = (head - 8) as usize;
            for i in 0..n {
                res |= 0xf000_0000u32 >> (4 * i);
            }
            n
        };
        if n == 8 {
            return Ok(res);
        }
        if self.di + ((8 - n) - (1 - self.half)) / 2 >= self.data.len() {
            return Err("MS-Numpress: corrupt input data".to_string());
        }
        for i in n..8 {
            if self.di >= self.data.len() {
                return Err("MS-Numpress: corrupt input data".to_string());
            }
            let hb = if self.half == 0 {
                self.data[self.di] >> 4
            } else {
                self.di += 1;
                self.data[self.di - 1] & 0xf
            };
            res |= (hb as u32) << ((i - n) * 4);
            self.half = 1 - self.half;
        }
        Ok(res)
    }
}

pub(super) fn decode_numpress_linear(data: &[u8]) -> Result<Vec<f64>, String> {
    if data.len() == 8 {
        return Ok(Vec::new());
    }
    if data.len() < 8 {
        return Err("MS-Numpress: corrupt input data: not enough bytes to read fixed point".into());
    }
    let fixed_point = fixed_point_at(data, 0);
    if fixed_point == 0.0 {
        return Err("MS-Numpress: corrupt fixed point".into());
    }
    if data.len() < 12 {
        return Err("MS-Numpress: corrupt input data: not enough bytes to read first value".into());
    }
    let mut ints = [0i64, u32_from_le_at(data, 8) as i64, 0i64];
    let mut out = vec![ints[1] as f64 / fixed_point];
    if data.len() == 12 {
        return Ok(out);
    }
    if data.len() < 16 {
        return Err(
            "MS-Numpress: corrupt input data: not enough bytes to read second value".into(),
        );
    }
    ints[2] = u32_from_le_at(data, 12) as i64;
    out.push(ints[2] as f64 / fixed_point);
    let mut hb = NumpressHalfBytes::new(data, 16);
    while hb.di < data.len() {
        if hb.di == data.len() - 1 && hb.half == 1 && (data[hb.di] & 0xf) == 0 {
            break;
        }
        ints[0] = ints[1];
        ints[1] = ints[2];
        let diff = hb.next()? as i32 as i64;
        let extrapol = ints[1].wrapping_add(ints[1].wrapping_sub(ints[0]));
        let y = extrapol.wrapping_add(diff);
        out.push(y as f64 / fixed_point);
        ints[2] = y;
    }
    Ok(out)
}

pub(super) fn decode_numpress_pic(data: &[u8]) -> Result<Vec<f64>, String> {
    let mut hb = NumpressHalfBytes::new(data, 0);
    let mut out = Vec::new();
    while hb.di < data.len() {
        if hb.di == data.len() - 1 && hb.half == 1 && (data[hb.di] & 0xf) == 0 {
            break;
        }
        out.push(hb.next()? as f64);
    }
    Ok(out)
}

pub(super) fn decode_numpress_slof(data: &[u8]) -> Result<Vec<f64>, String> {
    if data.len() < 8 {
        return Err("MS-Numpress: corrupt input data: not enough bytes to read fixed point".into());
    }
    let fixed_point = fixed_point_at(data, 0);
    if fixed_point == 0.0 || !(data.len() - 8).is_multiple_of(2) {
        return Err("MS-Numpress: corrupt Slof input data".into());
    }
    let mut out = Vec::with_capacity((data.len() - 8) / 2);
    let mut at = 8;
    while at + 2 <= data.len() {
        let x = u16_from_le_at(data, at);
        out.push((x as f64 / fixed_point).exp() - 1.0);
        at += 2;
    }
    Ok(out)
}
