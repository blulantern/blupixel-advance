// Local development server: serves public/ and runs the api/ functions, keeping all data in
// ./.data on your disk. No Vercel account needed.  Usage:  APP_PASSWORD=something npm run dev
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.LOCAL_DATA_DIR ||= path.join(root, '.data');
if (!process.env.APP_PASSWORD) { process.env.APP_PASSWORD = 'changeme'; console.log('APP_PASSWORD not set; using "changeme" for this local run.'); }
const port = +(process.env.PORT || 3000);
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript', wasm: 'application/wasm', json: 'application/json', css: 'text/css', txt: 'text/plain', png: 'image/png', svg: 'image/svg+xml', ico: 'image/x-icon' };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const api = url.pathname.match(/^\/api\/([a-z]+)$/);
    if (api) {
      const mod = await import(pathToFileURL(path.join(root, 'api', api[1] + '.js')).href).catch(() => null);
      if (!mod) { res.writeHead(404).end('No such function'); return; }
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const request = new Request(url, { method: req.method, headers: req.headers, body: hasBody ? Readable.toWeb(req) : undefined, duplex: hasBody ? 'half' : undefined });
      const response = await mod.default.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body).pipe(res); else res.end();
      return;
    }
    let rel = decodeURIComponent(url.pathname); if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(root, 'public', rel);
    if (!file.startsWith(path.join(root, 'public'))) { res.writeHead(403).end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': types[file.split('.').pop()] || 'application/octet-stream' }).end(data);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EISDIR') res.writeHead(404).end('Not found');
    else { console.error(e); if (!res.headersSent) res.writeHead(500); res.end('Server error'); }
  }
}).listen(port, () => console.log(`BluPixel Advance running at http://localhost:${port}  (data in ${process.env.LOCAL_DATA_DIR})`));
