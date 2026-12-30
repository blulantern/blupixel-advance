// Thin wrapper around the mGBA WebAssembly core (single-threaded build, MPL-2.0).
import createMGBA from './vendor/mgba.js';

// The core only knows how to draw through WebGL, and shows a black screen (with sound) on any
// browser where WebGL is off or broken. So we hand it a stand-in WebGL context that takes each
// finished frame the core uploads and paints it on an ordinary 2D canvas instead.
function softwareVideo(canvas) {
  const real = canvas.getContext.bind(canvas);
  const ctx2d = real('2d', { alpha: false, desynchronized: true }) || real('2d');
  if (!ctx2d) return false;
  if (typeof self.WebGLRenderingContext !== 'function') self.WebGLRenderingContext = function WebGLRenderingContext() {};
  let frame = null, img = null, out32 = null, program = null, n = 0;
  const param = { 7936: 'Blulantern', 7937: 'Canvas 2D', 7938: 'WebGL 1.0', 35724: 'WebGL GLSL ES 1.0', 3379: 4096, 34076: 4096, 34024: 4096,
    34921: 16, 34930: 8, 35660: 8, 35661: 16, 36347: 256, 36348: 16, 36349: 256, 3386: new Int32Array([4096, 4096]), 2978: new Int32Array(4), 3088: new Int32Array(4) };
  const api = {
    canvas,
    get drawingBufferWidth() { return canvas.width; },
    get drawingBufferHeight() { return canvas.height; },
    getParameter: p => param[p] ?? null,
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getContextAttributes: () => ({ alpha: false, depth: false, stencil: false, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true }),
    getError: () => 0,
    isContextLost: () => false,
    getShaderParameter: () => true,
    getProgramParameter: (pr, what) => (what === 35718 || what === 35721 ? 0 : true),
    getShaderInfoLog: () => '', getProgramInfoLog: () => '',
    getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
    checkFramebufferStatus: () => 36053,
    getUniformLocation: () => ({}),
    getAttribLocation: () => n++ % 8,
    createShader: () => ({}), createProgram: () => ({ swap: false, tex: false }),
    shaderSource: (sh, src) => { sh.tex = src.includes('u_texture'); sh.swap = src.includes('abgr'); },
    attachShader: (pr, sh) => { pr.tex ||= !!sh.tex; pr.swap ||= !!sh.swap; },
    useProgram: pr => { program = pr; },
    texSubImage2D: (t, l, x, y, w, h, fmt, type, px) => { if (px && px.length >= w * h * 4 && fmt === 6408 && type === 5121) frame = { w, h, px }; },
    texImage2D: (t, l, i, w, h, b, fmt, type, px) => { if (px && px.length >= w * h * 4 && fmt === 6408 && type === 5121) frame = { w, h, px }; },
    drawArrays: () => {
      if (!frame || !program?.tex) return;
      const { w, h, px } = frame;
      if (!img || img.width !== w || img.height !== h) { img = ctx2d.createImageData(w, h); out32 = new Uint32Array(img.data.buffer); }
      if (px.byteOffset % 4 === 0) {
        const src = new Uint32Array(px.buffer, px.byteOffset, w * h);
        if (program.swap) for (let i = 0; i < src.length; i++) { const v = src[i]; out32[i] = 0xff000000 | (v & 0xff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff); }
        else for (let i = 0; i < src.length; i++) out32[i] = 0xff000000 | src[i];
      } else {
        const d = img.data, a = program.swap ? 2 : 0, c = 2 - a;
        for (let i = 0; i < w * h * 4; i += 4) { d[i] = px[i + a]; d[i + 1] = px[i + 1]; d[i + 2] = px[i + c]; d[i + 3] = 255; }
      }
      ctx2d.putImageData(img, 0, 0);
    },
  };
  const noop = () => {}, make = () => ({}), yes = () => true;
  const proto = Object.create(self.WebGLRenderingContext.prototype);
  const fake = new Proxy(proto, {
    get(_, k) {
      if (k in api) return api[k];
      if (typeof k !== 'string') return undefined;
      if (k.startsWith('create')) return make;
      if (k.startsWith('is')) return yes;
      if (k.startsWith('get')) return () => null;
      return /^[A-Z0-9_]+$/.test(k) ? undefined : noop;
    },
    set: () => true,
  });
  canvas.getContext = (type, attrs) => type === '2d' ? ctx2d : (type === 'webgl' || type === 'experimental-webgl') ? fake : null;
  return true;
}

