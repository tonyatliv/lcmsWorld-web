use super::*;
use crate::consts;

fn unhex(s: &str) -> Vec<u8> {
    let s: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    (0..s.len() / 2)
        .map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap())
        .collect()
}

fn sample_header() -> Header {
    Header {
        version: consts::FORMAT_VERSION,
        header_size: consts::HEADER_SIZE as u32,
        directory_offset: 4096,
        directory_length: 32,
        section_count: 1,
        file_length: 4128,
        flags: FLAG_BUILD_COMPLETE,
        tail_offset: 4096,
        minor_version: 0, // K2b: a pre-K2b file has 0 here
        generation: 0,    // MS2 plan 1.3: 0 here keeps the golden hex (all-zero tail)
        dir_crc32: 0,
    }
}

#[test]
fn header_round_trip() {
    let h = sample_header();
    let b = h.encode();
    assert_eq!(b.len(), consts::HEADER_SIZE);
    assert_eq!(Header::decode(&b).unwrap(), h);
}

#[test]
fn header_golden_hex() {
    // Hand-built from B4: magic, version 1, header_size 64, dir 4096/32, 1 section,
    // file_length 4128, flags 1, tail 4096, 12 reserved zero bytes.
    let hex = "4c434d5357454200 \
               01000000 40000000 \
               0010000000000000 20000000 01000000 \
               2010000000000000 01000000 \
               0010000000000000 \
               000000000000000000000000";
    let expected = unhex(hex);
    assert_eq!(sample_header().encode(), expected);
    let d = Header::decode(&expected).unwrap();
    assert_eq!(d.directory_offset, 4096);
    assert_eq!(d.file_length, 4128);
    assert_eq!(d.tail_offset, 4096);
}

#[test]
fn header_bad_magic() {
    let mut b = sample_header().encode();
    b[0] = b'X';
    assert!(matches!(Header::decode(&b), Err(FormatError::BadMagic)));
}

#[test]
fn header_bad_version() {
    let mut b = sample_header().encode();
    b[8] = 2;
    assert!(matches!(
        Header::decode(&b),
        Err(FormatError::NeedsNewerViewer(2))
    ));
    assert_eq!(
        format!("{}", FormatError::NeedsNewerViewer(2)),
        "this file needs a newer viewer (format 2)"
    );
}

#[test]
fn header_minor_version_any_is_accepted() {
    // K2b rule A1: ANY minor version of a known major version opens.
    let mut b = sample_header().encode();
    let off = 52; // magic8 ver4 hdrsz4 dir8 dirlen4 sec4 flen8 flags4 tail8 = 52
    b[off] = 7;
    b[off + 1] = 0;
    let d = Header::decode(&b).unwrap();
    assert_eq!(d.minor_version, 7);
}

#[test]
fn header_bad_header_size() {
    let mut b = sample_header().encode();
    b[12] = 32;
    assert!(matches!(
        Header::decode(&b),
        Err(FormatError::BadHeaderSize(32))
    ));
}

#[test]
fn header_truncated_never_panics() {
    let b = sample_header().encode();
    for cut in 0..b.len() {
        assert!(Header::decode(&b[..cut]).is_err(), "cut {cut} accepted");
    }
}

#[test]
fn direntry_round_trip_and_dir() {
    let entries = vec![
        DirEntry {
            tag: TAG_META,
            encoding: ENCODING_RAW,
            offset: 1000,
            length: 512,
            raw_length: 512,
        },
        DirEntry {
            tag: TAG_TIDX,
            encoding: ENCODING_ZLIB,
            offset: 1512,
            length: 400,
            raw_length: 8016,
        },
    ];
    let b = encode_dir(&entries);
    assert_eq!(b.len(), 64);
    assert_eq!(decode_dir(&b).unwrap(), entries);
    assert!(decode_dir(&b[..63]).is_err());
    assert!(decode_dir(&b[..62]).is_err());
}

#[test]
fn direntry_bad_encoding() {
    let mut b = DirEntry {
        tag: TAG_META,
        encoding: ENCODING_RAW,
        offset: 0,
        length: 0,
        raw_length: 0,
    }
    .encode();
    b[4] = 9;
    assert!(matches!(
        DirEntry::decode(&b),
        Err(FormatError::BadEncoding(9))
    ));
}

fn meta_samples() -> Meta {
    Meta {
        storage: None,
        mobility: None,
        format_version: consts::FORMAT_VERSION,
        builder: "lcms-core 0.1.0".to_string(),
        source: MetaSource {
            name: "x.mzML".to_string(),
            size_bytes: 341_000_000,
        },
        options: MetaOptions {
            min_intensity: Some(1.5),
            ms_level: 1,
        },
        faithful: true,
        spectrum_mode: SpectrumMode::Profile,
        mz_min: 100.5,
        mz_max: 1200.25,
        rt_min: 0.0,
        rt_max: 1800.0,
        intensity_max: 4.2e6,
        scan_count: 5002,
        point_count: 60_000_000,
        grid_w: consts::GRID_W as u32,
        grid_h: consts::GRID_H as u32,
        leaf_max_points: consts::LEAF_MAX_POINTS as u32,
        gap_mz: 0.03,
        provisional: None,
        acquisition: None,
        ms1_selection: None,
        ms2: None,
    }
}

