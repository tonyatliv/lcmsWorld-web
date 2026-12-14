//! Structural and fidelity verification (PLAN.md Part C, S5 step 2).

use crate::consts;
use crate::format::{self, ExactTile, TILE_KIND_EXACT, TILE_KIND_GRID};
use crate::mzml::{self, MzmlReader};
use crate::reader::{ByteSource, LcmsFile};

#[derive(Debug, thiserror::Error)]
pub enum VerifyError {
    #[error("reader error: {0}")]
    Read(#[from] crate::reader::ReadError),
    #[error("source mzml error: {0}")]
    Mzml(#[from] mzml::MzmlError),
    #[error("format error: {0}")]
    Format(#[from] format::FormatError),
    #[error("meta options min_intensity {0:?} but verify was not given the same filter")]
    FilterMismatch(String),
    #[error("scan {index} (rt {rt}): mzML {mzml_count} points / hash {mzml_hash:#018x}, file {file_count} points / hash {file_hash:#018x}")]
    ScanMismatch {
        index: usize,
        rt: f64,
        mzml_count: u64,
        file_count: u64,
        mzml_hash: u64,
        file_hash: u64,
    },
    #[error("scan {index} (rt {rt}): file rt {file_rt} != mzML rt {mzml_rt}")]
    RtMismatch {
        index: usize,
        rt: f64,
        file_rt: f64,
        mzml_rt: f64,
    },
    #[error("mzML has {mzml} MS1 scans but the file's scan table has {file}")]
    ScanCountMismatch { mzml: u64, file: u64 },
    #[error("scan {index} (rt {rt}): {detail}")]
    PointMismatch {
        index: usize,
        rt: f64,
        detail: String,
    },
    #[error("this log-scaled file was built with a min_intensity filter: filtered intensities cannot be matched back exactly; rebuild with --lossless to verify")]
    LossyFiltered,
    #[error("{count} structural problems found (see printed list)")]
    Structure { count: usize },
}

/// PLAN_COMPRESS 1.6: the intensity tolerance for `losstype = "scheme1"`
/// files (rel error + 1e-7); None for exact files.
pub fn intensity_tol(meta: &format::Meta) -> Option<f64> {
    match &meta.storage {
        Some(st) if st.losstype == "scheme1" => {
            Some(st.intensity_rel_error.unwrap_or(0.001) + 1e-7)
        }
        _ => None,
    }
}

fn close_rel(a: f32, b: f32, tol: f64) -> bool {
    let (a, b) = (f64::from(a), f64::from(b));
    (a - b).abs() <= tol * a.max(b) + 1e-30
}

/// 64-bit order-sensitive hash of one point, combined per point with
/// wrapping addition (B-fidelity spec: `sum hash(mz_bits, intensity_bits)`).
pub fn point_hash(mz: f64, intensity: f32) -> u64 {
    let m = mz.to_bits();
    let q = u64::from(intensity.to_bits());
    m.rotate_left(11).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ q.rotate_left(29)
}

/// K2b rule A4: how many tile records have a kind or encoding this reader does
/// not understand (never decoded, reported as a warning by `lcms verify`).
pub fn unknown_tile_count(file: &crate::reader::LcmsFile<impl crate::reader::ByteSource>) -> usize {
    file.tiles
        .iter()
        .filter(|t| {
            (t.kind != format::TILE_KIND_GRID && t.kind != format::TILE_KIND_EXACT)
                || (u32::from(t.encoding) != format::ENCODING_RAW
                    && u32::from(t.encoding) != format::ENCODING_ZLIB
                    && u32::from(t.encoding) != format::ENCODING_PACK as u32)
        })
        .count()
}

/// All structural checks from S5, collected rather than short-circuited.
/// Returns the list of problems (empty means the file is structurally sound).
pub fn verify_structure<S: ByteSource>(file: &mut LcmsFile<S>) -> Vec<String> {
    let mut problems: Vec<String> = Vec::new();
    let t = &file.tiles;
    let n = t.len();

    // payload ranges inside the file and non-overlapping with each other
    let mut ranges: Vec<(u64, u64, usize)> = t
        .iter()
        .enumerate()
        .map(|(i, r)| (r.offset, r.offset + u64::from(r.length), i))
        .collect();
    for (a, b, i) in &ranges {
        if *b > file.header.file_length {
            problems.push(format!(
                "tile {i}: payload {a}..{b} extends past file end {}",
                file.header.file_length
            ));
        }
    }
    ranges.sort();
    for w in ranges.windows(2) {
        if w[0].1 > w[1].0 {
            problems.push(format!(
                "tile {} payload {}..{} overlaps tile {} {}..{}",
                w[0].2, w[0].0, w[0].1, w[1].2, w[1].0, w[1].1
            ));
        }
    }

    // counts agree with META
    if file.scans.len() as u64 != file.meta.scan_count {
        problems.push(format!(
            "scan table has {} records but META says {}",
            file.scans.len(),
            file.meta.scan_count
        ));
    }
    let scan_points: u64 = file.scans.iter().map(|s| u64::from(s.n_points)).sum();
    if scan_points != file.meta.point_count {
        problems.push(format!(
            "scan table point sum {scan_points} != META point_count {}",
            file.meta.point_count
        ));
    }
    let root_points: u64 = file.tiles[..file.root_count as usize]
        .iter()
        .map(|r| u64::from(r.n_points))
        .sum();
    if root_points != file.meta.point_count {
        problems.push(format!(
            "roots' n_points sum {root_points} != META point_count {}",
            file.meta.point_count
        ));
    }

    // children contiguous, in range, inside parent, and consistent
    for (i, r) in t.iter().enumerate() {
        if r.kind == TILE_KIND_GRID && r.child_count == 0 {
            problems.push(format!("tile {i}: grid tile has no children"));
        }
        if r.kind == TILE_KIND_EXACT && r.child_count != 0 {
            problems.push(format!("tile {i}: exact tile has children"));
        }
        if r.child_count == 0 {
            continue;
        }
        let f = r.first_child as usize;
        if f >= n || f + r.child_count as usize > n {
            problems.push(format!(
                "tile {i}: children {f}..{} outside tile table ({n})",
                f + r.child_count as usize
            ));
            continue;
        }
        let mut max_child = 0.0f32;
        let mut sum_child = 0u64;
        for (j, c) in t.iter().skip(f).take(r.child_count as usize).enumerate() {
            let j = f + j;
            if c.mz_min < r.mz_min || c.mz_max > r.mz_max {
                problems.push(format!(
                    "tile {j}: mz [{}, {}] outside parent {i} [{}, {}]",
                    c.mz_min, c.mz_max, r.mz_min, r.mz_max
                ));
            }
            if c.rt_min < r.rt_min || c.rt_max > r.rt_max {
                problems.push(format!(
                    "tile {j}: rt [{}, {}] outside parent {i} [{}, {}]",
                    c.rt_min, c.rt_max, r.rt_min, r.rt_max
                ));
            }
            max_child = max_child.max(c.max_intensity);
            sum_child += u64::from(c.n_points);
        }
        if max_child != r.max_intensity {
            problems.push(format!(
                "tile {i}: max_intensity {} != max of children {max_child}",
                r.max_intensity
            ));
        }
        if sum_child != u64::from(r.n_points) {
            problems.push(format!(
                "tile {i}: n_points {} != sum of children {sum_child}",
                r.n_points
            ));
        }
    }

    // payload contents match the records (decodes every tile, streaming)
    for i in 0..n {
        match file.read_tile(i) {
            Ok(crate::reader::Tile::Grid { record, tile }) => {
                if tile.w != record.grid_w || tile.h != record.grid_h {
                    problems.push(format!(
                        "tile {i}: payload {}x{} != record {}x{}",
                        tile.w, tile.h, record.grid_w, record.grid_h
                    ));
                }
                let cell_max = tile.value.iter().copied().fold(0.0f32, f32::max);
                // grid values are log-scaled in EVERY encoding-2 payload
                // (PLAN_COMPRESS 1.3), whatever the intensity mode says
                let grid_tol = if record.encoding == format::ENCODING_PACK {
                    Some(intensity_tol(&file.meta).unwrap_or(crate::pack::SCHEME1_REL_ERROR + 1e-7))
                } else {
                    None
                };
                let bad = match grid_tol {
                    Some(t) => !close_rel(cell_max, record.max_intensity, t),
                    None => cell_max != record.max_intensity,
                };
                if bad {
                    problems.push(format!(
                        "tile {i}: grid cell max {cell_max} != max_intensity {}",
                        record.max_intensity
                    ));
                }
            }
            Ok(crate::reader::Tile::Exact { record, tile }) => {
                let declared: u32 = tile.scans.iter().map(|s| s.point_count).sum();
                if declared as usize != tile.mz.len() || declared != record.n_points {
                    problems.push(format!(
                        "tile {i}: exact point counts {declared} vs payload {}",
                        tile.mz.len()
                    ));
                }
                for sc in &tile.scans {
                    let rng = sc.point_offset as usize..(sc.point_offset + sc.point_count) as usize;
                    let pts = &tile.mz[rng.clone()];
                    // the reader guarantees non-decreasing m/z (real profile files
                    // contain duplicated m/z values); strict ordering is not required
                    if let Some(w) = pts.windows(2).find(|w| w[1] < w[0]) {
                        problems.push(format!(
                            "tile {i}: m/z decreasing in scan {}: {w:?}",
                            sc.scan_id
                        ));
                    }
                    for x in pts {
                        if *x < record.mz_min || *x > record.mz_max {
                            problems.push(format!(
                                "tile {i}: point {x} outside bbox [{}, {}]",
                                record.mz_min, record.mz_max
                            ));
                            break;
                        }
                    }
                }
            }
            // K2b rule A4: unknown-kind tiles are counted by `unknown_tile_count`
            // and reported as a warning; they are not structural problems.
            Err(crate::reader::ReadError::UnknownTileKind { .. }) => {}
            Err(e) => problems.push(format!("tile {i}: payload unreadable: {e}")),
        }
    }

    // MS2 plan 1.11: directory CRC (v0.2+), SIDS, M2IX order, M2BK blocks
    if file.header.minor_version >= 2 {
        let want = crate::format::crc32(&crate::format::encode_dir(&file.dir));
        if want != file.header.dir_crc32 {
            problems.push(format!(
                "directory CRC {:#010x} but header says {:#010x}",
                want, file.header.dir_crc32
            ));
        }
    }
    // SIDS: decode_sids already enforces ascending-unique indices (1.11). A
    // provisional (checkpoint) tail may list ids for spectra whose SCAN record
    // is not yet in this tail, so no count check here.
    if let Some(m2ix) = &file.m2ix {
        if let Some(w) = m2ix.windows(2).find(|w| w[1].rt < w[0].rt) {
            problems.push(format!("M2IX RT decreasing: {} then {}", w[0].rt, w[1].rt));
        }
        let nblocks = file.m2bk.as_ref().map_or(0, |b| b.len());
        for (i, rec) in m2ix.iter().enumerate() {
            let has_peaks = rec.flags & crate::format::MS2_FLAG_PEAKS != 0;
            if has_peaks != (rec.block != crate::format::MS2_NO_BLOCK) {
                problems.push(format!(
                    "M2IX {i}: block {} but peaks flag {:#04x}",
                    rec.block, rec.flags
                ));
            }
            if has_peaks && rec.block as usize >= nblocks {
                problems.push(format!(
                    "M2IX {i}: block {} outside M2BK ({nblocks})",
                    rec.block,
                ));
            }
        }
    }
    if let Some(blocks) = file.m2bk.clone() {
        for (i, b) in blocks.iter().enumerate() {
            if b.offset < consts::HEADER_SIZE as u64
                || b.offset + u64::from(b.length) > file.header.file_length
            {
                problems.push(format!(
                    "M2BK {i}: payload {}..{} outside the file",
                    b.offset,
                    b.offset + u64::from(b.length)
                ));
            }
            let m2ix = match &file.m2ix {
                Some(v) => v,
                None => {
                    problems.push(format!("M2BK {i}: present but M2IX missing"));
                    break;
                }
            };
            let first = b.first_spectrum as usize;
            let count = b.spectrum_count as usize;
            if first + count > m2ix.len() {
                problems.push(format!(
                    "M2BK {i}: spectra {first}..{} outside M2IX ({})",
                    first + count,
                    m2ix.len()
                ));
                continue;
            }
            let sum: u32 = m2ix[first..first + count].iter().map(|r| r.n_peaks).sum();
            if sum as usize != b.peak_count as usize {
                problems.push(format!(
                    "M2BK {i}: n_peaks sum {sum} != peak_count {}",
                    b.peak_count
                ));
            }
            match file.read_ms2_block(i) {
                Ok((mz, ints)) => {
                    if mz.len() != b.peak_count as usize || ints.len() != b.peak_count as usize {
                        problems.push(format!("M2BK {i}: payload length != peak_count"));
                    }
                }
                Err(e) => problems.push(format!("M2BK {i}: payload unreadable: {e}")),
            }
        }
    }

    // PLAN_MOBILITY 1.5: MOBX, MOIM and META.mobility consistency checks
    let has_any_mob = file.meta.mobility.is_some() || file.mobx.is_some() || file.moim.is_some();
    if has_any_mob {
        if file.meta.mobility.is_none() {
            problems.push("mobility sections present in directory without META.mobility".into());
        }
        if file.mobx.is_none() {
            problems.push("META.mobility/MOIM present without MOBX section".into());
        }
        if file.moim.is_none() {
            problems.push("META.mobility/MOBX present without MOIM section".into());
        }
    }
    if let (Some(meta_mob), Some(mobx), Some(moim)) = (
        file.meta.mobility.clone(),
        file.mobx.clone(),
        file.moim.clone(),
    ) {
        if moim.len() != meta_mob.scan_count as usize {
            problems.push(format!(
                "MOIM: {} values != META.mobility.scan_count {}",
                moim.len(),
                meta_mob.scan_count
            ));
        }
        for (idx, &v) in moim.iter().enumerate() {
            if !v.is_finite() {
                problems.push(format!("MOIM scan {idx}: non-finite 1/K0 value {v}"));
            }
        }
        if mobx.len() != meta_mob.frame_count as usize {
            problems.push(format!(
                "MOBX: count {} != META.mobility.frame_count {}",
                mobx.len(),
                meta_mob.frame_count
            ));
        }
        if meta_mob.source == "bruker-tdf" && mobx.len() != file.scans.len() {
            problems.push(format!(
                "MOBX: bruker-tdf build has {} records != SCAN count {}",
                mobx.len(),
                file.scans.len()
            ));
        }
        let mob_points: u64 = mobx.iter().map(|r| u64::from(r.n_points)).sum();
        if mob_points != meta_mob.point_count {
            problems.push(format!(
                "MOBX: n_points sum {mob_points} != META.mobility.point_count {}",
                meta_mob.point_count
            ));
        }
        for (i, rec) in mobx.iter().enumerate() {
            if i > 0 && rec.scan_id <= mobx[i - 1].scan_id {
                problems.push(format!(
                    "MOBX {i} (scan_id {}): scan_id not strictly ascending after MOBX {} (scan_id {})",
                    rec.scan_id,
                    i - 1,
                    mobx[i - 1].scan_id
                ));
            }
            if (rec.scan_id as usize) >= file.scans.len() {
                problems.push(format!(
                    "MOBX {i} (scan_id {}): scan_id >= SCAN count {}",
                    rec.scan_id,
                    file.scans.len()
                ));
            }
            if rec.offset < consts::HEADER_SIZE as u64
                || rec.offset + u64::from(rec.length) > file.header.file_length
            {
                problems.push(format!(
                    "MOBX {i} (scan_id {}): payload {}..{} outside the file ({})",
                    rec.scan_id,
                    rec.offset,
                    rec.offset + u64::from(rec.length),
                    file.header.file_length
                ));
                continue;
            }
            match file.read_mobility_frame(rec) {
                Ok(frame) => {
                    let n_scans = frame.offsets.len().saturating_sub(1);
                    if n_scans != meta_mob.scan_count as usize {
                        problems.push(format!(
                            "MOBX {i} (scan_id {}): block n_scans {n_scans} != META.mobility.scan_count {}",
                            rec.scan_id, meta_mob.scan_count
                        ));
                    }
                    let n_points = frame.tof.len() as u32;
                    if n_points != rec.n_points {
                        problems.push(format!(
                            "MOBX {i} (scan_id {}): block n_points {n_points} != record n_points {}",
                            rec.scan_id, rec.n_points
                        ));
                    }
                    let max_int = frame.intensity.iter().copied().max().unwrap_or(0) as f32;
                    if max_int != rec.max_intensity {
                        problems.push(format!(
                            "MOBX {i} (scan_id {}): block max_intensity {max_int} != record max_intensity {}",
                            rec.scan_id, rec.max_intensity
                        ));
                    }
                    if file.meta.options.min_intensity.is_none()
                        && (rec.scan_id as usize) < file.scans.len()
                    {
                        let sum: f64 = frame.intensity.iter().map(|&v| f64::from(v)).sum();
                        let tic = f64::from(file.scans[rec.scan_id as usize].tic);
                        if (sum - tic).abs() > 1e-5 * sum.abs().max(tic.abs()) + 1e-12 {
                            problems.push(format!(
                                "MOBX {i} (scan_id {}): intensity sum {sum} != SCAN tic {tic} (outside rel 1e-5)",
                                rec.scan_id
                            ));
                        }
                    }
                }
                Err(e) => problems.push(format!(
                    "MOBX {i} (scan_id {}): payload unreadable: {e}",
                    rec.scan_id
                )),
            }
        }
    }
    problems
}

/// Fidelity: re-reads the source mzML and proves every scan's points are
/// exactly represented in the file's exact tiles (count + hash), and that the
/// scan table's RTs match the mzML. Streaming, constant memory per scan.
pub fn verify_fidelity<S: ByteSource, R: std::io::Read>(
    file: &mut LcmsFile<S>,
    mzml: R,
) -> Result<u64, VerifyError> {
    // PLAN_COMPRESS 1.6: a log-scaled file cannot be hash-compared; walk the
    // scans in order and check m/z bits and intensities within the tolerance.
    if let Some(tol) = intensity_tol(&file.meta) {
        return verify_fidelity_tol(file, mzml, tol);
    }
    let filter: Option<f32> = if file.meta.faithful {
        None
    } else {
        match file.meta.options.min_intensity {
            Some(v) => Some(v),
            None => {
                return Err(VerifyError::FilterMismatch("file not faithful".into()));
            }
        }
    };

    #[derive(Default, Clone, Copy)]
    struct Acc {
        count: u64,
        hash: u64,
    }
    let mut from_mzml: Vec<Acc> = Vec::with_capacity(file.scans.len());
    let mut reader = MzmlReader::new(mzml)?;
    let mut mzml_rt: Vec<f64> = Vec::with_capacity(file.scans.len());
    while let Some(scan) = reader.next_scan()? {
        let mut acc = Acc::default();
        for (x, i) in scan.mz.iter().zip(scan.intensity.iter()) {
            if let Some(min) = filter {
                if *i < min {
                    continue;
                }
            }
            acc.count += 1;
            acc.hash = acc.hash.wrapping_add(point_hash(*x, *i));
        }
        from_mzml.push(acc);
        mzml_rt.push(scan.rt_seconds);
    }
    if from_mzml.len() as u64 != file.meta.scan_count {
        return Err(VerifyError::ScanCountMismatch {
            mzml: from_mzml.len() as u64,
            file: file.meta.scan_count,
        });
    }
    for (i, (rec, rt)) in file.scans.iter().zip(mzml_rt.iter()).enumerate() {
        if rec.rt != *rt {
            return Err(VerifyError::RtMismatch {
                index: i,
                rt: *rt,
                file_rt: rec.rt,
                mzml_rt: *rt,
            });
        }
    }

    // collect the file side from all exact tiles
    let mut from_file: Vec<Acc> = vec![Acc::default(); file.scans.len()];
    for i in 0..file.tiles.len() {
        let t = file.tiles[i];
        if t.kind != TILE_KIND_EXACT {
            continue;
        }
        let payload = file.tile_payload(i)?;
        let tile = if file.tiles[i].encoding == format::ENCODING_PACK {
            format::decode_exact_packed(&payload)?
        } else {
            ExactTile::decode(&payload)?
        };
        for sc in &tile.scans {
            let rng = sc.point_offset as usize..(sc.point_offset + sc.point_count) as usize;
            let acc = &mut from_file[sc.scan_id as usize];
            for (x, it) in tile.mz[rng.clone()].iter().zip(tile.intensity[rng].iter()) {
                acc.count += 1;
                acc.hash = acc.hash.wrapping_add(point_hash(*x, *it));
            }
        }
    }

    let mut mismatches = 0usize;
    for (i, (a, b)) in from_mzml.iter().zip(from_file.iter()).enumerate() {
        if a.count != b.count || a.hash != b.hash {
            if mismatches < 10 {
                eprintln!(
                    "scan {i} (rt {}): mzML {} points / hash {:#018x}, file {} points / hash {:#018x}",
                    file.scans[i].rt, a.count, a.hash, b.count, b.hash
                );
            }
            mismatches += 1;
        }
    }
    if mismatches > 0 {
        return Err(VerifyError::Structure { count: mismatches });
    }
    Ok(file.scans.len() as u64)
}

/// Fidelity for scheme1 (log-scaled) files: m/z bit-identical, intensities
/// within the file's stated tolerance, zeros exact. Filtered (not faithful)
/// lossy files are refused: filtered points cannot be matched back exactly.
fn verify_fidelity_tol<S: ByteSource, R: std::io::Read>(
    file: &mut LcmsFile<S>,
    mzml: R,
    tol: f64,
) -> Result<u64, VerifyError> {
    if file.meta.options.min_intensity.is_some() {
        return Err(VerifyError::LossyFiltered);
    }
    let n_scans = file.scans.len() as u64;
    let meta_scans = file.meta.scan_count;
    let mut reader = MzmlReader::new(mzml)?;
    let mut ri = crate::reader::ScanReindex::new(file);
    let mut i = 0usize;
    while let Some(src) = reader.next_scan()? {
        let scan = ri.next_scan()?.ok_or(VerifyError::ScanCountMismatch {
            mzml: (i + 1) as u64,
            file: n_scans,
        })?;
        if scan.rt_seconds != src.rt_seconds {
            return Err(VerifyError::RtMismatch {
                index: i,
                rt: src.rt_seconds,
                file_rt: scan.rt_seconds,
                mzml_rt: src.rt_seconds,
            });
        }
        if src.mz.len() != scan.mz.len() {
            return Err(VerifyError::PointMismatch {
                index: i,
                rt: src.rt_seconds,
                detail: format!(
                    "{} mzML points vs {} file points",
                    src.mz.len(),
                    scan.mz.len()
                ),
            });
        }
        for (j, ((x1, i1), (x2, i2))) in src
            .mz
            .iter()
            .zip(src.intensity.iter())
            .zip(scan.mz.iter().zip(scan.intensity.iter()))
            .enumerate()
        {
            if x1.to_bits() != x2.to_bits() {
                return Err(VerifyError::PointMismatch {
                    index: i,
                    rt: src.rt_seconds,
                    detail: format!("m/z differs at point {j}: {x1} vs {x2}"),
                });
            }
            if *i1 == 0.0 {
                if *i2 != 0.0 {
                    return Err(VerifyError::PointMismatch {
                        index: i,
                        rt: src.rt_seconds,
                        detail: format!("zero intensity at point {j} decoded as {i2}"),
                    });
                }
            } else if (f64::from(*i2) / f64::from(*i1) - 1.0).abs() > tol {
                return Err(VerifyError::PointMismatch {
                    index: i,
                    rt: src.rt_seconds,
                    detail: format!("intensity {i1} decoded as {i2}, outside +/-{tol}"),
                });
            }
        }
        i += 1;
    }
    if ri.next_scan()?.is_some() || i as u64 != meta_scans {
        return Err(VerifyError::ScanCountMismatch {
            mzml: i as u64,
            file: meta_scans,
        });
    }
    Ok(i as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::builder::{self, BuilderOptions, VecSink};
    use crate::mzml::MzmlReader as R;
    use crate::reader::MemSource;
    use crate::synth;

    fn build_pair() -> (Vec<u8>, Vec<u8>) {
        let mzml = synth::generate(&synth::presets::tiny());
        let mut buf = Vec::new();
        synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
        let reader = R::new(&buf[..]).unwrap();
        let sink = VecSink::default();
        let opts = BuilderOptions {
            encoding_override: Some(1),
            source_name: "t.mzml".into(),
            source_size_bytes: buf.len() as u64,
            strip_max_scans: 4,
            leaf_max_points: 400,
            ..Default::default()
        };
        let (_summary, sink) = builder::build(reader, sink, &opts, &mut |_b, _s| {}).unwrap();
        (buf, sink.bytes)
    }

    #[test]
    fn structure_and_fidelity_pass_on_a_built_file() {
        let (mzml, file) = build_pair();
        let mut f = LcmsFile::open(MemSource::new(file)).unwrap();
        assert_eq!(verify_structure(&mut f), Vec::<String>::new());
        let matched = verify_fidelity(&mut f, &mzml[..]).unwrap();
        assert_eq!(matched, f.meta.scan_count);
    }

    #[test]
    fn corrupt_payload_byte_is_caught() {
        let (mzml, file) = build_pair();
        let len = file.len();
        // a byte from the tail of the file: the SCAN/last payload area
        let mut bad = file.clone();
        let mid = len / 2;
        bad[mid] ^= 0xFF;
        let mut f = match LcmsFile::open(MemSource::new(bad)) {
            Ok(f) => f,
            Err(_) => return, // corrupting the tail sections may fail open: still correct
        };
        let problems = verify_structure(&mut f);
        let fidelity = verify_fidelity(&mut f, &mzml[..]);
        assert!(
            !problems.is_empty() || fidelity.is_err(),
            "corruption at byte {mid} went unnoticed"
        );
    }

    #[test]
    fn fidelity_with_min_intensity_filter_matches() {
        let mzml_scans = synth::generate(&synth::presets::tiny());
        let mut mzml = Vec::new();
        synth::write_mzml(&mzml_scans, &mut mzml, &synth::WriteOptions::default()).unwrap();
        let reader = R::new(&mzml[..]).unwrap();
        let sink = VecSink::default();
        let opts = BuilderOptions {
            encoding_override: Some(1),
            source_name: "t.mzml".into(),
            source_size_bytes: mzml.len() as u64,
            min_intensity: Some(100.0),
            ..Default::default()
        };
        let (_summary, sink) = builder::build(reader, sink, &opts, &mut |_b, _s| {}).unwrap();
        let mut f = LcmsFile::open(MemSource::new(sink.bytes)).unwrap();
        assert_eq!(verify_structure(&mut f), Vec::<String>::new());
        assert_eq!(
            verify_fidelity(&mut f, &mzml[..]).unwrap(),
            f.meta.scan_count
        );
    }

    #[test]
    fn tampered_scan_table_is_caught() {
        let (mzml, file) = build_pair();
        let mut bad = file.clone();
        // find the SCAN section via the directory and flip an rt byte
        let f0 = LcmsFile::open(MemSource::new(file)).unwrap();
        let e = f0.dir.iter().find(|e| e.tag == *b"SCAN").unwrap();
        bad[e.offset as usize + 8] ^= 0x40; // second record's rt mantissa
        let mut f = match LcmsFile::open(MemSource::new(bad)) {
            Ok(f) => f,
            Err(_) => return,
        };
        let problems = verify_structure(&mut f);
        let fidelity = verify_fidelity(&mut f, &mzml[..]);
        assert!(!problems.is_empty() || fidelity.is_err());
    }
}

#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::builder::{self, BuilderOptions, VecSink};
    use crate::mzml::MzmlReader as R;
    use crate::reader::MemSource;
    use crate::synth::{self, WriteOptions};

    /// Reduced fixture reproducing the real-data failure found on
    /// datasetB_noncent.mzML:
    /// profile spectra contain *duplicated* m/z values. Duplicates must survive
    /// build and verification (the reader guarantees non-decreasing, not strictly
    /// increasing, m/z).
    #[test]
    fn duplicated_mz_survives_build_and_verify() {
        let params = SynthParamsFixture::params();
        let mut scans = synth::generate(&params);
        let mut injected = 0usize;
        for s in &mut scans {
            if s.ms_level == 1 && s.mz.len() > 3 {
                let (x, i) = (s.mz[2], s.intensity[2]);
                s.mz.insert(2, x); // same value as the next element: duplicate
                s.intensity.insert(2, i);
                injected += 1;
            }
        }
        assert!(injected >= 2);
        let mut mzml = Vec::new();
        synth::write_mzml(
            &scans,
            &mut mzml,
            &WriteOptions {
                bits64: true,
                zlib: false,
                indexed: false,
                rt_minutes: false,
            },
        )
        .unwrap();
        let reader = R::new(&mzml[..]).unwrap();
        let sink = VecSink::default();
        let opts = BuilderOptions {
            encoding_override: Some(1),
            source_name: "dup.mzml".into(),
            source_size_bytes: mzml.len() as u64,
            ..Default::default()
        };
        let mut session = builder::BuildSession::new(reader, sink, opts);
        loop {
            if let builder::StepStatus::InputEnded = session.step(usize::MAX).unwrap() {
                break;
            }
        }
        let warnings = session.source().warnings;
        let (summary, sink) = session.finish_with_sink().unwrap();
        assert_eq!(warnings, 0); // duplicates do not trigger the sort
        let ms1_points: u64 = scans
            .iter()
            .filter(|s| s.ms_level == 1)
            .map(|s| s.mz.len() as u64)
            .sum();
        assert_eq!(summary.point_count, ms1_points);
        let mut f = LcmsFile::open(MemSource::new(sink.bytes)).unwrap();
        assert_eq!(verify_structure(&mut f), Vec::<String>::new());
        assert_eq!(verify_fidelity(&mut f, &mzml[..]).unwrap(), 4);
    }

    struct SynthParamsFixture;
    impl SynthParamsFixture {
        fn params() -> synth::SynthParams {
            synth::SynthParams {
                n_scans: 4,
                mz_step: 1.0,
                ..synth::presets::tiny()
            }
        }
    }
}
