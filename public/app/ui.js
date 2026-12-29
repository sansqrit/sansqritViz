/**
 * public/app/ui.js — tiny UI kit for Sansqrit Visual 4 (no framework, no dependencies).
 *
 *   h(tag, attrs, ...children)   hyperscript; attrs: class, style (string|object), on* handlers, dataset, html
 *   icon(name, size)             16px outline icons
 *   toast, modal, confirmDialog, promptDialog, menu, tip (tooltips via [data-tip])
 *   tabs, splitter, table, download, copyText, debounce, fmt helpers
 */

const { renderLatexToHtml, renderInlineMathInHtml, MATH_CSS } = await import(
  typeof window === 'undefined' ? '../../src/core/math_render.js' : '/core/math_render.js'
);

// ── hyperscript ──────────────────────────────────────────────────────────────
export function h(tag, attrs, ...children) {
  const svgTags = h._svg || (h._svg = new Set(['svg', 'g', 'path', 'circle', 'rect', 'line', 'text', 'polyline', 'polygon', 'ellipse', 'defs', 'linearGradient', 'radialGradient', 'stop', 'tspan', 'clipPath', 'title', 'marker', 'use', 'pattern', 'foreignObject', 'mask', 'filter', 'image']));
  const el = svgTags.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.setAttribute('class', Array.isArray(v) ? v.filter(Boolean).join(' ') : v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' && !svgTags.has(tag)) el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'readOnly') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}
export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function mount(el, ...children) { clear(el); return append(el, children); }
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ── icons (16×16, stroke) ────────────────────────────────────────────────────
const IC = {
  plus: 'M8 3v10M3 8h10', search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM11 11l3 3', folder: 'M2 4.5h4l1.5 1.5H14v6.5H2z', 'folder-open': 'M2 12.5v-8h4l1.5 1.5H13v2M2 12.5l2-4.5h11l-2 4.5z',
  clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 4.5V8l2.5 1.5', catalog: 'M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM11 9v4M9 11h4', jobs: 'M3 3h3v3H3zM10 6.5h3v3h-3zM3 10h3v3H3zM6 4.5h2v7H6M8 8h2',
  compute: 'M3 4h10v3H3zM3 9h10v3H3zM5 5.5h.01M5 10.5h.01', circuit: 'M1.5 5h3M7.5 5h7M1.5 11h7M11.5 11h3M4.5 3.5h3v3h-3zM10 5v4.5M8.5 9.5h3v3h-3z', notebook: 'M4 2h8.5v12H4zM4 5H2.5M4 8H2.5M4 11H2.5M6.5 5.5h3.5M6.5 8h3.5',
  matrix: 'M3 2.5H2v11h1M13 2.5h1v11h-1M5 5h.01M8 5h.01M11 5h.01M5 8h.01M8 8h.01M11 8h.01M5 11h.01M8 11h.01M11 11h.01', transpile: 'M2 4h6M2 4l2-2M2 4l2 2M14 12H8M14 12l-2-2M14 12l-2 2M5 9.5h.01M11 6.5h.01',
  noise: 'M1.5 8c1-4 2-4 3 0s2 4 3 0 2-4 3 0 2 4 3 0', shield: 'M8 2l5 2v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z', algo: 'M8 2l1.6 3.6L13.5 6l-3 2.7.9 3.9L8 10.6 4.6 12.6l.9-3.9-3-2.7 3.9-.4z',
  flask: 'M6 2h4M6.5 2v4L3 12.5c-.3.8.2 1.5 1 1.5h8c.8 0 1.3-.7 1-1.5L9.5 6V2M5 10h6', estimate: 'M3 13V8M6.5 13V3M10 13V6M13.5 13v-3', flow: 'M2 3h4v3H2zM10 3h4v3h-4zM6 10h4v3H6zM4 6v2.5h8V6M8 8.5V10',
  data: 'M3 4c0-1.1 2.2-2 5-2s5 .9 5 2-2.2 2-5 2-5-.9-5-2zM3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2', settings: 'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  play: 'M5 3l8 5-8 5z', stop: 'M4 4h8v8H4z', 'play-all': 'M3 3l6 5-6 5zM9 3l6 5-6 5z', trash: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.5 9h6l.5-9M6.8 7v4M9.2 7v4', copy: 'M5.5 5.5h7v8h-7zM3.5 10.5v-8h7',
  download: 'M8 2.5v8M5 7.5l3 3 3-3M3 13h10', upload: 'M8 10.5v-8M5 5.5l3-3 3 3M3 13h10', undo: 'M5 6H10a3 3 0 0 1 0 6H6M5 6l2.5-2.5M5 6l2.5 2.5', redo: 'M11 6H6a3 3 0 0 0 0 6h4M11 6L8.5 3.5M11 6L8.5 8.5',
  'chev-down': 'M4 6l4 4 4-4', 'chev-right': 'M6 4l4 4-4 4', 'chev-left': 'M10 4L6 8l4 4', 'chev-up': 'M4 10l4-4 4 4', x: 'M4 4l8 8M12 4l-8 8', check: 'M3 8.5l3 3 7-7', more: 'M4 8h.01M8 8h.01M12 8h.01', 'more-v': 'M8 4h.01M8 8h.01M8 12h.01',
  menu: 'M2.5 4h11M2.5 8h11M2.5 12h11', sun: 'M8 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1', moon: 'M13 9.5A5.5 5.5 0 0 1 6.5 3 5.5 5.5 0 1 0 13 9.5z',
  info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7v4M8 5h.01', warn: 'M8 2l6.5 11.5h-13zM8 6.5v3M8 11.5h.01', help: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM6.3 6.2a1.8 1.8 0 1 1 2.6 1.7c-.6.3-.9.7-.9 1.4M8 11.3h.01',
  code: 'M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5', file: 'M4 2h5l3 3v9H4zM9 2v3h3', save: 'M3 3h8l2 2v8H3zM5.5 3v3.5h5V3M5.5 13V9.5h5V13', star: 'M8 2l1.8 3.8 4.2.5-3.1 2.9.8 4.1L8 11.2 4.3 13.3l.8-4.1L2 6.3l4.2-.5z',
  link: 'M6.5 9.5l3-3M7 5l1.5-1.5a2.5 2.5 0 0 1 3.5 3.5L10.5 8.5M9 11l-1.5 1.5A2.5 2.5 0 0 1 4 9l1.5-1.5', eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  python: 'M8 2c-2 0-3 .6-3 2v2h3.5M8 14c2 0 3-.6 3-2v-2H7.5M5 6H3.5C2.5 6 2 7 2 8s.5 2 1.5 2H5M11 10h1.5c1 0 1.5-1 1.5-2s-.5-2-1.5-2H11V4M5 10v2M6.5 4h.01M9.5 12h.01', table: 'M2 3h12v10H2zM2 6.5h12M2 10h12M6 3v10',
  chart: 'M2 13h12M4 13V8M7 13V4M10 13V9M13 13V6', sphere: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM2 8c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5M8 2c1.6 1.5 2.5 3.6 2.5 6S9.6 12.5 8 14', layers: 'M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3',
  cpu: 'M4.5 4.5h7v7h-7zM6.5 6.5h3v3h-3zM6 2v2.5M10 2v2.5M6 11.5V14M10 11.5V14M2 6h2.5M2 10h2.5M11.5 6H14M11.5 10H14', book: 'M2.5 3h4c.8 0 1.5.7 1.5 1.5V13c0-.8-.7-1.5-1.5-1.5h-4zM13.5 3h-4C8.7 3 8 3.7 8 4.5V13c0-.8.7-1.5 1.5-1.5h4z',
  wand: 'M3 13l7-7M10 6l1.5-1.5M12 2v2M11 3h2M13.5 7v1.5M12.8 7.8h1.4M6 2.5V4M5.2 3.2h1.6', panel: 'M2 3h12v10H2zM6 3v10', 'panel-r': 'M2 3h12v10H2zM10 3v10', 'panel-b': 'M2 3h12v10H2zM2 9.5h12',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.5M13 3v2.5h-2.5', filter: 'M2 3h12l-4.5 5.5V13l-3-1.5V8.5z', history: 'M3 8a5 5 0 1 0 1.5-3.5M3 3v2.5h2.5M8 5.5V8l2 1.2', branch: 'M5 3v10M5 6c0 2.5 6 1.5 6 4M5 4.5A1.5 1.5 0 1 0 5 1.5a1.5 1.5 0 0 0 0 3zM5 14.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  home: 'M2.5 7.5L8 3l5.5 4.5V13h-4V9.5h-3V13h-4z', zoom: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM11 11l3 3M5 7h4M7 5v4', bolt: 'M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z', grid: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z',
  step: 'M4 3v10M7 3l6 5-6 5z', 'step-back': 'M12 3v10M9 3L3 8l6 5z', sliders: 'M3 4.5h6M12 4.5h1M3 11.5h1M7 11.5h6M10.5 3v3M5.5 10v3', text: 'M3 4V3h10v1M8 3v10M6 13h4', lock: 'M4 7.5h8V13H4zM5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2',
  gauge: 'M2.5 11a5.5 5.5 0 0 1 11 0M8 11l3-4.5M2.5 13h11', edit: 'M3 13l.6-2.8L10.8 3l2.2 2.2-7.2 7.2zM9.5 4.3l2.2 2.2', box: 'M2.5 5L8 2l5.5 3v6L8 14l-5.5-3zM2.5 5L8 8l5.5-3M8 8v6',
  collapse: 'M6 3v3H3M10 3v3h3M6 13v-3H3M10 13v-3h3', image: 'M2 3h12v10H2zM2 11l3.5-3.5 3 3 2-2L14 12M10.5 6.5h.01', user: 'M8 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 13.5c.5-2.5 2.5-3.5 5-3.5s4.5 1 5 3.5', terminal: 'M2 3h12v10H2zM4.5 6l2.5 2-2.5 2M8.5 10.5h3',
  expand: 'M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3', alert: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 5v4M8 11.5h.01', external: 'M7 3H3v10h10V9M9 3h4v4M13 3L7.5 8.5', dot: 'M8 8h.01', passport: 'M4 2h8v12H4zM8 8.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 11h4',
  cloud: 'M4.5 12.5h7a2.75 2.75 0 0 0 .4-5.47A4 4 0 0 0 4.3 6.6 2.95 2.95 0 0 0 4.5 12.5z', chip: 'M4.5 4.5h7v7h-7zM6 2v2.5M10 2v2.5M6 11.5V14M10 11.5V14M2 6h2.5M2 10h2.5M11.5 6H14M11.5 10H14M7 7h2v2H7z',
  gateway: 'M8 2l5 3v6l-5 3-5-3V5zM8 5.5l2.5 1.5v3L8 11.5 5.5 10V7z', bpmn: 'M2 6.5h3.5v3H2zM10.5 6.5H14v3h-3.5zM5.5 8H10M9 6.5L10.5 8 9 9.5',
};
export function icon(name, size = 16) {
  const d = IC[name] || IC.dot;
  const svg = h('svg', { class: 'ic', viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  svg.appendChild(h('path', { d }));
  return svg;
}
export const ICON_NAMES = Object.keys(IC);

// ── small components ─────────────────────────────────────────────────────────
export function btn(label, opts = {}) {
  const { icon: ic, onClick, kind, sm, title, disabled, cls } = opts;
  return h('button', { class: ['btn', kind, sm && 'sm', !label && 'icon', cls], onclick: onClick, 'data-tip': title, disabled, type: 'button', 'aria-label': !label ? title : null }, ic && icon(ic, sm ? 14 : 16), label || null);
}
export function tag(text, color) { return h('span', { class: ['tag', color] }, text); }
export function field(label, control, hint) { return h('div', { class: 'field' }, h('label', label), control, hint && h('div', { class: 'hint' }, hint)); }
export function select(options, value, onChange, cls = '') {
  const el = h('select', { class: 'select ' + cls, onchange: e => onChange && onChange(e.target.value) },
    options.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return h('option', { value: v, selected: String(v) === String(value) }, t); }));
  return el;
}
export function seg(options, value, onChange) {
  const el = h('div', { class: 'seg', role: 'tablist' });
  const render = (val) => mount(el, options.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return h('button', { class: v === val ? 'active' : '', type: 'button', onclick: () => { render(v); onChange(v); } }, t); }));
  render(value);
  return el;
}
export function toggle(value, onChange) {
  const el = h('button', { class: ['switch', value && 'on'], type: 'button', role: 'switch', 'aria-checked': String(!!value), onclick: () => { value = !value; el.classList.toggle('on', value); el.setAttribute('aria-checked', String(value)); onChange(value); } });
  return el;
}
export function spinner() { return h('span', { class: 'spinner' }); }
export function empty(iconName, title, sub, action) { return h('div', { class: 'empty' }, icon(iconName, 32), h('div', { style: 'font-weight:600;color:var(--text)' }, title), sub && h('div', { class: 'small', style: 'max-width:440px' }, sub), action); }
export function alertBox(kind, ...content) { return h('div', { class: ['alert', kind] }, icon(kind === 'err' || kind === 'warn' ? 'warn' : kind === 'ok' ? 'check' : 'info'), h('div', { class: 'grow' }, content)); }

