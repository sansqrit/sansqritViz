/**
 * The dataset registry: every sample dataset that ships with this project, with where it came from,
 * what licence it carries, which version it is, how it is split, and the hash of the exact bytes.
 *
 * Two things this is careful about:
 *  - Splits are rules, not files. A split says "rows 0 to 3 of the sorted order", so the same split
 *    comes out the same on every computer, and nobody has to trust a shuffled copy.
 *  - Nothing here is a real person or a real company. Every row was written for this project, and
 *    the registry says so instead of leaving the reader to wonder.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));

/** Declared facts. The hash is checked against the file, never copied from it. */
export const DATASETS = [
  {
    id: 'sales', version: '1.0.0', path: 'public/sample-data/sales.csv', format: 'csv',
    title: 'Invented sales lines',
    about: 'Sales by date, region and product, with units, price, revenue and cost. Used by the example flows and the sandbox.',
    source: 'Written for this project. No real customer, company or order.',
    licence: 'MIT', personal_data: false, rows_have_a_header: true,
    splits: { train: { from: 0, to: 0.7 }, test: { from: 0.7, to: 1 } },
    key: null,   // no identifier column: a row is a date, region and product together
  },
  {
    id: 'customers', version: '1.0.0', path: 'public/sample-data/customers.csv', format: 'csv',
    title: 'Invented customers',
    about: 'People to join the orders against, for the "join two tables" example.',
    source: 'Written for this project. The names and addresses belong to nobody.',
    licence: 'MIT', personal_data: false, rows_have_a_header: true,
    splits: { train: { from: 0, to: 0.7 }, test: { from: 0.7, to: 1 } },
    key: 'customer_id',
  },
];

const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Read a CSV into rows of objects, in file order, with no shuffling anywhere. */
export function readCsv(abs) {
  const text = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '').trim();
  const lines = text.split(/\r?\n/);
  const head = lines[0].split(',').map((h) => h.trim());
  return lines.slice(1).filter((l) => l.trim()).map((l) => {
    const cells = l.split(',');
    return Object.fromEntries(head.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

/**
 * One dataset, as it is on this computer: the declared facts plus the measured ones.
 * `rows` is how many there are, `sha256` is of the bytes now, and `split_rows` says exactly which
 * rows each split takes.
 */
export function describe(id) {
  const d = DATASETS.find((x) => x.id === id);
  if (!d) throw new Error(`There is no dataset called "${id}". There are: ${DATASETS.map((x) => x.id).join(', ')}.`);
  const abs = path.join(ROOT, d.path);
  if (!fs.existsSync(abs)) return { ...d, present: false, why: `${d.path} is not in this copy of the project.` };
  const rows = d.format === 'csv' ? readCsv(abs) : JSON.parse(fs.readFileSync(abs, 'utf8'));
  const n = rows.length;
  const split_rows = Object.fromEntries(Object.entries(d.splits).map(([name, s]) => {
    const from = Math.round(s.from * n), to = Math.round(s.to * n);
    return [name, { from, to, count: to - from }];
  }));
  const counted = Object.values(split_rows).reduce((a, b) => a + b.count, 0);
  return {
    ...d, present: true, bytes: fs.statSync(abs).size, sha256: hash(abs), rows: n,
    columns: n ? Object.keys(rows[0]) : [],
    key_is_a_column: d.key === null ? null : (n ? Object.keys(rows[0]).includes(d.key) : false),
    split_rows,
    splits_cover_every_row: counted === n,
    about_splits: 'Splits are row ranges over the file as it is, in file order. Nothing is shuffled, so the same rows come out on every computer.',
  };
}

/** Every dataset, described. */
export function listDatasets() {
  const list = DATASETS.map((d) => describe(d.id));
  return {
    datasets: list,
    licences: [...new Set(list.map((d) => d.licence))],
    personal_data: list.some((d) => d.personal_data),
    about: 'Every dataset here was written for this project and carries the project licence. None of it describes a real person or company.',
  };
}

/** The rows of one split, ready to use. */
export function rows(id, split = null) {
  const d = describe(id);
  if (!d.present) throw new Error(d.why);
  const abs = path.join(ROOT, d.path);
  const all = d.format === 'csv' ? readCsv(abs) : JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (!split) return all;
  const range = d.split_rows[split];
  if (!range) throw new Error(`"${id}" has no split called "${split}". It has: ${Object.keys(d.split_rows).join(', ')}.`);
  return all.slice(range.from, range.to);
}
