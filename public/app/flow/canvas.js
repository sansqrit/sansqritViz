/**
 * public/app/flow/canvas.js — the drawing surface.
 *
 * One SVG holds the grid, the connections, the blocks and the notes. Pointer work is handled here:
 * panning, zooming, selecting, dragging blocks, drawing and bending connections, dropping a block
 * from the palette (on empty space, or onto a connection to put it in the middle), and the small pad
 * of actions that appears beside the block you have picked.
 */
import { h, icon as uiIcon, clear } from '../ui.js';
import { box, size, ports, portAt, snap, GRID, fits } from './model.js';
import { waypoints, pathOf, labelAt, segments, dragSegment, distanceTo } from './route.js';
import { blockEl, noteEl, icon } from './shapes.js';

const ZOOM = { min: 0.2, max: 2.5, step: 1.15 };
const PAD_ACTIONS = [
  { id: 'append', icon: 'plus', title: 'Add the next block' },
  { id: 'connect', icon: 'link', title: 'Draw a connection' },
  { id: 'runTo', icon: 'play', title: 'Run up to here' },
  { id: 'peek', icon: 'eye', title: 'Look at the result' },
  { id: 'note', icon: 'text', title: 'Add a note' },
  { id: 'colour', icon: 'wand', title: 'Colour' },
  { id: 'off', icon: 'stop', title: 'Switch off' },
  { id: 'delete', icon: 'trash', title: 'Delete' },
];
export const COLOURS = ['', '#0369A1', '#04867D', '#7849B8', '#BE501E', '#B45091', '#6F7F8F'];

export class Canvas {
  constructor(doc, hooks = {}) {
    this.doc = doc; this.hooks = hooks;
    this.view = { x: 0, y: 0, k: 1 };
    this.states = {};                 // node id → what the last run said
    this.problems = new Map();        // node or link id → the worst problem
    this.tool = 'pick';               // pick | hand | lasso | connect
    this.hover = null; this.drag = null; this.pad = null;
    this.el = null; this.svg = null;
  }

  // ── building ──────────────────────────────────────────────────────────────
  mount(host) {
    this.el = h('div', { class: 'fc-host', tabindex: 0 });
    this.svg = h('svg', { class: 'fc-svg', xmlns: 'http://www.w3.org/2000/svg' });
    this.svg.appendChild(defs());
    this.gGrid = h('rect', { class: 'fc-grid', x: '-50%', y: '-50%', width: '200%', height: '200%', fill: 'url(#fc-dots)' });
    this.scene = h('g', { class: 'fc-scene' });
    this.gLinks = h('g', { class: 'fc-links' });
    this.gNodes = h('g', { class: 'fc-nodes' });
    this.gNotes = h('g', { class: 'fc-notes' });
    this.gHints = h('g', { class: 'fc-hints' });
    this.scene.append(this.gNotes, this.gLinks, this.gNodes, this.gHints);
    this.svg.append(this.gGrid, this.scene);
    this.padEl = h('div', { class: 'fc-pad', hidden: true });
    this.tipEl = h('div', { class: 'fc-tip', hidden: true });
    this.mini = h('canvas', { class: 'fc-mini', width: 160, height: 104, title: 'Where you are on the canvas' });
    this.el.append(this.svg, this.padEl, this.tipEl, this.mini);
    host.appendChild(this.el);
    this.listen();
    this.off = this.doc.on((what) => { if (what === 'select') { this.paint(); this.showPad(); } else { this.render(); } });
    this.render();
    requestAnimationFrame(() => this.fit());
    return this;
  }
  destroy() { this.off?.(); window.removeEventListener('pointermove', this.onMove); window.removeEventListener('pointerup', this.onUp); this.el?.remove(); }

