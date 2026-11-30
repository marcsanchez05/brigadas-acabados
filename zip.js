// Lectura y escritura de archivos .zip sin librerías externas.
// - Escritura: método "stored" (sin comprimir; fotos y audios ya van comprimidos).
// - Lectura: stored y deflate (los .zip de WhatsApp) usando DecompressionStream.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes, crc = 0) {
  crc = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return ~crc >>> 0;
}

async function blobCrc32(blob) {
  let crc = 0;
  const CHUNK = 8 * 1024 * 1024;
  for (let pos = 0; pos < blob.size; pos += CHUNK) {
    const buf = new Uint8Array(await blob.slice(pos, pos + CHUNK).arrayBuffer());
    crc = crc32(buf, crc);
  }
  return crc;
}

function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

const enc = new TextEncoder();
const MAX_ZIP = 0xFFFFFFFF - 1024 * 1024; // límite de zip clásico (~4 GB)

export class ZipWriter {
  constructor() { this.parts = []; this.central = []; this.offset = 0; this.count = 0; }

  async add(name, data) {
    const blob = data instanceof Blob ? data : new Blob([typeof data === 'string' ? enc.encode(data) : data]);
    const nameBytes = enc.encode(name);
    const crc = await blobCrc32(blob);
    const size = blob.size;
    if (this.offset + size + 200 > MAX_ZIP) throw new Error('ZIP_TOO_BIG');
    const { time, date } = dosDateTime(new Date());
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true); // nombres en UTF-8
    lh.setUint16(8, 0, true);      // stored
    lh.setUint16(10, time, true);
    lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, size, true);
    lh.setUint32(22, size, true);
    lh.setUint16(26, nameBytes.length, true);
    lh.setUint16(28, 0, true);
    this.parts.push(lh.buffer, nameBytes, blob);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, time, true);
    ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, size, true);
    ch.setUint32(24, size, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, this.offset, true);
    this.central.push(ch.buffer, nameBytes);
    this.offset += 30 + nameBytes.length + size;
    this.count++;
  }

  finish(mime = 'application/zip') {
    let cdSize = 0;
    for (const p of this.central) cdSize += p.byteLength;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.central, end.buffer], { type: mime });
  }
}

const dec = new TextDecoder('utf-8');

// Devuelve [{name, size, method, compSize, localOffset}] leyendo solo el final del archivo.
export async function readZipEntries(file) {
  const tailSize = Math.min(file.size, 65536 + 22);
  const tail = new DataView(await file.slice(file.size - tailSize).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('NOT_ZIP');
  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);
  // ZIP64 (archivos muy grandes o con muchos elementos, como un chat de WhatsApp enorme)
  if ((count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) && eocd >= 20 && tail.getUint32(eocd - 20, true) === 0x07064b50) {
    const z64off = Number(tail.getBigUint64(eocd - 20 + 8, true));
    const z = new DataView(await file.slice(z64off, z64off + 56).arrayBuffer());
    if (z.getUint32(0, true) === 0x06064b50) {
      count = Number(z.getBigUint64(32, true));
      cdSize = Number(z.getBigUint64(40, true));
      cdOffset = Number(z.getBigUint64(48, true));
    }
  }
  const cd = new DataView(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const out = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) throw new Error('BAD_ZIP');
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    let compSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    const nLen = cd.getUint16(p + 28, true);
    const xLen = cd.getUint16(p + 30, true);
    const cLen = cd.getUint16(p + 32, true);
    let localOffset = cd.getUint32(p + 42, true);
    const nameBytes = new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nLen);
    // Campo extra ZIP64 con tamaños/posiciones de 64 bits
    let x = p + 46 + nLen;
    const xEnd = x + xLen;
    while (x + 4 <= xEnd) {
      const id = cd.getUint16(x, true), len = cd.getUint16(x + 2, true);
      if (id === 0x0001) {
        let q = x + 4;
        if (size === 0xFFFFFFFF) { size = Number(cd.getBigUint64(q, true)); q += 8; }
        if (compSize === 0xFFFFFFFF) { compSize = Number(cd.getBigUint64(q, true)); q += 8; }
        if (localOffset === 0xFFFFFFFF) { localOffset = Number(cd.getBigUint64(q, true)); q += 8; }
      }
      x += 4 + len;
    }
    // WhatsApp y Windows a veces no marcan UTF-8; probamos UTF-8 y si falla, latin1.
    let name;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes); }
    catch { name = (flags & 0x0800) ? dec.decode(nameBytes) : new TextDecoder('latin1').decode(nameBytes); }
    out.push({ name, size, method, compSize, localOffset });
    p += 46 + nLen + xLen + cLen;
  }
  return out;
}

export async function readZipEntry(file, entry, type = '') {
  const lh = new DataView(await file.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer());
  if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('BAD_ZIP');
  const start = entry.localOffset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
  const raw = file.slice(start, start + entry.compSize, type);
  if (entry.method === 0) return raw;
  if (entry.method === 8) {
    const stream = raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const blob = await new Response(stream).blob();
    return type ? new Blob([blob], { type }) : blob;
  }
  throw new Error('UNSUPPORTED_ZIP_METHOD');
}
