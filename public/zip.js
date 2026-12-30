// Small ZIP reader and writer (stored or deflated entries, no zip64).
const T = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

// files: [{name, data: Uint8Array}] or an async iterable of them. Returns a Blob.
// With {deflate: true} each entry is compressed when that makes it smaller.
export async function zipFiles(files, { deflate = false, onProgress } = {}) {
  const enc = new TextEncoder(), local = [], central = []; let off = 0, n = 0;
  const canDeflate = deflate && typeof CompressionStream === 'function';
  for await (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    let body = f.data, method = 0;
    if (canDeflate && size > 64) { try { const z = await pipe(f.data, new CompressionStream('deflate-raw')); if (z.length < size) { body = z; method = 8; } } catch {} }
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, method, true);
    h.setUint32(14, crc, true); h.setUint32(18, body.length, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true);
    local.push(new Uint8Array(h.buffer), name, new Blob([body])); // Blob: lets the browser keep big entries off the JS heap
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true);
    c.setUint32(16, crc, true); c.setUint32(20, body.length, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + body.length;
    if (off > 0xfff00000) throw new Error('This library is too large for one zip file (over 4 GB).');
    onProgress?.(++n, f.name);
  }
  const size = central.reduce((a, p) => a + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, n, true); e.setUint16(10, n, true);
  e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...local, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}

// Open a ZIP held in memory: {names, read(name) → Uint8Array|null}
export function openZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  let p = dv.getUint32(eocd + 16, true); const count = dv.getUint16(eocd + 10, true);
  const dec = new TextDecoder(), entries = new Map();
  for (let i = 0; i < count && p + 46 <= bytes.length; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const lo = dv.getUint32(p + 42, true), name = dec.decode(bytes.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + el + cl;
    if (!name.endsWith('/')) entries.set(name, { method, csize, lo });
  }
  return {
    names: [...entries.keys()],
    async read(name) {
      const e = entries.get(name); if (!e) return null;
      const start = e.lo + 30 + dv.getUint16(e.lo + 26, true) + dv.getUint16(e.lo + 28, true);
      const raw = bytes.subarray(start, start + e.csize);
      if (e.method === 0) return raw.slice();
      if (e.method === 8) return pipe(raw, new DecompressionStream('deflate-raw'));
      throw new Error('Unsupported zip compression in ' + name);
    },
  };
}

// First file whose name passes the test, for zipped ROMs and saves.
export async function unzipFirst(bytes, test) {
  const z = openZip(bytes); if (!z) return null;
  const name = z.names.find(test); if (!name) return null;
  return { name, data: await z.read(name) };
}
