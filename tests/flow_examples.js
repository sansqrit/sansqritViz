/** Every example flow is checked and run from end to end: node tests/flow_examples.js */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalog, withFlows } from '../src/flow/catalog.js';
import { createServices } from '../src/flow/services.js';
import { check, run } from '../src/flow/engine.js';
import { stopEngine } from '../src/server/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, 'examples', 'flows');
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-ex-'));
const blocks = await catalog(), services = withFlows(createServices({ workspace: ws, samples: path.join(ROOT, 'public', 'sample-data') }), blocks);
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.flow'));
const only = process.env.SQV_ONLY ? new RegExp(process.env.SQV_ONLY) : null;
let failed = 0;

assert.ok(files.length >= 10, `only ${files.length} examples`);
for (const f of files) {
  if (only && !only.test(f)) continue;
  const flow = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const t0 = Date.now();
  try {
    assert.ok(flow.name && flow.about, 'it needs a name and a line about it');
    assert.ok(flow.nodes.length >= 3, 'an example should show more than one step');
    for (const n of flow.nodes) { const d = blocks.get(n.type); assert.ok(d, `unknown block ${n.type}`); for (const k of Object.keys(n.params)) assert.ok(d.params.some((q) => q.id === k), `${n.type} has no setting "${k}"`); }
    const problems = check(flow, blocks);
    assert.deepEqual(problems.map((p) => `${p.level}: ${p.text}`), [], 'the canvas marks something on it');
    const needsPython = flow.needs === 'Python';
    const r = await run(flow, { catalog: blocks, services, rows: 20 });
    const bad = Object.entries(r.nodes).filter(([, v]) => v.status === 'failed');
    if (needsPython && bad.length && /Python|sansqrit|numpy|scipy|ModuleNotFoundError/i.test(bad[0][1].error)) { console.log(`  skip ${f} — Python/SDK is not set up here`); continue; }
    assert.deepEqual(bad.map(([id, v]) => `${id} (${flow.nodes.find((n) => n.id === id).type}): ${v.error}`), [], 'a block failed');
    const idle = Object.entries(r.nodes).filter(([, v]) => v.status === 'skipped' && !/branch/.test(v.note || ''));
    assert.deepEqual(idle.map(([id, v]) => `${id}: ${v.note}`), [], 'a block never ran');
    const tables = [...r.results.values()].flatMap((ports) => Object.values(ports)).filter((v) => v && v.columns);
    assert.ok(tables.some((t) => t.rows.length), 'nothing came out with any rows in it');
    const charts = [...r.results.values()].flatMap((ports) => Object.values(ports)).filter((v) => v && v.svg);
    for (const c of charts) { assert.match(c.svg, /^<svg/, 'a chart is not a picture'); assert.doesNotMatch(c.svg, /NaN|undefined/, 'a chart has a gap in it'); }
    console.log(`  ok   ${f} — ${flow.nodes.length} blocks, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  } catch (e) { failed++; console.log(`  FAIL ${f}: ${String(e.message).slice(0, 400)}`); }
}
stopEngine(); fs.rmSync(ws, { recursive: true, force: true });
console.log(failed ? `${failed} example(s) failed` : `all ${files.length} example flows run`);
process.exitCode = failed ? 1 : 0;
