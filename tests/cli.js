/**
 * tests/cli.js — the command line: flow run, process run, and bundle.
 * Everything runs locally; the bundle's own runner is executed in a folder of its own.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SQV = path.join(ROOT, 'bin', 'sqv.js');
const ENGINE = process.env.SQV_ENGINE || path.join(ROOT, 'rust', 'bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message}`); }
};
const sqv = (args, opts = {}) => spawnSync(process.execPath, [SQV, ...args], { encoding: 'utf8', cwd: ROOT, timeout: 240000, env: { ...process.env, SQV_ENGINE: ENGINE }, ...opts });
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `sqv-cli-${name}-`));

await check('sqv flow run executes a saved example and prints its result', async () => {
  const file = path.join(ROOT, 'examples', 'flows', 'bell-pair-with-and-without-noise.flow');
  assert.ok(fs.existsSync(file), 'the example flow is missing');
  const r = sqv(['flow', 'run', file]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`.slice(0, 400));
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.ok(out.results || out.outputs || out.nodes, `nothing that looks like results: ${Object.keys(out).join(', ')}`);
  // wrong input is refused, not guessed at
  const bad = path.join(tmp('flow'), 'not-a-flow.json');
  fs.writeFileSync(bad, '{"hello":"world"}');
  const r2 = sqv(['flow', 'run', bad]);
  assert.notEqual(r2.status, 0);
  assert.match(`${r2.stdout}${r2.stderr}`, /does not look like a flow/);
});

await check('sqv process run executes a business process, and --dry does nothing for real', async () => {
  const dir = tmp('process');
  const doc = {
    process: {
      name: 'Approve or reject', variables: { amount: 2000 },
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Request arrives' },
        { id: 'size', type: 'exclusiveGateway', name: 'How big?' },
        { id: 'big', type: 'scriptTask', name: 'Double it', config: { language: 'expression', code: 'amount * 2', into: 'approved' } },
        { id: 'small', type: 'scriptTask', name: 'Leave it', config: { language: 'expression', code: 'amount', into: 'approved' } },
        { id: 'end', type: 'endEvent', name: 'Done' },
      ],
      flows: [
        { id: 'f1', from: 'start', to: 'size' },
        { id: 'f2', from: 'size', to: 'big', filter: { match: 'all', conditions: [{ variable: 'amount', is: '>', value: 1000 }] } },
        { id: 'f3', from: 'size', to: 'small', default: true },
        { id: 'f4', from: 'big', to: 'end' },
        { id: 'f5', from: 'small', to: 'end' },
      ],
    },
  };
  const file = path.join(dir, 'approve.bpmn.json');
  fs.writeFileSync(file, JSON.stringify(doc, null, 2));
  const r = sqv(['process', 'run', file]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`.slice(0, 400));
  const out = JSON.parse(r.stdout);
  assert.equal(out.status, 'completed');
  assert.equal(out.variables.approved, 4000, 'the filter on the connection should have sent it the large way');
  assert.ok(out.trace.length >= 4, 'the trace should list every step');
  const dry = JSON.parse(sqv(['process', 'run', file, '--dry']).stdout);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.status, 'completed');
  assert.notEqual(JSON.stringify(dry.variables), JSON.stringify(out.variables), 'a dry run must not produce the real variables');
  fs.rmSync(dir, { recursive: true, force: true });
});

await check('sqv bundle makes a folder that runs on its own and compares with what was recorded', async () => {
  const dir = tmp('bundle');
  const circuit = { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };
  const file = path.join(dir, 'bell.json');
  fs.writeFileSync(file, JSON.stringify(circuit, null, 2));
  const out = path.join(dir, 'bell-bundle');
  const r = sqv(['bundle', file, '--out', out, '--shots', '512', '--seed', '7']);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`.slice(0, 400));
  const made = JSON.parse(r.stdout);
  assert.equal(made.kind, 'circuit');
  for (const f of ['run.mjs', 'README.md', 'expected.json', 'bundle.json', 'manifest.json', 'input/bell.json']) {
    assert.ok(fs.existsSync(path.join(out, f.replace('/', path.sep))), `${f} is missing from the bundle`);
  }
  const readme = fs.readFileSync(path.join(out, 'README.md'), 'utf8');
  assert.match(readme, /simulator results/, 'the README must say these are simulator results');
  assert.match(readme, /seed 7/);
  // the recorded result is real, not a placeholder
  const expected = JSON.parse(fs.readFileSync(path.join(out, 'expected.json'), 'utf8'));
  assert.ok(expected.result && Object.keys(expected.result).length, 'nothing was recorded');
  assert.equal(expected.arguments.seed, 7);
  // run the bundle on its own, from its own folder
  const ran = spawnSync(process.execPath, [path.join(out, 'run.mjs')], { encoding: 'utf8', cwd: out, env: { ...process.env, SQV_ENGINE: ENGINE }, timeout: 120000 });
  assert.equal(ran.status, 0, `${ran.stdout}${ran.stderr}`.slice(0, 400));
  assert.match(ran.stdout, /Same result as recorded/);
  // and it notices when the recorded answer is not what comes back
  const bent = JSON.parse(fs.readFileSync(path.join(out, 'expected.json'), 'utf8'));
  bent.result = { ...bent.result, counts: { '00': 1 } };
  fs.writeFileSync(path.join(out, 'expected.json'), JSON.stringify(bent, null, 2));
  const differs = spawnSync(process.execPath, [path.join(out, 'run.mjs')], { encoding: 'utf8', cwd: out, env: { ...process.env, SQV_ENGINE: ENGINE }, timeout: 120000 });
  assert.equal(differs.status, 1);
  assert.match(differs.stdout, /differs from the one recorded/);
  // the manifest notices the edit too
  const checked = JSON.parse(sqv(['bundle', 'check', out]).stdout || '{"problems":[]}');
  assert.ok(checked.problems.some((p) => /expected\.json has changed/.test(p)), JSON.stringify(checked.problems));
  // a flow bundle says plainly that it needs the project
  const flow = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', 'flows', 'sales-by-region.flow'), 'utf8'));
  const flowFile = path.join(dir, 'sales.flow.json');
  fs.writeFileSync(flowFile, JSON.stringify(flow));
  const flowOut = path.join(dir, 'flow-bundle');
  assert.equal(sqv(['bundle', flowFile, '--out', flowOut]).status, 0);
  assert.match(fs.readFileSync(path.join(flowOut, 'README.md'), 'utf8'), /does not stand alone/);
  const refused = spawnSync(process.execPath, [path.join(flowOut, 'run.mjs')], { encoding: 'utf8', cwd: flowOut, env: { ...process.env, SQV_ENGINE: ENGINE }, timeout: 60000 });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /runs on the blocks that live in the Sansqrit Visual project/);
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(failed ? `\n${failed} CLI check(s) failed` : '\nall 3 CLI checks passed');
process.exitCode = failed ? 1 : 0;
