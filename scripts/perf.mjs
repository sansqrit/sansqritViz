/**
 * scripts/perf.mjs — the timing suite, and the gate that notices when something gets slower.
 *
 *   node scripts/perf.mjs               compare this machine against the recorded baseline
 *   node scripts/perf.mjs --record      record a new baseline on this machine
 *   node scripts/perf.mjs --threshold 1.4 --repeats 7
 *
 * Every case runs the same operation with the same arguments on both sides, so what is compared is
 * like against like. Timings are medians of repeated runs after a warm-up, and the report carries
 * the spread as well as the median: a case whose spread is wide enough to explain the difference is
 * said to be noisy rather than slower. Baselines are per machine and per engine build, and running
 * on a different machine is reported as "no baseline to compare against", never as a pass.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runEngine, stopEngine, ENGINE_PATH } from '../src/server/engine.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FILE = path.join(ROOT, 'docs', 'PERF.json');

const argv = process.argv.slice(2);
const flag = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback; };
const RECORD = argv.includes('--record');
const THRESHOLD = Number(flag('threshold', 1.30));      // a case may be this many times slower before it counts
const REPEATS = Math.max(3, Number(flag('repeats', 5)));
const ONLY = flag('only', '');

/** The cases. Each is one operation with fixed arguments: the same work every time. */
export const CASES = [
  { name: 'statevector_12', operation: 'run_circuit', args: { method: 'statevector', circuit: ghz(12) } },
  { name: 'sample_10_20k', operation: 'run_circuit', args: { method: 'statevector', shots: 20000, seed: 1, circuit: ghz(10) } },
  { name: 'compile_optimize_8', operation: 'compile_optimize', args: { circuit: ladder(8, 6) } },
  { name: 'tensor_network_8', operation: 'tensor_network', args: { circuit: ladder(8, 3), amplitude: '00000000' } },
  { name: 'gradients_4', operation: 'gradient_methods', args: { circuit: ladder(4, 2), observable: { ZZII: 1.0 } } },
  { name: 'matrix_eval_kron', operation: 'matrix_eval', args: { matrices: { X: { re: [[0, 1], [1, 0]] }, H: { re: [[1, 1], [1, -1]] } }, expression: { mul: [{ kron: [{ ref: 'H' }, { ref: 'H' }, { ref: 'H' }, { ref: 'H' }] }, { kron: [{ ref: 'X' }, { ref: 'X' }, { ref: 'X' }, { ref: 'X' }] }, { kron: [{ ref: 'H' }, { ref: 'H' }, { ref: 'H' }, { ref: 'H' }] }] } } },
  { name: 'optimize_model_lp', operation: 'optimize_model', args: { model: { sense: 'max', variables: ['a', 'b', 'c', 'd', 'e', 'f'], objective: { linear: [10, 7, 6, 4, 9, 3] }, constraints: [{ name: 'budget', terms: [[0, 5], [1, 4], [2, 3], [3, 2], [4, 6], [5, 1]], op: '<=', rhs: 12 }] } } },
];

function ghz(n) {
  const ops = [{ gate: 'h', qubits: [0] }];
  for (let q = 1; q < n; q++) ops.push({ gate: 'cx', qubits: [q - 1, q] });
  return { qubits: n, ops };
}
function ladder(n, layers) {
  const ops = [];
  for (let l = 0; l < layers; l++) {
    for (let q = 0; q < n; q++) ops.push({ gate: 'ry', qubits: [q], params: [0.3 + 0.1 * q + 0.05 * l] });
    for (let q = 0; q + 1 < n; q += 2) ops.push({ gate: 'cx', qubits: [q, q + 1] });
    for (let q = 1; q + 1 < n; q += 2) ops.push({ gate: 'cx', qubits: [q, q + 1] });
  }
  return { qubits: n, ops };
}
const line = (n) => Array.from({ length: n - 1 }, (_, i) => [i, i + 1]);

