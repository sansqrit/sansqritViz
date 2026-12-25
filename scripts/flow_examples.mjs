/**
 * scripts/flow_examples.mjs — writes examples/flows/*.flow.
 *
 * Each example is a flow that runs end to end on data that ships with the project, so a reader can
 * open it, press Run, and watch every block work. Run this script after changing a block's settings:
 *   node scripts/flow_examples.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'flows');
fs.mkdirSync(OUT, { recursive: true });

/** A tiny builder: b.add(type, params) places blocks left to right, b.link() joins the last two. */
function flow(name, about, build, needs = '') {
  const nodes = [], links = [];
  const api = {
    add(type, params = {}, at = {}) {
      const id = `n${nodes.length + 1}`;
      nodes.push({ id, type, x: at.x ?? 80 + nodes.length * 240, y: at.y ?? 140, params });
      return id;
    },
    link(from, to, out = 'out', into = 'in') { links.push({ id: `l${links.length + 1}`, from, out, to, in: into }); return to; },
    chain(...ids) { for (let i = 1; i < ids.length; i++) api.link(ids[i - 1], ids[i]); return ids[ids.length - 1]; },
    note(x, y, text) { (api.notes ??= []).push({ id: `t${(api.notes || []).length + 1}`, x, y, w: 260, text }); },
  };
  build(api);
  return { version: 5, name, about, needs, vars: {}, nodes, links, notes: api.notes || [], groups: [] };
}

