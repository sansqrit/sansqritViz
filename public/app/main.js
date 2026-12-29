/**
 * public/app/main.js — Sansqrit Visual 4 shell: top bar, sidebar, router, command
 * palette, and the `ctx` object every page receives.
 *
 * Page contract (public/app/pages/<id>.js):
 *   export default { mount(el, ctx, params) { ...; return () => cleanup; } }
 * See docs/UI_CONTRACT.md.
 */
import * as ui from './ui.js';
import * as charts from './charts.js';
import { createAgentPanel } from './agent_panel.js';
const { h, icon, menu, toast } = ui;

// ── navigation model ─────────────────────────────────────────────────────────
const NAV = [
  { id: 'home', label: 'Home', icon: 'home', hidden: true },
  { id: 'workspace', label: 'Workspace', icon: 'folder' },
  { id: 'recents', label: 'Recents', icon: 'clock' },
  { id: 'catalog', label: 'Catalog', icon: 'catalog' },
  { id: 'jobs', label: 'Jobs & Runs', icon: 'jobs' },
  { id: 'compute', label: 'Compute', icon: 'compute' },
  { group: 'Quantum' },
  { id: 'composer', label: 'Circuit Composer', icon: 'circuit' },
  { id: 'quantum3d', label: '3D Quantum Lab', icon: 'box' },
  { id: 'synthesize', label: 'Functional Synthesizer', icon: 'wand' },
  { id: 'algorithms', label: 'Algorithms', icon: 'algo' },
  { id: 'transpiler', label: 'Transpiler', icon: 'transpile' },
  { id: 'simulators', label: 'Simulators & Noise', icon: 'noise' },
  { id: 'qec', label: 'Error Correction', icon: 'shield' },
  { id: 'estimator', label: 'Resource Estimator', icon: 'estimate' },
  { id: 'compare', label: 'Cloud Comparator', icon: 'cloud' },
  { group: 'Matrix Intelligence' },
  { id: 'matrix', label: 'Matrix Engine', icon: 'matrix' },
  { id: 'matrixlab', label: 'Matrix Lab', icon: 'matrix' },
  { id: 'qinfo', label: 'Quantum Information', icon: 'catalog' },
  { group: 'Applications' },
  { id: 'optimize', label: 'Optimisation Lab', icon: 'estimate' },
  { id: 'qml', label: 'Machine Learning', icon: 'algo' },
  { id: 'domains', label: 'Domain Libraries', icon: 'flask' },
  { id: 'lab', label: 'Quantum Lab', icon: 'flask' },
  { id: 'chemistry', label: 'Chemistry', icon: 'flask' },
  { id: 'dynamics', label: 'Dynamics & Pulse', icon: 'noise' },
  { id: 'pqc', label: 'PQC & CBOM Lab', icon: 'lock' },
  { id: 'learn', label: 'Tutorials', icon: 'text' },
  { id: 'arcade', label: 'Quantum Arcade', icon: 'star' },
  { id: 'engine', label: 'Native Engine', icon: 'bolt' },
  { group: 'Hybrid & Decisions' },
  { id: 'experiments', label: 'Experiments', icon: 'flask' },
  { id: 'functions', label: 'Decision Functions', icon: 'bolt' },
  { id: 'platform', label: 'Platform', icon: 'compute' },
  { id: 'apidocs', label: 'API, OAuth & MCP', icon: 'lock' },
  { group: 'Data Engineering' },
  { id: 'notebook', label: 'Notebooks', icon: 'notebook' },
  { id: 'connectors', label: 'Connectors', icon: 'table' },
  { id: 'flow', label: 'Flow Canvas', icon: 'flow' },
  { id: 'process', label: 'Business Processes', icon: 'bpmn' },
  { id: 'packages', label: 'Packages', icon: 'catalog' },
  { id: 'terminal', label: 'Terminal', icon: 'terminal' },
];
const PAGE_TITLES = Object.fromEntries(NAV.filter(n => n.id).map(n => [n.id, n.label]));
PAGE_TITLES.settings = 'Settings'; PAGE_TITLES.help = 'Help';

const KIND_ROUTE = { notebook: 'notebook', circuit: 'composer', qasm: 'composer', flow: 'flow', dsl: 'notebook', python: 'notebook', markdown: 'workspace', json: 'workspace', data: 'workspace', text: 'workspace', stim: 'qec', bpmn: 'process', file: 'workspace' };
export const KIND_ICON = { notebook: 'notebook', circuit: 'circuit', qasm: 'code', flow: 'flow', dsl: 'code', python: 'python', markdown: 'text', json: 'code', data: 'table', text: 'file', stim: 'shield', bpmn: 'bpmn', file: 'file', dir: 'folder' };

