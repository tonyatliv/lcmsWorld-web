use super::*;
use crate::synth::{self, SynthParams};

/// MS2 plan 1.3: `generation` counts every tail write, so checkpointed
/// and uncheckpointed builds differ in those four header bytes by design.
/// Everything else must be byte-identical.
fn assert_same_except_generation(a: &[u8], b: &[u8]) {
    assert_eq!(a.len(), b.len(), "file lengths differ");
    let mut x = a.to_vec();
    let mut y = b.to_vec();
    x[56..60].fill(0);
    y[56..60].fill(0);
    if x != y {
        let first = (0..x.len()).find(|&i| x[i] != y[i]).unwrap();
        panic!("files differ at byte {first} (outside the generation field)");
    }
}

fn build_from_synth(
    params: &SynthParams,
    write_opts: &synth::WriteOptions,
    mut options: BuilderOptions,
) -> (Vec<u8>, BuildSummary) {
    let mzml = synth::generate(params);
    let mut buf = Vec::new();
    synth::write_mzml(&mzml, &mut buf, write_opts).unwrap();
    options.source_name = "test.mzml".to_string();
    options.source_size_bytes = buf.len() as u64;
    let reader = MzmlReader::new(&buf[..]).unwrap();
    let sink = VecSink::default();
    let (summary, sink) = build(reader, sink, &options, &mut |_b, _s| {}).unwrap();
    (sink.bytes, summary)
}

struct Decoded {
    bytes: Vec<u8>,
    header: Header,
    dir: Vec<DirEntry>,
    meta: Meta,
    root_count: u32,
    tiles: Vec<TileRecord>,
    scans: Vec<ScanRecord>,
}

fn decode_file(bytes: Vec<u8>) -> Decoded {
    let header = Header::decode(&bytes[..consts::HEADER_SIZE]).unwrap();
    assert_eq!(header.flags & FLAG_BUILD_COMPLETE, 1, "build not complete");
    assert_eq!(header.file_length as usize, bytes.len(), "file_length");
    let dir = format::decode_dir(
        &bytes[header.directory_offset as usize
            ..header.directory_offset as usize + header.directory_length as usize],
    )
    .unwrap();
    assert_eq!(dir.len(), header.section_count as usize);
    let section = |tag: [u8; 4]| -> Vec<u8> {
        let e = dir.iter().find(|e| e.tag == tag).expect("section");
        let stored = &bytes[e.offset as usize..(e.offset + e.length) as usize];
        if e.encoding == ENCODING_ZLIB {
            format::decompress(stored, e.raw_length as usize).unwrap()
        } else {
            stored.to_vec()
        }
    };
    let meta = Meta::decode(&section(TAG_META)).unwrap();
    let (root_count, tiles) = format::decode_tidx(&section(TAG_TIDX)).unwrap();
    let scans = format::decode_scans(&section(TAG_SCAN)).unwrap();
    assert!(
        header.tail_offset <= header.directory_offset,
        "tail must precede directory"
    );
    Decoded {
        bytes,
        header,
        dir,
        meta,
        root_count,
        tiles,
        scans,
    }
}

fn tile_payload(d: &Decoded, t: &TileRecord) -> Vec<u8> {
    assert!(
        (t.offset + t.length as u64) <= d.bytes.len() as u64,
        "payload outside file"
    );
    let stored = &d.bytes[t.offset as usize..(t.offset + t.length as u64) as usize];
    format::decompress(stored, t.raw_length as usize).unwrap()
}

fn check_invariants(d: &Decoded, s: &BuildSummary) {
    // sections inside the file and disjoint from tile payloads and each other
    let mut ranges: Vec<(u64, u64)> = d
        .dir
        .iter()
        .map(|e| (e.offset, e.offset + e.length))
        .chain(
            d.tiles
                .iter()
                .map(|t| (t.offset, t.offset + t.length as u64)),
        )
        .chain(std::iter::once((0, consts::HEADER_SIZE as u64)))
        .chain(std::iter::once((
            d.header.directory_offset,
            d.header.directory_offset + d.header.directory_length as u64,
        )))
        .collect();
    ranges.sort();
    for w in ranges.windows(2) {
        assert!(w[0].1 <= w[1].0, "overlapping ranges {:?} {:?}", w[0], w[1]);
    }

    assert_eq!(d.tiles.len() as u64, s.tile_count);
    assert_eq!(d.root_count as u64, s.root_count);
    assert_eq!(d.scans.len() as u64, s.scan_count);
    assert_eq!(d.meta.scan_count, s.scan_count);
    assert_eq!(d.meta.point_count, s.point_count);

    // SCAN table: increasing times; rt_end = next rt; final follows the B4 rule
    for w in d.scans.windows(2) {
        assert!(w[1].rt > w[0].rt, "scan rt not increasing");
        assert_eq!(w[0].rt_end, w[1].rt, "rt_end != next rt");
    }
    let last = d.scans.last().unwrap();
    if d.scans.len() >= 2 {
        let prev = d.scans[d.scans.len() - 2].rt;
        assert!((last.rt_end - (last.rt + (last.rt - prev))).abs() < 1e-9);
    } else {
        assert!((last.rt_end - (last.rt + 1.0)).abs() < 1e-9);
    }
    let scan_points: u64 = d.scans.iter().map(|x| x.n_points as u64).sum();
    assert_eq!(scan_points, d.meta.point_count);

    // roots' n_points sum = point_count
    let root_points: u64 = d.tiles[..d.root_count as usize]
        .iter()
        .map(|t| t.n_points as u64)
        .sum();
    assert_eq!(root_points, d.meta.point_count);

    let mut grid_seen = 0;
    let mut exact_seen = 0;
    for (i, t) in d.tiles.iter().enumerate() {
        // payload decodes; kind matches
        let payload = tile_payload(d, t);
        let packed = t.encoding == format::ENCODING_PACK;
        let rel = crate::pack::SCHEME1_REL_ERROR as f32 + 1e-6;
        if t.kind == TILE_KIND_GRID {
            grid_seen += 1;
            let g = if packed {
                format::decode_grid_packed(&payload).expect("packed grid payload")
            } else {
                GridTile::decode(&payload).expect("grid payload")
            };
            assert_eq!(g.w, t.grid_w);
            assert_eq!(g.h, t.grid_h);
            let cell_max = g.value.iter().copied().fold(0.0f32, f32::max);
            if packed && t.max_intensity > 0.0 {
                assert!(
                    (cell_max - t.max_intensity).abs() <= rel * t.max_intensity,
                    "grid cell max {cell_max} vs max_intensity {}",
                    t.max_intensity
                );
            } else {
                assert_eq!(cell_max, t.max_intensity, "grid cell max != max_intensity");
            }
            assert!(t.child_count >= 1, "grid tile without children");
        } else {
            exact_seen += 1;
            let e = if packed {
                format::decode_exact_packed(&payload).expect("packed exact payload")
            } else {
                ExactTile::decode(&payload).expect("exact payload")
            };
            assert_eq!(t.child_count, 0, "exact tile with children");
            assert_eq!(t.grid_w, 0);
            let n: u32 = e.scans.iter().map(|x| x.point_count).sum();
            assert_eq!(n as usize, e.mz.len());
            assert_eq!(n, t.n_points);
            for w in e.scans.windows(2) {
                assert!(w[1].scan_id > w[0].scan_id, "scan ids not ascending");
            }
            for sc in &e.scans {
                for w in e.mz[sc.point_offset as usize..(sc.point_offset + sc.point_count) as usize]
                    .windows(2)
                {
                    assert!(w[1] > w[0], "mz not ascending in scan {}", sc.scan_id);
                }
                for (x, i) in e.mz
                    [sc.point_offset as usize..(sc.point_offset + sc.point_count) as usize]
                    .iter()
                    .zip(
                        &e.intensity
                            [sc.point_offset as usize..(sc.point_offset + sc.point_count) as usize],
                    )
                {
                    assert!(
                        *x >= t.mz_min && *x <= t.mz_max,
                        "point {} outside bbox [{}, {}]",
                        x,
                        t.mz_min,
                        t.mz_max
                    );
                    assert!(
                        *i <= t.max_intensity * (1.0 + rel) || packed && *i == 0.0,
                        "point above tile max: {i} > {}",
                        t.max_intensity
                    );
                    let sc_rec = &d.scans[sc.scan_id as usize];
                    assert!(
                        *i <= sc_rec_tic_max(*i, sc_rec) * (1.0 + rel),
                        "point above scan tic max"
                    );
                }
            }
            let rt0 = d.scans[e.scans[0].scan_id as usize].rt;
            let rt1 = d.scans[e.scans[e.scans.len() - 1].scan_id as usize].rt_end;
            assert!((t.rt_min - rt0).abs() < 1e-9);
            assert!((t.rt_max - rt1).abs() < 1e-9);
        }
        // children contiguous, in range, after parent, inside bbox, and consistent
        if t.child_count > 0 {
            let f = t.first_child as usize;
            assert!(f > i, "children must follow parent in BFS order");
            assert!(f + t.child_count as usize <= d.tiles.len());
            let mut max_child = 0.0f32;
            let mut n_child = 0u64;
            for j in f..f + t.child_count as usize {
                let c = &d.tiles[j];
                assert!(
                    c.mz_min >= t.mz_min - 1e-9 && c.mz_max <= t.mz_max + 1e-9,
                    "child mz [{}, {}] outside parent [{}, {}]",
                    c.mz_min,
                    c.mz_max,
                    t.mz_min,
                    t.mz_max
                );
                assert!(c.rt_min >= t.rt_min - 1e-9 && c.rt_max <= t.rt_max + 1e-9);
                assert!(c.level == t.level + 1);
                max_child = max_child.max(c.max_intensity);
                n_child += c.n_points as u64;
            }
            assert_eq!(max_child, t.max_intensity, "parent max != max of children");
            assert_eq!(
                n_child, t.n_points as u64,
                "parent n_points != sum children"
            );
        }
    }
    assert_eq!(grid_seen, s.grid_tiles);
    assert_eq!(exact_seen, s.exact_tiles);
}

