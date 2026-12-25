/** tests/qml_advanced.js - natural gradient, neural quantum states, learned cache admission. */
import assert from 'node:assert/strict';
import { naturalDescent, metricExact, metricBlockDiagonal, metricHealth, solveMetric, residual, parameterLayers, classicalBaseline, stateDerivative, stateAt, QngError } from '../src/core/qng.js';
import { rbm, logPsi, logPsiGradient, toStatevector, configOf, basisOf, compileHamiltonian, localEnergy, sample, sampledEnergy, train, compareWithExact, parameterCount, flatten, unflatten, NqsError } from '../src/core/nqs.js';
import { makeTrace, trainAdmission, evaluateHeldOut, runTrace, admissionCache, FEATURES } from '../src/core/cache_admission.js';
import { parameterNames, isingHamiltonian, heisenbergHamiltonian } from '../src/core/variational.js';
import { expectation } from '../src/core/statevector.js';
import { blockCache, compileWorkflow } from '../src/core/workflow_jit.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

const ANSATZ = {
  qubits: 2, clbits: 0,
  ops: [
    { gate: 'ry', qubits: [0], params: ['a'] }, { gate: 'ry', qubits: [1], params: ['b'] },
    { gate: 'cx', qubits: [0, 1] },
    { gate: 'ry', qubits: [0], params: ['c'] }, { gate: 'ry', qubits: [1], params: ['d'] },
  ],
};

// ── the quantum natural gradient ─────────────────────────────────────────────

await check('the metric is symmetric, positive semi-definite, and the solve is exact', () => {
  const names = parameterNames(ANSATZ);
  const g = metricExact(ANSATZ, names, [0.1, 0.2, 0.3, 0.4]);
  const health = metricHealth(g);
  assert.ok(health.asymmetry < 1e-12, `symmetric to ${health.asymmetry}`);
  assert.ok(health.smallestEigenvalue > -1e-9, `no negative eigenvalue (${health.smallestEigenvalue})`);
  const b = [0.3, -0.2, 0.5, 0.1];
  const x = solveMetric(g, b, 1e-8);
  const shifted = g.map((row, i) => { const r = Array.from(row); r[i] += 1e-8; return r; });
  assert.ok(residual(shifted, x, b) < 1e-9, `the step solves g x = grad (residual ${residual(shifted, x, b)})`);
});

await check('a parameter the state does not depend on is a flat direction, not a huge step', () => {
  // a global phase rotation at the very end leaves the state alone
  const flat = { qubits: 1, clbits: 0, ops: [{ gate: 'ry', qubits: [0], params: ['a'] }, { gate: 'rz', qubits: [0], params: ['z'] }] };
  const names = parameterNames(flat);
  const g = metricExact(flat, names, [0, 0.3]);   // at theta_a = 0 the state is |0>, so rz does nothing to it
  const health = metricHealth(g);
  assert.ok(health.smallestEigenvalue < 1e-9, `a flat direction shows as a zero eigenvalue (${health.smallestEigenvalue})`);
  const step = solveMetric(g, [0.1, 0.1], 1e-8);
  assert.ok(step.every((v) => Number.isFinite(v) && Math.abs(v) < 1e9), `the step stays finite: ${step}`);
});

await check('the block-diagonal metric is the layer blocks of the exact one', () => {
  const names = parameterNames(ANSATZ);
  const x = [0.4, -0.3, 0.2, 0.7];
  const exact = metricExact(ANSATZ, names, x);
  const { metric, layers, blocks } = metricBlockDiagonal(ANSATZ, names, x);
  assert.deepEqual(layers, [[0, 1], [2, 3]]);
  assert.equal(blocks, 2);
  for (const layer of layers) for (const i of layer) for (const j of layer) assert.equal(metric[i][j], exact[i][j]);
  // and the off-block entries, which a device cannot measure, are dropped
  assert.equal(metric[0][2], 0);
  assert.notEqual(exact[0][2], 0);
  assert.deepEqual(parameterLayers(ANSATZ, names), layers);
});

