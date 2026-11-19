// PLAN_COMPRESS P3: the packed builder must not change what the data means.
// Integration tests over the small synthetic files.

use lcms_core::builder::{self, BuilderOptions, Ms2Mode, VecSink};
use lcms_core::format::{self, ExactTile, TILE_KIND_EXACT};
use lcms_core::mzml::MzmlReader;
use lcms_core::pack::IntensityStorage;
use lcms_core::reader::{LcmsFile, MemSource, Tile};
use lcms_core::synth;
use lcms_core::verify;

fn synth_mzml() -> Vec<u8> {
    let mzml = synth::generate(&synth::presets::small_dda());
    let mut buf = Vec::new();
    synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
    buf
}

fn build(buf: &[u8], opts: BuilderOptions) -> Vec<u8> {
    let reader = MzmlReader::new(buf).unwrap();
    let opts = BuilderOptions {
        source_name: "p.mzml".into(),
        source_size_bytes: buf.len() as u64,
        strip_max_scans: 8,
        leaf_max_points: 800,
        ..opts
    };
    let (_, sink) = builder::build(reader, VecSink::default(), &opts, &mut |_b, _s| {}).unwrap();
    sink.bytes
}

fn open(bytes: Vec<u8>) -> LcmsFile<MemSource> {
    LcmsFile::open(MemSource::new(bytes)).unwrap()
}

fn decode_tile(f: &mut LcmsFile<MemSource>, i: usize) -> ExactTile {
    match f.read_tile(i).unwrap() {
        Tile::Exact { tile, .. } => tile,
        _ => panic!("not an exact tile"),
    }
}

#[test]
fn lossless_build_is_bit_identical_to_encoding_1() {
    let mzml = synth_mzml();
    let old = build(
        &mzml,
        BuilderOptions {
            encoding_override: Some(1),
            ..Default::default()
        },
    );
    let packed = build(
        &mzml,
        BuilderOptions {
            intensity: IntensityStorage::Lossless,
            ..Default::default()
        },
    );

    let mut a = open(old);
    let mut b = open(packed);
    assert_eq!(a.tiles.len(), b.tiles.len());
    // every tile record: same kind, payload encoding differs as expected
    for i in 0..a.tiles.len() {
        assert_eq!(a.tiles[i].kind, b.tiles[i].kind);
        assert_eq!(a.tiles[i].encoding, 1);
    }
    // exact tiles: bit-identical m/z and intensities, same scans and ghosts
    for i in 0..a.tiles.len() {
        if a.tiles[i].kind != TILE_KIND_EXACT {
            continue;
        }
        let ta = decode_tile(&mut a, i);
        let tb = decode_tile(&mut b, i);
        assert_eq!(ta.scans, tb.scans, "tile {i} scans");
        assert_eq!(
            ta.mz.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            tb.mz.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            "tile {i} m/z bits"
        );
        assert_eq!(
            ta.intensity.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            tb.intensity.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            "tile {i} intensity bits"
        );
        assert_eq!(
            ta.ghost_mz.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            tb.ghost_mz.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            "tile {i} ghost m/z bits"
        );
        assert_eq!(ta.ghost_intensity, tb.ghost_intensity, "tile {i} ghost int");
    }
    // MS2 blocks: bit-identical peaks
    let nblocks = a.m2bk.clone().unwrap();
    assert_eq!(nblocks.len(), b.m2bk.clone().unwrap().len());
    for i in 0..nblocks.len() {
        let (ma, ia) = a.read_ms2_block(i).unwrap();
        let (mb, ib) = b.read_ms2_block(i).unwrap();
        assert_eq!(
            ma.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            mb.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            "block {i} m/z bits"
        );
        assert_eq!(
            ia.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            ib.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            "block {i} intensity bits"
        );
    }
    // META storage says "none" on the lossless packed build
    let st = b.meta.storage.clone().unwrap();
    assert_eq!(st.losstype, "none");
    assert_eq!(st.intensity_rel_error, None);
    assert!(a.meta.storage.is_none());
    assert!(b.header.minor_version >= 3);
}

