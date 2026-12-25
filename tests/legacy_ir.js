// The old gate list, carried forward to CircuitIR: off unless asked for, every rename reported,
// every dropped field named — and three golden fixtures that must give the same answers both ways.
import assert from 'node:assert/strict';
import { fromGateOps, migrationReport, looksLegacy, RENAMES, FLAG, LegacyOff } from '../src/contracts/legacy_ir.js';
import { check as checkContract } from '../src/contracts/types.js';
import { runEngine, stopEngine } from '../src/server/engine.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

// The golden fixtures, written the way the old package wrote them.
const BELL_OLD = { name: 'bell', n_qubits: 2, gates: [{ gate: 'hadamard', qubits: [0] }, { gate: 'cnot', qubits: [0, 1] }] };
const QFT3_OLD = {
  name: 'qft3', n_qubits: 3,
  gates: [
    { gate: 'hadamard', qubits: [0] },
    { gate: 'cp', qubits: [1, 0], params: [Math.PI / 2] },
    { gate: 'cp', qubits: [2, 0], params: [Math.PI / 4] },
    { gate: 'hadamard', qubits: [1] },
    { gate: 'cp', qubits: [2, 1], params: [Math.PI / 2] },
    { gate: 'hadamard', qubits: [2] },
    { gate: 'swap', qubits: [0, 2] },
  ],
};
/** A seeded pseudo-random circuit, so the fixture is the same every run. */
function seededOld(seed = 7, qubits = 3, depth = 12) {
  let s = seed >>> 0;
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const one = ['hadamard', 'x', 'rx_gate', 'rz_gate', 'sqrt_x', 'tdag'];
  const gates = [];
  for (let i = 0; i < depth; i++) {
    if (next() < 0.65) {
      const gate = one[Math.floor(next() * one.length)];
      const q = Math.floor(next() * qubits);
      gates.push(gate.endsWith('_gate') ? { gate, qubits: [q], params: [Number((next() * Math.PI).toFixed(6))] } : { gate, qubits: [q] });
    } else {
      const a = Math.floor(next() * qubits);
      let b = Math.floor(next() * qubits);
      if (b === a) b = (a + 1) % qubits;
      gates.push({ gate: 'cnot', qubits: [a, b] });
    }
  }
  return { name: `seeded-${seed}`, n_qubits: qubits, gates };
}

await check('it is off until someone turns it on', () => {
  delete process.env[FLAG];
  assert.throws(() => fromGateOps(BELL_OLD), LegacyOff);
  assert.throws(() => fromGateOps(BELL_OLD), /off by default/);
  process.env[FLAG] = '1';
  assert.equal(fromGateOps(BELL_OLD).ir.qubits, 2, 'the environment flag turns it on');
  delete process.env[FLAG];
  assert.equal(fromGateOps(BELL_OLD, { enabled: true }).ir.qubits, 2, 'and so does asking for it per call');
  assert.equal(looksLegacy(BELL_OLD), true);
  assert.equal(looksLegacy({ qubits: 2, ops: [] }), false, 'a current circuit is not mistaken for an old one');
  assert.throws(() => fromGateOps({ qubits: 2, ops: [] }, { enabled: true }), /not the old gate-list shape/);
});

await check('every rename is reported, and every dropped field is named', () => {
  const messy = {
    name: 'messy', n_qubits: 2, shots: 1024, backend: 'old-simulator',
    gates: [
      { gate: 'hadamard', qubits: [0], comment: 'start here' },
      { gate: 'u1', qubits: [1], params: [0.5] },
      { gate: 'CNOT', qubits: [0, 1] },
    ],
  };
  const out = fromGateOps(messy, { enabled: true, tenant: 'a team', at: '2026-12-24T00:00:00Z' });
  assert.deepEqual(out.ir.ops.map((o) => o.gate), ['h', 'p', 'cx']);
  assert.deepEqual(out.deprecations.map((d) => `${d.was}→${d.now}`), ['hadamard→h', 'u1→p', 'CNOT→cx']);
  for (const d of out.deprecations) assert.ok(d.why.length > 5 && typeof d.at === 'number');
  // what the IR cannot hold is listed, not quietly discarded
  const droppedFields = out.dropped.map((d) => d.field).sort();
  assert.deepEqual(droppedFields, ['backend', 'comment', 'name', 'shots'], 'the circuit\u2019s own name belongs to the document, not to the IR, and is named as left behind');
  assert.ok(out.dropped.every((d) => d.why.length > 10));
  assert.equal(out.report.gatesIn, 3);
  assert.equal(out.report.opsOut, 3);
  assert.match(out.report.reading, /3 of 3 gate\(s\) carried/);
  assert.match(out.report.reading, /named as dropped/);
  assert.equal(out.ir.tenant, 'a team');
  assert.deepEqual(checkContract('CircuitIR', out.ir), [], 'the IR it produced holds its own contract');
  assert.match(out.ir.from, /the old gate-list format/);
  // a circuit that cannot be read is refused by name rather than half-converted
  assert.throws(() => fromGateOps({ n_qubits: 2, gates: [{ gate: 'x', qubits: [5] }] }, { enabled: true }), /acts on qubit 5, which a 2-qubit circuit does not have/);
  assert.throws(() => fromGateOps({ n_qubits: 'two', gates: [] }, { enabled: true }), /is not a number of qubits/);
  const partial = fromGateOps({ n_qubits: 1, gates: [{ gate: 'x', qubits: [0] }, { nothing: true }] }, { enabled: true });
  assert.equal(partial.report.opsOut, 1);
  assert.ok(partial.dropped.some((d) => d.why.includes('names no gate')));
});

