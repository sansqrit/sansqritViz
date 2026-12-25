import { suite, test, ok, eq, close, throws, deepEq, done } from '../harness.js';
import { Circuit, bitstring } from '../../src/core/circuit.js';
import * as L from '../../src/core/linalg.js';
import * as SV from '../../src/core/statevector.js';
import * as A from '../../src/core/algorithms.js';
import * as V from '../../src/core/variational.js';
import * as M from '../../src/core/mitigation.js';

const PI = Math.PI;
const runTemplate = (id, params, shots = 256) => {
  const circuit = A.buildAlgorithm(id, params);
  Circuit.from(circuit).validate();
  const result = SV.run(circuit, { shots, seed: 7, params: circuit.meta.bindings || {} });
  return { circuit, result, check: A.checkAlgorithm(id, params, result) };
};
const marginal = (probs, qubits) => {
  const out = new Float64Array(1 << qubits.length);
  for (let i = 0; i < probs.length; i++) { let v = 0; qubits.forEach((q, b) => { if (i & (1 << q)) v |= 1 << b; }); out[v] += probs[i]; }
  return out;
};
const argmax = (a) => a.reduce((best, x, i) => (x > a[best] ? i : best), 0);
const range = (n, from = 0) => Array.from({ length: n }, (_, i) => from + i);
const dist = (a, b) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0));

// ═════════════════════════════════════════════════════════════════════════════
suite('algorithm catalogue');

/** At least one non-default parameter set per template (several where the template branches). */
const VARIANTS = {
  hhl_2x2: [{}],
  iterative_qpe: [{ phase: 0.2, bits: 6 }, { phase: 0.8125, bits: 4 }],
  amplitude_estimation: [{ a: 0.5, counting: 4 }, { a: 0.07, counting: 7 }],
  quantum_walk: [{ n: 4, steps: 7 }, { n: 2, steps: 3 }],
  qsp: [{ x: -0.3, degree: 8 }, { x: 0.95, degree: 21 }],
  block_encoding: [{ w: 0.2, angle: -2 }, { w: 1, angle: 0.3 }],
  bell: [{ state: 'phi-' }, { state: 'psi+' }, { state: 'psi-' }],
  superposition: [{ n: 6 }],
  qrng: [{ n: 7 }],
  ghz: [{ n: 6 }],
  w_state: [{ n: 2 }, { n: 7 }],
  chsh: [{ setting: 'ab' }, { setting: "ab'" }, { setting: "a'b" }, { setting: "a'b'" }],
  deutsch_jozsa: [{ oracle: 'constant-0' }, { oracle: 'constant-1' }, { n: 5, oracle: 'balanced', mask: '10010' }],
  bernstein_vazirani: [{ secret: '110101' }, { secret: '0' }],
  simon: [{ secret: '1011' }, { secret: '000' }, { secret: '01' }],
  grover: [{ n: 4, marked: '1010' }, { n: 4, marked: '0001,1110,0110', iterations: 1 }, { n: 2, marked: '11' }, { n: 5, marked: '10101', iterations: 2 }],
  amplitude_amplification: [{ n: 4, angle: 0.9, marked: '1111,0111' }, { n: 2, angle: 0.4, marked: '11', iterations: 3 }],
  quantum_counting: [{ n: 2, counting: 3, marked: '10' }, { n: 3, counting: 5, marked: '000,111,010,101' }, { n: 3, counting: 4, marked: '110' }],
  hidden_shift: [{ shift: '01' }, { shift: '110100' }],
  qft: [{ n: 3, input: 6, swaps: false }, { n: 5, input: 19, approximation: 2 }, { n: 4, input: 9, swaps: false, approximation: 1 }],
  iqft: [{ n: 3, input: 3 }, { n: 5, input: 21, approximation: 2, swaps: false }],
  qpe: [{ phase: 0.2, counting: 5 }, { phase: 0.9375, counting: 4 }, { phase: 1 / 3, counting: 7 }],
  cuccaro_adder: [{ n: 2, a: 3, b: 3, carryIn: true }, { n: 4, a: 9, b: 15 }],
  draper_adder: [{ n: 2, a: 3, b: 3 }, { n: 4, a: 9, b: 15 }],
  modmul_15: [{ a: 13, x: 11 }, { a: 4, x: 14 }],
  shor_15: [{ a: 2, counting: 5 }, { a: 11, counting: 3 }, { a: 13, counting: 6 }],
  teleportation: [{ theta: 2.3, phi: -1.1, verify: false }, { theta: 0.3, phi: 2.9 }],
  superdense_coding: [{ message: '00' }, { message: '01' }, { message: '11' }],
  entanglement_swapping: [{ verify: false }],
  bb84: [{ rounds: 9, seed: 123 }, { rounds: 6, seed: 5, eavesdropper: true }],
  swap_test: [{ theta1: 0.5, phi1: 1, theta2: 0.5, phi2: 1 }, { theta1: 0, phi1: 0, theta2: PI, phi2: 0 }],
  hadamard_test: [{ part: 'imag' }, { alpha: 2.2, lambda: -1.9, part: 'imag' }, { alpha: 0.4, lambda: 2.5 }],
  hardware_efficient_ansatz: [{ n: 3, layers: 3, entanglement: 'full', rotations: 'ry', entangler: 'cz', seed: 9 }, { n: 5, layers: 1, entanglement: 'circular', rotations: 'rx-rz' }],
  real_amplitudes: [{ n: 4, layers: 3, entanglement: 'circular', seed: 4 }],
  qaoa_maxcut: [{ graph: 'triangle', layers: 2 }, { graph: 'custom', edges: '0-1:0.5, 1-2:2, 2-3, 3-0:1.5, 0-2', layers: 2 }, { graph: 'star', n: 5 }],
  ucc_h2: [{}],
  ising_trotter: [{ n: 3, J: 0.7, h: 1.3, time: 1.5, steps: 6, order: 2, periodic: true }, { n: 5, steps: 12 }],
  heisenberg_xxz: [{ n: 5, J: 0.8, delta: 1.4, time: 1.1, steps: 8, order: 2, initial: 'domain-wall' }, { n: 2, steps: 1 }],
  repetition_code: [{ error: 'none' }, { error: 'x0', theta: 2 }, { error: 'x2', verify: false }, { error: 'x1', verify: false }],
  steane_encoder: [{ state: '1' }, { state: '+', error: 'Z', errorQubit: 2 }, { state: '-', error: 'Y', errorQubit: 6 }, { state: '0', error: 'X', errorQubit: 0 }],
  quantum_volume: [{ n: 5, seed: 3 }, { n: 3, depth: 6, seed: 11 }],
  random_clifford: [{ n: 6, depth: 9, seed: 21 }],
  mirror_circuit: [{ n: 5, depth: 7, seed: 2 }],
};

