/**
 * src/core/dataio.js — tabular data import (CSV/TSV, JSON/NDJSON, XLSX) with
 * type inference, quality report and column mapping. No dependencies; XLSX is
 * unzipped with the platform DecompressionStream.
 */
export function parseCSV(text, delimiter) {
  const src = text.replace(/^﻿/, '');
  const head = src.slice(0, src.indexOf('\n') + 1 || src.length);
  const d = delimiter || [',', '\t', ';', '|'].map(c => [head.split(c).length, c]).sort((a, b) => b[0] - a[0])[0][1];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === d) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (q) throw new Error('unterminated quoted field');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x !== ''));
}

export function tableFromRows(rows) {
  if (!rows.length) throw new Error('no rows found');
  const columns = rows[0].map((c, i) => String(c ?? '').trim() || `column${i + 1}`);
  return { columns, rows: rows.slice(1).map(r => columns.map((_, i) => r[i] ?? '')) };
}

export function parseText(name, text) {
  if (/\.(json|ndjson|jsonl)$/i.test(name) || /^\s*[[{]/.test(text)) {
    let data;
    try { data = JSON.parse(text); } catch { data = text.trim().split(/\r?\n/).map(l => JSON.parse(l)); }
    if (!Array.isArray(data)) data = data.rows || data.data || [data];
    const columns = [...new Set(data.flatMap(o => Object.keys(o)))];
    return { columns, rows: data.map(o => columns.map(c => o[c] ?? '')) };
  }
  return tableFromRows(parseCSV(text));
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Minimal ZIP reader (stored and deflated entries). */
export async function unzip(bytes, maxBytes = 64 * 1024 * 1024) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a ZIP/XLSX file');
  const count = v.getUint16(end + 10, true), files = {};
  let p = v.getUint32(end + 16, true), total = 0;
  for (let i = 0; i < count; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), usize = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true), local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    total += usize;
    if (total > maxBytes) throw new Error('archive expands beyond the size limit');
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    files[name] = () => (method === 0 ? Promise.resolve(data) : inflate(data));
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

const unxml = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const textRuns = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unxml(m[1])).join('');
const colIndex = (ref) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** → { sheets: [{ name, columns, rows, formulas }] } */
export async function parseXLSX(bytes) {
  const files = await unzip(bytes);
  const read = async (n) => (files[n] ? new TextDecoder().decode(await files[n]()) : '');
  const shared = [...(await read('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textRuns(m[1]));
  const rels = Object.fromEntries([...(await read('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\s[^>]*>/g)].map(m => [/Id="([^"]+)"/.exec(m[0])[1], /Target="([^"]+)"/.exec(m[0])[1]]));
  const sheets = [];
  let place = 0;
  for (const m of (await read('xl/workbook.xml')).matchAll(/<sheet\s[^>]*>/g)) {
    const name = unxml(/name="([^"]*)"/.exec(m[0])[1]), target = rels[/r:id="([^"]+)"/.exec(m[0])?.[1]] || `worksheets/sheet${place + 1}.xml`;
    place++;
    const xml = await read(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
    const rows = [];
    let formulas = 0;
    for (const r of xml.matchAll(/<row[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const row = [];
      for (const c of (r[1] || '').matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /r="([A-Z]+\d+)"/.exec(c[1]), type = /t="(\w+)"/.exec(c[1])?.[1], body = c[2] || '';
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (/<f[\s>/]/.test(body)) formulas++;
        let val = '';
        if (type === 's') val = shared[+raw] ?? '';
        else if (type === 'inlineStr') val = textRuns(body);
        else if (type === 'b') val = raw === '1';
        else if (raw !== undefined) val = type === 'str' || type === 'e' ? unxml(raw) : Number(raw);
        row[ref ? colIndex(ref[1]) : row.length] = val;
      }
      if (row.some(x => x !== undefined && x !== '')) rows.push(Array.from(row, x => x ?? ''));
    }
    if (rows.length) sheets.push({ name, formulas, ...tableFromRows(rows) });
  }
  if (!sheets.length) throw new Error('the workbook has no non-empty sheets');
  return { sheets };
}

const PII = [['email', /^[^@\s]+@[^@\s]+\.[^@\s]+$/], ['phone', /^\+?[\d\s()-]{9,15}$/]];
/** Per-column type, confidence, missing values, range and possible personal data. */
export function profile(table) {
  return table.columns.map((name, i) => {
    const vals = table.rows.map(r => r[i]), present = vals.filter(v => v !== '' && v !== null && v !== undefined);
    const share = (fn) => (present.length ? present.filter(fn).length / present.length : 0);
    const numeric = share(v => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))));
    const date = share(v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v));
    const bool = share(v => typeof v === 'boolean' || /^(true|false|yes|no)$/i.test(v));
    const type = numeric > 0.9 ? 'number' : date > 0.9 ? 'date' : bool > 0.9 ? 'boolean' : 'text';
    const nums = type === 'number' ? present.map(Number).filter(Number.isFinite) : [];
    const pii = PII.find(([, re]) => type === 'text' && share(v => re.test(String(v))) > 0.6);
    return {
      name, type, confidence: type === 'number' ? numeric : type === 'date' ? date : type === 'boolean' ? bool : 1 - numeric,
      missing: vals.length - present.length, distinct: new Set(present.map(String)).size,
      min: nums.length ? Math.min(...nums) : null, max: nums.length ? Math.max(...nums) : null,
      invalid: type === 'number' ? present.length - nums.length : 0, sensitive: pii ? pii[0] : (/name|email|phone|address|aadhaar|ssn/i.test(name) ? 'by column name' : null),
    };
  });
}

/** Fields each problem template needs from a table, one row per item. */
export const MAPPINGS = {
  knapsack: { fields: [['name', false], ['value', true], ['weight', true]], extra: [['capacity', 10]] },
  portfolio: { fields: [['name', false], ['return', true], ['volatility', true]], extra: [['select', 3], ['risk', 0.5], ['correlation', 0.2]] },
  vehicleRouting: { fields: [['name', false], ['x', true], ['y', true], ['demand', true]], extra: [['capacity', 10], ['vehicles', 3], ['depotX', 0], ['depotY', 0]] },
  rostering: { fields: [['name', true], ['cost', false], ['maxShifts', false]], extra: [['days', 'Mon,Tue,Wed,Thu,Fri'], ['needPerDay', 2]] },
};

/** Best guess of which column supplies each field; the user confirms it. */
export function suggestMapping(kind, table) {
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z]/g, '');
  return Object.fromEntries(MAPPINGS[kind].fields.map(([f]) => {
    const k = norm(f);
    const hit = table.columns.find(c => norm(c) === k) || table.columns.find(c => norm(c).includes(k) || (k.includes(norm(c)) && norm(c).length > 2));
    return [f, hit || ''];
  }));
}

export function buildProblem(kind, table, mapping, extra = {}) {
  const spec = MAPPINGS[kind];
  if (!spec) throw new Error(`no table mapping for "${kind}"`);
  const col = (f, required) => { const i = table.columns.indexOf(mapping[f]); if (i < 0 && required) throw new Error(`map a column to "${f}"`); return i; };
  const idx = Object.fromEntries(spec.fields.map(([f, req]) => [f, col(f, req)]));
  const num = (r, f, row, dflt) => {
    if (idx[f] < 0) return dflt;
    const v = r[idx[f]];
    if (v === '' && dflt !== undefined) return dflt;
    const n = Number(v);
    if (v === '' || !Number.isFinite(n)) throw new Error(`row ${row + 2}, ${f}: "${v}" is not a number`);
    return n;
  };
  const name = (r, i) => (idx.name >= 0 && r[idx.name] !== '' ? String(r[idx.name]) : `row ${i + 1}`);
  const R = table.rows, ex = { ...Object.fromEntries(spec.extra), ...extra };
  if (kind === 'knapsack') return { names: R.map(name), values: R.map((r, i) => num(r, 'value', i)), weights: R.map((r, i) => num(r, 'weight', i)), capacity: Number(ex.capacity) };
  if (kind === 'portfolio') {
    const vol = R.map((r, i) => num(r, 'volatility', i)), rho = Number(ex.correlation);
    return { assets: R.map(name), returns: R.map((r, i) => num(r, 'return', i)), covariance: vol.map((a, i) => vol.map((b, j) => (i === j ? a * a : rho * a * b))), select: Number(ex.select), risk: Number(ex.risk) };
  }
  if (kind === 'vehicleRouting') return { depot: { x: Number(ex.depotX), y: Number(ex.depotY) }, capacity: Number(ex.capacity), vehicles: Number(ex.vehicles), customers: R.map((r, i) => ({ name: name(r, i), x: num(r, 'x', i), y: num(r, 'y', i), demand: num(r, 'demand', i) })) };
  return { staff: R.map((r, i) => ({ name: name(r, i), cost: num(r, 'cost', i, 1), maxShifts: num(r, 'maxShifts', i, 5) })), shifts: String(ex.days).split(',').map(d => ({ name: d.trim(), need: Number(ex.needPerDay) })) };
}

export function toCSV(columns, rows) {
  // A leading = + - @ would be run as a formula by spreadsheet programs.
  const esc = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s) && !Number.isFinite(Number(s))) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [columns, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
}