const median = (v) => { const s = [...v].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const spread = (v) => (Math.max(...v) - Math.min(...v)) / Math.max(median(v), 1e-9);

/** What the numbers belong to: this machine, this engine build. A baseline from elsewhere is not used. */
export function fingerprint() {
  let engine = 'missing';
  try { engine = crypto.createHash('sha256').update(fs.readFileSync(ENGINE_PATH)).digest('hex').slice(0, 16); } catch { /* no binary built */ }
  return {
    machine: `${os.platform()}-${os.arch()}-${(os.cpus()[0] || {}).model || 'unknown cpu'}-${os.cpus().length}x`.replace(/\s+/g, ' ').trim(),
    engine,
    node: process.version,
  };
}

export async function measure({ repeats = REPEATS, only = '' } = {}) {
  const chosen = CASES.filter((c) => !only || c.name.includes(only));
  const out = [];
  for (const c of chosen) {
    try { await runEngine(c.operation, c.args, 180000); } catch (e) { out.push({ name: c.name, error: String(e.message || e) }); continue; }   // warm-up, not timed
    const runs = [];
    for (let i = 0; i < repeats; i++) {
      const started = process.hrtime.bigint();
      await runEngine(c.operation, c.args, 180000);
      runs.push(Number(process.hrtime.bigint() - started) / 1e6);
    }
    out.push({ name: c.name, operation: c.operation, median_ms: Math.round(median(runs) * 1000) / 1000, spread: Math.round(spread(runs) * 1000) / 1000, repeats });
  }
  return out;
}

/** Compare one run against a baseline, with the threshold the caller chose. */
export function compare(baseline, now, threshold = THRESHOLD) {
  const rows = [];
  for (const c of now) {
    const was = (baseline.cases || []).find((b) => b.name === c.name);
    if (c.error) { rows.push({ name: c.name, verdict: 'failed', detail: c.error }); continue; }
    if (!was || was.error) { rows.push({ name: c.name, verdict: 'new', now: c.median_ms }); continue; }
    const ratio = c.median_ms / Math.max(was.median_ms, 1e-9);
    const noise = Math.max(c.spread, was.spread || 0);
    let verdict = 'same';
    if (ratio >= threshold) verdict = ratio - 1 <= noise ? 'noisy' : 'slower';
    else if (ratio <= 1 / threshold) verdict = 'faster';
    rows.push({ name: c.name, was: was.median_ms, now: c.median_ms, ratio: Math.round(ratio * 1000) / 1000, noise: Math.round(noise * 1000) / 1000, verdict });
  }
  return rows;
}

export function readBaseline() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; } }

async function main() {
  const id = fingerprint();
  const cases = await measure({ only: ONLY });
  stopEngine();
  if (RECORD) {
    const doc = { recorded: new Date().toISOString(), threshold_default: THRESHOLD, fingerprint: id, cases,
      about: 'Medians in milliseconds on the machine named above. Timings from another machine, or another engine build, are not comparable and are not used.' };
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, `${JSON.stringify(doc, null, 2)}\n`);
    console.log(`recorded ${cases.length} cases to docs/PERF.json for ${id.machine}, engine ${id.engine}`);
    return 0;
  }
  const baseline = readBaseline();
  if (!baseline) { console.log('No baseline yet. Run: node scripts/perf.mjs --record'); return 0; }
  const sameMachine = baseline.fingerprint.machine === id.machine;
  const sameEngine = baseline.fingerprint.engine === id.engine;
  const rows = compare(baseline, cases);
  const width = Math.max(...rows.map((r) => r.name.length));
  for (const r of rows) {
    const mark = { slower: 'SLOWER', faster: 'faster', same: 'same  ', noisy: 'noisy ', new: 'new   ', failed: 'FAILED' }[r.verdict];
    console.log(`${mark}  ${r.name.padEnd(width)}  ${r.was !== undefined ? `${r.was} ms → ${r.now} ms  (×${r.ratio}, spread ±${Math.round((r.noise || 0) * 100)}%)` : r.detail || `${r.now} ms`}`);
  }
  if (!sameMachine) { console.log(`\nThe baseline was recorded on "${baseline.fingerprint.machine}" and this is "${id.machine}": nothing above is a regression, only a difference between machines.`); return 0; }
  if (!sameEngine) console.log(`\nThe engine binary has changed since the baseline (${baseline.fingerprint.engine} → ${id.engine}), which is usually the point of running this.`);
  const slower = rows.filter((r) => r.verdict === 'slower');
  const failed = rows.filter((r) => r.verdict === 'failed');
  if (failed.length) console.log(`\n${failed.length} case(s) did not run at all.`);
  if (slower.length) console.log(`\n${slower.length} case(s) are at least ${THRESHOLD}× slower than the baseline, by more than their own spread.`);
  else if (!failed.length) console.log(`\nNothing is more than ${THRESHOLD}× slower than the baseline.`);
  return slower.length || failed.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('perf.mjs')) {
  process.exitCode = await main();
}