test('catalogue is well formed and every template has non-default variants', () => {
  const ids = A.ALGORITHMS.map(a => a.id);
  eq(new Set(ids).size, ids.length, 'duplicate ids');
  for (const a of A.ALGORITHMS) {
    ok(A.CATEGORIES.includes(a.category), `${a.id}: category`);
    ok(a.summary.length > 10 && a.description.length > 60, `${a.id}: texts`);
    ok(typeof a.build === 'function' && typeof a.check === 'function', `${a.id}: build/check`);
    for (const p of a.params) ok(['int', 'float', 'bits', 'select', 'bool', 'text'].includes(p.type) && p.default !== undefined && p.label, `${a.id}.${p.name}`);
    ok(VARIANTS[a.id] && VARIANTS[a.id].length, `no variants listed for ${a.id}`);
  }
  deepEq(Object.keys(VARIANTS).filter(id => !ids.includes(id)), []);
  eq(A.listAlgorithms().length, ids.length);
  ok(JSON.stringify(A.listAlgorithms()).length > 1000, 'listAlgorithms is serialisable');
  for (const cat of A.CATEGORIES) ok(A.ALGORITHMS.some(a => a.category === cat), `empty category ${cat}`);
});
for (const a of A.ALGORITHMS) {
  test(`${a.id}: default and variants build, validate and pass their check`, () => {
    for (const params of [undefined, ...(VARIANTS[a.id] || [])]) {
      const { circuit, result, check } = runTemplate(a.id, params);
      ok(circuit.meta.description && circuit.meta.expected, 'meta.description / meta.expected');
      ok(JSON.parse(JSON.stringify(circuit)).ops.length === circuit.ops.length, 'JSON round trip');
      ok(result.qubits === circuit.qubits);
      ok(check.ok, `${JSON.stringify(params || {})}: ${check.message}`);
      ok(check.message.length > 10);
    }
  });
}
test('checks are real: a tampered result or wrong claim fails', () => {
  const bell = SV.run(A.buildAlgorithm('bell', { state: 'phi+' }));
  ok(!A.checkAlgorithm('bell', { state: 'phi-' }, bell).ok);
  ok(!A.checkAlgorithm('bell', { state: 'psi+' }, bell).ok);
  const bv = SV.run(A.buildAlgorithm('bernstein_vazirani', { secret: '1011' }));
  ok(!A.checkAlgorithm('bernstein_vazirani', { secret: '1001' }, bv).ok);
  const g = SV.run(A.buildAlgorithm('grover', { n: 3, marked: '101', iterations: 1 }));
  ok(!A.checkAlgorithm('grover', { n: 3, marked: '101', iterations: 2 }, g).ok);
  const add = SV.run(A.buildAlgorithm('cuccaro_adder', { a: 1, b: 2 }));
  ok(!A.checkAlgorithm('cuccaro_adder', { a: 1, b: 3 }, add).ok);
  const tr = SV.run(A.buildAlgorithm('ising_trotter', { steps: 1, time: 2 }));
  ok(!A.checkAlgorithm('ising_trotter', { steps: 200, time: 2 }, tr).ok, 'a 1-step state cannot satisfy the 200-step bound');
  const st = SV.run(A.buildAlgorithm('steane_encoder', { error: 'X', errorQubit: 3 }));
  ok(!A.checkAlgorithm('steane_encoder', { error: 'X', errorQubit: 5 }, st).ok);
  const q = A.buildAlgorithm('qaoa_maxcut', {});
  const qr = SV.run(q, { params: q.meta.bindings });
  ok(!A.checkAlgorithm('qaoa_maxcut', {}, qr, { 'γ[0]': 0.1, 'β[0]': 0.2 }).ok);
});
test('parameter validation gives clear errors', () => {
  throws(() => A.buildAlgorithm('nope'), /Unknown algorithm/);
  throws(() => A.buildAlgorithm('ghz', { n: 99 }), /between 2 and 20/);
  throws(() => A.buildAlgorithm('ghz', { qubits: 3 }), /no parameter "qubits"/);
  throws(() => A.buildAlgorithm('bernstein_vazirani', { secret: '10a1' }), /0s and 1s/);
  throws(() => A.buildAlgorithm('grover', { n: 3, marked: '10' }), /must have 3 bits/);
  throws(() => A.buildAlgorithm('deutsch_jozsa', { n: 3, mask: '000' }), /constant/);
  throws(() => A.buildAlgorithm('qft', { n: 2, input: 5 }), /does not fit/);
  throws(() => A.buildAlgorithm('hidden_shift', { shift: '101' }), /even number/);
  throws(() => A.buildAlgorithm('bell', { state: 'chi' }), /one of/);
  throws(() => A.buildAlgorithm('qaoa_maxcut', { graph: 'custom', edges: '0-0' }), /itself/);
  throws(() => A.checkAlgorithm('ghz', {}, {}), /statevector run/);
});
test('runAlgorithm bundles build, run and check', () => {
  const out = A.runAlgorithm('hardware_efficient_ansatz', { n: 3 }, { shots: 10 });
  ok(out.check.ok && out.bindings && out.circuit.meta.bindings && out.result.backend === 'statevector');
});

// ═════════════════════════════════════════════════════════════════════════════
suite('algorithms: numerical claims against independent references');

