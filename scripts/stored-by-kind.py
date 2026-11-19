#!/usr/bin/env python3
"""Stored bytes per kind in a .lcms file (PLAN_COMPRESS P0).

Reads the header, directory, TIDX and M2BK sections and prints, for the file:
grid tiles, exact tiles and MS2 blocks (stored = on-disk bytes), the section
bytes named in the directory (META, TIDX, SCAN, SIDS, M2IX, M2WN, M2BK, SRCM),
and the unaccounted remainder. Format per crates/lcms-core/src/format.rs:
header 64 B, directory entries 32 B {tag, encoding, offset, length, raw_length},
TIDX = 16 B prefix {root_count u32, record_size u32} + records of record_size
{offset u64, length u32, raw_length u32, kind u8, encoding u8, ...},
M2BK = 8 B prefix {count u32, record_size u32} + records of record_size
{offset u64, length u32, raw_length u32, ...}. Encoding 1 = zlib.
"""
import struct
import sys
import zlib

HEADER = "<8sIIQIIQIIIII"
DIR = "<4sIQQQ"
MAGIC = b"LCMSWEB\0"


def main(path):
    data = open(path, "rb").read()
    (magic, version, hsize, doff, dlen, sect, flen, flags, toff,
     minor, gen, dcrc) = struct.unpack_from(HEADER, data, 0)
    if magic != MAGIC:
        sys.exit(f"{path}: bad magic")

    def sections(doff, dlen):
        out = {}
        for i in range(dlen // 32):
            tag, enc, off, length, raw = struct.unpack_from(DIR, data,
                                                            doff + i * 32)
            blob = data[off:off + length]
            if enc == 1:
                blob = zlib.decompress(blob)
            out[tag.decode()] = (enc, length, raw, blob)
        return out

    sec = sections(doff, dlen)

    tidx = sec["TIDX"][3]
    tile_count = struct.unpack_from("<I", tidx, 0)[0]
    recsize = struct.unpack_from("<I", tidx, 8)[0]
    kinds = {0: [0, 0], 1: [0, 0]}  # kind -> [tiles, bytes]
    for i in range(tile_count):
        r = tidx[16 + i * recsize:]
        (off, length, raw, kind) = struct.unpack_from("<QII B", r, 0)
        k = kinds.setdefault(kind, [0, 0])
        k[0] += 1
        k[1] += length

    blocks = [0, 0]
    if "M2BK" in sec:
        m2bk = sec["M2BK"][3]
        recsize = struct.unpack_from("<I", m2bk, 4)[0]
        for i in range((len(m2bk) - 8) // recsize):
            off, length, raw = struct.unpack_from("<QII", m2bk, 8 + i * recsize)
            blocks[0] += 1
            blocks[1] += length

    named = sum(e[1] for e in sec.values())
    print(f"file {flen}")
    print(f"grid   tiles {kinds[0][0]:7d}  bytes {kinds[0][1]:12d}")
    print(f"exact  tiles {kinds[1][0]:7d}  bytes {kinds[1][1]:12d}")
    print(f"ms2    blocks {blocks[0]:5d}  bytes {blocks[1]:12d}")
    print(f"sections {len(sec)}  bytes {named:12d}")
    print(f"other  {flen - named - kinds[0][1] - kinds[1][1] - blocks[1]:12d}")


if __name__ == "__main__":
    for p in sys.argv[1:]:
        print(f"== {p}")
        main(p)