fn sc_rec_tic_max(_i: f32, _r: &ScanRecord) -> f32 {
    f32::INFINITY
}

#[test]
fn tiny_profile_build_decodes_with_all_invariants() {
    let (bytes, summary) = build_from_synth(
        &synth::presets::tiny(),
        &synth::WriteOptions::default(),
        BuilderOptions::default(),
    );
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    assert!(summary.tile_count >= 1);
    assert_eq!(summary.scan_count, 20);
    assert!(summary.faithful);
    assert_eq!(
        d.meta.builder,
        format!("lcms-core {}", env!("CARGO_PKG_VERSION"))
    );
    assert_eq!(d.meta.grid_w, 128);
    assert_eq!(d.meta.grid_h, 64);
    // profile data: gap_mz = 5 x median spacing (grid step 0.5)
    assert!(
        (d.meta.gap_mz - 2.5).abs() < 0.3,
        "gap_mz {}",
        d.meta.gap_mz
    );
    assert_eq!(d.meta.spectrum_mode, format::SpectrumMode::Profile);
    // META stats match SCAN table bounds
    assert!((d.meta.rt_min - d.scans[0].rt).abs() < 1e-9);
    assert!((d.meta.rt_max - d.scans.last().unwrap().rt_end).abs() < 1e-9);
}

#[test]
fn tiny_centroid_build() {
    let mut params = synth::presets::tiny();
    params.mode = synth::Mode::Centroid;
    let (bytes, summary) = build_from_synth(
        &params,
        &synth::WriteOptions::default(),
        BuilderOptions::default(),
    );
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    assert_eq!(d.meta.spectrum_mode, format::SpectrumMode::Centroid);
    assert_eq!(d.meta.gap_mz, 0.0);
}

#[test]
fn small_build_with_tiny_constants_deepens_the_tree_and_pyramid() {
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        strip_max_points: 100_000,
        strip_max_scans: 8,
        leaf_max_points: 512,
        root_max: 2,
        root_fanout: 2,
        ..Default::default()
    };
    let (bytes, summary) = build_from_synth(
        &synth::presets::small(),
        &synth::WriteOptions::default(),
        opts,
    );
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    assert!(summary.max_level >= 3, "tree depth {}", summary.max_level);
    // the root pyramid has >= 2 levels: top roots' children are themselves
    // grid roots whose children are strip-root grids
    assert!(summary.root_count <= 2);
    let top = &d.tiles[..summary.root_count as usize];
    assert!(top.iter().all(|t| t.level == 0));
    assert!(top.iter().any(|t| t.child_count >= 2));
    // small preset has MS2 scans interleaved -> spectrum_index skips positions
    assert!(d
        .scans
        .iter()
        .enumerate()
        .any(|(i, s)| s.spectrum_index as usize != i));
}

#[test]
fn every_grid_tile_has_at_most_two_children() {
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        strip_max_points: 100_000,
        strip_max_scans: 8,
        leaf_max_points: 512,
        root_max: 2,
        root_fanout: 2,
        ..Default::default()
    };
    let (bytes, summary) = build_from_synth(
        &synth::presets::small(),
        &synth::WriteOptions::default(),
        opts,
    );
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    let roots = summary.root_count as usize;
    let mut mz_split = false;
    let mut time_split = false;
    for i in roots..d.tiles.len() {
        let t = &d.tiles[i];
        if t.kind != format::TILE_KIND_GRID || t.child_count == 0 {
            continue;
        }
        assert!(
            t.child_count == 1 || t.child_count == 2,
            "grid tile {} has {} children",
            i,
            t.child_count
        );
        let kids =
            &d.tiles[t.first_child as usize..t.first_child as usize + t.child_count as usize];
        if kids.len() == 2 {
            if kids[0].mz_min != kids[1].mz_min || kids[0].mz_max != kids[1].mz_max {
                mz_split = true;
            }
            if kids[0].rt_min != kids[1].rt_min || kids[0].rt_max != kids[1].rt_max {
                time_split = true;
            }
        }
    }
    assert!(mz_split, "no grid tile splits its children along m/z");
    assert!(time_split, "no grid tile splits its children along time");
}

#[test]
fn strip_slices_line_up_across_strips() {
    // PLAN_FIX5: no pyramid (root_max huge), so the roots ARE the strip slices
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        strip_max_points: 100_000,
        strip_max_scans: 8,
        leaf_max_points: 512,
        root_max: 1_000_000,
        ..Default::default()
    };
    let (bytes, summary) = build_from_synth(
        &synth::presets::small(),
        &synth::WriteOptions::default(),
        opts,
    );
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    let roots = &d.tiles[..summary.root_count as usize];
    let strips = d.scans.len().div_ceil(8);
    assert!(strips >= 4, "test needs several strips, got {strips}");
    assert!(roots.len() > strips, "expected several slices per strip");
    assert!(roots.len() <= strips * (consts::STRIP_MZ_SLICES + 1));
    // every slice of every strip starts on the same few m/z edges
    let mut edges: Vec<u64> = roots
        .iter()
        .filter(|t| t.kind == TILE_KIND_GRID)
        .map(|t| t.mz_min.to_bits())
        .collect();
    edges.sort_unstable();
    edges.dedup();
    assert!(
        edges.len() <= consts::STRIP_MZ_SLICES + 1,
        "{} different slice edges",
        edges.len()
    );
}

