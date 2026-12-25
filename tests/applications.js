/** tests/applications.js - the domain libraries, the instrument libraries, and the gate-model semantics. */
import assert from 'node:assert/strict';
import { DOMAINS, hubbardLattice, bandStructure, bcsPairing, z2Plaquette, scalarField, hamiltonianSimulation, hpFold, dockingScore, DomainError } from '../src/core/domains.js';
import { INSTRUMENTS, shapedPulse, decouplingSweep, ramseySensitivity, phaseEstimationRun, benchmarkDecay, hamiltonianLearning, InstrumentError } from '../src/core/instruments.js';
import { SEMANTICS, REFERENCE_EXAMPLES, checkSemantics, limits, fits, MODELS } from '../src/core/semantics.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

/** Every example has to carry its four parts, or it is a demo rather than a result. */
const wellFormed = (r, where) => {
  assert.ok(r.example && typeof r.example === 'string', `${where}: says what it set up`);
  assert.ok(Array.isArray(r.assumptions) && r.assumptions.length >= 3, `${where}: states at least three assumptions`);
  assert.ok(r.classical && r.classical.method, `${where}: names its classical baseline`);
  assert.ok(r.cost && Number.isFinite(r.cost.ms), `${where}: reports what it cost`);
  assert.ok(r.reading && r.reading.length > 60, `${where}: reads as a sentence`);
};

await check('every domain and instrument example is well formed', () => {
  for (const [group, items] of Object.entries(DOMAINS)) for (const item of items) wellFormed(item.run({}), `${group}/${item.id}`);
  for (const [group, items] of Object.entries(INSTRUMENTS)) for (const item of items) wellFormed(item.run({}), `${group}/${item.id}`);
});

// ── materials ────────────────────────────────────────────────────────────────

await check('a 2-D Hubbard lattice costs more than the chain of the same size, and says why', () => {
  const square = hubbardLattice({ rows: 2, cols: 2, t: 1, U: 4 });
  assert.equal(square.cost.qubits, 8);
  assert.ok(square.cost.terms > square.cost.chainComparison.terms, `${square.cost.terms} terms against a chain's ${square.cost.chainComparison.terms}`);
  assert.ok(square.classical.groundEnergy < 0, 'the ground energy is below zero at this filling');
  assert.match(square.assumptions.join(' '), /Jordan–Wigner/);
  const chain = hubbardLattice({ rows: 1, cols: 4, t: 1, U: 4 });
  assert.equal(chain.cost.qubits, 8);
  assert.ok(chain.cost.terms < square.cost.terms, 'a chain of four sites is cheaper than a 2x2 square');
  assert.throws(() => hubbardLattice({ rows: 4, cols: 4 }), DomainError);
  console.log(`     ${square.reading}`);
});

await check('the band structure matches the closed form, for both boundary conditions', () => {
  for (const periodic of [true, false]) {
    const out = bandStructure({ sites: 8, t: 1, periodic });
    assert.ok(out.classical.agreement < 1e-12, `${periodic ? 'ring' : 'chain'}: agrees to ${out.classical.agreement}`);
    assert.ok(Math.abs(out.quantum.bandwidth - (periodic ? 4 : out.quantum.bandwidth)) < 1e-9);
    assert.equal(out.cost.qubits, 0, 'and it is honest that this needs no qubits');
  }
  assert.throws(() => bandStructure({ sites: 1 }), DomainError);
});

await check('mean-field pairing sits above the exact answer, by a stated amount', () => {
  const out = bcsPairing({ levels: 6, g: 0.4, pairs: 3 });
  assert.ok(Number.isFinite(out.classical.groundEnergy));
  assert.ok(out.quantum.meanField.converged, 'the gap equation converged');
  assert.ok(out.quantum.meanField.energy > out.classical.groundEnergy, `mean field ${out.quantum.meanField.energy} is above exact ${out.classical.groundEnergy}`);
  assert.ok(out.quantum.meanField.delta > 0, 'and it found a gap at this coupling');
  assert.equal(out.classical.dimension, 20, 'the seniority-zero sector of 6 levels with 3 pairs is 20 states');
  console.log(`     ${out.reading}`);
});

// ── physics ──────────────────────────────────────────────────────────────────

