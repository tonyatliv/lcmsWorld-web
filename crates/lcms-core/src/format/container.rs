// Header and directory: the fixed-size file frame (PLAN.md Part B4).

use super::*;

// --- Header -----------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Header {
    pub version: u32,
    pub header_size: u32,
    pub directory_offset: u64,
    pub directory_length: u32,
    pub section_count: u32,
    pub file_length: u64,
    pub flags: u32,
    pub tail_offset: u64,
    pub minor_version: u32,
    /// MS2 plan 1.3: 1 for the first tail written, +1 for every later tail
    /// (checkpoints, then the final one). 0 in files older than minor 2.
    pub generation: u32,
    /// MS2 plan 1.3: CRC-32 (zlib) of the directory bytes; 0 before minor 2.
    pub dir_crc32: u32,
}

impl Header {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::HEADER_SIZE);
        b.extend_from_slice(&MAGIC);
        b.extend_from_slice(&self.version.to_le_bytes());
        b.extend_from_slice(&self.header_size.to_le_bytes());
        b.extend_from_slice(&self.directory_offset.to_le_bytes());
        b.extend_from_slice(&self.directory_length.to_le_bytes());
        b.extend_from_slice(&self.section_count.to_le_bytes());
        b.extend_from_slice(&self.file_length.to_le_bytes());
        b.extend_from_slice(&self.flags.to_le_bytes());
        b.extend_from_slice(&self.tail_offset.to_le_bytes());
        b.extend_from_slice(&self.minor_version.to_le_bytes());
        b.extend_from_slice(&self.generation.to_le_bytes());
        b.extend_from_slice(&self.dir_crc32.to_le_bytes());
        debug_assert_eq!(b.len(), consts::HEADER_SIZE);
        b
    }

    pub fn decode(buf: &[u8]) -> Result<Header, FormatError> {
        if buf.len() < consts::HEADER_SIZE {
            return Err(FormatError::Truncated {
                what: "header",
                need: consts::HEADER_SIZE,
                have: buf.len(),
            });
        }
        let mut c = Cursor::new(buf);
        if c.take(8, "magic")? != MAGIC {
            return Err(FormatError::BadMagic);
        }
        let version = c.u32("version")?;
        // K2b: a major version we know nothing about is refused; ANY minor version
        // of a known major version is accepted (tolerant reader rule A1).
        if version > consts::FORMAT_VERSION {
            return Err(FormatError::NeedsNewerViewer(version));
        }
        if version != consts::FORMAT_VERSION {
            return Err(FormatError::UnsupportedVersion(version));
        }
        let header_size = c.u32("header_size")?;
        if header_size != consts::HEADER_SIZE as u32 {
            return Err(FormatError::BadHeaderSize(header_size));
        }
        Ok(Header {
            version,
            header_size,
            directory_offset: c.u64("directory_offset")?,
            directory_length: c.u32("directory_length")?,
            section_count: c.u32("section_count")?,
            file_length: c.u64("file_length")?,
            flags: c.u32("flags")?,
            tail_offset: c.u64("tail_offset")?,
            minor_version: c.u32("minor_version")?,
            generation: c.u32("generation")?,
            dir_crc32: c.u32("dir_crc32")?,
        })
    }
}

// --- Directory ---------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DirEntry {
    pub tag: [u8; 4],
    pub encoding: u32,
    pub offset: u64,
    pub length: u64,
    pub raw_length: u64,
}

impl DirEntry {
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(consts::DIR_ENTRY_SIZE);
        b.extend_from_slice(&self.tag);
        b.extend_from_slice(&self.encoding.to_le_bytes());
        b.extend_from_slice(&self.offset.to_le_bytes());
        b.extend_from_slice(&self.length.to_le_bytes());
        b.extend_from_slice(&self.raw_length.to_le_bytes());
        debug_assert_eq!(b.len(), consts::DIR_ENTRY_SIZE);
        b
    }

    pub fn decode(buf: &[u8]) -> Result<DirEntry, FormatError> {
        let mut c = Cursor::new(buf);
        let tag_slice = c.take(4, "tag")?;
        let mut tag = [0u8; 4];
        tag.copy_from_slice(tag_slice);
        let encoding = c.u32("encoding")?;
        match encoding {
            ENCODING_RAW | ENCODING_ZLIB => {}
            other => return Err(FormatError::BadEncoding(other)),
        }
        Ok(DirEntry {
            tag,
            encoding,
            offset: c.u64("offset")?,
            length: c.u64("length")?,
            raw_length: c.u64("raw_length")?,
        })
    }
}

pub fn encode_dir(entries: &[DirEntry]) -> Vec<u8> {
    let mut b = Vec::with_capacity(entries.len() * consts::DIR_ENTRY_SIZE);
    for e in entries {
        b.extend_from_slice(&e.encode());
    }
    b
}

pub fn decode_dir(buf: &[u8]) -> Result<Vec<DirEntry>, FormatError> {
    if !buf.len().is_multiple_of(consts::DIR_ENTRY_SIZE) {
        return Err(FormatError::BadDirLength(buf.len()));
    }
    const REC: usize = consts::DIR_ENTRY_SIZE;
    let (chunks, rest) = buf.as_chunks::<REC>();
    debug_assert!(rest.is_empty());
    chunks.iter().map(|r| DirEntry::decode(r)).collect()
}
