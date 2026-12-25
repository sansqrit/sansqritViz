import { suite, test, ok, eq, close, throws, deepEq, done } from '../harness.js';
import { Circuit } from '../../src/core/circuit.js';
import { GATES } from '../../src/core/gates.js';
import * as L from '../../src/core/linalg.js';
import * as SV from '../../src/core/statevector.js';
import * as N from '../../src/core/noise.js';
import * as D from '../../src/core/sim_density.js';
import * as T from '../../src/core/sim_trajectory.js';
import * as ST from '../../src/core/sim_stabilizer.js';
import * as M from '../../src/core/sim_mps.js';
import * as SP from '../../src/core/sim_sparse.js';
import * as P from '../../src/core/planner.js';

// ── helpers ──────────────────────────────────────────────────────────────────
const pick = (r, list) => list[Math.floor(r() * list.length)];
function twoDistinct(r, n) { const a = Math.floor(r() * n); let b = Math.floor(r() * n); if (a === b) b = (a + 1) % n; return [a, b]; }
function randomCircuit(r, n, len, { adjacentOnly = false } = {}) {
  const c = new Circuit(n);
  for (let i = 0; i < len; i++) {
    const t = r();
    if (t < 0.45 || n < 2) c.add('u', Math.floor(r() * n), [r() * 3, r() * 6 - 3, r() * 6 - 3]);
    else {
      let [a, b] = twoDistinct(r, n);
      if (adjacentOnly) { a = Math.floor(r() * (n - 1)); b = a + 1; if (r() < 0.5) [a, b] = [b, a]; }
      if (t < 0.8) c.add(pick(r, ['cx', 'cz', 'iswap', 'ecr', 'swap']), [a, b]);
      else c.add(pick(r, ['rzz', 'rxx', 'rzx', 'cp', 'crx']), [a, b], [r() * 3]);
    }
  }
  return c;
}
function randomClifford(r, n, len) {
  const c = new Circuit(n);
  for (let i = 0; i < len; i++) {
    const t = r();
    if (t < 0.4 || n < 2) c.add(pick(r, ['h', 's', 'sdg', 'x', 'y', 'z', 'sx', 'sxdg']), Math.floor(r() * n));
    else if (t < 0.5) c.add(pick(r, ['rx', 'ry', 'rz', 'p']), Math.floor(r() * n), [(Math.PI / 2) * Math.floor(r() * 8 - 4)]);
    else if (t < 0.58) c.add(pick(r, ['rzz', 'rxx', 'ryy', 'rzx']), twoDistinct(r, n), [(Math.PI / 2) * Math.floor(r() * 8 - 4)]);
    else c.add(pick(r, ['cx', 'cy', 'cz', 'swap', 'iswap', 'ecr', 'dcx']), twoDistinct(r, n));
  }
  return c;
}
function maxAbsDiff(a, b) { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; }
/** Total variation distance between counts and an exact distribution over n-bit keys. */
function tvDistance(counts, probs, n) {
  const shots = Object.values(counts).reduce((x, y) => x + y, 0);
  let tv = 0;
  for (let i = 0; i < probs.length; i++) tv += Math.abs((counts[i.toString(2).padStart(n, '0')] || 0) / shots - probs[i]);
  return tv / 2;
}
const total = (counts) => Object.values(counts).reduce((x, y) => x + y, 0);
const bell = () => new Circuit(2, 2).add('h', 0).add('cx', [0, 1]);
const ghz = (n) => { const c = new Circuit(n, n).add('h', 0); for (let i = 0; i + 1 < n; i++) c.add('cx', [i, i + 1]); return c; };
function teleport() {
  const c = new Circuit(3, 3);
  c.add('ry', 0, [1.1]).add('rz', 0, [0.4]).add('h', 1).add('cx', [1, 2]).add('cx', [0, 1]).add('h', 0);
  c.measure(0, 0).measure(1, 1);
  c.add('x', 2, [], { cond: { bits: [1], value: 1 } }).add('z', 2, [], { cond: { bits: [0], value: 1 } });
  return c;
}