test('QFT equals the discrete Fourier transform matrix; inverse and no-swap variants', () => {
  const n = 4, N = 16;
  const c = new Circuit(n);
  A.appendQft(c, range(n));
  const u = SV.unitary(c);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    close(u[2 * (y * N + x)], Math.cos(2 * PI * x * y / N) / 4, 1e-12);
    close(u[2 * (y * N + x) + 1], Math.sin(2 * PI * x * y / N) / 4, 1e-12);
  }
  const both = new Circuit(n);
  A.appendQft(both, range(n), { approximation: 1, swaps: false });
  A.appendQft(both, range(n), { approximation: 1, swaps: false, inverse: true });
  ok(L.frobeniusDistance(SV.unitary(both), L.identity(N)) < 1e-12, 'QFT·QFT† = 1');
  const approx = runTemplate('qft', { n: 6, input: 45, approximation: 3 }).check;
  ok(approx.ok && approx.details.fidelityWithExact < 1 - 1e-6 && approx.details.fidelityWithExact > 0.8, `approximate QFT fidelity ${approx.details.fidelityWithExact}`);
});
test('QPE recovers φ', () => {
  for (const [phase, t] of [[0.3125, 4], [0.59375, 5], [0.71, 8], [0.123, 10]]) {
    const { result } = runTemplate('qpe', { phase, counting: t });
    const m = marginal(result.probabilities, range(t));
    const est = argmax(m) / (1 << t);
    ok(Math.abs(est - phase) <= 0.5 / (1 << t) + 1e-12, `φ=${phase}: got ${est}`);
    if (Number.isInteger(phase * (1 << t))) close(m[phase * (1 << t)], 1, 1e-10);
  }
});
test('Bernstein–Vazirani recovers the secret from the sampled counts', () => {
  for (const secret of ['1', '10110', '0000', '111111']) {
    const { result } = runTemplate('bernstein_vazirani', { secret }, 50);
    deepEq(result.counts, { [secret]: 50 });
  }
});
test("Simon: oracle is 2-to-1 with period s and all samples are orthogonal to s", () => {
  const secret = '1010', n = 4, s = parseInt(secret, 2);
  const json = A.buildAlgorithm('simon', { secret });
  // classical truth table of the oracle part (ops between the two barriers)
  const first = json.ops.findIndex(op => op.gate === 'barrier'), second = json.ops.findIndex((op, i) => i > first && op.gate === 'barrier');
  const fOf = (x) => {
    const c = new Circuit(2 * n);
    for (let q = 0; q < n; q++) if ((x >> q) & 1) c.add('x', q);
    c.ops.push(...json.ops.slice(first + 1, second));
    return argmax(SV.run(c).probabilities) >> n;
  };
  const table = range(16).map(fOf);
  for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) eq(table[x] === table[y], x === y || (x ^ y) === s, `f(${x}) vs f(${y})`);
  const { result } = runTemplate('simon', { secret }, 400);
  for (const key of Object.keys(result.counts)) { let par = 0; for (let b = 0; b < n; b++) if (key[n - 1 - b] === '1' && (s >> b) & 1) par ^= 1; eq(par, 0, `sample ${key}`); }
  eq(Object.keys(result.counts).length, 8, 'all 2^(n-1) orthogonal strings are seen');
});
test('Grover success probability equals sin²((2k+1)θ) for every k', () => {
  const n = 5, marked = '00111,11000,10101';
  const theta = Math.asin(Math.sqrt(3 / 32));
  for (let k = 0; k <= 6; k++) {
    const { result } = runTemplate('grover', { n, marked, iterations: k }, 16);
    const p = marked.split(',').reduce((s, m) => s + result.probabilities[parseInt(m, 2)], 0);
    close(p, Math.sin((2 * k + 1) * theta) ** 2, 1e-10, `k=${k}`);
  }
  eq(A.buildAlgorithm('grover', { n: 6, marked: '101010' }).meta.iterations, Math.floor(PI / (4 * Math.asin(1 / 8))));
  ok(runTemplate('grover', { n: 6, marked: '101010' }, 16).check.details.success > 0.99);
});
test('adders compute a+b for all 3-bit inputs (Cuccaro with and without carry-in, Draper)', () => {
  for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) {
    for (const carryIn of [false, true]) {
      const r = SV.run(A.buildAlgorithm('cuccaro_adder', { n: 3, a, b, carryIn }), { shots: 4 });
      deepEq(r.counts, { [bitstring(a + b + (carryIn ? 1 : 0), 4)]: 4 }, `cuccaro ${a}+${b}`);
    }
    const d = SV.run(A.buildAlgorithm('draper_adder', { n: 3, a, b }), { shots: 4 });
    deepEq(d.counts, { [bitstring(a + b, 4)]: 4 }, `draper ${a}+${b}`);
  }
});
test('modular multipliers implement x → a·x mod 15 for every unit and input', () => {
  for (const a of [2, 4, 7, 8, 11, 13, 14]) for (let x = 1; x < 15; x++) {
    const c = new Circuit(4);
    for (let q = 0; q < 4; q++) if ((x >> q) & 1) c.add('x', q);
    A.appendMultiply15(c, a, [0, 1, 2, 3]);
    eq(argmax(SV.run(c).probabilities), (a * x) % 15, `${a}·${x}`);
  }
  throws(() => A.appendMultiply15(new Circuit(4), 3, [0, 1, 2, 3]), /coprime/);
});
test('Shor N=15 finds the period for a = 7 (and every other base)', () => {
  const seven = runTemplate('shor_15', { a: 7, counting: 8 }, 64);
  eq(seven.check.details.period, 4); deepEq(seven.check.details.factors, [3, 5]);
  const m = marginal(seven.result.probabilities, range(8));
  for (const peak of [0, 64, 128, 192]) close(m[peak], 0.25, 1e-10);
  close(seven.check.details.singleShotSuccess, 0.5, 1e-10);
  for (const [a, r] of [[2, 4], [4, 2], [8, 4], [11, 2], [13, 4]]) eq(runTemplate('shor_15', { a }, 16).check.details.period, r, `a=${a}`);
});
test('CHSH value is 2√2', () => {
  const { result } = runTemplate('chsh', { setting: 'all' });
  const E = range(4).map(k => { const m = marginal(result.probabilities, [2 * k, 2 * k + 1]); return m[0] + m[3] - m[1] - m[2]; });
  close(E[0] + E[1] + E[2] - E[3], 2 * Math.SQRT2, 1e-12);
  // independent route: expectation values of the rotated observables on one Bell pair
  const bell = SV.evolve(new Circuit(2).add('h', 0).add('cx', [0, 1])).state;
  const corr = (alice, bobSign) => (SV.expectationPauli(bell, 2, 'Z' + alice) + bobSign * SV.expectationPauli(bell, 2, 'X' + alice)) / Math.SQRT2;
  close(corr('Z', 1) + corr('Z', -1) + corr('X', 1) - corr('X', -1), 2 * Math.SQRT2, 1e-12);
});
test('teleportation fidelity is 1 on every trajectory', () => {
  const params = { theta: 1.9, phi: -0.6, verify: false };
  const c = A.buildAlgorithm('teleportation', params);
  const want = [Math.sin(1.9) * Math.cos(-0.6), Math.sin(1.9) * Math.sin(-0.6), Math.cos(1.9)];
  const rand = L.rng(5), seen = new Set();
  for (let k = 0; k < 24; k++) {
    const tr = SV.trajectory(c, rand);
    seen.add(`${tr.clreg[1]}${tr.clreg[0]}`);
    const b = SV.blochVector(tr.state, 3, 2);
    close(0.5 * (1 + b.x * want[0] + b.y * want[1] + b.z * want[2]), 1, 1e-10);
  }
  eq(seen.size, 4, 'all four correction branches exercised');
  const verified = runTemplate('teleportation', { theta: 1.9, phi: -0.6 }, 500);
  for (const key of Object.keys(verified.result.counts)) eq(key[0], '0');
});
test('W state, hidden shift, superdense coding, swap/Hadamard tests: sampled outcomes', () => {
  deepEq(Object.keys(runTemplate('w_state', { n: 4 }, 800).result.counts).sort(), ['0001', '0010', '0100', '1000']);
  deepEq(runTemplate('hidden_shift', { shift: '100110' }, 20).result.counts, { '100110': 20 });
  for (const message of ['00', '01', '10', '11']) deepEq(runTemplate('superdense_coding', { message }, 20).result.counts, { [message]: 20 });
  deepEq(runTemplate('swap_test', { theta1: 1, phi1: 2, theta2: 1, phi2: 2 }, 30).result.counts, { '0': 30 });
  close(runTemplate('swap_test', { theta1: 0, phi1: 0, theta2: PI, phi2: 0 }).check.details.overlap, 0, 1e-12);
});
test('quantum counting estimates M', () => {
  for (const [marked, M] of [['011,101', 2], ['000', 1], ['001,010,100,111', 4]]) {
    const { check } = runTemplate('quantum_counting', { n: 3, counting: 6, marked });
    ok(check.ok, check.message);
    eq(check.details.rounded, M, `M=${M}: ${check.message}`);
  }
});
test('Trotter error decreases with steps against the exact exponential, at the right rate', () => {
  const n = 4, J = 1, h = 0.9, time = 1.2;
  const H = V.isingHamiltonian(n, J, h);
  // exact propagator from a full eigendecomposition (independent of the Taylor propagator)
  const eig = V.eigenHermitian(V.matrixOf(H)), d = 16;
  const exact = new Float64Array(2 * d);
  for (let k = 0; k < d; k++) {
    const cr = eig.vectors[2 * k], ci = -eig.vectors[2 * k + 1];           // ⟨v_k|0⟩ = conj(v_k[0])
    const ph = -eig.values[k] * time, er = Math.cos(ph), ei = Math.sin(ph);
    const ar = cr * er - ci * ei, ai = cr * ei + ci * er;
    for (let r = 0; r < d; r++) { const vr = eig.vectors[2 * (r * d + k)], vi = eig.vectors[2 * (r * d + k) + 1]; exact[2 * r] += vr * ar - vi * ai; exact[2 * r + 1] += vr * ai + vi * ar; }
  }
  const zero = new Float64Array(2 * d); zero[0] = 1;
  ok(dist(V.exactEvolution(H, zero, time), exact) < 1e-11, 'Taylor propagator agrees with the spectral one');
  for (const order of [1, 2]) {
    const errs = [2, 4, 8, 16, 32].map(steps => dist(SV.run(A.buildAlgorithm('ising_trotter', { n, J, h, time, steps, order })).state, exact));
    for (let i = 1; i < errs.length; i++) ok(errs[i] < errs[i - 1], `order ${order}: error must fall (${errs.join(', ')})`);
    const ratio = errs[3] / errs[4];
    ok(Math.abs(ratio - (order === 1 ? 2 : 4)) < 0.25 * (order === 1 ? 2 : 4), `order ${order}: halving ratio ${ratio}`);
  }
  // single qubit closed form: exp(+i h t X)|0⟩ = cos(ht)|0⟩ + i sin(ht)|1⟩
  const one = V.exactEvolution({ X: -0.7 }, Float64Array.of(1, 0, 0, 0), 2.1);
  close(one[0], Math.cos(1.47), 1e-12); close(one[3], Math.sin(1.47), 1e-12);
});
test('ansatz templates: zero angles give |0…0⟩, UCC state is cos θ|01⟩ − sin θ|10⟩', () => {
  const hea = A.buildAlgorithm('hardware_efficient_ansatz', { n: 4, layers: 3, entanglement: 'full' });
  const zeros = Object.fromEntries(Object.keys(hea.meta.bindings).map(k => [k, 0]));
  close(SV.run(hea, { params: zeros }).probabilities[0], 1, 1e-12);
  eq(Circuit.from(hea).parameters().length, 4 * 2 * 4);
  const ucc = A.buildAlgorithm('ucc_h2');
  const st = SV.run(ucc, { params: { 'θ[0]': 0.37 } }).state;
  close(st[2], Math.cos(0.37), 1e-12); close(st[4], -Math.sin(0.37), 1e-12); close(st[0], 0, 1e-12); close(st[6], 0, 1e-12);
});
test('Steane code words: |0_L⟩ is the uniform superposition of the 8 even Hamming code words', () => {
  const p = SV.run(A.buildAlgorithm('steane_encoder')).probabilities;
  const support = range(128).filter(i => p[i] > 1e-12);
  eq(support.length, 8);
  const H = [0b1111000, 0b1100110, 0b1010101];
  const pc = (x) => { let c = 0; while (x) { x &= x - 1; c++; } return c; };
  for (const w of support) { close(p[w], 1 / 8, 1e-12); for (const row of H) eq(pc(w & row) % 2, 0); eq(pc(w) % 2, 0); }
});
test('quantum volume and mirror circuits are seeded and reproducible', () => {
  deepEq(A.buildAlgorithm('quantum_volume', { seed: 5 }), A.buildAlgorithm('quantum_volume', { seed: 5 }));
  ok(JSON.stringify(A.buildAlgorithm('quantum_volume', { seed: 5 })) !== JSON.stringify(A.buildAlgorithm('quantum_volume', { seed: 6 })));
  let mean = 0;
  for (let seed = 1; seed <= 12; seed++) mean += runTemplate('quantum_volume', { n: 6, seed }, 8).check.details.heavyOutputProbability / 12;
  ok(Math.abs(mean - 0.847) < 0.05, `mean heavy-output probability ${mean}`);
  const u = A.haarUnitary(4, L.rng(3));
  ok(L.isUnitary(u, 1e-12));
});

// ═════════════════════════════════════════════════════════════════════════════
suite('variational: observables and exact references');

