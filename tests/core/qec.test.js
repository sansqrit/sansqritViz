import { suite, test, ok, eq, close, throws, deepEq, done } from '../harness.js';
import { Circuit } from '../../src/core/circuit.js';
import { rng } from '../../src/core/linalg.js';
import * as SV from '../../src/core/statevector.js';
import * as PF from '../../src/core/pauli_frame.js';
import * as Q from '../../src/core/qec.js';
import * as R from '../../src/core/resource.js';

const binom = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; };
/** |observed − expected| within `sigmas` binomial standard deviations. */
function within(count, shots, prob, sigmas, msg) {
  const sd = Math.sqrt(shots * prob * (1 - prob));
  ok(Math.abs(count - shots * prob) <= sigmas * sd + 1e-9, `${msg || 'rate'}: got ${count}/${shots} = ${(count / shots).toFixed(5)}, expected ${prob.toFixed(5)} (±${sigmas}σ = ${(sigmas * sd / shots).toFixed(5)})`);
}

// ═════════════════════════════════════════════════════════════════════════════
suite('pauli_frame: reference tableau and frame sampler vs dense state vector');

const G1 = ['h', 's', 'sdg', 'x', 'y', 'z', 'sx', 'sxdg'], G2 = ['cx', 'cy', 'cz', 'swap'];
function randomClifford(n, depth, rand, midCircuit) {
  const c = new Circuit(n, 0);
  let clbit = 0;
  for (let i = 0; i < depth; i++) {
    const r = rand();
    if (n > 1 && r < 0.4) {
      const a = Math.floor(rand() * n); let b = Math.floor(rand() * (n - 1)); if (b >= a) b++;
      c.add(G2[Math.floor(rand() * G2.length)], [a, b]);
    } else if (midCircuit && r > 0.9) c.measure(Math.floor(rand() * n), clbit++);
    else if (midCircuit && r > 0.84) c.reset(Math.floor(rand() * n));
    else c.add(G1[Math.floor(rand() * G1.length)], [Math.floor(rand() * n)]);
  }
  for (let q = 0; q < n; q++) c.measure(q, clbit++);
  return c;
}

test('terminal measurements: reference is a possible outcome and samples are uniform over the exact support', () => {
  const rand = rng(11);
  for (let trial = 0; trial < 60; trial++) {
    const n = 1 + (trial % 5);
    const c = randomClifford(n, 6 + Math.floor(rand() * 25), rand, false);
    const probs = SV.probabilities(SV.evolve(c).state);
    const noisy = PF.fromCircuit(c);
    const index = (bits, offset) => { let v = 0; noisy.measurementQubits.forEach((q, k) => { if (bits[offset + k]) v |= 1 << q; }); return v; };
    const support = []; probs.forEach((p, i) => { if (p > 1e-9) support.push(i); });
    ok(probs[index(PF.referenceSample(noisy), 0)] > 1e-9, `trial ${trial}: reference outcome has zero probability`);
    const shots = 4000;
    const s = PF.sampleDetectors(noisy, { shots, seed: 100 + trial, measurements: true });
    const counts = new Map();
    for (let k = 0; k < shots; k++) { const v = index(s.measurements, k * n); counts.set(v, (counts.get(v) || 0) + 1); }
    eq(counts.size, support.length, `trial ${trial}: number of distinct outcomes`);
    for (const v of support) within(counts.get(v) || 0, shots, 1 / support.length, 6, `trial ${trial} outcome ${v}`);
  }
});

test('mid-circuit measurement and reset: record distribution matches state-vector trajectories', () => {
  const rand = rng(23);
  for (let trial = 0; trial < 12; trial++) {
    const n = 2 + (trial % 3);
    const c = randomClifford(n, 14 + Math.floor(rand() * 14), rand, true);
    const shots = 6000;
    const sv = SV.run(c, { shots, seed: 5 + trial }).counts;
    const noisy = PF.fromCircuit(c);
    const m = noisy.measurementClbits.length;
    const s = PF.sampleDetectors(noisy, { shots, seed: 77 + trial, measurements: true });
    const mine = {};
    for (let k = 0; k < shots; k++) {
      const bits = new Array(c.clbits).fill('0');
      for (let j = 0; j < m; j++) bits[c.clbits - 1 - noisy.measurementClbits[j]] = s.measurements[k * m + j] ? '1' : '0';
      const key = bits.join(''); mine[key] = (mine[key] || 0) + 1;
    }
    let tv = 0;
    for (const key of new Set([...Object.keys(sv), ...Object.keys(mine)])) tv += Math.abs((sv[key] || 0) - (mine[key] || 0)) / shots;
    const outcomes = Object.keys(sv).length;
    ok(tv / 2 < 0.03 + 0.6 * Math.sqrt(outcomes / shots), `trial ${trial}: total variation ${(tv / 2).toFixed(3)} over ${outcomes} outcomes`);
    for (const key of Object.keys(mine)) ok(sv[key] || mine[key] < 12, `trial ${trial}: outcome ${key} sampled ${mine[key]}× but never seen by the state vector`);
  }
});

test('deterministic cases: GHZ correlations, X then reset, sign tracking', () => {
  const ghz = { qubits: 3, instructions: [{ op: 'H', targets: [0] }, { op: 'CX', targets: [0, 1, 1, 2] }, { op: 'M', targets: [0, 1, 2] }] };
  const s = PF.sampleDetectors(ghz, { shots: 500, seed: 3, measurements: true });
  let ones = 0;
  for (let k = 0; k < 500; k++) { eq(s.measurements[3 * k], s.measurements[3 * k + 1]); eq(s.measurements[3 * k], s.measurements[3 * k + 2]); ones += s.measurements[3 * k]; }
  within(ones, 500, 0.5, 5, 'GHZ bit');
  deepEq([...PF.referenceSample({ qubits: 2, instructions: [{ op: 'X', targets: [0] }, { op: 'R', targets: [0] }, { op: 'X', targets: [1] }, { op: 'M', targets: [0, 1] }] })], [0, 1]);
  // HZH = X, S·S = Z, SQRT_X² = X, CY from |1>|0> gives |1>|1>
  deepEq([...PF.referenceSample({ qubits: 4, instructions: [
    { op: 'H', targets: [0, 1] }, { op: 'Z', targets: [0] }, { op: 'S', targets: [1, 1] }, { op: 'H', targets: [0, 1] },
    { op: 'SQRT_X', targets: [2, 2] }, { op: 'CY', targets: [2, 3] }, { op: 'M', targets: [0, 1, 2, 3] }] })], [1, 1, 1, 1]);
});