#[test]
fn default_log_build_matches_the_exact_build_within_the_bound() {
    let mzml = synth_mzml();
    let exact = build(
        &mzml,
        BuilderOptions {
            intensity: IntensityStorage::Lossless,
            ..Default::default()
        },
    );
    let log = build(&mzml, BuilderOptions::default());

    let mut a = open(exact);
    let mut b = open(log);
    let tol = 0.001 + 2f64.powi(-24) + 1e-7;

    // TIDX records equal except offset / length / raw_length / encoding
    assert_eq!(a.tiles.len(), b.tiles.len());
    for i in 0..a.tiles.len() {
        let (ra, rb) = (a.tiles[i], b.tiles[i]);
        for (k, v) in [
            ("kind", ra.kind == rb.kind),
            ("level", ra.level == rb.level),
            ("first_child", ra.first_child == rb.first_child),
            ("child_count", ra.child_count == rb.child_count),
            ("grid", ra.grid_w == rb.grid_w && ra.grid_h == rb.grid_h),
            ("n_points", ra.n_points == rb.n_points),
            ("max_intensity", ra.max_intensity == rb.max_intensity),
            ("bbox", ra.mz_min == rb.mz_min && ra.mz_max == rb.mz_max),
            ("rt", ra.rt_min == rb.rt_min && ra.rt_max == rb.rt_max),
        ] {
            assert!(v, "tile {i}: {k} differs: {ra:?} vs {rb:?}");
        }
        assert_eq!(rb.encoding, format::ENCODING_PACK);
    }
    // exact tiles: m/z bit-identical, intensities within the bound
    let mut seen = 0usize;
    let mut checked = 0usize;
    for i in 0..a.tiles.len() {
        if a.tiles[i].kind != TILE_KIND_EXACT {
            continue;
        }
        seen += 1;
        let ta = decode_tile(&mut a, i);
        let tb = decode_tile(&mut b, i);
        assert_eq!(ta.scans, tb.scans, "tile {i} scans");
        assert_eq!(
            ta.mz.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            tb.mz.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
            "tile {i} m/z bits"
        );
        for (x, y) in ta.intensity.iter().zip(tb.intensity.iter()) {
            if *x == 0.0 {
                assert_eq!(*y, 0.0);
            } else {
                assert!(
                    (f64::from(*y) / f64::from(*x) - 1.0).abs() <= tol,
                    "tile {i}: {x} -> {y}"
                );
            }
            checked += 1;
        }
    }
    assert!(
        seen >= 4 && checked >= 1000,
        "tiles {seen} points {checked}"
    );
    // grid payload lengths actually shrank against the old encoding-1 build
    // (grids are log-scaled in both packed builds, so `a` cannot show it)
    let bytes = |f: &LcmsFile<MemSource>, kind: u8| -> u64 {
        f.tiles
            .iter()
            .filter(|t| t.kind == kind)
            .map(|t| u64::from(t.length))
            .sum()
    };
    use lcms_core::format::TILE_KIND_GRID;
    let enc1 = open(build(
        &mzml,
        BuilderOptions {
            encoding_override: Some(1),
            ..Default::default()
        },
    ));
    assert!(
        bytes(&b, TILE_KIND_GRID) < bytes(&enc1, TILE_KIND_GRID),
        "grid bytes did not shrink"
    );
    let st = b.meta.storage.clone().unwrap();
    assert_eq!(st.losstype, "scheme1");
    assert_eq!(st.intensity_rel_error, Some(0.001));
}

#[test]
fn verify_passes_on_both_builds() {
    let mzml = synth_mzml();
    for opts in [
        BuilderOptions::default(),
        BuilderOptions {
            intensity: IntensityStorage::Lossless,
            ..Default::default()
        },
        BuilderOptions {
            encoding_override: Some(1),
            ..Default::default()
        },
    ] {
        let bytes = build(&mzml, opts);
        let mut f = open(bytes.clone());
        let problems = verify::verify_structure(&mut f);
        assert!(problems.is_empty(), "{problems:?}");
        let scans = verify::verify_fidelity(&mut f, &mzml[..]).unwrap();
        assert!(scans > 0);
    }
}

#[test]
fn ms2_stored_smaller_than_the_exact_build() {
    let mzml = synth_mzml();
    let exact = build(
        &mzml,
        BuilderOptions {
            intensity: IntensityStorage::Lossless,
            ms2: Ms2Mode::All,
            ..Default::default()
        },
    );
    let log = build(
        &mzml,
        BuilderOptions {
            ms2: Ms2Mode::All,
            ..Default::default()
        },
    );
    let a = open(exact);
    let b = open(log);
    let bytes = |f: &LcmsFile<MemSource>| -> u64 {
        f.m2bk
            .as_ref()
            .unwrap()
            .iter()
            .map(|v| u64::from(v.length))
            .sum()
    };
    assert!(
        bytes(&b) < bytes(&a),
        "ms2 bytes {} >= {}",
        bytes(&b),
        bytes(&a)
    );
}