#[test]
fn meta_round_trip() {
    let m = meta_samples();
    let b = m.encode().unwrap();
    assert_eq!(Meta::decode(&b).unwrap(), m);
    // null min_intensity round-trips as None
    let mut m2 = m.clone();
    m2.options.min_intensity = None;
    m2.spectrum_mode = SpectrumMode::Mixed;
    m2.faithful = false;
    let b2 = m2.encode().unwrap();
    assert_eq!(Meta::decode(&b2).unwrap(), m2);
    let text = String::from_utf8(b2).unwrap();
    assert!(text.contains("\"spectrum_mode\":\"mixed\""));
    assert!(text.contains("\"min_intensity\":null"));
}

#[test]
fn meta_missing_key_errors() {
    assert!(Meta::decode(br#"{"format_version":1}"#).is_err());
    assert!(Meta::decode(b"not json").is_err());
}

#[test]
fn header_round_trip_keeps_generation_and_crc() {
    let mut h = sample_header();
    h.minor_version = consts::FORMAT_MINOR;
    h.generation = 4;
    h.dir_crc32 = 0xDEAD_BEEF;
    let b = h.encode();
    assert_eq!(Header::decode(&b).unwrap(), h);
    // offsets: minor 52, generation 56, dir_crc32 60 (MS2 plan 1.3)
    assert_eq!(&b[56..60], &4u32.to_le_bytes());
    assert_eq!(&b[60..64], &0xDEAD_BEEFu32.to_le_bytes());
}

#[test]
fn crc32_standard_check_value() {
    assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    assert_eq!(crc32(b""), 0);
}

#[test]
fn meta_without_new_keys_decodes_and_unknown_keys_are_ignored() {
    let m = meta_samples();
    let b = m.encode().unwrap();
    let d = Meta::decode(&b).unwrap();
    assert!(d.acquisition.is_none() && d.ms1_selection.is_none() && d.ms2.is_none());
    // an unknown extra key must not break the decoder
    let text = String::from_utf8(b.clone()).unwrap();
    let extended = text.replacen(
        "\"format_version\"",
        "\"future_key\":{\"a\":1},\"format_version\"",
        1,
    );
    let d2 = Meta::decode(extended.as_bytes()).unwrap();
    assert_eq!(d2, m);
}

#[test]
fn meta_ms2_new_keys_round_trip() {
    let mut m = meta_samples();
    m.acquisition = Some(MetaAcquisition {
        status: "complete".to_string(),
        scan_range: Some([350.0, 1800.0]),
        planned_rt_max: Some(7200.0),
    });
    m.ms1_selection = Some(MetaMs1Selection {
        key: "FTMS + p NSI Full ms [350.0000-1800.0000]".to_string(),
        kept: 8530,
        skipped: 8529,
        others: [(
            "FTMS - p NSI Full ms [350.0000-1800.0000]".to_string(),
            8529,
        )]
        .into_iter()
        .collect(),
    });
    m.ms2 = Some(MetaMs2 {
        acquisition: Ms2Acquisition::Dda,
        peaks: Ms2PeaksMode::Top,
        top_n: Some(20),
        window_mz: 100.0,
        spectra: 78836,
        peaks_source: 170_000_000,
        peaks_stored: 12_000_000,
    });
    let b = m.encode().unwrap();
    assert_eq!(Meta::decode(&b).unwrap(), m);
    let text = String::from_utf8(b).unwrap();
    assert!(text.contains("\"acquisition\":\"dda\""));
    assert!(text.contains("\"peaks\":\"top\""));
    assert!(text.contains("\"status\":\"complete\""));
}

#[test]
fn sids_round_trip_and_rules() {
    let items = vec![
        NativeId {
            spectrum_index: 0,
            id: b"controllerType=0 controllerNumber=1 scan=1".to_vec(),
        },
        NativeId {
            spectrum_index: 5,
            id: "id with é (two bytes)".as_bytes().to_vec(),
        },
        NativeId {
            spectrum_index: 9000,
            id: vec![],
        },
    ];
    let b = encode_sids(&items);
    assert_eq!(decode_sids(&b).unwrap(), items);
    assert!(decode_sids(&b[..b.len() - 1]).is_err());
    // not ascending / duplicate index
    let bad = encode_sids(&[items[1].clone(), items[0].clone()]);
    assert!(matches!(
        decode_sids(&bad),
        Err(FormatError::NotSorted { .. })
    ));
    let dup = encode_sids(&[items[0].clone(), items[0].clone()]);
    assert!(matches!(
        decode_sids(&dup),
        Err(FormatError::NotSorted { .. })
    ));
    // a non-zero record_size is refused for the variable-length section
    let mut padded = b.clone();
    padded[4] = 8;
    assert!(matches!(
        decode_sids(&padded),
        Err(FormatError::BadRecordSize { .. })
    ));
}

fn sample_m2ix() -> Ms2Record {
    Ms2Record {
        rt: 1234.5,
        precursor_mz: 456.78,
        iso_lo: 455.78,
        iso_hi: 457.78,
        spectrum_index: 17,
        parent_index: 3,
        window: MS2_NO_WINDOW,
        charge: 2,
        flags: MS2_FLAG_CENTROID | MS2_FLAG_PEAKS,
        block: 9,
        first_peak: 4096,
        n_peaks: 20,
        collision_energy: f32::NAN,
        precursor_intensity: 1.5e6,
    }
}

#[test]
fn m2ix_round_trip() {
    let records = vec![
        sample_m2ix(),
        Ms2Record {
            precursor_mz: f64::NAN,
            iso_lo: f32::NAN,
            iso_hi: f32::NAN,
            parent_index: MS2_NO_PARENT,
            window: 3,
            charge: 0,
            flags: MS2_FLAG_TARGET,
            block: MS2_NO_BLOCK,
            first_peak: 0,
            n_peaks: 0,
            precursor_intensity: f32::NAN,
            ..sample_m2ix()
        },
    ];
    let b = encode_m2ix(&records);
    assert_eq!(b.len(), 8 + 2 * 56);
    let d = decode_m2ix(&b).unwrap();
    assert_eq!(d.len(), 2);
    for (a, e) in d.iter().zip(&records) {
        assert_eq!(a.rt.to_bits(), e.rt.to_bits());
        assert_eq!(a.precursor_mz.to_bits(), e.precursor_mz.to_bits());
        assert_eq!(a.iso_lo.to_bits(), e.iso_lo.to_bits());
        assert_eq!(a.collision_energy.to_bits(), e.collision_energy.to_bits());
        assert_eq!(a.spectrum_index, e.spectrum_index);
        assert_eq!(a.parent_index, e.parent_index);
        assert_eq!(a.window, e.window);
        assert_eq!(a.charge, e.charge);
        assert_eq!(a.flags, e.flags);
        assert_eq!(a.block, e.block);
        assert_eq!(a.first_peak, e.first_peak);
        assert_eq!(a.n_peaks, e.n_peaks);
    }
    assert!(decode_m2ix(&b[..b.len() - 1]).is_err());
}

#[test]
fn m2ix_padded_record_size_decodes_the_same() {
    // record_size 64 (8 unknown bytes per record) must decode (K2b rule A2).
    let records = vec![sample_m2ix()];
    let plain = encode_m2ix(&records);
    let mut padded = plain[..8].to_vec();
    padded[4] = 64;
    for r in &records {
        padded.extend_from_slice(&r.encode());
        padded.extend_from_slice(&[0u8; 8]);
    }
    let d = decode_m2ix(&padded).unwrap();
    assert_eq!(d[0].rt.to_bits(), records[0].rt.to_bits());
    assert_eq!(
        d[0].collision_energy.to_bits(),
        records[0].collision_energy.to_bits()
    );
    assert_eq!(d[0].flags, records[0].flags);
    // smaller record size refused
    let mut small = plain.clone();
    small[4] = 48;
    assert!(matches!(
        decode_m2ix(&small),
        Err(FormatError::BadRecordSize {
            section: "M2IX",
            expected: 56,
            got: 48
        })
    ));
}

#[test]
fn m2wn_round_trip() {
    let windows = vec![
        DiaWindow {
            lo: 400.0,
            hi: 420.0,
        },
        DiaWindow {
            lo: 420.0,
            hi: 440.0,
        },
    ];
    let b = encode_m2wn(&windows);
    assert_eq!(b.len(), 8 + 2 * 16);
    assert_eq!(decode_m2wn(&b).unwrap(), windows);
    assert!(decode_m2wn(&b[..b.len() - 2]).is_err());
}

#[test]
fn m2bk_round_trip() {
    let blocks = vec![
        Ms2Block {
            offset: 1_099_511_627_776,
            length: 123_456,
            raw_length: 654_321,
            first_spectrum: 0,
            spectrum_count: 2048,
            peak_count: 999_999,
            encoding: 1,
        },
        Ms2Block {
            offset: 0,
            length: 0,
            raw_length: 0,
            first_spectrum: 2048,
            spectrum_count: 1,
            peak_count: 1,
            encoding: 0,
        },
    ];
    let b = encode_m2bk(&blocks);
    assert_eq!(b.len(), 8 + 2 * 32);
    assert_eq!(&b[8 + 32 - 3..8 + 32], &[0, 0, 0]); // 3 zero bytes
    assert_eq!(decode_m2bk(&b).unwrap(), blocks);
    assert!(decode_m2bk(&b[..b.len() - 1]).is_err());
}

fn sample_tile_record() -> TileRecord {
    TileRecord {
        offset: 1_099_511_627_776, // > 2^40, exercises u64
        length: 12_345,
        raw_length: 54_321,
        kind: TILE_KIND_GRID,
        encoding: 1,
        level: 3,
        first_child: 7,
        child_count: 4,
        grid_w: consts::GRID_W,
        grid_h: 40,
        mz_min: 100.5,
        mz_max: 999.75,
        rt_min: 12.25,
        rt_max: 60.5,
        max_intensity: 1.5e7,
        n_points: 987_654,
    }
}

#[test]
fn tidx_padded_record_size_decodes_the_same() {
    // K2b rule A2: record_size 96 (16 extra padding bytes per record) must
    // decode to exactly the same records as the unpadded section.
    let records = vec![sample_tile_record(), {
        let mut r = sample_tile_record();
        r.kind = TILE_KIND_EXACT;
        r.child_count = 0;
        r.first_child = NO_CHILD;
        r
    }];
    let plain = encode_tidx(1, &records);
    let mut padded: Vec<u8> = plain[..16].to_vec();
    padded[8] = 96; // record_size
    padded[12] = 0;
    for r in &records {
        padded.extend_from_slice(&r.encode());
        padded.extend_from_slice(&[0u8; 16]); // future fields
    }
    let (roots, decoded) = decode_tidx(&padded).unwrap();
    assert_eq!(roots, 1);
    assert_eq!(decoded, records);
}

#[test]
fn tidx_round_trip() {
    let records = vec![
        sample_tile_record(),
        TileRecord {
            first_child: NO_CHILD,
            child_count: 0,
            kind: TILE_KIND_EXACT,
            ..sample_tile_record()
        },
    ];
    let b = encode_tidx(1, &records);
    assert_eq!(b.len(), 16 + 2 * consts::TIDX_RECORD_SIZE as usize);
    let (roots, decoded) = decode_tidx(&b).unwrap();
    assert_eq!(roots, 1);
    assert_eq!(decoded, records);
}

#[test]
fn tidx_bad_inputs() {
    let good = encode_tidx(1, &[sample_tile_record()]);
    // truncated record
    assert!(decode_tidx(&good[..good.len() - 1]).is_err());
    // wrong declared tile_count
    let mut b = good.clone();
    b[0] = 2;
    assert!(decode_tidx(&b).is_err());
    // wrong record_size
    let mut b = good.clone();
    b[8] = 64;
    assert!(matches!(
        decode_tidx(&b),
        Err(FormatError::BadRecordSize { .. })
    ));
    // K2b rule A4: an unknown kind byte is kept, not refused here;
    // the tile reader decides per tile.
    let mut b = good.clone();
    b[16 + 16] = 5;
    let (roots, recs) = decode_tidx(&b).unwrap();
    assert_eq!(roots, 1);
    assert_eq!(recs[0].kind, 5);
    // root_count > tile_count
    let mut b = good.clone();
    b[4] = 2;
    assert!(decode_tidx(&b).is_err());
}

#[test]
fn scan_round_trip() {
    let records = vec![
        ScanRecord {
            rt: 12.25,
            rt_end: 12.85,
            spectrum_index: 0,
            n_points: 12_345,
            tic: 1.5e6,
            flags: 3,
        },
        ScanRecord {
            rt: 12.85,
            rt_end: 13.45,
            spectrum_index: 4,
            n_points: 0,
            tic: 0.0,
            flags: 0, // an old file: flags not valid
        },
    ];
    let b = encode_scans(&records);
    assert_eq!(b.len(), 8 + 2 * consts::SCAN_RECORD_SIZE as usize);
    assert_eq!(decode_scans(&b).unwrap(), records);
    assert!(decode_scans(&b[..b.len() - 1]).is_err());
    let mut bad = b.clone();
    bad[4] = 16; // record_size
    assert!(matches!(
        decode_scans(&bad),
        Err(FormatError::BadRecordSize { .. })
    ));
}

#[test]
fn scans_padded_record_size_decodes_the_same() {
    // K2b rule A2: record_size 40 (8 extra bytes per record) still decodes.
    let records = vec![ScanRecord {
        rt: 1.5,
        rt_end: 2.5,
        spectrum_index: 3,
        n_points: 7,
        tic: 2.0,
        flags: 3,
    }];
    let plain = encode_scans(&records);
    let mut padded = plain[..8].to_vec();
    padded[4] = 40; // record_size
    padded[5] = 0;
    for r in &records {
        padded.extend_from_slice(&r.encode());
        padded.extend_from_slice(&[0u8; 8]); // future fields
    }
    assert_eq!(decode_scans(&padded).unwrap(), records);
}

#[test]
fn scan_mode_helper() {
    // K2b part B: valid flags decide; otherwise the file mode, Mixed = profile.
    let base = ScanRecord {
        flags: 3,
        rt: 0.0,
        rt_end: 0.0,
        spectrum_index: 0,
        n_points: 0,
        tic: 0.0,
    };
    let centroid = SpectrumMode::Centroid;
    let profile = SpectrumMode::Profile;
    let mixed = SpectrumMode::Mixed;
    let mut r = base;
    r.flags = 1; // valid, profile
    assert_eq!(scan_mode(&r, centroid), profile);
    r.flags = 3; // valid, centroid
    assert_eq!(scan_mode(&r, profile), centroid);
    r.flags = 0; // old file: fall back to the file mode
    assert_eq!(scan_mode(&r, centroid), centroid);
    assert_eq!(scan_mode(&r, mixed), profile);
}

#[test]
fn grid_round_trip() {
    let t = GridTile::new(
        4,
        3,
        vec![0.1, 0.2, 0.3],
        vec![0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0],
    )
    .unwrap();
    let b = t.encode();
    assert_eq!(b.len(), 8 + 4 * (3 + 12));
    assert_eq!(GridTile::decode(&b).unwrap(), t);
}

#[test]
fn grid_bad_inputs() {
    let t = GridTile::new(2, 2, vec![0.0, 1.0], vec![1.0, 2.0, 3.0, 4.0]).unwrap();
    let b = t.encode();
    assert!(GridTile::decode(&b[..b.len() - 1]).is_err());
    let mut bad = b.clone();
    bad[0] = 3; // w now 3, but only 4 values follow
    assert!(GridTile::decode(&bad).is_err());
    let mut zero = b.clone();
    zero[2] = 0; // h = 0
    assert!(matches!(
        GridTile::decode(&zero),
        Err(FormatError::EmptyGrid)
    ));
    assert!(GridTile::new(1, 1, vec![], vec![]).is_err());
    assert!(GridTile::new(1, 1, vec![0.0], vec![0.0, 0.0]).is_err());
    // huge w*h cannot overflow
    let mut huge = Vec::new();
    huge.extend_from_slice(&65535u16.to_le_bytes());
    huge.extend_from_slice(&65535u16.to_le_bytes());
    huge.extend_from_slice(&0u32.to_le_bytes());
    assert!(GridTile::decode(&huge).is_err());
}

fn sample_exact() -> ExactTile {
    ExactTile {
        scans: vec![
            ExactScan {
                scan_id: 3,
                point_offset: 0,
                point_count: 2,
            },
            ExactScan {
                scan_id: 9,
                point_offset: 2,
                point_count: 1,
            },
        ],
        mz: vec![100.25, 200.5, 300.75],
        intensity: vec![1.0, 2.5, -3.25],
        ghost_mz: Vec::new(),
        ghost_intensity: Vec::new(),
    }
}

#[test]
fn exact_round_trip_with_padding() {
    let t = sample_exact();
    let b = t.encode();
    // 8 + 2*12 = 32 -> already a multiple of 8; check a case with padding too:
    assert_eq!(b.len(), 8 + 24 + 3 * 8 + 3 * 4);
    assert_eq!(ExactTile::decode(&b).unwrap(), t);
    let t1 = ExactTile {
        scans: vec![ExactScan {
            scan_id: 0,
            point_offset: 0,
            point_count: 1,
        }],
        mz: vec![1.0],
        intensity: vec![2.0],
        ghost_mz: Vec::new(),
        ghost_intensity: Vec::new(),
    };
    let b1 = t1.encode();
    // 8 + 12 = 20 -> padded with 4 zeros to 24, then 8 + 4 bytes of point data.
    assert_eq!(&b1[20..24], &[0, 0, 0, 0]);
    assert_eq!(b1.len(), 24 + 8 + 4);
    assert_eq!(ExactTile::decode(&b1).unwrap(), t1);
    let t0 = ExactTile {
        scans: vec![],
        mz: vec![],
        intensity: vec![],
        ghost_mz: Vec::new(),
        ghost_intensity: Vec::new(),
    };
    assert_eq!(ExactTile::decode(&t0.encode()).unwrap(), t0);
}

#[test]
fn exact_bad_inputs() {
    let t = sample_exact();
    let b = t.encode();
    assert!(ExactTile::decode(&b[..b.len() - 1]).is_err());
    // scan ids not ascending
    let mut t2 = sample_exact();
    t2.scans[1].scan_id = 3;
    assert!(matches!(
        ExactTile::decode(&t2.encode()),
        Err(FormatError::ScanNotAscending)
    ));
    // point range exceeds n_points
    let mut t3 = sample_exact();
    t3.scans[1].point_offset = 3;
    t3.scans[1].point_count = 1;
    assert!(matches!(
        ExactTile::decode(&t3.encode()),
        Err(FormatError::PointRangeOutOfTile { .. })
    ));
    // trailing garbage
    let mut b2 = b.clone();
    b2.extend_from_slice(&[0; 4]);
    assert!(ExactTile::decode(&b2).is_err());
    // bad padding byte
    let t4 = ExactTile {
        scans: vec![ExactScan {
            scan_id: 0,
            point_offset: 0,
            point_count: 0,
        }],
        mz: vec![],
        intensity: vec![],
        ghost_mz: Vec::new(),
        ghost_intensity: Vec::new(),
    };
    let mut b4 = t4.encode();
    let pad = 8 + 12; // first padding position
    b4[pad] = 1;
    assert!(ExactTile::decode(&b4).is_err());
}

#[test]
fn exact_round_trip_with_ghosts() {
    let t = ExactTile {
        scans: vec![
            ExactScan {
                scan_id: 1,
                point_offset: 0,
                point_count: 1,
            },
            ExactScan {
                scan_id: 2,
                point_offset: 1,
                point_count: 1,
            },
            ExactScan {
                scan_id: 3,
                point_offset: 2,
                point_count: 1,
            },
        ],
        mz: vec![100.0, 200.0, 300.0],
        intensity: vec![5.0, 6.0, 7.0],
        ghost_mz: vec![101.5, f64::NAN, 300.25],
        ghost_intensity: vec![1.5, 0.0, 2.25],
    };
    let b = t.encode();
    let d = ExactTile::decode(&b).unwrap();
    assert_eq!(d.scans, t.scans);
    assert_eq!(d.mz, t.mz);
    assert_eq!(d.intensity, t.intensity);
    assert_eq!(d.ghost_mz.len(), 3);
    assert_eq!(d.ghost_intensity, t.ghost_intensity);
    for (a, e) in d.ghost_mz.iter().zip(&t.ghost_mz) {
        assert_eq!(a.to_bits(), e.to_bits());
    }
}

#[test]
fn exact_old_format_has_empty_ghosts() {
    let t = sample_exact();
    let d = ExactTile::decode(&t.encode()).unwrap();
    assert!(d.ghost_mz.is_empty());
    assert!(d.ghost_intensity.is_empty());
}

#[test]
fn exact_extra_byte_after_ghosts_is_error() {
    let t = ExactTile {
        scans: vec![ExactScan {
            scan_id: 0,
            point_offset: 0,
            point_count: 1,
        }],
        mz: vec![1.0],
        intensity: vec![2.0],
        ghost_mz: vec![f64::NAN],
        ghost_intensity: vec![0.0],
    };
    let mut b = t.encode();
    b.push(0);
    assert!(ExactTile::decode(&b).is_err());
}

#[test]
fn compress_decompress_round_trip() {
    let data: Vec<u8> = (0..50_000u32)
        .flat_map(|i| (i * 7919).to_le_bytes())
        .collect();
    let z = compress(&data);
    assert_eq!(z[0], 0x78); // zlib header byte, as fflate.unzlibSync expects
    assert_eq!(u16::from_be_bytes([z[0], z[1]]) % 31, 0); // zlib header checksum
    assert!(z.len() < data.len()); // the pattern compresses
    assert_eq!(decompress(&z, data.len()).unwrap(), data);
}

#[test]
fn decompress_detects_corruption_and_wrong_length() {
    let data = vec![7u8; 1000];
    let z = compress(&data);
    assert!(decompress(&z, 999).is_err());
    assert!(decompress(&z, 1001).is_err());
    assert!(decompress(&z[..4], 1000).is_err());
    let mut bad = z.clone();
    bad[3] ^= 0xFF;
    assert!(decompress(&bad, 1000).is_err());
    assert!(decompress(b"definitely not zlib", 10).is_err());
}

#[test]
fn truncated_sections_never_panic() {
    // Every decoder must survive any truncation of any encoded sample.
    let samples: Vec<Vec<u8>> = vec![
        sample_header().encode(),
        encode_dir(&[DirEntry {
            tag: TAG_SCAN,
            encoding: ENCODING_ZLIB,
            offset: 9,
            length: 8,
            raw_length: 32,
        }]),
        encode_tidx(1, &[sample_tile_record()]),
        encode_scans(&[ScanRecord {
            rt: 1.0,
            rt_end: 2.0,
            spectrum_index: 0,
            n_points: 1,
            tic: 1.0,
            flags: 3,
        }]),
        GridTile::new(2, 2, vec![0.0, 1.0], vec![1.0, 2.0, 3.0, 4.0])
            .unwrap()
            .encode(),
        sample_exact().encode(),
    ];
    for s in &samples {
        for cut in 0..s.len() {
            let _ = (
                Header::decode(&s[..cut]),
                decode_dir(&s[..cut]),
                decode_tidx(&s[..cut]),
                decode_scans(&s[..cut]),
                GridTile::decode(&s[..cut]),
                ExactTile::decode(&s[..cut]),
            );
        }
    }
}

// --- packed (encoding 2) payload tests (PLAN_COMPRESS P2) ------------------------

#[test]
fn packed_exact_round_trip_lossless_and_ghosts() {
    use crate::pack::{self, IntensityStorage};
    // sample_exact: m/z are exact f32, one negative intensity
    let t = sample_exact();
    let b = encode_exact_packed(&t, IntensityStorage::Lossless);
    assert_eq!(b[0], PACK_VERSION);
    assert_eq!(b[1], pack::MZ_KIND_F32);
    assert_eq!(b[2], pack::INT_KIND_LOSSLESS);
    assert_eq!(b[3] & 1, 0);
    assert_eq!(decode_exact_packed(&b).unwrap(), t);

    // f64 m/z column + log intensities + ghost arrays
    let t2 = ExactTile {
        scans: vec![
            ExactScan {
                scan_id: 5,
                point_offset: 0,
                point_count: 3,
            },
            ExactScan {
                scan_id: 6,
                point_offset: 3,
                point_count: 2,
            },
        ],
        mz: vec![100.25, 200.5, 300.75, 400.9999999999999, 500.1],
        intensity: vec![1.0, 2.5, 4.0, 8.0, 16.0],
        ghost_mz: vec![600.5, 700.25],
        ghost_intensity: vec![3.5, 9.25],
    };
    let b = encode_exact_packed(&t2, IntensityStorage::Log { rel_error: 0.001 });
    assert_eq!(b[1], pack::MZ_KIND_F64);
    assert_eq!(b[2], pack::INT_KIND_LOG16);
    assert_eq!(b[3] & 1, 1);
    let d = decode_exact_packed(&b).unwrap();
    assert_eq!(d.mz, t2.mz); // lossless m/z, bit-identical
    assert_eq!(d.ghost_mz, t2.ghost_mz);
    assert_eq!(d.ghost_intensity, t2.ghost_intensity);
    let bound = 0.001 + 2f64.powi(-24) + 1e-15;
    for (o, v) in t2.intensity.iter().zip(d.intensity.iter()) {
        assert!(
            (f64::from(*v) / f64::from(*o) - 1.0).abs() <= bound,
            "{o} -> {v}"
        );
    }

    // log16 falls back to lossless (negative value), still a valid tile
    let b = encode_exact_packed(&t, IntensityStorage::Log { rel_error: 0.001 });
    assert_eq!(b[2], pack::INT_KIND_LOSSLESS);
    assert_eq!(decode_exact_packed(&b).unwrap(), t);
}

#[test]
fn packed_grid_round_trip_log_and_fallback() {
    use crate::pack;
    let g = GridTile::new(
        4,
        3,
        vec![1.0, 2.0, 3.0],
        (1..13).map(|i| i as f32).collect(),
    )
    .unwrap();
    let b = encode_grid_packed(&g);
    assert_eq!(b[0], PACK_VERSION);
    assert_eq!(b[1], pack::INT_KIND_LOG16);
    assert_eq!(&b[2..4], &[0, 0]); // reserved
    let d = decode_grid_packed(&b).unwrap();
    assert_eq!((d.w, d.h), (4, 3));
    assert_eq!(d.row_rt, g.row_rt);
    let bound = 0.001 + 2f64.powi(-24) + 1e-15;
    for (o, v) in g.value.iter().zip(d.value.iter()) {
        assert!(
            (f64::from(*v) / f64::from(*o) - 1.0).abs() <= bound,
            "{o} -> {v}"
        );
    }
    // wide range -> val_kind 0, exact
    let g2 = GridTile::new(2, 2, vec![0.0, 1.0], vec![1e-30, 1e30, 2.0, 3.0]).unwrap();
    let b = encode_grid_packed(&g2);
    assert_eq!(b[1], pack::INT_KIND_LOSSLESS);
    assert_eq!(decode_grid_packed(&b).unwrap(), g2);
    // all-zero grid -> lossless fallback, exact
    let g3 = GridTile::new(2, 1, vec![0.0], vec![0.0, 0.0]).unwrap();
    assert_eq!(encode_grid_packed(&g3)[1], pack::INT_KIND_LOSSLESS);
    assert_eq!(decode_grid_packed(&encode_grid_packed(&g3)).unwrap(), g3);
}

#[test]
fn packed_ms2_round_trip_both_column_kinds() {
    use crate::pack::{self, IntensityStorage};
    let mz: Vec<f64> = (0..200).map(|i| 200.0 + i as f64 * 0.5).collect(); // exact f32
    let ints: Vec<f32> = (1..201).map(|i| i as f32).collect();
    let b = encode_ms2_packed(&mz, &ints, IntensityStorage::Log { rel_error: 0.001 });
    assert_eq!(b[0], PACK_VERSION);
    assert_eq!(b[1], pack::MZ_KIND_F32);
    assert_eq!(b[2], pack::INT_KIND_LOG16);
    assert_eq!(b[3], 0);
    let (dm, di) = decode_ms2_packed(200, &b).unwrap();
    assert_eq!(dm, mz);
    let bound = 0.001 + 2f64.powi(-24) + 1e-15;
    for (o, v) in ints.iter().zip(di.iter()) {
        assert!(
            (f64::from(*v) / f64::from(*o) - 1.0).abs() <= bound,
            "{o} -> {v}"
        );
    }
    let b = encode_ms2_packed(&mz, &ints, IntensityStorage::Lossless);
    assert_eq!(b[2], pack::INT_KIND_LOSSLESS);
    let (dm, di) = decode_ms2_packed(200, &b).unwrap();
    assert_eq!(dm, mz);
    assert_eq!(di, ints);
}

#[test]
fn packed_payload_errors_are_clear() {
    // pack_version 2 -> "newer packing" naming the version (1.2)
    let fake = vec![2u8, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for msg in [
        decode_exact_packed(&fake)
            .map(|_| ())
            .unwrap_err()
            .to_string(),
        decode_ms2_packed(0, &fake)
            .map(|_| ())
            .unwrap_err()
            .to_string(),
    ] {
        assert!(msg.contains("stored in a newer packing (2)"), "{msg}");
    }
    let g = encode_grid_packed(&GridTile::new(2, 1, vec![0.0], vec![1.0, 2.0]).unwrap());
    let msg = format!("{}", decode_grid_packed(&vec![2u8; g.len()]).unwrap_err());
    assert!(msg.contains("stored in a newer packing (2)"), "{msg}");
    // inflated length must equal the implied size exactly
    let mut bad = encode_ms2_packed(
        &[1.0, 2.0],
        &[1.0, 2.0],
        crate::pack::IntensityStorage::Lossless,
    );
    bad.push(0);
    assert!(matches!(
        decode_ms2_packed(2, &bad),
        Err(FormatError::PackedLengthMismatch {
            got: _,
            expected: _
        })
    ));
    // a header that promises more than the buffer holds
    assert!(matches!(
        decode_ms2_packed(9, &[1, 1, 0, 0, 9, 0, 0, 0]),
        Err(FormatError::PackedLengthMismatch { .. })
    ));
    // peak_count in the payload must match the M2BK record
    let good = encode_ms2_packed(&[1.0], &[1.0], crate::pack::IntensityStorage::Lossless);
    assert!(matches!(
        decode_ms2_packed(2, &good),
        Err(FormatError::CountMismatch { .. })
    ));
}

#[test]
fn meta_storage_key_round_trips() {
    let mut m = meta_samples();
    assert!(m.storage.is_none());
    m.storage = Some(MetaStorage {
        losstype: "scheme1".into(),
        intensity_rel_error: Some(0.001),
        mz: "lossless".into(),
        grid: "log16".into(),
    });
    let b = m.encode().unwrap();
    let text = String::from_utf8(b.clone()).unwrap();
    assert!(text.contains("\"losstype\":\"scheme1\""), "{text}");
    assert!(text.contains("\"intensity_rel_error\":0.001"));
    assert_eq!(Meta::decode(&b).unwrap(), m);
    // --lossless form: no rel error
    m.storage = Some(MetaStorage {
        losstype: "none".into(),
        intensity_rel_error: None,
        mz: "lossless".into(),
        grid: "log16".into(),
    });
    let b = m.encode().unwrap();
    assert!(!String::from_utf8(b.clone())
        .unwrap()
        .contains("intensity_rel_error"));
    assert_eq!(Meta::decode(&b).unwrap(), m);
}

#[test]
fn mobility_frame_golden_bytes_and_summary() {
    let frame = MobilityFrame {
        offsets: vec![0, 0, 3, 3, 5],
        tof: vec![0, 5, 400_000, 7, 8],
        intensity: vec![9, 300, u32::MAX, 1, 0],
    };
    let expected: [u8; 33] = [
        4, 0, 0, 0, 5, 0, 0, 0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 5, 251, 180, 24, 7, 1, 9, 172, 2, 255,
        255, 255, 255, 15, 1, 0,
    ];
    let encoded = encode_frame(&frame).unwrap();
    assert_eq!(encoded.as_slice(), &expected);
    assert_eq!(decode_frame(&encoded).unwrap(), frame);
    assert_eq!(frame_summary(&encoded).unwrap(), (5, u32::MAX));
}

#[test]
fn mobility_frame_error_cases() {
    // Equal TOFs within a scan -> encode error
    let bad_tof = MobilityFrame {
        offsets: vec![0, 2],
        tof: vec![10, 10],
        intensity: vec![9, 9],
    };
    let err = encode_frame(&bad_tof).unwrap_err();
    assert_eq!(
        err.to_string(),
        "mobility frame: scan 0: TOF 10 not above 10"
    );

    let expected: [u8; 33] = [
        4, 0, 0, 0, 5, 0, 0, 0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 5, 251, 180, 24, 7, 1, 9, 172, 2, 255,
        255, 255, 255, 15, 1, 0,
    ];
    // Minus last byte -> decode error
    let short = &expected[..expected.len() - 1];
    assert!(decode_frame(short).is_err());

    // Plus one zero byte -> decode error
    let mut extra = expected.to_vec();
    extra.push(0);
    let err = decode_frame(&extra).unwrap_err();
    assert_eq!(err.to_string(), "mobility block: 1 bytes left over");
}

#[test]
fn mobx_round_trip_and_record_size_tolerance() {
    let records = vec![
        MobilityRecord {
            scan_id: 0,
            n_points: 1024,
            offset: 64,
            length: 2500,
            raw_length: 4100,
            max_intensity: 12345.0,
            encoding: 1,
        },
        MobilityRecord {
            scan_id: 1,
            n_points: 2048,
            offset: 2564,
            length: 4800,
            raw_length: 8200,
            max_intensity: 34232.0,
            encoding: 1,
        },
    ];
    let encoded = encode_mobx(&records);
    assert_eq!(encoded.len(), 8 + 2 * 32);
    assert_eq!(decode_mobx(&encoded).unwrap(), records);

    // record_size = 40 (8 unknown bytes per record) decodes
    let mut wider = Vec::new();
    wider.extend_from_slice(&2u32.to_le_bytes());
    wider.extend_from_slice(&40u32.to_le_bytes());
    for r in &records {
        wider.extend_from_slice(&r.encode());
        wider.extend_from_slice(&[0xAA; 8]);
    }
    assert_eq!(decode_mobx(&wider).unwrap(), records);

    // record_size = 28 is refused
    let mut smaller = Vec::new();
    smaller.extend_from_slice(&1u32.to_le_bytes());
    smaller.extend_from_slice(&28u32.to_le_bytes());
    smaller.extend_from_slice(&[0u8; 28]);
    assert!(matches!(
        decode_mobx(&smaller),
        Err(FormatError::BadRecordSize {
            section: "MOBX",
            expected: 32,
            got: 28,
        })
    ));
}

#[test]
fn moim_and_meta_mobility_round_trip() {
    let k0: Vec<f64> = vec![1.6, 1.35, 1.1, 0.85, 0.6];
    let encoded = encode_moim(&k0);
    assert_eq!(encoded.len(), 40);
    assert_eq!(decode_moim(&encoded).unwrap(), k0);
    assert!(decode_moim(&encoded[..39]).is_err());

    // META without mobility still decodes and omits "mobility" key
    let m_plain = meta_samples();
    let plain_bytes = m_plain.encode().unwrap();
    let plain_json = String::from_utf8(plain_bytes.clone()).unwrap();
    assert!(!plain_json.contains("\"mobility\""), "{plain_json}");
    assert_eq!(Meta::decode(&plain_bytes).unwrap(), m_plain);

    // META with mobility round trips
    let mut m_mob = meta_samples();
    m_mob.mobility = Some(MetaMobility {
        source: "bruker-tdf".to_string(),
        scan_count: 918,
        frame_count: 3993,
        point_count: 819_029_489,
        mz_model: MzModel {
            kind: "sqrt-linear".to_string(),
            intercept: 10.0,
            slope: 7.853768e-5,
        },
        one_over_k0_min: 0.6,
        one_over_k0_max: 1.6,
        ms2_frames_skipped: 63882,
    });
    let mob_bytes = m_mob.encode().unwrap();
    let mob_json = String::from_utf8(mob_bytes.clone()).unwrap();
    assert!(mob_json.contains("\"source\":\"bruker-tdf\""), "{mob_json}");
    assert!(mob_json.contains("\"kind\":\"sqrt-linear\""), "{mob_json}");
    assert_eq!(Meta::decode(&mob_bytes).unwrap(), m_mob);
}
