/** tests/workflow_jit.js - compiling a whole variational workflow, and the matrix-block cache. */
import assert from 'node:assert/strict';
import { compileWorkflow, compareEager, optimizeCompiled, blockCache, eagerEnergy, JitError } from '../src/core/workflow_jit.js';
import { h2Hamiltonian, exactGroundState, estimator, isingHamiltonian, parameterNames } from '../src/core/variational.js';
import { layeredAnsatz } from '../src/core/algorithms.js';
import { evolve } from '../src/core/statevector.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

const h2Ansatz = () => ({
  qubits: 2,
  ops: [
    { gate: 'x', qubits: [0] },
    { gate: 'h', qubits: [0] }, { gate: 'rx', qubits: [1], params: ['pi/2'] },
    { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: ['theta[0]'] }, { gate: 'cx', qubits: [0, 1] },
    { gate: 'h', qubits: [0] }, { gate: 'rx', qubits: [1], params: ['-pi/2'] },
  ],
});

await check('the compiled plan is the same arithmetic: identical energies, not merely close ones', () => {
  const ansatz = h2Ansatz(), ham = h2Hamiltonian(0.735);
  const plan = compileWorkflow({ ansatz, observable: ham });
  assert.deepEqual(plan.names, ['theta[0]']);
  assert.equal(plan.operations, 8);
  for (const theta of [-2.2, -0.4, 0, 0.2235, 1.7, 3.1]) {
    const compiled = plan.energy([theta]);
    const eager = estimator(ansatz, ham, { 'theta[0]': theta }).value;
    assert.equal(compiled, eager, `at theta=${theta} the compiled plan gave ${compiled} and the eager path ${eager}`);
  }
  // and the state itself, not just the energy
  const want = evolve(ansatz, { params: { 'theta[0]': 0.3 } }).state, got = plan.state([0.3]);
  let worst = 0;
  for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(want[i] - got[i]));
  assert.ok(worst < 1e-15, `the state matches to ${worst.toExponential(1)}`);
});

await check('cold and warm are both measured, and the break-even point is reported', () => {
  const out = compareEager({ ansatz: h2Ansatz(), observable: h2Hamiltonian(0.735), evaluations: 200 });
  assert.equal(out.agree, true, out.reading);
  assert.equal(out.worstDifference, 0, 'identical, to the last bit');
  assert.ok(out.coldMs > 0, 'compiling took measurable time');
  assert.ok(out.warmPerCallMs > 0 && out.eagerPerCallMs > 0);
  assert.ok(out.breakEvenEvaluations === null || out.breakEvenEvaluations >= 1);
  assert.match(out.reading, /pays for itself|not faster/);
  console.log(`     ${out.reading}`);
});

await check('a repeated angle is a block lookup, and the cache says how often that happened', () => {
  const cache = blockCache({ limit: 8 });
  const plan = compileWorkflow({ ansatz: h2Ansatz(), observable: h2Hamiltonian(0.735), cache });
  for (let i = 0; i < 50; i++) plan.energy([0.25]);               // the same angle fifty times
  const stats = cache.stats;
  assert.equal(stats.misses, 1, 'the first call built the matrix');
  assert.equal(stats.hits, 49, 'and the other forty-nine looked it up');
  assert.ok(stats.hitRate > 0.97);
  assert.equal(stats.entries, 1);

  // the matrix a hit returns is the matrix a miss would have built
  const direct = blockCache();
  const fresh = compileWorkflow({ ansatz: h2Ansatz(), observable: h2Hamiltonian(0.735), cache: direct });
  assert.equal(plan.energy([0.25]), fresh.energy([0.25]), 'a lookup is not an approximation');

  // and the cache is bounded: the oldest entry goes first
  const small = blockCache({ limit: 4 });
  const bounded = compileWorkflow({ ansatz: h2Ansatz(), observable: h2Hamiltonian(0.735), cache: small });
  for (let i = 0; i < 20; i++) bounded.energy([0.1 * i]);
  assert.equal(small.stats.entries, 4, 'the cache stays at its limit');
  assert.ok(small.stats.evicted >= 16, `and reports what it threw away (${small.stats.evicted})`);
  console.log(`     ${stats.hits} hits of ${stats.hits + stats.misses} lookups on one repeated angle; a 4-entry cache evicted ${small.stats.evicted}.`);
});