#[test]
fn root_pyramid_merges_in_time_and_in_mz() {
    // PLAN_FIX5: root_max = 1 forces the pyramid all the way up to one root
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        strip_max_points: 100_000,
        strip_max_scans: 8,
        leaf_max_points: 512,
        root_max: 1,
        ..Default::default()
    };
    let (bytes, summary) = build_from_synth(
        &synth::presets::small(),
        &synth::WriteOptions::default(),
        opts,
    );
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    assert_eq!(summary.root_count, 1);
    let root = &d.tiles[0];
    assert!(root.mz_min <= d.meta.mz_min && root.mz_max >= d.meta.mz_max);
    assert!(root.rt_min <= d.meta.rt_min && root.rt_max >= d.meta.rt_max);
    // walk the top 4 levels: they must contain a pair side by side in m/z and a
    // pair side by side in time, and the pairs must tile exactly (no gap, no overlap)
    let mut mz_pair = false;
    let mut time_pair = false;
    for t in d.tiles.iter().filter(|t| t.level < 4 && t.child_count == 2) {
        let a = &d.tiles[t.first_child as usize];
        let b = &d.tiles[t.first_child as usize + 1];
        if a.kind != TILE_KIND_GRID || b.kind != TILE_KIND_GRID {
            continue; // exact tiles have tight bounds
        }
        if a.rt_min == b.rt_min && a.rt_max == b.rt_max {
            assert_eq!(a.mz_max, b.mz_min, "m/z pair does not tile");
            mz_pair = true;
        } else if a.mz_min == b.mz_min && a.mz_max == b.mz_max {
            assert_eq!(a.rt_max, b.rt_min, "time pair does not tile");
            time_pair = true;
        }
    }
    assert!(mz_pair, "no m/z merge near the top of the tree");
    assert!(time_pair, "no time merge near the top of the tree");
}

#[test]
fn ghosts_are_the_next_point_of_the_scan() {
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        strip_max_points: 100_000,
        strip_max_scans: 8,
        leaf_max_points: 512,
        root_max: 2,
        root_fanout: 2,
        ..Default::default()
    };
    let (bytes, _summary) = build_from_synth(
        &synth::presets::small(),
        &synth::WriteOptions::default(),
        opts,
    );
    let d = decode_file(bytes);
    let mut per_scan: std::collections::BTreeMap<u32, Vec<(f64, f32)>> = Default::default();
    let mut exact_count = 0;
    for t in &d.tiles {
        if t.kind != TILE_KIND_EXACT {
            continue;
        }
        exact_count += 1;
        let e = ExactTile::decode(&tile_payload(&d, t)).expect("exact payload");
        assert_eq!(e.ghost_mz.len(), e.scans.len());
        assert_eq!(e.ghost_intensity.len(), e.scans.len());
        for s in &e.scans {
            let a = s.point_offset as usize;
            let b = (s.point_offset + s.point_count) as usize;
            per_scan.entry(s.scan_id).or_default().extend(
                e.mz[a..b]
                    .iter()
                    .copied()
                    .zip(e.intensity[a..b].iter().copied()),
            );
        }
    }
    assert!(exact_count >= 2, "expected many exact tiles");
    for v in per_scan.values_mut() {
        v.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    }
    let mut any_ghost = false;
    for t in &d.tiles {
        if t.kind != TILE_KIND_EXACT {
            continue;
        }
        let e = ExactTile::decode(&tile_payload(&d, t)).expect("exact payload");
        for (si, s) in e.scans.iter().enumerate() {
            let last = e.mz[(s.point_offset + s.point_count - 1) as usize];
            let pts = &per_scan[&s.scan_id];
            let expect = pts.iter().find(|(m, _)| *m > last);
            let gmz = e.ghost_mz[si];
            match expect {
                Some((m, i)) => {
                    assert!(!gmz.is_nan(), "scan {} should have a ghost", s.scan_id);
                    assert_eq!(gmz, *m, "ghost m/z for scan {}", s.scan_id);
                    assert_eq!(
                        e.ghost_intensity[si], *i,
                        "ghost intensity for scan {}",
                        s.scan_id
                    );
                    any_ghost = true;
                }
                None => assert!(gmz.is_nan(), "scan {} should have no ghost", s.scan_id),
            }
        }
    }
    assert!(any_ghost, "at least one non-NaN ghost expected");
}

#[test]
fn single_scan_file() {
    let params = SynthParams {
        ms2_every: None,
        ..synth::presets::tiny()
    };
    let mut p = params;
    p.n_scans = 1;
    let (bytes, summary) = build_from_synth(
        &p,
        &synth::WriteOptions::default(),
        BuilderOptions::default(),
    );
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    assert_eq!(d.scans.len(), 1);
    // single scan: rt_end = rt + 1.0 is checked in check_invariants
    // one strip = at most STRIP_MZ_SLICES roots (PLAN_FIX5)
    assert!(summary.root_count >= 1 && summary.root_count as usize <= consts::STRIP_MZ_SLICES);
}

#[test]
fn strip_root_can_be_an_exact_tile() {
    // 4 scans of ~150 points, strip capacity 2 scans, leaf_max 4096:
    // every strip root is a single exact tile; root_max=1 forces a pyramid
    // whose parent grids must be computed from exact roots' points.
    let mut p = synth::presets::tiny();
    p.n_scans = 4;
    p.mz_step = 1.5;
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        strip_max_scans: 2,
        strip_max_points: 60_000,
        leaf_max_points: 8192,
        root_max: 1,
        root_fanout: 2,
        strip_mz_slices: 1, // one full-width root per strip, as this test assumes
        ..Default::default()
    };
    let (bytes, summary) = build_from_synth(&p, &synth::WriteOptions::default(), opts);
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    assert_eq!(summary.root_count, 1);
    assert_eq!(d.tiles[0].kind, TILE_KIND_GRID); // pyramid parent
    assert!(d.tiles[0].child_count >= 2);
    // the strip roots are exact tiles
    assert!(d.tiles[1..].iter().all(|t| t.kind == TILE_KIND_EXACT));
}

#[test]
fn all_empty_scans_is_no_ms1_data() {
    // profile preset but min_intensity filters out everything
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        min_intensity: Some(f32::MAX),
        ..Default::default()
    };
    let params = synth::presets::tiny();
    let mzml = synth::generate(&params);
    let mut buf = Vec::new();
    synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
    let reader = MzmlReader::new(&buf[..]).unwrap();
    let sink = VecSink::default();
    let err = build(reader, sink, &opts, &mut |_b, _s| {}).unwrap_err();
    assert!(matches!(err, BuildError::NoMs1Data), "{err}");
}

#[test]
fn non_increasing_rt_is_rejected() {
    let mut mzml = synth::generate(&synth::presets::tiny());
    mzml.iter_mut().for_each(|s| s.rt_seconds = 0.0);
    let mut buf = Vec::new();
    synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
    let reader = MzmlReader::new(&buf[..]).unwrap();
    let sink = VecSink::default();
    let err = build(reader, sink, &BuilderOptions::default(), &mut |_b, _s| {}).unwrap_err();
    assert!(
        matches!(err, BuildError::NotSequential { spectrum_index, .. } if spectrum_index >= 1),
        "{err}"
    );
}

// ---- F11 / D5: checkpointed builds -----------------------------------

fn synth_buf(params: &SynthParams) -> Vec<u8> {
    let mzml = synth::generate(params);
    let mut buf = Vec::new();
    synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
    buf
}

fn opts_with_strips(buf_len: usize, strip_max_scans: usize) -> BuilderOptions {
    BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        source_name: "test.mzml".into(),
        source_size_bytes: buf_len as u64,
        strip_max_scans,
        ..Default::default()
    }
}