// Persona modes curate the sidebar from beginner/student up to full scientist workbench.
const MODES = [
  { id: 'scientist', label: 'Scientist', tip: 'All 40 tabs: full research, QEC, chemistry, pulse, API & MCP' },
  { id: 'engineer', label: 'Engineer', tip: 'Quantum circuits, transpiler, cloud, PQC, Flow, BPMN, API & MCP' },
  { id: 'student', label: 'Student', tip: 'Streamlined learning workspace: Composer, 3D Lab, Algorithms, Tutorials, Arcade & Notebooks' },
];
const MODE_ALLOW = {
  student: new Set(['workspace', 'recents', 'jobs', 'composer', 'quantum3d', 'algorithms', 'simulators', 'learn', 'arcade', 'notebook', 'flow']),
  engineer: new Set(['workspace', 'recents', 'catalog', 'jobs', 'compute', 'composer', 'quantum3d', 'synthesize', 'transpiler', 'simulators', 'compare', 'optimize', 'pqc', 'learn', 'apidocs', 'notebook', 'connectors', 'flow', 'process', 'packages', 'terminal']),
};

// ── session + API client ─────────────────────────────────────────────────────
let session = { token: '', version: '', user: 'user' };
class ApiError extends Error { constructor(status, message, data) { super(message); this.status = status; this.data = data; } }
async function request(method, url, body) {
  const headers = { 'X-Sansqrit-Token': session.token };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }); }
  catch { throw new ApiError(0, 'The local server is not reachable. Is it still running?'); }
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 300) }; }
  if (!res.ok) throw new ApiError(res.status, data.error || `HTTP ${res.status}`, data);
  return data;
}
const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  del: (url) => request('DELETE', url),
  /** POST and read a text/event-stream reply; onEvent(event, data). Resolves when the stream ends. */
  async stream(url, body, onEvent, signal) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sansqrit-Token': session.token }, body: JSON.stringify(body || {}), signal });
    if (!res.ok || !res.body) { let msg = `HTTP ${res.status}`; try { msg = (await res.json()).error || msg; } catch { /* not json */ } throw new ApiError(res.status, msg); }
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        let event = 'message', data = '';
        for (const line of block.split('\n')) { if (line.startsWith('event:')) event = line.slice(6).trim(); else if (line.startsWith('data:')) data += line.slice(5).trim(); }
        if (data) { try { onEvent(event, JSON.parse(data)); } catch (e) { console.error('stream handler', e); } }
      }
    }
  },
  /** POST and read a reply of one JSON object per line; onLine(object). Resolves when the reply ends. */
  async lines(url, body, onLine, signal) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sansqrit-Token': session.token }, body: JSON.stringify(body || {}), signal });
    if (!res.ok || !res.body) { let msg = `HTTP ${res.status}`; try { msg = (await res.json()).error || msg; } catch { /* not json */ } throw new ApiError(res.status, msg); }
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) { try { onLine(JSON.parse(line)); } catch (e) { console.error('line handler', e); } } }
    }
    if (buf.trim()) { try { onLine(JSON.parse(buf.trim())); } catch { /* half a line at the end */ } }
  },
};
const q = (o) => new URLSearchParams(o).toString();
/** The flow canvas: blocks, examples, checking, running. */
const flow = {
  catalog: () => api.get('/api/v4/flow/catalog'),
  examples: () => api.get('/api/v4/flow/examples'),
  example: (file) => api.get('/api/v4/flow/example/' + encodeURIComponent(file)),
  validate: (f) => api.post('/api/v4/flow/validate', { flow: f }),
  convert: (f, name) => api.post('/api/v4/flow/convert', { flow: f, name }),
  peek: (node, port, rows) => api.post('/api/v4/flow/peek', { node, port, rows }),
  forget: () => api.post('/api/v4/flow/forget'),
  stop: () => api.post('/api/v4/flow/stop'),
  run: (body, onEvent, signal) => api.lines('/api/v4/flow/run', body, onEvent, signal),
};
const ws = {
  list: (path = '') => api.get('/api/v4/ws/list?' + q({ path })),
  tree: () => api.get('/api/v4/ws/tree'),
  read: (path) => api.get('/api/v4/ws/read?' + q({ path })),
  write: (path, content, opts = {}) => api.post('/api/v4/ws/write', { path, content, ...opts }),
  mkdir: (path) => api.post('/api/v4/ws/mkdir', { path }),
  move: (from, to) => api.post('/api/v4/ws/move', { from, to }),
  copy: (from, to) => api.post('/api/v4/ws/copy', { from, to }),
  remove: (path) => api.post('/api/v4/ws/delete', { path }),
  search: (text) => api.get('/api/v4/ws/search?' + q({ q: text })),
  history: (path) => api.get('/api/v4/ws/history?' + q({ path })),
  version: (path, id) => api.get('/api/v4/ws/version?' + q({ path, id })),
  restore: (path, id) => api.post('/api/v4/ws/restore', { path, id }),
};
const runs = {
  list: (params = {}) => api.get('/api/v4/runs?' + q(params)),
  get: (id) => api.get('/api/v4/runs/' + encodeURIComponent(id)),
  save: (run) => api.post('/api/v4/runs', run),
  remove: (id) => api.del('/api/v4/runs/' + encodeURIComponent(id)),
};
const py = {
  /** Kernel status: {state:'stopped'|'starting'|'ready'|'busy'|'error', pid, python, sdkSrc, hello, degraded, lastError, …}. */
  status: async () => { const r = await api.get('/api/v4/py/status'); return { ...(r.status || r), stderr: r.stderr }; },
  ops: () => api.get('/api/v4/py/ops'),
  start: () => api.post('/api/v4/py/start'), stop: () => api.post('/api/v4/py/stop'),
  restart: () => api.post('/api/v4/py/restart'), interrupt: () => api.post('/api/v4/py/interrupt'),
  config: (cfg) => (cfg ? api.post('/api/v4/py/config', cfg) : api.get('/api/v4/py/config')),
  /** Call a kernel op. Throws ApiError whose .data.error holds the SDK's typed error when the op failed. */
  async call(op, args = {}, timeoutMs) {
    const r = await api.post('/api/v4/py/call', { op, args, timeoutMs });
    if (r && r.ok === false) throw new ApiError(200, (r.error && r.error.message) || 'Kernel error', r);
    return r && Object.prototype.hasOwnProperty.call(r, 'result') ? r.result : r;
  },
  execStream: (body, onEvent, signal) => api.stream('/api/v4/py/exec-stream', body, onEvent, signal),
  /** The Terminal page has a Python process of its own, so stopping it leaves notebooks alone. */
  terminal: {
    status: async () => (await api.get('/api/v4/py/status?session=terminal')).status,
    interrupt: () => api.post('/api/v4/py/interrupt?session=terminal'),
    restart: () => api.post('/api/v4/py/restart?session=terminal'),
    variables: async () => { const r = await api.post('/api/v4/py/call?session=terminal', { op: 'variables' }); return (r.result && r.result.variables) || []; },
    execStream: (body, onEvent, signal) => api.stream('/api/v4/py/exec-stream?session=terminal', body, onEvent, signal),
  },
};

