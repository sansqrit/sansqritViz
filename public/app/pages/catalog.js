/** Catalog: everything you can build with: gates, algorithm templates, device targets, simulator backends, flow blocks. */
import { h, icon, btn, tag, table, tabs, mount, empty, debounce, modal, css, alertBox } from '../ui.js';
import * as charts from '../charts.js';
import { GATES, GATE_GROUPS, opMatrix } from '/core/gates.js';

css('catalog', `.cat-gate{width:34px;height:26px;border-radius:4px;color:#fff;font:600 11px var(--font);display:inline-flex;align-items:center;justify-content:center}`);
const TABS = [['gates', 'Gates'], ['algorithms', 'Algorithms'], ['devices', 'Devices'], ['backends', 'Simulators'], ['blocks', 'Flow blocks']];

export default {
  async mount(el, ctx, params) {
    let tab = TABS.some(t => t[0] === params.tab) ? params.tab : 'gates', q = '';
    const body = h('div', { class: 'page-scroll' });
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search the catalog', style: 'width:260px', 'aria-label': 'Search the catalog', oninput: debounce(() => { q = search.value.toLowerCase().trim(); render(); }, 150) });
    el.append(h('div', { class: 'page-head' }, h('h1', 'Catalog'), h('div', { class: 'toolbar', style: 'margin-left:auto' }, search)),
      h('div', { style: 'padding:0 24px;border-bottom:1px solid var(--border)' }, tabs(TABS, tab, (t) => { tab = t; history.replaceState(null, '', '#/catalog?tab=' + t); render(); })), body);
    const hit = (...texts) => !q || texts.some(t => String(t || '').toLowerCase().includes(q));
    const cache = {};
    const load = async (key, fn) => { if (!(key in cache)) { try { cache[key] = await fn(); } catch (e) { cache[key] = { error: e.message }; } } return cache[key]; };

    async function render() {
      const my = tab;
      if (tab === 'gates') {
        const rows = Object.values(GATES).filter(g => !g.hidden && hit(g.id, g.name, g.label, g.group));
        return void mount(body, h('div', { class: 'card' }, table([
          { label: '', width: '54px', render: (g) => h('span', { class: 'cat-gate', style: `background:var(--g-${g.group})` }, g.label.length > 4 ? g.label.slice(0, 4) : g.label) },
          { label: 'Gate', render: (g) => h('span', { style: 'font-weight:500' }, g.name) },
          { label: 'Id', mono: true, key: 'id' },
          { label: 'Qubits', num: true, render: (g) => g.nq || 'any' },
          { label: 'Parameters', render: (g) => h('span', { class: 'muted' }, g.params.join(', ')) },
          { label: 'Group', render: (g) => h('span', { class: 'muted' }, (GATE_GROUPS.find(x => x.id === g.group) || { name: g.group }).name) },
          { label: 'Properties', render: (g) => h('span', { class: 'row gap4' }, g.clifford && tag('Clifford', 'green'), g.diagonal && tag('diagonal'), g.hermitian && tag('self-inverse'), g.kind !== 'unitary' && tag(g.kind, 'orange')) },
        ], rows, { onRow: gateDetail, empty: 'No gates match.' })));
      }
      if (tab === 'algorithms') {
        const m = await load('alg', () => ctx.core('algorithms')); if (my !== tab) return;
        if (m.error) return void mount(body, alertBox('warn', 'The algorithm library is not available: ' + m.error));
        const rows = m.listAlgorithms().filter(a => hit(a.name, a.category, a.summary, a.id));
        return void mount(body, h('div', { class: 'card' }, table([
          { label: 'Template', render: (a) => h('span', { style: 'font-weight:500' }, a.name) },
          { label: 'Category', render: (a) => tag(a.category) },
          { label: 'What it shows', render: (a) => h('span', { class: 'muted' }, a.summary) },
          { label: 'Parameters', num: true, render: (a) => (a.params || []).length },
        ], rows, { onRow: (a) => ctx.nav('algorithms', { id: a.id }), empty: 'No templates match.' })));
      }
      if (tab === 'devices') {
        const m = await load('dev', () => ctx.core('devices')); if (my !== tab) return;
        if (m.error) return void mount(body, alertBox('warn', 'The device catalogue is not available: ' + m.error));
        const rows = (Array.isArray(m.DEVICES) ? m.DEVICES : Object.values(m.DEVICES)).filter(d => hit(d.name, d.family, d.id, d.description));
        return void mount(body, alertBox('', 'These are generic profiles of device families. Topologies and gate sets are typical of each family; durations and error rates are round illustrative numbers, not calibration data of any real machine.'),
          h('div', { class: 'card', style: 'margin-top:12px' }, table([
            { label: 'Target', render: (d) => h('span', { style: 'font-weight:500' }, d.name) },
            { label: 'Family', render: (d) => tag(d.family) },
            { label: 'Qubits', num: true, key: 'qubits' },
            { label: 'Couplings', num: true, render: (d) => (d.edges || []).length },
            { label: 'Native gates', render: (d) => h('span', { class: 'mono small' }, (Array.isArray(d.basis) ? d.basis : (d.basis && d.basis.gates) || []).join(' ')) },
          ], rows, { onRow: (d) => deviceDetail(d, m), empty: 'No devices match.' })));
      }
      if (tab === 'backends') {
        const m = await load('plan', () => ctx.core('planner')); if (my !== tab) return;
        if (m.error) return void mount(body, alertBox('warn', 'The planner is not available: ' + m.error));
        const rows = m.BACKENDS.filter(b => hit(b.name, b.id, b.description));
        return void mount(body, h('div', { class: 'grid c2' }, rows.map(b => h('div', { class: 'card pad' },
          h('div', { class: 'row gap4', style: 'margin-bottom:6px' }, h('span', { style: 'font-weight:600;font-size:14px' }, b.name), tag(b.exact ? 'exact' : 'approximate', b.exact ? 'green' : 'orange'), b.supportsNoise && tag('noise', 'purple')),
          h('div', { class: 'small', style: 'margin-bottom:8px' }, b.description),
          h('div', { class: 'kv small' }, h('div', { class: 'muted' }, 'Qubit limit'), h('div', String(b.maxQubits)), h('div', { class: 'muted' }, 'Memory'), h('div', b.memory))))),
          h('div', { style: 'margin-top:16px' }, btn('Open the planner', { icon: 'noise', kind: 'primary', onClick: () => ctx.nav('simulators') })));
      }
      if (tab === 'blocks') {
        const r = await load('blocks', () => ctx.api.get('/api/v4/blocks')); if (my !== tab) return;
        if (r.error) return void mount(body, alertBox('warn', 'Could not load the block registry: ' + r.error));
        const all = r.blocks || [];
        const rows = all.filter(b => hit(b.label, b.id, b.cat, b.info));
        const cats = new Set(all.map(b => b.cat));
        return void mount(body, h('div', { class: 'small muted', style: 'margin-bottom:10px' }, `${all.length} blocks in ${cats.size} categories for the Flow Canvas. ${q ? `${rows.length} match.` : ''}`),
          h('div', { class: 'card' }, table([
            { label: 'Block', render: (b) => h('span', { class: 'row gap4' }, h('span', { style: `width:8px;height:8px;border-radius:2px;background:${/^#[0-9a-f]{3,8}$/i.test(b.color || '') ? b.color : 'var(--border2)'};flex:none` }), h('span', { style: 'font-weight:500' }, b.label)) },
            { label: 'Category', render: (b) => h('span', { class: 'muted' }, String(b.cat || '').replace(/_/g, ' ')) },
            { label: 'Description', render: (b) => h('span', { class: 'muted small' }, String(b.info || '').slice(0, 150)) },
            { label: 'Inputs', num: true, render: (b) => (b.params || []).length },
          ], rows.slice(0, 300), { empty: 'No blocks match.' })),
          rows.length > 300 ? h('div', { class: 'small muted', style: 'margin-top:8px' }, `Showing 300 of ${rows.length}. Search to narrow the list.`) : null,
          h('div', { style: 'margin-top:14px' }, btn('Open the Flow Canvas', { icon: 'flow', onClick: () => ctx.nav('flow') })));
      }
    }
    function gateDetail(g) {
      let matrix = null;
      if (g.kind === 'unitary' && g.nq && g.nq <= 3) { try { const m = opMatrix({ gate: g.id, qubits: Array.from({ length: g.nq }, (_, i) => i), params: g.params.map(() => Math.PI / 2) }); const d = 1 << g.nq; matrix = h('div', h('div', { class: 'small muted', style: 'margin:10px 0 6px' }, g.params.length ? `Matrix with ${g.params.join(' = ')} = π/2` : 'Matrix'), h('div', { class: 'row', style: 'gap:18px;align-items:flex-start' }, charts.heatmap({ rows: d, cols: d, get: (r, c) => [m[2 * (r * d + c)], m[2 * (r * d + c) + 1]] }, { maxSize: 180, cell: 40 }), h('table', { style: 'border-collapse:collapse;font:11px var(--mono)' }, Array.from({ length: d }, (_, r) => h('tr', Array.from({ length: d }, (_, c) => h('td', { style: 'border:1px solid var(--border);padding:3px 6px;text-align:right' }, charts.fmtC(m[2 * (r * d + c)], m[2 * (r * d + c) + 1], 3)))))))); } catch { /* no matrix */ } }
      modal({ title: `${g.name} (${g.id})`, body: h('div', h('div', { class: 'kv' }, h('div', { class: 'muted' }, 'Qubits'), h('div', g.nq ? String(g.nq) : 'variable'), h('div', { class: 'muted' }, 'Parameters'), h('div', g.params.join(', ') || 'none'),
        g.ctrl ? h('div', { class: 'muted' }, 'Structure') : null, g.ctrl ? h('div', `${g.ctrl} control${g.ctrl > 1 ? 's' : ''} on ${GATES[g.base].name}; controls come first in the qubit list`) : null), matrix,
        h('div', { class: 'small muted', style: 'margin-top:10px' }, 'Basis order: the first listed qubit is the least significant bit.')), actions: [{ label: 'Close' }] });
    }
    function deviceDetail(d, m) {
      const n = d.qubits, edges = d.edges || [];
      const nodes = Array.from({ length: n }, (_, i) => ({ id: i, label: n <= 40 ? String(i) : '', ...(d.coords && d.coords[i] ? { x: d.coords[i][0], y: d.coords[i][1] } : {}) }));
      let graph;
      try { graph = n <= 160 ? charts.graphView(nodes, edges.map(([a, b]) => [a, b]), { size: 380 }) : h('div', { class: 'small muted' }, `${n} qubits: too large to draw here.`); } catch (e) { graph = h('div', { class: 'small muted' }, 'Could not draw the coupling map: ' + e.message); }
      let lines = [];
      try { if (m.describeTarget) { const t = m.describeTarget(m.makeTarget ? m.makeTarget(d.id) : d); lines = Array.isArray(t) ? t : typeof t === 'string' ? t.split('\n') : Object.entries(t).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`); } } catch { /* description optional */ }
      modal({ title: d.name, wide: true, body: h('div', { class: 'row', style: 'gap:20px;align-items:flex-start' }, h('div', { style: 'flex:none' }, graph), h('div', { class: 'grow small' }, h('p', d.description), lines.length ? h('ul', { style: 'margin-left:18px' }, lines.slice(0, 14).map(l => h('li', String(l)))) : null)),
        actions: [{ label: 'Close' }, { label: 'Use in Transpiler', kind: 'primary', onClick: (close) => { close(); ctx.nav('transpiler', { device: d.id }); } }] });
    }
    void icon; void empty;
    await render();
  },
};