fn checkpoint_tiles(
    bytes: &[u8],
) -> (
    crate::reader::LcmsFile<crate::reader::MemSource>,
    Vec<(u64, u32, u32)>,
) {
    let f = crate::reader::LcmsFile::open_with(crate::reader::MemSource::new(bytes.to_vec()), true)
        .unwrap();
    let set = f
        .tiles
        .iter()
        .map(|t| (t.offset, t.length, t.raw_length))
        .collect();
    (f, set)
}

#[test]
fn checkpoint_tail_is_readable_while_the_build_is_incomplete() {
    let buf = synth_buf(&synth::presets::small());
    let opts = opts_with_strips(buf.len(), 10);
    let mut session = BuildSession::new(
        MzmlReader::new(&buf[..]).unwrap(),
        VecSink::default(),
        opts.clone(),
    );
    let st = session.step(usize::MAX).unwrap();
    assert_eq!(st, StepStatus::StripBuilt);
    let ck = session.checkpoint().unwrap();
    assert!(ck.tail_offset > consts::HEADER_SIZE as u64);
    assert_eq!(ck.file_length, session.b.sink.bytes.len() as u64);
    assert!(ck.tile_count > 0 && ck.scan_count > 0);

    let snap0 = session.b.sink.bytes.clone();
    let (mut f, _) = checkpoint_tiles(&snap0);
    assert_eq!(f.header.flags & FLAG_BUILD_COMPLETE, 0);
    assert_eq!(f.header.file_length, snap0.len() as u64);

    // structure: children contiguous/in range, counts agree with META
    let probs = crate::verify::verify_structure(&mut f);
    assert!(probs.is_empty(), "{probs:?}");
    assert_eq!(f.scans.len() as u64, ck.scan_count);

    // every tile payload in the provisional index inflates and decodes
    for i in 0..f.tiles.len() {
        let t = f.read_tile(i).unwrap();
        match t {
            crate::reader::Tile::Grid { tile, .. } => assert!(tile.w > 0 && tile.h > 0),
            crate::reader::Tile::Exact { tile, .. } => assert!(!tile.scans.is_empty()),
        }
    }

    // D5: the provisional META key records how far the build has read
    let p = f.meta.provisional.expect("provisional META key");
    assert_eq!(p.bytes_consumed, session.bytes_consumed());
    assert_eq!(p.source_size_bytes, opts.source_size_bytes);
    assert!(f.provisional.is_some());

    // the strict open still rejects a checkpoint file (S5 behaviour)
    assert!(crate::reader::LcmsFile::open(crate::reader::MemSource::new(snap0.clone())).is_err());

    // checkpoint twice in a row: byte-identical writes apart from the
    // generation counter (MS2 plan 1.3 counts every tail write)
    let before = session.b.sink.bytes[..ck.file_length as usize].to_vec();
    let ck2 = session.checkpoint().unwrap();
    let after = &session.b.sink.bytes[..ck2.file_length as usize];
    assert_same_except_generation(&before, after);
    assert_eq!(ck2.tail_offset, ck.tail_offset);
    assert_eq!(ck2.file_length, ck.file_length);

    // keep building: the snapshot taken at a checkpoint stays openable
    session.step(usize::MAX).unwrap();
    let (mut f0, _) = checkpoint_tiles(&snap0);
    assert!(crate::verify::verify_structure(&mut f0).is_empty());
    let scan_points: u64 = f0.scans.iter().map(|s| u64::from(s.n_points)).sum();
    assert_eq!(f0.meta.point_count, scan_points);

    // the next checkpoint overwrites the provisional tail (D5): tile offsets
    // and payload lengths keep the same contents (except index/first_child/level)
    let ck3 = session.checkpoint().unwrap();
    assert!(ck3.tail_offset > ck.tail_offset);
    let snap3 = session.b.sink.bytes.clone();
    let (_f3, t3) = checkpoint_tiles(&snap3);
    let mut old_tiles = f0.tiles.clone();
    for (i, rec) in old_tiles.iter_mut().enumerate() {
        rec.first_child = 0;
        rec.level = 0;
        // match by payload identity, since BFS index changes between checkpoints
        let matching: Vec<_> = t3
            .iter()
            .filter(|(_, l, rl)| {
                let _ = i;
                *l == rec.length && *rl == rec.raw_length
            })
            .collect();
        assert!(
            matching.iter().any(|(o, _, _)| *o == rec.offset),
            "tile {i} payload {}..{} missing at the next checkpoint",
            rec.offset,
            rec.offset + u64::from(rec.length)
        );
    }
}

#[test]
fn checkpointed_builds_are_byte_identical_for_every_preset() {
    let presets = [
        synth::presets::tiny(),
        synth::presets::small(),
        synth::presets::big(3),
    ];
    for params in &presets {
        let buf = synth_buf(params);
        let opts = opts_with_strips(buf.len(), 7);

        let (plain_summary, plain_sink) = build(
            MzmlReader::new(&buf[..]).unwrap(),
            VecSink::default(),
            &opts,
            &mut |_b, _s| {},
        )
        .unwrap();

        let mut session = BuildSession::new(
            MzmlReader::new(&buf[..]).unwrap(),
            VecSink::default(),
            opts.clone(),
        );
        let mut prev_tiles: Option<Vec<TileRecord>> = None;
        loop {
            let st = session.step(7).unwrap();
            match st {
                StepStatus::InputEnded => break,
                StepStatus::Working => continue,
                StepStatus::StripBuilt => {}
            }
            let ck = session.checkpoint().unwrap();
            let (mut f, _) = checkpoint_tiles(&session.b.sink.bytes);
            assert_eq!(f.header.flags & FLAG_BUILD_COMPLETE, 0);
            assert!(crate::verify::verify_structure(&mut f).is_empty());
            assert_eq!(f.scans.len() as u64, ck.scan_count);
            let mut recs = f.tiles.clone();
            for i in 0..f.tiles.len() {
                f.read_tile(i).unwrap();
            }
            if let Some(prev) = &prev_tiles {
                // payload identity (offset, length, raw_length) is stable
                let stable: Vec<(u64, u32, u32)> = recs
                    .iter()
                    .map(|r| (r.offset, r.length, r.raw_length))
                    .collect();
                for p in prev {
                    assert!(
                        stable.contains(&(p.offset, p.length, p.raw_length)),
                        "preset n_scans={}: tile payload {} moved between checkpoints",
                        params.n_scans,
                        p.offset
                    );
                }
                // record contents identical except index/first_child/level
                for p in prev {
                    let mut q = *p;
                    q.first_child = 0;
                    q.level = 0;
                    let mut q_found = None;
                    for r in &mut recs {
                        let mut c = *r;
                        c.first_child = 0;
                        c.level = 0;
                        if c.offset == q.offset {
                            q_found = Some(c);
                            break;
                        }
                    }
                    let q_found = q_found.expect("checkpoint tile record disappeared entirely");
                    assert_eq!(
                        format!("{q_found:?}"),
                        format!("{q:?}"),
                        "preset: checkpoint tile record contents changed"
                    );
                }
            }
            prev_tiles = Some(recs);
        }
        let (ck_summary, ck_sink) = session.finish_with_sink().unwrap();
        assert_same_except_generation(&plain_sink.bytes, &ck_sink.bytes);
        assert_eq!(plain_summary.scan_count, ck_summary.scan_count);
        assert_eq!(plain_summary.point_count, ck_summary.point_count);
        assert_eq!(plain_summary.tile_count, ck_summary.tile_count);
        assert_eq!(plain_summary.file_length, ck_summary.file_length);
    }
}

