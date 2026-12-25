// Opening older files, and writing them back: the upgrade path and the rollback path.
// Each fixture here is a document in a shape an older version wrote. The point of the checks is
// that what changes on the way in is listed, and that what an older shape cannot hold is named
// rather than quietly dropped.
import assert from 'node:assert/strict';
import { migrate, rollback, detect, compatibility, CURRENT } from '../src/migrate.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]); }
};

const OLD_CIRCUIT = {
  n_qubits: 3, name: 'ghz',
  gates: [
    { name: 'hadamard', targets: 0 },
    { name: 'cnot', controls: [0], targets: 1 },
    { name: 'CNOT', controls: [1], targets: 2 },
    { name: 'rz_gate', targets: 2, angle: 0.5 },
    { name: 'measure', targets: 0, clbit: 0, colour: 'blue' },
  ],
};

const OLD_FLOW = {
  name: 'sales',
  nodes: [
    { id: 'n1', type: 'read_csv', params: { file_path: './orders.csv' }, x: 10, y: 20 },
    { id: 'n2', type: 'group_by', params: { by: 'region' }, x: 200, y: 20, colour: 'green' },
    { id: 'n3', params: {}, x: 400, y: 20 },
  ],
  connections: [{ id: 'c1', from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3', sourcePort: 'out', targetPort: 'in' }],
};

await check('a circuit written by the original package opens, with every rename listed', () => {
  const r = migrate(OLD_CIRCUIT);
  assert.equal(r.ok, true, r.reading);
  assert.equal(r.kind, 'circuit');
  assert.equal(r.from, 1);
  assert.equal(r.to, CURRENT.circuit);
  assert.equal(r.doc.qubits, 3);
  assert.equal(r.doc.ops.length, 5);
  assert.deepEqual(r.doc.ops[0], { gate: 'h', qubits: [0] });
  assert.deepEqual(r.doc.ops[1], { gate: 'cx', qubits: [0, 1] });
  assert.deepEqual(r.doc.ops[2], { gate: 'cx', qubits: [1, 2] }, 'the old name in capitals is the same gate');
  assert.deepEqual(r.doc.ops[3], { gate: 'rz', qubits: [2], params: [0.5] });
  assert.deepEqual(r.doc.ops[4], { gate: 'measure', qubits: [0], clbits: [0] });
  assert.equal(r.doc.clbits, 1, 'the classical register is declared, not inferred');
  assert.ok(r.changes.some((c) => /"hadamard" is called "h"/.test(c)), r.changes.join('; '));
  assert.ok(r.changes.some((c) => /"cnot" is called "cx"/.test(c)));
  assert.ok(r.dropped.some((d) => /colour/.test(d)), 'a field the current shape has no place for must be named: ' + r.dropped.join('; '));
  assert.match(r.reading, /could not be carried/);
});

await check('the migrated circuit actually runs on the engine', async () => {
  const r = migrate(OLD_CIRCUIT);
  const { execFileSync } = await import('node:child_process');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const engine = process.env.SQV_ENGINE || path.join(root, 'rust', 'bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
  const out = execFileSync(engine, ['run', 'sample'], { input: JSON.stringify({ circuit: r.doc, shots: 256, seed: 3 }), encoding: 'utf8' });
  const counts = JSON.parse(out).counts || JSON.parse(out);
  const total = Object.values(counts).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0);
  assert.equal(total, 256, 'the migrated circuit must run and give the shots asked for: ' + out.slice(0, 200));
});

await check('a flow saved by the old canvas opens, and an untyped node stays unknown', () => {
  const r = migrate(OLD_FLOW);
  assert.equal(r.ok, true, r.reading);
  assert.equal(r.kind, 'flow');
  assert.equal(r.doc.blocks.length, 3);
  assert.equal(r.doc.blocks[0].type, 'read_csv');
  assert.deepEqual(r.doc.blocks[0].config, { file_path: './orders.csv' });
  assert.equal(r.doc.blocks[2].type, 'unknown', 'a node with no type must not be guessed at');
  assert.ok(r.changes.some((c) => /will open as an unknown block, not as a guess/.test(c)), r.changes.join('; '));
  assert.equal(r.doc.links.length, 2);
  assert.equal(r.doc.links[1].id, 'link-2', 'a connection with no id gets one');
  assert.equal(r.doc.links[1].from, 'n2');
  assert.ok(r.dropped.some((d) => /colour/.test(d)));
});

await check('a document of an unknown shape is refused rather than guessed at', () => {
  for (const doc of [{ hello: 'world' }, { gates: 'not a list' }, null, 42, { nodes: 'no' }]) {
    const r = migrate(doc);
    assert.equal(r.ok, false, JSON.stringify(doc) + ' should be refused');
    assert.match(r.reading, /not a shape this version knows|no migration/);
  }
  assert.equal(detect({ qubits: 2, ops: [] }).version, CURRENT.circuit, 'a current circuit is recognised as current');
  const already = migrate({ qubits: 2, ops: [{ gate: 'h', qubits: [0] }] });
  assert.equal(already.ok, true);
  assert.equal(already.changes.length, 0);
  assert.match(already.reading, /nothing to change/);
});

await check('a circuit can be written back for an older version, with what it cannot hold named', () => {
  const current = { qubits: 2, clbits: 1, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'ry', qubits: [1], params: ['theta'] }, { gate: 'measure', qubits: [0], clbits: [0] }] };
  const back = rollback(current, 'circuit', 1);
  assert.equal(back.ok, true, back.reading);
  assert.equal(back.doc.n_qubits, 2);
  assert.equal(back.doc.gates[1].name, 'cnot', 'the older version called it cnot');
  assert.ok(back.lost.some((l) => /named parameter/.test(l)), 'a named parameter cannot survive a rollback, and that must be said: ' + back.lost.join('; '));
  // and the round trip: back to version 1 and forward again gives the same circuit
  const again = migrate(back.doc);
  assert.equal(again.doc.qubits, 2);
  assert.equal(again.doc.ops.length, 4);
  assert.equal(again.doc.ops[1].gate, 'cx');
});