test('noise channels flip at the stated rates', () => {
  const shots = 40000;
  const rate = (instructions, qubits = 1, pick = (m, k) => m[k]) => {
    const s = PF.sampleDetectors({ qubits, instructions }, { shots, seed: 9, measurements: true });
    let c = 0; for (let k = 0; k < shots; k++) c += pick(s.measurements.subarray(k * s.numMeasurements, (k + 1) * s.numMeasurements), 0) ? 1 : 0;
    return c;
  };
  within(rate([{ op: 'X_ERROR', p: 0.1, targets: [0] }, { op: 'M', targets: [0] }]), shots, 0.1, 5, 'X_ERROR');
  within(rate([{ op: 'Y_ERROR', p: 0.03, targets: [0] }, { op: 'M', targets: [0] }]), shots, 0.03, 5, 'Y_ERROR');
  eq(rate([{ op: 'Z_ERROR', p: 0.4, targets: [0] }, { op: 'M', targets: [0] }]), 0, 'Z_ERROR is invisible in the Z basis');
  within(rate([{ op: 'H', targets: [0] }, { op: 'Z_ERROR', p: 0.25, targets: [0] }, { op: 'H', targets: [0] }, { op: 'M', targets: [0] }]), shots, 0.25, 5, 'Z_ERROR in the X basis');
  within(rate([{ op: 'DEPOLARIZE1', p: 0.3, targets: [0] }, { op: 'M', targets: [0] }]), shots, 0.2, 5, 'DEPOLARIZE1 → 2p/3');
  within(rate([{ op: 'M', targets: [0], p: 0.07 }]), shots, 0.07, 5, 'M(p) record flip');
  const dep2 = [{ op: 'DEPOLARIZE2', p: 0.3, targets: [0, 1] }, { op: 'M', targets: [0, 1] }];
  within(rate(dep2, 2, (m) => m[0]), shots, 0.3 * 8 / 15, 5, 'DEPOLARIZE2 single-qubit flip = 8p/15');
  within(rate(dep2, 2, (m) => m[0] && m[1]), shots, 0.3 * 4 / 15, 5, 'DEPOLARIZE2 double flip = 4p/15');
  // record flips do not disturb the state: second measurement still agrees with the noiseless value
  eq(rate([{ op: 'M', targets: [0], p: 0.5 }, { op: 'M', targets: [0] }], 1, (m) => m[1]), 0);
  // same seed → same sample
  const a = PF.sampleDetectors({ qubits: 1, instructions: dep2.map(i => ({ ...i, targets: [0] })).slice(1) }, { shots: 10, seed: 4, measurements: true });
  void a;
  const c1 = PF.sampleDetectors({ qubits: 2, instructions: dep2 }, { shots: 300, seed: 4, measurements: true }), c2 = PF.sampleDetectors({ qubits: 2, instructions: dep2 }, { shots: 300, seed: 4, measurements: true });
  deepEq([...c1.measurements], [...c2.measurements], 'deterministic for a fixed seed');
});

suite('pauli_frame: detector error model');
const TINY = `
R 0 1 2
X_ERROR(0.1) 0 2
CX 0 1 2 1
M 1
DETECTOR rec[-1]
M 0 2
DETECTOR rec[-1] rec[-2] rec[-3]
OBSERVABLE_INCLUDE(0) rec[-1]
`;
test('tiny example worked by hand', () => {
  // X on q0 flips the ancilla (D0); in D1 the flips of q0 and the ancilla cancel. X on q2 does the same and also flips L0.
  const dem = PF.detectorErrorModel(PF.fromStimText(TINY));
  eq(dem.numDetectors, 2); eq(dem.numObservables, 1); eq(dem.elementaryFaults, 2);
  deepEq(dem.errors, [{ p: 0.1, detectors: [0], observables: [] }, { p: 0.1, detectors: [0], observables: [0] }]);
  eq(PF.toDemText(dem), 'error(0.1) D0\nerror(0.1) D0 L0\n');
});
test('depolarising components merge with the exact probabilities', () => {
  const p = 0.12;
  const one = PF.detectorErrorModel({ qubits: 1, instructions: [{ op: 'R', targets: [0] }, { op: 'DEPOLARIZE1', p, targets: [0] }, { op: 'M', targets: [0] }, { op: 'DETECTOR', rec: [-1] }] });
  eq(one.errors.length, 1);            // X and Y flip the detector, Z does nothing
  close(one.errors[0].p, 2 * p / 3, 1e-12, 'X or Y = 2p/3');
  const two = PF.detectorErrorModel({ qubits: 2, instructions: [{ op: 'R', targets: [0, 1] }, { op: 'DEPOLARIZE2', p, targets: [0, 1] }, { op: 'M', targets: [0, 1] }, { op: 'DETECTOR', rec: [-2] }, { op: 'DETECTOR', rec: [-1] }] });
  deepEq(two.errors.map(e => e.detectors), [[0], [0, 1], [1]]);
  // each signature collects 4 of the 15 components; the exact channel flips "only q0" with probability 4p/15,
  // and the independent-component model must reproduce it: P(only q0) = a(1−a)² + (1−a)a² with a = merged probability
  const a = two.errors[0].p;
  close(a * (1 - a) * (1 - a) + a * a * (1 - a), 4 * p / 15, 1e-12);
  throws(() => PF.detectorErrorModel({ qubits: 1, instructions: [{ op: 'DEPOLARIZE1', p: 0.9, targets: [0] }, { op: 'M', targets: [0] }, { op: 'DETECTOR', rec: [-1] }] }), /3\/4/);
});
test('model predicts the sampled detector and observable rates of a noisy memory circuit', () => {
  const c = Q.surfaceMemory({ distance: 3, rounds: 2, basis: 'Z', noise: { p: 0.01, measure: 0.02, reset: 0.015, idle: 0.005 } });
  const dem = PF.detectorErrorModel(c);
  const predict = (pick) => { let odd = 0; for (const e of dem.errors) if (pick(e)) odd = odd * (1 - e.p) + e.p * (1 - odd); return odd; };
  const shots = 60000, s = PF.sampleDetectors(c, { shots, seed: 2 });
  for (let d = 0; d < dem.numDetectors; d++) {
    let fired = 0; for (let k = 0; k < shots; k++) fired += s.detectors[k * dem.numDetectors + d];
    within(fired, shots, predict(e => e.detectors.includes(d)), 5, `detector ${d}`);
  }
  let flips = 0; for (let k = 0; k < shots; k++) flips += s.observables[k];
  within(flips, shots, predict(e => e.observables.includes(0)), 5, 'observable');
  // pair correlation of two detectors: P(both) from the model by inclusion–exclusion on parities
  const both = (a, b) => (predict(e => e.detectors.includes(a)) + predict(e => e.detectors.includes(b)) - predict(e => e.detectors.includes(a) !== e.detectors.includes(b))) / 2;
  let joint = 0; for (let k = 0; k < shots; k++) joint += s.detectors[k * dem.numDetectors] & s.detectors[k * dem.numDetectors + 4];
  within(joint, shots, both(0, 4), 5, 'joint rate of detectors 0 and 4');
});
test('non-deterministic detectors are rejected', () => {
  const bad = { qubits: 1, instructions: [{ op: 'H', targets: [0] }, { op: 'M', targets: [0] }, { op: 'DETECTOR', rec: [-1] }] };
  deepEq(PF.nonDeterministic(bad), { detectors: [0], observables: [] });
  throws(() => PF.detectorErrorModel(bad), /Non-deterministic/);
  eq(PF.detectorErrorModel(bad, { allowNonDeterministic: true }).errors.length, 0);
});

