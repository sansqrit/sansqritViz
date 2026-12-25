import { suite, test, ok, close, done } from '../harness.js';
import { cutSimulate, pauliPropagate, trackError } from '../../src/core/cutting.js';
import { evolve } from '../../src/core/statevector.js';
import { Circuit } from '../../src/core/circuit.js';
import { rng } from '../../src/core/linalg.js';

function random(seed, n, size) {
  const r = rng(seed), c = new Circuit(n, 0, 'r');
  c.phase = 0.3;
  const pool = [['h', 1, 0], ['t', 1, 0], ['rx', 1, 1], ['ry', 1, 1], ['u', 1, 3], ['cx', 2, 0], ['cz', 2, 0], ['rzz', 2, 1], ['swap', 2, 0], ['iswap', 2, 0]];
  while (c.ops.length < size) {
    const [g, k, p] = pool[Math.floor(r() * pool.length)];
    const perm = Array.from({ length: n }, (_, i) => i).sort(() => r() - 0.5);
    c.add(g, perm.slice(0, k), Array.from({ length: p }, () => r() * 6 - 3));
  }
  return c;
}
const expectation = (st, label) => {
  const n = label.length, c = new Circuit(n, 0, 'o'), out = Float64Array.from(st);
  for (let q = 0; q < n; q++) {
    const p = label[n - 1 - q], N = out.length / 2;
    if (p === 'I') continue;
    for (let i = 0; i < N; i++) {
      if (i & (1 << q)) continue;
      const a = 2 * i, b = 2 * (i | (1 << q)), [x0, y0, x1, y1] = [out[a], out[a + 1], out[b], out[b + 1]];
      if (p === 'X') { out[a] = x1; out[a + 1] = y1; out[b] = x0; out[b + 1] = y0; }
      if (p === 'Y') { out[a] = y1; out[a + 1] = -x1; out[b] = -y0; out[b + 1] = x0; }
      if (p === 'Z') { out[b] = -x1; out[b + 1] = -y1; }
    }
  }
  let v = 0; for (let i = 0; i < out.length; i++) v += st[i] * out[i];
  return v;
};

suite('circuit cutting and Pauli propagation');
test('cut amplitudes equal the full state vector', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const c = random(seed, 6, 16), st = evolve(c).state, r = cutSimulate(c, { split: 3, maxPaths: 1e6 });
    for (const a of r.amplitudes) { const i = parseInt(a.bitstring, 2); close(a.re, st[2 * i], 1e-9); close(a.im, st[2 * i + 1], 1e-9); }
    close(r.totalProbability, 1, 1e-9);
  }
});
test('a 30-qubit state splits into two 15-qubit halves', () => {
  const c = new Circuit(30, 0, 'ghz'); c.add('h', [0]);
  for (let q = 0; q < 29; q++) c.add('cx', [q, q + 1]);
  const r = cutSimulate(c, { split: 15 });
  ok(r.paths === 2, `paths ${r.paths}`);
  for (const a of r.amplitudes) close(a.p, 0.5, 1e-9);
});
test('propagation matches the state vector', () => {
  for (const seed of [7, 8, 9]) {
    const c = random(seed, 5, 25), st = evolve(c).state;
    for (const label of ['IIIIZ', 'ZZIII', 'XIYIZ']) close(pauliPropagate(c, { [label]: 1 }).value, expectation(st, label), 1e-9);
  }
});
test('truncation error stays inside the reported bound', () => {
  const c = random(11, 6, 40), exact = pauliPropagate(c, { IIIIZZ: 1 }).value;
  const t = pauliPropagate(c, { IIIIZZ: 1 }, { threshold: 0.02 });
  ok(!t.exact && Math.abs(t.value - exact) <= t.errorBound + 1e-12, `${Math.abs(t.value - exact)} > ${t.errorBound}`);
});
test('60-qubit GHZ correlator by propagation', () => {
  const c = new Circuit(60, 0, 'ghz'); c.add('h', [0]);
  for (let q = 0; q < 59; q++) c.add('cx', [q, q + 1]);
  close(pauliPropagate(c, { 'Z0 Z59': 1 }).value, 1, 1e-12);
  close(pauliPropagate(c, { Z0: 1 }).value, 0, 1e-12);
});
test('a Z error before H and CNOT spreads to XX', () => {
  const c = { qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };
  const seen = trackError(c, { qubit: 0, pauli: 'Z' }).steps.map(s => s.terms.map(t => t.pauli).join('+'));
  ok(seen.join(' ') === 'IZ IX XX', seen.join(' '));
});
done();
