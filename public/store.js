// Storage layer. Two hosts are supported with the same app code:
//  - a claude.ai artifact: db capability (metadata) + assets (binary blobs as base64 text)
//  - a self-hosted deployment (Vercel): see backend-vercel.js, which provides the same shapes
// Everything lives under data/users/<uid>/ so each signed-in person gets their own private library.

const B64_CHUNK = 24 * 1024 * 1024; // per asset, under the 32 MiB cap (multiple of 4)

export async function initCaps(timeoutMs = 20000) {
  const c = self.claude;
  if (!c || typeof c.use !== 'function') {
    try { return await (await import('./backend-vercel.js')).initServer(); }
    catch { return { ok: false, why: 'no-runtime' }; }
  }
  const get = n => c.use(n).catch(() => null);
  const all = Promise.all(['db', 'assets', 'user', 'downloads'].map(get));
  const timer = new Promise(r => setTimeout(() => r(null), timeoutMs));
  const res = await Promise.race([all, timer]);
  if (!res) return { ok: false, why: 'timeout' };
  const [db, assets, user, downloads] = res;
  let uid = null;
  try { uid = user ? await user.id() : null; } catch {}
  if (!db || !uid) return { ok: false, why: 'no-db', db, assets, user, downloads };
  return { ok: true, db, assets, user, downloads, uid };
}

/* ---------- binary helpers ---------- */
export function bytesToB64(bytes) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => { const s = r.result; res(s.slice(s.indexOf(',') + 1)); };
    r.onerror = () => rej(r.error);
    r.readAsDataURL(new Blob([bytes]));
  });
}
export function b64ToBytes(s) {
  s = s.replace(/\s+/g, '');
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function pipe(bytes, stream) {
  const s = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(s).arrayBuffer());
}
export const gzip = b => typeof CompressionStream === 'function' ? pipe(b, new CompressionStream('gzip')) : null;
export const gunzip = b => pipe(b, new DecompressionStream('gzip'));
export function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n);
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export async function sha1(bytes) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
  return [...h].map(x => x.toString(16).padStart(2, '0')).join('');
}