// ═════════════════════════════════════════════════════════════════════════════
suite('noise channels');
test('every constructor gives a CPTP channel', () => {
  const channels = {
    depolarizing: N.depolarizing(0.1), depolarizingMax: N.depolarizing(4 / 3), depolarizing2: N.depolarizing2(0.2),
    bitFlip: N.bitFlip(0.3), phaseFlip: N.phaseFlip(0.25), bitPhaseFlip: N.bitPhaseFlip(1), pauli: N.pauliChannel(0.1, 0.2, 0.3),
    amplitudeDamping: N.amplitudeDamping(0.4), phaseDamping: N.phaseDamping(0.6), gad: N.generalizedAmplitudeDamping(0.7, 0.3),
    thermal: N.thermalRelaxation(50, 70, 10, 0.1), thermalEdge: N.thermalRelaxation(50, 100, 10), thermalInf: N.thermalRelaxation(Infinity, 30, 10),
    overX: N.coherentOverRotation('x', 0.1), overZZ: N.coherentOverRotation('zz', 0.2),
  };
  for (const [name, k] of Object.entries(channels)) ok(N.isCPTP(k), `${name} is not CPTP`);
  eq(N.depolarizing(0).length, 1, 'p = 0 is the identity channel');
  eq(N.depolarizing2(0.2).length, 16);
  eq(N.channelQubits(N.depolarizing2(0.1)), 2);
});
test('isCPTP rejects non-channels', () => {
  ok(!N.isCPTP([L.scale(L.identity(2), 0.9)]), 'trace decreasing');
  ok(!N.isCPTP([GATES.x.u([]), GATES.z.u([])]), 'trace increasing');
  ok(!N.isCPTP([]));
  ok(!N.isCPTP([L.identity(2), L.identity(4)]), 'mixed sizes');
});
test('invalid parameters throw', () => {
  throws(() => N.depolarizing(-0.1), /depolarizing p/);
  throws(() => N.depolarizing(1.5), /depolarizing p/);
  throws(() => N.amplitudeDamping(1.2), /gamma/);
  throws(() => N.pauliChannel(0.5, 0.4, 0.3), /exceeds 1/);
  throws(() => N.thermalRelaxation(10, 21, 1), /exceeds 2·T1/);
  throws(() => N.thermalRelaxation(-1, 1, 1), /T1 must be positive/);
  throws(() => N.thermalRelaxation(10, 5, -1), /time/);
  throws(() => N.coherentOverRotation('q', 0.1), /unknown axis/);
  throws(() => N.channelFromSpec({ channel: 'nope', p: 0.1 }), /Unknown noise channel/);
  throws(() => N.channelFromSpec({ channel: 'depolarizing' }), /needs a numeric "p"/);
  throws(() => N.channelFromSpec({ channel: 'kraus', kraus: [[0.5, 0, 0, 0, 0, 0, 0.5, 0]] }), /not trace preserving/);
});
test('unitary-mixture detection', () => {
  const mix = N.asUnitaryMixture(N.depolarizing(0.2));
  close(mix.probs[0], 0.85, 1e-12); close(mix.probs[1], 0.05, 1e-12);
  deepEq(mix.identity, [true, false, false, false]);
  eq(N.asUnitaryMixture(N.amplitudeDamping(0.2)), null);
  eq(N.asUnitaryMixture(N.phaseDamping(0.2)), null);
});
test('noise model normalisation, presets and noiseForOp', () => {
  ok(N.normalizeNoiseModel(null).ideal); ok(N.isIdealModel('ideal')); ok(N.isIdealModel({}));
  for (const id of Object.keys(N.PRESETS)) {
    const m = N.normalizeNoiseModel(id);
    eq(N.normalizeNoiseModel(m), m, 'idempotent');
    if (id !== 'ideal') { ok(!m.ideal); ok(m.illustrative, `${id} must be flagged illustrative`); ok(N.describeNoiseModel(m).some(l => /not calibration data/i.test(l))); }
    for (const op of [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'ccx', qubits: [0, 1, 2] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'delay', qubits: [1], params: [1e-6] }]) {
      for (const ch of N.noiseForOp(m, op)) ok(N.isCPTP(ch.kraus), `${id}: channel after ${op.gate} is not CPTP`);
    }
  }
  const m = N.normalizeNoiseModel({
    oneQubit: [{ channel: 'depolarizing', p: 0.01 }], twoQubit: [{ channel: 'depolarizing2', p: 0.02 }, { channel: 'bitFlip', p: 0.1 }],
    perGate: { cz: [], 'cx:1,2': [{ channel: 'phaseFlip', p: 0.5 }] }, perQubit: { 3: { oneQubit: [{ channel: 'amplitudeDamping', gamma: 0.2 }], readout: { p01: 0.3, p10: 0 } } },
    readout: 0.05, idle: [{ channel: 'phaseDamping', lambda: 0.1 }],
  });
  eq(N.noiseForOp(m, { gate: 'h', qubits: [0] }).length, 1);
  deepEq(N.noiseForOp(m, { gate: 'cx', qubits: [0, 1] }).map(c => c.qubits), [[0, 1], [0], [1]]);
  eq(N.noiseForOp(m, { gate: 'cz', qubits: [0, 1] }).length, 0, 'perGate override with empty list');
  deepEq(N.noiseForOp(m, { gate: 'cx', qubits: [1, 2] }).map(c => c.name), ['phaseFlip', 'phaseFlip']);
  eq(N.noiseForOp(m, { gate: 'x', qubits: [3] })[0].name, 'amplitudeDamping');
  deepEq(N.noiseForOp(m, { gate: 'ccx', qubits: [0, 1, 2] }).filter(c => c.qubits.length === 2).map(c => c.qubits), [[0, 1], [1, 2]]);
  eq(N.noiseForOp(m, { gate: 'barrier', qubits: [0, 1] }).length, 0);
  eq(N.noiseForOp(m, { gate: 'delay', qubits: [0], params: [5] })[0].name, 'phaseDamping');
  deepEq(N.readoutFor(m, 0), { p01: 0.05, p10: 0.05 }); deepEq(N.readoutFor(m, 3), { p01: 0.3, p10: 0 });
  throws(() => N.normalizeNoiseModel('quantum-magic'), /Unknown noise preset/);
  throws(() => N.normalizeNoiseModel({ t1: 1, t2: 3 }), /exceeds 2·T1/);
  throws(() => N.normalizeNoiseModel({ oneQubit: [{ channel: 'depolarizing', p: 7 }] }), /oneQubit\[0\]/);
  throws(() => N.normalizeNoiseModel({ readout: { p01: 2 } }), /p01/);
  throws(() => N.normalizeNoiseModel({ perGate: { zap: [] } }), /unknown gate/);
  throws(() => N.noiseForOp({ oneQubit: [{ channel: 'depolarizing2', p: 0.1 }] }, { gate: 'h', qubits: [0] }), /cannot follow the one-qubit/);
});
test('readout error: sampled and exact', () => {
  const flipped = N.applyReadoutError({ '00': 20000 }, { p01: 0.1, p10: 0 }, L.rng(4));
  eq(total(flipped), 20000);
  close(flipped['00'] / 20000, 0.81, 0.02); close((flipped['01'] + flipped['10']) / 20000, 0.18, 0.02); close(flipped['11'] / 20000, 0.01, 0.005);
  deepEq(N.applyReadoutError({ '11': 50 }, { p01: 0.5, p10: 0 }, L.rng(1)), { '11': 50 }, 'p10 = 0 never flips a 1');
  deepEq(N.applyReadoutError({ '01': 30 }, [null, { p01: 1, p10: 1 }], L.rng(1)), { '11': 30 }, 'per-bit array: only clbit 1 is flipped');
  deepEq(Array.from(N.applyReadoutError(new Uint8Array([1, 0]), { p01: 1, p10: 1 }, L.rng(1))), [0, 1]);
  const exact = N.readoutConfusedProbabilities(Float64Array.from([1, 0, 0, 0]), 2, [{ p01: 0.1, p10: 0 }, { p01: 0.2, p10: 0 }]);
  close(exact[0], 0.72, 1e-12); close(exact[1], 0.08, 1e-12); close(exact[2], 0.18, 1e-12); close(exact[3], 0.02, 1e-12);
  throws(() => N.applyReadoutError({ '0': 1 }, { p01: 0.1 }), /random source/);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('density-matrix simulator');
test('noiseless evolution equals |ψ⟩⟨ψ| for random circuits', () => {
  const r = L.rng(11);
  for (let trial = 0; trial < 12; trial++) {
    const n = 1 + Math.floor(r() * 4);
    const c = randomCircuit(r, n, 20);
    if (n >= 3) c.add('ccx', [0, 1, 2]).add('ry', 0, [0.4], { controls: [2] });
    const psi = SV.evolve(c).state;
    const { rho } = D.evolve(c);
    ok(maxAbsDiff(rho, D.fromStatevector(psi)) < 1e-10, 'ρ ≠ |ψ⟩⟨ψ|');
    close(D.purity(rho), 1, 1e-10); close(D.trace(rho), 1, 1e-10); close(D.fidelityWithState(rho, psi), 1, 1e-10);
    const pauli = Array.from({ length: n }, () => pick(r, ['I', 'X', 'Y', 'Z'])).join('');
    close(D.expectationPauli(rho, n, pauli), SV.expectationPauli(psi, n, pauli), 1e-10);
    const q = Math.floor(r() * n), a = D.blochVector(rho, n, q), b = SV.blochVector(psi, n, q);
    close(a.x, b.x, 1e-10); close(a.y, b.y, 1e-10); close(a.z, b.z, 1e-10);
    if (n >= 2) ok(maxAbsDiff(D.reducedDensity(rho, n, [n - 1, 0]), SV.reducedDensity(psi, n, [n - 1, 0])) < 1e-10);
  }
});
test('depolarized Bell state: fidelity and purity match the closed form', () => {
  // ρ = (1−p)|Φ⟩⟨Φ| + p·I/4  ⇒  F = 1 − 3p/4, purity = (1−p)² + p(2−p)/4
  const p = 0.2;
  const model = { perGate: { cx: [{ channel: 'depolarizing2', p }] } };
  const { rho } = D.evolve(bell(), { noise: model });
  close(D.fidelityWithState(rho, SV.evolve(bell()).state), 1 - 0.75 * p, 1e-12);
  close(D.purity(rho), (1 - p) ** 2 + (p * (2 - p)) / 4, 1e-12);
  close(D.expectation(rho, 2, { ZZ: 1, XX: 1, YY: 1 }), (1 - p) * 1, 1e-12, '⟨ZZ+XX+YY⟩ = (1−p)·(1+1−1)');
});
test('single-qubit depolarizing shrinks the Bloch vector by 1−p', () => {
  const c = new Circuit(1).add('ry', 0, [0.7]);
  const ideal = SV.blochVector(SV.evolve(c).state, 1, 0);
  const b = D.blochVector(D.evolve(c, { noise: { oneQubit: [{ channel: 'depolarizing', p: 0.3 }] } }).rho, 1, 0);
  close(b.x, 0.7 * ideal.x, 1e-12); close(b.z, 0.7 * ideal.z, 1e-12);
});
test('amplitude damping populations and coherences', () => {
  const gamma = 0.35;
  const model = { idle: [{ channel: 'amplitudeDamping', gamma }] };
  const one = D.evolve(new Circuit(1).add('x', 0).add('delay', 0, [1]), { noise: model }).rho;
  close(one[6], 1 - gamma, 1e-12, 'P(1) = 1−γ'); close(one[0], gamma, 1e-12);
  const twice = D.evolve(new Circuit(1).add('x', 0).add('delay', 0, [1]).add('delay', 0, [1]), { noise: model }).rho;
  close(twice[6], (1 - gamma) ** 2, 1e-12);
  const plus = D.evolve(new Circuit(1).add('h', 0).add('delay', 0, [1]), { noise: model }).rho;
  close(plus[2], 0.5 * Math.sqrt(1 - gamma), 1e-12, 'coherence shrinks by √(1−γ)'); close(plus[6], 0.5 * (1 - gamma), 1e-12);
});
test('T1 / T2 decay follows e^{−t/T1} and e^{−t/T2}', () => {
  const t1 = 80, t2 = 50;
  for (const t of [0, 10, 37, 200]) {
    const model = { t1, t2 };
    const excited = D.evolve(new Circuit(1).add('x', 0).add('delay', 0, [t]), { noise: model }).rho;
    close(excited[6], Math.exp(-t / t1), 1e-12, `P(1) after t=${t}`);
    const b = D.blochVector(D.evolve(new Circuit(1).add('h', 0).add('delay', 0, [t]), { noise: model }).rho, 1, 0);
    close(b.x, Math.exp(-t / t2), 1e-12, `⟨X⟩ after t=${t}`);
    close(b.z, 1 - Math.exp(-t / t1), 1e-12, `⟨Z⟩ relaxes to +1`);
  }
  // thermal population
  const hot = D.evolve(new Circuit(1).add('delay', 0, [1e6]), { noise: { t1, t2, excitedPopulation: 0.2 } }).rho;
  close(hot[6], 0.2, 1e-9);
  // gate-time driven relaxation: 3 gates of duration 5
  const gated = D.evolve(new Circuit(1).add('x', 0).add('id', 0).add('id', 0), { noise: { t1, gateTimes: { oneQubit: 5 } } }).rho;
  close(gated[6], Math.exp(-15 / t1), 1e-12, 'relaxation follows each of the three gates');
});
test('phase damping keeps populations, kills coherence; over-rotation is coherent', () => {
  const rho = D.evolve(new Circuit(1).add('h', 0).add('delay', 0, [1]), { noise: { idle: [{ channel: 'phaseDamping', lambda: 0.36 }] } }).rho;
  close(rho[0], 0.5, 1e-12); close(rho[2], 0.5 * 0.8, 1e-12);
  const over = D.evolve(new Circuit(1).add('x', 0), { noise: { oneQubit: [{ channel: 'overRotation', axis: 'x', angle: 0.2 }] } }).rho;
  close(over[0], Math.sin(0.1) ** 2, 1e-12); close(D.purity(over), 1, 1e-12);
});
test('counts follow the exact distribution incl. readout error', () => {
  const model = { twoQubit: [{ channel: 'depolarizing2', p: 0.1 }], readout: { p01: 0.05, p10: 0.1 } };
  const r = D.run(bell().measureAll(), { noise: model, shots: 20000, seed: 3 });
  eq(r.backend, 'density'); eq(total(r.counts), 20000); eq(r.dynamic, false);
  close(r.probabilities[0], 0.475, 1e-12); close(r.probabilities[1], 0.025, 1e-12);
  // exact readout-confused distribution, computed by hand for |00⟩ and |11⟩ weights .475 and |01⟩,|10⟩ weights .025
  const want00 = 0.475 * 0.95 * 0.95 + 0.475 * 0.1 * 0.1 + 2 * 0.025 * 0.95 * 0.1;
  close(r.readoutProbabilities[0], want00, 1e-12);
  close(r.readoutProbabilities.reduce((a, b) => a + b, 0), 1, 1e-12);
  ok(tvDistance(r.counts, r.readoutProbabilities, 2) < 0.015, 'sampled counts deviate from the exact distribution');
  deepEq(D.run(bell().measureAll(), { noise: model, shots: 500, seed: 9 }).counts, D.run(bell().measureAll(), { noise: model, shots: 500, seed: 9 }).counts, 'seeded');
  deepEq(D.run(bell(), { shots: 10 }).counts, {}, 'no measurements → no counts');
  // measuring into a different clbit, little-endian keys
  deepEq(D.run(new Circuit(2, 2).add('x', 1).measure(1, 0), { shots: 10 }).counts, { '01': 10 });
});
test('teleportation with feed-forward is handled exactly by branching', () => {
  const c = teleport();
  const ev = D.evolve(c);
  eq(ev.branches, 4);
  const want = SV.blochVector(SV.evolve(new Circuit(1).add('ry', 0, [1.1]).add('rz', 0, [0.4])).state, 1, 0);
  const got = D.blochVector(ev.rho, 3, 2);
  close(got.x, want.x, 1e-10); close(got.y, want.y, 1e-10); close(got.z, want.z, 1e-10); close(got.purity, 1, 1e-10);
  const r = D.run(c.clone().measure(2, 2), { shots: 4000, seed: 5 });
  eq(r.dynamic, true); eq(r.branches, 4); eq(total(r.counts), 4000);
  const p1 = Object.entries(r.counts).filter(([k]) => k[0] === '1').reduce((s, [, v]) => s + v, 0) / 4000;
  close(p1, (1 - want.z) / 2, 0.03, 'P(q2 = 1) after teleportation');
});
test('mid-circuit measurement keeps correlations; reset is a channel', () => {
  // measure q0 of a Bell pair mid-circuit, flip q0, then measure both again: c0 (old) must equal c2 (q1) and differ from c1 (new q0)
  const c = new Circuit(2, 3).add('h', 0).add('cx', [0, 1]).measure(0, 0).add('x', 0).measure(0, 1).measure(1, 2);
  const r = D.run(c, { shots: 2000, seed: 2 });
  deepEq(Object.keys(r.counts).sort(), ['010', '101']);
  deepEq(Object.keys(SV.run(c, { shots: 2000, seed: 2 }).counts).sort(), ['010', '101'], 'dense reference');
  close(r.counts['101'] / 2000, 0.5, 0.05);
  const reset = D.run(new Circuit(1, 1).add('h', 0).reset(0).measure(0, 0), { shots: 50 });
  deepEq(reset.counts, { '0': 50 }); close(reset.purity, 1, 1e-12);
  // noisy mid-circuit readout: recorded bit differs from the collapsed state with p01
  const noisy = D.run(new Circuit(1, 2).measure(0, 0).measure(0, 1), { shots: 20000, seed: 8, noise: { readout: { p01: 0.2, p10: 0 } } });
  close((noisy.counts['01'] || 0) / 20000, 0.2 * 0.8, 0.012); close((noisy.counts['11'] || 0) / 20000, 0.04, 0.008);
});
test('limits and error paths', () => {
  throws(() => D.zeroDensity(13), /limited to 12 qubits/);
  throws(() => D.run(new Circuit(13).add('h', 0)), /limited to 12 qubits.*trajectory/);
  const many = new Circuit(1, 8);
  for (let b = 0; b < 8; b++) many.add('h', 0).measure(0, b);
  many.add('x', 0, [], { cond: { bits: [0], value: 1 } });
  throws(() => D.run(many, { maxBranches: 16 }), /classical branches.*runTrajectories/);
  throws(() => D.expectationPauli(D.zeroDensity(2), 2, 'Z'), /must have 2 characters/);
  throws(() => D.expectationPauli(D.zeroDensity(1), 1, 'Q'), /Bad Pauli/);
  throws(() => D.fidelityWithState(D.zeroDensity(2), new Float64Array(4)), /dimensional/);
  throws(() => D.run(new Circuit(1).add('h', 0), { noise: 'nope' }), /Unknown noise preset/);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('trajectory simulator');
test('agrees statistically with the density matrix (unitary-mixture noise, fast path)', () => {
  const r = L.rng(21);
  const model = { oneQubit: [{ channel: 'depolarizing', p: 0.03 }], twoQubit: [{ channel: 'depolarizing2', p: 0.08 }, { channel: 'overRotation', axis: 'zz', angle: 0.15 }], readout: { p01: 0.02, p10: 0.05 } };
  for (let trial = 0; trial < 3; trial++) {
    const n = 3;
    const c = randomCircuit(r, n, 14); c.clbits = n; c.measureAll();
    const exact = D.run(c, { noise: model, shots: 0 }).readoutProbabilities;
    const tr = T.runTrajectories(c, { noise: model, shots: 6000, seed: trial + 1 });
    eq(tr.backend, 'trajectory'); eq(total(tr.counts), 6000); eq(tr.probabilities, null);
    ok(tr.baselineShots > 0 && tr.trajectories < 6000, 'baseline sharing should kick in');
    ok(tvDistance(tr.counts, exact, n) < 0.035, `TV distance too large: ${tvDistance(tr.counts, exact, n)}`);
  }
});
test('agrees statistically with the density matrix (amplitude damping / thermal, general path)', () => {
  const model = { t1: 60, t2: 45, excitedPopulation: 0.05, gateTimes: { oneQubit: 2, twoQubit: 9, measure: 4 }, idle: [{ channel: 'amplitudeDamping', gamma: 0.2 }], readout: { p01: 0.03, p10: 0.06 } };
  const c = new Circuit(3, 3).add('h', 0).add('cx', [0, 1]).add('x', 2).add('delay', 2, [5]).add('ry', 1, [0.8]).add('cx', [1, 2]).add('rzz', [0, 2], [0.6]).add('h', 0).measureAll();
  const exact = D.run(c, { noise: model, shots: 0 }).readoutProbabilities;
  const tr = T.runTrajectories(c, { noise: model, shots: 6000, seed: 4 });
  eq(tr.trajectories, 6000);
  ok(tvDistance(tr.counts, exact, 3) < 0.035, `TV distance too large: ${tvDistance(tr.counts, exact, 3)}`);
  // closed form: T1 decay of |1⟩ sampled by quantum jumps
  const decay = T.runTrajectories(new Circuit(1, 1).add('x', 0).add('delay', 0, [30]).measure(0, 0), { noise: { t1: 60 }, shots: 20000, seed: 6 });
  close(decay.counts['1'] / 20000, Math.exp(-0.5), 0.012);
});
test('dynamic circuits: teleportation and noisy feed-forward match the density backend', () => {
  const c = teleport().measure(2, 2);
  const model = { twoQubit: [{ channel: 'depolarizing2', p: 0.05 }], readout: { p01: 0.04, p10: 0.04 } };
  const exactRun = D.run(c, { noise: model, shots: 200000, seed: 1 });   // exact branches, large sample as reference
  const tr = T.runTrajectories(c, { noise: model, shots: 8000, seed: 2 });
  eq(tr.dynamic, true);
  const ref = new Float64Array(8);
  for (const [k, v] of Object.entries(exactRun.counts)) ref[parseInt(k, 2)] = v / 200000;
  ok(tvDistance(tr.counts, ref, 3) < 0.04, `TV distance too large: ${tvDistance(tr.counts, ref, 3)}`);
});
test('ideal model reproduces the state-vector distribution; seeded; limits', () => {
  const c = ghz(4).measureAll();
  const tr = T.run(c, { shots: 4000, seed: 3 });
  deepEq(Object.keys(tr.counts).sort(), ['0000', '1111']); eq(tr.trajectories, 1);
  deepEq(T.runTrajectories(c, { shots: 300, seed: 3, noise: 'light-depolarizing' }).counts, T.runTrajectories(c, { shots: 300, seed: 3, noise: 'light-depolarizing' }).counts);
  deepEq(T.runTrajectories(ghz(2), { shots: 10 }).counts, {});
  throws(() => T.runTrajectories(new Circuit(30).add('h', 0)), /limited to 26 qubits/);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('stabilizer simulator');
test('random Clifford circuits: generators stabilize the dense state, counts match', () => {
  const r = L.rng(31);
  for (let trial = 0; trial < 60; trial++) {
    const n = 1 + Math.floor(r() * 6);
    const c = randomClifford(r, n, 5 + Math.floor(r() * 40));
    ok(ST.canSimulate(c).ok);
    const psi = SV.evolve(c).state;
    const gens = ST.stabilizers(c);
    eq(gens.length, n);
    for (const g of gens) close(SV.expectationPauli(psi, n, g.slice(1)) * (g[0] === '-' ? -1 : 1), 1, 1e-9, `generator ${g} of trial ${trial}`);
    c.clbits = n; c.measureAll();
    const res = ST.run(c, { shots: 3000, seed: trial + 1 });
    const probs = SV.probabilities(psi);
    for (const key of Object.keys(res.counts)) ok(probs[parseInt(key, 2)] > 1e-9, `impossible outcome ${key}`);
    ok(tvDistance(res.counts, probs, n) < 0.1, `TV distance ${tvDistance(res.counts, probs, n)} in trial ${trial}`);
  }
});
test('Bell / GHZ generators and deterministic outcomes', () => {
  deepEq(ST.stabilizers(bell()), ['+XX', '+ZZ']);
  deepEq(ST.stabilizers(new Circuit(1).add('x', 0)), ['-Z']);
  deepEq(ST.stabilizers(new Circuit(1).add('h', 0).add('s', 0)), ['+Y']);
  deepEq(ST.run(new Circuit(3, 3).add('x', 0).add('cx', [0, 2]).measureAll(), { shots: 20 }).counts, { '101': 20 });
  const r = ST.run(bell().measureAll(), { shots: 4000, seed: 2 });
  eq(r.backend, 'stabilizer'); eq(r.sampling, 'single-pass'); eq(r.randomBits, 1);
  deepEq(Object.keys(r.counts).sort(), ['00', '11']); close(r.counts['00'] / 4000, 0.5, 0.04);
  deepEq(r.state.stabilizers, ['+XX', '+ZZ']);
  deepEq(ST.run(bell().measureAll(), { shots: 100, seed: 7 }).counts, ST.run(bell().measureAll(), { shots: 100, seed: 7 }).counts);
  deepEq(ST.run(bell(), { shots: 10 }).counts, {});
});
test('500- and 2000-qubit GHZ: only the two correlated outcomes', () => {
  for (const n of [500, 2000]) {
    const r = ST.run(ghz(n).measureAll(), { shots: 400, seed: n });
    deepEq(Object.keys(r.counts).sort(), ['0'.repeat(n), '1'.repeat(n)]);
    eq(total(r.counts), 400); close(r.counts['0'.repeat(n)] / 400, 0.5, 0.1);
    eq(r.randomBits, 1); eq(r.state, null);
  }
  const gens = ST.stabilizers(ghz(500));
  eq(gens[0], '+' + 'X'.repeat(500)); eq(gens[1], '+' + 'I'.repeat(498) + 'ZZ');
});
test('wide random Clifford circuit: parity checks hold on 300 qubits', () => {
  // 150 Bell pairs between q and q+150, then random single-qubit Paulis: each pair stays perfectly (anti)correlated
  const n = 300, c = new Circuit(n, n), r = L.rng(5), flip = [];
  for (let q = 0; q < 150; q++) { c.add('h', q).add('cx', [q, q + 150]); flip[q] = r() < 0.5; if (flip[q]) c.add('x', q); if (r() < 0.5) c.add('z', q + 150); }
  c.measureAll();
  const res = ST.run(c, { shots: 50, seed: 1 });
  eq(res.randomBits, 150);
  for (const key of Object.keys(res.counts)) for (let q = 0; q < 150; q++) eq(key[n - 1 - q] !== key[n - 1 - (q + 150)], flip[q], `pair ${q}`);
  ok(Object.keys(res.counts).length === 50, '150 random bits never repeat in 50 shots');
});
test('feed-forward: teleportation of Clifford states, reset, per-shot fallback', () => {
  // teleport |−i⟩ = S†H|0⟩ … then undo the preparation on the receiver: outcome must be deterministic
  const c = new Circuit(3, 3).add('h', 0).add('sdg', 0).add('h', 1).add('cx', [1, 2]).add('cx', [0, 1]).add('h', 0);
  c.measure(0, 0).measure(1, 1).add('x', 2, [], { cond: { bits: [1], value: 1 } }).add('z', 2, [], { cond: { bits: [0], value: 1 } });
  c.add('s', 2).add('h', 2).measure(2, 2);
  const r = ST.run(c, { shots: 2000, seed: 3 });
  eq(r.sampling, 'single-pass'); eq(r.dynamic, true);
  for (const key of Object.keys(r.counts)) eq(key[0], '0', 'receiver must read 0');
  eq(Object.keys(r.counts).length, 4); close(r.counts['000'] / 2000, 0.25, 0.04);
  const sv = SV.run(c, { shots: 2000, seed: 3 });
  deepEq(Object.keys(sv.counts).sort(), Object.keys(r.counts).sort());
  // condition on value 0
  const c0 = new Circuit(2, 2).add('h', 0).measure(0, 0).add('x', 1, [], { cond: { bits: [0], value: 0 } }).measure(1, 1);
  deepEq(Object.keys(ST.run(c0, { shots: 500, seed: 1 }).counts).sort(), ['01', '10']);
  // reset
  deepEq(ST.run(new Circuit(2, 2).add('h', 0).add('cx', [0, 1]).reset(0).measure(0, 0).measure(1, 1), { shots: 400, seed: 2 }).counts['11'], undefined);
  deepEq(ST.run(new Circuit(1, 1).add('x', 0).reset(0).measure(0, 0), { shots: 30 }).counts, { '0': 30 });
  // non-Pauli conditional and two-bit condition → per-shot tableau, compared with the dense simulator
  const d = new Circuit(3, 3).add('h', 0).add('h', 1).measure(0, 0).measure(1, 1).add('h', 2, [], { cond: { bits: [0, 1], value: 3 } }).add('x', 2, [], { cond: { bits: [0, 1], value: 1 } }).measure(2, 2);
  const rs = ST.run(d, { shots: 4000, seed: 4 });
  eq(rs.sampling, 'per-shot'); eq(ST.canSimulate(d).sampling, 'per-shot');
  deepEq(Object.keys(rs.counts).sort(), ['000', '010', '011', '101', '111']);
  close(rs.counts['101'] / 4000, 0.25, 0.03); close(rs.counts['111'] / 4000, 0.125, 0.03);
});
test('non-Clifford input throws a typed error naming the operation', () => {
  const c = new Circuit(3).add('h', 0).add('cx', [0, 1]).add('t', 1).add('rz', 2, [0.3]);
  let err = null;
  try { ST.run(c); } catch (e) { err = e; }
  ok(err instanceof ST.NonCliffordError && err instanceof ST.StabilizerError, 'typed error');
  eq(err.opIndex, 2); eq(err.op.gate, 't'); ok(/Operation 2 \(t on qubit \[1\]\)/.test(err.message), err.message);
  const check = ST.canSimulate(c);
  eq(check.ok, false); deepEq(check.firstNonClifford, { index: 2, gate: 't', qubits: [1], params: [] });
  throws(() => ST.stabilizers(new Circuit(3).add('ccx', [0, 1, 2])), /acts on 3 qubits/);
  throws(() => ST.run(new Circuit(1).add('rx', 0, [0.1])), /rx\(0\.1\)/);
  eq(ST.canSimulate(new Circuit(1).add('rx', 0, ['theta'])).ok, false, 'unbound parameter');
  ok(ST.canSimulate(new Circuit(1).add('rx', 0, ['theta']), { theta: Math.PI }).ok);
  // Clifford by matrix even though written with a control or as a custom unitary
  ok(ST.canSimulate(new Circuit(2).add('x', 1, [], { controls: [0] }).add('unitary', [0], [], { matrix: Array.from(GATES.h.u([])) })).ok);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('complex SVD');
function randomMatrix(r, m, n) { const a = new Float64Array(2 * m * n); for (let i = 0; i < a.length; i++) a[i] = 2 * r() - 1; return a; }
function checkSvd(a, m, n, expectRank) {
  const { u, s, vh, k } = M.svd(a, m, n);
  eq(k, Math.min(m, n));
  let worst = 0;
  for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) {
    let re = 0, im = 0;
    for (let c = 0; c < k; c++) {
      const ur = u[2 * (i * k + c)] * s[c], ui = u[2 * (i * k + c) + 1] * s[c], vr = vh[2 * (c * n + j)], vi = vh[2 * (c * n + j) + 1];
      re += ur * vr - ui * vi; im += ur * vi + ui * vr;
    }
    worst = Math.max(worst, Math.abs(re - a[2 * (i * n + j)]), Math.abs(im - a[2 * (i * n + j) + 1]));
  }
  ok(worst < 1e-12, `reconstruction error ${worst} for ${m}×${n}`);
  for (let c = 1; c < k; c++) ok(s[c] <= s[c - 1] + 1e-15, 'singular values sorted');
  const rank = s.filter(v => v > 1e-10 * s[0]).length;
  if (expectRank != null) eq(rank, expectRank, `rank of ${m}×${n}`);
  // orthonormality of the columns of U and rows of Vh that belong to non-zero singular values
  for (let c1 = 0; c1 < rank; c1++) for (let c2 = 0; c2 <= c1; c2++) {
    let ur = 0, ui = 0, vr = 0, vi = 0;
    for (let i = 0; i < m; i++) { ur += u[2 * (i * k + c1)] * u[2 * (i * k + c2)] + u[2 * (i * k + c1) + 1] * u[2 * (i * k + c2) + 1]; ui += u[2 * (i * k + c1)] * u[2 * (i * k + c2) + 1] - u[2 * (i * k + c1) + 1] * u[2 * (i * k + c2)]; }
    for (let j = 0; j < n; j++) { vr += vh[2 * (c1 * n + j)] * vh[2 * (c2 * n + j)] + vh[2 * (c1 * n + j) + 1] * vh[2 * (c2 * n + j) + 1]; vi += vh[2 * (c1 * n + j)] * vh[2 * (c2 * n + j) + 1] - vh[2 * (c1 * n + j) + 1] * vh[2 * (c2 * n + j)]; }
    const want = c1 === c2 ? 1 : 0;
    ok(Math.abs(ur - want) < 1e-10 && Math.abs(ui) < 1e-10 && Math.abs(vr - want) < 1e-10 && Math.abs(vi) < 1e-10, `U/V not orthonormal (${c1},${c2}) for ${m}×${n}`);
  }
  return s;
}
test('reconstructs random tall, wide and square matrices', () => {
  const r = L.rng(41);
  for (const [m, n] of [[1, 1], [2, 2], [5, 3], [3, 5], [8, 8], [16, 4], [4, 16], [20, 20], [1, 6], [6, 1]]) checkSvd(randomMatrix(r, m, n), m, n, Math.min(m, n));
});
test('rank-deficient, zero and degenerate matrices', () => {
  const r = L.rng(43);
  for (const [m, n, rank] of [[6, 6, 2], [8, 4, 1], [4, 9, 3], [10, 10, 5]]) {
    // A = B·C with B m×rank, C rank×n
    const b = randomMatrix(r, m, rank), c = randomMatrix(r, rank, n), a = new Float64Array(2 * m * n);
    for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) for (let k = 0; k < rank; k++) {
      a[2 * (i * n + j)] += b[2 * (i * rank + k)] * c[2 * (k * n + j)] - b[2 * (i * rank + k) + 1] * c[2 * (k * n + j) + 1];
      a[2 * (i * n + j) + 1] += b[2 * (i * rank + k)] * c[2 * (k * n + j) + 1] + b[2 * (i * rank + k) + 1] * c[2 * (k * n + j)];
    }
    checkSvd(a, m, n, rank);
  }
  const zero = M.svd(new Float64Array(2 * 3 * 4), 3, 4);
  deepEq(Array.from(zero.s), [0, 0, 0]);
  const s = checkSvd(L.identity(6), 6, 6, 6);            // fully degenerate
  for (const v of s) close(v, 1, 1e-12);
  const sw = checkSvd(GATES.swap.u([]), 4, 4, 4);
  for (const v of sw) close(v, 1, 1e-12);
  const known = checkSvd(L.cmat(2, [3, 0, 0, [0, -4]]), 2, 2, 2);   // singular values 4, 3
  close(known[0], 4, 1e-12); close(known[1], 3, 1e-12);
  throws(() => M.svd(new Float64Array(5), 2, 2), /expected 8 numbers/);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('matrix-product-state simulator');
test('random circuits with a large bond limit reproduce the dense state', () => {
  const r = L.rng(51);
  for (let trial = 0; trial < 14; trial++) {
    const n = 2 + Math.floor(r() * 6);
    const c = randomCircuit(r, n, 30, { adjacentOnly: trial % 2 === 0 });
    if (n >= 3) c.add('ccx', [n - 1, 0, 1]).add('cswap', [1, 2, 0]);
    if (n >= 4) c.add('mcx', [3, 0, 2, 1]).add('ry', 2, [0.3], { controls: [0, 3] });
    c.phase = 0.7;
    const psi = SV.evolve(c).state;
    const { state } = M.evolve(c, { maxBond: 256, cutoff: 0 });
    eq(state.truncationError, 0);
    ok(maxAbsDiff(M.toStatevector(state), psi) < 1e-10, `amplitudes differ in trial ${trial}`);
    close(SV.stateFidelity(M.toStatevector(state), psi), 1, 1e-10);
    const idx = Math.floor(r() * (1 << n)), key = idx.toString(2).padStart(n, '0'), amp = M.amplitude(state, key);
    close(amp[0], psi[2 * idx], 1e-10); close(amp[1], psi[2 * idx + 1], 1e-10);
    const pauli = Array.from({ length: n }, () => pick(r, ['I', 'X', 'Y', 'Z'])).join('');
    close(M.expectationPauli(state, pauli), SV.expectationPauli(psi, n, pauli), 1e-10);
    close(M.expectationPauli(state, 'I'.repeat(n)), 1, 1e-10, 'norm');
  }
});
test('default settings keep fidelity ≈ 1 and report what was discarded', () => {
  const r = L.rng(53), c = randomCircuit(r, 8, 60, { adjacentOnly: true });
  const res = M.run(c);
  close(SV.stateFidelity(M.toStatevector(res.state), SV.evolve(c).state), 1, 1e-6);
  ok(res.truncationError < 1e-7); ok(res.maxBond <= 16, 'bond dimension cannot exceed 2^(n/2)');
  ok(maxAbsDiff(res.probabilities, SV.probabilities(SV.evolve(c).state)) < 1e-6);
});
test('small maxBond truncates, reports it, and the error tracks the true infidelity', () => {
  const r = L.rng(55), c = randomCircuit(r, 8, 80);
  const psi = SV.evolve(c).state;
  let previous = 0;
  for (const maxBond of [16, 4, 2]) {
    const res = M.run(c, { maxBond, cutoff: 0, shots: 0 });
    const infidelity = 1 - SV.stateFidelity(M.toStatevector(res.state), psi);
    ok(res.maxBond <= maxBond, 'bond cap respected'); eq(res.maxBondLimit, maxBond);
    ok(Math.max(...res.bondDimensions) <= maxBond);
    close(M.expectationPauli(res.state, 'I'.repeat(8)), 1, 1e-9, 'state stays normalised');
    if (maxBond === 16) { eq(res.truncationError, 0); ok(res.exact); ok(infidelity < 1e-10); continue; }
    ok(res.truncationError > 1e-4 && !res.exact, `truncation must be reported at maxBond ${maxBond}`);
    ok(res.notes.some(t => /Approximate result/.test(t)));
    ok(infidelity > 1e-6, 'the truncated state really differs');
    ok(infidelity < 4 * res.truncationError + 1e-9, `infidelity ${infidelity} is not of the order of truncationError ${res.truncationError}`);
    ok(res.truncationError >= previous, 'smaller bond → more discarded weight');
    previous = res.truncationError;
  }
  // cutoff alone also truncates and reports
  const cut = M.run(c, { maxBond: 256, cutoff: 1e-3, shots: 0 });
  ok(cut.truncationError > 0 && cut.truncations > 0);
});
test('GHZ: bond dimension 2, one bit of entropy per cut, correlated samples', () => {
  const res = M.run(ghz(40).measureAll(), { shots: 500, seed: 2 });
  eq(res.backend, 'mps'); eq(res.maxBond, 2); eq(res.truncationError, 0); eq(res.probabilities, null);
  deepEq(res.bondDimensions, new Array(39).fill(2));
  deepEq(Object.keys(res.counts).sort(), ['0'.repeat(40), '1'.repeat(40)]); close(res.counts['0'.repeat(40)] / 500, 0.5, 0.08);
  for (const h of M.entanglementEntropies(res.state)) close(h, 1, 1e-9);
  close(M.amplitude(res.state, '1'.repeat(40))[0], Math.SQRT1_2, 1e-10); close(M.amplitude(res.state, '1'.repeat(39) + '0')[0], 0, 1e-12);
  close(M.expectationPauli(res.state, 'X'.repeat(40)), 1, 1e-9); close(M.expectationPauli(res.state, 'ZZ' + 'I'.repeat(38)), 1, 1e-9);
  close(M.expectation(res.state, { ['Z' + 'I'.repeat(39)]: 2, ['X'.repeat(40)]: 0.5 }), 0.5, 1e-9);
  // long-range gate through the swap network
  const far = M.run(new Circuit(30, 30).add('h', 0).add('cx', [0, 29]).measureAll(), { shots: 200, seed: 1 });
  deepEq(Object.keys(far.counts).sort(), ['0'.repeat(30), '1' + '0'.repeat(28) + '1']);
  deepEq(M.entanglementEntropies(far.state).map(h => Math.round(h * 1e6) / 1e6), new Array(29).fill(1));
});
test('entropies and sampling agree with the dense simulator', () => {
  const r = L.rng(57), n = 5, c = randomCircuit(r, n, 30);
  const psi = SV.evolve(c).state;
  const { state } = M.evolve(c, { cutoff: 0 });
  // cut 0 separates qubit 0 from the rest: compare with the single-qubit entropy
  close(M.entanglementEntropies(state)[0], SV.qubitEntropy(psi, n, 0), 1e-9);
  close(M.entanglementEntropies(state)[n - 2], SV.qubitEntropy(psi, n, n - 1), 1e-9);
  c.clbits = n; c.measureAll();
  const res = M.run(c, { shots: 8000, seed: 5, cutoff: 0 });
  ok(tvDistance(res.counts, SV.probabilities(psi), n) < 0.06, `TV ${tvDistance(res.counts, SV.probabilities(psi), n)}`);
  deepEq(M.run(c, { shots: 100, seed: 5 }).counts, M.run(c, { shots: 100, seed: 5 }).counts);
});
test('dynamic circuits: projective measurement, reset and feed-forward', () => {
  const c = teleport().add('rz', 2, [-0.4]).add('ry', 2, [-1.1]).measure(2, 2);   // undo the preparation on the receiver
  const res = M.run(c, { shots: 300, seed: 3 });
  eq(res.dynamic, true);
  for (const key of Object.keys(res.counts)) eq(key[0], '0', 'receiver must read 0');
  eq(Object.keys(res.counts).length, 4);
  deepEq(M.run(new Circuit(2, 2).add('h', 0).add('cx', [0, 1]).reset(0).measure(0, 0).measure(1, 1), { shots: 200, seed: 1 }).counts['11'], undefined);
  const mid = M.run(new Circuit(2, 3).add('h', 0).add('cx', [0, 1]).measure(0, 0).add('x', 0).measure(0, 1).measure(1, 2), { shots: 300, seed: 2 });
  deepEq(Object.keys(mid.counts).sort(), ['010', '101']);
});
test('error paths', () => {
  throws(() => M.evolve(teleport()), /static circuit/);
  throws(() => M.run(new Circuit(2).add('h', 0), { maxBond: 0 }), /maxBond/);
  throws(() => M.run(new Circuit(2).add('h', 0), { cutoff: 2 }), /cutoff/);
  throws(() => M.run(new Circuit(10).add('mcx', [0, 1, 2, 3, 4, 5, 6, 7, 8])), /at most 8 qubits/);
  const { state } = M.evolve(bell());
  throws(() => M.amplitude(state, '0'), /bit string of 2/);
  throws(() => M.expectationPauli(state, 'ZQ'), /Bad Pauli/);
  throws(() => M.toStatevector(M.zeroMPS(30)), /limited to 24 qubits/);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('sparse simulator');
test('random circuits reproduce the dense state', () => {
  const r = L.rng(61);
  for (let trial = 0; trial < 12; trial++) {
    const n = 1 + Math.floor(r() * 6);
    const c = randomCircuit(r, n, 25);
    if (n >= 3) c.add('ccx', [2, 0, 1]).add('ry', 1, [0.3], { controls: [0, 2] });
    c.phase = -0.4;
    const psi = SV.evolve(c).state;
    const { state } = SP.evolve(c);
    ok(maxAbsDiff(SP.toStatevector(state), psi) < 1e-10, `trial ${trial}`);
    const pauli = Array.from({ length: n }, () => pick(r, ['I', 'X', 'Y', 'Z'])).join('');
    close(SP.expectationPauli(state, pauli), SV.expectationPauli(psi, n, pauli), 1e-10);
  }
});
test('60-qubit GHZ: two amplitudes, correlated counts', () => {
  const n = 60, res = SP.run(ghz(n).measureAll(), { shots: 1000, seed: 3 });
  eq(res.backend, 'sparse'); eq(res.nonZero, 2); eq(res.peakNonZero, 2); eq(SP.nonZeroCount(res.state), 2); eq(res.probabilities, null);
  deepEq(Object.keys(res.counts).sort(), ['0'.repeat(n), '1'.repeat(n)]); close(res.counts['0'.repeat(n)] / 1000, 0.5, 0.06);
  const top = SP.topAmplitudes(res.state, 5);
  eq(top.length, 2); deepEq(top.map(t => t.bitstring), ['0'.repeat(n), '1'.repeat(n)]);
  close(top[0].probability, 0.5, 1e-12); close(top[1].re, Math.SQRT1_2, 1e-12);
  deepEq(SP.amplitude(res.state, '1'.repeat(n)).map(v => Math.round(v * 1e9) / 1e9), [0.707106781, 0]);
  deepEq(SP.amplitude(res.state, '0'.repeat(n - 1) + '1'), [0, 0]);
  close(SP.expectationPauli(res.state, 'X'.repeat(n)), 1, 1e-12); close(SP.expectationPauli(res.state, 'Y' + 'X'.repeat(n - 1)), 0, 1e-12);
  close(SP.expectationPauli(res.state, 'I'.repeat(n - 2) + 'ZZ'), 1, 1e-12);
});
test('basis-state arithmetic on 100 qubits and interference pruning', () => {
  // ripple of CNOT / Toffoli gates on a basis state stays a single amplitude
  const n = 100, c = new Circuit(n, n);
  for (let q = 0; q < n; q += 3) c.add('x', q);
  for (let q = 0; q + 2 < n; q++) c.add('ccx', [q, q + 1, q + 2]);
  c.add('swap', [0, 99]).add('cz', [3, 70]).add('p', 50, [0.3]).measureAll();
  const res = SP.run(c, { shots: 20 });
  eq(res.nonZero, 1); eq(Object.keys(res.counts).length, 1); eq(Object.values(res.counts)[0], 20);
  // classical reference
  const bits = new Array(n).fill(0);
  for (let q = 0; q < n; q += 3) bits[q] = 1;
  for (let q = 0; q + 2 < n; q++) if (bits[q] && bits[q + 1]) bits[q + 2] ^= 1;
  [bits[0], bits[99]] = [bits[99], bits[0]];
  eq(Object.keys(res.counts)[0], bits.slice().reverse().join(''));
  // H·H cancels back to one amplitude
  const hh = SP.evolve(new Circuit(40).add('h', 39).add('h', 39)).state;
  eq(SP.nonZeroCount(hh), 1); ok(hh.prunedWeight < 1e-28); close(SP.amplitude(hh, '0'.repeat(40))[0], 1, 1e-12);
});
test('dynamic circuits and determinism', () => {
  const c = new Circuit(50, 3).add('h', 0).add('cx', [0, 49]).measure(0, 0).add('x', 49, [], { cond: { bits: [0], value: 1 } }).measure(49, 1).reset(0).measure(0, 2);
  const res = SP.run(c, { shots: 400, seed: 5 });
  eq(res.dynamic, true); deepEq(Object.keys(res.counts).sort(), ['000', '001']); close(res.counts['001'] / 400, 0.5, 0.08);
  deepEq(SP.run(c, { shots: 50, seed: 5 }).counts, SP.run(c, { shots: 50, seed: 5 }).counts);
  const tele = teleport().add('rz', 2, [-0.4]).add('ry', 2, [-1.1]).measure(2, 2);
  for (const key of Object.keys(SP.run(tele, { shots: 200, seed: 1 }).counts)) eq(key[0], '0');
});
test('maxAmplitudes guard and error paths', () => {
  const wide = new Circuit(30);
  for (let q = 0; q < 30; q++) wide.add('h', q);
  let err = null;
  try { SP.run(wide, { maxAmplitudes: 1024 }); } catch (e) { err = e; }
  ok(err instanceof SP.SparseError, 'typed error'); ok(/more than maxAmplitudes = 1024|exceeded 1024/.test(err.message) && /statevector|MPS/.test(err.message), err.message);
  ok(/op 1[01] \(h on \[1[01]\]\)/.test(err.message), `names the op: ${err.message}`);
  eq(SP.run(new Circuit(10).add('h', 0).add('h', 1), { maxAmplitudes: 4 }).nonZero, 4, 'exactly at the limit is fine');
  throws(() => SP.evolve(teleport()), /static circuit/);
  throws(() => SP.amplitude(new SP.SparseState(3), '01'), /bit string of 3/);
  throws(() => SP.toStatevector(new SP.SparseState(40)), /limited to 24 qubits/);
  throws(() => SP.expectationPauli(new SP.SparseState(2), 'Z'), /must have 2 characters/);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('planner');
test('BACKENDS descriptors are complete', () => {
  deepEq(P.BACKENDS.map(b => b.id), ['statevector', 'density', 'trajectory', 'stabilizer', 'mps', 'sparse']);
  for (const b of P.BACKENDS) for (const key of ['name', 'exact', 'maxQubits', 'supportsNoise', 'supportsDynamic', 'memory', 'description']) ok(b[key] !== undefined, `${b.id}.${key}`);
});
test('analyze: structure, bounds and Clifford detection', () => {
  const a = P.analyze(ghz(10).measureAll());
  eq(a.qubits, 10); eq(a.clifford, true); eq(a.dynamic, false); eq(a.twoQubitGates, 9); eq(a.maxSpan, 1); eq(a.nearestNeighbourFraction, 1); eq(a.oneDimensional, true);
  eq(a.bondBoundLog2, 1, 'one CX per cut'); eq(a.sparseBoundLog2, 1, 'one Hadamard'); eq(a.interactions.length, 9); eq(a.maxDegree, 2); eq(a.measurements, 10);
  const b = P.analyze(new Circuit(6).add('h', 0).add('t', 0).add('cx', [0, 5]).add('swap', [2, 3]).add('ccx', [0, 1, 2]));
  eq(b.clifford, false); eq(b.firstNonClifford.gate, 't'); eq(b.maxSpan, 5); eq(b.multiQubitGates, 1); eq(b.maxGateQubits, 3);
  deepEq(b.cutBoundsLog2, [1, 2, 3, 1, 1], 'cut 0: cx+ccx capped at 1 qubit; cut 2: cx + swap(2)');
  ok(P.analyze(teleport()).dynamic);
  // the bounds really are upper bounds: compare with the true Schmidt rank / support of random circuits
  const r = L.rng(71);
  for (let trial = 0; trial < 10; trial++) {
    const c = randomCircuit(r, 6, 12);
    const an = P.analyze(c);
    const res = M.run(c, { maxBond: 64, cutoff: 0, shots: 0 });
    res.bondDimensions.forEach((d, cut) => ok(d <= Math.pow(2, an.cutBoundsLog2[cut]) + 1e-9, `bond ${d} exceeds the bound 2^${an.cutBoundsLog2[cut]} at cut ${cut}`));
    ok(SP.evolve(c).state.peak <= Math.pow(2, an.sparseBoundLog2) + 1e-9, 'support exceeds the bound');
  }
});
test('routing decisions', () => {
  const tGate = (n) => { const c = ghz(n); c.add('t', 0); return c.measureAll(); };
  let p = P.plan(ghz(1000).measureAll());
  eq(p.backend, 'stabilizer'); ok(p.exact); eq(p.alternatives.length, 5); ok(!p.alternatives.find(o => o.backend === 'statevector').feasible);
  p = P.plan(ghz(5).measureAll()); eq(p.backend, 'stabilizer');
  p = P.plan(ghz(5).measureAll(), { want: 'state' }); eq(p.backend, 'statevector', 'amplitudes wanted and affordable');
  p = P.plan(tGate(12)); eq(p.backend, 'statevector'); ok(p.exact); eq(p.memoryBytes, 16 * 4096);
  p = P.plan(tGate(12), { memoryLimitBytes: 1024 }); eq(p.backend, 'mps', 'dense state does not fit, GHZ+T has bond dimension 2'); ok(p.exact);
  p = P.plan(tGate(60)); eq(p.backend, 'mps'); ok(p.exact); ok(/bond dimension 2/.test(p.reason));
  // sparse but not low-bond: a GHZ-like fan-out with long-range gates plus a T gate
  const fan = new Circuit(60, 60).add('h', 0);
  for (let rep = 0; rep < 8; rep++) for (let q = 1; q < 60; q++) fan.add('cx', [0, q]);
  fan.add('t', 3).measureAll();
  p = P.plan(fan); eq(p.backend, 'sparse'); ok(p.exact);
  // noise
  p = P.plan(tGate(6), { noise: 'light-depolarizing' }); eq(p.backend, 'density'); ok(p.exact); ok(p.warnings.some(w => /not calibration data/.test(w)));
  p = P.plan(tGate(16), { noise: 'light-depolarizing' }); eq(p.backend, 'trajectory'); eq(p.exact, false); ok(p.warnings.some(w => /statistical/.test(w)));
  p = P.plan(tGate(16), { noise: 'light-depolarizing', want: 'state' }); eq(p.backend, null);
  p = P.plan(ghz(40).measureAll(), { noise: 'light-depolarizing' }); eq(p.backend, null); ok(/No backend can simulate noise on 40 qubits/.test(p.reason));
  p = P.plan(tGate(12), { noise: 'light-depolarizing', memoryLimitBytes: 64 * 1024 * 1024 }); eq(p.backend, 'trajectory', 'ρ of 12 qubits needs 256 MiB');
  // approximate MPS for a deep nearest-neighbour circuit, infeasible for an all-to-all one
  const r = L.rng(73);
  const deep = randomCircuit(r, 40, 1500, { adjacentOnly: true });
  p = P.plan(deep); eq(p.backend, 'mps'); eq(p.exact, false); ok(p.warnings.some(w => /truncate/.test(w))); ok(/Approximate/.test(p.reason));
  const dense = randomCircuit(r, 40, 1500);
  p = P.plan(dense); eq(p.backend, null); eq(p.exact, false);
  ok(/beyond classical simulation/.test(p.reason) && /not Clifford/.test(p.reason), p.reason);
  ok(p.alternatives.every(o => !o.feasible), 'no alternative may claim feasibility');
  // forcing
  p = P.plan(ghz(3).measureAll(), { backend: 'mps' }); eq(p.backend, 'mps'); ok(p.forced);
  p = P.plan(dense, { backend: 'statevector' }); ok(p.warnings.some(w => /not expected to work/.test(w)));
  throws(() => P.plan(ghz(3), { backend: 'gpu' }), /Unknown backend/);
});
test('runAuto runs the chosen backend, attaches the plan, and refuses honestly', () => {
  let res = P.runAuto(ghz(200).measureAll(), { shots: 100, seed: 1 });
  eq(res.backend, 'stabilizer'); eq(res.plan.backend, 'stabilizer'); deepEq(Object.keys(res.counts).sort(), ['0'.repeat(200), '1'.repeat(200)]);
  const c = ghz(3); c.add('t', 0).measureAll();
  res = P.runAuto(c, { shots: 100 }); eq(res.backend, 'statevector');
  res = P.runAuto(c, { shots: 2000, noise: 'light-depolarizing', seed: 2 }); eq(res.backend, 'density'); ok(res.counts['000'] > 800); ok(res.purity < 1);
  res = P.runAuto(c, { shots: 200, backend: 'sparse' }); eq(res.backend, 'sparse'); ok(res.plan.forced);
  res = P.runAuto(c, { shots: 200, backend: 'trajectory', noise: 'superconducting-like' }); eq(res.backend, 'trajectory');
  const wide = ghz(60); wide.add('t', 0).measureAll();
  res = P.runAuto(wide, { shots: 100 }); eq(res.backend, 'mps'); eq(res.truncationError, 0);
  const r = L.rng(75);
  let err = null;
  try { P.runAuto(randomCircuit(r, 40, 1500)); } catch (e) { err = e; }
  ok(err instanceof P.PlanError && err.plan && err.plan.backend === null, 'PlanError with the plan attached');
  throws(() => P.runAuto(c, { backend: 'stabilizer' }), /not a Clifford gate/);
  throws(() => P.runAuto(c, { backend: 'statevector', noise: 'light-depolarizing' }), /cannot model noise/);
  throws(() => P.runAuto(ghz(40).measureAll(), { noise: 'light-depolarizing' }), /No backend can simulate noise/);
});

done();