await check('the natural gradient reaches the exact ground energy in fewer iterations, at a stated cost', () => {
  const observable = isingHamiltonian(2, 1.0);
  const baseline = classicalBaseline(observable, 2);
  assert.ok(Math.abs(baseline.eigenvalue - (-Math.sqrt(5))) < 1e-9, `the classical baseline is -sqrt(5) (got ${baseline.eigenvalue})`);

  const out = naturalDescent({ ansatz: ANSATZ, observable, start: [0.1, 0.2, 0.3, 0.4], steps: 30, rate: 0.3 });
  assert.ok(Math.abs(out.natural.final - baseline.eigenvalue) < 1e-6, `the natural run reaches the baseline (${out.natural.final} vs ${baseline.eigenvalue})`);
  assert.ok(out.natural.worstResidual < 1e-9, `every solve was checked (${out.natural.worstResidual})`);
  assert.ok(out.iterationsToTarget.natural !== null && out.iterationsToTarget.plain !== null, 'both runs reached the shared target');
  assert.ok(out.iterationsToTarget.natural < out.iterationsToTarget.plain, `fewer iterations: ${out.iterationsToTarget.natural} against ${out.iterationsToTarget.plain}`);
  assert.ok(out.natural.evaluations > out.plain.evaluations, 'and it says that cost more circuit evaluations');

  const block = naturalDescent({ ansatz: ANSATZ, observable, start: [0.1, 0.2, 0.3, 0.4], steps: 30, rate: 0.3, metric: 'block' });
  assert.ok(block.natural.evaluations < out.natural.evaluations, 'the device-measurable metric costs less than the exact one');
  assert.ok(Math.abs(block.natural.final - baseline.eigenvalue) < 1e-6, 'and still reaches the baseline');
  console.log(`     ${out.reading}`);
});

await check('the state derivative is the shift rule, so gradient and metric use one convention', () => {
  const names = parameterNames(ANSATZ);
  const x = [0.3, 0.4, 0.5, 0.6];
  const d = stateDerivative(ANSATZ, names, x, 0);
  // compare against a finite difference of the state
  const eps = 1e-6;
  const up = x.slice(); up[0] += eps;
  const down = x.slice(); down[0] -= eps;
  const a = stateAt(ANSATZ, names, up), b = stateAt(ANSATZ, names, down);
  let worst = 0;
  for (let i = 0; i < d.length; i++) worst = Math.max(worst, Math.abs(d[i] - (a[i] - b[i]) / (2 * eps)));
  assert.ok(worst < 1e-6, `the shift rule matches a finite difference to ${worst}`);
  assert.throws(() => naturalDescent({ ansatz: { qubits: 1, ops: [{ gate: 'x', qubits: [0] }] }, observable: { Z: 1 } }), QngError);
});

// ── neural quantum states ────────────────────────────────────────────────────

await check('the network is a function, not a table, and its gradient is the analytic one', () => {
  const net = rbm({ visible: 4, hidden: 6, seed: 2, scale: 0.4 });
  assert.equal(parameterCount(net), 4 + 6 + 24);
  assert.ok(parameterCount(net) > 2 ** 4, 'at 4 spins the table is still smaller; the crossover is the point, not a claim');
  const s = Int8Array.from([1, -1, 1, 1]);
  const g = logPsiGradient(net, s);
  const flat = flatten(net);
  const eps = 1e-6;
  let worst = 0;
  for (let i = 0; i < g.length; i++) {
    const up = Float64Array.from(flat); up[i] += eps;
    const down = Float64Array.from(flat); down[i] -= eps;
    const fd = (logPsi(unflatten(net, up), s) - logPsi(unflatten(net, down), s)) / (2 * eps);
    worst = Math.max(worst, Math.abs(g[i] - fd));
  }
  assert.ok(worst < 1e-7, `analytic gradient matches a finite difference to ${worst}`);
  assert.equal(basisOf(configOf(11, 4)), 11, 'basis index and spins round-trip');
});