/* ---------- small local cache (this browser only, a convenience) ---------- */
const idb = (() => {
  let p = null;
  const open = () => p ??= new Promise((res) => {
    try {
      const r = indexedDB.open('blulantern-advance', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('blobs');
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  const tx = async (mode, fn) => {
    const d = await open(); if (!d) return null;
    return new Promise(res => {
      try {
        const t = d.transaction('blobs', mode), st = t.objectStore('blobs'), rq = fn(st);
        rq.onsuccess = () => res(rq.result ?? null); rq.onerror = () => res(null);
      } catch { res(null); }
    });
  };
  return {
    get: k => tx('readonly', s => s.get(k)),
    put: (k, v) => tx('readwrite', s => s.put(v, k)),
    del: k => tx('readwrite', s => s.delete(k)),
  };
})();

/* ---------- repository ---------- */
export class Repo {
  constructor(caps) {
    Object.assign(this, caps);
    this.root = this.db.doc(`data/users/${this.uid}/profile`);
    this.cols = {
      games: this.root.collection('games'),
      saves: this.root.collection('saves'),
      states: this.root.collection('states'),
    };
    this.q = new Map(); // one write at a time per doc
  }
  get canStore() { return !!(this.io || this.assets); }
  serial(key, fn) {
    const prev = this.q.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.q.set(key, next);
    return next;
  }

  // Resolves the stored profile, null if there truly is none, or undefined if the store never confirmed.
  getProfile(timeoutMs = 12000) {
    return new Promise((res, rej) => {
      let done = false, unsub = () => {};
      const t = setTimeout(() => { if (!done) { done = true; unsub(); res(undefined); } }, timeoutMs);
      unsub = this.root.onSnapshot(s => {
        if (done || s.metadata.fromCache) return;
        done = true; clearTimeout(t); setTimeout(() => unsub(), 0);
        res(s.exists ? JSON.parse(JSON.stringify(s.data())) : null);
      }, e => { if (!done) { done = true; clearTimeout(t); rej(e); } });
    });
  }
  cache(key, ref, bytes) { idb.put(key, { ids: ref.ids, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }); }
  saveProfile(data) { return this.serial('profile', () => this.root.set(data)); }

  watch(name, cb, err) {
    return this.cols[name].onSnapshot(s => cb(s.docs.map(d => ({ id: d.id, ...d.data() })), s), err);
  }
  put(name, id, data) {
    const ref = id ? this.cols[name].doc(id) : this.cols[name].doc();
    return this.serial(name + '/' + ref.id, () => ref.set(data)).then(() => ref.id);
  }
  patch(name, id, data) { return this.serial(name + '/' + id, () => this.cols[name].doc(id).update(data)); }
  remove(name, id) { return this.serial(name + '/' + id, () => this.cols[name].doc(id).delete()); }

  /* binary blobs → one or more text/plain assets holding base64 */
  async putBlob(bytes, { compress = false, onProgress } = {}) {
    if (!this.canStore) throw new Error('File storage is not available in this view.');
    let enc = 'b64', body = bytes;
    if (compress) { const z = await gzip(bytes); if (z && z.length < bytes.length) { body = z; enc = 'gz64'; } }
    if (this.io) { // self-hosted: one binary object per blob
      const id = await this.io.put(body, onProgress);
      return { ids: [id], enc: enc === 'gz64' ? 'gz' : 'raw', size: bytes.length };
    }
    const b64 = await bytesToB64(body);
    const ids = [];
    const total = Math.max(1, Math.ceil(b64.length / B64_CHUNK));
    for (let i = 0; i < total; i++) {
      const part = b64.slice(i * B64_CHUNK, (i + 1) * B64_CHUNK);
      const r = await this.assets.upload(new Blob([part], { type: 'text/plain' }));
      ids.push(r.id);
      onProgress?.((i + 1) / total);
    }
    return { ids, enc, size: bytes.length };
  }
  async getBlob(ref, { cacheKey, onProgress } = {}) {
    if (cacheKey) {
      const hit = await idb.get(cacheKey);
      if (hit && hit.ids?.join() === ref.ids.join()) return new Uint8Array(hit.bytes);
    }
    const parts = [], binary = ref.enc === 'raw' || ref.enc === 'gz';
    if (binary && !this.io) throw new Error('This file was stored on another host and cannot be read here.');
    for (let i = 0; i < ref.ids.length; i++) {
      if (binary) { parts.push(await this.io.get(ref.ids[i])); onProgress?.((i + 1) / ref.ids.length); continue; }
      const r = await fetch('/_blob/' + encodeURIComponent(ref.ids[i]));
      if (!r.ok) throw new Error('Could not download stored file (' + r.status + ')');
      parts.push(b64ToBytes(await r.text()));
      onProgress?.((i + 1) / ref.ids.length);
    }
    let bytes = concat(parts);
    if (ref.enc === 'gz64' || ref.enc === 'gz') bytes = await gunzip(bytes);
    if (cacheKey) idb.put(cacheKey, { ids: ref.ids, bytes: bytes.buffer });
    return bytes;
  }
  async dropBlob(ref, cacheKey) {
    if (cacheKey) idb.del(cacheKey);
    if (!ref?.ids) return;
    const binary = ref.enc === 'raw' || ref.enc === 'gz';
    for (const id of ref.ids) { try { binary ? await this.io?.drop(id) : await this.assets?.delete(id); } catch {} }
  }
}

/* ---------- password gate (baseline lock; real access control is claude.ai sharing) ---------- */
export async function hashPassword(pw, saltB64, iter = 210000) {
  const salt = saltB64 ? b64ToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return { hash: await bytesToB64(new Uint8Array(bits)), salt: await bytesToB64(salt), iter };
}