await check('the compiled optimiser reaches the exact ground energy of H2', () => {
  const ham = h2Hamiltonian(0.735);
  const out = optimizeCompiled({ ansatz: h2Ansatz(), observable: ham, initial: [0.1], maxIterations: 500 });
  const exact = exactGroundState(ham);
  assert.ok(Math.abs(out.energy - exact.energy) < 1e-6, `reached ${out.energy} against the exact ${exact.energy}`);
  assert.ok(out.history.length > 1, 'and it actually descended');
  const cache = out.stats.cache;
  assert.ok(cache.hits + cache.misses >= out.stats.evaluations, 'the block cache was consulted on every evaluation');
  console.log(`     Reached ${out.energy.toFixed(9)} Ha against the exact ${exact.energy.toFixed(9)} Ha in ${out.stats.evaluations} evaluations (${out.stats.perEvaluationMs.toFixed(3)} ms each); the cache hit ${(100 * cache.hitRate).toFixed(0)}% of ${cache.hits + cache.misses} lookups, because a descent mostly asks for angles it has not seen.`);
});

await check('a wider workflow agrees too, and the compiled path stays exact', () => {
  const ham = isingHamiltonian(6, 1, 1);
  const ansatz = layeredAnsatz(6, 2, { rotations: ['ry', 'rz'], entanglement: 'linear' }).toJSON();
  const names = parameterNames(ansatz);
  const plan = compileWorkflow({ ansatz, observable: ham, params: names });
  const eager = eagerEnergy({ ansatz, observable: ham, params: names });
  let worst = 0;
  for (let t = 0; t < 12; t++) {
    const x = names.map((_, i) => 0.21 * ((t + 1) * (i + 3) % 13) - 1.3);
    worst = Math.max(worst, Math.abs(plan.energy(x) - eager.energy(x)));
  }
  assert.equal(worst, 0, `the two paths differ by ${worst}`);
  assert.equal(plan.names.length, names.length);

  // the gradient is the parameter-shift gradient, so a finite difference agrees with it
  const x = names.map(() => 0.3);
  const g = plan.gradient(x);
  const eps = 1e-5;
  for (let i = 0; i < Math.min(3, g.length); i++) {
    const up = x.slice(), down = x.slice();
    up[i] += eps; down[i] -= eps;
    const fd = (plan.energy(up) - plan.energy(down)) / (2 * eps);
    assert.ok(Math.abs(fd - g[i]) < 1e-5, `gradient ${i}: shift rule ${g[i]} against finite difference ${fd}`);
  }
  console.log(`     ${names.length} parameters on 6 qubits: ${plan.stats.perEvaluationMs.toFixed(3)} ms an evaluation against ${eager.stats.perEvaluationMs.toFixed(3)} ms eager.`);
});

await check('it refuses what it cannot compile, by name', () => {
  assert.throws(() => compileWorkflow({ ansatz: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }] }, observable: h2Hamiltonian(0.735) }), /no parameters/);
  assert.throws(() => compileWorkflow({
    ansatz: { qubits: 2, clbits: 1, ops: [{ gate: 'ry', qubits: [0], params: ['t'] }, { gate: 'measure', qubits: [0], clbits: [0] }] },
    observable: h2Hamiltonian(0.735),
  }), JitError);
  assert.throws(() => compileWorkflow({ ansatz: { qubits: 3, ops: [{ gate: 'ry', qubits: [0], params: ['t'] }] }, observable: h2Hamiltonian(0.735) }), /2 qubits and the ansatz on 3/);
  const plan = compileWorkflow({ ansatz: h2Ansatz(), observable: h2Hamiltonian(0.735) });
  assert.throws(() => plan.energy([0.1, 0.2]), /1 parameter\(s\) and was given 2/);
});

console.log(failed ? `${failed} workflow JIT checks failed` : `all ${passed} workflow JIT checks passed`);
process.exit(failed ? 1 : 0);
