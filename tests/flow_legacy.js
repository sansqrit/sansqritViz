/** Every flow saved by the old canvas is opened on the new one, and every old block is accounted for. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convert, isOldFlow } from '../src/flow/legacy.js';
import { catalog } from '../src/flow/catalog.js';
import { check, order, paramsOf } from '../src/flow/engine.js';
import { stopEngine } from '../src/server/engine.js';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
const blocks = await catalog(), failed = [];
const dir = path.join(root, 'public/generated-examples'), files = fs.readdirSync(dir).filter((f) => f.endsWith('.sanskrit'));
assert.ok(files.length > 100, 'the old examples are missing');

let nodes = 0, real = 0, retired = 0, lost = 0; const kinds = new Map(), reasons = new Map();
for (const f of files) {
  const old = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  assert.ok(isOldFlow(old), `${f} is not recognised as an old flow`);
  let out; try { out = convert(old, blocks, f); } catch (e) { failed.push([f, e]); continue; }
  const { flow, notes } = out;
  try {
    assert.equal(flow.nodes.length, old.blocks.length, 'a block went missing');
    assert.equal(new Set(flow.nodes.map((n) => n.id)).size, flow.nodes.length, 'two blocks share an id');
    assert.ok(flow.links.length <= (old.wires || []).length, 'a connection was invented');
    assert.equal(order(flow).loop.length, 0, 'the converted flow has a circle');
    for (const n of flow.nodes) {
      nodes++; const d = blocks.get(n.type); assert.ok(d, `unknown block ${n.type}`);
      if (n.type === 'old_block') { retired++; assert.ok(n.params.why && n.params.was, 'a retired block says nothing'); reasons.set(n.params.was, n.params.why); } else { real++; kinds.set(`${old.blocks.find((b) => String(b.id || b.uid) === n.id)?.type} → ${n.type}`, (kinds.get(n.type) || 0) + 1); }
      for (const k of Object.keys(n.params)) assert.ok(d.params.some((q) => q.id === k), `${n.type} got a setting it does not have: ${k}`);
      const p = paramsOf(d, n); for (const q of d.params) if (q.type === 'select' && q.options) assert.ok(q.options.some((o) => [].concat(o)[0] === p[q.id]), `${n.type}.${q.id} is not one of its choices: ${p[q.id]}`);
    }
    for (const l of flow.links) {
      const a = blocks.get(flow.nodes.find((n) => n.id === l.from).type), b = blocks.get(flow.nodes.find((n) => n.id === l.to).type);
      assert.ok(a.out.some((o) => o.id === l.out) && b.in.some((i) => i.id === l.in), 'a connection points at a port that is not there');
    }
    lost += (old.wires || []).length - flow.links.length;
    const bad = check(flow, blocks).filter((p) => /not one of|must be|does not exist|gives a/.test(p.text));
    assert.deepEqual(bad.map((x) => x.text), [], 'the converted flow has settings or connections the canvas refuses');
    assert.ok(notes.every((n) => n.text && ['info', 'warning'].includes(n.level)), 'a note is empty');
  } catch (e) { failed.push([f, e]); }
}

// the converter is honest about what it cannot do
const { flow: f2, notes: n2 } = convert({ title: 't', blocks: [{ id: 'a', type: 'applied_protein_folding', params: {} }, { id: 'b', type: 'openai_block', params: {} }, { id: 'c', type: 'applied_portfolio_optimization', params: {} }], wires: [{ fid: 'a', tid: 'b' }] }, blocks);
assert.equal(f2.nodes[0].type, 'old_block'); assert.match(f2.nodes[0].params.why, /hash of its settings/);
assert.equal(f2.nodes[1].type, 'old_block'); assert.match(f2.nodes[1].params.why, /model provider/);
assert.equal(f2.nodes[2].type, 'engine_industry_benchmark'); assert.equal(f2.nodes[2].params.x_use_case, 'collateral_allocation');
assert.ok(n2.some((n) => /real result against a classical baseline/.test(n.text)));
assert.equal(f2.links.length, 0, 'a retired block has no ports, so its connections go');
for (const bad of [null, {}, { blocks: 'x' }]) assert.throws(() => convert(bad, blocks), /not a flow|no blocks/);
const gate = convert({ blocks: [{ id: 'r', type: 'quantum_register', params: { n_qubits: 3 } }, { id: 'g', type: 'h_gate', params: { qubit: 1 } }, { id: 'c', type: 'cnot_gate', params: { control: 1, target: 2 } }, { id: 'm', type: 'measure_all', params: { shots: 256 } }], wires: [{ fid: 'r', tid: 'g' }, { fid: 'g', tid: 'c' }, { fid: 'c', tid: 'm' }] }, blocks).flow;
assert.deepEqual(gate.nodes.map((n) => n.type), ['new_circuit', 'gates', 'gates', 'simulate']);
assert.equal(gate.nodes[2].params.lines, 'cx 1, 2'); assert.equal(gate.nodes[3].params.shots, 256);
assert.deepEqual(check(gate, blocks).filter((p) => p.level === 'error'), []);

for (const [n, e] of failed) console.log(`FAIL ${n}: ${String(e.message).slice(0, 300)}`);
console.log(`old flows: ${files.length} files, ${nodes} blocks — ${real} do real work, ${retired} are marked as old (${reasons.size} different ones), ${lost} connections dropped, ${failed.length} files failed`);
stopEngine(); process.exitCode = failed.length ? 1 : 0;