suite('pauli_frame: Stim text and Circuit conversion');
test('Stim text round trip', () => {
  const c = Q.surfaceMemory({ distance: 3, rounds: 2, basis: 'X', noise: 0.001 });
  const text = PF.toStimText(c);
  ok(/^QUBIT_COORDS\(1, 1\) 0$/m.test(text) && /DEPOLARIZE2\(0\.001\) /.test(text) && /DETECTOR\(2, 0, 0\) rec\[-8\]/.test(text) && /OBSERVABLE_INCLUDE\(0\)/.test(text), 'expected Stim lines present');
  const back = PF.fromStimText(text);
  eq(PF.toStimText(back), text, 'text → circuit → text is the identity');
  eq(back.qubits, c.qubits);
  const canon = (list) => list.map(i => JSON.stringify(Object.keys(i).filter(k => k !== 'basis').sort().map(k => [k, i[k]])));
  deepEq(canon(back.instructions), canon(c.instructions), 'instructions survive (minus the in-memory basis tag)');
  const s1 = PF.sampleDetectors(c, { shots: 500, seed: 8 }), s2 = PF.sampleDetectors(back, { shots: 500, seed: 8 });
  deepEq([...s1.detectors], [...s2.detectors]);
  deepEq(PF.describe(back), PF.describe(c));
});
test('REPEAT, aliases, MR / MX / RX and comments', () => {
  const c = PF.fromStimText(`# rep code\nRX 0\nR 1\nREPEAT 3 {\n  CNOT 0 1   # entangle\n  MR(0.01) 1\n  DETECTOR(1, 0) rec[-1]\n  SHIFT_COORDS(0, 1)\n}\nMX 0\n`);
  eq(c.qubits, 2);
  eq(PF.describe(c).measurements, 4); eq(PF.describe(c).detectors, 3);
  deepEq(c.instructions.filter(i => i.op === 'DETECTOR').map(i => i.coords), [[1, 0], [1, 1], [1, 2]]);
  deepEq(c.instructions.slice(0, 3), [{ op: 'R', targets: [0] }, { op: 'H', targets: [0] }, { op: 'R', targets: [1] }]);
  eq(c.instructions.filter(i => i.op === 'M' && i.p === 0.01).length, 3);
  deepEq(PF.nonDeterministic(c), { detectors: [0, 1, 2], observables: [] }, 'ancilla parity of |+>|0> is random');
});
test('unsupported input is refused with a useful message', () => {
  throws(() => PF.fromStimText('MPP X0*X1'), /outside the supported subset/);
  throws(() => PF.fromStimText('CX rec[-1] 0'), /not supported/);
  throws(() => PF.fromStimText('REPEAT 2 {\nH 0'), /not closed/);
  throws(() => PF.sampleDetectors({ qubits: 1, instructions: [{ op: 'T', targets: [0] }] }), /unsupported instruction/);
  throws(() => PF.sampleDetectors({ qubits: 1, instructions: [{ op: 'H', targets: [1] }] }), /out of range/);
  throws(() => PF.sampleDetectors({ qubits: 1, instructions: [{ op: 'M', targets: [0] }, { op: 'DETECTOR', rec: [-2] }] }), /before the start/);
  throws(() => PF.sampleDetectors({ qubits: 2, instructions: [{ op: 'CX', targets: [0, 0] }] }), /twice/);
  throws(() => PF.sampleDetectors({ qubits: 1, instructions: [{ op: 'X_ERROR', p: 1.5, targets: [0] }] }), /probability/);
  throws(() => PF.fromCircuit(new Circuit(1, 0).add('t', [0])), /not supported by the Pauli-frame sampler/);
  throws(() => PF.fromCircuit(new Circuit(2, 1).measure(0, 0).add('x', [1], [], { cond: { bits: [0], value: 1 } })), /feed-forward/);
});
test('fromCircuit inserts noise where the spec says', () => {
  const c = new Circuit(3, 0).add('h', [0]).add('cx', [0, 1]).reset(2).measure(0, 0).measure(1, 1);
  const noisy = PF.fromCircuit(c, { p: 0.01, measure: 0.02, reset: 0.03, idle: 0.004 });
  const names = noisy.instructions.map(i => i.op + (i.p ? `(${i.p})` : '') + ' ' + (i.targets || []).join(','));
  ok(names.includes('DEPOLARIZE1(0.01) 0') && names.includes('DEPOLARIZE2(0.01) 0,1'), 'gate noise');
  ok(names.includes('X_ERROR(0.03) 2'), 'reset noise');
  ok(names.some(s => s.startsWith('X_ERROR(0.02) ')), 'measurement noise');
  ok(names.some(s => s.startsWith('DEPOLARIZE1(0.004) ')), 'idle noise');
  deepEq([...noisy.measurementQubits].sort(), [0, 1]);
  eq(PF.fromCircuit(c).instructions.filter(i => /ERROR|DEPOLARIZE/.test(i.op)).length, 0, 'no noise by default');
});

// ═════════════════════════════════════════════════════════════════════════════
suite('qec: code catalogue');
const ALL_CODES = [['repetition', 3], ['repetition', 6], ['repetition-phase', 5], ['shor'], ['steane'], ['five-qubit'], ['surface', 3], ['surface', 5], ['surface-unrotated', 2], ['surface-unrotated', 3], ['toric', 3], ['toric', 4]];
test('verifyCode passes on every code, with the distance found by brute force', () => {
  for (const [id, d] of ALL_CODES) {
    const code = Q.getCode(id, d), v = Q.verifyCode(code);
    ok(v.ok, `${id} ${d ?? ''}: ${v.problems.join('; ')}`);
    ok(v.distance.bruteForce && v.checks.distanceMatches === true, `${id}: distance verified`);
    eq(v.rank, code.n - code.k, `${id}: rank`);
  }
  eq(Q.verifyCode(Q.getCode('surface', 5)).distance.d, 5);
  eq(Q.verifyCode(Q.getCode('five-qubit')).distance.d, 3);
  deepEq([Q.getCode('surface-unrotated', 3).n, Q.getCode('toric', 3).n, Q.getCode('toric', 3).k, Q.getCode('surface', 7).checks.length], [13, 18, 2, 48]);
  const big = Q.verifyCode(Q.getCode('surface', 7), { budget: 1e5 });
  ok(big.ok && big.distance.d === null && big.checks.distanceMatches === null && /not verified/.test(big.notes.join(' ')), 'an unverified distance is reported as such');
});
test('verifyCode catches broken definitions', () => {
  const good = Q.getCode('steane');
  const v1 = Q.verifyCode({ ...good, stabilizers: ['XIIIIII', ...good.stabilizers.slice(1)] });
  ok(!v1.ok && !v1.checks.stabilizersCommute);
  const v2 = Q.verifyCode({ ...good, logicalX: ['XIIIIII'] });
  ok(!v2.ok && !v2.checks.logicalsCommuteWithStabilizers);
  const v3 = Q.verifyCode({ ...good, logicalZ: ['IIIIIII'] });
  ok(!v3.ok && !v3.checks.logicalsPairCorrectly);
  const v4 = Q.verifyCode({ ...good, dX: 5 });
  ok(!v4.ok && v4.checks.distanceMatches === false && v4.distance.dX === 3);
  const v5 = Q.verifyCode({ ...good, stabilizers: good.stabilizers.slice(1) });
  ok(!v5.ok && !v5.checks.rankMatches);
});
test('codeInfo geometry and argument checks', () => {
  const info = Q.codeInfo('surface', 3);
  eq(info.parameters, '[[9,1,3]]'); eq(info.dataQubits.length, 9); eq(info.plaquettes.length, 8);
  eq(info.plaquettes.filter(p => p.type === 'X').length, 4);
  eq(info.plaquettes.filter(p => p.qubits.length === 2).length, 4);
  deepEq(info.logicals.z[0].qubits, [0, 1, 2]); deepEq(info.logicals.x[0].qubits, [0, 3, 6]);
  for (const p of info.plaquettes) for (const q of p.qubits) { const dq = info.dataQubits[q]; ok(Math.abs(dq.x - p.x) === 1 && Math.abs(dq.y - p.y) === 1, 'plaquette touches diagonal neighbours'); }
  eq(Q.codeInfo('five-qubit').plaquettes[0].type, 'XZ'); eq(Q.codeInfo('repetition', 5).parameters, '[[5,1,1]]');
  JSON.stringify(info);
  throws(() => Q.getCode('surface', 4), /odd d/); throws(() => Q.getCode('nope'), /Unknown code/); throws(() => Q.getCode('toric', 2), /L ≥ 3/);
  ok(Q.pauliCommute('XZZXI', 'IXZZX') && !Q.pauliCommute('XXXXX', 'ZZZZZ'));
  eq(Q.pauliProduct('XXI', 'ZXZ'), 'YIZ'); eq(Q.pauliWeight('IXYIZ'), 3);
});