await check('the local energy averages to the true expectation value of the same state', () => {
  const net = rbm({ visible: 4, hidden: 4, seed: 3, scale: 0.4 });
  const H = isingHamiltonian(4, 1.0);
  const compiled = compileHamiltonian(H, 4);
  const amps = toStatevector(net);
  let viaLocal = 0, norm = 0;
  for (let b = 0; b < 16; b++) {
    const p = amps[2 * b] * amps[2 * b];
    norm += p;
    viaLocal += p * localEnergy(net, configOf(b, 4), compiled);
  }
  assert.ok(Math.abs(norm - 1) < 1e-12, 'the state is normalised');
  // the real check: the local-energy average equals <psi|H|psi> computed directly
  const direct = expectation(amps, 4, H);
  assert.ok(Math.abs(viaLocal - direct) < 1e-9, `local-energy average ${viaLocal} against <psi|H|psi> ${direct}`);
});

await check('a trained network matches the exact ground energy on a held-out sample', () => {
  const H = isingHamiltonian(4, 1.0);
  const out = train({ hamiltonian: H, spins: 4, hidden: 8, steps: 80, rate: 0.08, sweeps: 150, seed: 5 });
  const comparison = compareWithExact(out, H);
  assert.ok(Math.abs(comparison.sigmas) < 4, `within 4 standard errors of exact (${comparison.sigmas.toFixed(2)} sigma)`);
  assert.ok(comparison.overlap > 0.99, `overlap with the exact ground state is ${comparison.overlap.toFixed(6)}`);
  assert.ok(out.heldOut.samples > 0 && out.heldOut.stderr > 0, 'the held-out estimate carries its standard error');
  assert.ok(out.trace[0].energy > out.trace[out.trace.length - 1].energy, 'the energy came down');
  console.log(`     ${comparison.reading.slice(0, 200)}`);
});

await check('a state a real network cannot represent is refused, not approximated silently', () => {
  const H = heisenbergHamiltonian(3);
  const compiled = compileHamiltonian(H, 3);
  // the YY terms have an even number of Ys, so they are fine
  const net = rbm({ visible: 3, hidden: 3, seed: 1 });
  assert.ok(Number.isFinite(localEnergy(net, Int8Array.from([1, -1, 1]), compiled)));
  // a lone Y is imaginary, and is refused by name
  assert.throws(() => localEnergy(net, Int8Array.from([1, -1, 1]), compileHamiltonian({ IIY: 1 }, 3)), (e) => e instanceof NqsError && /imaginary/.test(e.message));
  assert.throws(() => compileHamiltonian({ ZZ: 1 }, 3), /2 letters but there are 3 spins/);
  assert.throws(() => rbm({ visible: 0, hidden: 1 }), NqsError);
});

await check('Metropolis sampling moves, and reports how often it was accepted', () => {
  const net = rbm({ visible: 6, hidden: 6, seed: 7, scale: 0.6 });
  const compiled = compileHamiltonian(isingHamiltonian(6, 1.0), 6);
  const drawn = sample(net, compiled, { sweeps: 200, burnIn: 50, seed: 2 });
  assert.ok(drawn.configs.length >= 200, `kept ${drawn.configs.length} configuration(s)`);
  assert.ok(drawn.acceptance > 0.05 && drawn.acceptance <= 1, `acceptance ${drawn.acceptance}`);
  const distinct = new Set(drawn.configs.map((s) => basisOf(s)));
  assert.ok(distinct.size > 5, `the chain explored ${distinct.size} distinct configurations`);
  const e = sampledEnergy(net, compiled, drawn.configs);
  assert.ok(e.stderr > 0 && e.stderr < 1, 'a sampled energy comes with a standard error');
});

// ── learned cache admission ──────────────────────────────────────────────────