#[test]
fn final_file_is_byte_identical_with_and_without_checkpoints() {
    let buf = synth_buf(&synth::presets::small());
    let opts = opts_with_strips(buf.len(), 10);

    let (plain_summary, plain_sink) = build(
        MzmlReader::new(&buf[..]).unwrap(),
        VecSink::default(),
        &opts,
        &mut |_b, _s| {},
    )
    .unwrap();

    let mut session =
        BuildSession::new(MzmlReader::new(&buf[..]).unwrap(), VecSink::default(), opts);
    loop {
        let st = session.step(usize::MAX).unwrap();
        if st == StepStatus::InputEnded {
            break;
        }
        session.checkpoint().unwrap();
    }
    let (ck_summary, ck_sink) = session.finish_with_sink().unwrap();
    assert_same_except_generation(&plain_sink.bytes, &ck_sink.bytes);
    assert_eq!(plain_summary.scan_count, ck_summary.scan_count);
    assert_eq!(plain_summary.tile_count, ck_summary.tile_count);
    assert_eq!(plain_summary.file_length, ck_summary.file_length);
}

#[test]
fn min_intensity_drops_points_and_clears_faithful() {
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        min_intensity: Some(100.0),
        ..Default::default()
    };
    let (bytes, summary) = build_from_synth(
        &synth::presets::tiny(),
        &synth::WriteOptions::default(),
        opts,
    );
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    assert!(!summary.faithful);
    assert!(!d.meta.faithful);
    assert_eq!(d.meta.options.min_intensity, Some(100.0));
    // every stored point is >= the threshold
    for t in d.tiles.iter().filter(|t| t.kind == TILE_KIND_EXACT) {
        let e = ExactTile::decode(&tile_payload(&d, t)).unwrap();
        assert!(e.intensity.iter().all(|&i| i >= 100.0));
    }
    let (_, s2) = build_from_synth(
        &synth::presets::tiny(),
        &synth::WriteOptions::default(),
        BuilderOptions::default(),
    );
    assert!(summary.point_count < s2.point_count);
}

#[test]
fn progress_is_called_once_per_strip() {
    let params = synth::presets::small();
    let mzml = synth::generate(&params);
    let mut buf = Vec::new();
    synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
    let reader = MzmlReader::new(&buf[..]).unwrap();
    let sink = VecSink::default();
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        strip_max_scans: 10,
        ..Default::default()
    };
    let mut calls: Vec<(u64, u64)> = Vec::new();
    build(reader, sink, &opts, &mut |b, s| calls.push((b, s))).unwrap();
    // 300 scans in strips of <= 10 scans -> >= 30 strips, scans_done non-decreasing
    assert!(calls.len() >= 30, "strips {}", calls.len());
    for w in calls.windows(2) {
        assert!(w[1].1 >= w[0].1);
    }
    assert_eq!(calls.last().unwrap().1, 300);
}

#[test]
fn build_is_deterministic() {
    let (a, sa) = build_from_synth(
        &synth::presets::tiny(),
        &synth::WriteOptions::default(),
        BuilderOptions::default(),
    );
    let (b, sb) = build_from_synth(
        &synth::presets::tiny(),
        &synth::WriteOptions::default(),
        BuilderOptions::default(),
    );
    // K3 step 1: the phase timings are not deterministic; the rest must be
    let mut sa = sa;
    let mut sb = sb;
    sa.timing = BuildTiming::default();
    sb.timing = BuildTiming::default();
    assert_eq!(a, b);
    assert_eq!(sa, sb);
}

#[test]
fn large_point_counts_survive_in_records() {
    // u64 offsets / u32 counts sanity: 1000 scans x ~150 points
    let mut p = synth::presets::tiny();
    p.n_scans = 1000;
    p.scan_spacing_seconds = 1.0;
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        strip_max_scans: 100,
        ..Default::default()
    };
    let (bytes, summary) = build_from_synth(&p, &synth::WriteOptions::default(), opts);
    let d = decode_file(bytes);
    check_invariants(&d, &summary);
    assert_eq!(summary.scan_count, 1000);
}

// --- K2b part C: source metadata (SRCM) ---------------------------------

#[test]
fn mzml_build_stores_the_header_as_srcm() {
    let buf = synth_buf(&synth::presets::tiny());
    let src = crate::mzml::MzmlSource::new(&buf[..]).unwrap();
    let (_, sink) = build(
        src,
        VecSink::default(),
        &opts_with_strips(buf.len(), 10),
        &mut |_b, _s| {},
    )
    .unwrap();
    let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
    let srcm = f.srcm.clone().expect("SRCM section present");
    let v: serde_json::Value = serde_json::from_str(&srcm).unwrap();
    assert_eq!(v["source_format"], "mzML");
    let head = v["mzml_header"].as_str().unwrap();
    assert!(
        head.starts_with("<?xml") || head.starts_with("<mzML") || head.starts_with("<indexedmzML"),
        "mzml_header starts with {head:.60}"
    );
    assert!(!head.contains("<spectrumList"));
}

#[test]
fn checkpoint_tails_have_no_srcm() {
    let buf = synth_buf(&synth::presets::tiny());
    let src = crate::mzml::MzmlSource::new(&buf[..]).unwrap();
    let mut session = BuildSession::new(src, VecSink::default(), opts_with_strips(buf.len(), 10));
    session.step(usize::MAX).unwrap();
    let ck = session.checkpoint().unwrap();
    let snap = session.b.sink.bytes[..ck.file_length as usize].to_vec();
    let f = crate::reader::LcmsFile::open_with(crate::reader::MemSource::new(snap), true).unwrap();
    assert!(
        f.srcm.is_none(),
        "SRCM must not appear in a provisional tail"
    );
}

#[test]
fn stream_meta_record_becomes_srcm_verbatim() {
    use crate::scanstream::ScanStreamWriter;
    let scans = mzml_scans();
    let meta_text = r#"{"source_format":"ThermoRaw","raw_file":"a.raw"}"#;
    let mut stream: Vec<u8> = Vec::new();
    {
        let mut w = ScanStreamWriter::new(&mut stream, 0, false).unwrap();
        w.write_metadata(meta_text).unwrap();
        for s in &scans {
            w.write_scan(s).unwrap();
        }
        w.finish().unwrap();
    }
    let reader = crate::scanstream::ScanStreamReader::new(&stream[..]).unwrap();
    let (_, sink) = build(
        reader,
        VecSink::default(),
        &opts_with_strips(stream.len(), 10),
        &mut |_b, _s| {},
    )
    .unwrap();
    let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
    assert_eq!(f.srcm.as_deref(), Some(meta_text));
}

#[test]
fn stream_without_meta_has_no_srcm_and_opens() {
    use crate::scanstream::ScanStreamWriter;
    let scans = mzml_scans();
    let mut stream: Vec<u8> = Vec::new();
    {
        let mut w = ScanStreamWriter::new(&mut stream, 0, false).unwrap();
        for s in &scans {
            w.write_scan(s).unwrap();
        }
        w.finish().unwrap();
    }
    let reader = crate::scanstream::ScanStreamReader::new(&stream[..]).unwrap();
    let (_, sink) = build(
        reader,
        VecSink::default(),
        &opts_with_strips(stream.len(), 10),
        &mut |_b, _s| {},
    )
    .unwrap();
    let mut f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
    assert!(f.srcm.is_none());
    assert!(crate::verify::verify_structure(&mut f).is_empty());
}

/// tiny synth scans as `mzml::Scan`, RT ascending.
fn mzml_scans() -> Vec<Scan> {
    synth::generate(&synth::presets::tiny())
        .into_iter()
        .enumerate()
        .map(|(i, sc)| Scan {
            spectrum_index: i as u32,
            rt_seconds: sc.rt_seconds,
            mode: sc.mode,
            mz: sc.mz,
            intensity: sc.intensity,
            ms_level: 1,
            native_id: format!("scan={}", i + 1),
            type_key: String::new(),
            scan_window: None,
            ms2: None,
            mobility: None,
        })
        .collect()
}

