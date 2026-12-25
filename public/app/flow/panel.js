/**
 * public/app/flow/panel.js — the settings panel on the right, and the results panel at the bottom.
 *
 * The settings panel shows one editor per setting of the block you have picked. Where a setting is a
 * column name, the choices come from the table that actually arrives at that block in the last run,
 * so you pick from real column names instead of typing them. The results panel shows what a block
 * gave back: the table, a chart, its notes, and the problems the canvas found.
 */
import { h, icon, clear, debounce, fmtNum } from '../ui.js';

const PLAIN = { text: 'text', number: 'number' };

export class Settings {
  /** hooks: { onParams(id, patch), onRename, onNode, onRunTo, onPeek, columnsFor(nodeId, portId) } */
  constructor(doc, hooks = {}) { this.doc = doc; this.hooks = hooks; }
  mount(host) { this.el = h('div', { class: 'fc-settings' }); host.appendChild(this.el); this.draw(); return this; }
  destroy() { this.el?.remove(); }

  draw() {
    if (!this.el) return;
    const ids = [...this.doc.selection].filter((id) => this.doc.node(id));
    clear(this.el);
    if (ids.length > 1) return this.many(ids);
    if (!ids.length) return this.aboutFlow();
    const node = this.doc.node(ids[0]), def = this.doc.def(node);
    if (!def) return this.el.appendChild(h('div', { class: 'fc-empty' }, h('p', {}, `This file asks for a block called "${node.type}", which this project does not have.`)));
    return this.one(node, def);
  }

  aboutFlow() {
    const f = this.doc.flow;
    const name = h('input', { class: 'input', value: f.name || '', placeholder: 'Name this flow' });
    name.addEventListener('input', debounce(() => this.doc.setName(name.value), 300));
    const about = h('textarea', { class: 'input', rows: 3, placeholder: 'What is this flow for?' }, f.about || '');
    about.addEventListener('input', debounce(() => this.doc.setAbout(about.value), 300));
    const vars = h('div', { class: 'fc-vars' });
    const drawVars = () => {
      clear(vars);
      const entries = Object.entries(f.vars || {});
      for (const [k, v] of entries) {
        const key = h('input', { class: 'input sm', value: k, 'aria-label': 'Name' }), val = h('input', { class: 'input sm', value: String(v), 'aria-label': 'Value' });
        const save = () => { const next = { ...this.doc.flow.vars }; delete next[k]; if (key.value.trim()) next[key.value.trim()] = val.value; this.doc.setVars(next); };
        key.addEventListener('change', save); val.addEventListener('change', save);
        vars.appendChild(h('div', { class: 'fc-var' }, key, val, h('button', { class: 'btn icon sm', type: 'button', 'data-tip': 'Remove', onclick: () => { const next = { ...this.doc.flow.vars }; delete next[k]; this.doc.setVars(next); } }, icon('x', 13))));
      }
      if (!entries.length) vars.appendChild(h('p', { class: 'small muted' }, 'None yet. A variable can be used in any setting as ${name}.'));
    };
    drawVars();
    this.el.append(
      h('div', { class: 'fc-panel-head' }, h('h3', {}, 'This flow')),
      field('Name', name),
      field('About', about),
      h('div', { class: 'fc-panel-head' }, h('h4', {}, 'Variables'), h('button', { class: 'btn sm', type: 'button', onclick: () => { this.doc.setVars({ ...this.doc.flow.vars, [`var${Object.keys(this.doc.flow.vars || {}).length + 1}`]: '' }); } }, 'Add')),
      vars,
      h('p', { class: 'small muted' }, `${this.doc.nodes.length} blocks, ${this.doc.links.length} connections.`),
    );
    return undefined;
  }