/** Maturity label required on every result surface: classical | hybrid | simulated | research | toy | exact | approximate. */
export function maturity(kind) {
  const map = { exact: ['Exact simulation', 'green'], simulated: ['Simulated', 'blue'], approximate: ['Approximate', 'orange'], research: ['Research', 'purple'], toy: ['Toy model', 'orange'], classical: ['Classical', ''], hybrid: ['Hybrid', 'blue'], illustrative: ['Illustrative', 'orange'], estimate: ['Estimate', 'orange'] };
  const [t, c] = map[kind] || [kind, ''];
  return h('span', { class: ['tag', c], 'data-tip': 'Maturity label: how this result was produced' }, t);
}

export function tabs(items, active, onChange, tight) {
  const bar = h('div', { class: ['tabs', tight && 'tight'], role: 'tablist' });
  const render = (a) => mount(bar, items.map(it => { const [id, label, badge] = Array.isArray(it) ? it : [it, it]; return h('button', { class: ['tab', id === a && 'active'], type: 'button', role: 'tab', onclick: () => { render(id); onChange(id); } }, label, badge !== undefined && badge !== null ? h('span', { class: 'badge', style: 'margin-left:6px' }, badge) : null); }));
  render(active);
  bar.setActive = render;
  return bar;
}

export function table(cols, rows, opts = {}) {
  const t = h('table', { class: ['tbl', opts.compact && 'compact'] });
  t.appendChild(h('thead', h('tr', cols.map(c => h('th', { class: c.num ? 'num' : '', style: c.width ? `width:${c.width}` : null }, c.label)))));
  const tb = h('tbody');
  for (const r of rows) {
    tb.appendChild(h('tr', { class: opts.onRow ? 'click' : '', onclick: opts.onRow ? () => opts.onRow(r) : null }, cols.map(c => {
      const v = c.render ? c.render(r) : r[c.key];
      return h('td', { class: [c.num && 'num', c.mono && 'mono', c.cls] }, v === undefined || v === null ? '' : v);
    })));
  }
  t.appendChild(tb);
  if (!rows.length && opts.empty) t.appendChild(h('tbody', h('tr', h('td', { colspan: cols.length }, h('div', { class: 'empty' }, opts.empty)))));
  return t;
}