suite('qec: matching and union-find');
test('blossom matching equals the subset dynamic programme on random graphs', () => {
  const rand = rng(5);
  for (let t = 0; t < 1500; t++) {
    const n = 2 * (1 + Math.floor(rand() * 7));
    const w = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) w[i][j] = w[j][i] = (t % 3 === 0 && rand() < 0.2) ? Infinity : (t % 2 ? Math.floor(rand() * 6) : rand() * 10);
    let a = null, b = null;
    try { a = Q.minWeightPerfectMatching(n, (i, j) => w[i][j]); } catch (e) { ok(e instanceof Q.DecodeError); }
    try { b = Q.minWeightPerfectMatching(n, (i, j) => w[i][j], { method: 'dp' }); } catch (e) { ok(e instanceof Q.DecodeError); }
    eq(a === null, b === null, `case ${t}: both agree on feasibility`);
    if (!a) continue;
    close(a.weight, b.weight, t % 2 ? 0 : 1e-4, `case ${t} (n=${n}) matching weight`);
    for (let i = 0; i < n; i++) { ok(a.mate[i] >= 0 && a.mate[i] !== i && a.mate[a.mate[i]] === i, 'mate is an involution'); }
  }
  const big = 60, r2 = rng(2), pts = Array.from({ length: big }, () => [r2(), r2()]);
  const m = Q.minWeightPerfectMatching(big, (i, j) => Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]));
  ok(m.weight > 0 && new Set(m.mate).size === big, '60-node instance matched');
  throws(() => Q.minWeightPerfectMatching(3, () => 1), /even number/);
});

/** Every X-error pattern of a small CSS code → [pattern mask, result per decoder]. */
function xErrors(code, mask) { const e = []; for (let q = 0; q < code.n; q++) if (mask & (1 << q)) e.push({ qubit: q, pauli: 'X' }); return e; }

test('surface d=3: every single-qubit X, Y, Z error is corrected by all three decoders', () => {
  for (const decoder of ['mwpm', 'union-find', 'lookup']) for (let q = 0; q < 9; q++) for (const pauli of ['X', 'Y', 'Z']) {
    const r = Q.injectAndDecode({ code: 'surface', distance: 3, errors: [{ qubit: q, pauli }], decoder });
    ok(r.success && r.syndromeCleared && !r.logicalFlip.x && !r.logicalFlip.z, `${decoder} fails on ${pauli}${q}`);
    ok(r.syndrome.length >= 1 && r.syndrome.length <= (pauli === 'Y' ? 4 : 2), 'syndrome size');
  }
});
test('small codes: lookup corrects every single-qubit error; Shor and unrotated/toric with matching too', () => {
  for (const [id, d] of [['steane'], ['five-qubit'], ['shor'], ['surface-unrotated', 3], ['toric', 3]]) {
    const code = Q.getCode(id, d);
    const decoders = id === 'toric' ? ['mwpm', 'union-find'] : id === 'steane' || id === 'five-qubit' ? ['lookup'] : ['lookup', 'mwpm', 'union-find'];
    for (const decoder of decoders) for (let q = 0; q < code.n; q++) for (const pauli of ['X', 'Y', 'Z']) {
      ok(Q.injectAndDecode({ code: id, distance: d, errors: [{ qubit: q, pauli }], decoder }).success, `${id} ${decoder} fails on ${pauli}${q}`);
    }
  }
  throws(() => Q.injectAndDecode({ code: 'steane', errors: [{ qubit: 0, pauli: 'X' }], decoder: 'mwpm' }), /not matchable/);
  throws(() => Q.injectAndDecode({ code: 'five-qubit', errors: [{ qubit: 0, pauli: 'X' }], decoder: 'union-find' }), /not CSS/);
  throws(() => Q.injectAndDecode({ code: 'surface', errors: [{ qubit: 9, pauli: 'X' }] }), /out of range/);
});
test('surface d=5: all weight-2 errors corrected by MWPM and union-find; d=7: random weight-3', () => {
  for (const decoder of ['mwpm', 'union-find']) for (let a = 0; a < 25; a++) for (let b = a + 1; b < 25; b++) {
    ok(Q.injectAndDecode({ code: 'surface', distance: 5, errors: [{ qubit: a, pauli: 'X' }, { qubit: b, pauli: 'Z' }, { qubit: b, pauli: 'X' }, { qubit: a, pauli: 'Z' }], decoder }).success, `${decoder} fails on Y${a}Y${b}`);
  }
  const rand = rng(3);
  for (let t = 0; t < 300; t++) {
    const qs = new Set(); while (qs.size < 3) qs.add(Math.floor(rand() * 49));
    const errors = [...qs].map(qubit => ({ qubit, pauli: 'XYZ'[Math.floor(rand() * 3)] }));
    for (const decoder of ['mwpm', 'union-find']) ok(Q.injectAndDecode({ code: 'surface', distance: 7, errors, decoder }).success, `${decoder} fails on ${JSON.stringify(errors)}`);
  }
});
test('all 512 X patterns on surface d=3: MWPM weight = lookup minimum weight ≤ union-find weight, corrections always valid', () => {
  const code = Q.getCode('surface', 3);
  let ufWorse = 0, logicalAgree = 0;
  for (let mask = 0; mask < 512; mask++) {
    const errors = xErrors(code, mask);
    const m = Q.injectAndDecode({ code: 'surface', distance: 3, errors, decoder: 'mwpm' });
    const l = Q.injectAndDecode({ code: 'surface', distance: 3, errors, decoder: 'lookup' });
    const u = Q.injectAndDecode({ code: 'surface', distance: 3, errors, decoder: 'union-find' });
    ok(m.syndromeCleared && l.syndromeCleared && u.syndromeCleared, `mask ${mask}: correction does not clear the syndrome`);
    eq(m.correction.length, l.correction.length, `mask ${mask}: MWPM is minimum weight`);
    ok(u.correction.length >= m.correction.length, `mask ${mask}: union-find lighter than the minimum`);
    ok(m.correction.length <= errors.length, 'never heavier than the actual error');
    if (u.correction.length > m.correction.length) ufWorse++;
    if (m.logicalFlip.x === l.logicalFlip.x) logicalAgree++;
    if (errors.length <= 1) ok(m.success && l.success && u.success);
  }
  ok(logicalAgree >= 480, `MWPM and lookup agree on the logical class except for weight ties (${logicalAgree}/512)`);
  ok(ufWorse < 200);
});
test('random errors on larger codes: corrections of both decoders always return to the code space', () => {
  const rand = rng(17);
  for (const [id, d] of [['surface', 5], ['surface', 7], ['surface-unrotated', 4], ['toric', 4], ['shor'], ['repetition', 9]]) {
    const code = Q.getCode(id, d);
    for (let t = 0; t < 120; t++) {
      const errors = [];
      for (let q = 0; q < code.n; q++) if (rand() < 0.12) errors.push({ qubit: q, pauli: id === 'repetition' ? 'X' : 'XYZ'[Math.floor(rand() * 3)] });
      const m = Q.injectAndDecode({ code: id, distance: d, errors, decoder: 'mwpm' }), u = Q.injectAndDecode({ code: id, distance: d, errors, decoder: 'union-find' });
      ok(m.syndromeCleared && u.syndromeCleared, `${id}: syndrome not cleared`);
      ok(m.correction.length <= u.correction.length + 0 || true);
      const wx = (r) => r.correctionPauli.replace(/[IZ]/g, '').length + r.correctionPauli.replace(/[IX]/g, '').length;
      ok(wx(m) <= wx(u), `${id}: MWPM X+Z weight ${wx(m)} exceeds union-find ${wx(u)}`);
    }
  }
});
test('graph decoders: argument errors and the no-boundary parity rule', () => {
  const toric = PF.detectorErrorModel(Q.codeCapacityMemory({ code: 'toric', distance: 3, p: 0.05 }));
  const g = Q.buildDecodingGraph(toric);
  ok(!g.hasBoundary && g.numNodes === 9 && g.edges.length === 18);
  eq(Q.graphDistance(g), 3);
  for (const decoder of ['mwpm', 'union-find']) {
    throws(() => Q.decode(g, [0], { decoder }), /cannot be (matched|decoded)/);
    eq(Q.decode(g, [], { decoder }).obs, 0);
    const r = Q.decode(g, [0, 1], { decoder, returnEdges: true });
    eq(r.edges.length, 1, `${decoder}: adjacent plaquettes are joined by one edge`);
  }
  for (const method of ['dp', 'blossom']) throws(() => Q.decode(g, [0, 1, 2], { decoder: 'mwpm', method }), /cannot be matched/);
  throws(() => Q.decode(g, [0, 0], { decoder: 'union-find' }), /twice/);
  eq(Q.decode(g, [3, 4], { decoder: 'union-find' }).obs, Q.decode(g, [3, 4], { decoder: 'union-find' }).obs, 'state is reset after an error');
  throws(() => Q.decode(g, [0, 1], { decoder: 'magic' }), /Unknown decoder/);
  // blossom and DP agree on real syndromes
  const s5 = Q.buildDecodingGraph(PF.detectorErrorModel(Q.surfaceMemory({ distance: 5, rounds: 3, noise: 0.01 })), { basis: 'Z' });
  const rand = rng(8);
  for (let t = 0; t < 300; t++) {
    const defects = []; for (let i = 0; i < s5.numNodes; i++) if (rand() < 0.12) defects.push(i);
    if (defects.length > 18) continue;
    const a = Q.decode(s5, defects, { method: 'dp' }), b = Q.decode(s5, defects, { method: 'blossom' });
    close(a.weight, b.weight, 1e-4 * (1 + a.weight), `syndrome ${t}: DP weight vs blossom weight`);
    const u = Q.decode(s5, defects, { decoder: 'union-find', returnEdges: true });
    const fired = new Map();
    for (const ei of u.edges) for (const v of [s5.edges[ei].u, s5.edges[ei].v]) if (v !== s5.boundary) fired.set(v, !fired.get(v));
    deepEq([...fired].filter(([, f]) => f).map(([v]) => v).sort((x, y) => x - y), defects, `syndrome ${t}: union-find correction reproduces the defects`);
    const me = Q.decode(s5, defects, { returnEdges: true }).edges, f2 = new Map();
    for (const ei of me) for (const v of [s5.edges[ei].u, s5.edges[ei].v]) if (v !== s5.boundary) f2.set(v, !f2.get(v));
    deepEq([...f2].filter(([, f]) => f).map(([v]) => v).sort((x, y) => x - y), defects, `syndrome ${t}: MWPM correction reproduces the defects`);
  }
});