  many(ids) {
    const d = this.doc;
    this.el.append(
      h('div', { class: 'fc-panel-head' }, h('h3', {}, `${ids.length} blocks picked`)),
      h('div', { class: 'fc-row-btns' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.align('left') }, 'Left'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.align('middle') }, 'Centre'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.align('right') }, 'Right'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.align('top') }, 'Top'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.align('centre') }, 'Middle'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.align('bottom') }, 'Bottom'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.align('spread across') }, 'Spread across'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.align('spread down') }, 'Spread down'),
      ),
      h('div', { class: 'fc-row-btns' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.disable(ids, true) }, 'Switch off'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.disable(ids, false) }, 'Switch on'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => d.duplicate(ids) }, 'Duplicate'),
        h('button', { class: 'btn sm danger', type: 'button', onclick: () => d.remove(ids) }, 'Delete'),
      ),
    );
  }

  one(node, def) {
    const state = this.hooks.stateOf?.(node.id) || {};
    const head = h('div', { class: 'fc-panel-head' },
      h('div', { class: 'fc-panel-title' }, icon(def.icon, 16), h('h3', {}, node.name || def.name)),
      h('button', { class: 'btn icon sm', type: 'button', 'data-tip': 'Run up to here', onclick: () => this.hooks.onRunTo?.(node.id) }, icon('play', 14)),
    );
    const name = h('input', { class: 'input sm', value: node.name || '', placeholder: def.name, 'aria-label': 'Name on the canvas' });
    name.addEventListener('input', debounce(() => this.doc.rename(node.id, name.value.trim()), 300));
    this.el.append(head, h('p', { class: 'fc-about' }, def.about), field('Name on the canvas', name));
    if (def.retired) this.el.appendChild(h('div', { class: 'alert warn' }, h('strong', {}, 'This block does no work. '), node.params.why || def.retired));

    const advanced = [];
    for (const q of def.params) {
      const row = this.editor(node, def, q);
      if (!row) continue;
      if (q.advanced) advanced.push(row); else this.el.appendChild(row);
    }
    if (advanced.length) {
      const more = h('details', { class: 'fc-more' }, h('summary', {}, 'More settings'));
      more.append(...advanced);
      this.el.appendChild(more);
    }

    // how it behaves
    const onError = h('select', { class: 'input sm' },
      h('option', { value: 'stop' }, 'stop the whole flow'),
      h('option', { value: 'output' }, 'send the error on, and carry on'),
      h('option', { value: 'skip' }, 'skip what comes after it'));
    onError.value = node.onError || 'skip';
    onError.addEventListener('change', () => this.doc.setNode(node.id, { onError: onError.value === 'skip' ? undefined : onError.value }));
    const retries = h('input', { class: 'input sm', type: 'number', min: 0, max: 10, value: node.retries || 0 });
    retries.addEventListener('change', () => this.doc.setNode(node.id, { retries: Math.max(0, Math.min(10, Number(retries.value) || 0)) || undefined }));
    const off = h('input', { type: 'checkbox', checked: !!node.disabled });
    off.addEventListener('change', () => this.doc.disable([node.id], off.checked));
    const behave = h('details', { class: 'fc-more' }, h('summary', {}, 'When it goes wrong'),
      field('If this block fails', onError), field('Try again, at most', retries),
      h('label', { class: 'fc-check' }, off, h('span', {}, 'Switched off (its input passes straight through)')));
    this.el.appendChild(behave);

    if (state.error) this.el.appendChild(h('div', { class: 'alert err' }, state.error));
    for (const n of state.notes || []) this.el.appendChild(h('div', { class: 'alert info' }, n));

    const wiring = h('div', { class: 'fc-wiring' });
    for (const [dir, list] of [['Takes', def.in], ['Gives', def.out]]) {
      if (!list.length) continue;
      wiring.appendChild(h('h4', {}, dir));
      for (const p of list) wiring.appendChild(h('div', { class: 'fc-wire-row' }, h('span', { class: `fc-type-dot type-${p.type}` }), h('span', {}, p.label), h('span', { class: 'small muted' }, `${p.type}${p.optional ? ', optional' : ''}${p.many ? ', several' : ''}`)));
    }
    this.el.appendChild(wiring);
    return undefined;
  }

  /** One setting, drawn as the kind of control it is. */
  editor(node, def, q) {
    const value = node.params[q.id] !== undefined ? node.params[q.id] : q.default;
    if (q.when && !this.shows(node, def, q.when)) return null;
    const set = (v) => this.doc.setParams(node.id, { [q.id]: v });
    const cols = () => this.hooks.columnsFor?.(node.id, q.input || 'in') || [];

    if (q.type === 'bool') {
      const input = h('input', { type: 'checkbox', checked: !!value });
      input.addEventListener('change', () => set(input.checked));
      return h('label', { class: 'fc-check' }, input, h('span', {}, q.label), q.hint && h('span', { class: 'small muted' }, q.hint));
    }
    if (q.type === 'select') {
      const sel = h('select', { class: 'input sm' });
      for (const o of q.options || []) { const [v, label] = [].concat(o); sel.appendChild(h('option', { value: v }, label ?? v)); }
      sel.value = value ?? '';
      sel.addEventListener('change', () => set(sel.value));
      return field(q.label, sel, q.hint);
    }
    if (q.type === 'column') {
      const list = cols();
      const sel = h('select', { class: 'input sm' });
      sel.appendChild(h('option', { value: '' }, list.length ? 'Choose a column' : 'Run the flow to see the columns'));
      for (const c of list) sel.appendChild(h('option', { value: c }, c));
      if (value && !list.includes(value)) sel.appendChild(h('option', { value }, `${value} (not in the table)`));
      sel.value = value ?? '';
      sel.addEventListener('change', () => set(sel.value));
      const typed = h('input', { class: 'input sm', value: value ?? '', placeholder: 'or type a column name' });
      typed.addEventListener('change', () => set(typed.value));
      return field(q.label, h('div', { class: 'fc-pair' }, sel, typed), q.hint);
    }
    if (q.type === 'columns' || q.type === 'choices') {
      const list = q.type === 'choices' ? (q.options || []).map((o) => [].concat(o)[0]) : cols();
      const chosen = new Set(Array.isArray(value) ? value : String(value || '').split(',').map((s) => s.trim()).filter(Boolean));
      const wrap = h('div', { class: 'fc-checks' });
      for (const c of list) {
        const cb = h('input', { type: 'checkbox', checked: chosen.has(c) });
        cb.addEventListener('change', () => { if (cb.checked) chosen.add(c); else chosen.delete(c); set([...chosen]); });
        wrap.appendChild(h('label', { class: 'fc-check' }, cb, h('span', {}, c)));
      }
      for (const c of chosen) if (!list.includes(c)) wrap.appendChild(h('label', { class: 'fc-check' }, h('input', { type: 'checkbox', checked: true, onchange: () => { chosen.delete(c); set([...chosen]); } }), h('span', {}, `${c} (not in the table)`)));
      if (!wrap.children.length) wrap.appendChild(h('p', { class: 'small muted' }, 'Run the flow once to see the columns here.'));
      return field(q.label, wrap, q.hint ?? (q.type === 'columns' && !chosen.size ? 'Nothing picked means every column that fits.' : null));
    }
    if (q.type === 'rows') {
      const rows = Array.isArray(value) ? value.map((r) => ({ ...r })) : [];
      const wrap = h('div', { class: 'fc-rows' });
      const save = () => set(rows.filter((r) => Object.values(r).some((v) => v !== '' && v !== undefined)));
      const drawRows = () => {
        clear(wrap);
        rows.forEach((r, i) => {
          const line = h('div', { class: 'fc-rows-line' });
          for (const f of q.fields || []) {
            const opts = f.type === 'select' ? (f.options || []) : f.type === 'column' ? cols() : null;
            if (opts) {
              const sel = h('select', { class: 'input sm', 'aria-label': f.label });
              if (f.type === 'column') sel.appendChild(h('option', { value: '' }, 'column'));
              for (const o of opts) { const [v, label] = [].concat(o); sel.appendChild(h('option', { value: v }, label ?? v)); }
              if (r[f.id] && f.type === 'column' && !opts.includes(r[f.id])) sel.appendChild(h('option', { value: r[f.id] }, r[f.id]));
              sel.value = r[f.id] ?? (f.default ?? '');
              sel.addEventListener('change', () => { r[f.id] = sel.value; save(); });
              line.appendChild(sel);
            } else {
              const input = h('input', { class: 'input sm', type: PLAIN[f.type] || 'text', value: r[f.id] ?? (f.default ?? ''), placeholder: f.label, 'aria-label': f.label });
              input.addEventListener('change', () => { r[f.id] = input.value; save(); });
              line.appendChild(input);
            }
          }
          line.appendChild(h('button', { class: 'btn icon sm', type: 'button', 'data-tip': 'Remove', onclick: () => { rows.splice(i, 1); save(); drawRows(); } }, icon('x', 13)));
          wrap.appendChild(line);
        });
        wrap.appendChild(h('button', { class: 'btn sm', type: 'button', onclick: () => { rows.push(Object.fromEntries((q.fields || []).map((f) => [f.id, f.default ?? '']))); save(); drawRows(); } }, 'Add'));
      };
      drawRows();
      return field(q.label, wrap, q.hint);
    }
    if (q.type === 'code' || q.type === 'formula') {
      const area = h('textarea', { class: 'input mono', rows: q.type === 'formula' ? 2 : 5, spellcheck: 'false', placeholder: q.hint || '' }, value ?? '');
      area.addEventListener('input', debounce(() => set(area.value), 300));
      const names = q.type === 'formula' ? cols() : [];
      return field(q.label, h('div', {}, area, names.length ? h('div', { class: 'fc-cols-hint' }, 'Columns: ', ...names.slice(0, 24).map((c) => h('button', { class: 'fc-col-chip', type: 'button', onclick: () => { area.value += (area.value && !/[\s(]$/.test(area.value) ? ' ' : '') + c; set(area.value); } }, c))) : null), q.hint);
    }
    const input = h('input', { class: 'input sm', type: q.type === 'number' ? 'number' : 'text', value: value ?? '', min: q.min, max: q.max, step: q.step, placeholder: q.hint || '' });
    input.addEventListener('change', () => set(q.type === 'number' ? Number(input.value) : input.value));
    if (q.type === 'number') input.addEventListener('input', debounce(() => { if (input.value !== '') set(Number(input.value)); }, 400));
    else input.addEventListener('input', debounce(() => set(input.value), 400));
    return field(q.label, input, q.hint);
  }

  /** A setting may say it only shows when another setting has a certain value. */
  shows(node, def, when) {
    for (const [k, v] of Object.entries(when)) {
      const have = node.params[k] !== undefined ? node.params[k] : def.params.find((q) => q.id === k)?.default;
      const want = [].concat(v);
      if (!want.some((x) => String(x) === String(have))) return false;
    }
    return true;
  }
}
const field = (label, control, hint) => h('label', { class: 'fc-field' }, h('span', { class: 'fc-field-label' }, label), control, hint ? h('span', { class: 'fc-field-hint' }, hint) : null);

