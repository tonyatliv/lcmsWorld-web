//! Random-access reader for `.lcms` files (PLAN.md Part C, S5 step 1).

use crate::consts;
use crate::format::{self, DirEntry, ExactTile, GridTile, Header, Meta, ScanRecord, TileRecord};

#[derive(Debug, thiserror::Error)]
pub enum ReadError {
    #[error("io error: {0}")]
    Io(String),
    #[error("format error: {0}")]
    Format(#[from] format::FormatError),
    #[error("file is not an lcms file (bad magic)")]
    BadMagic,
    #[error("unsupported format version {0}")]
    UnsupportedVersion(u32),
    #[error("file is not marked build-complete")]
    Incomplete,
    #[error("section {0} missing from the directory")]
    MissingSection(String),
    #[error("header file_length {declared} does not match actual file size {actual}")]
    BadFileLength { declared: u64, actual: u64 },
    #[error("tile {index} has unknown kind {kind} or encoding {encoding} (newer writer?)")]
    UnknownTileKind {
        index: usize,
        kind: u8,
        encoding: u8,
    },
    #[error("scan {scan}: reassembly gave {got} points but the SCAN record declares {n_points}")]
    ReindexPointsMismatch {
        scan: usize,
        n_points: u32,
        got: usize,
    },
    #[error("scan {scan}: reassembled m/z values are not ascending")]
    ReindexMZNotAscending { scan: usize },
    #[error("read {offset}..{end} is outside the file ({file_len} bytes)")]
    OutOfRange {
        offset: u64,
        end: u64,
        file_len: u64,
    },
}

/// Random-access byte source. Implementations must return exactly `len` bytes
/// or an error (a short read past the end is `OutOfRange`).
#[allow(clippy::len_without_is_empty)] // len() = total bytes of the source, not a container
pub trait ByteSource {
    fn read(&mut self, offset: u64, len: usize) -> Result<Vec<u8>, ReadError>;
    fn len(&mut self) -> Result<u64, ReadError>;
    fn name(&self) -> String;
}

/// In-memory source (tests, wasm).
pub struct MemSource {
    bytes: Vec<u8>,
}

impl MemSource {
    pub fn new(bytes: Vec<u8>) -> MemSource {
        MemSource { bytes }
    }
}

impl ByteSource for MemSource {
    fn read(&mut self, offset: u64, len: usize) -> Result<Vec<u8>, ReadError> {
        let end = offset + len as u64;
        if end > self.bytes.len() as u64 {
            return Err(ReadError::OutOfRange {
                offset,
                end,
                file_len: self.bytes.len() as u64,
            });
        }
        Ok(self.bytes[offset as usize..end as usize].to_vec())
    }
    fn len(&mut self) -> Result<u64, ReadError> {
        Ok(self.bytes.len() as u64)
    }
    fn name(&self) -> String {
        "memory".to_string()
    }
}

/// Native file source.
#[cfg(not(target_arch = "wasm32"))]
pub struct FileSource {
    file: std::fs::File,
    name: String,
}

#[cfg(not(target_arch = "wasm32"))]
impl FileSource {
    pub fn open(path: &std::path::Path) -> Result<FileSource, ReadError> {
        let file = std::fs::File::open(path).map_err(|e| ReadError::Io(e.to_string()))?;
        Ok(FileSource {
            name: path.display().to_string(),
            file,
        })
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl ByteSource for FileSource {
    fn read(&mut self, offset: u64, len: usize) -> Result<Vec<u8>, ReadError> {
        use std::io::{Read, Seek, SeekFrom};
        let total = self.len()?;
        let end = offset + len as u64;
        if end > total {
            return Err(ReadError::OutOfRange {
                offset,
                end,
                file_len: total,
            });
        }
        self.file
            .seek(SeekFrom::Start(offset))
            .map_err(|e| ReadError::Io(e.to_string()))?;
        let mut buf = vec![0u8; len];
        self.file
            .read_exact(&mut buf)
            .map_err(|e| ReadError::Io(e.to_string()))?;
        Ok(buf)
    }
    fn len(&mut self) -> Result<u64, ReadError> {
        use std::io::Seek;
        self.file
            .seek(std::io::SeekFrom::End(0))
            .map_err(|e| ReadError::Io(e.to_string()))
    }
    fn name(&self) -> String {
        self.name.clone()
    }
}

/// A decoded tile payload paired with its index record.
#[derive(Debug)]
pub enum Tile {
    Grid { record: TileRecord, tile: GridTile },
    Exact { record: TileRecord, tile: ExactTile },
}

/// Decoded ion-mobility metadata and index sections: `(META.mobility, MOBX, MOIM)`.
pub type MobilitySections = (format::MetaMobility, Vec<format::MobilityRecord>, Vec<f64>);

/// An opened `.lcms` file: header, directory, META, TIDX and SCAN in memory.
/// Tile payloads are fetched on demand through the byte source.
pub struct LcmsFile<S: ByteSource> {
    pub header: Header,
    pub dir: Vec<DirEntry>,
    pub meta: Meta,
    /// D5: the META `provisional` key when this file is a checkpoint build.
    pub provisional: Option<format::ProvisionalInfo>,
    pub root_count: u32,
    pub tiles: Vec<TileRecord>,
    pub scans: Vec<ScanRecord>,
    /// K2b part C: the `SRCM` section text (a JSON object), when present.
    pub srcm: Option<String>,
    /// MS2 plan: native spectrum IDs (SIDS), sorted by spectrum index.
    pub sids: Option<Vec<format::NativeId>>,
    /// MS2 spectrum index records (M2IX), in file order.
    pub m2ix: Option<Vec<format::Ms2Record>>,
    /// DIA isolation window table (M2WN), when decided DIA.
    pub m2wn: Option<Vec<format::DiaWindow>>,
    /// MS2 peak block records (M2BK).
    pub m2bk: Option<Vec<format::Ms2Block>>,
    /// PLAN_MOBILITY 1.3: mobility frame index records (MOBX).
    pub mobx: Option<Vec<format::MobilityRecord>>,
    /// PLAN_MOBILITY 1.2: 1/K0 per mobility scan (MOIM).
    pub moim: Option<Vec<f64>>,
    src: S,
}

impl<S: ByteSource> LcmsFile<S> {
    pub fn open(src: S) -> Result<LcmsFile<S>, ReadError> {
        Self::open_with(src, false)
    }

    /// `allow_incomplete` (F11): accept a checkpoint file - build flag clear and a
    /// provisional META. Structure is otherwise checked exactly the same way.
    pub fn open_with(mut src: S, allow_incomplete: bool) -> Result<LcmsFile<S>, ReadError> {
        let file_len = src.len()?;
        if file_len < consts::HEADER_SIZE as u64 {
            return Err(ReadError::Format(format::FormatError::Truncated {
                what: "header",
                need: consts::HEADER_SIZE,
                have: file_len as usize,
            }));
        }
        let head = src.read(0, consts::HEADER_SIZE)?;
        let header = Header::decode(&head)?;
        if header.flags & format::FLAG_BUILD_COMPLETE == 0 && !allow_incomplete {
            return Err(ReadError::Incomplete);
        }
        // A complete file ends exactly at its last tail. A checkpoint file may be
        // longer: bytes past the checkpoint tail belong to strips not yet indexed
        // (D5), and the header's file_length marks the end of the readable part.
        let incomplete = header.flags & format::FLAG_BUILD_COMPLETE == 0;
        if header.file_length != file_len && !(allow_incomplete && incomplete) {
            return Err(ReadError::BadFileLength {
                declared: header.file_length,
                actual: file_len,
            });
        }
        if allow_incomplete && incomplete && file_len < header.file_length {
            return Err(ReadError::BadFileLength {
                declared: header.file_length,
                actual: file_len,
            });
        }
        if header.directory_offset + header.directory_length as u64 > file_len {
            return Err(ReadError::OutOfRange {
                offset: header.directory_offset,
                end: header.directory_offset + header.directory_length as u64,
                file_len,
            });
        }
        let dir_buf = src.read(header.directory_offset, header.directory_length as usize)?;
        let dir = format::decode_dir(&dir_buf)?;
        let meta_raw = Self::read_section(&mut src, &dir, format::TAG_META)?;
        let meta = Meta::decode(&meta_raw)?;
        let tidx_raw = Self::read_section(&mut src, &dir, format::TAG_TIDX)?;
        let (root_count, tiles) = format::decode_tidx(&tidx_raw)?;
        let scans_raw = Self::read_section(&mut src, &dir, format::TAG_SCAN)?;
        let scans = format::decode_scans(&scans_raw)?;
        let srcm = if dir.iter().any(|e| e.tag == format::TAG_SRCM) {
            let raw = Self::read_section(&mut src, &dir, format::TAG_SRCM)?;
            Some(String::from_utf8_lossy(&raw).into_owned())
        } else {
            None
        };
        let mut optional = |tag: [u8; 4]| -> Result<Option<Vec<u8>>, ReadError> {
            if dir.iter().any(|e| e.tag == tag) {
                Self::read_section(&mut src, &dir, tag).map(Some)
            } else {
                Ok(None)
            }
        };
        let sids = optional(format::TAG_SIDS)?
            .map(|raw| format::decode_sids(&raw))
            .transpose()?;
        let m2ix = optional(format::TAG_M2IX)?
            .map(|raw| format::decode_m2ix(&raw))
            .transpose()?;
        let m2wn = optional(format::TAG_M2WN)?
            .map(|raw| format::decode_m2wn(&raw))
            .transpose()?;
        let m2bk = optional(format::TAG_M2BK)?
            .map(|raw| format::decode_m2bk(&raw))
            .transpose()?;
        let mobx = optional(format::TAG_MOBX)?
            .map(|raw| format::decode_mobx(&raw))
            .transpose()?;
        let moim = optional(format::TAG_MOIM)?
            .map(|raw| format::decode_moim(&raw))
            .transpose()?;
        let provisional = meta.provisional;
        Ok(LcmsFile {
            header,
            dir,
            meta,
            provisional,
            srcm,
            sids,
            m2ix,
            m2wn,
            m2bk,
            mobx,
            moim,
            root_count,
            tiles,
            scans,
            src,
        })
    }

    fn read_section(src: &mut S, dir: &[DirEntry], tag: [u8; 4]) -> Result<Vec<u8>, ReadError> {
        let e = dir
            .iter()
            .find(|e| e.tag == tag)
            .ok_or_else(|| ReadError::MissingSection(String::from_utf8_lossy(&tag).into_owned()))?;
        let stored = src.read(e.offset, e.length as usize)?;
        if e.encoding == format::ENCODING_ZLIB {
            Ok(format::decompress(&stored, e.raw_length as usize)?)
        } else {
            Ok(stored)
        }
    }

    pub fn tile_payload(&mut self, index: usize) -> Result<Vec<u8>, ReadError> {
        let t = self.tiles.get(index).ok_or(ReadError::OutOfRange {
            offset: index as u64,
            end: index as u64,
            file_len: self.tiles.len() as u64,
        })?;
        let stored = self.src.read(t.offset, t.length as usize)?;
        // PLAN_COMPRESS 1.2: an encoding-2 payload is zlib-compressed like
        // encoding 1; only encoding 0 (raw) is stored bare.
        if u32::from(t.encoding) != format::ENCODING_RAW {
            Ok(format::decompress(&stored, t.raw_length as usize)?)
        } else {
            Ok(stored)
        }
    }

    /// MS2 plan 1.5: read one peak block. Returns (m/z, intensity); the peak
    /// range of an MS2 record `rec` in this block is `first_peak..first_peak+n_peaks`.
    pub fn read_ms2_block(&mut self, index: usize) -> Result<(Vec<f64>, Vec<f32>), ReadError> {
        let blocks = self
            .m2bk
            .as_ref()
            .ok_or_else(|| ReadError::MissingSection("M2BK".to_string()))?;
        let b = blocks.get(index).ok_or(ReadError::OutOfRange {
            offset: 0,
            end: 1,
            file_len: blocks.len() as u64,
        })?;
        if u32::from(b.encoding) != format::ENCODING_ZLIB
            && u32::from(b.encoding) != format::ENCODING_PACK as u32
        {
            return Err(ReadError::Format(format::FormatError::BadEncoding(
                u32::from(b.encoding),
            )));
        }
        let stored = self.src.read(b.offset, b.length as usize)?;
        let raw = format::decompress(&stored, b.raw_length as usize)?;
        if u32::from(b.encoding) == format::ENCODING_PACK as u32 {
            return format::decode_ms2_packed(b.peak_count as usize, &raw)
                .map_err(ReadError::Format);
        }
        if raw.len() != b.raw_length as usize || b.raw_length as usize != b.peak_count as usize * 12
        {
            return Err(ReadError::Format(format::FormatError::Truncated {
                what: "M2BK block payload",
                need: b.peak_count as usize * 12,
                have: raw.len(),
            }));
        }
        let n = b.peak_count as usize;
        let mz: Vec<f64> = raw[..n * 8]
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| f64::from_le_bytes(*c))
            .collect();
        let intensity: Vec<f32> = raw[n * 8..]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_le_bytes(*c))
            .collect();
        Ok((mz, intensity))
    }