#[test]
fn invalid_source_metadata_is_skipped_not_fatal() {
    struct Bad {
        scans: Vec<Scan>,
    }
    impl ScanSource for Bad {
        fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
            Ok(self.scans.pop())
        }
        fn bytes_consumed(&self) -> u64 {
            0
        }
        fn source_metadata(&mut self) -> Option<String> {
            Some("not json".to_string())
        }
    }
    let mut scans = mzml_scans();
    scans.reverse(); // pop hands them back in ascending RT
    let (summary, sink) = build(
        Bad { scans },
        VecSink::default(),
        &BuilderOptions::default(),
        &mut |_b, _s| {},
    )
    .unwrap();
    assert!(summary.srcm_invalid, "the build must flag the bad text");
    let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
    assert!(f.srcm.is_none(), "no SRCM section for invalid metadata");
}

// --- C4: MS2 store tests (MS2 plan 1.5-1.8) -------------------------------

fn ms2_opts(ms2: Ms2Mode) -> BuilderOptions {
    BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        ms2,
        ..Default::default()
    }
}

fn ms2_file(
    preset: impl Fn() -> synth::SynthParams,
    ms2: Ms2Mode,
) -> crate::reader::LcmsFile<crate::reader::MemSource> {
    let (bytes, _) = build_from_synth(&preset(), &synth::WriteOptions::default(), ms2_opts(ms2));
    crate::reader::LcmsFile::open(crate::reader::MemSource::new(bytes)).unwrap()
}

/// (mz, intensity) peaks of every M2IX record, via their blocks.
fn ms2_peaks_of(
    f: &mut crate::reader::LcmsFile<crate::reader::MemSource>,
) -> Vec<(Vec<f64>, Vec<f32>)> {
    let m2ix = f.m2ix.clone().unwrap();
    let mut out = Vec::with_capacity(m2ix.len());
    for rec in &m2ix {
        if rec.flags & MS2_FLAG_PEAKS == 0 {
            out.push((Vec::new(), Vec::new()));
            continue;
        }
        let (mz, ints) = f.read_ms2_block(rec.block as usize).unwrap();
        let a = rec.first_peak as usize;
        let n = rec.n_peaks as usize;
        out.push((mz[a..a + n].to_vec(), ints[a..a + n].to_vec()));
    }
    out
}

fn ms2_presets() -> (synth::SynthParams, synth::SynthParams) {
    (synth::presets::small_dda(), synth::presets::small_dia())
}

#[test]
fn ms2_dda_default_index_and_peak_filter() {
    let (preset, _) = ms2_presets();
    let mut f = ms2_file(|| preset.clone(), Ms2Mode::Top(None));
    let m = f.meta.ms2.clone().expect("ms2 meta");
    assert_eq!(m.acquisition, Ms2Acquisition::Dda);
    assert_eq!(m.top_n, Some(20));
    assert_eq!(m.window_mz, 100.0);
    assert_eq!(m.spectra, 1500);
    assert_eq!(f.m2ix.as_ref().unwrap().len(), 1500);
    assert!(f.m2wn.is_none(), "no window table for DDA");

    // native IDs round-trip through SIDS for every spectrum
    let sids = f.sids.clone().unwrap();
    assert_eq!(sids.len(), 1800);
    for s in &sids {
        assert_eq!(
            String::from_utf8(s.id.clone()).unwrap(),
            format!(
                "controllerType=0 controllerNumber=1 scan={}",
                s.spectrum_index + 1
            )
        );
    }

    let m2ix = f.m2ix.clone().unwrap();
    let peaks = ms2_peaks_of(&mut f);
    assert_eq!(peaks.len(), 1500);
    let stored: u64 = peaks.iter().map(|p| p.0.len() as u64).sum();
    assert_eq!(stored, m.peaks_stored);
    assert!(
        m.peaks_stored < m.peaks_source,
        "top filter must drop peaks"
    );
    for (i, (mz, ints)) in peaks.iter().enumerate() {
        assert_eq!(mz.len(), m2ix[i].n_peaks as usize);
        assert!(ints.iter().all(|v| *v != 0.0), "record {i} kept a zero");
        if let Some(w) = mz.windows(2).find(|w| w[1] <= w[0]) {
            panic!("record {i}: m/z not ascending: {w:?}");
        }
        let mut per_window: std::collections::BTreeMap<i64, usize> = Default::default();
        for x in mz.iter() {
            *per_window.entry((*x / 100.0).floor() as i64).or_default() += 1;
        }
        if let Some((&w, &n)) = per_window.iter().max_by_key(|(_, n)| **n) {
            assert!(n <= 20, "record {i}: {n} peaks in window {w}");
        }
    }

    // the most intense peak of each source spectrum survives: compare with
    // --ms2 all, whose records cover the same source spectra in the same order
    let (preset, _) = ms2_presets();
    let mut f_all = ms2_file(|| preset.clone(), Ms2Mode::All);
    let m_all = f_all.meta.ms2.clone().unwrap();
    assert_eq!(m_all.top_n, None);
    assert_eq!(m_all.peaks_stored, m.peaks_source);
    let peaks_all = ms2_peaks_of(&mut f_all);
    assert_eq!(peaks_all.len(), 1500);
    for i in 0..1500 {
        let src = peaks_all[i].1.iter().copied().fold(0.0f32, f32::max);
        let kept = peaks[i].1.iter().copied().fold(0.0f32, f32::max);
        assert_eq!(kept, src, "record {i}: brightest source peak lost");
    }
}

#[test]
fn ms1_key_ignores_lock() {
    assert_eq!(
        normalize_ms1_key("FTMS + p NSI Full lock ms [400.0000-1000.0000]"),
        normalize_ms1_key("FTMS + p NSI Full ms [400.0000-1000.0000]")
    );
    assert_eq!(normalize_ms1_key("+|SIM|x"), "+|SIM|x");
    assert_ne!(
        normalize_ms1_key("FTMS + p NSI Full ms [400.0000-1000.0000]"),
        normalize_ms1_key("FTMS - p NSI Full ms [400.0000-1000.0000]")
    );
}

#[test]
fn classify_ms2_repeated_dda_precursors_are_dda() {
    // 500 DDA spectra cycling over 98 background ions, +-0.8 m/z
    let mut b = Vec::new();
    for i in 0..500 {
        let t = 320.0 + 7.3 * (i % 98) as f64;
        b.push((t - 0.8, t + 0.8));
    }
    assert_eq!(classify_ms2(&b), Ms2Acquisition::Dda);
}

#[test]
fn classify_ms2_tiling_windows_are_dia() {
    let mut b = Vec::new();
    for i in 0..500 {
        let lo = 400.0 + 23.0 * (i % 26) as f64;
        b.push((lo, lo + 24.0)); // 1 m/z overlap
    }
    assert_eq!(classify_ms2(&b), Ms2Acquisition::Dia);
    assert_eq!(classify_ms2(&[]), Ms2Acquisition::Unknown);
    assert_eq!(
        classify_ms2(&[(f64::NAN, f64::NAN)]),
        Ms2Acquisition::Unknown
    );
}

#[test]
fn ms2_off_writes_m2ix_and_sids_but_no_blocks() {
    let (preset, _) = ms2_presets();
    let f = ms2_file(|| preset.clone(), Ms2Mode::Off);
    let tags: Vec<[u8; 4]> = f.dir.iter().map(|e| e.tag).collect();
    assert!(tags.contains(&format::TAG_M2IX));
    assert!(tags.contains(&format::TAG_SIDS));
    assert!(!tags.contains(&format::TAG_M2BK));
    assert!(!tags.contains(&format::TAG_M2WN));
    assert!(f.m2bk.is_none());
    let m = f.meta.ms2.clone().unwrap();
    assert_eq!(m.peaks, Ms2PeaksMode::Off);
    assert_eq!(m.top_n, None);
    assert_eq!(m.spectra, 1500);
    for rec in f.m2ix.as_ref().unwrap() {
        assert_eq!(rec.n_peaks, 0);
        assert_eq!(rec.flags & MS2_FLAG_PEAKS, 0);
        assert_eq!(rec.block, MS2_NO_BLOCK);
    }
}