const DIRS = ['/data', '/data/games', '/data/saves', '/data/states', '/data/cheats', '/data/screenshots', '/data/patches'];

export class Emu {
  constructor(canvas) { this.canvas = canvas; this.M = null; this.running = false; this.paused = false; this.base = null; }

  async init(onProgress) {
    if (this.M) return this.M;
    const r = await fetch(new URL('./vendor/mgba.wasm', import.meta.url));
    if (!r.ok) throw new Error('Emulator core failed to download (' + r.status + ')');
    const len = +r.headers.get('content-length') || 1822241;
    const reader = r.body.getReader(), parts = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(Math.min(1, got / len)); }
    const wasmBinary = await new Blob(parts).arrayBuffer();
    softwareVideo(this.canvas);
    const M = await createMGBA({ canvas: this.canvas, wasmBinary, print: () => {}, printErr: () => {} });
    for (const d of DIRS) { try { M.FS.mkdir(d); } catch {} }
    try { M.toggleInput(false); } catch {}
    this.M = M;
    return M;
  }

  clean() {
    const FS = this.M.FS;
    for (const d of DIRS.slice(1)) {
      try { for (const f of FS.readdir(d)) if (f !== '.' && f !== '..') FS.unlink(d + '/' + f); } catch {}
    }
  }

  // opts: {id, ext, rom, save, state, cheatsText}
  load(opts) {
    const M = this.M, FS = M.FS;
    if (this.running) this.quit();
    this.clean();
    this.base = 'g_' + opts.id.replace(/[^A-Za-z0-9_-]/g, '');
    const path = `/data/games/${this.base}.${opts.ext}`;
    FS.writeFile(path, opts.rom);
    if (opts.save) FS.writeFile(`/data/saves/${this.base}.sav`, opts.save);
    if (opts.cheatsText) FS.writeFile(`/data/cheats/${this.base}.cheats`, opts.cheatsText);
    if (!M.loadGame(path)) throw new Error('mGBA could not open this ROM.');
    this.running = true; this.paused = false;
    if (opts.cheatsText) { try { M.autoLoadCheats(); } catch (e) { console.warn('cheats', e); } }
    try { M.toggleInput(false); } catch {}
    if (opts.state) this.loadStateBytes(opts.state);
    return true;
  }
  savePath() { return `/data/saves/${this.base}.sav`; }
  readSave() {
    try { return this.M.FS.readFile(this.M.saveName || this.savePath()); } catch { return null; }
  }
  saveStateBytes() {
    const M = this.M, FS = M.FS;
    if (!M.saveState(1)) return null;
    // mGBA writes <base>.ss1; take the newest file in the states folder to be safe
    let best = null, t = -1;
    for (const f of FS.readdir('/data/states')) {
      if (f === '.' || f === '..') continue;
      const st = FS.stat('/data/states/' + f), m = +st.mtime;
      if (m >= t) { t = m; best = f; }
    }
    return best ? FS.readFile('/data/states/' + best) : null;
  }
  loadStateBytes(bytes) {
    this.M.FS.writeFile(`/data/states/${this.base}.ss1`, bytes);
    return this.M.loadState(1);
  }
  button(name, down) { if (!this.running) return; down ? this.M.buttonPress(name) : this.M.buttonUnpress(name); }
  pause() { if (this.running && !this.paused) { this.M.pauseGame(); this.paused = true; } }
  resume() { if (this.running && this.paused) { this.M.resumeGame(); this.paused = false; } }
  reset() { if (this.running) this.M.quickReload(); }
  fast(mult) { if (this.running) try { this.M.setFastForwardMultiplier(mult); } catch {} }
  volume(pct) { if (this.M) try { this.M.setVolume(pct); } catch {} }
  callbacks(cb) { try { this.M.addCoreCallbacks(cb); } catch (e) { console.warn('callbacks', e); } }
  async resumeAudio() { try { const c = this.M?.SDL2?.audioContext; if (c && c.state !== 'running') await c.resume(); } catch {} }
  quit() { if (!this.running) return; try { this.M.quitGame(); } catch {} this.running = false; this.paused = false; }
}