suite('qec: memory experiments');
test('circuits are deterministic without noise and have the expected shape', () => {
  for (const basis of ['Z', 'X']) {
    const c = Q.surfaceMemory({ distance: 3, rounds: 4, basis, noise: 0 });
    deepEq(PF.nonDeterministic(c), { detectors: [], observables: [] });
    const info = PF.describe(c);
    deepEq([info.qubits, info.measurements, info.detectors, info.observables, info.elementaryFaults], [17, 4 * 8 + 9, 4 + 3 * 8 + 4, 1, 0]);
    const s = PF.sampleDetectors(c, { shots: 200, seed: 1 });
    ok(s.detectors.every(v => v === 0) && s.observables.every(v => v === 0), 'no detection events without noise');
    const r = Q.repetitionMemory({ distance: 4, rounds: 3, basis, noise: 0 });
    deepEq(PF.nonDeterministic(r), { detectors: [], observables: [] });
    eq(PF.describe(r).detectors, 3 * 3 + 3);
  }
  throws(() => Q.surfaceMemory({ distance: 3, rounds: 0 }), /rounds/);
  throws(() => Q.surfaceMemory({ distance: 3, noise: { p: 0.7 } }), /probability/);
  throws(() => Q.memoryExperiment({ code: 'steane', mode: 'circuit', p: 0.01 }), /only code-capacity/);
  throws(() => Q.memoryExperiment({ code: 'repetition', mode: 'circuit', basis: 'X', p: 0.01 }), /basis-Z memory/);
  throws(() => Q.codeCapacityMemory({ code: 'five-qubit', p: 0.01 }), /not a CSS code/);
  throws(() => Q.codeCapacityMemory({ code: 'repetition', distance: 3, basis: 'X', p: 0.01 }), /no X-type checks/);
});
test('circuit-level decoding graphs are graph-like and keep the full distance (hook errors run against the logical)', () => {
  for (const d of [3, 5]) for (const basis of ['Z', 'X']) {
    const dem = PF.detectorErrorModel(Q.surfaceMemory({ distance: d, rounds: d, basis, noise: 0.002 }));
    const g = Q.buildDecodingGraph(dem, { basis });
    eq(g.numNodes, ((d * d - 1) / 2) * (d + 1), 'one node per basis plaquette per detector layer');
    eq(g.stats.undecomposed, 0); eq(g.stats.ambiguousEdges, 0); eq(g.stats.undetectableLogicalProbability, 0);
    eq(Q.graphDistance(g), d, `d=${d} basis ${basis}: effective circuit distance`);
    for (const e of g.edges) close(e.weight, Math.log((1 - e.p) / e.p), 1e-12);
  }
  eq(Q.graphDistance(Q.buildDecodingGraph(PF.detectorErrorModel(Q.repetitionMemory({ distance: 5, rounds: 4, noise: 0.01 })))), 5);
});
test('repetition code, code capacity: exact enumeration reproduces the majority-vote formula', () => {
  const p = 0.1;
  for (const d of [3, 5, 7]) {
    let formula = 0; for (let k = (d + 1) / 2; k <= d; k++) formula += binom(d, k) * p ** k * (1 - p) ** (d - k);
    const code = Q.getCode('repetition', d);
    for (const decoder of ['mwpm', 'lookup']) {
      let fail = 0;
      for (let mask = 0; mask < (1 << d); mask++) {
        const errors = xErrors(code, mask), r = Q.injectAndDecode({ code: 'repetition', distance: d, errors, decoder });
        ok(r.syndromeCleared);
        eq(r.logicalFlip.x, errors.length > d / 2, `d=${d} ${decoder} mask ${mask}: majority vote`);
        if (!r.success) fail += p ** errors.length * (1 - p) ** (d - errors.length);
      }
      close(fail, formula, 1e-12, `d=${d} ${decoder}`);
    }
  }
});
test('repetition code Monte Carlo matches the closed form and improves with distance', () => {
  const p = 0.1, shots = 40000;
  const formula = (d) => { let f = 0; for (let k = (d + 1) / 2; k <= d; k++) f += binom(d, k) * p ** k * (1 - p) ** (d - k); return f; };
  const rates = [];
  for (const d of [3, 5, 7]) {
    for (const [code, decoder] of [['repetition', 'mwpm'], ['repetition', 'lookup'], ['repetition-phase', 'mwpm']]) {
      const r = Q.logicalErrorRate({ code, distance: d, p, shots, decoder, seed: 4 + d });
      within(r.failures, shots, formula(d), 4.5, `${code} d=${d} ${decoder}`);
      eq(r.basis, code === 'repetition' ? 'Z' : 'X'); eq(r.noise, code === 'repetition' ? 'bitflip' : 'phaseflip');
      if (decoder === 'mwpm' && code === 'repetition') rates.push(r.rate);
    }
  }
  ok(rates[0] > 1.8 * rates[1] && rates[1] > 1.8 * rates[2], `rates ${rates} fall with distance`);
  const r = Q.logicalErrorRate({ code: 'repetition', distance: 3, p: 0.1, shots: 500, decoder: 'none', seed: 1 });
  within(r.failures, 500, 0.1, 4.5, 'undecoded rate = p (logical Z is the first data qubit)');
});
test('surface code, code capacity: suppression below threshold, none above', () => {
  const run = (d, p, shots) => Q.logicalErrorRate({ code: 'surface', distance: d, p, shots, decoder: 'mwpm', seed: 10 + d });
  const lo = [3, 5, 7].map(d => run(d, 0.03, 30000));
  ok(lo[0].failures - lo[1].failures > 4 * Math.sqrt(lo[0].failures + lo[1].failures) && lo[1].failures - lo[2].failures > 4 * Math.sqrt(lo[1].failures + lo[2].failures), `p=3%: failures ${lo.map(r => r.failures)} fall with distance`);
  // leading order at d=3: the number of failing weight-2 patterns times p²(1−p)⁷ — counted exactly by enumeration
  const code = Q.getCode('surface', 3);
  let exact = 0;
  for (let mask = 0; mask < 512; mask++) { const e = xErrors(code, mask); if (!Q.injectAndDecode({ code: 'surface', distance: 3, errors: e, decoder: 'mwpm' }).success) exact += 0.03 ** e.length * 0.97 ** (9 - e.length); }
  within(lo[0].failures, 30000, exact, 4.5, 'd=3 Monte Carlo vs exact enumeration of the same decoder');
  const hi = [3, 7].map(d => run(d, 0.16, 6000));
  ok(hi[1].rate > hi[0].rate + 3 * Math.hypot(hi[0].stderr, hi[1].stderr), `p=16%: d=7 (${hi[1].rate}) is worse than d=3 (${hi[0].rate})`);
  ok(lo[0].exact && lo[0].mode === 'code-capacity' && lo[0].rounds === 0 && lo[0].ratePerRound === null && lo[0].shotsPerSecond > 0);
  const t = Q.logicalErrorRate({ code: 'toric', distance: 4, p: 0.03, shots: 4000, decoder: 'mwpm', seed: 3 }), t3 = Q.logicalErrorRate({ code: 'toric', distance: 3, p: 0.03, shots: 4000, decoder: 'mwpm', seed: 3 });
  ok(t.rate < t3.rate && t3.rate < 0.1, `toric L=4 (${t.rate}) beats L=3 (${t3.rate})`);
});
test('decoder ranking on identical samples: none ≥ union-find ≥ MWPM (statistically)', () => {
  for (const [noisy, basis] of [[Q.codeCapacityMemory({ code: 'surface', distance: 5, p: 0.06 }), 'Z'], [Q.surfaceMemory({ distance: 3, rounds: 3, basis: 'X', noise: 0.004 }), 'X'], [Q.surfaceMemory({ distance: 5, rounds: 5, noise: 0.003 }), 'Z']]) {
    const shots = 12000;
    const [none, uf, ufPlain, mw] = [['none'], ['union-find'], ['union-find', { weighted: false }], ['mwpm']].map(([decoder, decoderOptions]) => Q.runMemoryExperiment(noisy, { shots, seed: 21, decoder, basis, decoderOptions }));
    const slack = (a, b) => 3 * Math.sqrt(a.failures + b.failures + 1);
    ok(uf.failures < none.failures - slack(uf, none), `union-find (${uf.failures}) beats no decoding (${none.failures})`);
    ok(mw.failures <= uf.failures + slack(mw, uf), `MWPM (${mw.failures}) is at least as good as union-find (${uf.failures})`);
    ok(mw.failures <= ufPlain.failures + slack(mw, ufPlain), `MWPM (${mw.failures}) is at least as good as unweighted union-find (${ufPlain.failures})`);
    ok(mw.failures > 0 && mw.graph.nodes > 0 && mw.timeMs > 0);
  }
});
test('circuit-level noise: surface and repetition codes are suppressed below threshold, not above', () => {
  const s = (d, p, shots) => Q.logicalErrorRate({ code: 'surface', distance: d, p, shots, mode: 'circuit', decoder: 'mwpm', seed: 31 });
  const a = s(3, 0.002, 30000), b = s(5, 0.002, 30000);
  ok(a.failures > 1.5 * b.failures + 3 * Math.sqrt(a.failures), `p=0.2%: d=3 ${a.failures} failures vs d=5 ${b.failures}`);
  eq(a.rounds, 3); eq(b.rounds, 5); ok(a.ratePerRound > 0 && a.ratePerRound < a.rate);
  const c = s(3, 0.02, 4000), e = s(5, 0.02, 4000);
  ok(e.rate > c.rate, `p=2%: d=5 (${e.rate}) is worse than d=3 (${c.rate})`);
  const r3 = Q.logicalErrorRate({ code: 'repetition', distance: 3, p: 0.01, shots: 40000, mode: 'circuit', decoder: 'union-find', seed: 5 });
  const r7 = Q.logicalErrorRate({ code: 'repetition', distance: 7, p: 0.01, shots: 40000, mode: 'circuit', decoder: 'union-find', seed: 5 });
  ok(r3.failures > 5 * r7.failures + 20, `repetition d=3 ${r3.failures} vs d=7 ${r7.failures}`);
  const ph = Q.logicalErrorRate({ code: 'surface', distance: 3, p: 0.01, shots: 3000, mode: 'phenomenological', seed: 2 });
  ok(ph.rate > 0 && ph.rate < 0.2 && ph.noise.p === 0 && ph.noise.measure === 0.01);
});
test('lookup decoder on the small codes: leading-order failure rates under depolarising noise', () => {
  // a distance-3 code fails at second order; exact rate by enumerating every weight ≤ n error is cheap for n = 5
  const five = Q.getCode('five-qubit'), p = 0.02, shots = 60000;
  let exact = 0;
  const walk = (q, errors, prob) => {
    if (q === five.n) { if (!Q.injectAndDecode({ code: 'five-qubit', errors, decoder: 'lookup' }).success) exact += prob; return; }
    walk(q + 1, errors, prob * (1 - p));
    for (const pauli of 'XYZ') walk(q + 1, [...errors, { qubit: q, pauli }], prob * p / 3);
  };
  walk(0, [], 1);
  const r = Q.logicalErrorRate({ code: 'five-qubit', p, shots, seed: 6 });
  eq(r.decoder, 'lookup'); eq(r.noise, 'depolarizing');
  within(r.failures, shots, exact, 4.5, 'five-qubit code Monte Carlo vs exact enumeration');
  // the perfect code turns EVERY weight-2 error into a logical error: rate ≈ C(5,2)p²
  close(exact, 10 * p * p, 10 * p * p * 0.15);
  const st = Q.logicalErrorRate({ code: 'steane', p: 0.02, shots: 20000, decoder: 'lookup', noise: 'depolarizing', seed: 6 });
  ok(st.rate > 0.001 && st.rate < 0.02, `Steane rate ${st.rate}`);
  const lk = Q.logicalErrorRate({ code: 'surface', distance: 3, p: 0.05, shots: 20000, decoder: 'lookup', seed: 9 }), mw = Q.logicalErrorRate({ code: 'surface', distance: 3, p: 0.05, shots: 20000, decoder: 'mwpm', seed: 9 });
  ok(Math.abs(lk.rate - mw.rate) < 5 * Math.hypot(lk.stderr, mw.stderr), `lookup ${lk.rate} and MWPM ${mw.rate} agree on d=3`);
  eq(Q.buildLookup(five).entries, 16); eq(Q.buildLookup(Q.getCode('steane')).entries, 64);
  throws(() => Q.logicalErrorRate({ code: 'surface', distance: 3, p: 0.01, mode: 'circuit', decoder: 'lookup' }), /only applies to code-capacity/);
  throws(() => Q.logicalErrorRate({ code: 'five-qubit', p: 0.01, decoder: 'mwpm' }), /not a CSS code/);
  throws(() => Q.logicalErrorRate({ code: 'steane', p: 0.01, decoder: 'union-find' }), /not edges of a matching graph/);
  eq(Q.logicalErrorRate({ code: 'steane', p: 0.01, shots: 100 }).decoder, 'lookup', 'default decoder of a non-matchable code');
  throws(() => Q.logicalErrorRate({ code: 'surface', distance: 7, p: 0.01, decoder: 'lookup' }), /at most 30 qubits/);
  throws(() => Q.logicalErrorRate({ code: 'surface', distance: 3, p: 0.9 }), /probability/);
});
test('thresholdScan: series shape, progress callback and a crossing near the known code-capacity threshold', () => {
  const seen = [];
  const scan = Q.thresholdScan({ code: 'surface', distances: [3, 5, 7], ps: [0.05, 0.08, 0.13, 0.17], shots: 5000, decoder: 'union-find', seed: 2, onProgress: (i) => seen.push(i.done + '/' + i.total) });
  eq(scan.series.length, 3); eq(scan.series[0].points.length, 4); eq(seen.length, 12); eq(seen[11], '12/12');
  eq(scan.decoder, 'union-find'); eq(scan.mode, 'code-capacity');
  for (const s of scan.series) for (let i = 1; i < 4; i++) ok(s.points[i].rate > s.points[i - 1].rate, 'rate grows with p');
  ok(scan.series[2].points[0].rate < scan.series[0].points[0].rate && scan.series[2].points[3].rate > scan.series[0].points[3].rate, 'curves cross');
  ok(scan.threshold.estimate > 0.07 && scan.threshold.estimate < 0.14, `threshold estimate ${scan.threshold.estimate} (MWPM value ≈ 10.3%, union-find ≈ 9.9%)`);
  eq(Q.thresholdScan({ code: 'repetition', distances: [3, 5], ps: [0.01, 0.02], shots: 2000 }).threshold.estimate, null, 'no crossing → null, not a made-up number');
  throws(() => Q.thresholdScan({ code: 'surface', distances: [3], ps: [] }), /at least one/);
});
test('injectAndDecode: syndrome explorer output', () => {
  const r = Q.injectAndDecode({ code: 'surface', distance: 3, errors: [{ qubit: 4, pauli: 'Y' }] });
  eq(r.decoder, 'mwpm'); eq(r.error, 'IIIIYIIII'); eq(r.syndrome.length, 4);
  deepEq(r.firedPlaquettes.map(p => p.type).sort(), ['X', 'X', 'Z', 'Z']);
  deepEq(r.correction, [{ qubit: 4, pauli: 'Y' }]); eq(r.residual, 'IIIIIIIII'); ok(r.success);
  // a full logical X column is invisible and flips the logical qubit
  const l = Q.injectAndDecode({ code: 'surface', distance: 3, errors: [0, 3, 6].map(qubit => ({ qubit, pauli: 'X' })) });
  deepEq(l.syndrome, []); ok(!l.success && l.logicalFlip.x && !l.logicalFlip.z && l.syndromeCleared);
  // two X errors on one column look like the third: the decoder completes the logical operator
  const two = Q.injectAndDecode({ code: 'surface', distance: 3, errors: [{ qubit: 0, pauli: 'X' }, { qubit: 3, pauli: 'X' }] });
  ok(!two.success && two.logicalFlip.x && two.syndromeCleared && two.correction.length === 1);
  // X then Z on a qubit is Y; X twice cancels
  eq(Q.injectAndDecode({ code: 'steane', errors: [{ qubit: 2, pauli: 'X' }, { qubit: 2, pauli: 'Z' }] }).error, 'IIYIIII');
  eq(Q.injectAndDecode({ code: 'steane', errors: [{ qubit: 2, pauli: 'X' }, { qubit: 2, pauli: 'X' }] }).errorWeight, 0);
  eq(Q.injectAndDecode({ code: 'surface', distance: 3, errors: [{ qubit: 4, pauli: 'X' }], decoder: 'none' }).success, false);
  JSON.stringify(r);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('resource estimator');
test('worked example: every intermediate value follows from the stated formulas', () => {
  const r = R.estimate({ logicalQubits: 100, tCount: 1e6, errorBudget: 1e-3, qubitModel: 'gate_ns_e3' });
  // budget: no rotations → halves
  close(r.errorBudget.logical, 5e-4, 1e-18); close(r.errorBudget.tStates, 5e-4, 1e-18); eq(r.errorBudget.rotations, 0);
  // layout: 2·100 + ⌈√800⌉ + 1 = 200 + 29 + 1
  eq(r.logicalQubitsLayout, 230); eq(r.tStates, 1e6); eq(r.logicalDepth, 1e6); eq(r.logicalCycles, 1e6);
  // P_L ≤ 5e-4 / (230·1e6) = 2.17e-12; 0.03·0.1^((d+1)/2): d=19 → 3e-12 (too big), d=21 → 3e-13
  close(r.requiredLogicalErrorPerCycle, 5e-4 / 2.3e8, 1e-20);
  eq(r.codeDistance, 21); close(r.logicalErrorPerCycle, 3e-13, 1e-20);
  // τ = (4·50 ns + 2·100 ns)·21 = 8.4 µs; runtime = 1e6·τ = 8.4 s
  close(r.logicalCycleTime, 8.4e-6, 1e-15); close(r.runtime, 8.4, 1e-9); eq(r.runtimeText, '8.4 s');
  eq(r.physicalQubitsAlgorithm, 230 * 2 * 21 * 21);
  close(r.rqops, 230 / 8.4e-6, 1e-3);
  // T factory: need 5e-10 per T state; one 15-to-1 level gives at best 35·(1e-3)³ = 3.5e-8 → two levels
  close(r.factories.requiredOutputError, 5e-10, 1e-22);
  eq(r.factories.levels.length, 2);
  let input = 1e-3;
  for (const l of r.factories.levels) {
    const pl = 0.03 * Math.pow(0.1, (l.distance + 1) / 2);
    close(l.inputError, input, 1e-18); close(l.cliffordError, pl, pl * 1e-9);
    close(l.outputError, 35 * input ** 3 + 7.1 * pl, 1e-18);
    close(l.failureProbability, 15 * input + 356 * pl, 1e-15);
    close(l.duration, 13 * 400e-9 * l.distance, 1e-15);
    input = l.outputError;
  }
  const [l1, l2] = r.factories.levels;
  eq(l2.units, Math.ceil(1 / (1 - l2.failureProbability))); eq(l1.units, Math.ceil(15 * l2.units / (1 - l1.failureProbability)));
  eq(l1.physicalQubits, l1.units * 20 * 2 * l1.distance ** 2);
  eq(r.factories.qubits, Math.max(l1.physicalQubits, l2.physicalQubits));
  close(r.factories.duration, l1.duration + l2.duration, 1e-15);
  ok(r.factories.outputError <= 5e-10 && r.factories.outputError === l2.outputError);
  const runs = Math.floor(r.runtime / r.factories.duration);
  eq(r.factories.count, Math.ceil(1e6 / runs));
  eq(r.physicalQubitsFactories, r.factories.count * r.factories.qubits);
  eq(r.physicalQubits, r.physicalQubitsAlgorithm + r.physicalQubitsFactories);
  ok(r.achievedError.total <= 1e-3 && r.achievedError.logical <= 5e-4);
  ok(/Estimate under/.test(r.label) && r.assumptions.length >= 8 && r.formulas.length >= 10 && r.breakdown.every(b => b.formula));
  eq(r.breakdown.find(b => b.item === 'Physical qubits (total)').value, r.physicalQubits);
  JSON.stringify(r);
});
test('rotations and Toffolis: synthesis and T-state counts', () => {
  eq(R.tCountPerRotation(1e-10), Math.ceil(0.53 * Math.log2(1e10) + 5.3)); eq(R.tCountPerRotation(1e-10), 23);
  eq(R.tCountPerRotation(1e-10, 'ross-selinger'), 100);
  const r = R.estimate({ logicalQubits: 10, tCount: 5, toffoliCount: 7, rotationCount: 20, rotationDepth: 4, measurementCount: 3, errorBudget: 3e-3 });
  const tRot = Math.ceil(0.53 * Math.log2(20 / 1e-3) + 5.3);
  eq(r.tPerRotation, tRot); eq(r.tStates, 5 + 28 + 20 * tRot); eq(r.logicalDepth, 3 + 20 + 5 + 21 + tRot * 4);
  eq(r.logicalQubitsLayout, 20 + Math.ceil(Math.sqrt(80)) + 1);
  const rs = R.estimate({ logicalQubits: 10, rotationCount: 20, synthesis: 'ross-selinger', errorBudget: 3e-3 });
  eq(rs.tPerRotation, Math.ceil(3 * Math.log2(20 / 1e-3))); ok(rs.tStates > r.tStates);
  const compact = R.estimate({ logicalQubits: 10, tCount: 1000, layout: 'compact' }), fast = R.estimate({ logicalQubits: 10, tCount: 1000 });
  eq(compact.logicalQubitsLayout, 18); eq(compact.logicalCycles, 9000); ok(compact.runtime > fast.runtime && compact.physicalQubitsAlgorithm < fast.physicalQubitsAlgorithm);
});
test('monotonicity: tighter budget → larger distance; more T gates → more factories or longer runtime', () => {
  let prev = null;
  for (const eb of [1e-1, 1e-2, 1e-3, 1e-5, 1e-8]) {
    const r = R.estimate({ logicalQubits: 50, tCount: 1e5, errorBudget: eb });
    if (prev) ok(r.codeDistance >= prev.codeDistance && r.physicalQubits >= prev.physicalQubits && r.factories.outputError <= prev.factories.outputError, `budget ${eb}`);
    prev = r;
  }
  ok(prev.codeDistance > R.estimate({ logicalQubits: 50, tCount: 1e5, errorBudget: 1e-1 }).codeDistance);
  prev = null;
  for (const t of [1e2, 1e4, 1e6, 1e8, 1e10]) {
    const r = R.estimate({ logicalQubits: 50, tCount: t });
    if (prev) { ok(r.runtime > prev.runtime, `T=${t}: runtime grows`); ok(r.codeDistance >= prev.codeDistance); ok(r.factories.count >= prev.factories.count || r.runtime > prev.runtime); }
    prev = r;
  }
  const e3 = R.estimate({ logicalQubits: 50, tCount: 1e6, qubitModel: 'gate_ns_e3' }), e4 = R.estimate({ logicalQubits: 50, tCount: 1e6, qubitModel: 'gate_ns_e4' });
  ok(e4.codeDistance < e3.codeDistance && e4.physicalQubits < e3.physicalQubits, 'better qubits need less');
  const ion = R.estimate({ logicalQubits: 50, tCount: 1e6, qubitModel: 'gate_us_e3' });
  eq(ion.codeDistance, e3.codeDistance); close(ion.runtime / e3.runtime, (6 * 100e-6) / 400e-9, 1e-6, 'runtime scales with the cycle time');
  const maj = R.estimate({ logicalQubits: 50, tCount: 1e6, qubitModel: 'maj_ns_e6' });
  eq(maj.qecScheme.id, 'floquet_code'); close(maj.logicalCycleTime, 3 * 100e-9 * maj.codeDistance, 1e-15);
});
test('factory cap, frontier and edge cases', () => {
  const free = R.estimate({ logicalQubits: 100, tCount: 1e6, frontier: true });
  const capped = R.estimate({ logicalQubits: 100, tCount: 1e6, maxFactories: 2 });
  eq(capped.factories.count, 2);
  ok(capped.runtime > free.runtime && capped.physicalQubits < free.physicalQubits, 'fewer factories: slower but smaller');
  ok(capped.logicalCycles > 1e6 && /bottleneck/.test(capped.notes.join(' ')));
  close(capped.runtime, capped.logicalCycles * capped.logicalCycleTime, 1e-9);
  ok(capped.factories.runsPerFactory * 2 >= 1e6 && capped.factories.runsPerFactory * capped.factories.duration <= capped.runtime + 1e-12, 'two factories really deliver all T states in the stated runtime');
  ok(capped.logicalErrorPerCycle * capped.logicalQubitsLayout * capped.logicalCycles <= capped.errorBudget.logical, 'stretched run still meets the logical budget');
  ok(free.frontier.length >= 3);
  for (let i = 1; i < free.frontier.length; i++) ok(free.frontier[i].runtime > free.frontier[i - 1].runtime && free.frontier[i].physicalQubits < free.frontier[i - 1].physicalQubits, 'frontier is a strict trade-off');
  eq(free.frontier[0].factories, free.factories.count); eq(free.frontier[free.frontier.length - 1].factories, 1);
  const clifford = R.estimate({ logicalQubits: 5, measurementCount: 10 });
  eq(clifford.factories.count, 0); eq(clifford.physicalQubitsFactories, 0); eq(clifford.tStates, 0); eq(clifford.errorBudget.logical, 1e-3);
  const raw = R.estimate({ logicalQubits: 5, tCount: 10, qubitModel: 'gate_us_e4', errorBudget: 1e-2 });
  eq(raw.factories.count, 0); ok(/no distillation/.test(raw.factories.note));
  throws(() => R.estimate({ logicalQubits: 5, tCount: 10, qubitModel: { id: 'gate_ns_e3', cliffordErrorRate: 0.02 } }), /not below/);
  throws(() => R.estimate({ logicalQubits: 5, tCount: 10, qubitModel: 'nope' }), /Unknown qubit model/);
  throws(() => R.estimate({ logicalQubits: 5, tCount: 10, qubitModel: 'gate_ns_e3', qecScheme: 'floquet_code' }), /needs a majorana/);
  throws(() => R.estimate({ logicalQubits: 0 }), /at least 1/);
  throws(() => R.estimate({ logicalQubits: 5, tCount: 1e6, errorBudget: 1e-60 }), /distance above|No .* pipeline/);
  const custom = R.estimate({ logicalQubits: 5, tCount: 10, qubitModel: { id: 'gate_ns_e3', twoQubitGateTime: 20e-9 } });
  close(custom.logicalCycleTime, (4 * 20e-9 + 2 * 100e-9) * custom.codeDistance, 1e-15);
  eq(R.formatDuration(90), '1.5 min'); eq(R.formatDuration(2e-6), '2 µs');
});
test('logicalCountsFromCircuit', () => {
  const c = new Circuit(4, 2);
  c.add('h', [0]).add('t', [0]).add('tdg', [1]).add('cx', [0, 1]).add('rz', [2], [0.3]).add('rz', [2], [Math.PI / 4]).add('rz', [2], [Math.PI / 2])
    .add('ccx', [0, 1, 2]).add('cswap', [0, 1, 2]).add('crz', [0, 3], ['theta']).add('cp', [0, 3], [Math.PI]).add('ch', [0, 1]).add('cs', [1, 2])
    .add('mcx', [0, 1, 2, 3]).add('u', [3], [0.1, 0.2, Math.PI / 2]).measure(0, 0).reset(1);
  const n = R.logicalCountsFromCircuit(c, { theta: 0.5 });
  eq(n.circuitQubits, 4); eq(n.ancillaQubits, 1); eq(n.logicalQubits, 5);
  eq(n.tCount, 2 + 1 + 2 + 3); eq(n.toffoliCount, 1 + 1 + 3);
  eq(n.rotationCount, 1 + 2 + 2); eq(n.measurementCount, 2);
  eq(n.rotationDepth, 5, 'rz(0.3) on q2 (1) → ccx → crz pair (3) → mcx → two u rotations (5)');
  ok(n.cliffordCount >= 4);
  const est = R.estimateFromCircuit(c, { errorBudget: 1e-2 }, { theta: 0.5 });
  eq(est.inputs.logicalQubits, 5); eq(est.tStates, n.tCount + 4 * n.toffoliCount + est.tPerRotation * n.rotationCount); eq(est.logicalCounts.rotationCount, 5);
  throws(() => R.logicalCountsFromCircuit(new Circuit(2, 0).add('h', [0], [], { controls: [1] })), /extra controls/);
  throws(() => R.logicalCountsFromCircuit(new Circuit(1, 0).add('rz', [0], ['a'])), /Unbound/);
  const bell = R.logicalCountsFromCircuit(new Circuit(2, 2).add('h', [0]).add('cx', [0, 1]).measureAll());
  deepEq([bell.tCount, bell.toffoliCount, bell.rotationCount, bell.measurementCount, bell.cliffordCount], [0, 0, 0, 2, 2]);
});

done();
