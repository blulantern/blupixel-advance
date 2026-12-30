// Reads and deletes stored files (ROMs, saves, save states). Every request is checked for a
// signed-in session first; the Blob store itself is private, so this is the only way in.
import { isAuthed, json, unauthorized, badMethod } from './_auth.js';
import { openBlob, deleteBlob, saveLocalBlob, validBlobPath, validStoredPath, mode } from './_storage.js';

async function handler(request) {
  if (!isAuthed(request)) return unauthorized();
  const pathname = new URL(request.url).searchParams.get('pathname');
  if (!validStoredPath(pathname)) return json({ error: 'Bad pathname' }, { status: 400 });

  if (request.method === 'GET') {
    const blob = await openBlob(pathname);
    if (!blob) return json({ error: 'Not found' }, { status: 404 });
    const headers = { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' };
    if (blob.size) headers['content-length'] = String(blob.size);
    return new Response(blob.stream, { headers }); // streamed, so large ROMs are fine
  }
  if (request.method === 'DELETE') { await deleteBlob(pathname); return json({ ok: true }); }
  if (request.method === 'PUT' && mode === 'local') { // dev server only; on Vercel uploads go through /api/upload
    if (!validBlobPath(pathname) || !request.body) return json({ error: 'Bad upload' }, { status: 400 });
    await saveLocalBlob(pathname, request.body);
    return json({ ok: true });
  }
  return badMethod();
}

// Vercel calls a Web-standard handler through a default export with a fetch method.
export default { fetch: handler };
