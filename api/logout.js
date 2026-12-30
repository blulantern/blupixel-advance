import { clearCookie, json } from './_auth.js';

async function handler(request) {
  return json({ ok: true }, { headers: { 'set-cookie': clearCookie(request) } });
}

// Vercel calls a Web-standard handler through a default export with a fetch method.
export default { fetch: handler };