  /** Draws everything from the document. */
  render() {
    if (!this.svg) return;
    const d = this.doc;
    clear(this.gLinks); clear(this.gNodes); clear(this.gNotes);
    this.lines = new Map();
    for (const l of d.links) {
      const pts = waypoints(d, l);
      if (pts.length < 2) continue;
      this.lines.set(l.id, pts);
      const problem = this.problems.get(l.id);
      const g = h('g', { class: ['fc-link', d.selection.has(l.id) && 'is-selected', l.disabled && 'is-off', problem && 'has-problem'].filter(Boolean).join(' '), dataset: { link: l.id } });
      const from = d.def(d.node(l.from)), out = from.out.find((p) => p.id === l.out);
      g.appendChild(h('path', { class: 'fc-link-hit', d: pathOf(pts, 8) }));
      g.appendChild(h('path', { class: `fc-link-line type-${out?.type || 'any'}`, d: pathOf(pts, 8), 'marker-end': 'url(#fc-arrow)' }));
      if (from.out.length > 1 || out?.id === 'error') { const at = labelAt(pts); g.appendChild(h('text', { class: 'fc-link-label', x: at.x, y: at.y - 5, 'text-anchor': 'middle' }, out?.label || l.out)); }
      this.gLinks.appendChild(g);
    }
    for (const n of d.nodes) {
      const def = d.def(n);
      if (!def) { this.gNodes.appendChild(unknownEl(n)); continue; }
      this.gNodes.appendChild(blockEl(n, def, { ...this.states[n.id], selected: d.selection.has(n.id), problem: this.problems.has(n.id) }));
    }
    for (const t of d.flow.notes || []) this.gNotes.appendChild(noteEl(t, d.selection.has(t.id)));
    this.paint(); this.apply(); this.showPad(); this.drawMini();
  }

  /** Re-paints only what a run changes, so a running flow does not redraw the whole canvas. */
  setStates(states, problems) {
    this.states = states || {};
    if (problems) { this.problems = new Map(); for (const p of problems) { const id = p.node || p.link; if (id && p.level === 'error') this.problems.set(id, p.text); } }
    this.render();
  }

  paint() {
    const lineage = this.hover && this.doc.node(this.hover) ? this.doc.lineage(this.hover).all : null;
    for (const g of this.gNodes.children) {
      const id = g.dataset.node;
      g.classList.toggle('is-selected', this.doc.selection.has(id));
      g.classList.toggle('is-lit', !!lineage && lineage.has(id));
      g.classList.toggle('is-dim', !!lineage && !lineage.has(id));
    }
    for (const g of this.gLinks.children) {
      const l = this.doc.link(g.dataset.link);
      g.classList.toggle('is-selected', this.doc.selection.has(l?.id));
      g.classList.toggle('is-lit', !!lineage && lineage.has(l?.from) && lineage.has(l?.to));
      g.classList.toggle('is-dim', !!lineage && !(lineage.has(l?.from) && lineage.has(l?.to)));
    }
  }

  // ── view ──────────────────────────────────────────────────────────────────
  apply() {
    const { x, y, k } = this.view;
    this.scene.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
    this.gGrid.setAttribute('transform', `translate(${x % (GRID * 2 * k)} ${y % (GRID * 2 * k)}) scale(${k})`);
    this.el.style.setProperty('--fc-k', k);
    this.showPad(); this.drawMini();
    this.hooks.onView?.(this.view);
  }
  zoomTo(k, at) {
    const next = Math.max(ZOOM.min, Math.min(ZOOM.max, k));
    const r = this.svg.getBoundingClientRect(), p = at || { x: r.width / 2, y: r.height / 2 };
    const wx = (p.x - this.view.x) / this.view.k, wy = (p.y - this.view.y) / this.view.k;
    this.view = { k: next, x: p.x - wx * next, y: p.y - wy * next };
    this.apply();
  }
  zoomBy(f, at) { this.zoomTo(this.view.k * f, at); }
  /** The part of the surface nothing floats over: the tool rail sits on the left, the small map bottom right. */
  room() { const r = this.svg.getBoundingClientRect(); return { x: 56, y: 16, w: Math.max(80, r.width - 72), h: Math.max(80, r.height - 32) }; }
  fit(pad = 40) {
    const b = this.doc.bounds(pad), r = this.svg.getBoundingClientRect();
    if (!r.width) return;
    const v = this.room();
    const k = Math.max(ZOOM.min, Math.min(1.4, Math.min(v.w / b.w, v.h / b.h)));
    this.view = { k, x: v.x + v.w / 2 - (b.x + b.w / 2) * k, y: v.y + v.h / 2 - (b.y + b.h / 2) * k };
    this.apply();
  }
  centreOn(id) {
    const n = this.doc.node(id); if (!n) return;
    const b = box(n, this.doc.def(n)), v = this.room();
    this.view = { ...this.view, x: v.x + v.w / 2 - b.cx * this.view.k, y: v.y + v.h / 2 - b.cy * this.view.k };
    this.apply();
  }
  at(e) { const r = this.svg.getBoundingClientRect(); return { x: (e.clientX - r.left - this.view.x) / this.view.k, y: (e.clientY - r.top - this.view.y) / this.view.k }; }
  screen(p) { const r = this.svg.getBoundingClientRect(); return { x: p.x * this.view.k + this.view.x + r.left, y: p.y * this.view.k + this.view.y + r.top }; }