// ── compute worker (shared core off the UI thread) ───────────────────────────
let worker = null, callId = 0; const pending = new Map();
function ensureWorker() {
  if (worker) return worker;
  worker = new Worker('/app/worker.js', { type: 'module' });
  worker.onmessage = (ev) => {
    const { id, ok, result, error, progress } = ev.data;
    const p = pending.get(id); if (!p) return;
    if (progress !== undefined) { p.onProgress && p.onProgress(progress); return; }
    pending.delete(id);
    if (ok) p.resolve(result); else { const e = new Error(error.message); e.name = error.name || 'Error'; e.data = error.data; p.reject(e); }
  };
  worker.onerror = (e) => { for (const p of pending.values()) p.reject(new Error('Compute worker crashed: ' + (e.message || 'unknown error'))); pending.clear(); worker = null; };
  return worker;
}
/** Run core function `fn` of /core/<module>.js in the worker. Use ctx.CB as a placeholder for progress callbacks. */
function compute(module, fn, args = [], onProgress) {
  return new Promise((resolve, reject) => { const id = ++callId; pending.set(id, { resolve, reject, onProgress }); ensureWorker().postMessage({ id, module, fn, args }); });
}
/** Abort everything in flight (terminates the worker; the next call starts a fresh one). */
function cancelCompute() { if (worker) { worker.terminate(); worker = null; } for (const p of pending.values()) { const e = new Error('Cancelled'); e.name = 'Cancelled'; p.reject(e); } pending.clear(); }
const coreCache = new Map();
const core = (name) => { if (!coreCache.has(name)) coreCache.set(name, import(`/core/${name}.js`)); return coreCache.get(name); };

