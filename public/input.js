// Input: keyboard, mouse and gamepad bindings → GBA buttons and hotkeys.

export const BUTTONS = ['up', 'down', 'left', 'right', 'a', 'b', 'l', 'r', 'start', 'select'];
export const HOTKEYS = ['fast', 'save', 'load', 'pause', 'full'];
export const LABELS = {
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', a: 'A', b: 'B', l: 'L', r: 'R',
  start: 'Start', select: 'Select', fast: 'Fast forward (hold)', save: 'Quick save state',
  load: 'Load latest state', pause: 'Pause / resume', full: 'Full screen',
};
export const DEVICES = ['k', 'm', 'p']; // keyboard, mouse, pad

export function defaultBindings() {
  return {
    up: { k: 'ArrowUp', p: 'b12|a1-' }, down: { k: 'ArrowDown', p: 'b13|a1+' },
    left: { k: 'ArrowLeft', p: 'b14|a0-' }, right: { k: 'ArrowRight', p: 'b15|a0+' },
    a: { k: 'KeyX', p: 'b1' }, b: { k: 'KeyZ', p: 'b0' },
    l: { k: 'KeyA', p: 'b4' }, r: { k: 'KeyS', p: 'b5' },
    start: { k: 'Enter', p: 'b9' }, select: { k: 'Backspace', p: 'b8' },
    fast: { k: 'Space', p: 'b7' }, save: { k: 'F2', p: '' }, load: { k: 'F4', p: '' },
    pause: { k: 'KeyP', p: '' }, full: { k: 'KeyF', p: '' },
  };
}
export function mergeBindings(saved) {
  const d = defaultBindings();
  if (saved && typeof saved === 'object') for (const k of Object.keys(d)) if (saved[k]) d[k] = { ...d[k], ...saved[k] };
  return d;
}

const MOUSE = ['Left click', 'Middle click', 'Right click', 'Back button', 'Forward button'];
export function describe(dev, code) {
  if (!code) return '';
  if (dev === 'k') {
    const arrows = { ArrowUp: '↑ Up', ArrowDown: '↓ Down', ArrowLeft: '← Left', ArrowRight: '→ Right' };
    return arrows[code] || code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')
      .replace(/(Left|Right)$/, ' ($1)');
  }
  if (dev === 'm') {
    if (code === 'wu') return 'Wheel up';
    if (code === 'wd') return 'Wheel down';
    return MOUSE[+code.slice(1)] || 'Mouse ' + code;
  }
  return code.split('|').map(c => c[0] === 'b' ? 'Button ' + c.slice(1) : 'Stick axis ' + c.slice(1, -1) + ' ' + c.slice(-1)).join(' or ');
}

export class Input {
  constructor({ onButton, onHotkey, onEscape }) {
    this.onButton = onButton; this.onHotkey = onHotkey; this.onEscape = onEscape;
    this.bind = defaultBindings();
    this.active = false; // only route while a game is on screen
    this.src = new Map(); // action → Set of sources holding it
    this.capture = null;
    this.padPrev = new Map();
    this.deadzone = 0.5;
    this.surface = null;
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);

