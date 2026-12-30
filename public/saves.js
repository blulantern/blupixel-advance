// ROM inspection and save-file import/conversion from other emulators.

const SAVE_TYPES = {
  eeprom: { label: 'EEPROM', sizes: [512, 8192] },
  sram: { label: 'SRAM 32 KB', sizes: [32768] },
  flash64: { label: 'Flash 64 KB', sizes: [65536] },
  flash128: { label: 'Flash 128 KB', sizes: [131072] },
  gb: { label: 'Cartridge RAM', sizes: null },
  unknown: { label: 'Unknown', sizes: null },
};
export const saveTypeLabel = t => (SAVE_TYPES[t] || SAVE_TYPES.unknown).label;

const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n)).replace(/\0.*$/, '').trim();
const has = (b, s) => {
  const c = [...s].map(x => x.charCodeAt(0));
  outer: for (let i = 0; i <= b.length - c.length; i++) {
    if (b[i] !== c[0]) continue;
    for (let j = 1; j < c.length; j++) if (b[i + j] !== c[j]) continue outer;
    return true;
  }
  return false;
};

export function inspectRom(bytes, fileName) {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const info = { ext, platform: ext === 'gba' ? 'gba' : ext === 'zip' ? 'zip' : 'gb', title: '', code: '', saveType: 'unknown' };
  if (bytes.length > 0xc0 && bytes[0xb2] === 0x96) {
    info.platform = 'gba';
    info.title = ascii(bytes, 0xa0, 12);
    info.code = ascii(bytes, 0xac, 4);
    if (has(bytes, 'FLASH1M_V')) info.saveType = 'flash128';
    else if (has(bytes, 'FLASH512_V') || has(bytes, 'FLASH_V')) info.saveType = 'flash64';
    else if (has(bytes, 'SRAM_V') || has(bytes, 'SRAM_F_V')) info.saveType = 'sram';
    else if (has(bytes, 'EEPROM_V')) info.saveType = 'eeprom';
    else info.saveType = 'none';
  } else if (bytes.length > 0x150 && bytes[0x104] === 0xce && bytes[0x105] === 0xed) {
    info.platform = bytes[0x143] & 0x80 ? 'gbc' : 'gb';
    info.title = ascii(bytes, 0x134, bytes[0x143] & 0x80 ? 11 : 16);
    info.saveType = 'gb';
  }
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s*\((?:U|E|J|USA|Europe|Japan)[^)]*\)|\s*\[[^\]]*\]/gi, '').trim();
  info.display = base || info.title || 'Untitled';
  return info;
}

/* ---------- format detection ---------- */
const u32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;
const allByte = (b, v) => { for (let i = 0; i < b.length; i++) if (b[i] !== v) return false; return true; };
const blank = b => allByte(b, 0xff) || allByte(b, 0x00);

function nocashDecode(b) {
  // NO$GBA: 0x40-byte header, "SRAM" block, compressed flag, size, then RLE data.
  let o = 0x40;
  if (ascii(b, o, 4) !== 'SRAM') throw new Error('NO$GBA file has no SRAM block');
  const compressed = u32(b, o + 4), size = u32(b, o + 8);
  o += 12;
  if (!compressed) return b.slice(o, o + size);
  const out = new Uint8Array(size); let w = 0;
  while (o < b.length && w < size) {
    const cc = b[o++];
    if (cc === 0) break;
    if (cc === 0x80) { const v = b[o++]; const n = b[o] | b[o + 1] << 8; o += 2; out.fill(v, w, w + n); w += n; }
    else if (cc > 0x80) { const v = b[o++]; const n = cc - 0x80; out.fill(v, w, w + n); w += n; }
    else { out.set(b.subarray(o, o + cc), w); o += cc; w += cc; }
  }
  return out.slice(0, w);
}

function sharkPortDecode(b) {
  // .sps: len-prefixed strings ("SharkPortSave", title, date, notes), size, 0x1C header bytes, data, crc
  let o = 4 + u32(b, 0) + 4;
  for (let i = 0; i < 3; i++) { o += 4 + u32(b, o); }
  const full = u32(b, o); o += 4;
  return b.slice(o + 0x1c, o + full);
}

export function detectSave(bytes, fileName) {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  if (/^ss\d$|^state$|^ss$/.test(ext)) return { kind: 'state', format: 'mGBA save state', data: bytes };
  if (ascii(bytes, 0, 31) === 'NocashGbaBackupMediaSavDataFile') return { kind: 'battery', format: 'NO$GBA backup', data: nocashDecode(bytes) };
  if (u32(bytes, 0) === 13 && ascii(bytes, 4, 13) === 'SharkPortSave') return { kind: 'battery', format: 'GameShark SP / SharkPort (.sps)', data: sharkPortDecode(bytes) };
  if (bytes.length > 0x430 && ascii(bytes, 0x0c, 8) === 'ADVSAVEG') return { kind: 'battery', format: 'GameShark Advance (.gsv)', data: bytes.slice(0x430) };
  if (bytes.length === 0x22000) {
    // libretro VBA-Next/gpSP combined buffer: 128 KB flash/SRAM followed by 8 KB EEPROM
    const main = bytes.subarray(0, 0x20000), ee = bytes.subarray(0x20000);
    if (blank(main) && !blank(ee)) return { kind: 'battery', format: 'RetroArch .srm (EEPROM part)', data: ee.slice() };
    return { kind: 'battery', format: 'RetroArch .srm (Flash/SRAM part)', data: main.slice() };
  }
  const names = { sav: 'Raw battery save', srm: 'RetroArch / libretro .srm', sa1: 'VisualBoyAdvance .sa1', dsv: 'Raw save (.dsv)', eep: 'Raw EEPROM', fla: 'Raw Flash', sra: 'Raw SRAM' };
  return { kind: 'battery', format: names[ext] || 'Raw save data', data: bytes };
}

/* ---------- normalize to what mGBA expects for this cartridge ---------- */
export function normalizeSave(data, saveType, { swapEeprom = false } = {}) {
  const notes = [];
  let out = data;
  const t = SAVE_TYPES[saveType];
  if (t?.sizes) {
    let target;
    if (saveType === 'eeprom') {
      target = data.length <= 512 || blank(data.subarray(512)) ? 512 : 8192;
      if (data.length > 512 && target === 512) notes.push('Trimmed unused EEPROM space to 512 bytes.');
    } else target = t.sizes[0];
    if (data.length > target) {
      const extra = data.subarray(target);
      if (!blank(extra)) notes.push(`File is larger than this cartridge's ${t.label}; extra bytes were dropped.`);
      out = data.slice(0, target);
    } else if (data.length < target) {
      out = new Uint8Array(target).fill(0xff); out.set(data);
      notes.push(`Padded from ${data.length.toLocaleString()} to ${target.toLocaleString()} bytes.`);
    }
  } else if (saveType === 'none') {
    notes.push('This ROM shows no save hardware; the file is kept as-is.');
  }
  if (swapEeprom && saveType === 'eeprom') {
    out = out.slice();
    for (let i = 0; i + 8 <= out.length; i += 8) out.subarray(i, i + 8).reverse();
    notes.push('Byte order reversed in 8-byte blocks.');
  }
  return { data: out, notes };
}
