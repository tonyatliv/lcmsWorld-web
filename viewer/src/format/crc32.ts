// CRC-32 (IEEE 802.3 reflected, the zlib polynomial 0xEDB88320) - PLAN_MS2_CONVERT 1.3.
// Same function as Rust `flate2::Crc`; used to check the directory against the
// header's dir_crc32. Table-driven, no dependency.

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(data: Uint8Array | ArrayBuffer): number {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
