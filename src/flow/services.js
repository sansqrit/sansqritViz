/** src/flow/services.js — what blocks may do outside their own calculation: files, SQL, web, Python, the native engine. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCSV, parseXLSX, tableFromRows } from '../core/dataio.js';
import { toParquet } from '../core/parquet.js';
import { runEngine } from '../server/engine.js';
import { resolveKernelConfig } from '../server/pybridge.js';
import { T, FlowError, typed, fromObjects, flatten, isNull, isTable, toObjects } from './table.js';
import { xmlRows } from './blocks/data.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAX_FILE = 64 * 1024 * 1024;
const csvCell = (v) => { if (isNull(v)) return ''; const s = String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCSV = (t) => [t.columns, ...t.rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

function jsonTable(text) {
  let d; try { d = JSON.parse(text); } catch { try { d = text.trim().split(/\r?\n/).map((l) => JSON.parse(l)); } catch (e) { throw new FlowError(`The JSON cannot be read: ${e.message}`); } }
  if (!Array.isArray(d)) { const list = d && typeof d === 'object' ? Object.values(d).filter((v) => Array.isArray(v) && v.length && typeof v[0] === 'object') : []; d = list.length === 1 ? list[0] : [d]; }
  if (d.length && d.every(Array.isArray)) return T(d[0].map((_, i) => `column${i + 1}`), d);
  return fromObjects(d.map((o) => (o && typeof o === 'object' ? flatten(o) : { value: o })));
}
export async function parseTable(name, content, { separator, sheet, types = true } = {}) {
  const ext = path.extname(name).toLowerCase(), bytes = typeof content === 'string' ? Buffer.from(content) : content;
  if (ext === '.xlsx') { const { sheets } = await parseXLSX(new Uint8Array(bytes)), s = sheet ? sheets.find((x) => x.name === sheet) : sheets[0]; if (!s) throw new FlowError(`There is no sheet "${sheet}". Sheets: ${sheets.map((x) => x.name).join(', ')}`); return typed(s.columns, s.rows); }
  if (ext === '.xls') throw new FlowError('Old .xls workbooks cannot be read. Save the file as .xlsx or CSV first');
  if (ext === '.parquet') { const o = await runEngine('read_columns', { base64: bytes.toString('base64') }); return T(o.available_columns, o.rows.map((r) => o.available_columns.map((c) => r[c] ?? null))); }
  const text = typeof content === 'string' ? content : new TextDecoder('utf-8').decode(bytes);
  if (!text.trim()) throw new FlowError('The file is empty');
  if (['.json', '.ndjson', '.jsonl'].includes(ext)) return jsonTable(text.replace(/^\uFEFF/, ''));
  if (ext === '.xml') return xmlRows(text);
  let t; try { t = tableFromRows(parseCSV(text, !separator || separator === 'auto' ? (ext === '.tsv' ? '\t' : undefined) : separator)); } catch (e) { throw new FlowError(`The file cannot be read as a table: ${e.message}`); }
  const seen = new Map(), columns = t.columns.map((c) => { const n = seen.get(c) || 0; seen.set(c, n + 1); return n ? `${c}_${n + 1}` : c; });
  return types ? typed(columns, t.rows) : T(columns, t.rows.map((r) => r.map((v) => (v === '' ? null : v))));
}

export async function sqlite() { try { return await import('node:sqlite'); } catch { throw new FlowError('This Node version has no built-in SQLite (Node 22.5 or newer has it)'); } }
const cell = (v) => (typeof v === 'bigint' ? Number(v) : v instanceof Uint8Array ? '(binary)' : v ?? null);
export function select(db, query, limit = 200000) {
  const q = String(query || '').trim().replace(/;\s*$/, ''), bare = q.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
  if (!/^\s*(select|with)\b/i.test(bare) || bare.includes(';')) throw new FlowError('Write one SELECT statement');
  try {
    const st = db.prepare(q), columns = st.columns().map((c) => c.name), rows = []; st.setReturnArrays(true);
    for (const r of st.iterate()) { rows.push(r.map(cell)); if (rows.length > limit) throw new FlowError(`The query gives more than ${limit.toLocaleString('en-US')} rows. Add a LIMIT`); }
    return T(columns.map((c, i) => (columns.indexOf(c) === i ? c : `${c}_${i + 1}`)), rows);
  } catch (e) { if (e instanceof FlowError) throw e; throw new FlowError(`SQL: ${e.message}`); }
}

export function createServices({ workspace = path.join(ROOT, 'workspace'), samples = path.join(ROOT, 'public', 'sample-data'), python, sdkSrc } = {}) {
  let ibmService = null;
  // Read on every Python step, so a change on the Compute page takes effect without a restart.
  const kernelConfig = () => {
    let saved = {}; try { saved = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'settings.v4.json'), 'utf8')).python || {}; } catch { /* no settings saved yet */ }
    return resolveKernelConfig({ root: ROOT, python, sdkSrc: sdkSrc || saved.sdkSrc, workspace });
  };
  const safe = (rel, base = workspace) => {
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean.split('/').includes('..') || /[\0:]/.test(clean)) throw new FlowError('Use a path inside your workspace');
    const abs = path.resolve(base, clean); if (abs !== base && !abs.startsWith(base + path.sep)) throw new FlowError('Use a path inside your workspace'); return abs;
  };
  const find = (rel) => { if (isNull(rel)) throw new FlowError('Choose a file'); let abs = safe(rel); if (!fs.existsSync(abs) && /^samples\//.test(rel)) abs = safe(rel.slice(8), samples); if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new FlowError(`There is no file "${rel}" in your workspace`); if (fs.statSync(abs).size > MAX_FILE) throw new FlowError('The file is larger than 64 MB'); return abs; };
  return {
    runEngine, parseTable,
    stampFile: (rel) => { try { const s = fs.statSync(find(rel)); return `${s.size}:${s.mtimeMs}`; } catch { return 0; } },
    readTable: async (p) => parseTable(p.path, fs.readFileSync(find(p.path)), p),
    readText: (rel) => fs.readFileSync(find(rel), 'utf8'),
    listFiles: (rel) => { let abs = safe(rel); if (!fs.existsSync(abs) && /^samples\/?$/.test(rel)) abs = samples; if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new FlowError(`There is no folder "${rel}"`); return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.')).map((e) => { const s = fs.statSync(path.join(abs, e.name)); return { name: e.name, path: `${String(rel).replace(/\/$/, '')}/${e.name}`, size: s.size, mtime: s.mtimeMs }; }); },
    writeFile: (rel, data, overwrite) => {
      const abs = safe(rel); if (abs === workspace || /(^|\/)\./.test(String(rel))) throw new FlowError('Give the file a name');
      if (fs.existsSync(abs)) {
        if (!overwrite) throw new FlowError(`"${rel}" exists already. Allow replacing it, or choose another name`);
        const dir = path.join(workspace, '.history', path.relative(workspace, abs)); fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(abs, path.join(dir, new Date().toISOString().replace(/[:.]/g, '-')));
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true }); const tmp = `${abs}.${process.pid}.tmp`; fs.writeFileSync(tmp, data); fs.renameSync(tmp, abs); return fs.statSync(abs).size;
    },
    encode: (t, format) => (format === 'csv' ? toCSV(t) : format === 'json' ? `${JSON.stringify(toObjects(t), null, 2)}\n` : format === 'ndjson' ? toObjects(t).map((o) => JSON.stringify(o)).join('\n') + '\n' : Buffer.from(toParquet(t.columns, t.rows))),
    readSqlite: async (rel, query) => { const { DatabaseSync } = await sqlite(), db = new DatabaseSync(find(rel), { readOnly: true }); try { return select(db, query); } finally { db.close(); } },
    writeSqlite: async (rel, table, t, mode) => {
      const { DatabaseSync } = await sqlite(), abs = safe(rel), q = (s) => `"${String(s).replace(/"/g, '""')}"`; fs.mkdirSync(path.dirname(abs), { recursive: true }); const db = new DatabaseSync(abs);
      try { db.exec('BEGIN'); if (mode === 'replace') db.exec(`DROP TABLE IF EXISTS ${q(table)}`); db.exec(`CREATE TABLE IF NOT EXISTS ${q(table)} (${t.columns.map((c) => q(c)).join(', ')})`); const st = db.prepare(`INSERT INTO ${q(table)} (${t.columns.map(q).join(', ')}) VALUES (${t.columns.map(() => '?').join(', ')})`); for (const r of t.rows) st.run(...r.map((v) => (typeof v === 'boolean' ? +v : v ?? null))); db.exec('COMMIT'); } catch (e) { try { db.exec('ROLLBACK'); } catch { /* nothing was begun */ } throw new FlowError(`Database: ${e.message}`); } finally { db.close(); }
    },
    // IBM Quantum, with the credentials saved in Settings. Built on first use, so a flow that never
    // asks for hardware never even loads it.
    ibm: async () => {
      if (!ibmService) {
        const { createIbm, fileStore } = await import('../server/ibm.js');
        ibmService = createIbm({
          settings: () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'settings.v4.json'), 'utf8')); } catch { return {}; } },
          env: process.env, store: fileStore(path.join(ROOT, 'data', 'ibm_jobs.json')),
        });
      }
      return ibmService;
    },
    // One quantum step, on hardware or the emulator: pre-flight, submit or resume, poll, clean.
    quantum: async () => (await import('../server/quantum_step.js')).run_quantum_step,
    sql: async (tables, query) => {
      const { DatabaseSync } = await sqlite(), db = new DatabaseSync(':memory:'), q = (s) => `"${String(s).replace(/"/g, '""')}"`;
      try { for (const [name, t] of Object.entries(tables)) if (isTable(t)) { const low = t.columns.map((c) => c.toLowerCase()), twin = t.columns.find((c, i) => low.indexOf(c.toLowerCase()) !== i); if (twin) throw new FlowError(`SQL sees "${twin}" twice in table ${name}, because upper and lower case count as the same`); if (t.columns.length > 1000) throw new FlowError('SQL can use at most 1,000 columns'); db.exec(`CREATE TABLE ${name} (${t.columns.map(q).join(', ')})`); const st = db.prepare(`INSERT INTO ${name} VALUES (${t.columns.map(() => '?').join(', ')})`); db.exec('BEGIN'); for (const r of t.rows) st.run(...r.map((v) => (typeof v === 'boolean' ? +v : v ?? null))); db.exec('COMMIT'); } return select(db, query); } finally { db.close(); }
    },
    http: async (p, signal) => {
      let u; try { u = new URL(p.url); } catch { throw new FlowError('That is not a full web address'); }
      if (!/^https?:$/.test(u.protocol)) throw new FlowError('Only http and https addresses work');
      if (!process.env.SQV_FLOW_LOCAL && /^(localhost|127\.|0\.|\[::1?\]|.*\.localhost$)/i.test(u.hostname)) throw new FlowError('Addresses on this computer are not allowed');
      let headers; try { headers = JSON.parse(p.headers || '{}'); } catch { throw new FlowError('The headers are not valid JSON'); }
      const limit = AbortSignal.timeout(p.timeout * 1000); let res;
      try { res = await fetch(u, { method: p.method, headers, body: p.method === 'POST' ? p.body : undefined, signal: signal ? AbortSignal.any([signal, limit]) : limit, redirect: 'follow' }); } catch (e) { throw new FlowError(limit.aborted ? `No answer within ${p.timeout} seconds` : `The request failed: ${e.cause?.code || e.message}`); }
      if (!res.ok) throw new FlowError(`The server answered ${res.status} ${res.statusText}`);
      const text = await res.text(); if (text.length > MAX_FILE) throw new FlowError('The answer is larger than 64 MB');
      let d; try { d = JSON.parse(text); } catch { const type = res.headers.get('content-type') || ''; if (/csv/.test(type) || /\.csv$/i.test(u.pathname)) return parseTable('a.csv', text); return T(['text'], [[text]]); }
      for (const k of String(p.path || '').split('.').filter(Boolean)) { d = d?.[k]; if (d === undefined) throw new FlowError(`The answer has no part called "${k}"`); }
      return jsonTable(JSON.stringify(d));
    },
    // `vars` reaches the code as a dict called vars; a process step uses it for its variables.
    python: (code, t, signal, seconds = 60, vars = {}) => new Promise((ok, no) => {
      // -I ignores PYTHONPATH and hides per-user packages (where pip often puts numpy), so the wrapper
      // puts the SDK folder and those packages back, to match the Terminal. -B keeps Python from
      // writing __pycache__ into the SDK folder.
      const cfg = kernelConfig(), env = { ...process.env, SANSQRIT_HOME: cfg.home, SANSQRIT_WORKSPACE: cfg.workspace, MPLBACKEND: 'Agg' };
      if (cfg.sdkSrc && !fs.existsSync(cfg.sdkSrc)) return no(new FlowError(`Sansqrit SDK source folder not found: ${cfg.sdkSrc}. Set it on the Compute page`));
      if (cfg.sdkSrc) env.SANSQRIT_SDK_SRC = cfg.sdkSrc; else delete env.SANSQRIT_SDK_SRC;
      const wrap = "import sys, json, io, site\nif sys.prefix == sys.base_prefix:\n    site.addsitedir(site.getusersitepackages())\n_d = json.load(sys.stdin)\nif _d['sdk']:\n    sys.path.insert(0, _d['sdk'])\ncolumns, rows, vars = _d['columns'], _d['rows'], _d['vars']\ndata = [dict(zip(columns, r)) for r in rows]\nresult = None\n_out, sys.stdout = sys.stdout, io.StringIO()\n_g = dict(globals())\nexec(compile(_d['code'], 'block', 'exec'), _g)\n_text, sys.stdout = sys.stdout.getvalue(), _out\n_r = _g.get('result')\nif hasattr(_r, 'to_dict') and hasattr(_r, 'columns'):\n    _r = _r.to_dict('records')\nprint(json.dumps({'result': _r, 'text': _text}, default=str))\n";
      const c = spawn(cfg.python, ['-I', '-B', '-X', 'utf8', '-c', wrap], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }), out = [], err = []; let size = 0, why = null;
      const kill = (w) => { why = why || w; c.kill(); }, timer = setTimeout(() => kill(`Python was stopped after ${seconds} seconds`), seconds * 1000), halt = () => kill('Stopped'); signal?.addEventListener('abort', halt, { once: true });
      c.on('error', (e) => { clearTimeout(timer); no(new FlowError(e.code === 'ENOENT' ? 'Python was not found. Set it under Settings' : e.message)); });
      c.stdout.on('data', (d) => { size += d.length; if (size > MAX_FILE) kill('Python gave more than 64 MB'); else out.push(d); }); c.stderr.on('data', (d) => { if (err.length < 200) err.push(d); }); c.stdin.on('error', () => {});
      c.on('close', (status) => { clearTimeout(timer); signal?.removeEventListener('abort', halt); if (why) return no(new FlowError(why)); if (status) { const l = Buffer.concat(err).toString('utf8').trim().split(/\r?\n/), at = l.filter((x) => x.includes('"block"') || x.includes("'block'")).pop(); return no(new FlowError(`Python: ${l[l.length - 1]}${at ? ` (${/line \d+/.exec(at)?.[0]})` : ''}`)); } try { ok(JSON.parse(Buffer.concat(out).toString('utf8'))); } catch { no(new FlowError('Python did not give a readable answer')); } return undefined; });
      c.stdin.end(JSON.stringify({ columns: t?.columns || [], rows: t?.rows || [], vars: vars || {}, code, sdk: cfg.sdkSrc }));
      return undefined;
    }),
  };
}
