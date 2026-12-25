/** What the Python process sends back besides text, turned into page elements. Used by Notebooks and the Terminal. */
import { h, table, markdown } from './ui.js';
import * as charts from './charts.js';

/** Rich outputs sent by the Python kernel: json, table, counts, circuit, result, image, markdown, text. */
export function displayView(d) {
  const t = d.type || d.kind;
  try {
    if (t === 'counts' && d.counts) return h('div', { style: 'overflow:auto' }, charts.countsChart(d.counts, { height: 190 }));
    if (t === 'table' && d.columns) return h('div', { style: 'overflow:auto;max-height:340px' }, table(d.columns.map((cn, i) => ({ label: String(cn), render: (row) => { const v = Array.isArray(row) ? row[i] : row[cn]; return typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? ''); } })), d.rows || [], { compact: true }), d.truncated ? h('div', { class: 'small muted' }, `Showing ${(d.rows || []).length} of ${d.total_rows} rows.`) : null);
    if (t === 'markdown') return markdown(d.text || '');
    if (t === 'text') return h('pre', d.text || '');
    if (t === 'image' && /^image\/(png|jpeg|gif|svg\+xml)$/.test(d.mime || '') && /^[A-Za-z0-9+/=\s]+$/.test(d.base64 || '')) return h('img', { src: `data:${d.mime};base64,${d.base64}`, alt: 'Figure from the Python kernel', style: 'max-width:100%' });
    if (t === 'circuit') return h('pre', d.text || d.qasm || JSON.stringify(d.circuit, null, 2));
    if (t === 'result') return resultView(d.result && d.result.counts ? d.result : (d.summary || d.result));
    if (t === 'json') return resultView(d.data);
  } catch { /* fall through to raw view */ }
  return h('pre', JSON.stringify(d, null, 2).slice(0, 20000));
}

export function resultView(r) {
  if (typeof r === 'string') return h('pre', r);
  const counts = r && typeof r === 'object' && (r.counts || (Object.keys(r).length && Object.entries(r).every(([k, v]) => /^[01 ]+$/.test(k) && Number.isFinite(v)) ? r : null));
  if (counts && Object.keys(counts).length) return h('div', h('div', { style: 'overflow:auto' }, charts.countsChart(counts, { height: 190 })), r.counts ? h('details', h('summary', { class: 'small muted' }, 'Full result'), h('pre', JSON.stringify(r, null, 2).slice(0, 20000))) : null);
  if (Array.isArray(r) && r.length && r.every(x => x && typeof x === 'object' && !Array.isArray(x))) { const cols = [...new Set(r.slice(0, 50).flatMap(Object.keys))].slice(0, 12); return h('div', { style: 'overflow:auto;max-height:340px' }, table(cols.map(k => ({ label: k, render: (row) => (typeof row[k] === 'object' ? JSON.stringify(row[k]) : String(row[k] ?? '')) })), r.slice(0, 200), { compact: true }), r.length > 200 ? h('div', { class: 'small muted' }, `Showing 200 of ${r.length} rows.`) : null); }
  return h('pre', JSON.stringify(r, null, 2).slice(0, 20000));
}
