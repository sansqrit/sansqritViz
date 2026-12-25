/**
 * public/app/flow/shapes.js — how one block looks.
 *
 * A block is a light card with a 2px outline, an icon, its name, and a line that says what it is set
 * to do; the outline says what kind of block it is (a step, a source, a question, a start or an end),
 * the way a reader of a process diagram expects. Everything is plain SVG, so the canvas can be saved
 * as a picture exactly as it appears.
 */
import { h, icon as uiIcon } from '../ui.js';
import { box, size, ports } from './model.js';

export const SHAPE_ABOUT = {
  task: 'a step that does work', store: 'a source or a place data is kept', gateway: 'a question that sends rows one way or another',
  start: 'where the flow begins', end: 'where it ends',
};
const STATUS_TONE = { done: 'ok', cached: 'ok', running: 'run', waiting: 'wait', failed: 'bad', warned: 'warn', off: 'off', skipped: 'off' };

/** The outline of a shape, as an SVG element. */
export function outline(shape, w, h2, cls) {
  if (shape === 'gateway') return h('path', { class: cls, d: `M ${w / 2} 2 L ${w - 2} ${h2 / 2} L ${w / 2} ${h2 - 2} L 2 ${h2 / 2} Z` });
  if (shape === 'start' || shape === 'end') return h('circle', { class: cls, cx: w / 2, cy: h2 / 2, r: w / 2 - 3 });
  if (shape === 'store') return h('path', { class: cls, d: cylinder(w, h2) });
  return h('rect', { class: cls, x: 1.5, y: 1.5, width: w - 3, height: h2 - 3, rx: 10 });
}
const cylinder = (w, h2) => { const r = 7; return `M 2 ${r + 2} C 2 2.5 ${w - 2} 2.5 ${w - 2} ${r + 2} L ${w - 2} ${h2 - r - 2} C ${w - 2} ${h2 - 2.5} 2 ${h2 - 2.5} 2 ${h2 - r - 2} Z`; };
const lid = (w) => { const r = 7; return `M 2 ${r + 2} C 2 ${2 * r + 1} ${w - 2} ${2 * r + 1} ${w - 2} ${r + 2}`; };

/** Fits a line of text to a width, in the canvas font. */
export function fit(text, width, px = 12.5) {
  const s = String(text ?? ''), per = px * 0.55;
  const max = Math.max(3, Math.floor(width / per));
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

/** One line that says what this block is set to do, from its own settings. */
export function summary(def, node) {
  const p = node.params || {}, bits = [];
  for (const q of def.params) {
    const v = p[q.id];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (q.advanced) continue;
    let text = Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? Object.values(x).filter((y) => y !== '' && y !== undefined).join(' ') : x)).filter(Boolean).join(', ') : String(v);
    if (q.type === 'bool') { if (v === true) bits.push(q.label.toLowerCase()); continue; }
    if (q.type === 'code') text = text.split('\n')[0];
    if (!text) continue;
    bits.push(`${q.type === 'select' || q.type === 'number' ? `${q.label.toLowerCase()} ` : ''}${text}`);
    if (bits.join(' · ').length > 48) break;
  }
  return bits.join(' · ') || def.about;
}

/**
 * Draws one block. `state` is what the last run said about it:
 * { status, counts, ms, error, note, selected, lineage, dim, problem }
 */