await check('admission learned on one trace wins on a trace it has never seen', () => {
  const trainTrace = makeTrace({ requests: 3000, hot: 6, families: 4, coldShare: 0.45, seed: 1 });
  const heldTrace = makeTrace({ requests: 3000, hot: 6, families: 4, coldShare: 0.45, seed: 77 });
  assert.notDeepEqual(trainTrace.map((r) => r.key), heldTrace.map((r) => r.key), 'the two traces really are different');

  const learned = trainAdmission(trainTrace, { limit: 32, passes: 4 });
  assert.equal(learned.weights.length, FEATURES.length);
  assert.ok(learned.explain.some((f) => Math.abs(f.weight) > 0.5), 'something was actually learned');

  const verdict = evaluateHeldOut(learned.weights, heldTrace, { limit: 32 });
  assert.equal(verdict.winner, 'learned', verdict.reading);
  assert.ok(verdict.learned.hitRate > verdict.always.hitRate, `${verdict.learned.hitRate} against ${verdict.always.hitRate}`);
  assert.ok(verdict.learned.rebuildMs < verdict.always.rebuildMs, 'less rebuilding than admitting everything');
  assert.ok(verdict.learned.rebuildMs < verdict.never.rebuildMs, 'and than admitting nothing');
  assert.ok(verdict.learned.admitted < verdict.always.admitted, 'by letting in fewer blocks');
  console.log(`     ${verdict.reading}`);
});

await check('on a workload with no reuse the learner says so instead of claiming a win', () => {
  const learned = trainAdmission(makeTrace({ requests: 2000, hot: 6, families: 4, seed: 3 }), { limit: 32, passes: 3 });
  const flat = makeTrace({ requests: 1500, hot: 1, families: 2, coldShare: 1, seed: 9 });
  const verdict = evaluateHeldOut(learned.weights, flat, { limit: 32 });
  assert.equal(verdict.learned.hits, 0, 'nothing in this trace comes back');
  assert.ok(Math.abs(verdict.learned.rebuildMs - verdict.always.rebuildMs) < 1e-9, 'so no policy can rebuild less');
  assert.match(verdict.reading, /no reuse|cannot help/);
});

await check('the policy drops into the real block cache without changing its shape', () => {
  const learned = trainAdmission(makeTrace({ requests: 1500, hot: 5, families: 4, seed: 11 }), { limit: 24, passes: 3 });
  const inner = blockCache({ limit: 64 });
  const wrapped = admissionCache(inner, { weights: learned.weights, costOf: () => 1, bytesOf: () => 128 });
  const ansatz = { qubits: 2, clbits: 0, ops: [{ gate: 'ry', qubits: [0], params: ['a'] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'ry', qubits: [1], params: ['b'] }] };
  const plan = compileWorkflow({ ansatz, observable: isingHamiltonian(2, 1), cache: wrapped });
  const withCache = plan.energy([0.3, 0.4]);
  const plain = compileWorkflow({ ansatz, observable: isingHamiltonian(2, 1), cache: blockCache({ limit: 64 }) }).energy([0.3, 0.4]);
  assert.ok(Math.abs(withCache - plain) < 1e-12, `the answer is unchanged (${withCache} against ${plain})`);
  const stats = wrapped.stats;
  assert.ok(stats.letIn + stats.keptOut > 0, 'the policy was consulted');
  assert.ok('hitRate' in stats, 'and the inner cache still reports its own statistics');
});

await check('a trace run reports work done, not just hits', () => {
  const trace = makeTrace({ requests: 500, hot: 4, families: 2, seed: 4 });
  const r = runTrace(trace, { limit: 16, policy: 'always' });
  assert.equal(r.hits + r.misses, trace.length);
  assert.ok(r.rebuildMs > 0 && r.savedMs >= 0);
  assert.equal(r.rejected, 0, 'admit-everything rejects nothing');
  const none = runTrace(trace, { limit: 16, policy: 'never' });
  assert.equal(none.hits, 0);
  assert.equal(none.admitted, 0);
  assert.ok(none.rebuildMs >= r.rebuildMs, 'never admitting cannot rebuild less than always admitting');
  assert.throws(() => admissionCache(null, {}), /needs a cache/);
});

console.log(failed ? `${failed} advanced-QML checks failed` : `all ${passed} advanced-QML checks passed`);
process.exit(failed ? 1 : 0);