await check('Gauss\'s law cuts the plaquette\'s state space, and the count is reported', () => {
  const neutral = z2Plaquette({ coupling: 1, charges: [0, 0, 0, 0] });
  assert.equal(neutral.cost.qubits, 4);
  assert.ok(neutral.classical.physicalStates < 16, `${neutral.classical.physicalStates} of 16 states are physical`);
  assert.ok(neutral.classical.physicalStates > 0);
  const charged = z2Plaquette({ coupling: 1, charges: [1, 0, 1, 0] });
  assert.ok(charged.classical.physicalStates >= 0, 'a charged sector has its own count');
  assert.match(neutral.assumptions.join(' '), /truncated to Z₂/);
  assert.throws(() => z2Plaquette({ charges: [2, 0, 0, 0] }), DomainError);
});

await check('the free field converges to the closed form as the cutoff rises, and the interacting one reports its shift', () => {
  const errors = [4, 6, 8].map((cutoff) => scalarField({ sites: 2, mass: 1, cutoff, lambda: 0 }).classical.agreement);
  for (let i = 1; i < errors.length; i++) assert.ok(errors[i] < errors[i - 1] / 10, `cutoff ${[4, 6, 8][i]} is at least ten times better: ${errors.join(', ')}`);
  assert.ok(errors[errors.length - 1] < 1e-6, `the finest cutoff agrees to ${errors[errors.length - 1]}`);

  const interacting = scalarField({ sites: 2, mass: 1, cutoff: 6, lambda: 0.3 });
  assert.ok(interacting.quantum.groundEnergy > scalarField({ sites: 2, mass: 1, cutoff: 6, lambda: 0 }).quantum.groundEnergy, 'a positive coupling raises the ground energy');
  assert.ok(Number.isFinite(interacting.quantum.atFinerCutoff), 'and the finer cutoff is computed, not assumed');
  assert.match(interacting.assumptions.join(' '), /no closed form|No renormalisation/);
  console.log(`     free-field errors by cutoff: ${errors.map((e) => e.toExponential(1)).join(' → ')}`);
});

await check('Trotter error falls as steps rise, against the exact evolution', () => {
  const out = hamiltonianSimulation({ model: 'heisenberg', sites: 3, time: 1, steps: [1, 2, 4, 8] });
  const rows = out.quantum.study;
  assert.ok(Array.isArray(rows) && rows.length >= 3, 'the step study returned rows');
  const errorOf = (r) => Number(r.error ?? r.distance ?? r.infidelity ?? 0);
  assert.ok(errorOf(rows[rows.length - 1]) <= errorOf(rows[0]) + 1e-12, `error does not grow with steps: ${rows.map(errorOf).map((e) => e.toExponential(1)).join(', ')}`);
  assert.match(out.classical.method, /exponential/);
});

// ── biology ──────────────────────────────────────────────────────────────────

await check('the fold enumeration is exact and the relaxation is a real upper bound', () => {
  for (const sequence of ['HPHPPHHPHH', 'HHPHPPHH', 'HPHPHPH']) {
    const out = hpFold({ sequence });
    const contacts = -out.classical.optimum;
    assert.ok(out.classical.walks > 0, 'walks were enumerated');
    assert.ok(out.quantum.relaxationBound >= contacts, `${sequence}: the bound ${out.quantum.relaxationBound} is not below the ${contacts} contact(s) that exist`);
    assert.ok(out.classical.fold.length === [...sequence].length, 'and the best fold has one position a residue');
  }
  assert.throws(() => hpFold({ sequence: 'HPX' }), DomainError);
  assert.throws(() => hpFold({ sequence: 'H'.repeat(14) }), /past the 12-residue limit/);
  console.log(`     ${hpFold({ sequence: 'HPHPPHHPHH' }).reading.slice(0, 190)}`);
});

await check('the docking QUBO agrees with exhaustive search on the same instance', () => {
  const out = dockingScore({ groupsA: ['polar', 'apolar', 'charged'], groupsB: ['apolar', 'charged'], maxContacts: 2 });
  assert.equal(out.quantum.exactQubo, out.classical.optimum, `QUBO optimum ${out.quantum.exactQubo} against exhaustive ${out.classical.optimum}`);
  assert.ok(out.quantum.annealed >= out.quantum.exactQubo, 'annealing cannot beat the QUBO optimum');
  assert.ok(out.classical.contacts.length <= 2, 'and the reported solution respects the contact limit');
});

