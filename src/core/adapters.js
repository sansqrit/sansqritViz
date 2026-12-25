/**
 * src/core/adapters.js — one way in and out for the file shapes this product reads and writes.
 *
 * CSV, TSV, JSON, NDJSON, Excel (.xlsx), Parquet, Arrow and SQLite all turn into the same table
 * ({ columns, rows }), and every read and write records where the bytes came from: the format, the
 * name, how many bytes, a SHA-256 of them, and the shape that came out. That record travels with the
 * table, so a number on a chart can always be traced back to the file it came from.
 *
 * Parquet and Arrow are read and written by the Rust engine, so those calls need a `runEngine`.
 * SQLite needs node:sqlite, so it works on the server, not in a page.
 */
import { parseCSV, tableFromRows, parseText, parseXLSX, toCSV } from './dataio.js';

export const READS = ['csv', 'tsv', 'txt', 'json', 'ndjson', 'xlsx', 'parquet', 'arrow', 'sqlite'];
export const WRITES = ['csv', 'tsv', 'json', 'ndjson', 'parquet', 'sqlite'];

const EXT = { csv: 'csv', tsv: 'tsv', tab: 'tsv', txt: 'txt', json: 'json', ndjson: 'ndjson', jsonl: 'ndjson', xlsx: 'xlsx', xlsm: 'xlsx', parquet: 'parquet', pq: 'parquet', arrow: 'arrow', ipc: 'arrow', feather: 'arrow', db: 'sqlite', sqlite: 'sqlite', sqlite3: 'sqlite' };

/** The format a file name says it is, or null when the name does not say. */
export function formatOf(name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (/\.xls$/i.test(String(name))) return 'xls';
  return EXT[ext] || null;
}

/** A SHA-256 of the bytes, as hex. Uses WebCrypto, which both Node and a page have. */
export async function sha256(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const stamp = async (format, name, bytes, table, extra = {}) => ({
  format, source: name || null, bytes: bytes ? bytes.length : null, sha256: bytes ? await sha256(bytes) : null,
  rows: table.rows.length, columns: table.columns.length, at: new Date().toISOString(), ...extra,
});

const toBytes = (data) => (typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data));
const text = (bytes) => new TextDecoder().decode(bytes);
const rowsOf = (objects) => { const columns = [...new Set(objects.flatMap((o) => Object.keys(o)))]; return { columns, rows: objects.map((o) => columns.map((c) => (o[c] === undefined ? null : o[c]))) }; };
export const objectsOf = (t) => t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));

/**
 * Read a file into a table.
 *   readTable('sales.csv', bytes) → { columns, rows, provenance, sheets? }
 * `options.engine` is an async (op, args) → result for Parquet and Arrow; `options.sheet` picks one
 * sheet of a workbook (by name or number, the first by default); `options.table` picks a SQLite table.
 */
export async function readTable(name, data, options = {}) {
  const bytes = toBytes(data);
  const format = options.format || formatOf(name);
  if (format === 'xls') throw new Error('This is the old .xls format from before 2007. Open it in a spreadsheet and save it as .xlsx, which this reads.');
  if (!format) throw new Error(`I cannot tell what kind of file "${name}" is. Use one of: ${READS.join(', ')}.`);
  if (!READS.includes(format)) throw new Error(`I cannot read ${format} files. I read: ${READS.join(', ')}.`);
  let table, extra = {};
  if (format === 'csv') table = tableFromRows(parseCSV(text(bytes), ','));
  else if (format === 'tsv') table = tableFromRows(parseCSV(text(bytes), '\t'));
  else if (format === 'txt') table = parseText(name || 'file.txt', text(bytes));
  else if (format === 'json' || format === 'ndjson') table = parseText(format === 'json' ? 'f.json' : 'f.ndjson', text(bytes));
  else if (format === 'xlsx') {
    const book = await parseXLSX(bytes);
    const want = options.sheet;
    const sheet = want === undefined ? book.sheets[0]
      : (typeof want === 'number' ? book.sheets[want] : book.sheets.find((s) => s.name === want));
    if (!sheet) throw new Error(`There is no sheet "${want}" in this workbook. It has: ${book.sheets.map((s) => s.name).join(', ')}.`);
    table = { columns: sheet.columns, rows: sheet.rows };
    extra = { sheet: sheet.name, sheets: book.sheets.map((s) => s.name), formulas_not_run: sheet.formulas, macros_not_run: true };
  } else if (format === 'parquet' || format === 'arrow') {
    if (!options.engine) throw new Error(`Reading ${format} needs the engine, and this run has none.`);
    const base64 = Buffer.from(bytes).toString('base64');
    const r = await options.engine('read_columns', { base64, ...(options.columns ? { columns: options.columns } : {}), limit: options.limit ?? 100000 });
    table = rowsOf(r.rows || []);
    extra = { engine_columns: r.available_columns || table.columns };
  } else if (format === 'sqlite') {
    const { DatabaseSync } = await import('node:sqlite');
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'sqv-db-')), file = join(dir, 'in.db');
    try {
      writeFileSync(file, bytes);
      const db = new DatabaseSync(file, { readOnly: true });
      const names = db.prepare("select name from sqlite_master where type in ('table','view') order by name").all().map((r) => r.name);
      const pick = options.table || names[0];
      if (!pick) throw new Error('This database has no tables in it.');
      if (!names.includes(pick)) throw new Error(`There is no table "${pick}" in this database. It has: ${names.join(', ') || 'nothing'}.`);
      table = rowsOf(db.prepare(`select * from "${pick.replace(/"/g, '""')}"${options.limit ? ` limit ${Number(options.limit)}` : ''}`).all());
      db.close();
      extra = { table: pick, tables: names };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return { ...table, provenance: await stamp(format, name, bytes, table, extra) };
}