// ── overlays ─────────────────────────────────────────────────────────────────
export function toast(msg, kind = '', ms = 3200) {
  let host = $('#toasts');
  if (!host) { host = h('div', { id: 'toasts' }); document.body.appendChild(host); }
  const t = h('div', { class: ['toast', kind], role: 'status' }, msg);
  host.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

let menuEl = null;
export function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; document.removeEventListener('mousedown', onDocDown, true); document.removeEventListener('keydown', onMenuKey, true); } }
function onDocDown(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
function onMenuKey(e) { if (e.key === 'Escape') closeMenu(); }
/** items: [{label, icon, hint, onClick, danger, disabled} | '-' | {header:'text'} | {node: Element}] ; anchor: element or {x,y} */
export function menu(anchor, items, opts = {}) {
  closeMenu();
  menuEl = h('div', { class: 'menu', role: 'menu', style: opts.width ? `min-width:${opts.width}px` : null });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { menuEl.appendChild(h('div', { class: 'menu-sep' })); continue; }
    if (it.header) { menuEl.appendChild(h('div', { class: 'menu-label' }, it.header)); continue; }
    if (it.node) { menuEl.appendChild(it.node); continue; }
    menuEl.appendChild(h('button', { class: ['menu-item', it.danger && 'danger'], type: 'button', role: 'menuitem', disabled: it.disabled, onclick: () => { closeMenu(); it.onClick && it.onClick(); } },
      it.icon && icon(it.icon), h('span', it.label), it.hint && h('span', { class: 'hint' }, it.hint)));
  }
  document.body.appendChild(menuEl);
  let x, y;
  if (anchor instanceof Element) { const r = anchor.getBoundingClientRect(); x = opts.alignRight ? r.right - menuEl.offsetWidth : r.left; y = r.bottom + 4; }
  else { x = anchor.x; y = anchor.y; }
  const mw = menuEl.offsetWidth, mh = menuEl.offsetHeight;
  if (x + mw > innerWidth - 8) x = innerWidth - mw - 8;
  if (y + mh > innerHeight - 8) y = Math.max(8, (anchor instanceof Element ? anchor.getBoundingClientRect().top : y) - mh - 4);
  menuEl.style.left = Math.max(8, x) + 'px'; menuEl.style.top = y + 'px';
  setTimeout(() => { document.addEventListener('mousedown', onDocDown, true); document.addEventListener('keydown', onMenuKey, true); }, 0);
  return menuEl;
}

