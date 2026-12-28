import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { runEngine, stopEngine } from '../src/server/engine.js';
import {
  CIRCUIT_TEMPLATES, DYNAMICS_TEMPLATES, amplitudeRows, buildResearchHtmlReport, callNative, dynamicsArgs,
  executeResearchRun, reducedQubit, reducedTwoQubit, validateCircuit, verifyResearchRun, zzCorrelations,
} from '../public/app/q3d/research_runs.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const api = { post: async (url, args) => ({ result: await runEngine(url.split('/').at(-1), args) }) };
const draft = { kind: 'circuit', circuit: CIRCUIT_TEMPLATES.bell, seed: 42, shots: 256, noise: 0.02 };
const run = input => executeResearchRun(api, input, 'test', () => {});
const near = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);

try {
  const liveEvents = [];
  const bell = await executeResearchRun(api, draft, 'test', () => {}, undefined, event => liveEvents.push(event));
  assert.deepEqual(liveEvents.map(event => event.sequence), [0, 1, 2]);
  assert.ok(liveEvents.every(event => event.runId === bell.id && event.experimentVersion === bell.result.manifest.experimentVersion));
  const { snapshots, artifacts, manifest } = bell.result;
  assert.deepEqual(snapshots.map(s => s.sequence), [0, 1, 2]);
  assert.deepEqual(snapshots.map(s => s.operation), [null, 'h', 'cx']);
  assert.match(artifacts.qasm, /OPENQASM 3\.0/);
  const parsed = await callNative(api, 'import_circuit', { format: 'qasm3', source: artifacts.qasm });
  assert.equal(parsed.valid, true);
  assert.deepEqual(validateCircuit({ ...parsed.circuit, name: draft.circuit.name }), manifest.input.circuit);
  const probabilities = amplitudeRows(snapshots[2].amplitudes, 2);
  probabilities.forEach((row, i) => near(row.probability, i === 0 || i === 3 ? 0.5 : 0));
  for (const wire of [0, 1]) {
    const reduced = reducedQubit(snapshots[2].amplitudes, 2, wire);
    reduced.bloch.forEach(value => near(value, 0));
    near(reduced.purity, 0.5);
    near(reduced.entropy, 1);
    near(reduced.trace, 1);
  }
  near(zzCorrelations(snapshots[2].amplitudes, 2)[0].connected, 1);
  near(zzCorrelations(snapshots[1].amplitudes, 2)[0].connected, 0);
  near(reducedQubit(snapshots[1].amplitudes, 2, 0).bloch[0], 1);
  near(reducedQubit(snapshots[1].amplitudes, 2, 1).bloch[2], 1);
  assert.deepEqual(Object.keys(artifacts.sampling.counts).sort(), ['00', '11']);
  assert.equal(Object.values(artifacts.sampling.counts).reduce((a, b) => a + b), 256);
  assert.ok(artifacts.noisy.fidelity_to_ideal < 1);
  near(artifacts.noisy.trace, 1);
  const rerun = await run(draft);
  assert.deepEqual(artifacts.sampling.counts, rerun.result.artifacts.sampling.counts);
  assert.equal(manifest.experimentVersion, rerun.result.manifest.experimentVersion);
  assert.notEqual(bell.id, rerun.id);
  assert.deepEqual(await verifyResearchRun(JSON.parse(JSON.stringify(bell))), bell);

  const tampered = structuredClone(bell);
  tampered.result.snapshots[2].amplitudes[0] = 0;
  await assert.rejects(verifyResearchRun(tampered), /checksum/);
  const missing = structuredClone(bell);
  missing.result.snapshots.splice(1, 1);
  await assert.rejects(verifyResearchRun(missing), /sequence/);

  const phase = await run({ ...draft, circuit: CIRCUIT_TEMPLATES.phase, noise: 0 });
  const positiveY = reducedQubit(phase.result.snapshots.at(-1).amplitudes, 1, 0);
  near(positiveY.bloch[1], 1);
  near(positiveY.rho[0][1][1], -0.5);
  near(positiveY.purity, 1);

  // Validate every single circuit template & dynamics template in the expanded research library
  assert.ok(Object.keys(CIRCUIT_TEMPLATES).length >= 40, 'Expected >= 40 peer-reviewed circuit templates');
  assert.ok(Object.keys(DYNAMICS_TEMPLATES).length >= 20, 'Expected >= 20 peer-reviewed dynamics templates');
  for (const [key, tpl] of Object.entries(CIRCUIT_TEMPLATES)) {
    const clean = validateCircuit(tpl);
    assert.equal(clean.qubits, tpl.qubits, `Template ${key} qubit count mismatch`);
  }
  for (const [key, dyn] of Object.entries(DYNAMICS_TEMPLATES)) {
    const args = dynamicsArgs(dyn);
    assert.equal(args.method, 'lindblad', `Dynamics ${key} method mismatch`);
  }

  // Verify new algorithm templates (Grover 2q, QFT 3q, Bernstein-Vazirani 101, Teleportation) + 2-qubit partial trace + HTML report
  const grover = await run({ ...draft, circuit: CIRCUIT_TEMPLATES.grover2, noise: 0, note: 'Grover <script>safe</script>' });
  near(amplitudeRows(grover.result.snapshots.at(-1).amplitudes, 2)[3].probability, 1);
  const html = buildResearchHtmlReport(grover);
  assert.ok(html.includes('&lt;script&gt;safe&lt;/script&gt;') && !html.includes('<script>safe</script>'));
  assert.ok(html.includes(grover.result.manifest.payloadChecksum) && html.includes('OPENQASM 3.0'));

  const qft = await run({ ...draft, circuit: CIRCUIT_TEMPLATES.qft3, noise: 0 });
  for (const row of amplitudeRows(qft.result.snapshots.at(-1).amplitudes, 3)) near(row.probability, 0.125);

  const bv = await run({ ...draft, circuit: CIRCUIT_TEMPLATES.bv3, noise: 0 });
  const bvRows = amplitudeRows(bv.result.snapshots.at(-1).amplitudes, 4);
  const bvSecretProb = bvRows.filter(r => r.basis.endsWith('101')).reduce((s, r) => s + r.probability, 0);
  near(bvSecretProb, 1);

  const tele = await run({ ...draft, circuit: CIRCUIT_TEMPLATES.teleport, noise: 0 });
  const teleOut = reducedQubit(tele.result.snapshots.at(-1).amplitudes, 3, 2);
  near(teleOut.bloch[2], Math.cos(Math.PI / 3), 1e-8);
  near(teleOut.bloch[0], Math.sin(Math.PI / 3), 1e-8);

  const ghz = await run({ ...draft, circuit: CIRCUIT_TEMPLATES.ghz, noise: 0 });
  const subBell = reducedTwoQubit(snapshots[2].amplitudes, 2, 0, 1);
  near(subBell.trace, 1);
  near(subBell.purity, 1);
  const subGhz = reducedTwoQubit(ghz.result.snapshots.at(-1).amplitudes, 3, 0, 1);
  near(subGhz.trace, 1);
  near(subGhz.purity, 0.5);
  near(subGhz.re[0][0], 0.5);
  near(subGhz.re[3][3], 0.5);
  assert.throws(() => reducedTwoQubit(ghz.result.snapshots.at(-1).amplitudes, 3, 1, 1), /distinct/);

  const detuned = await run({ kind: 'dynamics', dynamics: DYNAMICS_TEMPLATES.ramsey_detuned });
  near(detuned.result.artifacts.refined.trace, 1, 1e-6);
  const deph = await run({ kind: 'dynamics', dynamics: DYNAMICS_TEMPLATES.dephasing });
  near(deph.result.artifacts.refined.trace, 1, 1e-6);

  const rabi = await run({ kind: 'dynamics', dynamics: { ...DYNAMICS_TEMPLATES.rabi, time: Math.PI } });
  const rabiResult = rabi.result;
  assert.match(rabiResult.manifest.engineVersion, /^\d+\.\d+/);
  near(rabiResult.snapshots[0].z, 1);
  near(rabiResult.snapshots.at(-1).z, -1, 1e-6);
  assert.ok(rabiResult.artifacts.finalZDifference < 1e-6);
  const decay = await run({ kind: 'dynamics', dynamics: DYNAMICS_TEMPLATES.relaxation });
  const last = decay.result.snapshots.at(-1);
  near(last.time.value, 10);
  near((1 - last.z) / 2, Math.exp(-10 / 4), 1e-8);
  near(decay.result.artifacts.refined.trace, 1);
  await verifyResearchRun(JSON.parse(JSON.stringify(decay)));

  assert.throws(() => validateCircuit({ qubits: 2, ops: [{ gate: 'cx', qubits: [0, 0] }] }), /distinct/);
  assert.throws(() => validateCircuit({ qubits: 2, ops: [{ gate: 'measure', qubits: [0] }] }), /unitary/);
  assert.throws(() => validateCircuit({ ...draft.circuit, phase: 0.1 }), /global phase/);
  assert.throws(() => dynamicsArgs({ ...DYNAMICS_TEMPLATES.relaxation, t2: 20 }), /twice T1/);
  assert.throws(() => dynamicsArgs({ ...DYNAMICS_TEMPLATES.rabi, omega: 100, time: 1000 }), /time step/);
  await assert.rejects(run({ ...draft, shots: 0 }), /Shots/);

  const controller = new AbortController();
  let calls = 0;
  const stopAfterFirstCall = { async post(...args) {
    calls++;
    const result = await api.post(...args);
    controller.abort();
    return result;
  } };
  await assert.rejects(executeResearchRun(stopAfterFirstCall, draft, 'test', () => {}, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 1);

  console.log('ok   3D Research Studio: native Bell and phase checkpoints, basis order, reduced states, seeded sampling, noisy summary, QASM 3 round-trip, Rabi and relaxation, refinement, validation, recovery and cancellation');
} finally {
  stopEngine();
}
