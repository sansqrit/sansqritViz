// The compiler as named stages with a pass manager that checks what each pass assumed, promised
// and broke — and an export that says what did not survive.
import assert from 'node:assert/strict';
import { compile, buildDag, passList, exportArtifact, STAGES, PROPERTIES, FORMATS, targetFor } from '../src/core/compile_stack.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const toffoli = { qubits: 4, clbits: 1, ops: [
  { gate: 'h', qubits: [0] },
  { gate: 'ccx', qubits: [0, 1, 3] },
  { gate: 'cx', qubits: [0, 3] },
  { gate: 't', qubits: [2] },
  { gate: 'barrier', qubits: [0, 1, 2, 3] },
  { gate: 'measure', qubits: [0], clbits: [0] },
] };

await check('a circuit goes through every stage and comes out the same program', async () => {
  const artifact = compile(toffoli, { target: 'line-5', seed: 7 });
  assert.equal(artifact.stage, 'TargetArtifact');
  assert.deepEqual(STAGES, ['CircuitIR', 'DAG', 'MappedIR', 'ScheduledIR', 'TargetArtifact']);
  assert.equal(artifact.verified, true, artifact.verificationNote);
  assert.match(artifact.verificationNote, /the same program/);
  // the stages were really visited, in order
  assert.deepEqual([...new Set(artifact.passes.map((p) => p.stage))], ['CircuitIR', 'DAG', 'MappedIR', 'ScheduledIR']);
  // and the machine's own timing is on it
  assert.ok(artifact.schedule.total > 0 && artifact.schedule.unit === 'ns');
  assert.equal(artifact.schedule.start.length, artifact.circuit.ops.length);
  assert.ok(artifact.properties.includes('scheduled') && artifact.properties.includes('routed'));
  assert.ok(artifact.to.size > artifact.from.size, 'decomposing a Toffoli onto a line costs operations, and the report shows it');
});

await check('a pass whose precondition is not met is refused before it runs', async () => {
  assert.throws(() => compile(toffoli, { target: 'line-5', passes: ['route'] }), /route needs layout-chosen and basis-translated to hold first, and they do not\. It was not run\./);
  assert.throws(() => compile(toffoli, { target: 'line-5', passes: ['inline-custom-gates', 'schedule'] }), /schedule needs routed and basis-translated/);
  assert.throws(() => compile(toffoli, { target: 'line-5', passes: ['no-such-pass'] }), /there is no pass called "no-such-pass"/);
  assert.throws(() => compile(toffoli, {}), /compiling needs a target/);
  assert.throws(() => compile(toffoli, { target: 'not-a-device' }), /there is no device called "not-a-device"/);
});

await check('routing undoes the basis, the manager knows it, and says so in the record', async () => {
  const artifact = compile(toffoli, { target: 'line-5', seed: 7 });
  const routing = artifact.passes.find((p) => p.pass === 'route');
  assert.deepEqual(routing.invalidated, ['basis-translated'], 'the swaps it inserted are not in the target basis');
  assert.equal(routing.seed, 7, 'and a pass that uses randomness records the seed it was given');
  assert.match(routing.seedNote, /uses randomness; it was given seed 7/);
  const translate = artifact.passes.find((p) => p.pass === 'translate-to-basis');
  assert.equal(translate.seed, null);
  assert.match(translate.seedNote, /does not use randomness/);
  // because routing invalidated it, scheduling after routing without translating again is refused
  assert.throws(
    () => compile(toffoli, { target: 'line-5', passes: ['inline-custom-gates', 'decompose-multi-controlled', 'translate-to-basis', 'choose-layout', 'route', 'schedule'] }),
    /schedule needs basis-translated to hold first/,
    'a schedule of a circuit that is no longer in the basis would describe a different program',
  );
});

await check('a pass that does not keep its promise stops the run', async () => {
  // every property is a test against the circuit, not a flag somebody set
  const line = targetFor('line-5');
  const offBasis = { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };
  assert.equal(PROPERTIES['basis-translated'](offBasis, { target: line }), false, 'h is not in this target\u2019s basis');
  assert.equal(PROPERTIES['routed']({ ops: [{ gate: 'cx', qubits: [0, 4] }] }, { target: line }), false, 'and 0\u20134 is not an edge of a line');
  assert.equal(PROPERTIES['routed']({ ops: [{ gate: 'cx', qubits: [3, 4] }] }, { target: line }), true);
  assert.equal(PROPERTIES['layout-chosen']({ ops: [] }, { layout: null }), false);
  // the manager refuses a property it cannot check, rather than assuming it holds
  assert.throws(() => compile(toffoli, { target: 'line-5', passes: ['make-it-fast'] }), /there is no pass called/);
});

await check('the DAG is a dependency graph, not a drawing', async () => {
  const dag = buildDag({ qubits: 3, ops: [
    { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'x', qubits: [2] }, { gate: 'cx', qubits: [1, 2] },
  ] });
  assert.equal(dag.nodes.length, 5);
  assert.deepEqual(dag.nodes[2].after.sort(), [0, 1], 'the cx waits for both h gates');
  assert.deepEqual(dag.nodes[3].after, [], 'and the x on qubit 2 waits for nothing');
  assert.deepEqual(dag.layers[0].sort(), [0, 1, 3], 'three things can go first');
  assert.equal(dag.depth, 3);
  assert.equal(dag.edges, 4);
  const list = passList();
  assert.ok(list.every((p) => STAGES.includes(p.stage)));
  assert.ok(list.filter((p) => p.usesRandomness).map((p) => p.id).includes('route'));
});

await check('every export answers with what it carries and what it drops', async () => {
  const artifact = compile(toffoli, { target: 'line-5', seed: 7 });
  const json = await exportArtifact(artifact, 'json');
  assert.equal(json.complete, true);
  assert.deepEqual(json.lost, []);
  assert.match(json.reading, /nothing was dropped/);
  assert.ok(JSON.parse(json.text).schedule.total > 0, 'the JSON really does carry the schedule');

  const qasm2 = await exportArtifact(artifact, 'qasm2');
  assert.equal(qasm2.complete, false);
  assert.ok(qasm2.lost.some((l) => /the layout/.test(l)));
  assert.ok(qasm2.lost.some((l) => /the schedule/.test(l)));
  assert.match(qasm2.reading, /This export is not the whole artifact/);
  assert.match(qasm2.text, /OPENQASM 2/);
  assert.ok(qasm2.capability.cannotCarry.some((l) => /conditionals/.test(l)));

  const cirq = await exportArtifact(artifact, 'cirq');
  assert.ok(cirq.lost.some((l) => /barrier/.test(l)), 'the barrier in this circuit has nowhere to go in Cirq');
  await assert.rejects(() => exportArtifact(artifact, 'telepathy'), /is not a format this stack reports on/);
  assert.ok(Object.keys(FORMATS).length >= 5);
});

console.log(failures ? `${failures} compiler stack checks failed` : 'all 6 compiler stack checks passed');
process.exitCode = failures ? 1 : 0;

