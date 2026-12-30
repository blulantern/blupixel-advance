import { initCaps, Repo, sha1, hashPassword } from './store.js';
import { inspectRom, detectSave, normalizeSave, saveTypeLabel } from './saves.js';
import { Input, BUTTONS, HOTKEYS, LABELS, DEVICES, describe, defaultBindings, mergeBindings } from './input.js';
import { Emu } from './emu.js';
import { zipFiles, unzipFirst, openZip } from './zip.js';

{
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const kb = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const when = t => t ? new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };
const views = ['boot', 'lock', 'library', 'launch', 'play'];

const S = {
  repo: null, profile: null, games: [], saves: [], states: [], sel: null,
  pick: { save: null, newName: '', state: 'boot' }, session: null, view: 'boot',
  prefs: { scale: 'fit', smooth: false, vol: 80, ff: 4, pad: false },
};

/* ---------- view switching ---------- */
function show(v) {
  S.view = v;
  for (const n of views) $('v-' + n).hidden = n !== v;
  const inApp = !['boot', 'lock'].includes(v);
  for (const n of ['nav-lib', 'nav-ctl', 'nav-lock']) $(n).hidden = !inApp;
  $('nav-lib').hidden = !inApp || v === 'library';
}
function boot(msg, retry) {
  show('boot');
  $('v-boot').innerHTML = `<div class="card" style="max-width:480px;display:grid;gap:12px"><p style="margin:0">${esc(msg)}</p>${retry ? '<button class="pri" id="boot-retry">Try again</button>' : ''}</div>`;
  if (retry) $('boot-retry').onclick = start;
}

/* ---------- dialogs (alert/confirm/prompt are blocked in the frame) ---------- */
const dlg = $('dlg');
function modal(title, bodyHtml, actions, onOpen) {
  return new Promise(res => {
    $('dlg-body').innerHTML = `<div class="dh"><h3>${esc(title)}</h3><button class="bare" data-v="" aria-label="Close">✕</button></div>
      <div class="db">${bodyHtml}</div>
      <div class="df">${actions.map((a, i) => `<button class="${a.cls || ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>`;
    const done = v => { dlg.close(); res(v); };
    $('dlg-body').querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
      const a = actions[+b.dataset.i];
      const v = a.value === undefined ? a.label : (typeof a.value === 'function' ? a.value() : a.value);
      if (v === false && a.keepOpen) return; done(v);
    });
    $('dlg-body').querySelector('[data-v]').onclick = () => done(null);
    dlg.onclose = () => res(null);
    dlg.showModal();
    onOpen?.($('dlg-body'));
  });
}
const confirmBox = (title, text, yes = 'Delete', cls = 'pri') => modal(title, `<p style="margin:0">${esc(text)}</p>`, [{ label: 'Cancel', value: false }, { label: yes, value: true, cls }]);
async function ask(title, label, value = '') {
  return modal(title, `<label class="small mute" for="ask-in">${esc(label)}</label><input id="ask-in" value="${esc(value)}">`,
    [{ label: 'Cancel', value: null }, { label: 'Save', cls: 'pri', value: () => $('ask-in').value.trim() || null }],
    b => { const i = b.querySelector('#ask-in'); i.focus(); i.select(); i.onkeydown = e => { if (e.key === 'Enter') b.querySelector('.df .pri').click(); }; });
}
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200); }
function flash(msg) { if (S.view === 'play') toast(msg); else modal('Note', `<p style="margin:0">${esc(msg)}</p>`, [{ label: 'OK', cls: 'pri' }]); }

/* ---------- start-up: storage, then password gate ---------- */
async function start() {
  boot('Connecting to your private storage…');
  const caps = await initCaps();
  if (!caps.ok) {
    if (caps.why === 'login') return lockScreen(false, true);
    if (caps.why === 'not-configured') return boot('This deployment is not finished being set up. Missing on the server: ' + caps.missing.join(', ') + '. The README in the project explains each one.', true);
    if (caps.why === 'no-server') return boot('The server did not answer. Check your connection and try again.', true);
    return boot(caps.why === 'timeout' ? 'Storage is taking too long to answer. Check your connection.' :
      'This page needs you signed in to claude.ai with access to the artifact, so your games and saves can be stored.', true);
  }
  S.repo = new Repo(caps); S.server = !!caps.server;
  try { S.profile = await S.repo.getProfile(); } catch (e) { return boot('Could not read your profile: ' + (e.message || e.code), true); }
  if (S.profile === undefined) return boot('Storage is not answering yet. Try again in a moment.', true);
  S.profile = S.profile || {};
  S.prefs = { ...S.prefs, ...(S.profile.prefs || {}) };
  input.setBindings(S.profile.bindings);
  if (S.server) return enter(); // self-hosted: the server has already checked the password
  const auth = S.profile.auth;
  let unlocked = false;
  try { unlocked = !!auth && sessionStorage.getItem('bla-unlock-' + S.repo.uid) === auth.hash.slice(0, 16); } catch {}
  if (unlocked) return enter();
  lockScreen(!auth);
}

function lockScreen(setup, server) {
  show('lock');
  $('lock-title').textContent = setup ? 'Set a password' : 'Unlock';
  $('lock-sub').textContent = setup ? 'Choose a password for this library. You will enter it each time you open the page in a new tab.' : 'Enter your password to open your library.';
  $('pw2').hidden = !setup; $('lock-btn').textContent = setup ? 'Save password' : 'Unlock';
  $('pw1').value = ''; $('pw2').value = ''; $('lock-err').textContent = '';
  $('pw1').autocomplete = setup ? 'new-password' : 'current-password';
  setTimeout(() => $('pw1').focus(), 50);
  $('lock-form').onsubmit = async e => {
    e.preventDefault();
    const pw = $('pw1').value;
    $('lock-btn').disabled = true;
    try {
      if (server) {
        await (await import('./backend-vercel.js')).login(pw);
        return start();
      }
      if (setup) {
        if (pw.length < 6) throw new Error('Use at least 6 characters.');
        if (pw !== $('pw2').value) throw new Error('The two passwords do not match.');
        S.profile.auth = await hashPassword(pw);
        await S.repo.saveProfile(S.profile);
      } else {
        const a = S.profile.auth, h = await hashPassword(pw, a.salt, a.iter);
        if (h.hash !== a.hash) throw new Error('That password is not right.');
      }
      try { sessionStorage.setItem('bla-unlock-' + S.repo.uid, S.profile.auth.hash.slice(0, 16)); } catch {}
      enter();
    } catch (err) { $('lock-err').textContent = err.message || 'Something went wrong.'; }
    finally { $('lock-btn').disabled = false; }
  };
}

let watching = false;
function enter() {
  if (!watching) {
    watching = true;
    const fail = e => flash('Live sync stopped (' + (e?.code || 'error') + '). Reload the page to reconnect.');
    S.repo.watch('games', d => { S.games = d; render(); }, fail);
    S.repo.watch('saves', d => { S.saves = d; render(); }, fail);
    S.repo.watch('states', d => { S.states = d; render(); }, fail);
  }
  const want = S.restore; S.restore = null;
  if (want?.sel) { S.sel = want.sel; show('launch'); } else show('library');
  render();
}
function render() {
  if (S.view === 'library') renderLibrary();
  if (S.view === 'launch') renderLaunch();
}