/** The panel at the bottom: what the blocks gave back, and what is wrong. */
export class Results {
  constructor(hooks = {}) { this.hooks = hooks; this.tab = 'data'; this.pick = null; this.result = null; this.log = []; this.problems = []; }
  mount(host) {
    this.el = h('div', { class: 'fc-results' });
    this.tabs = h('div', { class: 'fc-result-tabs' });
    this.body = h('div', { class: 'fc-result-body' });
    for (const [id, label] of [['data', 'Data'], ['chart', 'Chart'], ['log', 'Log'], ['problems', 'Problems']]) {
      this.tabs.appendChild(h('button', { class: ['fc-result-tab', id === this.tab && 'is-on'].filter(Boolean).join(' '), type: 'button', dataset: { tab: id }, onclick: () => { this.tab = id; this.draw(); } }, label, h('span', { class: 'fc-count', dataset: { for: id } })));
    }
    this.title = h('div', { class: 'fc-result-title small muted' }, 'Pick a block to see what it gave back');
    this.el.append(h('div', { class: 'fc-result-head' }, this.tabs, this.title), this.body);
    host.appendChild(this.el);
    this.draw();
    return this;
  }
  destroy() { this.el?.remove(); }
  setLog(lines) { this.log = lines; this.draw(); }
  setProblems(list) { this.problems = list; this.draw(); }
  /** `ports` is what one block gave: port id → preview. */
  show(name, ports, notes) {
    this.result = { name, ports: ports || {}, notes: notes || [] };
    const kinds = Object.values(this.result.ports).map((v) => v && v.kind);
    if (this.tab === 'problems' && kinds.length) this.tab = 'data';
    // Follow what the block actually gave back, so a chart block opens on its picture and a table on its rows.
    if (this.tab === 'chart' && kinds.length && !kinds.includes('chart')) this.tab = 'data';
    if (this.tab === 'data' && kinds.length && kinds.every((k) => k === 'chart')) this.tab = 'chart';
    this.draw();
  }

