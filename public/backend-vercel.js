// Storage backend for the self-hosted (Vercel) deployment.
// It gives the app the same shapes the claude.ai artifact runtime does:
//   db    – documents and collections with get/set/update/delete/onSnapshot
//   io    – binary blobs (ROMs, saves, states) in a private Vercel Blob store
//   downloads – ordinary browser downloads
// The whole document set is small (a few KB), so it is held in memory and written back
// to the server as one JSON file after every change. One person, one library.

const api = async (path, opt = {}) => {
  const r = await fetch(path, { credentials: 'same-origin', ...opt });
  if (r.status === 401) { const e = new Error('You are signed out. Reload the page and sign in again.'); e.code = 'signed_out'; throw e; }
  if (!r.ok) { let m = r.statusText; try { m = (await r.json()).error || m; } catch {} const e = new Error(m); e.code = 'http_' + r.status; throw e; }
  return r;
};
const json = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export async function login(password) {
  const r = await fetch('/api/login', { credentials: 'same-origin', ...json({ password }) });
  if (r.ok) return true;
  let m = 'That password is not right.'; try { m = (await r.json()).error || m; } catch {}
  throw new Error(m);
}
export const logout = () => fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});

export async function initServer() {
  let s;
  try { s = await (await fetch('/api/session', { credentials: 'same-origin' })).json(); }
  catch { return { ok: false, server: true, why: 'no-server' }; }
  if (!s.configured) return { ok: false, server: true, why: 'not-configured', missing: s.missing || [] };
  if (!s.ok) return { ok: false, server: true, why: 'login' };
  const { docs } = await (await api('/api/db')).json();
  return { ok: true, server: true, uid: 'me', db: makeDb(docs || {}), assets: null, user: null, downloads, io: makeIo(s.uploads) };
}

/* ---------- documents ---------- */
function makeDb(initial) {
  const docs = new Map(Object.entries(initial));
  const listeners = new Set();
  const clone = v => JSON.parse(JSON.stringify(v));
  const meta = { fromCache: false, hasPendingWrites: false };
  const snap = path => { const d = docs.get(path); return { id: path.split('/').pop(), exists: !!d, data: () => (d ? Object.freeze(clone(d)) : undefined), metadata: meta }; };
  const colSnap = path => {
    const pre = path + '/';
    const ds = [...docs.keys()].filter(k => k.startsWith(pre) && !k.slice(pre.length).includes('/')).sort().map(snap);
    return { docs: ds, size: ds.length, empty: !ds.length, metadata: meta, docChanges: () => [] };
  };
  const notify = () => queueMicrotask(() => listeners.forEach(f => { try { f(); } catch (e) { console.error(e); } }));

  // Write-back: one request at a time; changes made while one is in flight go out in the next.
  let inFlight = null, queued = null;
  const flushNow = () => api('/api/db', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ docs: Object.fromEntries(docs) }) });
  const flush = () => {
    if (!inFlight) { inFlight = flushNow().finally(() => { inFlight = null; }); return inFlight; }
    queued ??= inFlight.catch(() => {}).then(() => { queued = null; return flush(); });
    return queued;
  };
  const change = fn => { fn(); notify(); return flush(); };
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(15)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

  const docRef = path => ({
    id: path.split('/').pop(), path,
    get: async () => snap(path),
    set: d => change(() => docs.set(path, clone(d))),
    update: d => { if (!docs.has(path)) return Promise.reject(Object.assign(new Error('Document does not exist'), { code: 'invalid_argument' })); return change(() => docs.set(path, { ...docs.get(path), ...clone(d) })); },
    delete: () => change(() => docs.delete(path)),
    onSnapshot(next) { const f = () => next(snap(path)); listeners.add(f); queueMicrotask(f); return () => listeners.delete(f); },
    collection: sub => colRef(path + '/' + sub),
  });
  const colRef = path => ({
    path,
    doc: id => docRef(path + '/' + (id || newId())),
    get: async () => colSnap(path),
    onSnapshot(next) { const f = () => next(colSnap(path)); listeners.add(f); queueMicrotask(f); return () => listeners.delete(f); },
  });
  return { doc: docRef, collection: colRef };
}

/* ---------- binary files ---------- */
function makeIo(mode) {
  const name = () => 'blobs/' + crypto.randomUUID();
  return {
    async put(bytes, onProgress) {
      const body = new Blob([bytes], { type: 'application/octet-stream' });
      if (mode === 'local') { // `npm run dev`: straight to the dev server's data folder
        const p = name();
        await api('/api/blob?pathname=' + encodeURIComponent(p), { method: 'PUT', body });
        onProgress?.(1);
        return p;
      }
      // On Vercel the browser sends the file straight to Blob storage (functions cap request bodies).
      const { upload } = await import('./blob-client.js');
      const res = await upload(name(), body, {
        access: 'private', handleUploadUrl: '/api/upload', contentType: 'application/octet-stream',
        multipart: body.size > 16 * 1024 * 1024,
        onUploadProgress: e => onProgress?.((e.percentage || 0) / 100),
      });
      return res.pathname;
    },
    async get(pathname) { return new Uint8Array(await (await api('/api/blob?pathname=' + encodeURIComponent(pathname))).arrayBuffer()); },
    async drop(pathname) { await api('/api/blob?pathname=' + encodeURIComponent(pathname), { method: 'DELETE' }); },
  };
}

/* ---------- downloads ---------- */
const downloads = {
  direct: true, // any file type can be saved as-is here
  async save({ filename, data }) {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return { status: 'saved' };
  },
};