/* ---------- profile writes (debounced) ---------- */
let profT;
function saveProfileSoon() {
  clearTimeout(profT);
  profT = setTimeout(() => { S.profile.prefs = S.prefs; S.profile.bindings = input.bind; S.repo.saveProfile(S.profile).catch(e => flash('Settings were not saved: ' + (e.message || e.code))); }, 800);
}

/* ---------- library ---------- */
function cartHtml(g, tag = 'button') {
  const plat = { gba: 'GBA', gbc: 'GBC', gb: 'GB' }[g.platform] || 'ROM';
  const saves = S.saves.filter(s => s.gameId === g.id).length;
  return `<${tag} class="cart" ${tag === 'button' ? `data-g="${esc(g.id)}"` : ''} aria-label="${esc(g.name)}">
    <div class="label" style="--h:${196 + hue(g.name) % 28}">
      <div><span class="tag">${plat}</span></div>
      <b>${esc(g.name)}</b>
      <span>${saves ? saves + (saves > 1 ? ' save files' : ' save file') : 'No saves yet'}${g.lastPlayed ? ' · played ' + esc(when(g.lastPlayed)) : ''}</span>
    </div></${tag}>`;
}
function renderLibrary() {
  const q = $('lib-search').value.trim().toLowerCase();
  const list = S.games.filter(g => !q || g.name.toLowerCase().includes(q))
    .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || a.name.localeCompare(b.name));
  $('lib-export').hidden = !S.repo.downloads || !S.games.length;
  $('lib-count').textContent = S.games.length ? `${S.games.length} game${S.games.length > 1 ? 's' : ''} · ${S.saves.length} save file${S.saves.length === 1 ? '' : 's'}` : 'Your library is empty.';
  $('shelf').innerHTML = list.length ? list.map(g => cartHtml(g)).join('') :
    `<div class="empty card"><h3 style="font-size:26px;margin-bottom:8px">${S.games.length ? 'No match' : 'Add your first game'}</h3><p class="mute" style="margin:0">${S.games.length ? 'Try another search.' : 'Upload a ROM you own. It is stored in your private space, compressed, and only you can open it.'}</p></div>`;
}
$('shelf').onclick = e => { const c = e.target.closest('[data-g]'); if (c) openGame(c.dataset.g); };
$('lib-search').oninput = renderLibrary;
$('rom-pick').onclick = () => $('rom-input').click();
$('rom-input').onchange = e => { addRoms([...e.target.files]); e.target.value = ''; };
const drop = $('drop');
for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', e => addRoms([...e.dataTransfer.files]));
// dropping anywhere on the library works too
document.addEventListener('dragover', e => { if (S.view === 'library') e.preventDefault(); });
document.addEventListener('drop', e => { if (S.view === 'library' && !drop.contains(e.target)) { e.preventDefault(); addRoms([...e.dataTransfer.files]); } });

const step = (t, p) => { $('up-txt').textContent = t; $('up-bar').style.width = Math.round(p * 100) + '%'; };

/* ---------- whole-library export and import (a zip of ROMs, saves, states and a manifest) ---------- */
const LIB = 'blupixel-library';
let libBusy = false;
async function exportLibrary() {
  if (libBusy) return; libBusy = true;
  const prog = $('up-prog'); prog.hidden = false;
  try {
    const total = S.games.length + S.saves.filter(s => s.blob).length + S.states.filter(s => s.blob).length + 1;
    let done = 0;
    const man = { format: LIB, version: 1, app: 'BluPixel Advance', exportedAt: new Date().toISOString(), games: [], saves: [], states: [] };
    const strip = ({ id, rom, blob, ...rest }) => rest;
    async function* entries() {
      for (const g of S.games) {
        step(`Packing ${g.name}…`, done / total);
        const path = `games/${g.id}.${g.ext || 'gba'}`;
        man.games.push({ id: g.id, ...strip(g), path });
        yield { name: path, data: await S.repo.getBlob(g.rom, { cacheKey: 'rom:' + g.id }) };
      }
      for (const [col, dir, ext] of [['saves', 'saves', 'sav'], ['states', 'states', 'ss']]) for (const s of S[col]) {
        const path = s.blob ? `${dir}/${s.id}.${ext}` : null;
        man[col].push({ id: s.id, ...strip(s), path });
        if (path) { step(`Packing ${s.name}…`, done / total); yield { name: path, data: await S.repo.getBlob(s.blob) }; }
      }
      yield { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(man, null, 1)) };
    }
    const blob = await zipFiles(entries(), { deflate: true, onProgress: () => { done++; } });
    step(`Library packed (${kb(blob.size)}). Confirm the download if your browser asks.`, 1);
    await S.repo.downloads.save({ filename: 'blupixel-library.zip', data: blob });
  } catch (e) { if (e.code !== 'declined') flash('Export did not finish: ' + (e.message || e.code)); }
  finally { libBusy = false; setTimeout(() => { prog.hidden = true; }, 4000); }
}
async function importLibrary(bytes) {
  const z = openZip(bytes), raw = z && await z.read('manifest.json');
  let man; try { man = JSON.parse(new TextDecoder().decode(raw)); } catch {}
  if (man?.format !== LIB) throw new Error('This zip is not a BluPixel library export.');
  const okId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
  const prog = $('up-prog'); prog.hidden = false;
  const all = [...man.games, ...man.saves, ...man.states].length || 1; let n = 0;
  const count = { games: 0, saves: 0, states: 0, skipped: 0 }, gameIds = new Map();
  for (const { id, path, ...g } of man.games || []) {
    n++;
    const have = S.games.find(x => x.id === id || (g.sha1 && x.sha1 === g.sha1));
    if (have) { gameIds.set(id, have.id); count.skipped++; continue; }
    const data = okId(id) && path && await z.read(path);
    if (!data) { count.skipped++; continue; }
    const rom = await S.repo.putBlob(data, { compress: true, onProgress: p => step(`Importing ${g.name}…`, (n - 1 + p) / all) });
    await S.repo.put('games', id, { ...g, rom });
    gameIds.set(id, id); count.games++;
  }
  for (const col of ['saves', 'states']) for (const { id, path, ...s } of man[col] || []) {
    n++; step(`Importing ${s.name}…`, n / all);
    const gameId = gameIds.get(s.gameId);
    if (!okId(id) || !gameId || S[col].some(x => x.id === id)) { count.skipped++; continue; }
    const data = path ? await z.read(path) : null;
    const blob = data ? await S.repo.putBlob(data, { compress: col === 'states' }) : null;
    await S.repo.put(col, id, { ...s, gameId, blob });
    count[col]++;
  }
  step('Import finished.', 1);
  flash(`Imported ${count.games} game${count.games === 1 ? '' : 's'}, ${count.saves} save file${count.saves === 1 ? '' : 's'} and ${count.states} save state${count.states === 1 ? '' : 's'}.${count.skipped ? ` ${count.skipped} item${count.skipped === 1 ? ' was' : 's were'} already here or could not be read, and ${count.skipped === 1 ? 'was' : 'were'} skipped.` : ''}`);
}
$('lib-export').onclick = exportLibrary;
$('lib-import').onclick = () => $('lib-input').click();
$('lib-input').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f || libBusy) return;
  libBusy = true;
  try { step(`Reading ${f.name}…`, 0); $('up-prog').hidden = false; await importLibrary(new Uint8Array(await f.arrayBuffer())); }
  catch (err) { flash('Import failed: ' + (err.message || err.code)); }
  finally { libBusy = false; setTimeout(() => { $('up-prog').hidden = true; }, 1500); }
};