#[test]
fn ms2_dia_windows_and_record_links() {
    let (mut preset, _) = ms2_presets();
    preset.ms2_kind = synth::Ms2Kind::Dia;
    let f = ms2_file(|| preset.clone(), Ms2Mode::Top(None));
    let m = f.meta.ms2.clone().unwrap();
    assert_eq!(m.acquisition, Ms2Acquisition::Dia);
    assert_eq!(m.top_n, Some(50));
    assert_eq!(m.spectra, 6000);
    let wn = f.m2wn.clone().unwrap();
    assert_eq!(wn.len(), 20);
    for (i, w) in wn.iter().enumerate() {
        assert_eq!(w.lo, 400.0 + 20.0 * i as f64);
        assert_eq!(w.hi, w.lo + 20.0);
    }
    for (i, rec) in f.m2ix.clone().unwrap().iter().enumerate() {
        assert_ne!(rec.window, MS2_NO_WINDOW, "record {i} has no window");
        let w = &wn[rec.window as usize];
        assert!(
            (f64::from(rec.iso_lo) - w.lo).abs() < 1e-3
                && (f64::from(rec.iso_hi) - w.hi).abs() < 1e-3,
            "record {i}: window {} is [{}, {}] not [{}, {}]",
            rec.window,
            w.lo,
            w.hi,
            rec.iso_lo,
            rec.iso_hi
        );
    }
    // every window carries many spectra
    let mut counts = vec![0u32; 20];
    for rec in f.m2ix.as_ref().unwrap() {
        counts[rec.window as usize] += 1;
    }
    assert!(counts.iter().all(|c| *c >= 3), "{counts:?}");
}

#[test]
fn ms2_ms1_selection_for_mixed_polarity() {
    let (_bytes, summary) = build_from_synth(
        &synth::presets::small_mixed(),
        &synth::WriteOptions::default(),
        ms2_opts(Ms2Mode::Top(None)),
    );
    assert_eq!(summary.scan_count, 150);
    assert_eq!(summary.ms1_skipped, 150);
    let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(_bytes)).unwrap();
    let sel = f.meta.ms1_selection.clone().expect("ms1_selection");
    assert_eq!(sel.kept, 150);
    assert_eq!(sel.skipped, 150);
    assert_eq!(f.scans.len(), 150);
    assert_eq!(f.meta.scan_count, 150);
    assert_eq!(sel.others.len(), 1);
    assert_eq!(sel.others.values().sum::<u64>(), 150);
    assert!(f.m2ix.is_none(), "small_mixed has no MS2");
}

#[test]
fn ms2_absent_sections_and_payload_identity_vs_c2() {
    let (bytes, _) = build_from_synth(
        &synth::presets::small(),
        &synth::WriteOptions::default(),
        ms2_opts(Ms2Mode::Top(None)),
    );
    let f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(bytes.clone())).unwrap();
    let tags: Vec<[u8; 4]> = f.dir.iter().map(|e| e.tag).collect();
    assert!(!tags.contains(&format::TAG_M2IX));
    assert!(!tags.contains(&format::TAG_M2BK));
    assert!(!tags.contains(&format::TAG_M2WN));
    assert!(tags.contains(&format::TAG_SIDS));
    // the bare legacy MS2 spectra are counted but not indexed
    assert_eq!(f.meta.ms2, None);
    assert!(f.sids.as_ref().unwrap().len() == f.scans.len());
    let baseline_path = format!(
        "{}/../../testdata/out/baseline_small_c2.lcms",
        env!("CARGO_MANIFEST_DIR")
    );
    let base = match std::fs::read(&baseline_path) {
        Ok(b) => b,
        Err(_) => {
            eprintln!("not run: {baseline_path} missing (C2 baseline build)");
            return;
        }
    };
    let new_tail = f.header.tail_offset as usize;
    let base_file =
        crate::reader::LcmsFile::open(crate::reader::MemSource::new(base.clone())).unwrap();
    let base_tail = base_file.header.tail_offset as usize;
    assert_eq!(
        bytes[consts::HEADER_SIZE..new_tail],
        base[consts::HEADER_SIZE..base_tail],
        "MS2 work changed tile payload bytes"
    );
}

#[test]
fn checkpointed_small_dda_matches_and_provisional_blocks_are_closed() {
    let mzml = synth::generate(&synth::presets::small_dda());
    let mut buf = Vec::new();
    synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
    // small block cap so mid-build checkpoints actually list closed blocks
    let opts = BuilderOptions {
        encoding_override: Some(1),
        intensity: pack::IntensityStorage::Lossless,
        m2bk_max_spectra: 50,
        ..opts_with_strips(buf.len(), 10)
    };

    let (plain_summary, plain_sink) = build(
        MzmlReader::new(&buf[..]).unwrap(),
        VecSink::default(),
        &opts,
        &mut |_b, _s| {},
    )
    .unwrap();
    assert_eq!(plain_summary.ms2_spectra, 1500);
    assert_eq!(plain_summary.ms2_blocks, 30);

    let mut session =
        BuildSession::new(MzmlReader::new(&buf[..]).unwrap(), VecSink::default(), opts);
    let mut saw_checkpoint_ms2 = false;
    loop {
        let st = session.step(usize::MAX).unwrap();
        if st == StepStatus::InputEnded {
            break;
        }
        let ck = session.checkpoint().unwrap();
        let (mut f, _) = checkpoint_tiles(&session.b.sink.bytes[..ck.file_length as usize]);
        assert!(crate::verify::verify_structure(&mut f).is_empty());
        if let Some(m2bk) = &f.m2bk {
            assert!(!m2bk.is_empty(), "a mid-build tail must list closed blocks");
            saw_checkpoint_ms2 = true;
            let m2ix = f.m2ix.clone().unwrap();
            let mut covered = 0usize;
            for (i, b) in m2bk.iter().enumerate() {
                let start = b.first_spectrum as usize;
                let end = start + b.spectrum_count as usize;
                for rec in &m2ix[start..end] {
                    assert_eq!(rec.block, i as u32);
                    assert_ne!(rec.flags & MS2_FLAG_PEAKS, 0);
                }
                covered += end - start;
            }
            // M2IX records past the covered prefix have peaks only for pending
            // (decided) spectra buffered in this strip - and none of those may
            // claim a block.
            for rec in &m2ix[covered..] {
                assert_eq!(rec.block, MS2_NO_BLOCK);
                assert_eq!(rec.flags & MS2_FLAG_PEAKS, 0);
            }
        }
    }
    assert!(saw_checkpoint_ms2);
    let (ck_summary, ck_sink) = session.finish_with_sink().unwrap();
    assert_same_except_generation(&plain_sink.bytes, &ck_sink.bytes);
    assert_eq!(ck_summary.ms2_spectra, 1500);
    assert_eq!(ck_summary.scan_count, 300);
}