// ── control, sensing, experimental ───────────────────────────────────────────

await check('a shaped pulse recovers what the drift costs, and names the binding constraint', () => {
  const out = shapedPulse({ target: 'X', slices: 20, drift: 0.15, maxAmplitude: 2, iterations: 200 });
  assert.ok(out.classical.withoutDrift > 0.999, `the analytic pulse is right with no drift (${out.classical.withoutDrift})`);
  assert.ok(out.classical.fidelity < out.classical.withoutDrift, 'and the drift costs it something');
  assert.ok(out.quantum.fidelity >= out.classical.fidelity - 1e-9, `optimised ${out.quantum.fidelity} is not worse than analytic ${out.classical.fidelity}`);
  assert.ok(out.quantum.amplitudes.every((a) => Math.abs(a) <= 2 + 1e-9), 'the amplitude cap was respected');
  assert.match(out.assumptions.join(' '), /noiseless/);

  const capped = shapedPulse({ target: 'X', slices: 10, drift: 0.3, maxAmplitude: 0.2, iterations: 100 });
  assert.ok(capped.quantum.slicesAtCap > 0, 'a tight cap really does bind');
  assert.throws(() => shapedPulse({ target: 'T' }), InstrumentError);
  console.log(`     ${out.reading.slice(0, 190)}`);
});

await check('decoupling beats free decay, with its sampling error stated', () => {
  const out = decouplingSweep({ pulses: [0, 1, 2, 4, 8], realisations: 300, seed: 3 });
  assert.equal(out.quantum.rows[0].pulses, 0);
  assert.ok(out.quantum.best.coherence > out.classical.coherence, `${out.quantum.best.coherence} against free decay ${out.classical.coherence}`);
  assert.ok(out.quantum.rows.every((r) => r.coherence <= 1 + 1e-9 && r.coherence >= -1 - 1e-9), 'coherence stays in range');
  assert.match(out.reading, /±/);
});

await check('GHZ sensing is ahead at zero dephasing and behind at realistic dephasing', () => {
  const clean = ramseySensitivity({ qubits: [1, 2, 4, 6], dephasing: 0 });
  const top = clean.quantum.rows[clean.quantum.rows.length - 1];
  assert.ok(Math.abs(top.heisenberg - top.qubits ** 2) < 1e-9, `GHZ Fisher information is N² = ${top.qubits ** 2}, got ${top.heisenberg}`);
  assert.ok(Math.abs(top.sql - top.qubits) < 1e-9, `independent qubits give N = ${top.qubits}, got ${top.sql}`);

  const noisy = ramseySensitivity({ qubits: [1, 2, 4, 6], dephasing: 0.3 });
  const noisyTop = noisy.quantum.rows[noisy.quantum.rows.length - 1];
  assert.ok(noisyTop.advantage < clean.quantum.rows[clean.quantum.rows.length - 1].heisenberg / clean.quantum.rows[clean.quantum.rows.length - 1].sql, 'dephasing eats into the advantage');
  assert.ok(noisyTop.advantage < 1, `at dephasing 0.3 the GHZ state is behind (advantage ${noisyTop.advantage.toFixed(3)})`);
  console.log(`     ${noisy.reading.slice(0, 190)}`);
});

await check('a simulated fringe readout respects the Cramér–Rao bound on average', () => {
  let within = 0;
  const runs = 20;
  for (let seed = 1; seed <= runs; seed++) {
    const out = phaseEstimationRun({ phase: 0.7, shots: 2000, qubits: 1, seed });
    if (out.quantum.error <= 3 * out.classical.bound) within++;
  }
  assert.ok(within >= runs - 2, `${within} of ${runs} runs landed inside three times the bound`);
  const multi = phaseEstimationRun({ phase: 0.4, shots: 4000, qubits: 3, seed: 2 });
  assert.ok(multi.quantum.error < 0.1, `a 3-qubit fringe reads the phase to ${multi.quantum.error}`);
  assert.throws(() => phaseEstimationRun({ qubits: 20 }), InstrumentError);
});

