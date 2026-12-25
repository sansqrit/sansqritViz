/** One block for every operation of the native engine. Its settings come from the operation's own example. */
import { FlowError, isNull, isTable, toObjects, parseJSON } from '../table.js';
import { toCSV } from '../services.js';
import { Circuit } from '../../core/circuit.js';
import { at, tableOf } from './output.js';

const words = (s) => { const t = s.replace(/_/g, ' '); return t[0].toUpperCase() + t.slice(1); };
const isCircuit = (v) => v && typeof v === 'object' && Array.isArray(v.ops) && typeof v.qubits === 'number';
const short = (s) => { const t = String(s).split(/(?<=\.)\s/)[0]; return t.length > 190 ? `${t.slice(0, 187)}…` : t; };
/** The largest list of records inside a result, so that every result has a sensible table. */
export function bestTable(v) {
  let best = null; const see = (x, d) => { if (!x || typeof x !== 'object' || d > 4) return; if (Array.isArray(x)) { if (x.length && x.every((o) => o && typeof o === 'object' && !Array.isArray(o)) && (!best || x.length > best.length)) best = x; if (d < 3) for (const o of x.slice(0, 5)) see(o, d + 1); return; } for (const o of Object.values(x)) see(o, d + 1); };
  see(v, 0); return tableOf(best && best.length > 1 ? best : v);
}
export function nativeBlock(op) {
  const ex = op.example || {}, circuits = Object.entries(ex).filter(([, v]) => isCircuit(v)).map(([k]) => k), rowKeys = Object.entries(ex).filter(([, v]) => Array.isArray(v) && v.length && v.every((r) => r && typeof r === 'object' && !Array.isArray(r))).map(([k]) => k), csv = typeof ex.csv === 'string', takes = [...(csv ? ['csv'] : []), ...rowKeys];
  const params = Object.entries(ex).map(([k, v]) => {
    const p = { id: `x_${k}`, label: words(k) };
    if (typeof v === 'number') return { ...p, type: 'number', default: v }; if (typeof v === 'boolean') return { ...p, type: 'bool', default: v };
    if (typeof v === 'string') return { ...p, type: v.includes('\n') || v.length > 60 ? 'code' : 'text', default: v };
    return { ...p, type: 'code', json: true, default: JSON.stringify(v, null, JSON.stringify(v).length > 70 ? 2 : 0), ...(circuits.includes(k) ? { hint: 'Not used when a circuit is connected' } : {}) };
  });
  return {
    id: `engine_${op.name}`, name: words(op.name), group: `Engine: ${op.group}`, icon: 'cpu', shape: 'task', native: op.name, slow: true, about: short(op.summary), more: op.summary,
    in: [...circuits.map((k) => ({ id: `c_${k}`, type: 'circuit', label: words(k), optional: true })), ...(takes.length ? [{ id: 'table', type: 'table', label: 'Rows', optional: true }] : []), { id: 'extra', type: 'value', label: 'More settings', optional: true, many: true }],
    out: [{ id: 'out', type: 'table', label: 'Table' }, { id: 'value', type: 'value', label: 'Full result' }],
    params: [...params, ...(takes.length > 1 ? [{ id: 'table_to', label: 'Connected rows go to', type: 'select', options: takes, default: takes[0], advanced: true }] : []), { id: 'more', label: 'More settings (JSON)', type: 'code', json: true, default: '', advanced: true, hint: 'Extra or changed settings, for example {"seed": 2}' }, { id: 'part', label: 'Part shown as the table', type: 'text', default: '', advanced: true, hint: 'For example points. Empty means the longest list' }],
    run: async ({ in: i, p, services, node, vars }) => {
      const args = {}; for (const [k, v] of Object.entries(ex)) { const raw = p[`x_${k}`]; if (isNull(raw) && typeof v !== 'string') continue; args[k] = typeof v === 'object' && v !== null ? parseJSON(raw, words(k)) : raw; }
      for (const k of circuits) if (i[`c_${k}`]) { const c = Circuit.from(i[`c_${k}`].circuit); const open = c.parameters(); if (open.length) throw new FlowError(`The circuit still has open parameters: ${open.join(', ')}`); args[k] = c.toJSON(); }
      if (i.table) { const k = p.table_to || takes[0]; args[k] = k === 'csv' ? toCSV(i.table) : toObjects(i.table); }
      for (const v of i.extra || []) if (v && typeof v === 'object' && !Array.isArray(v) && !v.gate_model) Object.assign(args, v); else throw new FlowError('"More settings" needs a JSON object');
      if (!isNull(p.more)) { const m = parseJSON(p.more, 'More settings'); if (!m || typeof m !== 'object' || Array.isArray(m)) throw new FlowError('More settings must be a JSON object'); Object.assign(args, m); }
      const r = await services.runEngine(op.name, args), out = isTable(r) && !isNull(r.rows[0]) && Array.isArray(r.rows[0]) ? tableOf(r) : isNull(p.part) ? bestTable(r) : tableOf(at(r, p.part));
      return { out, value: r };
    },
  };
}
