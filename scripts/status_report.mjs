// The status report as an Excel workbook: `node scripts/status_report.mjs`.
// Feature rows come from docs/COVERAGE.csv (run scripts/coverage.mjs first); the
// requests and pending lists come from scripts/status_notes.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCSV } from '../src/core/dataio.js';
import { workbook } from './xlsx_write.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const notes = JSON.parse(fs.readFileSync(path.join(root, 'scripts/status_notes.json'), 'utf8'));
const parsed = parseCSV(fs.readFileSync(path.join(root, 'docs/COVERAGE.csv'), 'utf8').replace(/^\uFEFF/, ''));
const table = (Array.isArray(parsed) ? parsed : parsed.rows).map((r) => r.map((v) => (v === null || v === undefined ? '' : String(v))));
const header = table[0];
// the CSV guards a leading - = + @ with an apostrophe; a spreadsheet cell written here does not need it
const plain = (v) => v.replace(/^'(?=[-=+@])/, '');
const rows = table.slice(1).filter((r) => r[0]).map((r) => Object.fromEntries(header.map((h, i) => [h, plain(r[i] ?? '')])))
  .map((r) => ({ ...r, priority: r.priority === '-' || !r.priority ? 'Unset' : r.priority }));

const STATUS = ['implemented', 'partial', 'not implemented', 'needs external', 'not code'];
const STYLE = { implemented: 'good', partial: 'warn', 'not implemented': 'bad', 'needs external': 'info', 'not code': 'mute' };
const ASKS = [[/usability/i, 'a usability test'], [/against NumPy/i, 'a comparison with NumPy'], [/against Qiskit/i, 'a comparison with Qiskit'], [/cost and latency within budget/i, 'a cost and latency measurement against a budget'], [/held-out/i, 'an evaluation on held-out data'], [/user study/i, 'a user study'], [/hardware calibration/i, 'hardware calibration data']];

function missing(r) {
  if (r.status === 'implemented') return '';
  if (notes.missing[r.id]) return notes.missing[r.id];
  if (/measurements or studies/.test(r.reason)) return `The code exists. Not produced: ${ASKS.filter(([re]) => re.test(r.acceptance)).map(([, t]) => t).join(', ') || 'the measurement or study the acceptance text asks for'}.`;
  if (r.status === 'partial') return 'Only part of the acceptance text is covered by the evidence shown. The uncovered part was not written down row by row.';
  return r.reason || 'Not built.';
}
function builtIn(r) {
  if (!r.operations) return '';
  // check names are sentences, so evidence from Rust is recognised by its test names (op__case, or a tagged test)
  const js = /(^| )check:/.test(r.operations), rust = /(^| )test:/.test(r.operations) || /(^| )[a-z0-9_]+__[a-z0-9_]+( |$)/.test(r.tests);
  return js && rust ? 'Rust and JavaScript' : js ? 'JavaScript' : 'Rust engine';
}

const HEAD = ['ID', 'Priority', 'Area', 'Workstream', 'Feature', 'Status', 'What is missing', 'Built in', 'Evidence (tests and checks)', 'Acceptance text'];
const WIDTHS = [11, 8, 22, 22, 46, 15, 50, 17, 45, 60];
const line = (r) => [r.id, r.priority, r.sheet, r.workstream, r.feature, { v: r.status, s: STYLE[r.status] }, missing(r), builtIn(r), r.tests.slice(0, 600), r.acceptance].map((c) => (typeof c === 'object' ? c : { v: c, s: 'wrap' }));
const list = (name, filter) => ({ name, widths: WIDTHS, freeze: 1, filter: 1, rows: [HEAD.map((v) => ({ v, s: 'head' })), ...rows.filter(filter).map(line)] });

const last = rows.length + 1;
const range = (col) => `'All features'!$${col}$2:$${col}$${last}`;
const priorities = [...new Set(rows.map((r) => r.priority))].sort();
const summary = [
  [{ v: 'Sansqrit Visual: what is done and what is pending', s: 'title' }],
  [{ v: `As of ${notes.asOf}. ${rows.length} catalog rows. Counts are formulas over the 'All features' sheet.`, s: 'note' }],
  [],
  ['Priority', ...STATUS, 'Total'].map((v) => ({ v, s: 'head' })),
];
for (const p of priorities) {
  const y = summary.length + 1;
  summary.push([{ v: p, s: 'bold' }, ...STATUS.map((s, i) => ({ v: rows.filter((r) => r.priority === p && r.status === s).length, f: `COUNTIFS(${range('B')},$A${y},${range('F')},${'BCDEF'[i]}$4)`, s: STYLE[s] })), { v: rows.filter((r) => r.priority === p).length, f: `SUM(B${y}:F${y})`, s: 'bold' }]);
}
const first = 5, end = summary.length, total = end + 1;
summary.push([{ v: 'All', s: 'bold' }, ...STATUS.map((s, i) => ({ v: rows.filter((r) => r.status === s).length, f: `SUM(${'BCDEF'[i]}${first}:${'BCDEF'[i]}${end})`, s: 'bold' })), { v: rows.length, f: `SUM(G${first}:G${end})`, s: 'bold' }]);
summary.push([{ v: 'Share', s: 'wrap' }, ...STATUS.map((s, i) => ({ v: `${((rows.filter((r) => r.status === s).length / rows.length) * 100).toFixed(1)}%`, f: `TEXT(${'BCDEF'[i]}${total}/G${total},"0.0%")`, s: 'wrap' }))]);
summary.push([], [{ v: 'What the statuses mean', s: 'bold' }]);
for (const [s, meaning] of [['implemented', 'A test or check claims the row and passed. This is the author\'s reading of the acceptance text, not an independent review.'], ['partial', 'Some of the row is covered. See the What is missing column.'], ['not implemented', 'Nothing claims the row.'], ['needs external', 'Needs an account, hardware, hosted service, third-party library or classical tool this build does not have.'], ['not code', 'Business, legal or process work.']]) summary.push([{ v: s, s: STYLE[s] }, { v: meaning, s: 'wrap' }]);

const requests = { name: 'Your requests', widths: [62, 13, 62, 70], freeze: 1, filter: 1, rows: [['What you asked for', 'Status', 'What exists', 'What is missing'].map((v) => ({ v, s: 'head' })), ...notes.requests.map(([a, s, c, d]) => [{ v: a, s: 'wrap' }, { v: s, s: s === 'Done' ? 'good' : s === 'Partial' ? 'warn' : 'bad' }, { v: c, s: 'wrap' }, { v: d, s: 'wrap' }])] };
const pending = { name: 'Pending work', widths: [6, 62, 80, 34], freeze: 1, rows: [['#', 'Item', 'Detail', 'Who or what it waits on'].map((v) => ({ v, s: 'head' })), ...notes.pending.map((r) => r.map((v) => ({ v, s: 'wrap' })))] };

const streams = [...new Set(rows.map((r) => `${r.sheet}\u0001${r.workstream}`))];
const byStream = {
  name: 'By workstream', widths: [30, 34, 14, 10, 17, 15, 10, 8], freeze: 1, filter: 1,
  rows: [['Area', 'Workstream', ...STATUS, 'Total'].map((v) => ({ v, s: 'head' })), ...streams.map((key, n) => {
    const [area, stream] = key.split('\u0001'), y = n + 2;
    return [{ v: area, s: 'wrap' }, { v: stream, s: 'wrap' }, ...STATUS.map((s) => ({ v: rows.filter((r) => r.sheet === area && r.workstream === stream && r.status === s).length, f: `COUNTIFS(${range('C')},$A${y},${range('D')},$B${y},${range('F')},"${s}")`, s: 'wrap' })), { v: rows.filter((r) => r.sheet === area && r.workstream === stream).length, f: `SUM(C${y}:G${y})`, s: 'bold' }];
  })],
};

const sheets = [
  { name: 'Summary', widths: [20, 60, 12, 17, 17, 12, 10], rows: summary },
  requests, pending,
  list('All features', () => true),
  list('Partial', (r) => r.status === 'partial'),
  list('Not implemented', (r) => r.status === 'not implemented'),
  list('Needs external', (r) => r.status === 'needs external'),
  list('Not code', (r) => r.status === 'not code'),
  byStream,
];
// the meanings column is wide; keep the count columns readable
sheets[0].widths = [20, 16, 12, 17, 17, 12, 10];
sheets[0].rows = sheets[0].rows.map((r) => (r.length === 2 && STATUS.includes(r[0]?.v) ? [r[0], { v: r[1].v, s: 'plain' }] : r));

fs.mkdirSync(path.join(root, 'reports'), { recursive: true });
const out = path.join(root, 'reports', 'Sansqrit_Status_Report.xlsx');
fs.writeFileSync(out, workbook(sheets));
console.log(`wrote reports/Sansqrit_Status_Report.xlsx: ${sheets.map((s) => `${s.name} ${s.rows.length}`).join(', ')}`);
console.log(STATUS.map((s) => `${s} ${rows.filter((r) => r.status === s).length}`).join(', '));
const built = {};
for (const r of rows) if (builtIn(r)) built[builtIn(r)] = (built[builtIn(r)] || 0) + 1;
console.log(JSON.stringify(built));
