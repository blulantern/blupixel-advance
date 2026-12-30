// Password sign-in. The password lives in the APP_PASSWORD environment variable and is
// checked on the server; a signed, HttpOnly cookie keeps you signed in for 30 days.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const COOKIE = 'bp_session';
const MAX_AGE = 60 * 60 * 24 * 30;
const sha = s => createHash('sha256').update(s).digest();
const key = () => sha('blupixel-session:' + (process.env.APP_PASSWORD || '') + ':' + (process.env.SESSION_SECRET || ''));
const sign = exp => createHmac('sha256', key()).update(String(exp)).digest('base64url');

export const hasPassword = () => (process.env.APP_PASSWORD || '').length > 0;

export function checkPassword(given) {
  if (!hasPassword() || typeof given !== 'string') return false;
  return timingSafeEqual(sha(given), sha(process.env.APP_PASSWORD));
}

export function isAuthed(request) {
  if (!hasPassword()) return false;
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  if (!m) return false;
  const [exp, sig] = m[1].split('.');
  if (!exp || !sig || !(+exp > Date.now() / 1000)) return false;
  const want = Buffer.from(sign(exp)), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

const secure = request => (new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https' ? '; Secure' : '');
export function sessionCookie(request) {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  return `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE}${secure(request)}`;
}
export const clearCookie = request => `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure(request)}`;

export const json = (data, init = {}) => new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...(init.headers || {}) } });
export const unauthorized = () => json({ error: 'Not signed in' }, { status: 401 });
export const badMethod = () => json({ error: 'Method not allowed' }, { status: 405 });