async function addRoms(files) {
  if (!S.repo.canStore) return flash('File uploads are not available in this view. Open the artifact as its owner or an editor.');
  const prog = $('up-prog'); prog.hidden = false;
  for (const f of files) {
    try {
      step(`Reading ${f.name}…`, 0);
      let bytes = new Uint8Array(await f.arrayBuffer()), name = f.name;
      if (/\.zip$/i.test(name) && openZip(bytes)?.names.includes('manifest.json')) { await importLibrary(bytes); continue; }
      if (/\.zip$/i.test(name)) {
        const inner = await unzipFirst(bytes, n => /\.(gba|gbc|gb)$/i.test(n));
        if (!inner) throw new Error('No .gba, .gbc or .gb file inside this zip.');
        bytes = inner.data; name = inner.name.split('/').pop();
      }
      if (!/\.(gba|gbc|gb)$/i.test(name)) throw new Error('Not a Game Boy ROM file.');
      const info = inspectRom(bytes, name);
      const hash = await sha1(bytes);
      const dup = S.games.find(g => g.sha1 === hash);
      if (dup) { flash(`${dup.name} is already in your library.`); continue; }
      step(`Compressing and uploading ${info.display}…`, 0.05);
      const id = S.repo.cols.games.doc().id;
      const rom = await S.repo.putBlob(bytes, { compress: true, onProgress: p => step(`Uploading ${info.display}…`, 0.1 + p * 0.85) });
      S.repo.cache('rom:' + id, rom, bytes);
      await S.repo.put('games', id, {
        name: info.display, file: name, ext: info.ext === 'zip' ? 'gba' : info.ext, platform: info.platform,
        title: info.title, code: info.code, saveType: info.saveType, size: bytes.length, sha1: hash,
        rom, cheats: [], addedAt: Date.now(), lastPlayed: 0, lastSaveId: null,
      });
      step(`${info.display} added.`, 1);
    } catch (e) {
      flash(`${f.name}: ${e.message || e.code || 'upload failed'}${e.code === 'unsupported_type' ? '' : ''}`);
    }
  }
  setTimeout(() => { prog.hidden = true; }, 1500);
}