await check('a flow can be written back, and a filter on a connection is reported as lost', () => {
  const current = {
    blocks: [{ id: 'b1', type: 'read_csv', config: {}, x: 0, y: 0 }, { id: 'b2', type: 'filter', config: {}, x: 100, y: 0, group: 'stage one' }],
    links: [{ id: 'l1', from: 'b1', to: 'b2', fromPort: 'out', toPort: 'in', filter: { match: 'all', conditions: [{ variable: 'amount', is: 'greater than', value: 10 }] } }],
  };
  const back = rollback(current, 'flow', 1);
  assert.equal(back.ok, true);
  assert.equal(back.doc.nodes.length, 2);
  assert.equal(back.doc.connections[0].from, 'b1');
  assert.ok(back.lost.some((l) => /filter on a connection/.test(l)), back.lost.join('; '));
  assert.ok(back.lost.some((l) => /groups/.test(l)));
  assert.match(back.reading, /would be gone/);
  // a shape this version cannot write back says so plainly
  const no = rollback({}, 'process', 1);
  assert.equal(no.ok, false);
  assert.match(no.reading, /cannot write a process back/);
});

await check('the compatibility statement lists what opens and what can go back', () => {
  const c = compatibility();
  assert.equal(c.current.circuit, CURRENT.circuit);
  assert.ok(c.can_open.length >= 4);
  assert.ok(c.can_open.every((s) => s.kind && s.version && s.written_by), JSON.stringify(c.can_open));
  assert.ok(c.can_open.filter((s) => s.migration).length >= 4, 'every shape listed as openable needs a migration behind it');
  assert.deepEqual(c.can_write_back, [{ kind: 'circuit', version: 1 }, { kind: 'flow', version: 1 }]);
  assert.match(c.policy, /named rather than dropped silently/);
});

console.log(failures ? `${failures} migration checks failed` : 'all 7 migration checks passed');
process.exitCode = failures ? 1 : 0;