const randomObservable = (n, terms, seed) => {
  const r = L.rng(seed), obs = {};
  for (let k = 0; k < terms; k++) { let s = ''; for (let q = 0; q < n; q++) s += 'IXYZ'[Math.floor(r() * 4)]; obs[s] = (obs[s] || 0) + 2 * r() - 1; }
  return obs;
};
const randomState = (n, seed) => {
  const c = A.layeredAnsatz(n, 2, { rotations: ['ry', 'rz'], entanglement: 'circular' });
  const r = L.rng(seed);
  return SV.evolve(c, { params: Object.fromEntries(c.parameters().map(k => [k, 6 * r() - 3])) }).state;
};
test('pauliSumQubits, validation, pauliString', () => {
  eq(V.pauliSumQubits({ ZZI: 1, IXY: 2 }), 3);
  throws(() => V.pauliSumQubits({ ZZ: 1, Z: 1 }), /same length/);
  throws(() => V.pauliSumQubits({ ZA: 1 }), /Bad Pauli/);
  throws(() => V.pauliSumQubits({}), /no terms/);
  eq(V.pauliString(4, { 0: 'Z', 3: 'X' }), 'XIIZ');
});
test('matrixOf and applyPauliSum agree with statevector expectation values', () => {
  const n = 3, obs = randomObservable(n, 12, 4), st = randomState(n, 9);
  const m = V.matrixOf(obs), d = 8;
  const viaMatrix = new Float64Array(2 * d);
  for (let r = 0; r < d; r++) for (let c = 0; c < d; c++) {
    viaMatrix[2 * r] += m[2 * (r * d + c)] * st[2 * c] - m[2 * (r * d + c) + 1] * st[2 * c + 1];
    viaMatrix[2 * r + 1] += m[2 * (r * d + c)] * st[2 * c + 1] + m[2 * (r * d + c) + 1] * st[2 * c];
  }
  ok(dist(viaMatrix, V.applyPauliSum(st, n, obs)) < 1e-12);
  let e = 0;
  for (let i = 0; i < 2 * d; i++) e += st[i] * viaMatrix[i];
  close(e, SV.expectation(st, n, obs), 1e-12);
  ok(L.frobeniusDistance(m, L.dagger(m)) < 1e-12, 'Hermitian');
  throws(() => V.matrixOf({ ['Z'.repeat(11)]: 1 }), /limited to 10/);
});
test('groupCommuting: groups are qubit-wise commuting and cover every term once', () => {
  const obs = { ZZI: 1, ZIZ: 0.5, IZZ: 0.3, XXI: 0.7, IXX: 0.2, YYI: -0.4, III: 2, XIZ: 0.1 };
  const groups = V.groupCommuting(obs);
  const seen = {};
  for (const g of groups) for (const t of g.terms) {
    seen[t.pauli] = t.coeff;
    for (let i = 0; i < 3; i++) ok(t.pauli[i] === 'I' || t.pauli[i] === g.basis[i], `${t.pauli} in basis ${g.basis}`);
  }
  deepEq(Object.keys(seen).sort(), Object.keys(obs).sort());
  ok(groups.length <= 4, `greedy grouping should need few settings, got ${groups.length}`);
  eq(V.groupCommuting(V.h2Hamiltonian()).length, 2);
});
test('eigen-solvers: Jacobi, Lanczos and closed forms agree', () => {
  const h2 = V.exactGroundState(V.h2Hamiltonian());
  const h = V.h2Hamiltonian();
  const closed = h.II - h.ZZ - Math.hypot(h.IZ - h.ZI, h.XX);       // 2×2 block of the ZZ = −1 sector
  close(h2.energy, closed, 1e-12);
  close(h2.energy, -1.857275030202, 1e-9, 'published electronic ground energy');
  close(h2.energy + V.h2Metadata().nuclearRepulsion, -1.137306, 2e-6, 'published total energy');
  ok(h2.residual < 1e-10 && h2.converged && h2.method === 'jacobi' && h2.eigenvalues.length === 4);
  // two-site Ising: E0 = −sqrt(J² + 4h²)
  close(V.exactGroundState(V.isingHamiltonian(2, 1.3, 0.6)).energy, -Math.hypot(1.3, 1.2), 1e-12);
  // random Hermitian: both methods agree, eigenvectors satisfy the eigen equation
  const obs = randomObservable(5, 30, 17);
  const a = V.exactGroundState(obs, { method: 'jacobi' }), b = V.exactGroundState(obs, { method: 'lanczos' });
  close(a.energy, b.energy, 1e-9); ok(b.residual < 1e-7 && b.converged, `lanczos residual ${b.residual}`);
  close(SV.expectation(a.state, 5, obs), a.energy, 1e-10);
  const eig = V.eigenHermitian(V.matrixOf(obs));
  let trace = 0; for (const x of eig.values) trace += x;
  close(trace, 32 * (obs.IIIII || 0), 1e-9, 'trace = sum of eigenvalues');
  for (let i = 1; i < 32; i++) ok(eig.values[i] >= eig.values[i - 1] - 1e-12);
  ok(L.isUnitary(eig.vectors, 1e-9), 'eigenvectors are orthonormal');
  // 8-site critical Ising ring: free-fermion formula E0 = −Σ_k 2·sqrt(1 + 1 − 2cos k)/…  → use the open-chain n=8 Lanczos vs energy variance instead
  const big = V.exactGroundState(V.isingHamiltonian(8, 1, 1, true));
  let exactRing = 0;
  for (let m = 0; m < 8; m++) { const k = (PI * (2 * m + 1)) / 8; exactRing -= Math.sqrt(2 + 2 * Math.cos(k)); }
  close(big.energy, exactRing, 1e-8, 'transverse-field Ising ring at criticality (free-fermion formula)');
  eq(big.method, 'lanczos');
  throws(() => V.exactGroundState({ ['Z'.repeat(15)]: 1 }), /limited to 14/);
});
test('Hamiltonian builders', () => {
  deepEq(V.isingHamiltonian(3, 2, 0.5), { IZZ: -2, ZZI: -2, IIX: -0.5, IXI: -0.5, XII: -0.5 });
  eq(Object.keys(V.isingHamiltonian(4, 1, 1, true)).length, 8);
  eq(Object.keys(V.isingHamiltonian(2, 1, 1, true)).length, 3, 'no doubled bond for n = 2');
  deepEq(V.heisenbergHamiltonian(2, 1, 0.5), { XX: 1, YY: 1, ZZ: 0.5 });
  close(V.exactGroundState(V.heisenbergHamiltonian(2, 1, 1)).energy, -3, 1e-12, 'singlet');
  const edges = [[0, 1], [1, 2], [2, 0], [2, 3]], w = [1, 2, 0.5, 3], H = V.maxcutHamiltonian(edges, w);
  for (let z = 0; z < 16; z++) { const st = new Float64Array(32); st[2 * z] = 1; close(SV.expectation(st, 4, H), -V.cutValue(z, edges, w), 1e-12); }
  deepEq(V.bruteForceMaxCut(edges, w).optimalCut, 6);
  throws(() => V.h2Hamiltonian(1.2), /only has coefficients for a bond length of 0.735/);
  deepEq(V.H2_BOND_LENGTHS, [0.735]);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('variational: primitives and gradients');

test('estimator: exact value, shot noise within the reported standard error, determinism', () => {
  const c = A.layeredAnsatz(3, 2), names = V.parameterNames(c);
  const x = names.map((_, i) => 0.3 * i - 1), obs = { ZZI: 0.8, IXX: -0.5, YIY: 0.3, ZIZ: 0.2, III: 1.5, XYZ: 0.4 };
  const exact = V.estimator(c, obs, x);
  close(exact.value, SV.expectation(SV.evolve(c, { params: Object.fromEntries(names.map((k, i) => [k, x[i]])) }).state, 3, obs), 1e-12);
  eq(exact.stderr, 0); ok(exact.exact);
  close(exact.groups.reduce((s, g) => s + g.value, 0), exact.value, 1e-12);
  const sampled = V.estimator(c, obs, x, { shots: 20000, seed: 3 });
  ok(sampled.stderr > 0 && sampled.stderr < 0.02, `stderr ${sampled.stderr}`);
  ok(Math.abs(sampled.value - exact.value) < 5 * sampled.stderr, `sampled ${sampled.value} vs exact ${exact.value} ± ${sampled.stderr}`);
  eq(V.estimator(c, obs, x, { shots: 500, seed: 3 }).value, V.estimator(c, obs, x, { shots: 500, seed: 3 }).value);
  ok(V.estimator(c, obs, x, { shots: 500, seed: 3 }).value !== V.estimator(c, obs, x, { shots: 500, seed: 4 }).value);
  // an eigenstate has zero variance
  const bell = new Circuit(2).add('h', 0).add('cx', [0, 1]);
  const e = V.estimator(bell, { ZZ: 1, XX: 1, YY: 1 }, [], { shots: 100 });
  close(e.value, 1, 1e-12); close(e.stderr, 0, 1e-12);
  throws(() => V.estimator(c, { ZZ: 1 }, x), /acts on 2 qubits/);
  throws(() => V.estimator(c, obs, [1, 2]), /Expected 18 parameter/);
  throws(() => V.estimator(A.buildAlgorithm('teleportation'), { ZZZ: 1 }), /static circuit/);
});
test('parameterNames uses natural order', () => {
  const c = A.layeredAnsatz(4, 2);
  deepEq(V.parameterNames(c).slice(9, 12), ['θ[9]', 'θ[10]', 'θ[11]']);
  deepEq(V.parameterNames(V.qaoaCircuit([[0, 1]], null, 2)), ['β[0]', 'β[1]', 'γ[0]', 'γ[1]']);
});
test('sampler: exact quasi-distribution, measured register mapping, sampling', () => {
  const ghz = new Circuit(3).add('h', 0).add('cx', [0, 1]).add('cx', [1, 2]);
  deepEq(Object.keys(V.sampler(ghz).quasi).sort(), ['000', '111']);
  close(V.sampler(ghz).quasi['111'], 0.5, 1e-12);
  const partial = new Circuit(3, 2).add('x', 2).add('h', 0).measure(2, 0).measure(0, 1);
  const q = V.sampler(partial).quasi;
  close(q['01'], 0.5, 1e-12); close(q['11'], 0.5, 1e-12);
  const s = V.sampler(ghz, [], { shots: 1000, seed: 2 });
  eq(s.counts['000'] + s.counts['111'], 1000); ok(Math.abs(s.quasi['000'] - 0.5) < 0.06);
  throws(() => V.sampler(A.buildAlgorithm('teleportation')), /dynamic/);
  eq(Object.values(V.sampler(A.buildAlgorithm('teleportation'), {}, { shots: 64 }).counts).reduce((a, b) => a + b, 0), 64);
});
test('parameter-shift gradient equals finite differences (shared symbols, affine expressions, controlled rotations)', () => {
  const c = new Circuit(3);
  c.add('ry', 0, ['a']).add('rx', 1, ['2*a - b/3 + 0.2']).add('rz', 2, ['-b']).add('h', 2);
  c.add('crx', [0, 1], ['c']).add('rzz', [1, 2], ['a + c']).add('cry', [2, 0], ['0.5*b']).add('crz', [1, 2], ['d']);
  c.add('p', 0, ['d']).add('cp', [0, 2], ['b - d']).add('u', 1, ['a', 'b', 'c']).add('rxx', [0, 2], ['pi*d']).add('ryy', [0, 1], ['c/2']);
  c.add('rzx', [1, 0], ['d']).add('ry', 2, ['a'], { controls: [0, 1] }).add('mcp', [0, 1, 2], ['c']).add('u2', 0, ['a', 'd']).add('cu', [2, 1], ['b', 'c', 'a']).add('r', 2, ['d', 0.3]);
  const obs = { ZZI: 0.7, IXZ: -0.4, YIY: 0.9, XXX: 0.3, IIZ: 0.5 };
  const x = [0.4, -1.1, 0.8, 1.7];
  const ps = V.parameterShiftGradient(c, obs, x), fd = V.finiteDifferenceGradient(c, obs, x);
  deepEq(ps.names, ['a', 'b', 'c', 'd']);
  for (let i = 0; i < 4; i++) { close(ps.gradient[i], fd.gradient[i], 1e-7, `d/d${ps.names[i]}`); ok(Math.abs(fd.gradient[i]) > 1e-3, 'non-trivial gradient'); }
  const asMap = V.parameterShiftGradient(c, obs, { a: 0.4, b: -1.1, c: 0.8, d: 1.7 });
  deepEq(asMap.gradient, ps.gradient);
  // templates
  const hea = A.buildAlgorithm('hardware_efficient_ansatz', { n: 3, layers: 2, entanglement: 'circular' });
  const xs = V.parameterNames(hea).map((_, i) => Math.sin(i + 1));
  const g1 = V.parameterShiftGradient(hea, V.isingHamiltonian(3, 1, 0.7), xs), g2 = V.finiteDifferenceGradient(hea, V.isingHamiltonian(3, 1, 0.7), xs);
  g1.gradient.forEach((g, i) => close(g, g2.gradient[i], 1e-7));
  const qa = V.qaoaCircuit([[0, 1], [1, 2], [2, 0], [2, 3]], [1, 0.5, 2, 1.5], 2), H = V.maxcutHamiltonian([[0, 1], [1, 2], [2, 0], [2, 3]], [1, 0.5, 2, 1.5]);
  const q1 = V.parameterShiftGradient(qa, H, [0.3, 0.5, 0.7, 0.2]), q2 = V.finiteDifferenceGradient(qa, H, [0.3, 0.5, 0.7, 0.2]);
  q1.gradient.forEach((g, i) => close(g, q2.gradient[i], 1e-7));
});
test('parameter-shift refuses what it cannot differentiate exactly', () => {
  const obs = { Z: 1 };
  throws(() => V.parameterShiftGradient(new Circuit(1).add('rx', 0, ['sin(a)']), obs, [0.3]), /not affine/);
  throws(() => V.parameterShiftGradient(new Circuit(1).add('rx', 0, ['a*a']), obs, [0.3]), /not affine/);
  throws(() => V.parameterShiftGradient(new Circuit(1).add('r', 0, [0.3, 'a']), obs, [0.3]), /No parameter-shift rule/);
  close(V.finiteDifferenceGradient(new Circuit(1).add('rx', 0, ['a*a']), obs, [0.6]).gradient[0], -Math.sin(0.36) * 1.2, 1e-7);
  const noisy = V.parameterShiftGradient(new Circuit(1).add('ry', 0, ['a']), obs, [0.9], { shots: 40000, seed: 2 });
  ok(Math.abs(noisy.gradient[0] + Math.sin(0.9)) < 0.03, `sampled gradient ${noisy.gradient[0]}`);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('variational: optimisers and drivers');

const rosen = (x) => (1 - x[0]) ** 2 + 100 * (x[1] - x[0] * x[0]) ** 2;
const rosenGrad = (x) => [-2 * (1 - x[0]) - 400 * x[0] * (x[1] - x[0] * x[0]), 200 * (x[1] - x[0] * x[0])];
const quad = (x) => (x[0] - 1) ** 2 + 2 * (x[1] + 0.5) ** 2 + 0.5 * (x[2] - 2) ** 2 + 0.3 * x[0] * x[1];
const quadGrad = (x) => [2 * (x[0] - 1) + 0.3 * x[1], 4 * (x[1] + 0.5) + 0.3 * x[0], x[2] - 2];
// minimiser of the quadratic from its 2×2 linear system
const det = 2 * 4 - 0.09, qx = (2 * 4 - 0.3 * -2) / det, qy = (2 * -2 - 0.3 * 2) / det;
const quadMin = [qx, qy, 2];

test('Nelder–Mead and L-BFGS minimise Rosenbrock', () => {
  const nm = V.nelderMead(rosen, [-1.2, 1], { maxIter: 2000, tol: 1e-14 });
  ok(nm.converged && nm.fun < 1e-10, `NM fun ${nm.fun}`); close(nm.x[0], 1, 1e-4); close(nm.x[1], 1, 1e-4);
  ok(nm.history.length === nm.nit + 1 && nm.history[0].iter === 0 && nm.nfev > nm.nit);
  for (let i = 1; i < nm.history.length; i++) ok(nm.history[i].fun <= nm.history[i - 1].fun + 1e-15, 'best value never increases');
  const lb = V.lbfgs(rosen, [-1.2, 1], { grad: rosenGrad, maxIter: 500, tol: 1e-9 });
  ok(lb.converged && lb.fun < 1e-14, `L-BFGS fun ${lb.fun} (${lb.message})`); close(lb.x[0], 1, 1e-6); close(lb.x[1], 1, 1e-6);
  const numeric = V.lbfgs(rosen, [-1.2, 1], { maxIter: 500, tol: 1e-6 });
  ok(numeric.fun < 1e-8 && numeric.notes.some(s => /finite differences/.test(s)), 'numeric-gradient fallback is reported');
});
test('all optimisers minimise a quadratic through the common interface', () => {
  for (const [method, opts, tol] of [['nelder-mead', { maxIter: 2000, tol: 1e-14 }, 1e-5], ['l-bfgs', { grad: quadGrad }, 1e-7], ['adam', { grad: quadGrad, maxIter: 3000, learningRate: 0.05, tol: 1e-7 }, 1e-5], ['gradient-descent', { grad: quadGrad, maxIter: 3000, learningRate: 0.1, tol: 1e-9 }, 1e-7], ['spsa', { maxIter: 4000, seed: 3, a: 0.3, c: 0.05 }, 0.02]]) {
    const calls = [];
    const res = V.minimize(quad, [0, 0, 0], { method, ...opts, callback: (e) => calls.push(e.iter) });
    eq(res.method, method);
    res.x.forEach((v, i) => close(v, quadMin[i], tol, `${method} x[${i}]`));
    close(res.fun, quad(quadMin), Math.max(tol, 1e-9), `${method} fun`);
    ok(res.nfev > 0 && res.nit > 0 && res.history.length > 1 && calls.length === res.history.length && typeof res.converged === 'boolean', `${method} bookkeeping`);
    if (method !== 'spsa') ok(res.converged, `${method} converged (${res.message})`);
  }
  deepEq(V.spsa(quad, [0, 0, 0], { maxIter: 50, seed: 9 }).x, V.spsa(quad, [0, 0, 0], { maxIter: 50, seed: 9 }).x);
  ok(V.spsa(quad, [0, 0, 0], { maxIter: 50, seed: 9 }).x[0] !== V.spsa(quad, [0, 0, 0], { maxIter: 50, seed: 10 }).x[0]);
  ok(!V.gradientDescent(quad, [0, 0, 0], { grad: quadGrad, maxIter: 3 }).converged, 'budget exhaustion is reported');
  throws(() => V.minimize(quad, [0, 0, 0], { method: 'cobyla' }), /Unknown optimiser/);
});
test('VQE on the 2-qubit H2 Hamiltonian reaches the exact ground energy within 1e-4', () => {
  const H = V.h2Hamiltonian(), exact = V.exactGroundState(H).energy;
  for (const optimizer of ['l-bfgs', 'nelder-mead', 'adam']) {
    const out = V.vqe({ ansatz: A.buildAlgorithm('ucc_h2'), observable: H, optimizer, seed: 2, maxIter: 400 });
    ok(Math.abs(out.energy - exact) < 1e-4, `${optimizer}: ${out.energy} vs ${exact}`);
    close(out.exactEnergy, exact, 1e-12); close(out.error, out.energy - exact, 1e-15); eq(out.converged, true);
    ok(out.history.length > 1 && out.history[out.history.length - 1].energy <= out.history[0].energy);
    close(V.estimator(A.buildAlgorithm('ucc_h2'), H, out.parameters).value, out.energy, 1e-12);
  }
  const hea = V.vqe({ ansatz: A.buildAlgorithm('real_amplitudes', { n: 2, layers: 1 }), observable: H, seed: 5, restarts: 3 });
  ok(Math.abs(hea.energy - exact) < 1e-4 && hea.converged === true, `real-amplitudes VQE: ${hea.energy}`);
  ok(hea.energy >= exact - 1e-10, 'variational principle');
});
test('VQE reports honestly when it cannot reach or certify the ground state', () => {
  // product ansatz cannot represent the entangled Ising ground state
  const H = V.isingHamiltonian(3, 1, 1);
  const weak = V.vqe({ ansatz: A.layeredAnsatz(3, 0, { rotations: ['ry'] }), observable: H, seed: 1, restarts: 2 });
  eq(weak.converged, false); ok(weak.error > 1e-3 && weak.energy > weak.exactEnergy);
  const strong = V.vqe({ ansatz: A.layeredAnsatz(3, 3, { rotations: ['ry'], entanglement: 'linear' }), observable: H, seed: 3, restarts: 4, maxIter: 400 });
  ok(strong.error < 1e-3 && strong.converged === true, `expressive ansatz error ${strong.error}`);
  // 13 qubits: no exact reference → converged is null with a note
  const big = V.vqe({ ansatz: A.layeredAnsatz(13, 0, { rotations: ['ry'] }), observable: V.isingHamiltonian(13, 1, 0), maxIter: 3, seed: 1 });
  eq(big.converged, null); eq(big.exactEnergy, null); ok(big.notes.some(s => /no exact reference/.test(s)));
  // sampled VQE
  const shots = V.vqe({ ansatz: A.buildAlgorithm('ucc_h2'), observable: V.h2Hamiltonian(), optimizer: 'spsa', shots: 2000, seed: 4, maxIter: 150 });
  ok(Math.abs(shots.error) < 0.02 && shots.stderr > 0 && Math.abs(shots.sampledEnergy - shots.energy) < 6 * shots.stderr, `sampled VQE error ${shots.error}`);
});
test('vqeScan follows a Hamiltonian family', () => {
  const scan = V.vqeScan({ values: [0.2, 0.6, 1.0], hamiltonian: (h) => V.isingHamiltonian(2, 1, h), ansatz: A.layeredAnsatz(2, 1, { rotations: ['ry'] }), seed: 2, restarts: 2 });
  eq(scan.points.length, 3);
  for (const pt of scan.points) { close(pt.exactEnergy, -Math.hypot(1, 2 * pt.value), 1e-10); ok(Math.abs(pt.error) < 1e-6 && pt.converged, `h=${pt.value}: error ${pt.error}`); }
  throws(() => V.vqeScan({ values: [1.0], hamiltonian: (r) => V.h2Hamiltonian(r), ansatz: A.buildAlgorithm('ucc_h2') }), /0.735/);
});

/** p = 1 MaxCut expectation per edge (Wang, Hadfield, Jiang, Rieffel, PRA 97, 022304, Theorem 1). */
function qaoa1Edge(gamma, beta, d, e, triangles) {
  return 0.5 + 0.25 * Math.sin(4 * beta) * Math.sin(gamma) * (Math.cos(gamma) ** d + Math.cos(gamma) ** e)
    - 0.25 * Math.sin(2 * beta) ** 2 * Math.cos(gamma) ** (d + e - 2 * triangles) * (1 - Math.cos(2 * gamma) ** triangles);
}
const maxOverGrid = (fn) => { let best = -Infinity; for (let i = 0; i <= 600; i++) for (let j = 0; j <= 300; j++) best = Math.max(best, fn((PI * i) / 600, (PI * j) / 600)); return best; };
test('QAOA p=1 matches the closed form and brute force on a ring and a triangle', () => {
  const ring = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0]], triangle = [[0, 1], [1, 2], [2, 0]];
  // the ansatz reproduces the closed form at arbitrary angles
  for (const [edges, perEdge] of [[ring, (g, b) => qaoa1Edge(g, b, 1, 1, 0)], [triangle, (g, b) => qaoa1Edge(g, b, 1, 1, 1)]]) {
    const c = V.qaoaCircuit(edges, null, 1), n = c.qubits;
    for (const [gamma, beta] of [[0.4, 0.3], [1.1, 0.9], [2.3, 0.2]]) {
      const p = SV.probabilities(SV.evolve(c, { params: { 'γ[0]': gamma, 'β[0]': beta } }).state);
      let cut = 0;
      for (let z = 0; z < 1 << n; z++) cut += p[z] * V.cutValue(z, edges);
      close(cut, edges.length * perEdge(gamma, beta), 1e-10, `γ=${gamma} β=${beta}`);
    }
  }
  const r = V.qaoa({ edges: ring, layers: 1, seed: 1 });
  eq(r.optimalCut, 6); deepEq(r.optimalBitstrings.sort(), ['010101', '101010']);
  eq(r.optimalCut, V.bruteForceMaxCut(ring).optimalCut);
  close(r.approximationRatio, 0.75, 1e-5, 'p=1 on a ring reaches exactly 3/4');
  close(r.expectedCut, 6 * maxOverGrid((g, b) => qaoa1Edge(g, b, 1, 1, 0)), 1e-4);
  ok(r.bestCut <= r.optimalCut && r.bestCut >= r.expectedCut - 1e-9 && V.cutValue(parseInt(r.bestBitstring, 2), ring) === r.bestCut);
  close(Object.values(r.distribution).reduce((a, b) => a + b, 0), 1, 1e-9);
  eq(Object.values(r.counts).reduce((a, b) => a + b, 0), 1024);
  ok(r.history.length > 1 && r.gamma.length === 1 && r.beta.length === 1 && r.names.join() === 'β[0],γ[0]');
  const t = V.qaoa({ edges: triangle, layers: 1, seed: 2 });
  eq(t.optimalCut, 2);
  const best = 3 * maxOverGrid((g, b) => qaoa1Edge(g, b, 1, 1, 1));
  close(t.expectedCut, best, 1e-4, 'triangle optimum of the closed form');
  ok(t.approximationRatio > 0.99 && t.approximationRatio <= 1 + 1e-9, `triangle ratio ${t.approximationRatio}`);
  // more layers never hurt, and weights are respected
  const r2 = V.qaoa({ edges: ring, layers: 2, seed: 1, restarts: 6, optimizer: 'l-bfgs' });
  ok(r2.approximationRatio > 0.80 && r2.approximationRatio <= 1 + 1e-9, `p=2 ring ratio ${r2.approximationRatio}`);
  const w = V.qaoa({ edges: [[0, 1], [1, 2], [2, 0], [2, 3]], weights: [1, 2, 0.5, 3], layers: 2, seed: 3, optimizer: 'l-bfgs', restarts: 4 });
  eq(w.optimalCut, 6); ok(w.expectedCut <= 6 + 1e-9 && w.approximationRatio > 0.7);
  throws(() => V.qaoa({ edges: [] }), /non-empty edge list/);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('mitigation: zero-noise extrapolation');

const sample = new Circuit(3, 3).add('h', 0).add('cx', [0, 1]).add('rz', 1, [0.7]).add('ry', 2, ['t']).add('cz', [1, 2]).add('t', 0).add('iswap', [0, 2]).add('u', 1, [0.3, 0.2, 0.1]).add('ecr', [2, 1]);
const sampleBound = sample.bind({ t: 0.9 });
const gateCount = (c) => c.ops.filter(op => !['measure', 'barrier'].includes(op.gate)).length;

test('folding preserves the unitary and scales the gate count', () => {
  const u0 = SV.unitary(sampleBound);
  for (const scale of [1, 3, 5, 1.5, 2, 2.6, 4.2]) {
    const g = M.foldGlobal(sampleBound, scale);
    ok(L.frobeniusDistance(SV.unitary(g.circuit), u0) < 1e-9, `global fold ${scale}`);
    eq(gateCount(g.circuit), g.gates); close(g.actualScale, g.gates / 9, 1e-12);
    ok(Math.abs(g.actualScale - scale) <= 1 / 9 + 1e-12, `global ${scale} → ${g.actualScale}`);
    for (const method of ['left', 'right', 'random']) {
      const l = M.foldLocal(sampleBound, scale, { method, seed: 4 });
      ok(L.frobeniusDistance(SV.unitary(l.circuit), u0) < 1e-9, `local fold ${scale} ${method}`);
      eq(gateCount(l.circuit), l.gates); ok(Math.abs(l.actualScale - scale) <= 1 / 9 + 1e-12);
    }
  }
  eq(M.foldGlobal(sampleBound, 3).actualScale, 3); eq(M.foldGlobal(sampleBound, 1).gates, 9);
  const two = M.foldLocal(sampleBound, 3, { only: 'two-qubit' });
  eq(two.foldable, 4); eq(two.gates, 9 + 8); eq(two.actualScale, 3);
  ok(L.frobeniusDistance(SV.unitary(two.circuit), u0) < 1e-9);
  eq(M.foldLocal(sampleBound, 3, { only: ['cx'] }).gates, 11);
  // symbolic parameters and measurements survive folding
  const withMeasure = sample.clone().measureAll();
  const f = M.foldGlobal(withMeasure, 3).circuit;
  deepEq(f.parameters(), ['t']);
  deepEq(f.ops.slice(-3).map(op => op.gate), ['measure', 'measure', 'measure']);
  ok(L.frobeniusDistance(SV.unitary(f, { t: 0.9 }), u0) < 1e-9);
  throws(() => M.foldGlobal(sampleBound, 0.5), /≥ 1/);
  throws(() => M.foldGlobal(A.buildAlgorithm('teleportation'), 3), /static circuit/);
});
test('extrapolation models', () => {
  const lin = M.extrapolate([1, 2, 3], [0.8, 0.6, 0.4]);
  close(lin.value, 1.0, 1e-12); close(lin.residual, 0, 1e-12); eq(lin.curve.length, 41); close(lin.curve[0].value, 1, 1e-12); close(lin.curve[40].scale, 3, 1e-12);
  const cubic = (x) => 0.9 - 0.2 * x + 0.03 * x * x - 0.002 * x ** 3;
  close(M.extrapolate([1, 3, 5, 7], [1, 3, 5, 7].map(cubic), { method: 'richardson' }).value, 0.9, 1e-10);
  close(M.extrapolate([1, 2, 3, 4, 5], [1, 2, 3, 4, 5].map(x => 0.7 - 0.1 * x + 0.01 * x * x), { method: 'polynomial', order: 2 }).value, 0.7, 1e-10);
  const expo = M.extrapolate([1, 3, 5], [1, 3, 5].map(x => 0.1 + 0.8 * Math.exp(-0.23 * x)), { method: 'exponential' });
  close(expo.value, 0.9, 1e-7); close(expo.coefficients.c, 0.23, 1e-6); close(expo.coefficients.a, 0.1, 1e-6);
  close(M.extrapolate([1, 3], [1, 3].map(x => 0.8 * Math.exp(-0.1 * x)), { method: 'exponential', asymptote: 0 }).value, 0.8, 1e-8);
  throws(() => M.extrapolate([1, 3], [0.5, 0.4], { method: 'exponential' }), /at least 3/);
  throws(() => M.extrapolate([1, 1], [0.5, 0.4]), /distinct/);
  throws(() => M.extrapolate([1, 2], [0.5, 0.4], { method: 'polynomial', order: 3 }), /at least 4/);
});
test('ZNE recovers the ideal value for exactly linear and exactly exponential synthetic noise', () => {
  const circuit = new Circuit(2, 2).add('ry', 0, [0.8]).add('cx', [0, 1]).add('rx', 1, [0.5]).add('cz', [0, 1]).add('ry', 0, [-0.3]).add('h', 1).measureAll();
  const base = 6;
  const ideal = (c) => { const p = SV.run(c, { shots: 0 }).probabilities; return p[0] + p[3] - p[1] - p[2]; };       // ⟨ZZ⟩
  const truth = ideal(circuit);
  ok(Math.abs(truth) > 0.1);
  const linear = (c) => ({ expectation: ideal(c) * (1 - 0.04 * gateCount(c) / base) });
  const out = M.zne(circuit, linear, { scales: [1, 2, 3], extrapolation: 'linear' });
  close(out.value, truth, 1e-10); close(out.unmitigated, truth * 0.96, 1e-10);
  deepEq(out.scales, [1, 2, 3]); eq(out.points.length, 3); eq(out.circuits.length, 3); ok(out.fit.curve.length === 41);
  const exponential = (c) => ideal(c) * Math.exp(-0.015 * gateCount(c));
  const e = M.zne(circuit, exponential, { scales: [1, 3, 5], extrapolation: 'exponential', asymptote: 0, fold: 'local' });
  close(e.value, truth, 1e-7);
  ok(Math.abs(e.unmitigated - truth) > 0.02 * Math.abs(truth), 'the unmitigated value is visibly biased');
  const free = M.zne(circuit, (c) => 0.05 + ideal(c) * Math.exp(-0.015 * gateCount(c)), { scales: [1, 3, 5, 7], extrapolation: 'exponential' });
  close(free.value, truth + 0.05, 1e-6, 'free-asymptote fit recovers a + b');
  const rich = M.zne(circuit, (c) => { const s = gateCount(c) / base; return ideal(c) * (1 - 0.05 * s + 0.004 * s * s); }, { scales: [1, 3, 5], extrapolation: 'richardson' });
  close(rich.value, truth, 1e-9);
  // counts-based runner with a parity observable (sampling noise only)
  const counts = M.zne(circuit, (c) => SV.run(c, { shots: 40000, seed: 3 }), { scales: [1, 3], observable: 'ZZ' });
  ok(Math.abs(counts.value - truth) < 0.03, `counts runner: ${counts.value} vs ${truth}`);
  throws(() => M.zne(new Circuit(1, 1).add('x', 0).measureAll(), linear, { scales: [1, 1.2] }), /same circuit/);
});

// ═════════════════════════════════════════════════════════════════════════════
suite('mitigation: readout, twirling, decoupling, post-selection');

const confusion = [[0.97, 0.06, 0.03, 0.94], [0.92, 0.10, 0.08, 0.90], [0.99, 0.02, 0.01, 0.98]];
/** Synthetic device: ideal distribution pushed through the confusion matrices; exact (fractional) or sampled counts. */
const noisyReadoutRunner = (shots, seed) => (circuit) => {
  const r = SV.run(circuit, { shots: 0 });
  const n = r.qubits, noisy = M.applyAssignment(r.probabilities, confusion.slice(0, n));
  const counts = {};
  if (!shots) noisy.forEach((p, i) => { if (p > 0) counts[bitstring(i, n)] = p * 1e6; });
  else { const idx = SV.sampleIndices(noisy, shots, L.rng(seed)); for (const i of idx) counts[bitstring(i, n)] = (counts[bitstring(i, n)] || 0) + 1; }
  return { counts };
};
const target = new Circuit(3, 3).add('ry', 0, [1.1]).add('cx', [0, 1]).add('ry', 2, [2.0]).add('cx', [1, 2]).measureAll();
const targetProbs = SV.run(target, { shots: 0 }).probabilities;

test('readout calibration recovers the assignment matrices', () => {
  const cal = M.calibrateReadout(3, noisyReadoutRunner(0));
  eq(cal.qubits, 3); eq(cal.circuits.length, 2);
  cal.matrices.forEach((m, q) => m.forEach((x, i) => close(x, confusion[q][i], 1e-12, `qubit ${q} entry ${i}`)));
  close(cal.readoutFidelity[1], 0.91, 1e-12);
  throws(() => M.calibrateReadout(2, () => 0.5), /\{ counts \}/);
});
test('readout mitigation recovers a known distribution (all three methods)', () => {
  const cal = M.calibrateReadout(3, noisyReadoutRunner(0));
  const measured = noisyReadoutRunner(0)(target).counts;
  const tv = (dict) => 0.5 * range(8).reduce((s, i) => s + Math.abs((dict[bitstring(i, 3)] || 0) - targetProbs[i]), 0);
  const total = Object.values(measured).reduce((a, b) => a + b, 0);
  const rawTv = tv(Object.fromEntries(Object.entries(measured).map(([k, v]) => [k, v / total])));
  ok(rawTv > 0.05, `the raw distribution is visibly distorted (TV ${rawTv})`);
  for (const method of ['inverse', 'least-squares', 'subspace']) {
    const out = M.mitigateReadout(measured, cal, { method });
    ok(tv(out.probabilities) < 1e-9, `${method}: TV ${tv(out.probabilities)}`);
    close(out.negativity, 0, 1e-9); eq(out.method, method);
    close(Object.values(out.probabilities).reduce((a, b) => a + b, 0), 1, 1e-9);
  }
  // finite shots: mitigation still helps a lot, and the outputs are valid distributions
  const calShots = M.calibrateReadout(3, noisyReadoutRunner(200000, 5));
  const sampled = noisyReadoutRunner(200000, 6)(target).counts;
  for (const method of ['inverse', 'least-squares']) {
    const out = M.mitigateReadout(sampled, calShots, { method });
    ok(tv(out.probabilities) < 0.01 && tv(out.probabilities) < rawTv / 5, `${method} with shots: TV ${tv(out.probabilities)} (raw ${rawTv})`);
    for (const p of Object.values(out.probabilities)) ok(p >= 0);
  }
});
test('quasi-probabilities are clipped to the nearest distribution', () => {
  const near = M.nearestProbabilityDistribution([0.6, 0.5, -0.07, -0.03]);
  deepEq(Array.from(near).map(x => Number(x.toFixed(12))), [0.55, 0.45, 0, 0]);
  // a deterministic outcome measured with few shots can over-correct: inverse gives negatives, least-squares does not
  const counts = { '00': 97, '01': 1, '10': 2 };
  const mats = [[0.9, 0.1, 0.1, 0.9], [0.9, 0.1, 0.1, 0.9]];
  const inv = M.mitigateReadout(counts, mats);
  ok(inv.negativity > 0 && Object.values(inv.quasi).some(x => x < 0));
  close(Object.values(inv.quasi).reduce((a, b) => a + b, 0), 1, 1e-12);
  for (const res of [inv, M.mitigateReadout(counts, mats, { method: 'least-squares' })]) {
    for (const p of Object.values(res.probabilities)) ok(p >= 0);
    close(Object.values(res.probabilities).reduce((a, b) => a + b, 0), 1, 1e-9);
    ok(res.probabilities['00'] > 0.97);
  }
  throws(() => M.mitigateReadout(counts, [[0.5, 0.5, 0.5, 0.5], [1, 0, 0, 1]]), /singular/);
  throws(() => M.mitigateReadout({ '000': 5 }, mats), /bits/);
});
test('Pauli-twirled circuits are unitary-equivalent to the original (cx, cz, ecr and more)', () => {
  const c = new Circuit(3).add('h', 0).add('cx', [0, 1]).add('t', 1).add('cz', [1, 2]).add('ry', 2, [0.4]).add('ecr', [2, 0]).add('cx', [2, 1]).add('rz', 0, [1.3]).add('cz', [0, 2]).add('ecr', [0, 1]);
  c.phase = 0.3;
  const u0 = SV.unitary(c);
  const instances = M.pauliTwirl(c, { instances: 24, seed: 11 });
  eq(instances.length, 24);
  const signatures = new Set();
  let nontrivial = 0, signFlips = 0;
  for (const inst of instances) {
    ok(L.frobeniusDistance(SV.unitary(inst.circuit), u0) < 1e-9, 'twirled unitary differs');
    eq(inst.twirls.length, 6);
    signatures.add(inst.twirls.map(t => t.before + t.after).join('|'));
    for (const t of inst.twirls) { if (t.before !== 'II') nontrivial++; if (t.sign < 0) signFlips++; }
    eq(inst.circuit.ops.filter(op => ['cx', 'cz', 'ecr'].includes(op.gate)).length, 6, 'two-qubit gates are untouched');
  }
  ok(signatures.size >= 23, 'instances are random'); ok(nontrivial > 100 && signFlips > 5, 'non-trivial Paulis and sign corrections are exercised');
  const more = new Circuit(2).add('h', 0).add('swap', [0, 1]).add('iswap', [0, 1]).add('cy', [0, 1]).add('dcx', [1, 0]);
  for (const inst of M.pauliTwirl(more, { instances: 12, seed: 2, gates: ['swap', 'iswap', 'cy', 'dcx'] })) ok(L.frobeniusDistance(SV.unitary(inst.circuit), SV.unitary(more)) < 1e-9);
  throws(() => M.pauliTwirl(new Circuit(2).add('ch', [0, 1]), { gates: ['ch'] }), /not a Clifford/);
  throws(() => M.pauliTwirl(new Circuit(2).add('cp', [0, 1], [0.3]), { gates: ['cp'] }), /parameter-free/);
  deepEq(M.pauliTwirl(c, { seed: 5 })[0].circuit.toJSON(), M.pauliTwirl(c, { seed: 5 })[0].circuit.toJSON());
});
test('dynamical decoupling fills idle windows without changing the unitary', () => {
  const c = new Circuit(3).add('h', 0).add('cx', [0, 1]);
  for (let k = 0; k < 5; k++) c.add('t', 1).add('sx', 2);
  c.add('cx', [0, 1]).add('cx', [1, 2]).add('rz', 0, [0.4]);
  const u0 = SV.unitary(c);
  // qubit 0 idles for 5 steps (fits both sequences); qubit 2 idles for 3 steps (fits X–X only)
  for (const [sequence, pulses, total] of [['XX', 2, 4], ['XY4', 4, 4]]) {
    const out = M.insertDD(c, { sequence });
    ok(L.frobeniusDistance(SV.unitary(out.circuit), u0) < 1e-9, `${sequence}: unitary changed`);
    eq(out.pulses, total); eq(out.sequence, sequence);
    const short = out.windows.find(w => w.qubit === 2);
    eq(short.length, 3); eq(short.start, 5); eq(short.filled, sequence === 'XX');
    const filled = out.windows.filter(w => w.filled && w.qubit === 0);
    eq(filled.length, 1); eq(filled[0].length, 5); eq(filled[0].start, 2);
    eq(new Set(filled[0].steps).size, pulses, 'pulses sit in distinct time steps');
    for (const s of filled[0].steps) ok(s >= 2 && s < 7 && out.schedule[s].pulses.some(p => p.qubit === 0));
    eq(gateCount(out.circuit), gateCount(c) + total);
    // every pulse is on a qubit that is idle in its step
    for (const step of out.schedule) for (const p of step.pulses) for (const i of step.ops) ok(!c.ops[i].qubits.includes(p.qubit));
  }
  eq(M.insertDD(c, { sequence: 'XX', minIdle: 6 }).pulses, 0);
  eq(M.insertDD(c, { sequence: 'XX', qubits: [1, 2] }).pulses, 2);
  eq(M.insertDD(c, { sequence: 'XX', qubits: [1] }).pulses, 0);
  const withBarriers = M.insertDD(c, { sequence: 'XY4', barriers: true }).circuit;
  ok(withBarriers.ops.some(op => op.gate === 'barrier') && L.frobeniusDistance(SV.unitary(withBarriers), u0) < 1e-9);
  // dynamic circuits keep their behaviour: teleportation still verifies
  const tele = M.insertDD(A.buildAlgorithm('teleportation'), { sequence: 'XX' }).circuit;
  for (const key of Object.keys(SV.run(tele, { shots: 200, seed: 4 }).counts)) eq(key[0], '0');
  throws(() => M.insertDD(c, { sequence: 'CPMG' }), /Unknown decoupling/);
});
test('parity post-selection and counts helpers', () => {
  const counts = { '0011': 40, '1100': 35, '0001': 5, '0111': 7, '1111': 13 };
  const out = M.postSelectParity(counts);
  deepEq(out.counts, { '0011': 40, '1100': 35, '1111': 13 }); eq(out.kept, 88); eq(out.discarded, 12); close(out.keptFraction, 0.88, 1e-12);
  eq(M.postSelectParity(counts, { parity: 1 }).kept, 12);
  eq(M.postSelectParity(counts, { bits: [0, 1], parity: 1 }).kept, 5);
  throws(() => M.postSelectParity(counts, { bits: [7] }), /outside/);
  eq(M.postSelect(counts, k => k.startsWith('1')).kept, 48);
  close(M.countsExpectation({ '00': 3, '11': 3, '01': 2 }), 0.5, 1e-12);
  close(M.countsExpectation({ '00': 3, '11': 3, '01': 2 }, 'ZI'), 0.25, 1e-12);
  deepEq(M.mergeCounts([{ '00': 1, '01': 2 }, { '01': 3 }]), { '00': 1, '01': 5 });
  // a GHZ state with a readout bit flip: post-selection on even parity removes the odd strings
  const noisy = { '000': 480, '111': 470, '001': 30, '011': 20 };
  const kept = M.postSelectParity(noisy, { bits: [0, 2], parity: 0 });
  deepEq(Object.keys(kept.counts).sort(), ['000', '111']);
});

// asynchronous runners: the same functions return Promises
const asyncOut = await M.zne(new Circuit(1, 1).add('ry', 0, [0.6]).add('rx', 0, [0.2]).measure(0, 0), async (c) => {
  const p = SV.run(c, { shots: 0 }).probabilities;
  return { expectation: (p[0] - p[1]) * (1 - 0.03 * gateCount(c)) };
}, { scales: [1, 3, 5] });
const asyncCal = await M.calibrateReadout(3, async (c) => noisyReadoutRunner(0)(c));
test('asynchronous runners are awaited (zne, calibrateReadout)', () => {
  const c = new Circuit(1).add('ry', 0, [0.6]).add('rx', 0, [0.2]);
  close(asyncOut.value, SV.expectationPauli(SV.evolve(c).state, 1, 'Z'), 1e-10);
  close(asyncCal.matrices[0][0], 0.97, 1e-12);
  ok(!(M.zne(new Circuit(1, 1).add('x', 0).add('h', 0).measure(0, 0), () => 0.5, { scales: [1, 3] }) instanceof Promise), 'synchronous runner → synchronous result');
});

done();