const examples = {
  'sales-by-region': flow('Sales by region', 'Reads the sample sales file, works out the margin, and draws it by region and by month.', (b) => {
    const src = b.add('read_file', { path: 'samples/sales.csv' }, { x: 60, y: 160 });
    const rev = b.add('formula', { name: 'margin', formula: 'revenue - cost' }, { x: 300, y: 160 });
    const grp = b.add('group_by', { by: ['region'], values: [{ column: 'revenue', fn: 'sum', as: 'revenue' }, { column: 'margin', fn: 'sum', as: 'margin' }] }, { x: 540, y: 90 });
    const bar = b.add('bar_chart', { x: 'region', y: ['revenue', 'margin'], title: 'Revenue and margin by region' }, { x: 790, y: 90 });
    const month = b.add('time_groups', { column: 'date', value: 'margin', period: 'month', fn: 'sum' }, { x: 540, y: 250 });
    const line = b.add('line_chart', { x: 'month', y: ['sum_margin'], title: 'Margin by month', area: true }, { x: 790, y: 250 });
    b.chain(src, rev); b.link(rev, grp); b.link(grp, bar); b.link(rev, month); b.link(month, line);
    b.note(60, 60, 'Press Run. Every block shows how many rows it passed on and how long it took.');
  }),

  'tidy-a-messy-file': flow('Tidy a messy file', 'Checks rows against rules, tidies the text, fills what is missing, and profiles the result.', (b) => {
    const src = b.add('inline_data', { data: 'name,city,spend,joined\n  ANNE  ,  Oslo,1 200,2026-01-05\nbo,oslo,,2026-02-11\nCarlos,  LIMA ,980,2026-02-30\n,Lima,470,2026-03-02' }, { x: 60, y: 160 });
    const rules = b.add('quality_rules', { rules: [{ column: 'name', op: 'is not empty' }, { column: 'joined', op: 'matches pattern', value: '^\\d{4}-\\d{2}-(0[1-9]|[12]\\d|3[01])$' }] }, { x: 300, y: 160 });
    const tidy = b.add('clean_text', { columns: ['name', 'city'], case: 'Title Case', trim: true }, { x: 560, y: 90 });
    const space = b.add('replace_values', { columns: ['spend'], find: ' ', replace: '', mode: 'part of the text' }, { x: 800, y: 90 });
    const num = b.add('cast', { types: [{ column: 'spend', to: 'number' }], bad: 'empty' }, { x: 1040, y: 90 });
    const fill = b.add('fill_missing', { columns: ['spend'], method: 'median' }, { x: 1280, y: 90 });
    const prof = b.add('profile', {}, { x: 1520, y: 90 });
    const shape = b.add('show_table', { title: 'What the tidy table looks like' }, { x: 1760, y: 90 });
    const bad = b.add('show_table', { title: 'Rows to look at' }, { x: 560, y: 250 });
    b.chain(src, rules); b.link(rules, tidy); b.link(tidy, space); b.link(space, num); b.link(num, fill); b.link(fill, prof); b.link(prof, shape); b.link(rules, bad, 'rest');
    b.note(60, 60, 'The rules block sends rows that pass out of the top and rows to look at out of the bottom.');
  }),

  'join-customers-and-orders': flow('Join customers and orders', 'Joins two sample tables, finds the best customers, and checks nothing was lost.', (b) => {
    const cust = b.add('sample_data', { name: 'customers' }, { x: 60, y: 100 });
    const ord = b.add('sample_data', { name: 'orders' }, { x: 60, y: 260 });
    const join = b.add('join', { on: [{ a: 'customer_id', b: 'customer_id' }], how: 'inner' }, { x: 320, y: 170 });
    const amount = b.add('formula', { name: 'amount', formula: 'units * price' }, { x: 580, y: 170 });
    const grp = b.add('group_by', { by: ['name'], values: [{ column: 'amount', fn: 'sum', as: 'spend' }, { column: 'order_id', fn: 'count', as: 'orders' }] }, { x: 820, y: 100 });
    const sort = b.add('sort', { by: [{ column: 'spend', dir: 'descending' }] }, { x: 1060, y: 100 });
    const top = b.add('limit', { n: 10 }, { x: 1300, y: 100 });
    const chart = b.add('bar_chart', { x: 'name', y: ['spend'], title: 'Top customers', style: 'horizontal' }, { x: 1540, y: 100 });
    const lost = b.add('show_table', { title: 'Orders with no customer' }, { x: 820, y: 300 });
    b.link(cust, join, 'out', 'a'); b.link(ord, join, 'out', 'b');
    b.link(join, amount); b.link(amount, grp); b.link(grp, sort); b.link(sort, top); b.link(top, chart); b.link(join, lost, 'rest');
  }),

  'forecast-demand': flow('Forecast demand', 'Compares several ways of forecasting the sample demand series and draws the best one.', (b) => {
    const src = b.add('sample_data', { name: 'daily demand' }, { x: 60, y: 160 });
    const fc = b.add('forecast', { column: 'demand', date: 'date', steps: 21, season: 7 }, { x: 320, y: 160 });
    const chart = b.add('line_chart', { x: 'when', y: ['value', 'forecast'], title: 'Demand, and the next three weeks' }, { x: 600, y: 90 });
    const scores = b.add('show_table', { title: 'How each method did on held-out days' }, { x: 600, y: 260 });
    b.link(src, fc); b.link(fc, chart); b.link(fc, scores, 'scores');
    b.note(60, 60, 'The scores table is measured on days the methods did not see, so the winner is not chosen on its own training data.');
  }),

  'predict-machine-failures': flow('Predict machine failures', 'Trains on part of the data, measures on the rest, and shows which signals matter.', (b) => {
    const src = b.add('sample_data', { name: 'machine failures' }, { x: 60, y: 170 });
    const split = b.add('split', { share: 70, mode: 'same', by: 'failed' }, { x: 300, y: 170 });
    const model = b.add('random_forest', { target: 'failed', trees: 60 }, { x: 540, y: 90 });
    const apply = b.add('apply_model', { name: 'predicted' }, { x: 800, y: 230 });
    const score = b.add('evaluate', { truth: 'failed', prediction: 'predicted' }, { x: 1040, y: 230 });
    const chart = b.add('bar_chart', { x: 'measure', y: ['value'], title: 'How well it does on rows it never saw' }, { x: 1300, y: 230 });
    const matrix = b.add('show_table', { title: 'What it got right and wrong' }, { x: 1300, y: 60 });
    b.link(src, split); b.link(split, model); b.link(model, apply, 'model', 'model'); b.link(split, apply, 'test', 'in');
    b.link(apply, score); b.link(score, chart); b.link(score, matrix, 'matrix');
    b.note(60, 60, 'The model is trained on 70% of the rows and measured on the other 30%, which it never sees.');
  }),

  'bell-pair-with-and-without-noise': flow('A Bell pair, with and without noise', 'Runs the same two-qubit circuit on the exact simulator and on a noisy one, and compares the counts.', (b) => {
    const circ = b.add('algo_bell', {}, { x: 60, y: 170 });
    const ideal = b.add('simulate', { shots: 4000 }, { x: 320, y: 80 });
    const noisy = b.add('noisy_run', { noise: 'superconducting-like', shots: 4000 }, { x: 320, y: 260 });
    const a = b.add('bar_chart', { x: 'bits', y: ['share'], title: 'Exact' }, { x: 580, y: 80 });
    const c = b.add('bar_chart', { x: 'bits', y: ['share', 'share without noise'], title: 'Noise moves weight onto 01 and 10' }, { x: 580, y: 260 });
    const pic = b.add('circuit_picture', {}, { x: 60, y: 330 });
    b.link(circ, ideal, 'circuit', 'circuit'); b.link(circ, noisy, 'circuit', 'circuit'); b.link(circ, pic, 'circuit', 'circuit');
    b.link(ideal, a); b.link(noisy, c);
    b.note(60, 60, 'Both runs use the same circuit block, so the only difference is the noise model.');
  }),

  'lowest-energy-of-a-spin-chain': flow('Lowest energy of a spin chain', 'Works out the exact lowest energy, then looks for it with a variational circuit, and shows the gap.', (b) => {
    const h = b.add('spin_model', { model: 'ising', sites: 4, j: 1, h: 0.8 }, { x: 60, y: 170 });
    const exact = b.add('lowest_energy', {}, { x: 320, y: 70 });
    const vqe = b.add('vqe', { layers: 2, restarts: 2, optimizer: 'l-bfgs' }, { x: 320, y: 260 });
    const terms = b.add('show_table', { title: 'The Hamiltonian, term by term' }, { x: 60, y: 330 });
    const both = b.add('union', { source: 'from' }, { x: 600, y: 160 });
    const chart = b.add('bar_chart', { x: 'from', y: ['energy'], title: 'Exact energy against the circuit’s best' }, { x: 860, y: 160 });
    b.link(h, exact); b.link(h, vqe); b.link(h, terms);
    b.link(exact, both, 'out', 'in'); b.link(vqe, both, 'out', 'in'); b.link(both, chart);
    b.note(60, 60, 'Four sites is small enough to solve exactly, which is the only honest way to say how close the circuit got.');
  }),

  'quantum-or-classical': flow('Quantum or classical?', 'Runs a quantum kernel and three ordinary models on the same rows and reports what each scored.', (b) => {
    const src = b.add('sample_data', { name: 'machine failures' }, { x: 60, y: 170 });
    const pick = b.add('select', { mode: 'keep', columns: ['age_years', 'load', 'temperature', 'failed'] }, { x: 300, y: 170 });
    const race = b.add('quantum_or_classical', { target: 'failed', epochs: 12 }, { x: 560, y: 170 });
    const chart = b.add('bar_chart', { x: 'model', y: ['test accuracy'], title: 'Score on rows none of them saw', style: 'horizontal' }, { x: 840, y: 90 });
    const table = b.add('show_table', { title: 'Each method, in full' }, { x: 840, y: 270 });
    b.chain(src, pick, race); b.link(race, chart); b.link(race, table);
    b.note(60, 60, 'Every method is measured the same way, on the same held-out rows. The quantum kernel is not given an easier test.');
  }),

  'how-error-correction-holds-up': flow('How error correction holds up', 'Simulates a repetition code at several distances and noise levels, and draws where it starts to help.', (b) => {
    const err = b.add('code_error', { code: 'repetition', distances: '3, 5, 7', rates: '0.02, 0.05, 0.08, 0.12', shots: 6000 }, { x: 60, y: 170 });
    const chart = b.add('line_chart', { x: 'physical_rate', y: ['logical_rate'], series: 'distance', title: 'Logical error against physical error' }, { x: 360, y: 90 });
    const table = b.add('show_table', { title: 'Every point' }, { x: 360, y: 280 });
    b.link(err, chart); b.link(err, table);
    b.note(60, 60, 'Below the crossing point a longer code helps; above it, more qubits make things worse. This is a repetition code, which only catches bit flips.');
  }),

  'plan-a-delivery-round': flow('Plan a delivery round', 'Builds routes for one van per load limit, and shows the stops in the order they are visited.', (b) => {
    const stops = b.add('sample_data', { name: 'delivery stops' }, { x: 60, y: 170 });
    const routes = b.add('routes', { capacity: 10 }, { x: 320, y: 170 });
    const chart = b.add('scatter_chart', { x: 'x', y: 'y', series: 'vehicle', title: 'Stops, coloured by van' }, { x: 600, y: 90 });
    const table = b.add('show_table', { title: 'Stop by stop' }, { x: 600, y: 270 });
    const report = b.add('show_table', { title: 'Distance and load' }, { x: 600, y: 400 });
    b.link(stops, routes); b.link(routes, chart); b.link(routes, table); b.link(routes, report, 'report');
    b.note(60, 60, 'The report says what the plan costs and which method found it, so it can be compared with another.');
  }),

  'does-the-quantum-kernel-help': flow('Does the quantum kernel help?', 'Runs the engine’s own benchmarks on three cases and puts the verdicts side by side.', (b) => {
    const cases = ['credit_risk', 'demand_forecast', 'quality_inspection'];
    const runs = cases.map((c, i) => b.add('engine_ml_benchmark', { x_case: c }, { x: 60, y: 80 + i * 150 }));
    const all = b.add('union', { mode: 'all', source: 'case' }, { x: 380, y: 230 });
    const keep = b.add('filter', { match: 'any', conditions: [{ column: 'name', op: '=', value: 'verdict' }, { column: 'name', op: '=', value: 'quantum_score' }, { column: 'name', op: '=', value: 'baseline_score' }] }, { x: 640, y: 230 });
    const table = b.add('show_table', { title: 'Quantum against the classical baseline, case by case' }, { x: 900, y: 230 });
    for (const r of runs) b.link(r, all);
    b.link(all, keep); b.link(keep, table);
    b.note(60, 10, 'These blocks run the benchmarks in the Rust engine. The verdict is the engine’s own, measured on data neither model was tuned on.');
  }),

  'branch-on-data-quality': flow('Branch on data quality', 'Sends sound readings one way and the odd ones the other, and only draws the odd ones if there are any.', (b) => {
    const src = b.add('sample_data', { name: 'sensor readings' }, { x: 60, y: 200 });
    const out = b.add('outliers', { column: 'temperature', method: 'mad', limit: 3.5, action: 'split' }, { x: 300, y: 200 });
    const ask = b.add('decision', { mode: 'rows', n: 0 }, { x: 560, y: 320 });
    const chart = b.add('line_chart', { x: 'time', y: ['temperature'], series: 'sensor', title: 'Readings that look sound' }, { x: 820, y: 110 });
    const odd = b.add('bar_chart', { x: 'time', y: ['temperature'], title: 'Readings to check' }, { x: 820, y: 320 });
    const note = b.add('show_table', { title: 'Nothing looked odd' }, { x: 820, y: 460 });
    b.link(src, out); b.link(out, chart); b.link(out, ask, 'rest', 'in'); b.link(ask, odd, 'yes', 'in'); b.link(ask, note, 'no', 'in');
    b.note(60, 80, 'Only one side of the question runs: the other is marked as a branch that was not taken.');
  }),

  'ask-python-for-help': flow('Ask Python for help', 'Hands a table to Python for a step the blocks do not cover, and carries on with what comes back.', (b) => {
    const src = b.add('sample_data', { name: 'sales' }, { x: 60, y: 170 });
    const py = b.add('python', { code: '# data is a list of dicts; set `result` to a list of dicts.\nby = {}\nfor row in data:\n    key = row["region"]\n    by[key] = by.get(key, 0) + (row["revenue"] or 0)\nresult = [{"region": k, "revenue": round(v, 2)} for k, v in sorted(by.items())]' }, { x: 320, y: 170 });
    const chart = b.add('bar_chart', { x: 'region', y: ['revenue'], title: 'Worked out in Python' }, { x: 640, y: 90 });
    const text = b.add('value_to_table', {}, { x: 640, y: 270 });
    const printed = b.add('show_table', { title: 'What Python printed' }, { x: 900, y: 270 });
    b.link(src, py); b.link(py, chart); b.link(py, text, 'text', 'value'); b.link(text, printed);
    b.note(60, 60, 'Python must be set up under Settings. Without it this block says so instead of quietly skipping the step.');
  }, 'Python'),
};

let written = 0;
for (const [file, flowObj] of Object.entries(examples)) { fs.writeFileSync(path.join(OUT, `${file}.flow`), `${JSON.stringify(flowObj, null, 2)}\n`); written++; }
console.log(`${written} example flows written to examples/flows`);
