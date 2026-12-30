import { checkPassword, hasPassword, sessionCookie, json, badMethod } from './_auth.js';

async function handler(request) {
  if (request.method !== 'POST') return badMethod();
  if (!hasPassword()) return json({ error: 'APP_PASSWORD is not set on the server.' }, { status: 503 });
  let password = '';
  try { password = (await request.json()).password; } catch {}
  if (!checkPassword(password)) {
    await new Promise(r => setTimeout(r, 800)); // slows down guessing
    return json({ error: 'That password is not right.' }, { status: 401 });
  }
  return json({ ok: true }, { headers: { 'set-cookie': sessionCookie(request) } });
}

// Vercel calls a Web-standard handler through a default export with a fetch method.
export default { fetch: handler };