/* ---------- launcher: game → save → start point → cheats ---------- */
const game = () => S.games.find(g => g.id === S.sel);
function openGame(id) {
  S.sel = id; const g = game();
  const saves = savesOf(id);
  S.pick = { save: g?.lastSaveId && saves.some(s => s.id === g.lastSaveId) ? g.lastSaveId : (saves[0]?.id || 'new'), newName: '', state: 'boot' };
  show('launch'); renderLaunch(); scrollTo(0, 0);
}
const savesOf = id => S.saves.filter(s => s.gameId === id).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
const statesOf = (id, saveId) => S.states.filter(s => s.gameId === id && (s.saveId === saveId || !s.saveId)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

function renderLaunch() {
  const g = game();
  if (!g) { show('library'); return renderLibrary(); }
  $('l-cart').innerHTML = cartHtml(g, 'div');
  $('l-meta').innerHTML = [
    ['File', g.file], ['Header', [g.title, g.code].filter(Boolean).join(' · ') || '—'], ['Size', kb(g.size)],
    ['Save hardware', g.saveType === 'none' ? 'None detected' : saveTypeLabel(g.saveType)], ['Added', when(g.addedAt)], ['Last played', when(g.lastPlayed)],
  ].map(([k, v]) => `<div><span class="mute">${k}</span><span style="text-align:end;overflow-wrap:anywhere">${esc(v)}</span></div>`).join('');

  const saves = savesOf(g.id);
  if (S.pick.save !== 'new' && !saves.some(s => s.id === S.pick.save)) S.pick.save = saves[0]?.id || 'new';
  const dl = !!S.repo.downloads;
  $('l-saves').innerHTML = saves.map(s => `
    <label class="opt"><input type="radio" name="sv" value="${esc(s.id)}" ${S.pick.save === s.id ? 'checked' : ''}>
      <span><span class="nm">${esc(s.name)}</span><br><span class="sub">${s.blob ? kb(s.size) + ' · updated ' + esc(when(s.updatedAt)) : 'Empty until the game first saves'}${s.source ? ' · ' + esc(s.source) : ''}</span></span>
      <span class="tools"><button type="button" data-act="ren-save" data-id="${esc(s.id)}">Rename</button>${dl && s.blob ? `<button type="button" data-act="dl-save" data-id="${esc(s.id)}">Download</button>` : ''}<button type="button" data-act="del-save" data-id="${esc(s.id)}" aria-label="Delete ${esc(s.name)}">Delete</button></span>
    </label>`).join('') + `
    <label class="opt"><input type="radio" name="sv" value="new" ${S.pick.save === 'new' ? 'checked' : ''}>
      <span><span class="nm">New save file</span><br><span class="sub">Start the game with a blank cartridge save</span></span><span></span></label>
    <div id="new-name-row" ${S.pick.save === 'new' ? '' : 'hidden'} style="margin:-2px 0 10px"><input id="new-name" placeholder="Name it, for example Main run" aria-label="New save file name" value="${esc(S.pick.newName)}"></div>`;

  const states = S.pick.save === 'new' ? statesOf(g.id, '__none__') : statesOf(g.id, S.pick.save);
  if (S.pick.state !== 'boot' && !states.some(s => s.id === S.pick.state)) S.pick.state = 'boot';
  $('l-states').innerHTML = `
    <label class="opt"><input type="radio" name="st" value="boot" ${S.pick.state === 'boot' ? 'checked' : ''}>
      <span><span class="nm">Power on</span><br><span class="sub">Boot the game normally and use the in-game save</span></span><span></span></label>` +
    states.map(s => `
    <label class="opt"><input type="radio" name="st" value="${esc(s.id)}" ${S.pick.state === s.id ? 'checked' : ''}>
      <span><span class="nm">${esc(s.name)}</span><br><span class="sub">${s.kind === 'exit' ? 'Where you left off' : 'Save state'} · ${esc(when(s.createdAt))}${s.saveId ? '' : ' · imported'}</span></span>
      <span class="tools">${s.kind === 'exit' ? '' : `<button type="button" data-act="ren-state" data-id="${esc(s.id)}">Rename</button>`}<button type="button" data-act="del-state" data-id="${esc(s.id)}" aria-label="Delete ${esc(s.name)}">Delete</button></span>
    </label>`).join('') +
    (states.length ? '' : `<p class="mute small" style="margin:4px 0 0">Save states you make while playing this save file show up here, so you can resume mid-level.</p>`);

  const cheats = g.cheats || [];
  $('l-cheats').innerHTML = cheats.length ? cheats.map(c => `
    <label class="opt"><input type="checkbox" data-ch="${esc(c.id)}" ${c.on ? 'checked' : ''}>
      <span><span class="nm">${esc(c.name)}</span><br><code class="cheat">${esc(c.code)}</code></span>
      <span class="tools"><button type="button" data-act="del-cheat" data-id="${esc(c.id)}" aria-label="Delete ${esc(c.name)}">Delete</button></span>
    </label>`).join('') : `<p class="mute small" style="margin:0 0 6px">No cheats for this game yet.</p>`;

  const sv = S.pick.save === 'new' ? 'New save file' : saves.find(s => s.id === S.pick.save)?.name;
  const st = S.pick.state === 'boot' ? 'power on' : 'state “' + (states.find(s => s.id === S.pick.state)?.name || '') + '”';
  const on = cheats.filter(c => c.on).length;
  $('l-summary').innerHTML = `<b>${esc(sv)}</b> · ${esc(st)} · ${on ? on + ' cheat' + (on > 1 ? 's' : '') + ' on' : 'no cheats'}`;
}
$('v-launch').addEventListener('change', e => {
  const t = e.target;
  if (t.name === 'sv') { S.pick.save = t.value; S.pick.state = 'boot'; renderLaunch(); if (t.value === 'new') $('new-name')?.focus(); }
  else if (t.name === 'st') { S.pick.state = t.value; renderLaunch(); }
  else if (t.dataset.ch) {
    const g = game(); const cheats = (g.cheats || []).map(c => c.id === t.dataset.ch ? { ...c, on: t.checked } : c);
    S.repo.patch('games', g.id, { cheats }).catch(err => flash('Could not save: ' + (err.message || err.code)));
  }
});
$('v-launch').addEventListener('input', e => { if (e.target.id === 'new-name') S.pick.newName = e.target.value; });
$('v-launch').addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  e.preventDefault();
  const id = b.dataset.id, g = game();
  const act = b.dataset.act;
  try {
    if (act === 'ren-save' || act === 'ren-state') {
      const col = act === 'ren-save' ? 'saves' : 'states', row = S[col].find(x => x.id === id);
      const n = await ask('Rename', 'Name', row?.name); if (n) await S.repo.patch(col, id, { name: n });
    } else if (act === 'del-save') {
      const s = S.saves.find(x => x.id === id);
      const st = S.states.filter(x => x.saveId === id);
      if (!await confirmBox('Delete save file?', `“${s.name}” and its ${st.length} save state${st.length === 1 ? '' : 's'} will be removed for good.`)) return;
      for (const x of st) { await S.repo.dropBlob(x.blob); await S.repo.remove('states', x.id); }
      await S.repo.dropBlob(s.blob); await S.repo.remove('saves', id);
    } else if (act === 'del-state') {
      const s = S.states.find(x => x.id === id);
      if (!await confirmBox('Delete save state?', `“${s.name}” will be removed for good.`)) return;
      await S.repo.dropBlob(s.blob); await S.repo.remove('states', id);
    } else if (act === 'dl-save') {
      const s = S.saves.find(x => x.id === id);
      const bytes = await S.repo.getBlob(s.blob);
      const safe = (g.name + ' - ' + s.name).replace(/[\\/:*?"<>|]+/g, '').slice(0, 120);
      try { await S.repo.downloads.save(S.repo.downloads.direct ? { filename: safe + '.sav', data: new Blob([bytes]) } : { filename: safe + '.zip', data: await zipFiles([{ name: safe + '.sav', data: bytes }]) }); }
      catch (err) { if (err.code !== 'declined') flash('Download did not go through (' + (err.code || err.message) + ').'); }
    } else if (act === 'del-cheat') {
      await S.repo.patch('games', g.id, { cheats: (g.cheats || []).filter(c => c.id !== id) });
    }
  } catch (err) { flash(err.message || err.code || 'That did not work.'); }
});
$('cheat-form').onsubmit = async e => {
  e.preventDefault();
  const g = game();
  const code = $('ch-code').value.split('\n').map(l => l.trim().toUpperCase().replace(/[^0-9A-F: ]/g, '').replace(/\s+/g, ' ')).filter(Boolean).join('\n');
  if (!code) return flash('Enter at least one code line.');
  const c = { id: Math.random().toString(36).slice(2, 10), name: $('ch-name').value.trim(), type: $('ch-type').value, code, on: true };
  await S.repo.patch('games', g.id, { cheats: [...(g.cheats || []), c] });
  $('cheat-form').reset();
};
$('back-lib').onclick = () => { show('library'); renderLibrary(); };
$('l-rename').onclick = async () => { const g = game(); const n = await ask('Rename game', 'Name in your library', g.name); if (n) S.repo.patch('games', g.id, { name: n }); };
$('l-delete').onclick = async () => {
  const g = game(); const sv = S.saves.filter(s => s.gameId === g.id), st = S.states.filter(s => s.gameId === g.id);
  if (!await confirmBox('Delete game?', `${g.name}, its ${sv.length} save file${sv.length === 1 ? '' : 's'} and ${st.length} save state${st.length === 1 ? '' : 's'} will be removed for good.`)) return;
  for (const x of st) { await S.repo.dropBlob(x.blob); await S.repo.remove('states', x.id); }
  for (const x of sv) { await S.repo.dropBlob(x.blob); await S.repo.remove('saves', x.id); }
  await S.repo.dropBlob(g.rom, 'rom:' + g.id); await S.repo.remove('games', g.id);
  show('library'); renderLibrary();
};

/* ---------- import + convert saves from other emulators ---------- */
$('l-import').onclick = () => $('save-input').click();
$('save-input').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const g = game();
  try {
    let bytes = new Uint8Array(await f.arrayBuffer()), name = f.name;
    if (/\.zip$/i.test(name)) {
      const inner = await unzipFirst(bytes, n => !/\.(gba|gbc|gb)$/i.test(n));
      if (!inner) throw new Error('No save file inside this zip.');
      bytes = inner.data; name = inner.name.split('/').pop();
    }
    const det = detectSave(bytes, name);
    const base = name.replace(/\.[^.]+$/, '');
    const saves = savesOf(g.id);
    if (det.kind === 'state') {
      const r = await modal('Import save state', `
        <div class="note">Detected: <b>${esc(det.format)}</b>, ${kb(bytes.length)}. States only load in mGBA-based emulators (mGBA, Delta, RetroArch's mGBA core).</div>
        <label class="small mute" for="im-name">Name</label><input id="im-name" value="${esc(base)}">
        <label class="small mute" for="im-to">Attach to save file</label>
        <select id="im-to"><option value="">Not tied to a save file</option>${saves.map(s => `<option value="${esc(s.id)}" ${s.id === S.pick.save ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`,
        [{ label: 'Cancel', value: null }, { label: 'Import state', cls: 'pri', value: () => ({ name: $('im-name').value.trim() || base, to: $('im-to').value || null }) }]);
      if (!r) return;
      const blob = await S.repo.putBlob(bytes, { compress: true });
      const id = await S.repo.put('states', null, { gameId: g.id, saveId: r.to, name: r.name, blob, size: bytes.length, createdAt: Date.now(), source: det.format });
      if (r.to) S.pick.save = r.to;
      S.pick.state = id; renderLaunch();
      return;
    }
    const preview = swap => normalizeSave(det.data, g.saveType, { swapEeprom: swap });
    let norm = preview(false);
    const body = () => `
      <div class="note">Detected <b>${esc(det.format)}</b> · ${kb(bytes.length)} file → ${kb(det.data.length)} of save data.<br>
      This cartridge uses <b>${esc(g.saveType === 'none' ? 'no save chip (as far as the ROM shows)' : saveTypeLabel(g.saveType))}</b>; the converted save is <b id="im-size">${norm.data.length.toLocaleString()} bytes</b>.</div>
      <ul id="im-notes" class="small" style="margin:0;padding-inline-start:20px">${norm.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>
      ${g.saveType === 'eeprom' ? `<label class="row small"><input type="checkbox" id="im-swap" style="width:20px;min-height:0"> Reverse EEPROM byte order (only if the game reports a corrupt save)</label>` : ''}
      <label class="small mute" for="im-name">Name</label><input id="im-name" value="${esc(base)}">
      <label class="small mute" for="im-to">Put it in</label>
      <select id="im-to"><option value="">A new save file</option>${saves.map(s => `<option value="${esc(s.id)}">Replace “${esc(s.name)}”</option>`).join('')}</select>`;
    const r = await modal('Import save file', body(),
      [{ label: 'Cancel', value: null }, { label: 'Convert and attach', cls: 'pri', value: () => ({ name: $('im-name').value.trim() || base, to: $('im-to').value, swap: !!$('im-swap')?.checked }) }],
      b => { const sw = b.querySelector('#im-swap'); if (sw) sw.onchange = () => { norm = preview(sw.checked); b.querySelector('#im-notes').innerHTML = norm.notes.map(n => `<li>${esc(n)}</li>`).join(''); }; });
    if (!r) return;
    norm = preview(r.swap);
    const blob = await S.repo.putBlob(norm.data);
    const hash = await sha1(norm.data), now = Date.now();
    if (r.to) {
      const old = saves.find(s => s.id === r.to);
      await S.repo.patch('saves', r.to, { blob, size: norm.data.length, hash, updatedAt: now, source: 'Imported: ' + det.format });
      await S.repo.dropBlob(old?.blob);
      S.pick.save = r.to;
    } else {
      S.pick.save = await S.repo.put('saves', null, { gameId: g.id, name: r.name, blob, size: norm.data.length, hash, createdAt: now, updatedAt: now, source: 'Imported: ' + det.format });
    }
    S.pick.state = 'boot'; renderLaunch();
  } catch (err) { flash('Import failed: ' + (err.message || err.code)); }
};

/* ---------- player ---------- */
const canvas = $('canvas'), stage = $('stage'), screen = $('screen');
const emu = new Emu(canvas);
const leaveTheater = () => { if (stage.classList.contains('theater') && !dlg.open) { stage.classList.remove('theater'); $('p-full').classList.remove('on'); layout(); } };
const input = new Input({
  onEscape: leaveTheater,
  onButton: (b, down) => { emu.button(b, down); if (down) emu.resumeAudio(); },
  onHotkey: (h, down) => {
    if (h === 'fast') { emu.fast(down ? S.prefs.ff : 1); $('p-ff').classList.toggle('on', down); $('p-ff').textContent = 'Fast ×' + (down ? S.prefs.ff : 1); return; }
    if (!down) return;
    if (h === 'save') saveState(); else if (h === 'load') loadLatestState(); else if (h === 'pause') togglePause(); else if (h === 'full') toggleFull();
  },
});
input.setSurface(stage);

function loading(txt, p) { $('p-load').hidden = txt === null; if (txt !== null) { $('p-load-txt').textContent = txt; $('p-load-bar').style.width = Math.round((p || 0) * 100) + '%'; } }

$('l-play').onclick = play;
async function play() {
  const g = game(); if (!g) return;
  const pick = { ...S.pick };
  show('play'); applyPrefs(); loading('Starting the mGBA core…', 0);
  emu.resumeAudio();
  try {
    await emu.init(p => loading('Starting the mGBA core…', p * 0.3));
    emu.resumeAudio();
    const rom = await S.repo.getBlob(g.rom, { cacheKey: 'rom:' + g.id, onProgress: p => loading('Loading ' + g.name + '…', 0.3 + p * 0.5) });
    let saveId = pick.save, saveBytes = null, stateBytes = null;
    if (saveId === 'new') {
      const n = pick.newName.trim() || 'Save ' + (savesOf(g.id).length + 1);
      saveId = await S.repo.put('saves', null, { gameId: g.id, name: n, blob: null, size: 0, hash: null, createdAt: Date.now(), updatedAt: Date.now(), source: 'mGBA' });
    } else {
      const s = S.saves.find(x => x.id === saveId);
      if (s?.blob) saveBytes = await S.repo.getBlob(s.blob);
    }
    if (pick.state !== 'boot') {
      const st = S.states.find(x => x.id === pick.state);
      if (st?.blob) { loading('Loading save state…', 0.9); stateBytes = await S.repo.getBlob(st.blob); }
    }
    const cheats = (g.cheats || []).filter(c => c.on);
    const cheatsText = cheats.map(c => `# ${c.name.replace(/\n/g, ' ')}\n${c.type ? c.type + '\n' : ''}${c.code}\n`).join('\n');
    emu.load({ id: g.id, ext: g.ext || 'gba', rom, save: saveBytes, state: null, cheatsText });
    emu.resumeAudio();
    S.session = { gameId: g.id, saveId, hash: saveBytes ? await sha1(saveBytes) : null, syncing: false, again: false, last: 0 };
    if (stateBytes && !emu.loadStateBytes(stateBytes)) toast('That save state could not be loaded; booted normally.');
    emu.callbacks({ saveDataUpdatedCallback: () => markDirty(), coreCrashedCallback: () => toast('The core stopped. Reset or exit to library.') });
    emu.volume(S.prefs.vol);
    input.active = true;
    S.session.poll = setInterval(() => syncSave(), 15000);
    S.repo.patch('games', g.id, { lastPlayed: Date.now(), lastSaveId: saveId }).catch(() => {});
    S.pick.save = saveId;
    loading(null); layout(); canvas.focus();
    setSync(cheats.length ? `${cheats.length} cheat${cheats.length > 1 ? 's' : ''} on · saves sync automatically` : 'Saves sync to your storage automatically');
    $('p-pause').textContent = 'Pause';
  } catch (e) {
    loading(null); exitPlay(true);
    flash('Could not start the game: ' + (e.message || e.code || e));
  }
}
function setSync(t) { $('p-sync').textContent = t; }

let dirtyT;
function markDirty() { clearTimeout(dirtyT); dirtyT = setTimeout(() => syncSave(), 2500); }
async function syncSave() {
  const ses = S.session; if (!ses) return;
  if (ses.syncing) { ses.again = true; return; }
  const bytes = emu.readSave(); if (!bytes || !bytes.length) return;
  const h = await sha1(bytes); if (h === ses.hash) return;
  ses.syncing = true; setSync('Saving to cloud…');
  try {
    const row = S.saves.find(s => s.id === ses.saveId);
    const old = row?.blob;
    const blob = await S.repo.putBlob(bytes);
    await S.repo.patch('saves', ses.saveId, { blob, size: bytes.length, hash: h, updatedAt: Date.now() });
    ses.hash = h;
    if (old) S.repo.dropBlob(old);
    setSync('Game saved to cloud · ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  } catch (e) { setSync('Cloud save failed, will retry (' + (e.code || e.message) + ')'); }
  finally { ses.syncing = false; if (ses.again) { ses.again = false; syncSave(); } }
}
async function saveState() {
  const ses = S.session; if (!ses) return;
  const bytes = emu.saveStateBytes(); if (!bytes) return toast('Save state failed.');
  toast('Saving state…');
  try {
    const blob = await S.repo.putBlob(bytes, { compress: true });
    await S.repo.put('states', null, { gameId: ses.gameId, saveId: ses.saveId, name: 'State · ' + when(Date.now()), blob, size: bytes.length, createdAt: Date.now() });
    toast('State saved');
  } catch (e) { toast('Could not store state: ' + (e.code || e.message)); }
}
async function loadLatestState() {
  const ses = S.session; if (!ses) return;
  const st = statesOf(ses.gameId, ses.saveId)[0];
  if (!st) return toast('No save states for this save file yet.');
  try { const b = await S.repo.getBlob(st.blob); toast(emu.loadStateBytes(b) ? 'Loaded “' + st.name + '”' : 'State did not load.'); }
  catch (e) { toast('Could not load state: ' + (e.code || e.message)); }
}
function togglePause() {
  if (!emu.running) return;
  emu.paused ? emu.resume() : emu.pause();
  $('p-pause').textContent = emu.paused ? 'Resume' : 'Pause';
  $('p-pause').classList.toggle('on', emu.paused);
  toast(emu.paused ? 'Paused' : 'Resumed');
}
async function exitPlay(silent) {
  input.active = false; input.releaseAll();
  if (S.session) { clearInterval(S.session.poll); clearTimeout(dirtyT); if (!silent) { setSync('Saving…'); await syncSave(); } }
  emu.quit(); S.session = null;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  stage.classList.remove('theater'); vplay.classList.remove('menu');
  show('launch'); renderLaunch();
}

// The "Last exit state": one per game, replaced every time you leave that game.
const EXIT_NAME = 'Last exit state';
let exitBusy = Promise.resolve(), exitAt = 0;
function storeExitState(bytes, ses = S.session) {
  if (!ses || !bytes) return Promise.resolve();
  exitAt = Date.now();
  return exitBusy = exitBusy.catch(() => {}).then(async () => {
    const old = S.states.filter(s => s.gameId === ses.gameId && s.kind === 'exit');
    const blob = await S.repo.putBlob(bytes, { compress: true });
    await S.repo.put('states', old[0]?.id || null, { gameId: ses.gameId, saveId: ses.saveId, name: EXIT_NAME, kind: 'exit', blob, size: bytes.length, createdAt: Date.now() });
    for (const o of old) { await S.repo.dropBlob(o.blob); if (o !== old[0]) await S.repo.remove('states', o.id); }
  });
}
let leaving = false;
async function leaveGame() { // resolves true once the game has been left, false if the person stays
  if (!S.session) return true;
  if (leaving) return false;
  leaving = true;
  try {
    const wasPaused = emu.paused;
    emu.pause(); input.active = false; input.releaseAll();
    const bytes = emu.saveStateBytes(); // taken before asking, so nothing is lost either way
    const ok = await confirmBox('Leave this game?', 'Where you are right now will be kept as the Last exit state, so you can pick up from this exact spot next time.', 'Leave game');
    if (!ok) { if (!wasPaused) emu.resume(); input.active = true; canvas.focus(); return false; }
    setSync('Saving last exit state…');
    let failed = null;
    try { await storeExitState(bytes); } catch (e) { failed = e; }
    await exitPlay(false);
    if (failed) flash('The game was saved, but the Last exit state could not be stored (' + (failed.code || failed.message) + ').');
    return true;
  } finally { leaving = false; }
}
$('p-exit').onclick = leaveGame;
$('p-pause').onclick = togglePause;
$('p-reset').onclick = async () => { if (await confirmBox('Reset the game?', 'Unsaved in-game progress since your last save will be lost.', 'Reset')) emu.reset(); };
$('p-ss').onclick = saveState;
$('p-ls').onclick = loadLatestState;
$('p-ff').onclick = () => { const on = !$('p-ff').classList.contains('on'); emu.fast(on ? S.prefs.ff : 1); $('p-ff').classList.toggle('on', on); $('p-ff').textContent = 'Fast ×' + (on ? S.prefs.ff : 1); };
$('p-vol').oninput = e => { S.prefs.vol = +e.target.value; emu.volume(S.prefs.vol); saveProfileSoon(); };
$('p-scale').onchange = e => { S.prefs.scale = e.target.value; layout(); saveProfileSoon(); };
$('p-smooth').onclick = () => { S.prefs.smooth = !S.prefs.smooth; applyPrefs(); saveProfileSoon(); };
$('p-pad').onclick = () => { S.prefs.pad = !S.prefs.pad; applyPrefs(); saveProfileSoon(); };
$('p-full').onclick = toggleFull;
$('p-ctl').onclick = controlsDialog;
canvas.addEventListener('pointerdown', () => emu.resumeAudio());

/* ---------- console colours (each person's own, saved with their settings) ---------- */
const SKIN = { shell: '#2f55d4', btn: '#e6e8ee' };
const SHELLS = [['Cobalt', '#2f55d4'], ['Sky', '#3f8ff5'], ['Teal', '#139fb0'], ['Grape', '#6a4fd0'], ['Berry', '#cf3a72'], ['Ember', '#e0672b'], ['Graphite', '#3a4252'], ['Snow', '#e9edf3']];
const BTNS = [['Light grey', '#e6e8ee'], ['White', '#ffffff'], ['Charcoal', '#2a3142'], ['Navy', '#102a55'], ['Sun', '#f3c63f']];
const hex = v => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);
const dark = c => { const n = parseInt(c.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 150; };
const skin = () => ({ shell: hex(S.prefs.skin?.shell) || SKIN.shell, btn: hex(S.prefs.skin?.btn) || SKIN.btn });
function applySkin(el = vplay, k = skin()) {
  el.style.setProperty('--shell', k.shell); el.style.setProperty('--btn', k.btn);
  el.style.setProperty('--shell-ink', dark(k.shell) ? '#ffffff' : '#14233f');
  el.style.setProperty('--btn-ink', dark(k.btn) ? '#eef3ff' : '#394150');
}
function skinDialog() {
  const wasActive = input.active; input.active = false; input.releaseAll(); vplay.classList.remove('menu');
  const before = skin(); let cur = { ...before };
  const row = (key, list) => `<div class="sw" data-k="${key}">${list.map(([n, c]) => `<button type="button" style="--c:${c}" data-c="${c}" aria-label="${n}" title="${n}"></button>`).join('')}<input type="color" aria-label="Custom colour" value="${cur[key]}"></div>`;
  modal('Customize your console', `
    <div class="skin-prev" id="skin-prev"><i class="plus"></i><b></b><i></i></div>
    <div><div class="small mute" style="margin-bottom:6px">Shell</div>${row('shell', SHELLS)}</div>
    <div><div class="small mute" style="margin-bottom:6px">Buttons</div>${row('btn', BTNS)}</div>`,
    [{ label: 'Reset', value: 'reset' }, { label: 'Cancel', value: null }, { label: 'Save', cls: 'pri', value: 'save' }],
    b => {
      const paint = () => {
        applySkin(b.querySelector('#skin-prev'), cur);
        for (const r of b.querySelectorAll('.sw')) { for (const x of r.querySelectorAll('button')) x.setAttribute('aria-pressed', x.dataset.c === cur[r.dataset.k]); r.querySelector('input').value = cur[r.dataset.k]; }
      };
      for (const r of b.querySelectorAll('.sw')) {
        r.onclick = e => { const x = e.target.closest('[data-c]'); if (x) { cur[r.dataset.k] = x.dataset.c; paint(); } };
        r.querySelector('input').oninput = e => { cur[r.dataset.k] = hex(e.target.value) || cur[r.dataset.k]; paint(); };
      }
      paint();
    }).then(v => {
      if (v === 'save') S.prefs.skin = cur; else if (v === 'reset') S.prefs.skin = { ...SKIN };
      if (v) { applySkin(); saveProfileSoon(); }
      input.active = wasActive && S.view === 'play' && !!S.session;
    });
}
$('p-skin').onclick = skinDialog;

function applyPrefs() {
  applySkin();
  stage.classList.toggle('smooth', S.prefs.smooth);
  $('p-smooth').textContent = 'Pixels: ' + (S.prefs.smooth ? 'smooth' : 'sharp');
  $('p-scale').value = S.prefs.scale; $('p-vol').value = S.prefs.vol;
  $('pad').hidden = !S.prefs.pad; $('p-pad').classList.toggle('on', S.prefs.pad);
  layout();
}
// Phones and small tablets get the handheld shell: touch is the main pointer and the short side is small.
const coarse = matchMedia('(pointer: coarse)');
const isHandheld = () => coarse.matches && Math.min(innerWidth, innerHeight) <= 820;
const vplay = $('v-play');
function layout() {
  if (S.view !== 'play') return;
  const w = canvas.width || 240, h = canvas.height || 160;
  const hh = isHandheld();
  vplay.classList.toggle('handheld', hh);
  if (!hh) vplay.classList.remove('menu');
  if (hh) { // the screen takes the top of an upright shell, or the middle of a wide one
    const ratio = w / h; let sw, sh;
    if (innerHeight >= innerWidth) { sw = Math.min(innerWidth - 16, innerHeight * 0.47 * ratio); sh = sw / ratio; }
    else { sh = innerHeight - 14; sw = sh * ratio; const max = innerWidth - 2 * Math.max(136, innerHeight * 0.36); if (sw > max) { sw = max; sh = sw / ratio; } }
    screen.style.width = Math.round(sw) + 'px'; screen.style.height = Math.round(sh) + 'px';
    const side = (innerWidth - sw) / 2; // room beside the screen in landscape; the controls size to it
    vplay.style.setProperty('--side', Math.floor(side - 20) + 'px');
    vplay.style.setProperty('--lu', Math.floor(Math.min(48, (side - 24) / 3, innerHeight * 0.125)) + 'px');
    return;
  }
  const full = document.fullscreenElement === stage || stage.classList.contains('theater');
  const aw = (full ? innerWidth : stage.clientWidth) - (full ? 0 : 48);
  const ah = full ? innerHeight : Math.max(200, innerHeight - stage.getBoundingClientRect().top - 40);
  let s = S.prefs.scale === 'fit' || full ? Math.min(aw / w, ah / h) : Math.min(+S.prefs.scale, aw / w);
  if (!S.prefs.smooth && s >= 1) s = Math.floor(s) || 1;
  screen.style.width = Math.round(w * s) + 'px'; screen.style.height = Math.round(h * s) + 'px';
}
new ResizeObserver(layout).observe(stage);
addEventListener('resize', layout);
document.addEventListener('fullscreenchange', () => { $('p-full').classList.toggle('on', !!document.fullscreenElement); layout(); });
new MutationObserver(layout).observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });

async function toggleFull() {
  if (document.fullscreenElement) { await document.exitFullscreen().catch(() => {}); return; }
  if (stage.classList.contains('theater')) { stage.classList.remove('theater'); $('p-full').classList.remove('on'); layout(); return; }
  try { await stage.requestFullscreen({ navigationUI: 'hide' }); }
  catch { stage.classList.add('theater'); $('p-full').classList.add('on'); toast('Filling the window · press Esc to leave'); layout(); }
}

// on-screen pad: works with mouse, pen and touch. Every press lights the button and, where the
// device supports it, gives a short vibration.
const buzz = () => { try { navigator.vibrate?.(12); } catch {} };
coarse.addEventListener?.('change', layout);
$('p-menu').onclick = e => { e.stopPropagation(); vplay.classList.toggle('menu'); };
stage.addEventListener('pointerdown', e => { if (!e.target.closest('#p-menu')) vplay.classList.remove('menu'); });
{ // the d-pad is one surface: slide a thumb between directions, diagonals included
  const dp = $('pad').querySelector('.dp'), dirs = ['up', 'down', 'left', 'right'];
  let held = new Set(), pid = null;
  const apply = next => {
    for (const d of dirs) if (next.has(d) !== held.has(d)) {
      input.press(d, 'pad-ui:dp', next.has(d));
      dp.querySelector(`[data-b=${d}]`).classList.toggle('held', next.has(d));
      if (next.has(d)) buzz();
    }
    held = next;
  };
  const read = e => {
    const r = dp.getBoundingClientRect(), dx = (e.clientX - r.left) / r.width - 0.5, dy = (e.clientY - r.top) / r.height - 0.5, t = 0.13, s = new Set();
    if (Math.abs(dx) > t && Math.abs(dx) > Math.abs(dy) * 0.45) s.add(dx < 0 ? 'left' : 'right');
    if (Math.abs(dy) > t && Math.abs(dy) > Math.abs(dx) * 0.45) s.add(dy < 0 ? 'up' : 'down');
    return s;
  };
  const end = e => { if (pid === null || (e.pointerId !== undefined && e.pointerId !== pid)) return; pid = null; apply(new Set()); };
  dp.addEventListener('pointerdown', e => { e.preventDefault(); pid = e.pointerId; try { dp.setPointerCapture(pid); } catch {} apply(read(e)); emu.resumeAudio(); });
  dp.addEventListener('pointermove', e => { if (e.pointerId === pid) apply(read(e)); });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) dp.addEventListener(t, end);
}
for (const b of $('pad').querySelectorAll('[data-b]')) {
  if (b.closest('.dp')) continue;
  const src = 'pad-ui:' + b.dataset.b;
  const on = e => { e.preventDefault(); b.setPointerCapture?.(e.pointerId); b.classList.add('held'); input.press(b.dataset.b, src, true); buzz(); emu.resumeAudio(); };
  const off = () => { b.classList.remove('held'); input.press(b.dataset.b, src, false); };
  b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointercancel', off); b.addEventListener('lostpointercapture', off);
}

/* ---------- controls dialog ---------- */
function controlsDialog() {
  const wasActive = input.active; input.active = false; input.releaseAll();
  let timer;
  const row = act => `<tr><td>${esc(LABELS[act])}</td>${DEVICES.map(d => `<td><div class="bind"><button type="button" data-b="${act}" data-d="${d}">${esc(describe(d, input.bind[act]?.[d]) || '—')}</button><button type="button" class="x" data-clr="${act}" data-d="${d}" aria-label="Clear ${esc(LABELS[act])} ${d}">✕</button></div></td>`).join('')}</tr>`;
  const html = () => `
    <p class="mute small" style="margin:0">Click a box, then press a key, click or scroll a mouse button over the box, or press a controller button. Esc cancels. Mouse bindings act while the pointer is over the game screen.</p>
    <div class="note" id="pad-status"></div>
    <table class="map"><thead><tr><th>Action</th><th>Keyboard</th><th>Mouse</th><th>Controller</th></tr></thead><tbody>
      ${BUTTONS.map(row).join('')}<tr><td colspan="4" class="sect">Hotkeys</td></tr>${HOTKEYS.map(row).join('')}</tbody></table>
    <div class="row"><label class="small" for="ff-sel">Fast-forward speed</label><select id="ff-sel" style="width:auto">${[2, 3, 4, 6, 8].map(n => `<option value="${n}" ${S.prefs.ff === n ? 'selected' : ''}>×${n}</option>`).join('')}</select>
      <button type="button" id="ctl-reset">Reset to defaults</button>${S.server ? '' : '<button type="button" id="ctl-pw">Change password</button>'}</div>`;
  const wire = b => {
    const tbody = b.querySelector('.db');
    const padLine = () => {
      const p = input.pads();
      const el = b.querySelector('#pad-status'); if (!el) return;
      el.textContent = p.length ? 'Controller connected: ' + p.map(x => x.id.replace(/\s*\(.*?\)\s*/g, ' ').trim() + (x.mapping === 'standard' ? '' : ' (non-standard layout, rebind as needed)')).join(', ') : 'No controller detected. Connect one and press any button on it.';
    };
    padLine(); timer = setInterval(padLine, 1000);
    tbody.onclick = e => {
      const clr = e.target.closest('[data-clr]');
      if (clr) { input.bind[clr.dataset.clr][clr.dataset.d] = ''; saveProfileSoon(); refresh(); return; }
      const btn = e.target.closest('[data-b]'); if (!btn) return;
      tbody.querySelectorAll('.wait').forEach(x => { x.classList.remove('wait'); });
      btn.classList.add('wait'); btn.textContent = { k: 'Press a key…', m: 'Click / scroll here…', p: 'Press a button…' }[btn.dataset.d];
      setTimeout(() => input.startCapture(btn.dataset.d, code => {
        if (code) {
          const d = btn.dataset.d, act = btn.dataset.b;
          for (const a of Object.keys(input.bind)) if (a !== act && input.bind[a][d] === code) input.bind[a][d] = '';
          input.bind[act][d] = code; saveProfileSoon();
        }
        refresh();
      }), 0);
    };
    b.querySelector('#ff-sel').onchange = e => { S.prefs.ff = +e.target.value; saveProfileSoon(); };
    b.querySelector('#ctl-reset').onclick = () => { input.bind = defaultBindings(); saveProfileSoon(); refresh(); };
    const pwBtn = b.querySelector('#ctl-pw');
    if (pwBtn) pwBtn.onclick = async () => {
      input.cancelCapture(); clearInterval(timer); dlg.close();
      const pw = await modal('Change password', `<input type="password" id="np1" placeholder="New password" autocomplete="new-password" aria-label="New password"><input type="password" id="np2" placeholder="Repeat new password" autocomplete="new-password" aria-label="Repeat new password"><p class="err" id="np-err"></p>`,
        [{ label: 'Cancel', value: null }, { label: 'Save password', cls: 'pri', keepOpen: true, value: () => {
          const a = $('np1').value, c = $('np2').value;
          if (a.length < 6) { $('np-err').textContent = 'Use at least 6 characters.'; return false; }
          if (a !== c) { $('np-err').textContent = 'The passwords do not match.'; return false; }
          return a; } }]);
      if (pw) { S.profile.auth = await hashPassword(pw); await S.repo.saveProfile(S.profile); try { sessionStorage.setItem('bla-unlock-' + S.repo.uid, S.profile.auth.hash.slice(0, 16)); } catch {} flash('Password changed.'); }
      input.active = wasActive && S.view === 'play';
    };
  };
  const refresh = () => { const db = $('dlg-body').querySelector('.db'); if (db) { db.innerHTML = html(); clearInterval(timer); wire($('dlg-body')); } };
  modal('Controls', html(), [{ label: 'Done', cls: 'pri' }], wire).then(() => {
    clearInterval(timer); input.cancelCapture(); input.active = wasActive && S.view === 'play' && !!S.session;
  });
}
$('nav-ctl').onclick = controlsDialog;
$('nav-lib').onclick = async () => { if (S.view === 'play' && !await leaveGame()) return; show('library'); renderLibrary(); };
$('nav-lock').onclick = async () => {
  if (S.view === 'play' && !await leaveGame()) return;
  if (S.server) { await (await import('./backend-vercel.js')).logout(); return location.reload(); }
  try { sessionStorage.removeItem('bla-unlock-' + S.repo.uid); } catch {}
  lockScreen(false);
};

// best-effort save when the tab is hidden or closed
// Closing or leaving the tab can't wait for an answer, so keep the Last exit state up to date as it happens.
function awayCheckpoint() {
  if (!S.session || leaving) return;
  syncSave();
  if (Date.now() - exitAt > 20000) storeExitState(emu.saveStateBytes()).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.hidden) awayCheckpoint(); });
addEventListener('pagehide', awayCheckpoint);
addEventListener('beforeunload', e => { if (S.session) { awayCheckpoint(); e.preventDefault(); e.returnValue = ''; } });

// keep the open game selected across a page update
const hot = self.claude?.hot;
hot?.snapshot?.(() => ({ sel: S.view === 'launch' || S.view === 'play' ? S.sel : null }));
const go = d => { S.restore = d || null; start(); };
hot?.ready ? hot.ready(go) : go(hot?.data);
}