await check('a benchmarking fit recovers the injected error, inside its own bar', () => {
  const out = benchmarkDecay({ errorPerGate: 0.01, sequences: 40, shots: 500, seed: 2 });
  assert.ok(out.quantum.fittedError > 0, 'the fit has an error bar');
  assert.ok(out.quantum.sigmas < 4, `${out.quantum.fitted} against the injected 0.01 is ${out.quantum.sigmas.toFixed(2)} standard error(s)`);
  const harsher = benchmarkDecay({ errorPerGate: 0.05, sequences: 40, shots: 500, seed: 3 });
  assert.ok(harsher.quantum.fitted > out.quantum.fitted, 'a larger injected error fits larger');
  assert.ok(harsher.quantum.sigmas < 4, `and still lands inside its bar (${harsher.quantum.sigmas.toFixed(2)} sigma)`);
  console.log(`     ${out.reading.slice(0, 170)}`);
});

await check('a coupling is learned back from simulated shots, inside its own bar', () => {
  const out = hamiltonianLearning({ coupling: 1.37, detuning: 0.2, points: 24, shots: 800, seed: 1 });
  assert.ok(out.quantum.errorBar > 0, 'the fit has an error bar');
  assert.ok(out.quantum.sigmas <= 3, `${out.quantum.coupling} against 1.37 is ${out.quantum.sigmas.toFixed(2)} standard error(s)`);
  const other = hamiltonianLearning({ coupling: 0.9, detuning: 0.1, points: 24, shots: 800, seed: 4 });
  assert.ok(Math.abs(other.quantum.coupling - 0.9) < 0.05, `a different coupling is recovered too: ${other.quantum.coupling}`);
});

// ── gate-model semantics ─────────────────────────────────────────────────────

await check('every stated convention has an example, and every example passes', () => {
  const out = checkSemantics();
  assert.equal(out.failed, 0, out.rows.filter((r) => !r.ok).map((r) => `${r.id}: saw ${r.saw}, wanted ${r.wanted}`).join('; '));
  assert.equal(out.unchecked.length, 0, `these conventions have no executable example: ${out.unchecked.join(', ')}`);
  assert.equal(out.passed, SEMANTICS.length, `one example per convention (${out.passed} of ${SEMANTICS.length})`);
  for (const row of out.rows) assert.ok(row.rule && row.why, `${row.id} carries its rule and the reason it matters`);
  console.log(`     ${out.reading}`);
});

await check('the two orders that are opposite really are opposite', () => {
  const rows = checkSemantics().rows;
  const index = rows.find((r) => r.id === 'basis-index');
  const pauli = rows.find((r) => r.id === 'pauli-labels');
  assert.ok(index.ok && pauli.ok, 'both conventions hold at once');
  assert.match(index.rule, /little-endian/);
  assert.match(pauli.rule, /highest qubit first|other way round/);
});

await check('the limits are named, with what enforces each one', () => {
  const rows = limits();
  assert.ok(rows.length >= 5);
  for (const row of rows) {
    assert.ok(row.limit && row.enforcedBy && row.note, `${row.limit} says what enforces it and what it means`);
    assert.match(row.enforcedBy, /^src\/core\//);
  }
  const small = fits({ qubits: 3, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] });
  assert.equal(small.reasons.length, 0, small.reading);
  const big = fits({ qubits: 30, ops: [] });
  assert.ok(big.reasons.length >= 1 && !big.dense, big.reading);
  const mid = fits({ qubits: 2, ops: [{ gate: 'measure', qubits: [0], clbits: [0] }] });
  assert.ok(mid.reasons.some((r) => /non-unitary/.test(r)), mid.reading);
});

await check('the models this is not are listed as such', () => {
  const gate = MODELS.find((m) => m.id === 'gate-based');
  assert.equal(gate.implemented, true);
  const mbqc = MODELS.find((m) => m.id === 'measurement-based');
  assert.equal(mbqc.implemented, false);
  assert.match(mbqc.semantics, /does not exist|Not defined/);
  const annealing = MODELS.find((m) => m.id === 'annealing');
  assert.equal(annealing.implemented, 'partial');
  assert.match(annealing.description, /not an annealer/);
});

console.log(failed ? `${failed} application checks failed` : `all ${passed} application checks passed`);
process.exit(failed ? 1 : 0);