    pub fn read_tile(&mut self, index: usize) -> Result<Tile, ReadError> {
        let record = self
            .tiles
            .get(index)
            .copied()
            .ok_or(ReadError::OutOfRange {
                offset: index as u64,
                end: index as u64,
                file_len: self.tiles.len() as u64,
            })?;
        // K2b rule A4: a tile of unknown kind or encoding is a per-tile error;
        // the rest of the file stays readable.
        if record.kind != format::TILE_KIND_GRID && record.kind != format::TILE_KIND_EXACT {
            return Err(ReadError::UnknownTileKind {
                index,
                kind: record.kind,
                encoding: record.encoding,
            });
        }
        if u32::from(record.encoding) != format::ENCODING_RAW
            && u32::from(record.encoding) != format::ENCODING_ZLIB
            && u32::from(record.encoding) != format::ENCODING_PACK as u32
        {
            return Err(ReadError::UnknownTileKind {
                index,
                kind: record.kind,
                encoding: record.encoding,
            });
        }
        let payload = self.tile_payload(index)?;
        match (record.kind, record.encoding) {
            (format::TILE_KIND_GRID, format::ENCODING_PACK) => Ok(Tile::Grid {
                record,
                tile: format::decode_grid_packed(&payload)?,
            }),
            (format::TILE_KIND_EXACT, format::ENCODING_PACK) => Ok(Tile::Exact {
                record,
                tile: format::decode_exact_packed(&payload)?,
            }),
            (format::TILE_KIND_GRID, _) => Ok(Tile::Grid {
                record,
                tile: GridTile::decode(&payload)?,
            }),
            _ => Ok(Tile::Exact {
                record,
                tile: ExactTile::decode(&payload)?,
            }),
        }
    }