    // Capture phase on window, registered before the core loads, so the emulator's own
    // keyboard listeners never see keys (and never block typing in our forms).
    addEventListener('keydown', e => this.key(e, true), true);
    addEventListener('keyup', e => this.key(e, false), true);
    addEventListener('blur', () => this.releaseAll());
  }
  setBindings(b) { this.bind = mergeBindings(b); this.releaseAll(); }
  setSurface(el) {
    this.surface = el;
    el.addEventListener('mousedown', e => this.mouse(e, 'm' + e.button, true));
    addEventListener('mouseup', e => this.mouse(e, 'm' + e.button, false));
    el.addEventListener('contextmenu', e => { if (this.active) e.preventDefault(); });
    el.addEventListener('wheel', e => {
      if (!this.active) return;
      const code = e.deltaY < 0 ? 'wu' : 'wd';
      const acts = this.lookup('m', code);
      if (acts.length) { e.preventDefault(); acts.forEach(a => { this.set(a, 'wheel', true); setTimeout(() => this.set(a, 'wheel', false), 90); }); }
    }, { passive: false });
  }
  lookup(dev, code) {
    const out = [];
    for (const [act, b] of Object.entries(this.bind)) {
      const v = b[dev]; if (!v) continue;
      if (dev === 'p' ? v.split('|').includes(code) : v === code) out.push(act);
    }
    return out;
  }
  key(e, down) {
    const typing = e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable]');
    if (this.capture?.dev === 'k' && down) {
      e.preventDefault(); e.stopImmediatePropagation();
      this.finishCapture(e.code === 'Escape' ? null : e.code);
      return;
    }
    e.stopImmediatePropagation(); // keep the core's SDL listeners out
    if (down && e.key === 'Escape' && !this.capture) this.onEscape?.(e);
    if (typing || !this.active) return;
    const acts = this.lookup('k', e.code);
    if (!acts.length) return;
    e.preventDefault();
    if (e.repeat) return;
    acts.forEach(a => this.set(a, 'k:' + e.code, down));
  }
  mouse(e, code, down) {
    if (!this.active || this.capture) return;
    if (down && !(this.surface && this.surface.contains(e.target))) return;
    const acts = this.lookup('m', code);
    if (acts.length) { e.preventDefault(); acts.forEach(a => this.set(a, 'mouse:' + code, down)); }
  }
  set(act, source, down) {
    let s = this.src.get(act); if (!s) this.src.set(act, s = new Set());
    const was = s.size > 0;
    down ? s.add(source) : s.delete(source);
    const now = s.size > 0;
    if (was === now) return;
    if (HOTKEYS.includes(act)) this.onHotkey(act, now);
    else this.onButton(act, now);
  }
  press(act, source, down) { if (this.active) this.set(act, source, down); } // on-screen buttons
  releaseAll() {
    for (const [act, s] of this.src) if (s.size) { s.clear(); HOTKEYS.includes(act) ? this.onHotkey(act, false) : this.onButton(act, false); }
  }

  pads() { try { return [...(navigator.getGamepads?.() || [])].filter(Boolean); } catch { return []; } }
  padCodes(p) {
    const on = [];
    p.buttons.forEach((b, i) => { if (b.pressed || b.value > 0.6) on.push('b' + i); });
    p.axes.forEach((v, i) => { if (v < -this.deadzone) on.push('a' + i + '-'); else if (v > this.deadzone) on.push('a' + i + '+'); });
    return on;
  }
  loop() {
    requestAnimationFrame(this.loop);
    const pads = this.pads();
    for (const p of pads) {
      const now = new Set(this.padCodes(p));
      const prev = this.padPrev.get(p.index) || new Set();
      if (this.capture?.dev === 'p') {
        const fresh = [...now].find(c => !prev.has(c));
        if (fresh) this.finishCapture(fresh);
      } else if (this.active) {
        for (const c of now) if (!prev.has(c)) this.lookup('p', c).forEach(a => this.set(a, `pad${p.index}:${c}`, true));
        for (const c of prev) if (!now.has(c)) this.lookup('p', c).forEach(a => this.set(a, `pad${p.index}:${c}`, false));
      }
      this.padPrev.set(p.index, now);
    }
  }

  startCapture(dev, cb) {
    this.cancelCapture();
    this.capture = { dev, cb };
    if (dev === 'm') {
      const wheel = e => { e.preventDefault(); this.finishCapture(e.deltaY < 0 ? 'wu' : 'wd'); };
      const down = e => { e.preventDefault(); e.stopPropagation(); this.finishCapture('m' + e.button); };
      const menu = e => e.preventDefault();
      this.mcap = [['wheel', wheel], ['mousedown', down], ['contextmenu', menu]];
      for (const [t, f] of this.mcap) addEventListener(t, f, { passive: false, capture: true });
    }
    if (dev === 'p') for (const p of this.pads()) this.padPrev.set(p.index, new Set(this.padCodes(p)));
  }
  finishCapture(code) {
    const c = this.capture; if (!c) return;
    this.cancelCapture();
    c.cb(code);
  }
  cancelCapture() {
    if (this.mcap) {
      const m = this.mcap; this.mcap = null;
      // keep blocking the context menu of the right-click that finished the capture
      setTimeout(() => { for (const [t, f] of m) removeEventListener(t, f, { capture: true }); }, 300);
    }
    this.capture = null;
  }
}