  draw() {
    if (!this.el) return;
    for (const b of this.tabs.children) b.classList.toggle('is-on', b.dataset.tab === this.tab);
    const counts = { data: Object.keys(this.result?.ports || {}).length || '', chart: Object.values(this.result?.ports || {}).filter((p) => p.kind === 'chart').length || '', log: this.log.length || '', problems: this.problems.length || '' };
    for (const c of this.tabs.querySelectorAll('.fc-count')) c.textContent = counts[c.dataset.for] === '' ? '' : String(counts[c.dataset.for]);
    this.title.textContent = this.result ? this.result.name : 'Pick a block to see what it gave back';
    clear(this.body);
    if (this.tab === 'problems') return this.drawProblems();
    if (this.tab === 'log') return this.drawLog();
    if (!this.result || !Object.keys(this.result.ports).length) { this.body.appendChild(h('div', { class: 'fc-empty' }, h('p', {}, 'Run the flow, or press the eye on a block, and what it gave back appears here.'))); return undefined; }
    const ports = Object.entries(this.result.ports).filter(([, v]) => (this.tab === 'chart' ? v.kind === 'chart' : v.kind !== 'chart'));
    if (!ports.length) { this.body.appendChild(h('div', { class: 'fc-empty' }, h('p', {}, this.tab === 'chart' ? 'This block made no chart. Connect a chart block to see one.' : 'This block gave only a chart.'))); return undefined; }
    for (const [id, v] of ports) this.body.appendChild(this.one(id, v, ports.length > 1));
    return undefined;
  }
  one(id, v, named) {
    const wrap = h('div', { class: 'fc-port-result' });
    if (named) wrap.appendChild(h('h4', {}, id));
    if (v.kind === 'table') {
      wrap.appendChild(h('div', { class: 'small muted' }, `${(v.total ?? v.rows.length).toLocaleString()} rows · ${v.columns.length} columns${v.cut ? ` · showing the first ${v.rows.length}` : ''}`));
      wrap.appendChild(tableEl(v));
      if (v.cut) wrap.appendChild(h('button', { class: 'btn sm', type: 'button', onclick: () => this.hooks.onMore?.(id) }, 'Show more rows'));
    } else if (v.kind === 'chart') {
      wrap.appendChild(h('div', { class: 'fc-chart', html: v.svg }));
    } else if (v.kind === 'circuit') {
      wrap.appendChild(h('div', { class: 'small muted' }, `${v.qubits} qubits · ${v.gates} gates · ${v.measures} measured${v.parameters?.length ? ` · open angles: ${v.parameters.join(', ')}` : ''}`));
      wrap.appendChild(h('pre', { class: 'fc-value' }, (v.circuit.ops || []).slice(0, 60).map((o) => `${o.gate} ${o.qubits.join(' ')}${o.params?.length ? ` : ${o.params.join(', ')}` : ''}`).join('\n')));
    } else {
      wrap.appendChild(h('pre', { class: 'fc-value' }, v.text ?? JSON.stringify(v.value, null, 2)));
    }
    return wrap;
  }
  drawLog() {
    if (!this.log.length) { this.body.appendChild(h('div', { class: 'fc-empty' }, h('p', {}, 'The log fills while a flow runs.'))); return undefined; }
    const list = h('div', { class: 'fc-log' });
    for (const line of this.log.slice(-400)) list.appendChild(h('div', { class: `fc-log-line is-${line.tone || 'info'}` }, h('span', { class: 'fc-log-at' }, line.at), h('span', {}, line.text)));
    this.body.appendChild(list);
    list.scrollTop = list.scrollHeight;
    return undefined;
  }
  drawProblems() {
    if (!this.problems.length) { this.body.appendChild(h('div', { class: 'fc-empty ok' }, icon('check', 20), h('p', {}, 'Nothing to fix. The flow is ready to run.'))); return undefined; }
    const list = h('div', { class: 'fc-problems' });
    for (const p of this.problems) list.appendChild(h('button', { class: `fc-problem is-${p.level}`, type: 'button', onclick: () => this.hooks.onGo?.(p) }, icon(p.level === 'error' ? 'warn' : 'info', 14), h('span', {}, p.text)));
    this.body.appendChild(list);
    return undefined;
  }
}

/** A preview table, with the numbers lined up on the right. */
export function tableEl(v) {
  const t = h('table', { class: 'fc-table' });
  const numeric = v.columns.map((_, i) => v.rows.some((r) => typeof r[i] === 'number') && v.rows.every((r) => r[i] === null || typeof r[i] === 'number'));
  t.appendChild(h('thead', {}, h('tr', {}, ...v.columns.map((c, i) => h('th', { class: numeric[i] ? 'num' : '' }, String(c))))));
  const body = h('tbody');
  for (const r of v.rows) body.appendChild(h('tr', {}, ...r.map((cell, i) => h('td', { class: [numeric[i] ? 'num' : '', cell === null && 'is-null'].filter(Boolean).join(' ') }, cell === null ? '—' : typeof cell === 'number' ? fmtNum(cell) : String(cell)))));
  t.appendChild(body);
  return h('div', { class: 'fc-table-wrap' }, t);
}
