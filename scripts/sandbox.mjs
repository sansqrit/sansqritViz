/**
 * scripts/sandbox.mjs — a sandbox somebody new can run in a few minutes, with data that ships here.
 *
 *   node scripts/sandbox.mjs            set it up and run the tour
 *   node scripts/sandbox.mjs --into <dir>   put it somewhere else than workspace/Sandbox
 *   node scripts/sandbox.mjs --check    set it up in a temporary folder, run it, delete it again
 *
 * It needs no account, no network and no key. Every step says what it did and how long it took, and
 * the last line is the total, so the claim "this takes a few minutes" is measured rather than asserted.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEngine, stopEngine } from '../src/server/engine.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const CHECK = argv.includes('--check');

/** The sample files. Small on purpose: a reader should be able to see all of it. */
export const SAMPLES = {
  'bell.json': JSON.stringify({ qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] }, null, 2),
  'spin-chain.json': JSON.stringify({ qubits: 4, ops: [{ gate: 'ry', qubits: [0], params: [0.7] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'ry', qubits: [2], params: [0.4] }, { gate: 'cx', qubits: [2, 3] }, { gate: 'cx', qubits: [1, 2] }] }, null, 2),
  'orders.csv': 'order_id,region,amount,status\n1001,North,420,paid\n1002,South,1980,paid\n1003,North,75,refunded\n1004,East,3200,paid\n1005,South,610,pending\n1006,East,145,paid\n',
  'README.md': `# Sandbox

Everything here runs offline against the simulator that ships with this project. No account, no key,
no provider. Open any file from the app, or use the command line:

    node bin/sqv.js engine run_circuit --args bell.json
    node bin/sqv.js process run approve.bpmn.json
    node scripts/sandbox.mjs

The numbers you see are simulator results. Nothing here is a statement about a real machine.
`,
};

/** A small process that reads the sample orders and decides something about them. */
export const SANDBOX_PROCESS = {
  process: {
    name: 'Check an order',
    variables: { amount: 1980, region: 'South' },
    nodes: [
      { id: 'start', type: 'startEvent', name: 'An order arrives' },
      { id: 'size', type: 'exclusiveGateway', name: 'How large is it?' },
      { id: 'review', type: 'scriptTask', name: 'Flag for review', config: { language: 'expression', code: '"review"', into: 'decision' } },
      { id: 'auto', type: 'scriptTask', name: 'Approve it', config: { language: 'expression', code: '"approved"', into: 'decision' } },
      { id: 'quantum', type: 'quantumTask', name: 'Sample the Bell pair', config: { circuit: 'bell.json', shots: 256, seed: 3, into: 'bell' } },
      { id: 'end', type: 'endEvent', name: 'Decided' },
    ],
    flows: [
      { id: 'f1', from: 'start', to: 'size' },
      { id: 'f2', from: 'size', to: 'review', filter: { match: 'all', conditions: [{ variable: 'amount', is: '>', value: 1000 }] } },
      { id: 'f3', from: 'size', to: 'auto', default: true },
      { id: 'f4', from: 'review', to: 'quantum' },
      { id: 'f5', from: 'auto', to: 'quantum' },
      { id: 'f6', from: 'quantum', to: 'end' },
    ],
  },
};

export function install(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const written = [];
  for (const [name, text] of Object.entries(SAMPLES)) { fs.writeFileSync(path.join(dir, name), text); written.push(name); }
  fs.writeFileSync(path.join(dir, 'approve.bpmn.json'), `${JSON.stringify(SANDBOX_PROCESS, null, 2)}\n`);
  written.push('approve.bpmn.json');
  const flow = path.join(ROOT, 'examples', 'flows', 'sales-by-region.flow');
  if (fs.existsSync(flow)) { fs.copyFileSync(flow, path.join(dir, 'sales-by-region.flow')); written.push('sales-by-region.flow'); }
  return written.sort();
}

