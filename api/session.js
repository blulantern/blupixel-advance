import { isAuthed, json } from './_auth.js';
import { missingConfig, mode } from './_storage.js';

export default async function handler(request) {
  const missing = missingConfig();
  return json({ configured: missing.length === 0, missing, ok: missing.length === 0 && isAuthed(request), uploads: mode });
}