await check('the golden fixtures give the same answers through the old path and the new IR', async () => {
  const fixtures = [['bell', BELL_OLD], ['qft3', QFT3_OLD], ['seeded-7', seededOld(7)], ['seeded-99', seededOld(99, 4, 18)]];
  for (const [name, old] of fixtures) {
    const { ir } = fromGateOps(old, { enabled: true });
    // the old document, read by the engine the way it always was: names mapped, nothing else
    const asItWas = { qubits: old.n_qubits, ops: old.gates.map((g) => ({ ...g, gate: RENAMES[g.gate] || g.gate })) };
    const before = await runEngine('statevector', { circuit: asItWas });
    const after = await runEngine('statevector', { circuit: { qubits: ir.qubits, ops: ir.ops } });
    // amplitudes come back as a flat list: real, imaginary, real, imaginary…
    assert.equal(after.amplitudes.length, before.amplitudes.length, `${name}: same width`);
    for (let i = 0; i < before.amplitudes.length; i++) {
      assert.ok(Math.abs(before.amplitudes[i] - after.amplitudes[i]) < 1e-12, `${name}: amplitude part ${i} (${before.amplitudes[i]} against ${after.amplitudes[i]})`);
    }
    // and sampling agrees too, with the same seed
    const sampledBefore = await runEngine('sample', { circuit: asItWas, shots: 512, seed: 11 });
    const sampledAfter = await runEngine('sample', { circuit: { qubits: ir.qubits, ops: ir.ops }, shots: 512, seed: 11 });
    assert.deepEqual(sampledAfter.counts, sampledBefore.counts, `${name}: the same shots`);
  }
  // Bell is Bell: half |00>, half |11>, nothing in between
  const { ir } = fromGateOps(BELL_OLD, { enabled: true });
  const bell = await runEngine('statevector', { circuit: { qubits: ir.qubits, ops: ir.ops } });
  const probs = [0, 1, 2, 3].map((i) => bell.amplitudes[2 * i] ** 2 + bell.amplitudes[2 * i + 1] ** 2);
  assert.ok(Math.abs(probs[0] - 0.5) < 1e-12 && Math.abs(probs[3] - 0.5) < 1e-12, JSON.stringify(probs));
  assert.ok(probs[1] < 1e-12 && probs[2] < 1e-12);
});

await check('a migration report says what would happen before anyone commits to it', () => {
  const report = migrationReport([
    { name: 'bell', doc: BELL_OLD },
    { name: 'qft3', doc: QFT3_OLD },
    { name: 'seeded', doc: seededOld(3) },
    { name: 'already new', doc: { qubits: 2, ops: [] } },
    { name: 'broken', doc: { n_qubits: 2, gates: [{ gate: 'x', qubits: [9] }] } },
  ], { enabled: true });
  assert.equal(report.totals.documents, 5);
  assert.equal(report.totals.refused, 2, 'the current-shape file and the broken one are refused, by name');
  assert.equal(report.files.find((f) => f.name === 'already new').status, 'refused');
  assert.match(report.files.find((f) => f.name === 'broken').why, /qubit 9/);
  assert.equal(report.files.find((f) => f.name === 'bell').status, 'carried, with notes');
  assert.ok(report.totals.renamed >= 3);
  assert.match(report.reading, /3 of 5 document\(s\) carried forward/);
  assert.equal(report.flag, FLAG);
  assert.match(report.contract, /^CircuitIR \d/);
});

stopEngine();
console.log(failures ? `${failures} legacy IR checks failed` : 'all 4 legacy IR checks passed');
process.exitCode = failures ? 1 : 0;
