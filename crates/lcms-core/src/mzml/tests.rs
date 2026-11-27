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
        &(array(MZ, F64, NONE, &f64_bytes(&[1.0])) + &array(INT, F64, NONE, &i64_bytes(&[2.0]))),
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
        &(array(MZ, F64, NONE, &f64_bytes(&[3.0])) + &array(INT, F64, NONE, &i64_bytes(&[4.0]))),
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
        &(array(MZ, F64, NONE, &f64_bytes(&[1.0])) + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
    );
    let b = spectrum(
        "1",
        "MS:1000128",
        "30",
        Some("UO:0000010"),
        &(array(MZ, F64, NONE, &f64_bytes(&[1.0])) + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
    );
    let c = spectrum(
        "1",
        "MS:1000128",
        "5",
        None, // no unit => minutes (C++ default)
        &(array(MZ, F64, NONE, &f64_bytes(&[1.0])) + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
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

const NUM_LINEAR: &str = "MS:1002312";
const NUM_PIC: &str = "MS:1002313";
const NUM_SLOF: &str = "MS:1002314";

fn numpress_array(kind: &str, numpress: &str, comp: &str, data: &[u8]) -> String {
    format!(
        "<binaryDataArray><cvParam accession=\"{kind}\"/>\
         <cvParam accession=\"{numpress}\"/><cvParam accession=\"{comp}\"/>\
         <binary>{}</binary></binaryDataArray>",
        b64(data)
    )
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-6 * b.abs().max(1.0)
}

fn encode_int_half_bytes(x: u32, out: &mut [u8], len: &mut usize) {
    let mask = 0xf000_0000u32;
    let init = x & mask;
    let start = *len;
    if init == 0 {
        let mut l = 8usize;
        for i in 0..8 {
            if x & (mask >> (4 * i)) != 0 {
                l = i;
                break;
            }
        }
        out[start] = l as u8;
        for i in l..8 {
            out[start + 1 + i - l] = (x >> (4 * (i - l))) as u8;
        }
        *len += 1 + 8 - l;
    } else if init == mask {
        let mut l = 7usize;
        for i in 0..8 {
            if x & (mask >> (4 * i)) != (mask >> (4 * i)) {
                l = i;
                break;
            }
        }
        out[start] = (l + 8) as u8;
        for i in l..8 {
            out[start + 1 + i - l] = (x >> (4 * (i - l))) as u8;
        }
        *len += 1 + 8 - l;
    } else {
        out[start] = 0;
        for i in 0..8 {
            out[start + 1 + i] = (x >> (4 * i)) as u8;
        }
        *len += 9;
    }
}

fn flush_pic_half_bytes(half: &mut [u8; 10], len: &mut usize, out: &mut Vec<u8>) {
    let mut hbi = 1;
    while hbi < *len {
        out.push((half[hbi - 1] << 4) | (half[hbi] & 0xf));
        hbi += 2;
    }
    if !(*len).is_multiple_of(2) {
        half[0] = half[*len - 1];
        *len = 1;
    } else {
        *len = 0;
    }
}

fn encode_numpress_pic_test(data: &[f64]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut half = [0u8; 10];
    let mut len = 0usize;
    for &x in data {
        encode_int_half_bytes(x.round() as u32, &mut half, &mut len);
        flush_pic_half_bytes(&mut half, &mut len, &mut out);
    }
    if len == 1 {
        out.push(half[0] << 4);
    }
    out
}

fn encode_numpress_linear_test(data: &[f64], fixed_point: f64) -> Vec<u8> {
    let mut out = fixed_point.to_be_bytes().to_vec();
    if data.is_empty() {
        return out;
    }
    let mut ints = [0i64, (data[0] * fixed_point + 0.5) as i64, 0i64];
    out.extend_from_slice(&(ints[1] as u32).to_le_bytes());
    if data.len() == 1 {
        return out;
    }
    ints[2] = (data[1] * fixed_point + 0.5) as i64;
    out.extend_from_slice(&(ints[2] as u32).to_le_bytes());
    let mut half = [0u8; 10];
    let mut len = 0usize;
    for &x in &data[2..] {
        ints[0] = ints[1];
        ints[1] = ints[2];
        ints[2] = (x * fixed_point + 0.5) as i64;
        let extrapol = ints[1] + (ints[1] - ints[0]);
        let diff = ints[2] - extrapol;
        encode_int_half_bytes(diff as u32, &mut half, &mut len);
        flush_pic_half_bytes(&mut half, &mut len, &mut out);
    }
    if len == 1 {
        out.push(half[0] << 4);
    }
    out
}

fn encode_numpress_slof_test(data: &[f64], fixed_point: f64) -> Vec<u8> {
    let mut out = fixed_point.to_be_bytes().to_vec();
    for &x in data {
        let y = ((x + 1.0).ln() * fixed_point + 0.5) as u16;
        out.extend_from_slice(&y.to_le_bytes());
    }
    out
}

#[test]
fn numpress_linear_zlib_roundtrips() {
    let mz = [100.25, 200.5, 1000.75];
    let int = [1.5f32, 2.25, 3.0];
    let int64 = int.iter().map(|&x| x as f64).collect::<Vec<f64>>();
    let sp = spectrum(
        "1",
        "MS:1000127",
        "1",
        Some("UO:0000031"),
        &(numpress_array(
            MZ,
            NUM_LINEAR,
            ZLIB,
            &zlib_bytes(&encode_numpress_linear_test(&mz, 1000.0)),
        ) + &numpress_array(
            INT,
            NUM_LINEAR,
            ZLIB,
            &zlib_bytes(&encode_numpress_linear_test(&int64, 1000.0)),
        )),
    );
    let xml = doc(&sp, "");
    let mut r = reader_of(&xml);
    let scan = r.next_scan().unwrap().unwrap();
    assert!(mz.iter().zip(scan.mz.iter()).all(|(a, b)| close(*a, *b)));
    assert!(int
        .iter()
        .zip(scan.intensity.iter())
        .all(|(a, b)| close(*a as f64, *b as f64)));
}

#[test]
fn numpress_pic_roundtrips() {
    let mz = [100.0, 200.0, 300.0];
    let int = [1.0f32, 2.0, 3.0];
    let sp = spectrum(
        "1",
        "MS:1000127",
        "1",
        Some("UO:0000031"),
        &(numpress_array(MZ, NUM_PIC, NONE, &encode_numpress_pic_test(&mz))
            + &numpress_array(
                INT,
                NUM_PIC,
                NONE,
                &encode_numpress_pic_test(&int.iter().map(|&x| x as f64).collect::<Vec<f64>>()),
            )),
    );
    let xml = doc(&sp, "");
    let mut r = reader_of(&xml);
    let scan = r.next_scan().unwrap().unwrap();
    assert_eq!(scan.mz, mz);
    assert_eq!(scan.intensity, int);
}

#[test]
fn numpress_slof_roundtrips() {
    let int = [0.0f32, 1.0, 123.5];
    let int64 = int.iter().map(|&x| x as f64).collect::<Vec<f64>>();
    let sp = spectrum(
        "1",
        "MS:1000127",
        "1",
        Some("UO:0000031"),
        &(numpress_array(
            MZ,
            NUM_PIC,
            NONE,
            &encode_numpress_pic_test(&[1.0, 2.0, 3.0]),
        ) + &numpress_array(
            INT,
            NUM_SLOF,
            NONE,
            &encode_numpress_slof_test(&int64, 10000.0),
        )),
    );
    let xml = doc(&sp, "");
    let mut r = reader_of(&xml);
    let scan = r.next_scan().unwrap().unwrap();
    assert!(int
        .iter()
        .zip(scan.intensity.iter())
        .all(|(a, b)| (*a as f64 - *b as f64).abs() <= 0.01));
}

// Bytes and decoded values from the compiled reference
// (lcmsWorld/src/mzParser/MSNumpress.cpp, x86-64, optimal fixed points).
const REF_LINEAR: &str =
    "4138412f00000000f6d7e825b200e9255ac22973e02ae481fd01d7019710c6a9d68e0bcdc3ef70";
#[allow(clippy::excessive_precision)] // verbatim %.17g output of the reference
const REF_LINEAR_VALUES: [f64; 8] = [
    400.12344995536478,
    400.13001029850568,
    400.13701982509525,
    401.50000031455426,
    401.50632977488613,
    650.2500001572771,
    650.19999987417827,
    1999.9876499715958,
];
const REF_PIC: &str = "8716116ff400013042e1187a03e573";
const REF_PIC_VALUES: [f64; 8] = [0.0, 1.0, 17.0, 255.0, 4096.0, 123456.0, 98765432.0, 3.0];
const REF_SLOF: &str = "40ad92000000000000008c0d4c47fe8744ccf6ff9c372600";
#[allow(clippy::excessive_precision)] // verbatim %.17g output of the reference
const REF_SLOF_VALUES: [f64; 8] = [
    0.0,
    1.4998940444226081,
    123.23722795551537,
    9875.2325153220991,
    1000076.2917861221,
    33000098.5490277,
    41.998381845584746,
    0.010090196285550634,
];

fn unhex(h: &str) -> Vec<u8> {
    (0..h.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&h[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn numpress_decoders_match_the_reference_bytes() {
    assert_eq!(
        decode_numpress_linear(&unhex(REF_LINEAR)).unwrap(),
        REF_LINEAR_VALUES
    );
    assert_eq!(
        decode_numpress_pic(&unhex(REF_PIC)).unwrap(),
        REF_PIC_VALUES
    );
    let slof = decode_numpress_slof(&unhex(REF_SLOF)).unwrap();
    assert_eq!(slof.len(), REF_SLOF_VALUES.len());
    for (a, b) in slof.iter().zip(REF_SLOF_VALUES.iter()) {
        // exp() may differ by an ulp between C and Rust/WASM maths libraries
        assert!((a - b).abs() <= 1e-14 * b.abs().max(1.0), "{a} vs {b}");
    }
}

#[test]
fn numpress_test_encoders_match_the_reference_bytes() {
    let fp_lin = fixed_point_at(&unhex(REF_LINEAR), 0);
    let fp_slof = fixed_point_at(&unhex(REF_SLOF), 0);
    assert!(fp_lin > 1e5 && fp_slof > 1e3, "{fp_lin} {fp_slof}");
    let mz = [
        400.12345, 400.13001, 400.13702, 401.5, 401.50633, 650.25, 650.2, 1999.98765,
    ];
    assert_eq!(encode_numpress_linear_test(&mz, fp_lin), unhex(REF_LINEAR));
    assert_eq!(encode_numpress_pic_test(&REF_PIC_VALUES), unhex(REF_PIC));
    let sl = [0.0, 1.5, 123.25, 9876.5, 1e6, 3.3e7, 42.0, 0.01];
    assert_eq!(encode_numpress_slof_test(&sl, fp_slof), unhex(REF_SLOF));
}

#[test]
fn numpress_followed_by_zlib_terms_inflate_first() {
    // MS:1002746 (linear + zlib) and MS:1002748 (slof + zlib), as msconvert
    // writes them: no separate MS:1000574 term
    let arr = |kind: &str, acc: &str, data: &[u8]| {
        format!(
            "<binaryDataArray><cvParam accession=\"{kind}\"/>\
             <cvParam accession=\"{acc}\"/><binary>{}</binary></binaryDataArray>",
            b64(&zlib_bytes(data))
        )
    };
    let sp = spectrum(
        "1",
        "MS:1000127",
        "1",
        Some("UO:0000031"),
        &(arr(MZ, "MS:1002746", &unhex(REF_LINEAR)) + &arr(INT, "MS:1002748", &unhex(REF_SLOF))),
    );
    let xml = doc(&sp, "");
    let mut r = reader_of(&xml);
    let scan = r.next_scan().unwrap().unwrap();
    // the reader sorts points by m/z (650.25 comes before 650.2 in the input)
    let mut want: Vec<(f64, f32)> = REF_LINEAR_VALUES
        .iter()
        .zip(REF_SLOF_VALUES.iter())
        .map(|(m, i)| (*m, *i as f32))
        .collect();
    want.sort_by(|a, b| a.0.total_cmp(&b.0));
    let got: Vec<(f64, f32)> = scan
        .mz
        .iter()
        .copied()
        .zip(scan.intensity.iter().copied())
        .collect();
    assert_eq!(got, want);
}

#[test]
fn numpress_zlib_by_name_when_the_accession_is_unknown() {
    let sp = spectrum(
        "1",
        "MS:1000127",
        "1",
        Some("UO:0000031"),
        &(format!(
            "<binaryDataArray><cvParam accession=\"{MZ}\"/><cvParam accession=\"MS:1009998\" \
             name=\"MS-Numpress linear prediction compression followed by zlib compression\"/>\
             <binary>{}</binary></binaryDataArray>",
            b64(&zlib_bytes(&unhex(REF_LINEAR)))
        ) + &array(INT, F64, NONE, &i64_bytes(&[1.0; 8]))),
    );
    let xml = doc(&sp, "");
    let mut r = reader_of(&xml);
    let mut want = REF_LINEAR_VALUES.to_vec();
    want.sort_by(f64::total_cmp);
    assert_eq!(r.next_scan().unwrap().unwrap().mz, want);
}

#[test]
fn unsupported_numpress_variant_is_an_error() {
    let sp = spectrum(
        "1",
        "MS:1000127",
        "1",
        Some("UO:0000031"),
        &(format!(
            "<binaryDataArray><cvParam accession=\"{MZ}\"/><cvParam accession=\"MS:1009999\" name=\"MS-Numpress future compression\"/><binary>{}</binary></binaryDataArray>",
            b64(&[1u8, 2, 3, 4])
        ) + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
    );
    let xml = doc(&sp, "");
    let mut r = reader_of(&xml);
    let err = r.next_scan().unwrap_err();
    assert!(matches!(
        err,
        MzmlError::Numpress {
            spectrum_index: 0,
            ..
        }
    ));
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
        &(array(MZ, F64, NONE, &f64_bytes(&[1.0])) + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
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
        &(array(MZ, F64, NONE, &f64_bytes(&[1.0])) + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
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
        &(array(MZ, F64, NONE, &f64_bytes(&[1.0])) + &array(INT, F64, NONE, &i64_bytes(&[1.0]))),
    );
    let xml = doc(&sp, "");
    let mut r = reader_of(&xml);
    assert!(r.next_scan().unwrap().is_none());
}
