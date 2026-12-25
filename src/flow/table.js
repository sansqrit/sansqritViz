/**
 * src/flow/table.js — the table value that flows between blocks.
 * A table is { columns: [name], rows: [[value]] }; a missing value is null.
 */
import { typedRows } from '../core/parquet.js';

export class FlowError extends Error {}
export const MAX_ROWS = 500000;

export const isNull = (v) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));
export const T = (columns, rows) => {
  if (rows.length > MAX_ROWS) throw new FlowError(`This step would make ${rows.length.toLocaleString('en-US')} rows; the limit is ${MAX_ROWS.toLocaleString('en-US')}`);
  return { columns, rows };
};
export const isTable = (v) => !!v && Array.isArray(v.columns) && Array.isArray(v.rows);

/** Text cells become numbers and booleans where a whole column agrees; codes such as "007" stay text. */
export const typed = (columns, rows) => T(columns, typedRows(columns, rows));

const plainCell = (v) => (v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? null : v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
export function fromObjects(list) {
  const columns = [], seen = new Set();
  for (const o of list) for (const k of Object.keys(o)) if (!seen.has(k)) { seen.add(k); columns.push(k); }
  return T(columns, list.map((o) => columns.map((c) => plainCell(o[c]))));
}
export const toObjects = (t) => t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));

/** Nested objects become dotted column names; arrays stay as JSON text. */
export function flatten(o, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) flatten(v, `${prefix}${k}.`, out);
    else out[prefix + k] = v;
  }
  return out;
}

export function col(t, name, what = 'Column') {
  if (isNull(name)) throw new FlowError(`${what}: choose a column`);
  const i = t.columns.indexOf(name);
  if (i < 0) throw new FlowError(`${what}: there is no column "${name}". Columns here: ${t.columns.slice(0, 20).join(', ')}`);
  return i;
}
export const names = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((s) => String(s).trim()).filter(Boolean);
export function cols(t, list, what = 'Columns', emptyMeansAll = false) {
  const n = names(list);
  if (!n.length) { if (emptyMeansAll) return t.columns.map((_, i) => i); throw new FlowError(`${what}: choose at least one column`); }
  return n.map((x) => col(t, x, what));
}
export const number = (v) => (isNull(v) || typeof v === 'boolean' ? NaN : Number(v));
/** The numeric values of a column, refusing text instead of turning it into zero. */
export function numbers(t, i, what = 'Column') {
  return t.rows.map((r, k) => {
    if (isNull(r[i])) return null;
    const x = number(r[i]);
    if (Number.isNaN(x)) throw new FlowError(`${what}: "${t.columns[i]}" has the value "${String(r[i]).slice(0, 40)}" in row ${k + 1}, which is not a number`);
    return x;
  });
}
export const numericCols = (t) => t.columns.map((_, i) => i).filter((i) => { let n = 0; for (const r of t.rows) { if (isNull(r[i])) continue; if (typeof r[i] !== 'number') return false; n++; } return n > 0; });

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function compare(a, b) {
  const na = isNull(a), nb = isNull(b);
  if (na || nb) return na && nb ? 0 : na ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = Number(a), y = Number(b);
  if (typeof a !== 'boolean' && typeof b !== 'boolean' && !Number.isNaN(x) && !Number.isNaN(y)) return x - y;
  return collator.compare(String(a), String(b)) || (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
}
export const same = (a, b) => (isNull(a) || isNull(b) ? isNull(a) && isNull(b) : a === b || String(a) === String(b));
export const keyOf = (row, idx) => JSON.stringify(idx.map((i) => (isNull(row[i]) ? null : String(row[i]))));

/** A name that is not used yet: "total", then "total_2". */
export function freeName(columns, name) { let n = name, i = 2; while (columns.includes(n)) n = `${name}_${i++}`; return n; }
/** Add or replace one column. */
export function withColumn(t, name, values) {
  if (isNull(name)) throw new FlowError('Give the new column a name');
  const at = t.columns.indexOf(name);
  return at < 0 ? T([...t.columns, name], t.rows.map((r, k) => [...r, plainCell(values[k])])) : T(t.columns, t.rows.map((r, k) => r.map((v, i) => (i === at ? plainCell(values[k]) : v))));
}
export const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
export const variance = (x) => { const m = mean(x); return x.reduce((a, b) => a + (b - m) ** 2, 0) / (x.length - 1); };
export function quantile(sorted, q) { const p = (sorted.length - 1) * q, i = Math.floor(p); return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (p - i); }

export const OPS = ['=', '≠', '>', '≥', '<', '≤', 'contains', 'does not contain', 'starts with', 'ends with', 'is empty', 'is not empty', 'is one of', 'is not one of', 'matches pattern'];
export const OP_ALIAS = { '==': '=', '!=': '≠', '>=': '≥', '<=': '≤', 'not contains': 'does not contain', 'is null': 'is empty', 'is not null': 'is not empty', in: 'is one of', 'not in': 'is not one of' };
export function test(op, value) {
  const o = OP_ALIAS[op] || op, low = String(value ?? '').toLowerCase(), list = String(value ?? '').split(',').map((s) => s.trim());
  const text = (f) => (v) => !isNull(v) && f(String(v).toLowerCase());
  const order = (f) => (v) => !isNull(v) && f(compare(v, value));
  switch (o) {
    case '=': return (v) => !isNull(v) && (same(v, value) || (typeof v === 'number' && !isNull(value) && v === Number(value)));
    case '≠': return (v) => !same(v, value) && !(typeof v === 'number' && !isNull(value) && v === Number(value));
    case '>': return order((c) => c > 0); case '≥': return order((c) => c >= 0); case '<': return order((c) => c < 0); case '≤': return order((c) => c <= 0);
    case 'contains': return text((v) => v.includes(low)); case 'does not contain': return (v) => isNull(v) || !String(v).toLowerCase().includes(low);
    case 'starts with': return text((v) => v.startsWith(low)); case 'ends with': return text((v) => v.endsWith(low));
    case 'is empty': return isNull; case 'is not empty': return (v) => !isNull(v);
    case 'is one of': return (v) => !isNull(v) && list.includes(String(v)); case 'is not one of': return (v) => isNull(v) || !list.includes(String(v));
    case 'matches pattern': { const re = pattern(value); return (v) => !isNull(v) && re.test(String(v)); }
    default: throw new FlowError(`Unknown comparison "${op}"`);
  }
}
export function pattern(src, flags = '') {
  if (String(src).length > 500) throw new FlowError('The pattern is too long');
  try { return new RegExp(src, flags); } catch (e) { throw new FlowError(`The pattern is not valid: ${e.message}`); }
}
/** conditions: [{column, op, value}] → row test */
export function matcher(t, conditions, any) {
  const list = (conditions || []).filter((c) => c && !isNull(c.column));
  if (!list.length) throw new FlowError('Add at least one condition');
  const tests = list.map((c) => { const i = col(t, c.column, 'Condition'), f = test(c.op || '=', c.value); return (r) => f(r[i]); });
  return any ? (r) => tests.some((f) => f(r)) : (r) => tests.every((f) => f(r));
}
/** Seeded random numbers, so that a flow gives the same answer every time. */
export function rng(seed = 1) { let a = (Number(seed) >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export const gaussian = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
export function shuffle(list, r) { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
export function parseJSON(v, what) { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch (e) { throw new FlowError(`${what} is not valid JSON: ${e.message}`); } }