// ── local state ──────────────────────────────────────────────────────────────
const store = {
  get(key, fallback) { try { const v = localStorage.getItem('sq.' + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('sq.' + key, JSON.stringify(value)); } catch { /* storage full or blocked */ } },
};
const recents = {
  list: () => store.get('recents', []),
  touch(path, kind) { const list = recents.list().filter(r => r.path !== path); list.unshift({ path, kind, at: Date.now() }); store.set('recents', list.slice(0, 60)); },
  forget(path) { store.set('recents', recents.list().filter(r => r.path !== path)); },
};
const favourites = {
  list: () => store.get('favourites', []),
  has: (path) => favourites.list().includes(path),
  toggle(path) { const l = favourites.list(); const i = l.indexOf(path); if (i >= 0) l.splice(i, 1); else l.unshift(path); store.set('favourites', l); return i < 0; },
};

// ── router ───────────────────────────────────────────────────────────────────
let current = { id: null, cleanup: null, dirty: false };
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [id, qs] = raw.split('?');
  return { id: id || 'home', params: Object.fromEntries(new URLSearchParams(qs || '')) };
}
function nav(id, params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const target = '#/' + id + (Object.keys(clean).length ? '?' + q(clean) : '');
  if (location.hash === target) route(true); else location.hash = target;
}
async function openFile(path, kind) {
  const ext = (path.match(/\.[^.\/]+$/) || [''])[0].toLowerCase();
  let k = kind || { '.sqnb': 'notebook', '.ipynb': 'notebook', '.sqc': 'circuit', '.qasm': 'qasm', '.qpy': 'circuit', '.sanskrit': 'flow', '.flow': 'flow', '.sq': 'dsl', '.py': 'python', '.stim': 'stim', '.bpmn': 'bpmn' }[ext] || 'file';
  if (ext === '.sq' && (!kind || kind === 'dsl')) {
    try {
      const f = await ws.read(path);
      const j = JSON.parse(f.content);
      if (j && Array.isArray(j.nodes)) k = 'flow';
    } catch { /* plain-text .sq DSL file */ }
  }
  recents.touch(path, k);
  const r = KIND_ROUTE[k] || 'workspace';
  nav(r, r === 'workspace' ? { preview: path } : { path });
}
let guardOpen = false;
async function route(force) {
  if (force !== true && location.hash === current.hash && current.id) return;          // nothing to do (also absorbs our own hash restores)
  if (guardOpen) return;                                               // one question at a time; the answer re-reads the hash
  if (current.dirty && current.id) {
    const targetHash = location.hash;
    history.replaceState(null, '', current.hash);
    guardOpen = true;
    const leave = await ui.confirmDialog('Unsaved changes', 'This page has unsaved changes. Leave without saving?', 'Leave', true);
    guardOpen = false;
    if (!leave) return;
    history.replaceState(null, '', targetHash);
  }
  const { id, params } = parseHash();
  if (typeof current.cleanup === 'function') { try { current.cleanup(); } catch (e) { console.error(e); } }
  ui.closeMenu();
  current = { id, cleanup: null, dirty: false, hash: location.hash };
  document.title = PAGE_TITLES[id] ? `${PAGE_TITLES[id]} · Sansqrit` : 'Sansqrit';
  renderSidebar();
  const host = ui.$('#content');
  const page = h('div', { class: 'page' });
  ui.mount(host, page);
  try {
    const mod = await import(`./pages/${id.replace(/[^a-z0-9_]/g, '')}.js`);
    if (parseHash().id !== id) return;                      // navigated away while loading
    const out = await mod.default.mount(page, ctx, params);
    if (current.id === id) current.cleanup = typeof out === 'function' ? out : null; else if (typeof out === 'function') out();
    assistant?.refresh();
  } catch (e) {
    console.error(e);
    const missing = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(String(e.message));
    ui.mount(page, h('div', { class: 'page-scroll' }, ui.empty('warn', missing ? `The “${PAGE_TITLES[id] || id}” page is not available` : 'This page failed to load', missing ? 'Its module could not be loaded from the server.' : String(e.message), ui.btn('Go home', { kind: 'primary', onClick: () => nav('home') }))));
  }
}

