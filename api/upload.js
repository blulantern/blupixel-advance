// Authorizes browser-to-Blob uploads. Vercel Functions cap request bodies, and ROMs are up to
// 32 MB, so the browser sends each file straight to the private Blob store with a short-lived
// token issued here, and only to someone who is signed in.
import { handleUpload } from '@vercel/blob/client';
import { isAuthed, json, badMethod } from './_auth.js';
import { validBlobPath } from './_storage.js';

async function handler(request) {
  if (request.method !== 'POST') return badMethod();
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Bad JSON' }, { status: 400 }); }
  try {
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async pathname => {
        if (!isAuthed(request)) throw new Error('Not signed in');
        if (!validBlobPath(pathname)) throw new Error('Bad pathname');
        return { addRandomSuffix: true, maximumSizeInBytes: 64 * 1024 * 1024, allowedContentTypes: ['application/octet-stream'] };
      },
    });
    return json(result);
  } catch (error) {
    return json({ error: error.message }, { status: 400 });
  }
}

// Vercel calls a Web-standard handler through a default export with a fetch method.
export default { fetch: handler };
