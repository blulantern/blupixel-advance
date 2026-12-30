// The library's records (games, save files, save states, settings) as one small JSON file.
import { isAuthed, json, unauthorized, badMethod } from './_auth.js';
import { readDb, writeDb } from './_storage.js';

async function handler(request) {
  if (!isAuthed(request)) return unauthorized();
  if (request.method === 'GET') return json(await readDb());
  if (request.method === 'PUT') {
    let body;
    try { body = await request.json(); } catch { return json({ error: 'Bad JSON' }, { status: 400 }); }
    if (!body || typeof body.docs !== 'object' || Array.isArray(body.docs)) return json({ error: 'Expected {docs}' }, { status: 400 });
    await writeDb({ docs: body.docs, updatedAt: new Date().toISOString() });
    return json({ ok: true });
  }
  return badMethod();
}

// Vercel calls a Web-standard handler through a default export with a fetch method.
export default { fetch: handler };
