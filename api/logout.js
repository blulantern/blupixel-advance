import { clearCookie, json } from './_auth.js';

export default async function handler(request) {
  return json({ ok: true }, { headers: { 'set-cookie': clearCookie(request) } });
}