/** The tour. Each step returns one line a person can read. */
export async function tour(dir, say = console.log) {
  const steps = [];
  const step = async (title, fn) => {
    const started = Date.now();
    try { const line = await fn(); steps.push({ title, ok: true, ms: Date.now() - started, line }); say(`  ok   ${title} — ${line} (${Date.now() - started} ms)`); }
    catch (e) { steps.push({ title, ok: false, ms: Date.now() - started, line: e.message }); say(`  FAIL ${title} — ${e.message}`); }
  };

  await step('a Bell pair, sampled', async () => {
    const r = await runEngine('run_circuit', { circuit: JSON.parse(SAMPLES['bell.json']), shots: 1024, seed: 1, method: 'statevector' });
    const counts = r.counts || r.result?.counts || {};
    const both = (counts['00'] || 0) + (counts['11'] || 0);
    return `${Object.keys(counts).length} outcomes, ${both} of 1024 shots were 00 or 11`;
  });

  await step('the same circuit under noise', async () => {
    const r = await runEngine('run_circuit', { circuit: JSON.parse(SAMPLES['bell.json']), shots: 1024, seed: 1, method: 'density', noise: { depolarizing: 0.02 } });
    const counts = r.counts || {};
    const wrong = (counts['01'] || 0) + (counts['10'] || 0);
    return `${wrong} of 1024 shots came out mismatched, which is what the noise does`;
  });

  await step('what a 4-qubit spin chain is worth, as an observable', async () => {
    const r = await runEngine('expectation', { circuit: JSON.parse(SAMPLES['spin-chain.json']), observable: [['ZZII', 1], ['IZZI', 1], ['IIZZ', 1]] });
    const e = r.expectation ?? r.value ?? r.total;
    if (typeof e !== 'number') throw new Error(`no number came back: ${Object.keys(r).join(', ')}`);
    return `the three neighbour terms add up to ${e.toFixed(4)}`;
  });

  await step('a business process, decided and sampled', async () => {
    const engine = await import('../src/bpmn/engine.js');
    const handlers = await import('../src/bpmn/handlers.js');
    const { createServices } = await import('../src/flow/services.js');
    const services = createServices({ workspace: dir });
    const out = await engine.runProcess(SANDBOX_PROCESS.process, { handlers: handlers.createHandlers(services, {}), maxSteps: 200 });
    if (out.status !== 'completed') throw new Error(`the process ended as "${out.status}"`);
    return `${out.trace.length} steps, decision "${out.variables.decision}", ${Object.keys(out.variables).filter((k) => k.startsWith('bell')).length} variable(s) from the quantum step`;
  });

  await step('the sample data, grouped', async () => {
    const rows = SAMPLES['orders.csv'].trim().split('\n').slice(1).map((l) => l.split(','));
    const paid = rows.filter((r) => r[3] === 'paid');
    const total = paid.reduce((s, r) => s + Number(r[2]), 0);
    if (paid.length !== 4) throw new Error(`expected 4 paid orders, counted ${paid.length}`);
    return `${rows.length} orders, ${paid.length} paid, ${total} in total`;
  });

  return steps;
}

async function main() {
  const dir = CHECK ? fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-sandbox-')) : path.resolve(flag('into', path.join(ROOT, 'workspace', 'Sandbox')));
  const started = Date.now();
  const written = install(dir);
  console.log(`Sandbox in ${CHECK ? 'a temporary folder' : path.relative(ROOT, dir).replace(/\\/g, '/')}: ${written.join(', ')}\n`);
  const steps = await tour(dir);
  stopEngine();
  const failed = steps.filter((s) => !s.ok).length;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n${steps.length - failed} of ${steps.length} steps in ${seconds} s, offline, with no account and no key.`);
  if (CHECK) fs.rmSync(dir, { recursive: true, force: true });
  else console.log(`Open the app and look in ${path.relative(ROOT, dir).replace(/\\/g, '/')} to carry on from here.`);
  return failed ? 1 : 0;
}

if ((process.argv[1] || '').endsWith('sandbox.mjs')) process.exitCode = await main();
