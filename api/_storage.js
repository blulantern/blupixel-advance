// Where data lives. On Vercel: a private Vercel Blob store. With LOCAL_DATA_DIR set
// (as `npm run dev` does): plain files on disk, so the app runs with no Vercel account.
import { mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';

const LOCAL = process.env.LOCAL_DATA_DIR || '';
export const mode = LOCAL ? 'local' : 'blob';
const DB = 'db/library.json';

// Only our own object names are ever accepted from the browser.
export const validBlobPath = p => typeof p === 'string' && /^blobs\/[A-Za-z0-9-]{8,80}$/.test(p);
export const validStoredPath = p => typeof p === 'string' && /^blobs\/[A-Za-z0-9-]{8,160}$/.test(p);

export function missingConfig() {
  const missing = [];
  if (!process.env.APP_PASSWORD) missing.push('APP_PASSWORD');
  if (!LOCAL && !process.env.BLOB_READ_WRITE_TOKEN) missing.push('BLOB_READ_WRITE_TOKEN (connect a private Blob store with a read-write token)');
  return missing;
}

const file = p => path.join(LOCAL, p);
const blobSdk = () => import('@vercel/blob');

export async function readDb() {
  if (LOCAL) { try { return JSON.parse(await readFile(file(DB), 'utf8')); } catch { return { docs: {} }; } }
  const { get } = await blobSdk();
  const res = await get(DB, { access: 'private', useCache: false }); // always the latest write
  if (!res || res.statusCode !== 200) return { docs: {} };
  return JSON.parse(await new Response(res.stream).text());
}

export async function writeDb(data) {
  const body = JSON.stringify(data);
  if (LOCAL) { await mkdir(path.dirname(file(DB)), { recursive: true }); await writeFile(file(DB), body); return; }
  const { put } = await blobSdk();
  await put(DB, body, { access: 'private', allowOverwrite: true, addRandomSuffix: false, contentType: 'application/json' });
}

// → { stream, size } or null
export async function openBlob(pathname) {
  if (LOCAL) { try { const s = await stat(file(pathname)); return { stream: Readable.toWeb(createReadStream(file(pathname))), size: s.size }; } catch { return null; } }
  const { get } = await blobSdk();
  const res = await get(pathname, { access: 'private' });
  if (!res || res.statusCode !== 200) return null;
  return { stream: res.stream, size: res.blob?.size };
}

export async function deleteBlob(pathname) {
  if (LOCAL) { await rm(file(pathname), { force: true }); return; }
  const { del } = await blobSdk();
  await del(pathname);
}

// Local development only: the browser PUTs the file to the dev server.
export async function saveLocalBlob(pathname, webStream) {
  await mkdir(path.dirname(file(pathname)), { recursive: true });
  await pipeline(Readable.fromWeb(webStream), createWriteStream(file(pathname)));
}