// ── shell rendering ──────────────────────────────────────────────────────────
/** Atom: three crossed orbits, a nucleus and one electron on each orbit. */
function brandMark() {
  const s = h('svg', { class: 'brand-mark', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  for (const a of [0, 60, 120]) s.appendChild(h('path', { d: 'M2 12a10 4 0 1 0 20 0a10 4 0 1 0-20 0', transform: `rotate(${a} 12 12)`, fill: 'none', stroke: 'var(--brand)', 'stroke-width': 1.3 }));
  s.appendChild(h('path', { d: 'M9.8 12a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0', fill: 'var(--brand)' }));
  for (const a of [0, 120, 240]) s.appendChild(h('path', { d: 'M20.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0', transform: `rotate(${a} 12 12)`, fill: 'var(--brand)' }));
  return s;
}
let kernelState = { state: 'unknown' };
let workspaceMode = store.get('workspaceMode', 'scientist');
if (!MODES.some((m) => m.id === workspaceMode)) workspaceMode = 'scientist';
function setMode(mode) {
  if (!MODES.some((m) => m.id === mode)) return;
  workspaceMode = mode;
  store.set('workspaceMode', mode);
  document.documentElement.dataset.mode = mode;
  renderTopbar();
  renderSidebar();
  window.dispatchEvent(new CustomEvent('sq-mode', { detail: mode }));
}
function renderTopbar() {
  const bar = ui.$('#topbar');
  const search = h('input', { type: 'search', placeholder: 'Search notebooks, circuits, algorithms, pages…', 'aria-label': 'Search', autocomplete: 'off', oninput: ui.debounce(() => palette(search), 140), onfocus: () => palette(search), onkeydown: (e) => paletteKey(e, search) });
  const modePicker = h('div', { class: 'row', style: 'gap:2px;background:var(--bg2);border:1px solid var(--border);border-radius:7px;padding:2px', role: 'group', 'aria-label': 'Workspace mode' },
    MODES.map((m) => h('button', {
      type: 'button',
      class: ['btn', 'sm', workspaceMode === m.id ? 'primary' : 'ghost'].join(' '),
      style: 'height:24px;padding:0 8px;font-size:11.5px',
      'data-tip': m.tip,
      'aria-pressed': workspaceMode === m.id ? 'true' : 'false',
      onclick: () => setMode(m.id),
    }, m.label)));
  ui.mount(bar,
    ui.btn('', { icon: 'menu', kind: 'ghost', title: 'Collapse or expand the sidebar', onClick: () => { const s = ui.$('#shell'); s.classList.toggle('side-collapsed'); store.set('sideCollapsed', s.classList.contains('side-collapsed')); } }),
    h('a', { class: 'brand', href: '#/home', style: 'color:inherit;text-decoration:none' }, brandMark(), h('span', 'Sansqrit')),
    h('div', { id: 'search-box' }, icon('search'), search, h('kbd', 'Ctrl K')),
    h('div', { class: 'top-actions' },
      modePicker,
      h('button', { class: 'kernel-pill', id: 'kernel-pill', type: 'button', onclick: (e) => kernelMenu(e.currentTarget), 'data-tip': 'Python kernel: the Sansqrit SDK process that Python cells, decision functions and SDK backends run in' }, h('span', { class: 'dot' }), h('span', 'Python kernel')),
      ui.btn('Assistant', { icon: 'wand', kind: 'ghost', title: 'Build or explain with your own model key  (Ctrl+J)', onClick: () => assistant.toggle() }),
      ui.btn('', { icon: document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', kind: 'ghost', title: 'Switch between light and dark theme', onClick: toggleTheme }),
      ui.btn('', { icon: 'help', kind: 'ghost', title: 'Help and keyboard shortcuts', onClick: () => nav('help') }),
      ui.btn('', { icon: 'settings', kind: 'ghost', title: 'Settings', onClick: () => nav('settings') }),
      h('div', { class: 'avatar', 'data-tip': `Signed in locally as ${session.user}` }, (session.user || 'U').slice(0, 1).toUpperCase())));
  paintKernel();
}
function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t; store.set('theme', t); localStorage.setItem('sq.theme', t);
  renderTopbar(); window.dispatchEvent(new CustomEvent('sq-theme', { detail: t }));
}
function renderSidebar() {
  const side = ui.$('#sidebar');
  const active = parseHash().id;
  const allow = MODE_ALLOW[workspaceMode] || null;
  const visible = [];
  const raw = NAV.filter((n) => !n.hidden);
  for (let i = 0; i < raw.length; i++) {
    const n = raw[i];
    if (n.group) {
      let hasChild = false;
      for (let j = i + 1; j < raw.length && !raw[j].group; j++) {
        if (!allow || allow.has(raw[j].id) || raw[j].id === active) { hasChild = true; break; }
      }
      if (hasChild) visible.push(n);
    } else if (!allow || allow.has(n.id) || n.id === active) {
      visible.push(n);
    }
  }
  ui.mount(side,
    h('button', { class: 'nav-new', type: 'button', onclick: (e) => newMenu(e.currentTarget) }, icon('plus'), h('span', 'New')),
    visible.map(n => n.group
      ? h('div', { class: 'nav-group' }, n.group)
      : h('a', { class: ['nav-item', n.id === active && 'active'], href: '#/' + n.id, 'data-tip': ui.$('#shell').classList.contains('side-collapsed') ? n.label : null, 'aria-current': n.id === active ? 'page' : null }, icon(n.icon), h('span', n.label))),
    h('div', { class: 'nav-foot' },
      h('div', { class: 'nav-sep' }),
      h('div', { class: 'nav-group', style: 'margin-top:4px' }, `v${session.version} · ${workspaceMode}`)));
}

// ── kernel pill ──────────────────────────────────────────────────────────────
function paintKernel() {
  const pill = ui.$('#kernel-pill'); if (!pill) return;
  const s = kernelState.state;
  const cls = s === 'ready' ? 'ok' : s === 'busy' || s === 'starting' ? 'run' : s === 'error' ? 'err' : '';
  const hello = kernelState.hello || {};
  const ver = (hello.sdk && hello.sdk.version) || (hello.versions && hello.versions.sansqrit);
  const label = s === 'ready' ? `Python kernel${ver ? ' · ' + ver : ''}` : s === 'busy' ? 'Kernel busy' : s === 'starting' ? 'Kernel starting…' : s === 'error' ? 'Kernel error' : s === 'unavailable' ? 'Kernel unavailable' : 'Kernel stopped';
  ui.mount(pill, h('span', { class: 'dot ' + cls }), h('span', label), icon('chev-down', 12));
}
async function refreshKernel() {
  try { kernelState = await py.status(); } catch (e) { kernelState = { state: e.status === 503 ? 'unavailable' : 'stopped', lastError: e.message }; }
  paintKernel(); window.dispatchEvent(new CustomEvent('sq-kernel', { detail: kernelState }));
  return kernelState;
}
async function kernelAction(name) {
  try { kernelState = { ...kernelState, state: name === 'stop' ? 'stopped' : 'starting' }; paintKernel(); await py[name](); } catch (e) { toast('Kernel: ' + e.message, 'err', 6000); }
  return refreshKernel();
}
/** Make sure the kernel is running (starting it when needed). Returns the status; throws with a helpful message when it cannot start. */
async function ensureKernel() {
  let s = await refreshKernel();
  if (s.state === 'ready' || s.state === 'busy') return s;
  if (s.state === 'unavailable') throw new Error('The Python bridge is not installed in this copy of the app.');
  s = await kernelAction('start');
  for (let i = 0; i < 60 && s.state === 'starting'; i++) { await new Promise(r => setTimeout(r, 500)); s = await refreshKernel(); }
  if (s.state !== 'ready' && s.state !== 'busy') throw new Error('The Python kernel did not start: ' + (s.lastError || 'unknown reason') + '. Check Compute → Python kernel.');
  return s;
}
function kernelMenu(anchor) {
  const s = kernelState.state, running = s === 'ready' || s === 'busy';
  menu(anchor, [
    { header: running ? `Attached · pid ${kernelState.pid || '?'}` : 'Not attached' },
    !running && { label: 'Start kernel', icon: 'play', onClick: () => kernelAction('start') },
    running && { label: 'Restart kernel', icon: 'refresh', hint: 'clears variables', onClick: () => kernelAction('restart') },
    running && { label: 'Interrupt', icon: 'stop', hint: 'stops the running call', onClick: () => kernelAction('interrupt') },
    running && { label: 'Stop kernel', icon: 'x', onClick: () => kernelAction('stop') },
    '-',
    { label: 'Open Compute', icon: 'compute', onClick: () => nav('compute') },
  ], { alignRight: true, width: 240 });
}

// ── "+ New" and file creation ────────────────────────────────────────────────
const TEMPLATES = {
  notebook: { ext: '.sqnb', label: 'Notebook', content: (name) => JSON.stringify({ format: 'sansqrit.notebook/1', title: name, defaultLanguage: 'qasm', cells: [{ id: ui.uid('c'), type: 'markdown', source: `# ${name}` }, { id: ui.uid('c'), type: 'code', language: 'qasm', source: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;' }] }, null, 2) },
  circuit: { ext: '.sqc', label: 'Circuit', content: (name) => JSON.stringify({ name, qubits: 3, clbits: 3, phase: 0, ops: [], gates: {}, meta: {} }, null, 2) },
  dsl: { ext: '.sq', label: 'DSL program', content: () => '# Sansqrit DSL\nq = qubits(2)\nH(q[0])\nCNOT(q[0], q[1])\nprint(measure_all(q, shots=1000))\n' },
  qasm: { ext: '.qasm', label: 'OpenQASM file', content: () => 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;\n' },
  markdown: { ext: '.md', label: 'Markdown note', content: (name) => `# ${name}\n` },
};
async function createFile(kind, dir = '', presetName) {
  const t = TEMPLATES[kind];
  const name = presetName || await ui.promptDialog(`New ${t.label.toLowerCase()}`, 'Name', `Untitled ${t.label.toLowerCase()}`, 'Create');
  if (!name) return null;
  const safe = name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Untitled';
  const path = (dir ? dir.replace(/\/+$/, '') + '/' : '') + safe + (safe.toLowerCase().endsWith(t.ext) ? '' : t.ext);
  try { await ws.write(path, t.content(safe), { create: true }); }
  catch (e) { toast(e.status === 409 ? `“${safe}” already exists in this folder` : e.message, 'err'); return null; }
  openFile(path, kind);
  return path;
}
function newMenu(anchor) {
  menu(anchor, [
    { label: 'Notebook', icon: 'notebook', onClick: () => createFile('notebook') },
    { label: 'Circuit', icon: 'circuit', onClick: () => createFile('circuit') },
    { label: 'DSL program', icon: 'code', onClick: () => createFile('dsl') },
    { label: 'OpenQASM file', icon: 'code', onClick: () => createFile('qasm') },
    { label: 'Markdown note', icon: 'text', onClick: () => createFile('markdown') },
    '-',
    { label: 'Circuit from algorithm template…', icon: 'algo', onClick: () => nav('algorithms') },
    { label: 'Flow canvas', icon: 'flow', onClick: () => nav('flow') },
    { label: 'Experiment (VQE / QAOA)', icon: 'flask', onClick: () => nav('experiments') },
    '-',
    { label: 'Folder', icon: 'folder', onClick: async () => { const n = await ui.promptDialog('New folder', 'Folder name', 'New folder', 'Create'); if (n) { try { await ws.mkdir(n); nav('workspace', { path: n }); } catch (e) { toast(e.message, 'err'); } } } },
    { label: 'Import file…', icon: 'upload', onClick: () => nav('workspace', { import: 1 }) },
  ], { width: 250 });
}

// ── command palette ──────────────────────────────────────────────────────────
let paletteItems = [], paletteIndex = 0, paletteSeq = 0;
async function palette(input) {
  const text = input.value.trim().toLowerCase();
  const seq = ++paletteSeq;
  const items = [];
  for (const n of NAV.filter(x => x.id)) if (!text || n.label.toLowerCase().includes(text)) items.push({ label: n.label, icon: n.icon, hint: 'Page', run: () => nav(n.id) });
  if (!text) for (const r of recents.list().slice(0, 6)) items.unshift({ label: r.path.split('/').pop(), icon: KIND_ICON[r.kind] || 'file', hint: 'Recent', run: () => openFile(r.path, r.kind) });
  if (text) {
    for (const [k, t] of Object.entries(TEMPLATES)) if (('new ' + t.label).toLowerCase().includes(text)) items.push({ label: 'New ' + t.label.toLowerCase(), icon: 'plus', hint: 'Action', run: () => createFile(k) });
    try { const { hits } = await ws.search(text); for (const e of hits.slice(0, 12)) items.unshift({ label: e.name, sub: e.snippet || e.path, icon: KIND_ICON[e.type === 'dir' ? 'dir' : e.kind] || 'file', hint: e.type === 'dir' ? 'Folder' : 'File', run: () => (e.type === 'dir' ? nav('workspace', { path: e.path }) : openFile(e.path, e.kind)) }); } catch { /* search is best-effort */ }
    try { const { ALGORITHMS } = await core('algorithms'); for (const a of ALGORITHMS) if ((a.name + ' ' + a.category).toLowerCase().includes(text)) items.push({ label: a.name, sub: a.summary, icon: 'algo', hint: 'Algorithm', run: () => nav('algorithms', { id: a.id }) }); } catch { /* library not loaded */ }
  }
  if (seq !== paletteSeq) return;
  paletteItems = items.slice(0, 24); paletteIndex = 0;
  const box = ui.$('#search-box');
  const m = menu(box, paletteItems.length ? paletteItems.map((it, i) => ({ node: h('button', { class: ['menu-item', i === 0 && 'hl'], type: 'button', onmousedown: (e) => { e.preventDefault(); ui.closeMenu(); input.value = ''; input.blur(); it.run(); } }, icon(it.icon), h('span', { class: 'col grow', style: 'gap:0;min-width:0' }, h('span', { class: 'ellipsis' }, it.label), it.sub && h('span', { class: 'small muted ellipsis' }, it.sub)), h('span', { class: 'hint' }, it.hint)) })) : [{ header: 'No matches' }]);
  m.style.width = box.offsetWidth + 'px'; m.style.maxWidth = 'none';
}
function paletteKey(e, input) {
  const els = ui.$$('.menu .menu-item');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!els.length) return; els[paletteIndex] && els[paletteIndex].classList.remove('hl'); paletteIndex = (paletteIndex + (e.key === 'ArrowDown' ? 1 : -1) + els.length) % els.length; els[paletteIndex].classList.add('hl'); els[paletteIndex].scrollIntoView({ block: 'nearest' }); }
  else if (e.key === 'Enter') { const it = paletteItems[paletteIndex]; if (it) { ui.closeMenu(); input.value = ''; input.blur(); it.run(); } }
  else if (e.key === 'Escape') { ui.closeMenu(); input.blur(); }
}

// ── evidence passport helper (spec GL-086) ───────────────────────────────────
/** Build the passport attached to every recorded run: what actually ran, with what, and how exact it is. */
function passport({ backend, engine = 'js', exact, seed, shots, runtimeMs, baseline, gap, cost = 0, verdict, notes = [], versions = {} }) {
  return { backend, engine, exact: !!exact, seed: seed ?? null, shots: shots ?? null, runtimeMs: runtimeMs ?? null, baseline: baseline ?? null, gap: gap ?? null, cost, verdict: verdict || null, notes,
    versions: { app: session.version, ...versions }, createdAt: new Date().toISOString(), fallbackUsed: false };
}
/** Save a run record; failures to record never break the page. Returns the stored summary or null. */
async function recordRun(run) { try { return await runs.save(run); } catch (e) { console.warn('run not recorded', e); return null; } }

// ── ctx ──────────────────────────────────────────────────────────────────────
export const ctx = {
  get session() { return session; },
  get kernel() { return kernelState; },
  get mode() { return workspaceMode; },
  setMode,
  api, ws, runs, py, flow, core, compute, cancelCompute, CB: { __callback__: true },
  nav, openFile, createFile, recents, favourites, store, ui, charts,
  refreshKernel, ensureKernel, kernelAction, passport, recordRun,
  setDirty(flag) { current.dirty = !!flag; },
  setTitle(t) { document.title = `${t} · Sansqrit`; },
  KIND_ICON, TEMPLATES, NAV,
};

// ── boot ─────────────────────────────────────────────────────────────────────
let assistant = null;
async function boot() {
  ui.installTooltips();
  try { session = await request('GET', '/api/v4/session'); }
  catch (e) { ui.mount(ui.$('#content'), ui.empty('warn', 'Cannot reach the Sansqrit server', e.message)); return; }
  if (store.get('sideCollapsed', false)) ui.$('#shell').classList.add('side-collapsed');
  document.documentElement.dataset.mode = workspaceMode;
  assistant = createAgentPanel(ctx, { pageTitle: () => PAGE_TITLES[parseHash().id] || parseHash().id });
  renderTopbar(); renderSidebar();
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', (e) => { if (current.dirty) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K' || e.key === 'p' || e.key === 'P') && !e.shiftKey && !e.altKey) { e.preventDefault(); const s = ui.$('#search-box input'); s.focus(); s.select(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'j' || e.key === 'J') && !e.shiftKey && !e.altKey) { e.preventDefault(); assistant.toggle(); }
  });
  refreshKernel();
  let tick = 0;   // with no bridge, ask once a minute or so instead of every 8 s
  setInterval(() => { if (!document.hidden && (kernelState.state !== 'unavailable' || ++tick % 8 === 0)) refreshKernel(); }, 8000);
  route();
}
boot();