    /// PLAN_MOBILITY I2: returns `(META.mobility, MOBX records, MOIM 1/K0 values)` when
    /// the file carries ion-mobility sections, or `Ok(None)` when it has none.
    pub fn mobility(&self) -> Result<Option<MobilitySections>, ReadError> {
        match (&self.meta.mobility, &self.mobx, &self.moim) {
            (None, None, None) => Ok(None),
            (Some(m), Some(records), Some(k0)) => {
                Ok(Some((m.clone(), records.clone(), k0.clone())))
            }
            (None, _, _) => Err(ReadError::MissingSection("META.mobility".to_string())),
            (_, None, _) => Err(ReadError::MissingSection("MOBX".to_string())),
            (_, _, None) => Err(ReadError::MissingSection("MOIM".to_string())),
        }
    }

    /// PLAN_MOBILITY I2: reads and decodes one mobility frame block referenced by `rec`.
    pub fn read_mobility_frame(
        &mut self,
        rec: &format::MobilityRecord,
    ) -> Result<format::MobilityFrame, ReadError> {
        if u32::from(rec.encoding) != format::ENCODING_ZLIB {
            return Err(ReadError::Format(format::FormatError::BadEncoding(
                u32::from(rec.encoding),
            )));
        }
        let stored = self.src.read(rec.offset, rec.length as usize)?;
        let raw = format::decompress(&stored, rec.raw_length as usize)?;
        Ok(format::decode_frame(&raw)?)
    }
}

/// K2b part D: walk the SCAN table of a built file and hand back whole scans,
/// reassembling each scan's points from the exact tiles that cover it. Used by
/// `lcms export-stream` to re-index a `.lcms` file from itself.
///
/// Tiles are visited in `rt_min` order through a sliding window, so the decoded
/// tiles in memory never cover more than about one strip.
pub struct ScanReindex<'a, S: ByteSource> {
    file: &'a mut LcmsFile<S>,
    order: Vec<usize>,
    next_tile: usize,
    window: Vec<WindowTile>,
    k: usize,
    done: bool,
    /// MS2 plan C6: stored native IDs (SIDS) by spectrum index, and the
    /// stored MS1 type key from `ms1_selection`.
    sids: std::collections::HashMap<u32, String>,
    type_key: String,
}