  setTool(tool) { this.tool = tool; this.el.dataset.tool = tool; this.hooks.onTool?.(tool); }

  // ── pointer work ──────────────────────────────────────────────────────────
  listen() {
    this.onMove = (e) => this.move(e);
    this.onUp = (e) => this.up(e);
    this.svg.addEventListener('pointerdown', (e) => this.down(e));
    this.svg.addEventListener('dblclick', (e) => this.dbl(e));
    this.svg.addEventListener('contextmenu', (e) => { const n = near(e.target, 'node'); e.preventDefault(); if (n) { this.doc.select(n, e.shiftKey); this.hooks.onMenu?.(n, e); } else this.hooks.onMenu?.(null, e); });
    this.svg.addEventListener('pointermove', (e) => this.hoverAt(e));
    this.svg.addEventListener('pointerleave', () => { if (this.hover) { this.hover = null; this.paint(); } this.tip(null); });
    this.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = this.svg.getBoundingClientRect(), at = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (e.ctrlKey || e.metaKey) this.zoomBy(e.deltaY < 0 ? ZOOM.step : 1 / ZOOM.step, at);
      else if (e.shiftKey) { this.view = { ...this.view, x: this.view.x - e.deltaY }; this.apply(); }
      else { this.view = { ...this.view, x: this.view.x - e.deltaX, y: this.view.y - e.deltaY }; this.apply(); }
    }, { passive: false });
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    this.el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/sansqrit-block')) { e.preventDefault(); this.dropHint(this.at(e)); } });
    this.el.addEventListener('dragleave', () => clear(this.gHints));
    this.el.addEventListener('drop', (e) => {
      const type = e.dataTransfer.getData('text/sansqrit-block');
      clear(this.gHints);
      if (!type || !this.doc.catalog.get(type)) return;
      e.preventDefault();
      const at = this.at(e), onLink = this.linkNear(at, 14);
      if (onLink) { const no = this.doc.insertOn(onLink, type); if (no) this.hooks.onSay?.(no, 'err'); return; }
      const s = size(this.doc.catalog.get(type));
      this.doc.add(type, at.x - s.w / 2, at.y - s.h / 2);
      this.hooks.onAdded?.(type);
    });
    this.mini.addEventListener('pointerdown', (e) => this.miniJump(e));
  }

  hoverAt(e) {
    if (this.drag) return;
    const id = near(e.target, 'node');
    if (id !== this.hover) { this.hover = id; this.paint(); }
    const link = near(e.target, 'link');
    if (link && !id) { const l = this.doc.link(link); const from = this.doc.node(l.from), to = this.doc.node(l.to); this.tip(`${from.name || this.doc.def(from).name} → ${to.name || this.doc.def(to).name}`, e); }
    else if (this.problems.has(id)) this.tip(this.problems.get(id), e);
    else if (id && this.states[id]?.error) this.tip(this.states[id].error, e);
    else this.tip(null);
  }

  down(e) {
    if (e.button === 1 || this.tool === 'hand' || (e.button === 0 && e.altKey)) { this.drag = { kind: 'pan', x: e.clientX, y: e.clientY, view: { ...this.view } }; this.el.classList.add('is-panning'); return; }
    if (e.button !== 0) return;
    const portEl = e.target.closest('.fc-port');
    const nodeId = near(e.target, 'node'), linkId = near(e.target, 'link'), noteId = near(e.target, 'note');
    const segEl = e.target.closest('.fc-seg');
    this.el.focus({ preventScroll: true });

    if (segEl) { const l = this.doc.link(segEl.dataset.link); this.drag = { kind: 'segment', link: l.id, index: +segEl.dataset.index, from: this.at(e), pts: this.lines.get(l.id) }; return; }
    if (portEl) {
      const { node, dir, port } = portEl.dataset;
      if (dir === 'out') { this.drag = { kind: 'draw', from: { node, port }, to: this.at(e) }; this.drawHint(); return; }
      const existing = this.doc.links.find((l) => l.to === node && l.in === port);
      if (existing) { this.doc.select(existing.id); this.drag = { kind: 'redraw', link: existing.id, from: { node: existing.from, port: existing.out }, to: this.at(e) }; this.drawHint(); return; }
      this.drag = { kind: 'drawBack', to: { node, port }, from: this.at(e) }; this.drawHint(); return;
    }
    if (nodeId) {
      if (this.tool === 'connect') { this.drag = { kind: 'draw', from: { node: nodeId, port: this.doc.def(this.doc.node(nodeId)).out[0]?.id }, to: this.at(e) }; this.drawHint(); return; }
      if (e.shiftKey || e.ctrlKey || e.metaKey) this.doc.toggle(nodeId);
      else if (!this.doc.selection.has(nodeId)) this.doc.select(nodeId);
      const ids = [...this.doc.selection].filter((id) => this.doc.node(id) || (this.doc.flow.notes || []).some((t) => t.id === id));
      this.drag = { kind: 'moveNodes', ids, start: this.at(e), last: { dx: 0, dy: 0 }, moved: false, main: nodeId };
      return;
    }
    if (noteId) { if (!this.doc.selection.has(noteId)) this.doc.select(noteId); this.drag = { kind: 'moveNodes', ids: [...this.doc.selection], start: this.at(e), last: { dx: 0, dy: 0 }, moved: false }; return; }
    if (linkId) { this.doc.select(linkId, e.shiftKey); return; }
    if (this.tool === 'pick' && e.shiftKey) { this.drag = { kind: 'pan', x: e.clientX, y: e.clientY, view: { ...this.view } }; return; }
    this.drag = { kind: 'lasso', from: this.at(e), add: e.ctrlKey || e.metaKey };
    if (!this.drag.add) this.doc.select([]);
  }

  move(e) {
    const g = this.drag; if (!g) return;
    if (g.kind === 'pan') { this.view = { ...g.view, x: g.view.x + (e.clientX - g.x), y: g.view.y + (e.clientY - g.y) }; this.apply(); return; }
    const at = this.at(e);
    if (g.kind === 'moveNodes') {
      const dx = at.x - g.start.x, dy = at.y - g.start.y;
      if (!g.moved && Math.hypot(dx, dy) < 3) return;
      g.moved = true;
      let gx = dx, gy = dy, lines = [];
      if (g.main) { const n = this.doc.node(g.main); const snapped = this.doc.guides(g.main, n.x + dx, n.y + dy); gx = snapped.x - n.x; gy = snapped.y - n.y; lines = snapped.lines; }
      this.doc.move(g.ids, snap(gx) - g.last.dx, snap(gy) - g.last.dy);
      g.last = { dx: snap(gx), dy: snap(gy) };
      this.guideHint(lines);
      return;
    }
    if (g.kind === 'draw' || g.kind === 'redraw' || g.kind === 'drawBack') { g.point = at; this.drawHint(e); return; }
    if (g.kind === 'segment') { g.to = at; this.doc.bend(g.link, dragSegment(g.pts, g.index, at.x - g.from.x, at.y - g.from.y)); return; }
    if (g.kind === 'lasso') { g.to = at; this.lassoHint(); return; }
  }

  up(e) {
    const g = this.drag; this.drag = null;
    this.el.classList.remove('is-panning');
    clear(this.gHints); this.tip(null);
    if (!g) return;
    if (g.kind === 'lasso' && g.to) {
      const x1 = Math.min(g.from.x, g.to.x), x2 = Math.max(g.from.x, g.to.x), y1 = Math.min(g.from.y, g.to.y), y2 = Math.max(g.from.y, g.to.y);
      if (Math.hypot(x2 - x1, y2 - y1) > 6) {
        const hit = this.doc.nodes.filter((n) => { const b = box(n, this.doc.def(n)); return b.x < x2 && b.x + b.w > x1 && b.y < y2 && b.y + b.h > y1; }).map((n) => n.id);
        this.doc.select(hit, g.add);
      }
      return;
    }
    if (g.kind === 'draw' || g.kind === 'drawBack' || g.kind === 'redraw') {
      const target = this.dropTarget(e, g);
      if (g.kind === 'redraw' && !target) { this.doc.remove([]); this.hooks.onSay?.('Drop the connection on an input to move it', 'warn'); this.render(); return; }
      if (!target) { if (g.kind === 'draw' && g.from?.port) this.hooks.onAppend?.(g.from.node, g.from.port, this.at(e)); return; }
      let no = null;
      if (g.kind === 'redraw') no = this.doc.reconnect(g.link, { to: target.node, into: target.port });
      else if (g.kind === 'draw') no = this.doc.connect(g.from.node, g.from.port, target.node, target.port);
      else no = this.doc.connect(target.node, target.port, g.to.node, g.to.port);
      if (no) this.hooks.onSay?.(no, 'warn');
      this.render();
      return;
    }
    if (g.kind === 'moveNodes' && !g.moved && g.main) this.hooks.onPick?.(g.main);
  }

  dbl(e) {
    const id = near(e.target, 'node'); const link = near(e.target, 'link'); const note = near(e.target, 'note');
    if (id) return this.hooks.onOpen?.(id);
    if (note) return this.hooks.onNote?.(note);
    if (link) { this.doc.bend(link, null); return undefined; }
    const at = this.at(e);
    return this.hooks.onBlank?.(at);
  }

  /** The input a connection being drawn would land on. */
  dropTarget(e, g) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const portEl = el?.closest?.('.fc-port');
    const want = g.kind === 'drawBack' ? 'out' : 'in';
    if (portEl && portEl.dataset.dir === want) return { node: portEl.dataset.node, port: portEl.dataset.port };
    const nodeId = near(el, 'node');
    if (!nodeId) return null;
    const node = this.doc.node(nodeId), def = this.doc.def(node);
    const other = g.kind === 'drawBack' ? this.doc.def(this.doc.node(g.to.node)).in.find((p) => p.id === g.to.port) : this.doc.def(this.doc.node(g.from.node)).out.find((p) => p.id === g.from.port);
    const list = want === 'in' ? def.in : def.out;
    const best = list.find((p) => fits(want === 'in' ? other.type : p.type, want === 'in' ? p.type : other.type)) || list[0];
    return best ? { node: nodeId, port: best.id } : null;
  }

  linkNear(at, within) {
    let best = null, dist = within;
    for (const [id, pts] of this.lines || []) { const d = distanceTo(pts, at); if (d < dist) { dist = d; best = id; } }
    return best;
  }

  // ── hints drawn while dragging ────────────────────────────────────────────
  drawHint(e) {
    clear(this.gHints);
    const g = this.drag; if (!g) return;
    const fixed = g.kind === 'drawBack'
      ? portAt(this.doc.node(g.to.node), this.doc.def(this.doc.node(g.to.node)), 'in', g.to.port)
      : portAt(this.doc.node(g.from.node), this.doc.def(this.doc.node(g.from.node)), 'out', g.from.port);
    const p = g.point || g.to || g.from;
    const pts = g.kind === 'drawBack' ? [{ x: p.x, y: p.y }, { x: fixed.x - 20, y: fixed.y }, { x: fixed.x, y: fixed.y }] : [{ x: fixed.x, y: fixed.y }, { x: fixed.x + 20, y: fixed.y }, { x: p.x, y: p.y }];
    let bad = null;
    if (e) {
      const t = this.dropTarget(e, g);
      if (t && g.kind !== 'redraw') bad = this.doc.why(g.kind === 'drawBack' ? t.node : g.from.node, g.kind === 'drawBack' ? t.port : g.from.port, g.kind === 'drawBack' ? g.to.node : t.node, g.kind === 'drawBack' ? g.to.port : t.port);
      if (t && bad) this.tip(bad, e); else if (t) this.tip(null);
    }
    this.gHints.appendChild(h('path', { class: `fc-draw ${bad ? 'is-bad' : ''}`, d: pathOf(pts, 6), 'marker-end': 'url(#fc-arrow-soft)' }));
    const type = g.kind === 'drawBack' ? this.doc.def(this.doc.node(g.to.node)).in.find((q) => q.id === g.to.port)?.type : this.doc.def(this.doc.node(g.from.node)).out.find((q) => q.id === g.from.port)?.type;
    for (const n of this.doc.nodes) {
      if (n.id === (g.from?.node || g.to?.node)) continue;
      const def = this.doc.def(n), list = g.kind === 'drawBack' ? def.out : def.in;
      if (!list.some((p2) => fits(g.kind === 'drawBack' ? p2.type : type, g.kind === 'drawBack' ? type : p2.type))) continue;
      const b = box(n, def);
      this.gHints.appendChild(h('rect', { class: 'fc-can-take', x: b.x - 4, y: b.y - 4, width: b.w + 8, height: b.h + 8, rx: 12 }));
    }
  }
  guideHint(lines) {
    clear(this.gHints);
    const b = this.doc.bounds(400);
    for (const g of lines) this.gHints.appendChild(g.kind === 'v'
      ? h('line', { class: 'fc-guide', x1: g.at, y1: b.y, x2: g.at, y2: b.y + b.h })
      : h('line', { class: 'fc-guide', x1: b.x, y1: g.at, x2: b.x + b.w, y2: g.at }));
  }
  lassoHint() {
    clear(this.gHints);
    const g = this.drag; if (!g?.to) return;
    this.gHints.appendChild(h('rect', { class: 'fc-lasso', x: Math.min(g.from.x, g.to.x), y: Math.min(g.from.y, g.to.y), width: Math.abs(g.to.x - g.from.x), height: Math.abs(g.to.y - g.from.y) }));
  }
  dropHint(at) {
    clear(this.gHints);
    const id = this.linkNear(at, 14);
    if (!id) return;
    const pts = this.lines.get(id);
    this.gHints.appendChild(h('path', { class: 'fc-drop-link', d: pathOf(pts, 8) }));
  }

  /** The handles that let a connection's corners be dragged, shown for the picked connection. */
  showHandles() {
    for (const g of this.gLinks.children) {
      [...g.querySelectorAll('.fc-seg')].forEach((s) => s.remove());
      const l = this.doc.link(g.dataset.link);
      if (!this.doc.selection.has(l?.id)) continue;
      for (const s of segments(this.lines.get(l.id) || [])) {
        g.appendChild(h('rect', { class: `fc-seg ${s.vertical ? 'v' : 'h'}`, x: s.x - (s.vertical ? 4 : 11), y: s.y - (s.vertical ? 11 : 4), width: s.vertical ? 8 : 22, height: s.vertical ? 22 : 8, rx: 3, dataset: { link: l.id, index: s.index } }));
      }
    }
  }

  // ── the pad of actions beside a picked block ──────────────────────────────
  showPad() {
    this.showHandles();
    const ids = [...this.doc.selection].filter((id) => this.doc.node(id));
    if (ids.length !== 1 || this.drag) { this.padEl.hidden = true; return; }
    const n = this.doc.node(ids[0]), def = this.doc.def(n);
    if (!def) { this.padEl.hidden = true; return; }
    const b = box(n, def), r = this.svg.getBoundingClientRect(), p = this.screen({ x: b.x + b.w, y: b.y });
    clear(this.padEl);
    for (const a of PAD_ACTIONS) {
      if (a.id === 'off' && def.retired) continue;
      const bt = h('button', { class: 'fc-pad-btn', type: 'button', 'data-tip': a.id === 'off' && n.disabled ? 'Switch on' : a.title, onclick: (e) => { e.stopPropagation(); this.padAction(a.id, n); } });
      bt.appendChild(uiIcon(a.id === 'off' && n.disabled ? 'play' : a.icon, 14));
      this.padEl.appendChild(bt);
    }
    this.padEl.hidden = false;
    this.padEl.style.left = `${Math.round(p.x - r.left + 8)}px`;
    this.padEl.style.top = `${Math.round(p.y - r.top)}px`;
  }
  padAction(id, n) {
    const d = this.doc;
    if (id === 'append') return this.hooks.onAppend?.(n.id, d.def(n).out[0]?.id, null);
    if (id === 'connect') { this.setTool('connect'); return undefined; }
    if (id === 'runTo') return this.hooks.onRunTo?.(n.id);
    if (id === 'peek') return this.hooks.onOpen?.(n.id);
    if (id === 'note') { const b = box(n, d.def(n)); d.addNote(b.x, b.y - 70, 'Note'); return undefined; }
    if (id === 'colour') return this.hooks.onColour?.(n.id);
    if (id === 'off') { d.disable([n.id], !n.disabled); return undefined; }
    if (id === 'delete') { d.remove([n.id]); return undefined; }
    return undefined;
  }

  tip(text, e) {
    if (!text) { this.tipEl.hidden = true; return; }
    const r = this.el.getBoundingClientRect();
    this.tipEl.textContent = text;
    this.tipEl.hidden = false;
    this.tipEl.style.left = `${Math.min(r.width - 260, Math.max(8, (e?.clientX ?? r.left) - r.left + 14))}px`;
    this.tipEl.style.top = `${Math.max(8, (e?.clientY ?? r.top) - r.top + 18)}px`;
  }

  // ── the small map ─────────────────────────────────────────────────────────
  drawMini() {
    const c = this.mini, ctx = c.getContext('2d'), b = this.doc.bounds(30);
    const k = Math.min(c.width / b.w, c.height / b.h);
    const style = getComputedStyle(this.el), css = { getPropertyValue: (k) => style.getPropertyValue(k).trim() };
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = css.getPropertyValue('--bg2') || '#eef'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = css.getPropertyValue('--border2') || '#99a';
    ctx.lineWidth = 1;
    for (const [, pts] of this.lines || []) { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo((p.x - b.x) * k, (p.y - b.y) * k) : ctx.moveTo((p.x - b.x) * k, (p.y - b.y) * k))); ctx.stroke(); }
    ctx.fillStyle = css.getPropertyValue('--primary') || '#06a';
    for (const n of this.doc.nodes) { const q = box(n, this.doc.def(n)); ctx.fillRect((q.x - b.x) * k, (q.y - b.y) * k, Math.max(2, q.w * k), Math.max(2, q.h * k)); }
    const r = this.svg.getBoundingClientRect();
    ctx.strokeStyle = css.getPropertyValue('--text2') || '#345'; ctx.lineWidth = 1.5;
    ctx.strokeRect(((-this.view.x / this.view.k) - b.x) * k, ((-this.view.y / this.view.k) - b.y) * k, (r.width / this.view.k) * k, (r.height / this.view.k) * k);
    this.miniBox = { b, k };
  }
  miniJump(e) {
    if (!this.miniBox) return;
    const r = this.mini.getBoundingClientRect(), { b, k } = this.miniBox;
    const wx = (e.clientX - r.left) / k + b.x, wy = (e.clientY - r.top) / k + b.y;
    const v = this.svg.getBoundingClientRect();
    this.view = { ...this.view, x: v.width / 2 - wx * this.view.k, y: v.height / 2 - wy * this.view.k };
    this.apply();
  }

  /** The canvas as a standalone picture. */
  toSVG() {
    const b = this.doc.bounds(30), copy = this.svg.cloneNode(true);
    copy.querySelector('.fc-grid')?.remove();
    copy.querySelector('.fc-scene').setAttribute('transform', `translate(${-b.x} ${-b.y})`);
    copy.querySelectorAll('.fc-hints, .fc-port-hit, .fc-link-hit, .fc-seg').forEach((el) => el.remove());
    copy.setAttribute('width', Math.round(b.w)); copy.setAttribute('height', Math.round(b.h));
    copy.setAttribute('viewBox', `0 0 ${Math.round(b.w)} ${Math.round(b.h)}`);
    const style = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } })
      .filter((r2) => /\.fc-|:root/.test(r2.selectorText || '')).map((r2) => r2.cssText).join('\n');
    copy.insertBefore(h('defs', {}, h('style', { html: style })), copy.firstChild);
    return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}`;
  }
}

function defs() {
  const d = h('defs');
  const dots = h('pattern', { id: 'fc-dots', width: GRID * 2, height: GRID * 2, patternUnits: 'userSpaceOnUse' });
  dots.appendChild(h('circle', { class: 'fc-dot', cx: 1, cy: 1, r: 1 }));
  d.appendChild(dots);
  for (const [id, cls] of [['fc-arrow', 'fc-arrow-head'], ['fc-arrow-soft', 'fc-arrow-head soft']]) {
    const m = h('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    m.appendChild(h('path', { class: cls, d: 'M 0 1 L 9 5 L 0 9 z' }));
    d.appendChild(m);
  }
  return d;
}

const near = (el, what) => el?.closest?.(`[data-${what}]`)?.dataset?.[what] || null;

function unknownEl(n) {
  const g = h('g', { class: 'fc-node is-unknown', transform: `translate(${n.x} ${n.y})`, dataset: { node: n.id } });
  g.appendChild(h('rect', { class: 'fc-shell', x: 1.5, y: 1.5, width: 184, height: 68, rx: 10 }));
  g.appendChild(icon('warn', 14, 16));
  g.appendChild(h('text', { class: 'fc-name', x: 40, y: 30 }, `Unknown: ${n.type}`.slice(0, 26)));
  g.appendChild(h('text', { class: 'fc-sub', x: 14, y: 50 }, 'This project has no such block'));
  return g;
}