/**
 * Write a table out.
 *   writeTable('parquet', table, { engine }) → { bytes, provenance }
 * SQLite writes one table, named by `options.table` ("data" by default).
 */
export async function writeTable(format, table, options = {}) {
  if (!WRITES.includes(format)) throw new Error(`I cannot write ${format} files. I write: ${WRITES.join(', ')}.`);
  let bytes, extra = {};
  if (format === 'csv' || format === 'tsv') bytes = toBytes(format === 'csv' ? toCSV(table.columns, table.rows) : [table.columns.join('\t'), ...table.rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : String(v).replace(/[\t\r\n]/g, ' '))).join('\t'))].join('\n'));
  else if (format === 'json') bytes = toBytes(JSON.stringify(objectsOf(table)));
  else if (format === 'ndjson') bytes = toBytes(objectsOf(table).map((o) => JSON.stringify(o)).join('\n'));
  else if (format === 'parquet') {
    if (!options.engine) throw new Error('Writing Parquet needs the engine, and this run has none.');
    const r = await options.engine('write_columns', { rows: objectsOf(table), ...(options.rowGroup ? { row_group: options.rowGroup } : {}) });
    bytes = new Uint8Array(Buffer.from(r.base64, 'base64'));
  } else if (format === 'sqlite') {
    const { DatabaseSync } = await import('node:sqlite');
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'sqv-db-')), file = join(dir, 'out.db');
    const name = (options.table || 'data').replace(/"/g, '""');
    try {
      const db = new DatabaseSync(file);
      const kind = table.columns.map((c, i) => {
        const seen = table.rows.map((r) => r[i]).filter((v) => v !== null && v !== undefined && v !== '');
        if (seen.length && seen.every((v) => typeof v === 'number')) return 'real';
        if (seen.length && seen.every((v) => typeof v === 'boolean')) return 'integer';
        return 'text';
      });
      db.exec(`create table "${name}" (${table.columns.map((c, i) => `"${c.replace(/"/g, '""')}" ${kind[i]}`).join(', ')})`);
      const ins = db.prepare(`insert into "${name}" values (${table.columns.map(() => '?').join(', ')})`);
      for (const r of table.rows) ins.run(...r.map((v, i) => (v === null || v === undefined || v === '' ? null : kind[i] === 'real' ? Number(v) : kind[i] === 'integer' ? (v ? 1 : 0) : String(v))));
      db.close();
      bytes = new Uint8Array(readFileSync(file));
      extra = { table: options.table || 'data', types: Object.fromEntries(table.columns.map((c, i) => [c, kind[i]])) };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return { bytes, provenance: await stamp(format, options.name || null, bytes, table, extra) };
}

/**
 * True when two tables hold the same values. A plain text file cannot say whether 12.5 is a number
 * or the text "12.5", so this reads numbers as numbers, yes/no as yes/no, and empty as empty.
 */
export function sameTable(a, b) {
  const plain = (v) => (v === null || v === undefined || v === '' ? null
    : typeof v === 'boolean' ? (v ? 1 : 0)
      : typeof v === 'number' ? v
        : /^(true|false)$/i.test(v) ? (/^true$/i.test(v) ? 1 : 0)
          : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : String(v));
  if (a.columns.join('\u0000') !== b.columns.join('\u0000') || a.rows.length !== b.rows.length) return false;
  return a.rows.every((r, i) => r.every((v, j) => {
    const x = plain(v), y = plain(b.rows[i][j]);
    return typeof x === 'number' && typeof y === 'number' ? Math.abs(x - y) < 1e-9 : x === y;
  }));
}
