/**
 * public/app/flow/model.js — the flow a canvas is showing: blocks, connections, selection, history.
 *
 * Geometry lives here too, so the canvas, the router and the minimap all agree where a block and its
 * ports are. Nothing in this file touches the page; it is plain data, and the tests run it in Node.
 */

export const SIZE = {
  task: { w: 184, h: 68 }, store: { w: 184, h: 72 }, gateway: { w: 72, h: 72 }, start: { w: 60, h: 60 }, end: { w: 60, h: 60 },
};
export const GRID = 10;
export const size = (def) => SIZE[def?.shape] || SIZE.task;

/** Where a block sits. x,y is its top-left corner. */
export const box = (node, def) => { const s = size(def); return { x: node.x, y: node.y, w: s.w, h: s.h, cx: node.x + s.w / 2, cy: node.y + s.h / 2 }; };

/** Ports are spread down the left (inputs) and right (outputs) edges. */
export function portAt(node, def, dir, id) {
  const list = dir === 'in' ? def.in : def.out, b = box(node, def), i = Math.max(0, list.findIndex((p) => p.id === id));
  const n = Math.max(1, list.length), step = b.h / (n + 1);
  return { x: dir === 'in' ? b.x : b.x + b.w, y: b.y + step * (i + 1), dir, id, index: i, port: list[i] || list[0] };
}
export const ports = (node, def, dir) => (dir === 'in' ? def.in : def.out).map((p) => portAt(node, def, dir, p.id));

export const fits = (a, b) => a === b || a === 'any' || b === 'any';
export const snap = (v) => Math.round(v / GRID) * GRID;
const uid = (prefix, taken) => { let i = 1; while (taken.has(`${prefix}${i}`)) i++; return `${prefix}${i}`; };

export function emptyFlow(name = 'Untitled flow') { return { version: 5, name, about: '', vars: {}, nodes: [], links: [], notes: [], groups: [] }; }

