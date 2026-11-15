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
        let provisional = meta.provisional;
        Ok(LcmsFile {
            header,
            dir,
            meta,
            provisional,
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
        if u32::from(t.encoding) == format::ENCODING_ZLIB {
            Ok(format::decompress(&stored, t.raw_length as usize)?)
        } else {
            Ok(stored)
        }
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
        let payload = self.tile_payload(index)?;
        if record.kind == format::TILE_KIND_GRID {
            Ok(Tile::Grid {
                record,
                tile: GridTile::decode(&payload)?,
            })
        } else {
            Ok(Tile::Exact {
                record,
                tile: ExactTile::decode(&payload)?,
            })
        }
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
}
