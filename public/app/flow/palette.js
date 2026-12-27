/**
 * public/app/flow/palette.js — the tools down the left edge, and the list of blocks.
 *
 * The tool column holds the few things a pointer can be doing (pick, hand, lasso, connect) and one
 * button per group of blocks. A group opens a list you can search; a block is added by clicking it
 * or by dragging it onto the canvas — onto a connection to put it in the middle of one.
 */
import { h, icon, clear, debounce } from '../ui.js';

const GROUP_ICON = {
  Sources: 'data', Rows: 'filter', Columns: 'table', Combine: 'link', Summarise: 'chart', Quality: 'shield', Learn: 'flask', Plan: 'jobs',
  Circuits: 'circuit', Algorithms: 'algo', Run: 'play', 'Quantum studies': 'sphere', Charts: 'chart', Outputs: 'save', Flow: 'flow', BPMN: 'bpmn', Engine: 'cpu',
};
const TOOLS = [
  { id: 'pick', icon: 'box', title: 'Pick and move  (V)' },
  { id: 'hand', icon: 'user', title: 'Move the canvas  (H, or hold Alt)' },
  { id: 'lasso', icon: 'grid', title: 'Pick several  (L)' },
  { id: 'connect', icon: 'link', title: 'Draw a connection  (C)' },
];

export class Palette {
  constructor(blocks, hooks = {}) {
    this.blocks = blocks; this.hooks = hooks; this.open = null;
    this.groups = new Map();
    for (const b of blocks.values()) { const g = b.native ? 'Engine' : b.group; if (!this.groups.has(g)) this.groups.set(g, []); this.groups.get(g).push(b); }
  }

  mount(host) {
    this.el = h('div', { class: 'fc-palette' });
    this.bar = h('div', { class: 'fc-tools' });
    for (const t of TOOLS) {
      const b = h('button', { class: ['fc-tool', t.id === 'pick' && 'is-on'].filter(Boolean).join(' '), type: 'button', title: t.title, 'aria-label': t.title, 'data-tip': t.title, dataset: { tool: t.id }, onclick: () => this.hooks.onTool?.(t.id) });
      b.appendChild(icon(t.icon, 16)); this.bar.appendChild(b);
    }
    this.bar.appendChild(h('div', { class: 'fc-tools-gap' }));
    const search = h('button', { class: 'fc-tool', type: 'button', title: 'Find a block  (/)', 'aria-label': 'Find a block', 'data-tip': 'Find a block  (/)', onclick: () => this.show(null, true) });
    search.appendChild(icon('search', 16)); this.bar.appendChild(search);
    for (const g of this.groups.keys()) {
      const tip = `${g} — ${this.groups.get(g).length} blocks`;
      const b = h('button', { class: 'fc-tool', type: 'button', title: tip, 'aria-label': tip, 'data-tip': tip, dataset: { group: g }, onclick: () => this.show(g) });
      b.appendChild(icon(GROUP_ICON[g] || 'box', 16)); this.bar.appendChild(b);
    }
    this.list = h('div', { class: 'fc-flyout', hidden: true });
    this.el.append(this.bar, this.list);
    host.appendChild(this.el);
    document.addEventListener('pointerdown', this.away = (e) => { if (!this.el.contains(e.target)) this.hide(); });
    return this;
  }
  destroy() { document.removeEventListener('pointerdown', this.away); this.el?.remove(); }
  setTool(tool) { for (const b of this.bar.children) if (b.dataset?.tool) b.classList.toggle('is-on', b.dataset.tool === tool); }

  hide() { this.list.hidden = true; this.open = null; for (const b of this.bar.children) b.classList?.remove('is-open'); }

  show(group, all = false) {
    if (this.open === (group || '*') && !this.list.hidden) return this.hide();
    this.open = group || '*';
    for (const b of this.bar.children) if (b.dataset) b.classList.toggle('is-open', b.dataset.group === group);
    clear(this.list);
    const box = h('input', { class: 'input fc-find', type: 'search', placeholder: group ? `Search ${group.toLowerCase()}…` : 'Search every block…', 'aria-label': 'Search blocks' });
    const results = h('div', { class: 'fc-flyout-list' });
    const draw = () => {
      const q = box.value.trim().toLowerCase();
      const pool = group && !q ? this.groups.get(group) : [...this.blocks.values()].filter((b) => (!group || q ? true : b.group === group));
      const hits = pool.filter((b) => !q || b.name.toLowerCase().includes(q) || b.id.includes(q.replace(/\s+/g, '_')) || b.about.toLowerCase().includes(q) || b.group.toLowerCase().includes(q))
        .sort((a, b) => (q ? score(b, q) - score(a, q) : 0)).slice(0, 160);
      clear(results);
      if (!hits.length) results.appendChild(h('div', { class: 'fc-flyout-empty' }, 'No block matches that. Try a word from what you want to do, like “join”, “chart” or “noise”.'));
      let last = '';
      for (const b of hits) {
        if (!group || q) { const g = b.native ? 'Engine' : b.group; if (g !== last) { results.appendChild(h('div', { class: 'fc-flyout-group' }, g)); last = g; } }
        results.appendChild(this.item(b));
      }
      if (hits.length === 160) results.appendChild(h('div', { class: 'fc-flyout-empty' }, 'More blocks match. Type a little more to narrow it down.'));
    };
    box.addEventListener('input', debounce(draw, 80));
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { this.hide(); this.hooks.onClose?.(); }
      if (e.key === 'Enter') { const first = results.querySelector('.fc-chip'); if (first) { this.hooks.onAdd?.(first.dataset.block); this.hide(); } }
      if (e.key === 'ArrowDown') { results.querySelector('.fc-chip')?.focus(); e.preventDefault(); }
    });
    this.list.append(box, results);
    this.list.hidden = false;
    draw();
    box.focus();
    return undefined;
  }

  item(b) {
    const chip = h('button', { class: 'fc-chip', type: 'button', draggable: 'true', dataset: { block: b.id }, title: `${b.about}\n\nIn: ${b.in.map((p) => `${p.label} (${p.type})`).join(', ') || 'nothing'}\nOut: ${b.out.map((p) => `${p.label} (${p.type})`).join(', ') || 'nothing'}` });
    chip.appendChild(icon(b.icon, 15));
    chip.appendChild(h('span', { class: 'fc-chip-name' }, b.name));
    chip.appendChild(h('span', { class: 'fc-chip-about' }, b.about));
    if (b.retired) chip.appendChild(h('span', { class: 'tag warn' }, 'old'));
    chip.addEventListener('click', () => { this.hooks.onAdd?.(b.id); this.hide(); });
    chip.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/sansqrit-block', b.id); e.dataTransfer.effectAllowed = 'copy'; this.hide(); });
    return chip;
  }
}
const score = (b, q) => (b.name.toLowerCase().startsWith(q) ? 100 : 0) + (b.name.toLowerCase().includes(q) ? 50 : 0) + (b.id.includes(q) ? 20 : 0) + (b.native ? -10 : 0);

/** The list of blocks that fit what a given output gives, for "add the next block". */
export function nextBlocks(blocks, type) {
  const out = [];
  for (const b of blocks.values()) { if (b.retired) continue; const i = b.in.find((p) => p.type === type || p.type === 'any' || type === 'any'); if (i) out.push(b); }
  return out.sort((a, b) => (a.native ? 1 : 0) - (b.native ? 1 : 0) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}