/** The document the canvas edits. Every change goes through here, so undo always works. */
export class FlowDoc {
  constructor(flow, catalog) {
    this.catalog = catalog;                       // Map(id → block description)
    this.flow = normalise(flow || emptyFlow(), catalog);
    this.past = []; this.future = []; this.listeners = new Set();
    this.selection = new Set(); this.dirty = false; this.lastLabel = '';
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(what = 'change') { for (const fn of [...this.listeners]) fn(what, this); }
  def(node) { return this.catalog.get(typeof node === 'string' ? node : node.type); }
  node(id) { return this.flow.nodes.find((n) => n.id === id); }
  link(id) { return this.flow.links.find((l) => l.id === id); }
  get nodes() { return this.flow.nodes; }
  get links() { return this.flow.links; }

  /** Runs `change` on a copy, then keeps the copy. `label` lets two quick drags fold into one undo step. */
  edit(label, change, { coalesce = false } = {}) {
    const before = JSON.stringify(this.flow);
    const draft = JSON.parse(before);
    const r = change(draft);
    if (r === false) return false;
    const after = JSON.stringify(draft);
    if (after === before) return false;
    if (coalesce && this.lastLabel === label && this.past.length) this.past[this.past.length - 1].after = after;
    else this.past.push({ label, before, after });
    if (this.past.length > 120) this.past.shift();
    this.future.length = 0; this.lastLabel = coalesce ? label : '';
    this.flow = JSON.parse(after); this.dirty = true;
    this.emit('change');
    return true;
  }

  undo() { this.lastLabel = ''; const step = this.past.pop(); if (!step) return false; this.future.push(step);this.flow = JSON.parse(step.before); this.dirty = true; this.keepSelection(); this.emit('change'); return step.label; }
  redo() { this.lastLabel = ''; const step = this.future.pop(); if (!step) return false; this.past.push(step);this.flow = JSON.parse(step.after); this.dirty = true; this.keepSelection(); this.emit('change'); return step.label; }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  keepSelection() { for (const id of [...this.selection]) if (!this.node(id) && !this.link(id)) this.selection.delete(id); }

  select(ids, add = false) { if (!add) this.selection.clear(); for (const id of [].concat(ids)) if (id) this.selection.add(id); this.emit('select'); }
  toggle(id) { if (this.selection.has(id)) this.selection.delete(id); else this.selection.add(id); this.emit('select'); }
  selectAll() { this.select([...this.flow.nodes.map((n) => n.id), ...this.flow.links.map((l) => l.id)]); }
  get selectedNodes() { return this.flow.nodes.filter((n) => this.selection.has(n.id)); }

  // ── blocks ────────────────────────────────────────────────────────────────
  add(type, x, y, params) {
    const def = this.catalog.get(type);
    if (!def) throw new Error(`There is no block called "${type}"`);
    const id = uid('n', new Set(this.flow.nodes.map((n) => n.id)));
    this.edit('Add a block', (f) => { f.nodes.push({ id, type, x: snap(x), y: snap(y), params: { ...(params || {}) } }); });
    this.select(id);
    return id;
  }

  /** Adds a block after `fromId` and connects the first ports that fit. */
  append(fromId, type, outPort) {
    const from = this.node(fromId), fdef = this.def(from), def = this.catalog.get(type);
    const out = (outPort && fdef.out.find((o) => o.id === outPort)) || fdef.out[0];
    const into = def.in.find((i) => out && fits(out.type, i.type)) || def.in[0];
    const b = box(from, fdef), lane = this.freeSpot(b.x + b.w + 90, b.y, size(def));
    const id = this.add(type, lane.x, lane.y);
    if (out && into) this.connect(fromId, out.id, id, into.id);
    return id;
  }

  /** A spot near (x,y) that no block and no note covers. */
  freeSpot(x, y, s) {
    const boxes = [...this.flow.nodes.map((n) => box(n, this.def(n))), ...(this.flow.notes || []).map((t) => ({ x: t.x, y: t.y, w: t.w || 240, h: t.h || 90 }))];
    const hit = (px, py) => boxes.some((b) => px < b.x + b.w + 16 && px + s.w + 16 > b.x && py < b.y + b.h + 16 && py + s.h + 16 > b.y);
    let px = snap(x), py = snap(y);
    for (let k = 0; k < 40 && hit(px, py); k++) py += s.h + 28;
    return { x: px, y: py };
  }

  move(ids, dx, dy, { coalesce = true } = {}) {
    const set = new Set([].concat(ids));
    return this.edit('Move', (f) => { for (const n of f.nodes) if (set.has(n.id)) { n.x = snap(n.x + dx); n.y = snap(n.y + dy); } for (const t of f.notes || []) if (set.has(t.id)) { t.x = snap(t.x + dx); t.y = snap(t.y + dy); } }, { coalesce });
  }
  place(id, x, y) { return this.edit('Move', (f) => { const n = f.nodes.find((q) => q.id === id); if (!n) return false; n.x = snap(x); n.y = snap(y); return undefined; }, { coalesce: true }); }

  remove(ids) {
    const set = new Set([].concat(ids));
    return this.edit(set.size > 1 ? 'Delete' : 'Delete one', (f) => {
      f.nodes = f.nodes.filter((n) => !set.has(n.id));
      f.notes = (f.notes || []).filter((n) => !set.has(n.id));
      f.links = f.links.filter((l) => !set.has(l.id) && f.nodes.some((n) => n.id === l.from) && f.nodes.some((n) => n.id === l.to));
    });
  }

  rename(id, name) { return this.edit('Rename', (f) => { const n = f.nodes.find((q) => q.id === id); if (!n) return false; if (name) n.name = name; else delete n.name; return undefined; }); }
  setParams(id, params) { return this.edit('Change a setting', (f) => { const n = f.nodes.find((q) => q.id === id); if (!n) return false; n.params = { ...n.params, ...params }; for (const [k, v] of Object.entries(params)) if (v === undefined) delete n.params[k]; return undefined; }, { coalesce: true }); }
  setNode(id, props) { return this.edit('Change a block', (f) => { const n = f.nodes.find((q) => q.id === id); if (!n) return false; Object.assign(n, props); for (const [k, v] of Object.entries(props)) if (v === undefined || v === null || v === false) delete n[k]; return undefined; }); }
  disable(ids, off) { const set = new Set([].concat(ids)); return this.edit(off ? 'Switch off' : 'Switch on', (f) => { for (const n of f.nodes) if (set.has(n.id)) { if (off) n.disabled = true; else delete n.disabled; } for (const l of f.links) if (set.has(l.id)) { if (off) l.disabled = true; else delete l.disabled; } }); }
  colour(ids, c) { const set = new Set([].concat(ids)); return this.edit('Colour', (f) => { for (const n of f.nodes) if (set.has(n.id)) { if (c) n.colour = c; else delete n.colour; } }); }

  // ── connections ───────────────────────────────────────────────────────────
  /** Says why this connection cannot be made, or null when it can. */
  why(fromId, out, toId, into) {
    const a = this.node(fromId), b = this.node(toId);
    if (!a || !b) return 'One of the blocks is gone';
    if (fromId === toId) return 'A block cannot feed itself';
    const ad = this.def(a), bd = this.def(b);
    const o = ad.out.find((p) => p.id === out), i = bd.in.find((p) => p.id === into);
    if (!o) return `${ad.name} has nothing to pass on`;
    if (!i) return `${bd.name} takes nothing in`;
    if (!fits(o.type, i.type)) return `${ad.name} gives a ${o.type}, and ${bd.name} needs a ${i.type}`;
    if (this.flow.links.some((l) => l.from === fromId && l.out === out && l.to === toId && l.in === into)) return 'That connection is already there';
    if (!i.many && this.flow.links.some((l) => l.to === toId && l.in === into)) return `"${i.label}" takes one connection`;
    if (this.reaches(toId, fromId)) return 'That would make a circle';
    return null;
  }
  reaches(from, to) {
    const seen = new Set([from]); const stack = [from];
    while (stack.length) { const id = stack.pop(); if (id === to) return true; for (const l of this.flow.links) if (l.from === id && !seen.has(l.to)) { seen.add(l.to); stack.push(l.to); } }
    return false;
  }
  connect(fromId, out, toId, into) {
    const no = this.why(fromId, out, toId, into);
    if (no) return no;
    const id = uid('l', new Set(this.flow.links.map((l) => l.id)));
    this.edit('Connect', (f) => { f.links.push({ id, from: fromId, out, to: toId, in: into }); });
    return null;
  }
  reconnect(id, { from, out, to, into }) {
    const l = this.link(id); if (!l) return 'That connection is gone';
    const next = { from: from || l.from, out: out || l.out, to: to || l.to, in: into || l.in };
    const others = this.flow.links.filter((x) => x.id !== id);
    const clash = others.some((x) => x.from === next.from && x.out === next.out && x.to === next.to && x.in === next.in);
    if (clash) return 'That connection is already there';
    const kept = this.flow.links; this.flow = { ...this.flow, links: others };
    const no = this.why(next.from, next.out, next.to, next.in);
    this.flow = { ...this.flow, links: kept };
    if (no) return no;
    this.edit('Move a connection', (f) => { const x = f.links.find((q) => q.id === id); Object.assign(x, { from: next.from, out: next.out, to: next.to, in: next.in }); delete x.bends; });
    return null;
  }
  bend(id, bends) { return this.edit('Bend a connection', (f) => { const l = f.links.find((q) => q.id === id); if (!l) return false; if (bends && bends.length) l.bends = bends.map((p) => ({ x: snap(p.x), y: snap(p.y) })); else delete l.bends; return undefined; }, { coalesce: true }); }

  /** Puts a block on a connection: a → new → b. */
  insertOn(linkId, type) {
    const l = this.link(linkId); if (!l) return null;
    const def = this.catalog.get(type), a = this.node(l.from), b = this.node(l.to);
    const o = this.def(a).out.find((p) => p.id === l.out), into = def.in.find((p) => fits(o.type, p.type)), outOf = def.out.find((p) => fits(p.type, this.def(b).in.find((q) => q.id === l.in).type));
    if (!into || !outOf) return `${def.name} does not fit between those two`;
    const mid = { x: (box(a, this.def(a)).x + box(b, this.def(b)).x) / 2, y: (box(a, this.def(a)).y + box(b, this.def(b)).y) / 2 };
    const id = uid('n', new Set(this.flow.nodes.map((n) => n.id))), l1 = uid('l', new Set(this.flow.links.map((x) => x.id)));
    this.edit('Insert a block', (f) => {
      f.nodes.push({ id, type, x: snap(mid.x), y: snap(mid.y), params: {} });
      const old = f.links.find((x) => x.id === linkId);
      old.to = id; old.in = into.id; delete old.bends;
      f.links.push({ id: `${l1}x`, from: id, out: outOf.id, to: b.id, in: l.in });
    });
    this.select(id);
    return null;
  }

  // ── notes and groups ──────────────────────────────────────────────────────
  addNote(x, y, text = 'Note') { const id = uid('t', new Set((this.flow.notes || []).map((n) => n.id))); this.edit('Add a note', (f) => { (f.notes ??= []).push({ id, x: snap(x), y: snap(y), w: 220, text }); }); return id; }
  setNote(id, text) { return this.edit('Change a note', (f) => { const n = (f.notes || []).find((q) => q.id === id); if (!n) return false; n.text = text; return undefined; }, { coalesce: true }); }
  setVars(vars) { return this.edit('Change the variables', (f) => { f.vars = { ...vars }; }); }
  setName(name) { return this.edit('Rename the flow', (f) => { f.name = name; }); }
  setAbout(about) { return this.edit('Describe the flow', (f) => { f.about = about; }, { coalesce: true }); }

  // ── copy and paste ────────────────────────────────────────────────────────
  copy(ids = [...this.selection]) {
    const set = new Set(ids), nodes = this.flow.nodes.filter((n) => set.has(n.id));
    const links = this.flow.links.filter((l) => set.has(l.from) && set.has(l.to));
    return { what: 'sansqrit-flow', nodes: JSON.parse(JSON.stringify(nodes)), links: JSON.parse(JSON.stringify(links)), notes: (this.flow.notes || []).filter((n) => set.has(n.id)) };
  }
  paste(clip, dx = 40, dy = 40) {
    if (!clip || clip.what !== 'sansqrit-flow' || !clip.nodes?.length) return [];
    const taken = new Set(this.flow.nodes.map((n) => n.id)), map = new Map(), fresh = [];
    for (const n of clip.nodes) { if (!this.catalog.get(n.type)) continue; const id = uid('n', taken); taken.add(id); map.set(n.id, id); fresh.push({ ...n, id, x: snap(n.x + dx), y: snap(n.y + dy) }); }
    const lids = new Set(this.flow.links.map((l) => l.id)), newLinks = [];
    for (const l of clip.links || []) { if (!map.has(l.from) || !map.has(l.to)) continue; const id = uid('l', lids); lids.add(id); newLinks.push({ ...l, id, from: map.get(l.from), to: map.get(l.to) }); }
    this.edit('Paste', (f) => { f.nodes.push(...fresh); f.links.push(...newLinks); });
    this.select(fresh.map((n) => n.id));
    return fresh.map((n) => n.id);
  }
  duplicate(ids = [...this.selection]) { return this.paste(this.copy(ids), 30, 30); }

  // ── tidying ───────────────────────────────────────────────────────────────
  /** Left-to-right layers, as a reader expects: every block sits right of everything it needs. */
  layout({ gapX = 90, gapY = 34, startX = 60, startY = 60 } = {}) {
    const depth = new Map(), nodes = this.flow.nodes;
    const into = (id) => this.flow.links.filter((l) => l.to === id && !l.disabled);
    const walk = (id, seen = new Set()) => {
      if (depth.has(id)) return depth.get(id);
      if (seen.has(id)) return 0;
      seen.add(id);
      const d = into(id).reduce((m, l) => Math.max(m, walk(l.from, seen) + 1), 0);
      depth.set(id, d); return d;
    };
    for (const n of nodes) walk(n.id);
    const lanes = new Map();
    for (const n of nodes) { const d = depth.get(n.id) || 0; if (!lanes.has(d)) lanes.set(d, []); lanes.get(d).push(n); }
    const widths = [...lanes.keys()].sort((a, b) => a - b).map((d) => Math.max(...lanes.get(d).map((n) => size(this.def(n)).w)));
    const order = (a, b) => { const pa = this.flow.links.find((l) => l.to === a.id), pb = this.flow.links.find((l) => l.to === b.id); const ya = pa ? this.node(pa.from)?.y ?? a.y : a.y, yb = pb ? this.node(pb.from)?.y ?? b.y : b.y; return ya - yb; };
    return this.edit('Tidy up', (f) => {
      let x = startX;
      [...lanes.keys()].sort((a, b) => a - b).forEach((d, k) => {
        let y = startY;
        for (const n of [...lanes.get(d)].sort(order)) { const t = f.nodes.find((q) => q.id === n.id); t.x = snap(x + (widths[k] - size(this.def(n)).w) / 2); t.y = snap(y); y += size(this.def(n)).h + gapY; }
        x += widths[k] + gapX;
      });
      for (const l of f.links) delete l.bends;
    });
  }

  align(how, ids = [...this.selection]) {
    const nodes = this.flow.nodes.filter((n) => ids.includes(n.id));
    if (nodes.length < 2) return false;
    const boxes = nodes.map((n) => box(n, this.def(n)));
    const left = Math.min(...boxes.map((b) => b.x)), right = Math.max(...boxes.map((b) => b.x + b.w));
    const top = Math.min(...boxes.map((b) => b.y)), bottom = Math.max(...boxes.map((b) => b.y + b.h));
    const midX = (left + right) / 2, midY = (top + bottom) / 2;
    return this.edit(`Line up ${how}`, (f) => {
      for (const n of nodes) {
        const t = f.nodes.find((q) => q.id === n.id), s = size(this.def(n));
        if (how === 'left') t.x = snap(left);
        if (how === 'right') t.x = snap(right - s.w);
        if (how === 'middle') t.x = snap(midX - s.w / 2);
        if (how === 'top') t.y = snap(top);
        if (how === 'bottom') t.y = snap(bottom - s.h);
        if (how === 'centre') t.y = snap(midY - s.h / 2);
      }
      if (how === 'spread across' || how === 'spread down') {
        const sorted = [...nodes].sort((a, b) => (how === 'spread across' ? a.x - b.x : a.y - b.y));
        const total = how === 'spread across' ? right - left : bottom - top;
        const used = sorted.reduce((m, n) => m + (how === 'spread across' ? size(this.def(n)).w : size(this.def(n)).h), 0);
        const gap = (total - used) / (sorted.length - 1);
        let at = how === 'spread across' ? left : top;
        for (const n of sorted) { const t = f.nodes.find((q) => q.id === n.id), s = size(this.def(n)); if (how === 'spread across') { t.x = snap(at); at += s.w + gap; } else { t.y = snap(at); at += s.h + gap; } }
      }
    });
  }

  /** Lines a dragged block up with its neighbours; returns the guides to draw. */
  guides(id, x, y) {
    const n = this.node(id); if (!n) return { x, y, lines: [] };
    const s = size(this.def(n)), lines = [], near = 6;
    let gx = x, gy = y;
    for (const o of this.flow.nodes) {
      if (o.id === id) continue;
      const b = box(o, this.def(o));
      for (const [mine, theirs, kind] of [[x, b.x, 'v'], [x + s.w / 2, b.cx, 'v'], [x + s.w, b.x + b.w, 'v']]) if (Math.abs(mine - theirs) <= near) { gx = x + (theirs - mine); lines.push({ kind, at: theirs }); }
      for (const [mine, theirs, kind] of [[y, b.y, 'h'], [y + s.h / 2, b.cy, 'h'], [y + s.h, b.y + b.h, 'h']]) if (Math.abs(mine - theirs) <= near) { gy = y + (theirs - mine); lines.push({ kind, at: theirs }); }
    }
    return { x: gx, y: gy, lines };
  }

  bounds(pad = 60) {
    const items = [...this.flow.nodes.map((n) => box(n, this.def(n))), ...(this.flow.notes || []).map((n) => ({ x: n.x, y: n.y, w: n.w || 220, h: 80 }))];
    if (!items.length) return { x: 0, y: 0, w: 800, h: 600 };
    const x = Math.min(...items.map((b) => b.x)), y = Math.min(...items.map((b) => b.y));
    const r = Math.max(...items.map((b) => b.x + b.w)), bm = Math.max(...items.map((b) => b.y + b.h));
    return { x: x - pad, y: y - pad, w: r - x + pad * 2, h: bm - y + pad * 2 };
  }

  /** Blocks that lead into this one, and blocks it leads to. */
  lineage(id) {
    const up = new Set(), down = new Set(), walk = (from, dir, into) => {
      const stack = [from];
      while (stack.length) { const at = stack.pop(); for (const l of this.flow.links) { const next = dir === 'up' ? (l.to === at ? l.from : null) : (l.from === at ? l.to : null); if (next && !into.has(next)) { into.add(next); stack.push(next); } } }
    };
    walk(id, 'up', up); walk(id, 'down', down);
    return { up, down, all: new Set([id, ...up, ...down]) };
  }

  toJSON() { return JSON.parse(JSON.stringify(this.flow)); }
}

/** Fills in what an older or hand-written file may be missing, and drops what makes no sense. */
export function normalise(flow, catalog) {
  const f = { version: 5, name: 'Untitled flow', about: '', vars: {}, notes: [], groups: [], ...flow };
  f.nodes = (f.nodes || []).filter((n) => n && n.id && n.type).map((n, i) => ({ ...n, x: Number.isFinite(n.x) ? n.x : 60 + i * 60, y: Number.isFinite(n.y) ? n.y : 60, params: n.params && typeof n.params === 'object' ? n.params : {} }));
  const ids = new Set(f.nodes.map((n) => n.id));
  f.links = (f.links || []).filter((l) => l && ids.has(l.from) && ids.has(l.to)).map((l, i) => ({ id: l.id || `l${i + 1}`, ...l }));
  if (catalog) for (const n of f.nodes) if (!catalog.get(n.type)) n.unknown = true;
  return f;
}