/** modal({title, body, actions:[{label, kind, onClick(close)}], wide}) → {close, el} */
export function modal({ title, body, actions = [], wide, onClose }) {
  const ov = h('div', { class: 'modal-ov', onmousedown: (e) => { if (e.target === ov) close(); } });
  function close() { ov.remove(); document.removeEventListener('keydown', onKey, true); onClose && onClose(); }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  const foot = h('div', { class: 'modal-foot' }, actions.map(a => btn(a.label, { kind: a.kind, onClick: () => a.onClick ? a.onClick(close) : close() })));
  const m = h('div', { class: ['modal', wide && 'wide'], role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'modal-head' }, h('span', { class: 'grow' }, title), btn('', { icon: 'x', kind: 'ghost', title: 'Close', onClick: close })),
    h('div', { class: 'modal-body' }, body), actions.length ? foot : null);
  ov.appendChild(m);
  document.body.appendChild(ov);
  document.addEventListener('keydown', onKey, true);
  const first = m.querySelector('input, select, textarea');
  if (first) setTimeout(() => first.focus(), 0);
  return { close, el: m };
}
export function confirmDialog(title, text, okLabel = 'Confirm', danger = false) {
  return new Promise(res => {
    let done = false;
    modal({ title, body: h('div', text), onClose: () => { if (!done) res(false); }, actions: [{ label: 'Cancel' }, { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: (close) => { done = true; res(true); close(); } }] });
  });
}
export function promptDialog(title, label, value = '', okLabel = 'OK') {
  return new Promise(res => {
    let done = false;
    const inp = h('input', { class: 'input', value, style: 'width:100%', onkeydown: (e) => { if (e.key === 'Enter') { done = true; res(inp.value.trim()); m.close(); } } });
    const m = modal({ title, body: field(label, inp), onClose: () => { if (!done) res(null); }, actions: [{ label: 'Cancel' }, { label: okLabel, kind: 'primary', onClick: (close) => { done = true; res(inp.value.trim()); close(); } }] });
    setTimeout(() => inp.select(), 0);
  });
}