#[test]
fn mobility_synthetic_build_and_verify() {
    let source = crate::synth_mobility::SynthMobilitySource::new();
    let opts = BuilderOptions {
        source_name: "synthetic_mobility".into(),
        ..Default::default()
    };
    let (_summary, sink) = build(source, VecSink::default(), &opts, &mut |_b, _s| {}).unwrap();
    let mut f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink.bytes)).unwrap();
    assert_eq!(
        crate::verify::verify_structure(&mut f),
        Vec::<String>::new()
    );

    let (meta_mob, records, k0) = f.mobility().unwrap().expect("mobility sections");
    assert_eq!(meta_mob.frame_count, 60);
    assert_eq!(meta_mob.scan_count, 100);
    assert_eq!(k0.len(), 100);
    assert_eq!(records.len(), 60);
    let ids: Vec<u32> = records.iter().map(|r| r.scan_id).collect();
    assert_eq!(ids, (0..60u32).collect::<Vec<_>>());
    let mut total_points = 0u64;
    for rec in &records {
        let frame = f.read_mobility_frame(rec).unwrap();
        assert_eq!(frame.offsets.len(), 101);
        assert_eq!(frame.tof.len() as u32, rec.n_points);
        total_points += u64::from(rec.n_points);
        let sum: f64 = frame.intensity.iter().map(|&v| f64::from(v)).sum();
        let tic = f64::from(f.scans[rec.scan_id as usize].tic);
        assert!(
            (sum - tic).abs() <= 1e-5 * sum.max(tic) + 1e-12,
            "scan {}: sum {sum} vs tic {tic}",
            rec.scan_id
        );
    }
    assert_eq!(meta_mob.point_count, total_points);
}

#[test]
fn mobility_off_omits_sections_and_keeps_tiles_and_scan_identical() {
    let opts_on = BuilderOptions {
        source_name: "synthetic_mobility".into(),
        mobility: true,
        ..Default::default()
    };
    let opts_off = BuilderOptions {
        mobility: false,
        ..opts_on.clone()
    };
    let (_, sink_on) = build(
        crate::synth_mobility::SynthMobilitySource::new(),
        VecSink::default(),
        &opts_on,
        &mut |_b, _s| {},
    )
    .unwrap();
    let (_, sink_off) = build(
        crate::synth_mobility::SynthMobilitySource::new(),
        VecSink::default(),
        &opts_off,
        &mut |_b, _s| {},
    )
    .unwrap();

    let f_on = crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink_on.bytes.clone()))
        .unwrap();
    let f_off =
        crate::reader::LcmsFile::open(crate::reader::MemSource::new(sink_off.bytes.clone()))
            .unwrap();

    assert!(f_off.meta.mobility.is_none());
    assert!(f_off.mobx.is_none());
    assert!(f_off.moim.is_none());
    assert!(f_off.mobility().unwrap().is_none());
    let off_tags: Vec<[u8; 4]> = f_off.dir.iter().map(|e| e.tag).collect();
    assert!(!off_tags.contains(&format::TAG_MOBX));
    assert!(!off_tags.contains(&format::TAG_MOIM));

    // SCAN section bytes (stored and decoded) are byte-identical
    let scan_entry_on = f_on.dir.iter().find(|e| e.tag == format::TAG_SCAN).unwrap();
    let scan_entry_off = f_off
        .dir
        .iter()
        .find(|e| e.tag == format::TAG_SCAN)
        .unwrap();
    assert_eq!(
        &sink_on.bytes
            [scan_entry_on.offset as usize..(scan_entry_on.offset + scan_entry_on.length) as usize],
        &sink_off.bytes[scan_entry_off.offset as usize
            ..(scan_entry_off.offset + scan_entry_off.length) as usize]
    );
    assert_eq!(f_on.scans, f_off.scans);

    // Every tile payload and every non-offset TileRecord field is byte-identical
    assert_eq!(f_on.tiles.len(), f_off.tiles.len());
    for (t_on, t_off) in f_on.tiles.iter().zip(&f_off.tiles) {
        let mut norm_on = *t_on;
        let mut norm_off = *t_off;
        norm_on.offset = 0;
        norm_off.offset = 0;
        assert_eq!(norm_on, norm_off);
        assert_eq!(
            &sink_on.bytes[t_on.offset as usize..t_on.offset as usize + t_on.length as usize],
            &sink_off.bytes[t_off.offset as usize..t_off.offset as usize + t_off.length as usize]
        );
    }
}

#[test]
fn mzml_small_preset_has_no_mobility_sections() {
    let (bytes, _) = build_from_synth(
        &synth::presets::small(),
        &synth::WriteOptions::default(),
        BuilderOptions::default(),
    );
    let mut f = crate::reader::LcmsFile::open(crate::reader::MemSource::new(bytes)).unwrap();
    assert_eq!(
        crate::verify::verify_structure(&mut f),
        Vec::<String>::new()
    );
    assert!(f.meta.mobility.is_none());
    assert!(f.mobx.is_none());
    assert!(f.moim.is_none());
    assert!(f.mobility().unwrap().is_none());
    let tags: Vec<[u8; 4]> = f.dir.iter().map(|e| e.tag).collect();
    assert!(!tags.contains(&format::TAG_MOBX));
    assert!(!tags.contains(&format::TAG_MOIM));
}

#[test]
fn mobility_checkpoint_provisional_tail_lists_only_written_strip_blocks() {
    let opts = BuilderOptions {
        source_name: "synthetic_mobility".into(),
        strip_max_scans: 15,
        ..Default::default()
    };
    let (_, plain_sink) = build(
        crate::synth_mobility::SynthMobilitySource::new(),
        VecSink::default(),
        &opts,
        &mut |_b, _s| {},
    )
    .unwrap();

    let mut session = BuildSession::new(
        crate::synth_mobility::SynthMobilitySource::new(),
        VecSink::default(),
        opts,
    );
    let mut ck_counts = Vec::new();
    loop {
        let st = session.step(usize::MAX).unwrap();
        if st == StepStatus::InputEnded {
            break;
        }
        let ck = session.checkpoint().unwrap();
        let bytes = &session.b.sink.bytes[..ck.file_length as usize];
        let mut f =
            crate::reader::LcmsFile::open_with(crate::reader::MemSource::new(bytes.to_vec()), true)
                .unwrap();
        assert_eq!(
            crate::verify::verify_structure(&mut f),
            Vec::<String>::new()
        );
        let (meta_mob, records, _k0) = f.mobility().unwrap().expect("provisional mobility");
        assert_eq!(records.len(), f.scans.len());
        assert_eq!(meta_mob.frame_count as usize, records.len());
        for rec in &records {
            assert!((rec.scan_id as usize) < f.scans.len());
            assert!(rec.offset + u64::from(rec.length) <= ck.tail_offset);
        }
        ck_counts.push(records.len());
    }
    assert_eq!(ck_counts, vec![15, 30, 45]);
    let (_, ck_sink) = session.finish_with_sink().unwrap();
    assert_same_except_generation(&plain_sink.bytes, &ck_sink.bytes);
}

#[test]
fn mobility_blocks_without_mobility_info_fail_cleanly() {
    struct NoInfoSource(Option<Scan>);
    impl ScanSource for NoInfoSource {
        fn next_scan(&mut self) -> Result<Option<Scan>, SourceError> {
            Ok(self.0.take())
        }
        fn bytes_consumed(&self) -> u64 {
            0
        }
    }
    let raw = format::encode_frame(&format::MobilityFrame {
        offsets: vec![0, 1],
        tof: vec![100],
        intensity: vec![50],
    })
    .unwrap();
    let sc = Scan {
        spectrum_index: 0,
        rt_seconds: 10.0,
        mode: SpectrumMode::Profile,
        mz: vec![100.0],
        intensity: vec![50.0],
        ms_level: 1,
        native_id: String::new(),
        type_key: String::new(),
        scan_window: None,
        ms2: None,
        mobility: Some(raw),
    };
    let err = build(
        NoInfoSource(Some(sc)),
        VecSink::default(),
        &BuilderOptions::default(),
        &mut |_b, _s| {},
    )
    .unwrap_err();
    assert!(
        err.to_string()
            .contains("mobility blocks without mobility_info"),
        "{err}"
    );
}
