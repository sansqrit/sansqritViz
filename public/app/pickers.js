/** Shared controls used by the analysis pages: a circuit source picker and small layout helpers. */
import { h, btn, select, mount, tag, toast, css } from './ui.js';
import { circuitPreview } from './circuit_canvas.js';

css('pk', `.pk-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;align-items:end;margin-bottom:12px}
.pk-card{margin-bottom:16px}.pk-pad{padding:14px 16px;overflow:auto}.pk-text{width:100%;min-height:90px;font-family:var(--mono,monospace);font-size:12px}`);

export const card = (title, ...kids) => h('div', { class: 'card pk-card' }, h('div', { class: 'card-head' }, title), h('div', { class: 'pk-pad' }, kids));
export const grid = (...kids) => h('div', { class: 'pk-grid' }, kids);
export const num = (value, attrs = {}) => h('input', { class: 'input', type: 'number', value, step: 'any', ...attrs });
export const page = (title, ...kids) => [h('div', { class: 'page-head' }, h('h1', title)), h('div', { class: 'page-scroll' }, kids)];

/** → { el, get() → circuit JSON } */
export async function circuitPicker(ctx, opts = {}) {
  const [alg, qasm, circuitMod] = await Promise.all([ctx.core('algorithms'), ctx.core('qasm'), ctx.core('circuit')]);
  let current = null;
  const info = h('div');
  const show = (c, source) => {
    current = typeof c.toJSON === 'function' ? c.toJSON() : c;
    let diagram = null;
    if (current.qubits <= 24 && current.ops.length <= 200) { try { diagram = circuitPreview(current); } catch { diagram = null; } }
    mount(info, h('div', { class: 'row gap4', style: 'margin:8px 0' }, h('b', current.name || 'circuit'), tag(`${current.qubits} qubits`, 'blue'), tag(`${current.ops.length} operations`), h('span', { class: 'small muted' }, source)), diagram);
  };
  const algos = alg.listAlgorithms();
  const example = select([['', 'Choose an example…'], ...algos.map(a => [a.id, a.name])], '', (id) => {
    if (!id) return;
    try {
      const a = algos.find(x => x.id === id);
      const c = alg.buildAlgorithm(id, Object.fromEntries((a.params || []).map(x => [x.name, x.default])));
      const bindings = c.meta && c.meta.bindings;
      show(bindings ? c.bind(bindings) : c, 'Built-in example');
    } catch (e) { toast(e.message, 'err'); }
  });
  const text = h('textarea', { class: 'input pk-text', placeholder: 'Or paste OpenQASM 2/3 or circuit JSON here, then press Load' });
  const load = btn('Load pasted text', { onClick: () => {
    const src = text.value.trim();
    if (!src) return;
    try {
      const c = src.startsWith('{') ? circuitMod.Circuit.from(JSON.parse(src)) : qasm.fromQasm(src);
      const circuit = c.circuit || c;
      circuitMod.Circuit.from(circuit).validate();
      show(circuit, 'Pasted');
    } catch (e) { toast(e.message, 'err', 6000); }
  } });
  const handoff = ctx.store.get('handoff', null);
  if (handoff && handoff.circuit) show(handoff.circuit, 'Sent from ' + handoff.from);
  else if (opts.initial) show(opts.initial, 'Default');
  const el = h('div', h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' }, example, load), text, info);
  return { el, get: () => { if (!current) throw new Error('Choose or paste a circuit first'); return current; }, set: show };
}
