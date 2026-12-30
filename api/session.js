import { isAuthed, json } from './_auth.js';
import { missingConfig, mode } from './_storage.js';

async function handler(request) {
  const missing = missingConfig();
  return json({ configured: missing.length === 0, missing, ok: missing.length === 0 && isAuthed(request), uploads: mode });
}

// Vercel calls a Web-standard handler through a default export with a fetch method.
export default { fetch: handler };