// tooltips: any element with data-tip
let tipEl = null, tipTimer = 0;
function showTip(target) {
  const text = target.getAttribute('data-tip');
  if (!text) return;
  tipEl = h('div', { class: 'tip', role: 'tooltip' }, text);
  document.body.appendChild(tipEl);
  const r = target.getBoundingClientRect();
  let x = r.left + r.width / 2 - tipEl.offsetWidth / 2, y = r.bottom + 6;
  if (y + tipEl.offsetHeight > innerHeight - 4) y = r.top - tipEl.offsetHeight - 6;
  tipEl.style.left = Math.min(innerWidth - tipEl.offsetWidth - 4, Math.max(4, x)) + 'px'; tipEl.style.top = y + 'px';
}
function hideTip() { clearTimeout(tipTimer); if (tipEl) { tipEl.remove(); tipEl = null; } }
export function installTooltips() {
  document.addEventListener('mouseover', (e) => { const t = e.target.closest && e.target.closest('[data-tip]'); hideTip(); if (t) tipTimer = setTimeout(() => showTip(t), 350); });
  document.addEventListener('mouseout', (e) => { if (e.target.closest && e.target.closest('[data-tip]')) hideTip(); });
  document.addEventListener('mousedown', hideTip, true);
}

/** Resizable split: splitter(a, b, {vertical, size (px of pane b or a), fixed:'a'|'b', min}) */
export function splitter(a, b, opts = {}) {
  const { vertical = false, fixed = 'b', min = 120, key } = opts;
  let size = opts.size || 320;
  if (key) { const saved = +localStorage.getItem('sq.split.' + key); if (saved) size = saved; }
  const g = h('div', { class: 'gutter' });
  const root = h('div', { class: ['split', vertical && 'v'] }, a, g, b);
  const fx = fixed === 'a' ? a : b, fl = fixed === 'a' ? b : a;
  const apply = () => { fx.style.flex = `0 0 ${size}px`; fl.style.flex = '1 1 0'; };
  apply();
  g.addEventListener('mousedown', (e) => {
    e.preventDefault(); g.classList.add('drag');
    const start = vertical ? e.clientY : e.clientX, s0 = size;
    const total = vertical ? root.clientHeight : root.clientWidth;
    const move = (ev) => {
      const d = (vertical ? ev.clientY : ev.clientX) - start;
      size = Math.max(min, Math.min(total - min, fixed === 'a' ? s0 + d : s0 - d));
      apply(); root.dispatchEvent(new CustomEvent('split-resize'));
    };
    const up = () => { g.classList.remove('drag'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); if (key) localStorage.setItem('sq.split.' + key, String(size)); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });
  root.setSize = (s) => { size = s; apply(); };
  return root;
}

// ── utilities ────────────────────────────────────────────────────────────────
export function debounce(fn, ms = 200) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export function download(filename, text, mime = 'text/plain') {
  const blob = text instanceof Blob ? text : new Blob([text], { type: mime });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
export async function copyText(text) { try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); } catch { toast('Copy failed: clipboard not available', 'err'); } }
export function fmtNum(x, d = 3) { if (x === null || x === undefined || Number.isNaN(x)) return '—'; if (Math.abs(x) >= 1e6 || (Math.abs(x) < 1e-3 && x !== 0)) return x.toExponential(2); return String(Number(x.toFixed(d))); }
export function fmtInt(x) { return x === null || x === undefined ? '—' : Number(x).toLocaleString('en-US'); }
export function fmtMs(ms) { if (ms === null || ms === undefined) return '—'; if (ms < 1) return ms.toFixed(2) + ' ms'; if (ms < 1000) return Math.round(ms) + ' ms'; if (ms < 60000) return (ms / 1000).toFixed(2) + ' s'; return Math.floor(ms / 60000) + ' min ' + Math.round((ms % 60000) / 1000) + ' s'; }
export function fmtBytes(b) { if (b === null || b === undefined) return '—'; if (b >= 2 ** 70) return '2^' + Math.round(Math.log2(b)) + ' bytes'; const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB']; let i = 0; while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; } return (b >= 100 || i === 0 ? b.toFixed(0) : b.toFixed(1)) + ' ' + u[i]; }
export function timeAgo(ts) {
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  if (s < 86400 * 7) return Math.floor(s / 86400) + ' d ago';
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
export function uid(prefix = 'id') { return prefix + '_' + Math.random().toString(36).slice(2, 10); }

/** Inject a stylesheet once (pages keep their own CSS next to their code). */
export function css(id, text) { if (document.getElementById('css-' + id)) return; document.head.appendChild(h('style', { id: 'css-' + id }, text)); }

/** Minimal Markdown → HTML (headings, lists, code, tables, LaTeX math, emphasis, links). Input is escaped first. */
export function markdown(src) {
  if (typeof document !== 'undefined') css('sq-math', MATH_CSS);
  const lines = esc(src).split('\n');
  const out = [];
  let i = 0;
  const inline = (s) => renderInlineMathInHtml(
    s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+|#[^)\s]*)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>'),
  );
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push('<pre class="code-block"><code>' + buf.join('\n') + '</code></pre>'); continue; }
    if (/^\s*\$\$\s*$/.test(l)) { const buf = []; i++; while (i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) buf.push(lines[i++]); i++; out.push(renderLatexToHtml(buf.join('\n').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'), true)); continue; }
    const singleMath = /^\s*\$\$(.+?)\$\$\s*$/.exec(l);
    if (singleMath) { out.push(renderLatexToHtml(singleMath[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'), true)); i++; continue; }
    const hm = /^(#{1,4})\s+(.*)$/.exec(l);
    if (hm) { out.push(`<h${hm[1].length}>${inline(hm[2])}</h${hm[1].length}>`); i++; continue; }
    if (/^\s*[-*]\s+/.test(l)) { const buf = []; while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) buf.push('<li>' + inline(lines[i++].replace(/^\s*[-*]\s+/, '')) + '</li>'); out.push('<ul>' + buf.join('') + '</ul>'); continue; }
    if (/^\s*\d+\.\s+/.test(l)) { const buf = []; while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) buf.push('<li>' + inline(lines[i++].replace(/^\s*\d+\.\s+/, '')) + '</li>'); out.push('<ol>' + buf.join('') + '</ol>'); continue; }
    if (/^&gt;\s?/.test(l)) { const buf = []; while (i < lines.length && /^&gt;\s?/.test(lines[i])) buf.push(inline(lines[i++].replace(/^&gt;\s?/, ''))); out.push('<blockquote>' + buf.join('<br>') + '</blockquote>'); continue; }
    if (/^---+\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const row = (s) => {
        const inner = s.trim().replace(/^\||\|$/g, '');
        const cells = []; let cur = '', inCode = false;
        for (let k = 0; k < inner.length; k++) {
          const ch = inner[k];
          if (ch === '\\' && inner[k + 1] === '|') { cur += '|'; k++; continue; }
          if (ch === '`') { inCode = !inCode; cur += ch; continue; }
          if (ch === '|' && !inCode) { cells.push(inline(cur.trim())); cur = ''; continue; }
          cur += ch;
        }
        cells.push(inline(cur.trim()));
        return cells;
      };
      const head = row(l); i += 2; const body = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) body.push(row(lines[i++]));
      out.push('<table><thead><tr>' + head.map(c => `<th>${c}</th>`).join('') + '</tr></thead><tbody>' + body.map(r => '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>').join('') + '</tbody></table>'); continue;
    }
    if (!l.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*[-*]\s+|\s*\d+\.\s+|&gt;|\|)/.test(lines[i])) buf.push(inline(lines[i++]));
    out.push('<p>' + buf.join(' ') + '</p>');
  }
  // Safe: the source was escaped before any tag was generated above.
  const el = document.createElement('div');
  el.className = 'prose';
  el.innerHTML = out.join('\n');
  return el;
}