export function blockEl(node, def, state = {}) {
  const b = box(node, def), s = size(def), shape = def.shape || 'task';
  const tone = STATUS_TONE[state.status] || '';
  const g = h('g', {
    class: ['fc-node', `shape-${shape}`, tone && `is-${tone}`, state.selected && 'is-selected', state.dim && 'is-dim', node.disabled && 'is-off', def.retired && 'is-retired', state.problem && 'has-problem'].filter(Boolean).join(' '),
    transform: `translate(${b.x} ${b.y})`, dataset: { node: node.id }, tabindex: 0, role: 'button',
    'aria-label': `${node.name || def.name}${state.status ? `, ${state.status}` : ''}`,
  });
  g.appendChild(h('title', {}, `${node.name || def.name}\n${def.about}`));
  const shell = outline(shape, s.w, s.h, 'fc-shell');
  if (node.colour) shell.setAttribute('style', `stroke:${node.colour}`);
  g.appendChild(shell);

  if (shape === 'gateway') {
    g.appendChild(icon(def.icon, s.w / 2 - 9, s.h / 2 - 9));
    g.appendChild(h('text', { class: 'fc-name fc-below', x: s.w / 2, y: s.h + 15, 'text-anchor': 'middle' }, fit(node.name || def.name, 150, 12)));
  } else if (shape === 'start' || shape === 'end') {
    g.appendChild(icon(def.icon, s.w / 2 - 9, s.h / 2 - 9));
    g.appendChild(h('text', { class: 'fc-name fc-below', x: s.w / 2, y: s.h + 15, 'text-anchor': 'middle' }, fit(node.name || def.name, 150, 12)));
  } else {
    if (shape === 'store') g.appendChild(h('path', { class: 'fc-lid', d: lid(s.w) }));
    const top = shape === 'store' ? 26 : 14;
    g.appendChild(icon(def.icon, 14, top + 2));
    g.appendChild(h('text', { class: 'fc-name', x: 40, y: top + 14 }, fit(node.name || def.name, s.w - 54, 13)));
    g.appendChild(h('text', { class: 'fc-sub', x: 14, y: top + 32 }, fit(summary(def, node), s.w - 26, 11.5)));
  }

  // ports
  for (const dir of ['in', 'out']) for (const p of ports(node, def, dir)) {
    const cx = p.x - b.x, cy = p.y - b.y;
    const port = h('g', { class: ['fc-port', `fc-port-${dir}`, `type-${p.port.type}`, p.port.optional && 'is-optional'].filter(Boolean).join(' '), dataset: { node: node.id, dir, port: p.port.id, type: p.port.type } });
    port.appendChild(h('title', {}, `${p.port.label} (${p.port.type}${p.port.optional ? ', optional' : ''})`));
    port.appendChild(h('circle', { class: 'fc-port-hit', cx, cy, r: 11 }));
    port.appendChild(h('circle', { class: 'fc-port-dot', cx, cy, r: 4.5 }));
    if ((dir === 'in' ? def.in : def.out).length > 1) port.appendChild(h('text', { class: `fc-port-label ${dir}`, x: dir === 'in' ? cx + 10 : cx - 10, y: cy + 3.5, 'text-anchor': dir === 'in' ? 'start' : 'end' }, fit(p.port.label, 62, 10)));
    g.appendChild(port);
  }

  // what the run said
  if (state.status) {
    const badge = h('g', { class: 'fc-badge' });
    badge.appendChild(h('circle', { cx: s.w - 16, cy: 16, r: 8 }));
    if (state.status === 'running') badge.appendChild(h('circle', { class: 'fc-spin', cx: s.w - 16, cy: 16, r: 8 }));
    else badge.appendChild(h('path', { class: 'fc-tick', d: ({ done: 'M -3.5 0 L -1 2.5 L 3.5 -2.5', cached: 'M -3 -3 h 6 v 6 h -6 Z', failed: 'M -3 -3 L 3 3 M 3 -3 L -3 3', warned: 'M 0 -3.5 V 1 M 0 3 v .01', off: 'M -3 0 h 6', skipped: 'M -3 0 h 6', waiting: 'M 0 -3 v 3 l 2 1.5' }[state.status] || 'M 0 0 h .01'), transform: `translate(${s.w - 16} 16)` }));
    g.appendChild(badge);
  }
  const rows = state.counts && Object.values(state.counts).find((v) => Number.isFinite(v));
  if (Number.isFinite(rows) && shape !== 'gateway') g.appendChild(h('text', { class: 'fc-rows', x: s.w - 30, y: s.h - 10, 'text-anchor': 'end' }, `${rows.toLocaleString()} ${rows === 1 ? 'row' : 'rows'}`));
  if (Number.isFinite(state.ms) && state.ms >= 1 && shape !== 'gateway') g.appendChild(h('text', { class: 'fc-ms', x: 14, y: s.h - 10 }, state.ms >= 1000 ? `${(state.ms / 1000).toFixed(1)} s` : `${Math.round(state.ms)} ms`));
  if (node.retries) g.appendChild(h('text', { class: 'fc-ms', x: s.w - 14, y: 34, 'text-anchor': 'end' }, `↻${node.retries}`));
  return g;
}

/** One of the app's own icons, placed at x,y inside the block. */
export function icon(name, x, y, px = 18) {
  const el = uiIcon(name, px);
  el.setAttribute('class', 'fc-icon'); el.setAttribute('x', x); el.setAttribute('y', y); el.setAttribute('overflow', 'visible');
  return el;
}

/** A sticky note on the canvas. */
export function noteEl(note, selected) {
  const g = h('g', { class: ['fc-note', selected && 'is-selected'].filter(Boolean).join(' '), transform: `translate(${note.x} ${note.y})`, dataset: { note: note.id } });
  const lines = String(note.text || '').split('\n').flatMap((line) => wrap(line, (note.w || 220) - 20));
  const height = Math.max(44, 16 + lines.length * 16);
  g.appendChild(h('rect', { x: 0, y: 0, width: note.w || 220, height, rx: 6 }));
  lines.forEach((line, i) => g.appendChild(h('text', { x: 10, y: 22 + i * 16 }, line)));
  return g;
}
function wrap(text, width, px = 12) {
  const per = px * 0.55, max = Math.max(8, Math.floor(width / per)), out = [];
  let line = '';
  for (const word of String(text).split(/\s+/)) {
    if (!line) line = word;
    else if ((line + word).length + 1 <= max) line += ` ${word}`;
    else { out.push(line); line = word; }
    while (line.length > max) { out.push(line.slice(0, max)); line = line.slice(max); }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}