struct WindowTile {
    rt_max: f64,
    scan_ids: Vec<u32>,
    tile: format::ExactTile,
}

impl<'a, S: ByteSource> ScanReindex<'a, S> {
    pub fn new(file: &'a mut LcmsFile<S>) -> Self {
        let mut order: Vec<usize> = (0..file.tiles.len())
            .filter(|i| file.tiles[*i].kind == format::TILE_KIND_EXACT)
            .collect();
        order.sort_by(|a, b| {
            file.tiles[*a]
                .rt_min
                .partial_cmp(&file.tiles[*b].rt_min)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let sids = file
            .sids
            .as_ref()
            .map(|v| {
                v.iter()
                    .map(|n| {
                        (
                            n.spectrum_index,
                            String::from_utf8_lossy(&n.id).into_owned(),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        let type_key = file
            .meta
            .ms1_selection
            .as_ref()
            .map(|s| s.key.clone())
            .unwrap_or_default();
        Self {
            file,
            order,
            next_tile: 0,
            window: Vec::new(),
            k: 0,
            done: false,
            sids,
            type_key,
        }
    }

    pub fn next_scan(&mut self) -> Result<Option<crate::mzml::Scan>, ReadError> {
        if self.done {
            return Ok(None);
        }
        let k = self.k;
        let Some(rec) = self.file.scans.get(k).copied() else {
            self.done = true;
            return Ok(None);
        };
        let rt = rec.rt;

        // slide the window: every not-yet-added exact tile with rt_min <= rt
        while self.next_tile < self.order.len()
            && self.file.tiles[self.order[self.next_tile]].rt_min <= rt
        {
            let idx = self.order[self.next_tile];
            let record = self.file.tiles[idx];
            if record.kind != format::TILE_KIND_EXACT {
                return Err(ReadError::UnknownTileKind {
                    index: idx,
                    kind: record.kind,
                    encoding: record.encoding,
                });
            }
            let payload = self.file.tile_payload(idx)?;
            // PLAN_COMPRESS: ScanReindex must understand packed tiles too.
            let tile = if u32::from(record.encoding) == format::ENCODING_PACK as u32 {
                format::decode_exact_packed(&payload)?
            } else {
                format::ExactTile::decode(&payload)?
            };
            let scan_ids = tile.scans.iter().map(|s| s.scan_id).collect();
            self.window.push(WindowTile {
                rt_max: record.rt_max,
                scan_ids,
                tile,
            });
            self.next_tile += 1;
        }
        self.window.retain(|w| w.rt_max > rt);

        // collect this scan's slices from every window tile that carries it
        let mut slices: Vec<(f64, &[f64], &[f32])> = Vec::new();
        for w in &self.window {
            let pos = w.scan_ids.binary_search(&(k as u32));
            let Ok(p) = pos else { continue };
            let sc = &w.tile.scans[p];
            let lo = sc.point_offset as usize;
            let hi = lo + sc.point_count as usize;
            let mz = &w.tile.mz[lo..hi];
            let inten = &w.tile.intensity[lo..hi];
            let first = mz.first().copied().unwrap_or(f64::NEG_INFINITY);
            slices.push((first, mz, inten));
        }
        slices.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

        let total: usize = slices.iter().map(|(_, m, _)| m.len()).sum();
        if total != rec.n_points as usize {
            return Err(ReadError::ReindexPointsMismatch {
                scan: k,
                n_points: rec.n_points,
                got: total,
            });
        }
        let mut mz = Vec::with_capacity(total);
        let mut intensity = Vec::with_capacity(total);
        for (_, m, i) in &slices {
            mz.extend_from_slice(m);
            intensity.extend_from_slice(i);
        }
        if mz.windows(2).any(|w| w[1] <= w[0]) {
            return Err(ReadError::ReindexMZNotAscending { scan: k });
        }
        self.k += 1;
        Ok(Some(crate::mzml::Scan {
            spectrum_index: rec.spectrum_index,
            rt_seconds: rec.rt,
            mode: match format::scan_mode(&rec, self.file.meta.spectrum_mode) {
                format::SpectrumMode::Centroid => crate::mzml::SpectrumMode::Centroid,
                _ => crate::mzml::SpectrumMode::Profile,
            },
            mz,
            intensity,
            ms_level: 1,
            native_id: self
                .sids
                .get(&rec.spectrum_index)
                .cloned()
                .unwrap_or_default(),
            type_key: self.type_key.clone(),
            scan_window: None,
            ms2: None,
            mobility: None,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::builder::{self, BuilderOptions, VecSink};
    use crate::mzml::MzmlReader;
    use crate::synth;

    fn tiny_file() -> Vec<u8> {
        tiny_file_with(&BuilderOptions::default())
    }

    fn tiny_file_with(opts: &BuilderOptions) -> Vec<u8> {
        let mzml = synth::generate(&synth::presets::tiny());
        let mut buf = Vec::new();
        synth::write_mzml(&mzml, &mut buf, &synth::WriteOptions::default()).unwrap();
        let reader = MzmlReader::new(&buf[..]).unwrap();
        let sink = VecSink::default();
        let opts = BuilderOptions {
            encoding_override: Some(1),
            source_name: "t.mzml".into(),
            source_size_bytes: buf.len() as u64,
            ..opts.clone()
        };
        let (_, sink) = builder::build(reader, sink, &opts, &mut |_b, _s| {}).unwrap();
        sink.bytes
    }

    #[test]
    fn opens_built_file_and_reads_every_tile() {
        // small leaf/strip constants force both grid and exact tiles on tiny data
        let opts = BuilderOptions {
            encoding_override: Some(1),
            strip_max_scans: 4,
            leaf_max_points: 400,
            ..Default::default()
        };
        let f = LcmsFile::open(MemSource::new(tiny_file_with(&opts))).unwrap();
        assert_eq!(f.scans.len() as u64, f.meta.scan_count);

        let n = f.tiles.len();
        let mut grids = 0;
        let mut exacts = 0;
        let mut f = f;
        for i in 0..n {
            match f.read_tile(i).unwrap() {
                Tile::Grid { record, tile } => {
                    grids += 1;
                    assert_eq!(tile.value.len(), tile.w as usize * tile.h as usize);
                    assert_eq!(tile.w, record.grid_w);
                }
                Tile::Exact { record, tile } => {
                    exacts += 1;
                    assert_eq!(record.child_count, 0);
                    assert_eq!(
                        tile.mz.len(),
                        tile.scans
                            .iter()
                            .map(|s| s.point_count as usize)
                            .sum::<usize>()
                    );
                }
            }
        }
        assert!(grids >= 1 && exacts >= 1);
    }

    #[test]
    fn truncated_file_fails_open() {
        let bytes = tiny_file();
        let mut cut = bytes.clone();
        cut.truncate(bytes.len() - 7);
        assert!(LcmsFile::open(MemSource::new(cut)).is_err());
    }

    #[test]
    fn bad_magic_and_missing_complete_flag_are_named() {
        let bytes = tiny_file();
        let mut bad = bytes.clone();
        bad[0] = b'X';
        let e = match LcmsFile::open(MemSource::new(bad)) {
            Err(e) => e,
            Ok(_) => panic!("bad magic accepted"),
        };
        assert!(format!("{e}").contains("magic"), "{e}");
        let mut bad = bytes;
        bad[40] &= !1; // clear FLAG_BUILD_COMPLETE (flags u32 at offset 40)
        let e = match LcmsFile::open(MemSource::new(bad)) {
            Err(e) => e,
            Ok(_) => panic!("incomplete file accepted"),
        };
        assert!(matches!(e, ReadError::Incomplete), "{e}");
    }

    #[test]
    fn out_of_range_read_is_an_error() {
        let bytes = tiny_file();
        let mut f = LcmsFile::open(MemSource::new(bytes.clone())).unwrap();
        let t = f.tiles[0];
        // past the end of the file
        let e = f
            .src
            .read(
                t.offset + 1,
                (t.length as u64 * 100).min(u32::MAX as u64) as usize,
            )
            .expect_err("out-of-range read");
        assert!(matches!(e, ReadError::OutOfRange { .. }), "{e}");
        // tile index beyond the table
        assert!(f.tile_payload(f.tiles.len()).is_err());
    }

    /// Rebuild the tail of a built file with optional per-section patches,
    /// used by the tolerant-reader tests (K2b A).
    fn rebuild_tail(
        bytes: &[u8],
        patch_tidx: Option<impl Fn(&mut Vec<u8>)>,
        extra_dir: Option<([u8; 4], u32)>,
    ) -> Vec<u8> {
        let h = format::Header::decode(bytes).unwrap();
        let dstart = h.directory_offset as usize;
        let dend = dstart + h.directory_length as usize;
        let dir = format::decode_dir(&bytes[dstart..dend]).unwrap();
        let mut out = bytes[..h.tail_offset as usize].to_vec();
        let mut entries: Vec<format::DirEntry> = Vec::new();
        for e in &dir {
            let stored = &bytes[e.offset as usize..(e.offset + e.length) as usize];
            let (mut decoded, compressed) = if e.encoding == format::ENCODING_ZLIB {
                (
                    format::decompress(stored, e.raw_length as usize).unwrap(),
                    true,
                )
            } else {
                (stored.to_vec(), false)
            };
            if e.tag == format::TAG_TIDX {
                if let Some(p) = &patch_tidx {
                    p(&mut decoded);
                }
            }
            let stored = if compressed {
                format::compress(&decoded)
            } else {
                decoded.clone()
            };
            let ne = format::DirEntry {
                tag: e.tag,
                encoding: e.encoding,
                offset: out.len() as u64,
                length: stored.len() as u64,
                raw_length: decoded.len() as u64,
            };
            out.extend_from_slice(&stored);
            entries.push(ne);
        }
        if let Some((tag, encoding)) = extra_dir {
            entries.push(format::DirEntry {
                tag,
                encoding,
                offset: 0,
                length: 0,
                raw_length: 0,
            });
        }
        let dir_bytes = format::encode_dir(&entries);
        let dir_off = out.len() as u64;
        out.extend_from_slice(&dir_bytes);
        let nh = format::Header {
            directory_offset: dir_off,
            directory_length: dir_bytes.len() as u32,
            section_count: entries.len() as u32,
            file_length: out.len() as u64,
            minor_version: h.minor_version,
            dir_crc32: format::crc32(&dir_bytes),
            ..h
        };
        out[..consts::HEADER_SIZE].copy_from_slice(&nh.encode());
        out
    }

    #[test]
    fn old_minor_versions_still_open_and_read() {
        // PLAN_COMPRESS P2: minor 0, 1 and 2 files (all encoding-1 payloads)
        // still open and read with the minor-3 reader.
        let bytes = tiny_file();
        for minor in [0u32, 1, 2, 3] {
            let mut b = bytes.clone();
            b[52..56].copy_from_slice(&minor.to_le_bytes()); // minor at offset 52
            let mut f = LcmsFile::open(MemSource::new(b)).unwrap();
            assert_eq!(f.header.minor_version, minor);
            for i in 0..f.tiles.len() {
                f.read_tile(i).unwrap();
            }
        }
    }

    #[test]
    fn newer_packing_tile_is_a_per_tile_error() {
        // 1.2: a tile stored with pack_version 2 gives "stored in a newer
        // packing (2)" for that tile only; the rest of the file reads.
        let bytes = tiny_file_with(&BuilderOptions {
            encoding_override: Some(1),
            strip_max_scans: 4,
            leaf_max_points: 400,
            ..Default::default()
        });
        let h = format::Header::decode(&bytes).unwrap();
        let dstart = h.directory_offset as usize;
        let dir = format::decode_dir(&bytes[dstart..dstart + h.directory_length as usize]).unwrap();
        let e = dir.iter().find(|e| e.tag == format::TAG_TIDX).unwrap();
        let tidx_raw = if e.encoding == format::ENCODING_ZLIB {
            format::decompress(
                &bytes[e.offset as usize..(e.offset + e.length) as usize],
                e.raw_length as usize,
            )
            .unwrap()
        } else {
            bytes[e.offset as usize..(e.offset + e.length) as usize].to_vec()
        };
        let (root_count, tiles) = format::decode_tidx(&tidx_raw).unwrap();
        let idx = tiles
            .iter()
            .position(|t| t.kind == format::TILE_KIND_GRID)
            .unwrap();
        let (off, old_len) = (tiles[idx].offset as usize, tiles[idx].length as usize);
        let fake = vec![2u8, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let comp = format::compress(&fake);
        assert!(comp.len() <= old_len);
        let comp_len = comp.len();
        let mut out = rebuild_tail(
            &bytes,
            Some(move |decoded: &mut Vec<u8>| {
                let (root, mut recs) = format::decode_tidx(decoded).unwrap();
                assert_eq!(root, root_count);
                recs[idx].encoding = format::ENCODING_PACK;
                recs[idx].length = comp_len as u32;
                recs[idx].raw_length = fake.len() as u32;
                *decoded = format::encode_tidx(root, &recs);
            }),
            None,
        );
        out[off..off + comp.len()].copy_from_slice(&comp);
        let mut f = LcmsFile::open(MemSource::new(out)).unwrap();
        let err = format!("{}", f.read_tile(idx).unwrap_err());
        assert!(err.contains("stored in a newer packing (2)"), "{err}");
        for i in 0..f.tiles.len() {
            if i != idx {
                f.read_tile(i).unwrap();
            }
        }
    }

    #[test]
    fn unknown_directory_sections_are_skipped() {
        // K2b rule A3: an extra `XTRA` entry must not stop the file opening.
        let bytes = rebuild_tail(
            &tiny_file(),
            None::<fn(&mut Vec<u8>)>,
            Some((*b"XTRA", format::ENCODING_RAW)),
        );
        let f = LcmsFile::open(MemSource::new(bytes)).unwrap();
        assert_eq!(f.scans.len() as u64, f.meta.scan_count);
        assert!(f.dir.iter().any(|e| e.tag == *b"XTRA"));
    }

    #[test]
    fn unknown_tile_kind_does_not_stop_the_file() {
        // K2b rule A4: kind 9 on one tile: the file opens, that tile errors,
        // verify counts it as a warning and stays clean otherwise.
        let bytes = rebuild_tail(
            &tiny_file(),
            Some(|t: &mut Vec<u8>| {
                let kind_at = 16 + 16; // header(16) + record offset(8) + length(4) + raw_length(4)
                t[kind_at] = 9;
            }),
            None,
        );
        let mut f = LcmsFile::open(MemSource::new(bytes)).unwrap();
        let e = match f.read_tile(0) {
            Err(e) => e,
            Ok(_) => panic!("kind 9 tile decoded"),
        };
        assert!(
            matches!(e, ReadError::UnknownTileKind { kind: 9, .. }),
            "{e}"
        );
        // the other tiles are unaffected
        for i in 1..f.tiles.len() {
            assert!(f.read_tile(i).is_ok(), "tile {i} unreadable");
        }
        let problems = crate::verify::verify_structure(&mut f);
        assert_eq!(problems, Vec::<String>::new(), "{problems:?}");
        assert_eq!(crate::verify::unknown_tile_count(&f), 1);
    }

    #[test]
    fn per_scan_mode_flags_round_trip() {
        // K2b part B: a file with both modes stores the right flag per scan.
        let mut mzml_scans = synth::generate(&synth::presets::tiny());
        for (i, s) in mzml_scans.iter_mut().enumerate() {
            if i % 2 == 1 {
                s.mode = crate::mzml::SpectrumMode::Centroid;
            }
        }
        let mut buf = Vec::new();
        synth::write_mzml(&mzml_scans, &mut buf, &synth::WriteOptions::default()).unwrap();
        let reader = MzmlReader::new(&buf[..]).unwrap();
        let sink = VecSink::default();
        let (_, sink) = builder::build(
            reader,
            sink,
            &BuilderOptions {
                encoding_override: Some(1),
                source_name: "mixed.mzml".into(),
                source_size_bytes: buf.len() as u64,
                ..Default::default()
            },
            &mut |_b, _s| {},
        )
        .unwrap();
        let f = LcmsFile::open(MemSource::new(sink.bytes)).unwrap();
        assert!(
            f.scans.iter().any(|r| r.flags & 2 != 0) && f.scans.iter().any(|r| r.flags & 2 == 0),
            "expected both modes in the scan table"
        );
        for r in &f.scans {
            assert_eq!(r.flags & 1, 1, "flags not marked valid");
            let want = if r.flags & 2 != 0 {
                format::SpectrumMode::Centroid
            } else {
                format::SpectrumMode::Profile
            };
            assert_eq!(format::scan_mode(r, f.meta.spectrum_mode), want);
        }
    }

    // --- K2b part D: re-index a file from itself -----------------------------

    #[test]
    fn reindex_round_trip_preserves_every_scan() {
        let mut mzml_scans = synth::generate(&synth::presets::small());
        for (i, sc) in mzml_scans.iter_mut().enumerate() {
            if i % 2 == 1 {
                sc.mode = crate::mzml::SpectrumMode::Centroid;
            }
        }
        let mut buf = Vec::new();
        synth::write_mzml(&mzml_scans, &mut buf, &synth::WriteOptions::default()).unwrap();
        let src = crate::mzml::MzmlSource::new(&buf[..]).unwrap();
        let opts = crate::builder::BuilderOptions {
            encoding_override: Some(1),
            source_name: "mixed.mzml".into(),
            source_size_bytes: buf.len() as u64,
            strip_max_scans: 4,
            ..Default::default()
        };
        let (_, sink) = crate::builder::build(
            src,
            crate::builder::VecSink::default(),
            &opts,
            &mut |_b, _s| {},
        )
        .unwrap();

        let mut f = LcmsFile::open(MemSource::new(sink.bytes)).unwrap();
        let expect = f.scans.clone();
        let srcm = f.srcm.clone();
        let mut out: Vec<crate::mzml::Scan> = Vec::new();
        {
            let mut ri = ScanReindex::new(&mut f);
            while let Some(sc) = ri.next_scan().unwrap() {
                out.push(sc);
            }
        }
        let expect_ms1: Vec<crate::mzml::Scan> = {
            let mut rd = crate::mzml::MzmlReader::new(&buf[..]).unwrap();
            let mut v = Vec::new();
            while let Some(sc) = rd.next_scan().unwrap() {
                v.push(sc);
            }
            v
        };
        assert_eq!(out.len(), expect_ms1.len());
        for (a, b) in expect_ms1.iter().zip(&out) {
            assert_eq!(b.rt_seconds, a.rt_seconds);
            assert_eq!(b.mz, a.mz);
            assert_eq!(b.intensity, a.intensity);
            assert_eq!(
                b.mode == crate::mzml::SpectrumMode::Centroid,
                a.mode == crate::mzml::SpectrumMode::Centroid,
                "scan mode changed through re-index"
            );
        }
        for (r, sc) in expect.iter().zip(&out) {
            assert_eq!(sc.mz.len(), r.n_points as usize);
        }

        // ...and the stream (with the same SRCM text) builds an equal file
        use crate::scanstream::{ScanStreamReader, ScanStreamWriter};
        let mut stream: Vec<u8> = Vec::new();
        {
            let mut w = ScanStreamWriter::new(&mut stream, 0, false).unwrap();
            if let Some(t) = &srcm {
                w.write_metadata(t).unwrap();
            }
            for sc in &out {
                w.write_scan(sc).unwrap();
            }
            w.finish().unwrap();
        }
        let reader = ScanStreamReader::new(&stream[..]).unwrap();
        let opts2 = crate::builder::BuilderOptions {
            encoding_override: Some(1),
            source_name: "mixed.mzml".into(),
            source_size_bytes: stream.len() as u64,
            strip_max_scans: 4,
            leaf_max_points: 400,
            ..Default::default()
        };
        let (_, sink2) = crate::builder::build(
            reader,
            crate::builder::VecSink::default(),
            &opts2,
            &mut |_b, _s| {},
        )
        .unwrap();
        let g = LcmsFile::open(MemSource::new(sink2.bytes)).unwrap();
        assert_eq!(g.scans.len(), expect.len());
        for (a, b) in expect.iter().zip(&g.scans) {
            assert_eq!(a.n_points, b.n_points);
            assert_eq!(a.flags, b.flags);
            assert_eq!(a.rt, b.rt);
        }
        assert_eq!(g.srcm.as_deref(), srcm.as_deref());
    }
}
