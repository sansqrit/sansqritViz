import { suite, test, ok, eq, close, throws, deepEq, done } from '../harness.js';
import { Circuit, toColumns, fromColumns, isCliffordOp } from '../../src/core/circuit.js';
import { GATES, opMatrix, resolveOp } from '../../src/core/gates.js';
import * as L from '../../src/core/linalg.js';
import * as SV from '../../src/core/statevector.js';
import { evalParam, freeSymbols, formatAngle } from '../../src/core/expr.js';

suite('expr');
test('arithmetic and constants', () => {
  close(evalParam('pi/2'), Math.PI / 2);
  close(evalParam('2*theta+0.5', { theta: 0.25 }), 1.0);
  close(evalParam('-pi**2'), -Math.PI * Math.PI);
  close(evalParam('cos(pi) + sqrt(4)'), 1);
  close(evalParam('1e-3 * 2'), 0.002);
});
test('free symbols and errors', () => {
  deepEq([...freeSymbols('a*pi + sin(b)')].sort(), ['a', 'b']);
  throws(() => evalParam('theta'), /Unbound/);
  throws(() => evalParam('2 +'), /end of expression/);
  throws(() => evalParam('alert(1)'), /Unknown function/);
});
test('formatAngle', () => { eq(formatAngle(Math.PI / 2), 'pi/2'); eq(formatAngle(-3 * Math.PI / 4), '-3*pi/4'); eq(formatAngle(0.3), '0.3'); });

suite('gate library');
test('every unitary gate matrix is unitary', () => {
  for (const g of Object.values(GATES)) {
    if (g.kind !== 'unitary' || g.variadic) continue;
    const params = g.params.map((_, i) => 0.37 + 0.41 * i);
    const m = opMatrix({ gate: g.id, qubits: [...Array(g.nq).keys()], params });
    ok(L.isUnitary(m), `${g.id} is not unitary`);
    eq(L.dim(m), 1 << g.nq, `${g.id} dimension`);
  }
});
test('every gate inverse really inverts', () => {
  for (const g of Object.values(GATES)) {
    if (g.kind !== 'unitary' || g.variadic) continue;
    const params = g.params.map((_, i) => 0.37 + 0.41 * i);
    const qubits = [...Array(g.nq).keys()];
    const m = opMatrix({ gate: g.id, qubits, params });
    const [iid, ip] = g.inv(params);
    const mi = opMatrix({ gate: iid, qubits, params: ip });
    ok(L.frobeniusDistance(L.mul(mi, m), L.identity(1 << g.nq)) < 1e-9, `${g.id} · ${iid} ≠ I`);
  }
});
test('known identities', () => {
  const h = GATES.h.u([]), x = GATES.x.u([]), z = GATES.z.u([]);
  ok(L.frobeniusDistance(L.mul(L.mul(h, x), h), z) < 1e-12, 'HXH = Z');
  const s = GATES.s.u([]), t = GATES.t.u([]);
  ok(L.frobeniusDistance(L.mul(t, t), s) < 1e-12, 'T² = S');
  ok(L.equalUpToPhase(GATES.rz.u([Math.PI / 2]), s).equal, 'RZ(π/2) ≅ S');
  ok(L.equalUpToPhase(GATES.u.u([Math.PI / 2, 0, Math.PI]), h).equal, 'U(π/2,0,π) = H');
  const sx = GATES.sx.u([]);
  ok(L.frobeniusDistance(L.mul(sx, sx), x) < 1e-12, '√X² = X');
  ok(L.equalUpToPhase(GATES.r.u([0.7, 0]), GATES.rx.u([0.7])).equal, 'R(θ,0) = RX(θ)');
  ok(L.equalUpToPhase(GATES.r.u([0.7, Math.PI / 2]), GATES.ry.u([0.7])).equal, 'R(θ,π/2) = RY(θ)');
});
test('cx matrix is little-endian with control first', () => {
  const m = opMatrix({ gate: 'cx', qubits: [0, 1] });
  // |q1 q0> : index 1 = control set → flips target → index 3
  eq(m[2 * (3 * 4 + 1)], 1); eq(m[2 * (1 * 4 + 3)], 1); eq(m[0], 1); eq(m[2 * (2 * 4 + 2)], 1);
});
test('ECR equals its Qiskit matrix', () => {
  const s = Math.SQRT1_2;
  const want = L.cmat(4, [0, s, 0, [0, s], s, 0, [0, -s], 0, 0, [0, s], 0, s, [0, -s], 0, s, 0]);
  ok(L.frobeniusDistance(GATES.ecr.u([]), want) < 1e-12);
});
test('zyz decomposition reconstructs random unitaries', () => {
  const r = L.rng(7);
  for (let k = 0; k < 50; k++) {
    const u = GATES.u.u([r() * Math.PI, r() * 6.28 - 3.14, r() * 6.28 - 3.14]);
    const ph = r() * 6.28;
    const v = L.scale(u, Math.cos(ph), Math.sin(ph));
    const d = L.zyz(v);
    const rec = L.scale(L.mul(L.mul(GATES.rz.u([d.phi]), GATES.ry.u([d.theta])), GATES.rz.u([d.lam])), Math.cos(d.phase), Math.sin(d.phase));
    ok(L.frobeniusDistance(rec, v) < 1e-9, 'zyz mismatch');
  }
});
test('resolveOp handles variadic and extra controls', () => {
  const a = resolveOp({ gate: 'mcx', qubits: [0, 1, 2, 3] });
  deepEq(a.controls, [0, 1, 2]); deepEq(a.targets, [3]);
  const b = resolveOp({ gate: 'h', qubits: [2], controls: [0] });
  deepEq(b.controls, [0]); deepEq(b.targets, [2]);
});

suite('circuit model');
test('builder, JSON round trip, stats', () => {
  const c = new Circuit(3, 3, 'ghz').add('h', 0).add('cx', [0, 1]).add('cx', [1, 2]).measureAll();
  c.validate();
  const d = Circuit.from(JSON.parse(JSON.stringify(c.toJSON())));
  deepEq(d.toJSON(), c.toJSON());
  const s = c.stats();
  eq(s.size, 3); eq(s.twoQubit, 2); eq(s.depth, 4, 'depth counts the measurement layer, as Qiskit does'); eq(s.measurements, 3); eq(s.clifford, true); eq(s.dynamic, false);
});
test('validate rejects bad circuits', () => {
  throws(() => new Circuit(2).add('cx', [0, 0]).validate(), /repeated qubit/);
  throws(() => new Circuit(2).add('h', 5).validate(), /out of range/);
  throws(() => new Circuit(2).add('rx', 0).validate(), /parameter/);
  throws(() => new Circuit(2).add('nope', 0).validate(), /unknown gate/);
});
test('symbolic parameters and bind', () => {
  const c = new Circuit(1).add('rx', 0, ['2*theta']).add('rz', 0, ['phi + pi']);
  deepEq(c.parameters(), ['phi', 'theta']);
  const b = c.bind({ theta: 0.5, phi: 0 });
  close(b.ops[0].params[0], 1); close(b.ops[1].params[0], Math.PI);
  throws(() => c.bind({ theta: 1 }), /Unbound/);
});
test('custom gates expand with parameter substitution and nesting', () => {
  const c = new Circuit(3);
  c.gates.ent = { qubits: 2, params: ['a'], ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: ['a/2'] }] };
  c.gates.twice = { qubits: 2, params: ['b'], ops: [{ gate: 'ent', qubits: [1, 0], params: ['b'] }, { gate: 'ent', qubits: [0, 1], params: ['2*b'] }] };
  c.add('twice', [2, 0], [0.4]);
  c.validate();
  const f = c.expand();
  eq(f.ops.length, 6);
  deepEq(f.ops[0].qubits, [0]); deepEq(f.ops[1].qubits, [0, 2]);
  close(f.bind().ops[2].params[0], 0.2); close(f.bind().ops[5].params[0], 0.4);
});
test('inverse composes to identity', () => {
  const c = new Circuit(3).add('h', 0).add('cx', [0, 1]).add('rzx', [1, 2], [0.3]).add('u', 2, [0.1, 0.2, 0.3]).add('ccx', [0, 1, 2]).add('iswap', [0, 2]).add('s', 1).add('x', 2, [], { controls: [0] });
  const both = c.clone();
  both.ops.push(...c.inverse().ops);
  ok(L.frobeniusDistance(SV.unitary(both), L.identity(8)) < 1e-9);
});
test('columns round trip preserves the unitary', () => {
  const c = new Circuit(3).add('h', 0).add('h', 2).add('cx', [0, 1]).add('t', 2).add('cz', [1, 2]).add('x', 0);
  const cols = toColumns(c);
  eq(cols.length, 3);
  const back = fromColumns(cols, c);
  ok(L.frobeniusDistance(SV.unitary(back), SV.unitary(c)) < 1e-12);
});
test('clifford detection', () => {
  ok(isCliffordOp({ gate: 'rz', qubits: [0], params: [Math.PI / 2] }));
  ok(!isCliffordOp({ gate: 'rz', qubits: [0], params: [0.3] }));
  ok(!isCliffordOp({ gate: 't', qubits: [0] }));
  ok(isCliffordOp({ gate: 'cp', qubits: [0, 1], params: [Math.PI] }));
});

suite('statevector simulator');
test('Bell state amplitudes, probabilities, counts', () => {
  const c = new Circuit(2, 2).add('h', 0).add('cx', [0, 1]).measureAll();
  const r = SV.run(c, { shots: 4000, seed: 11 });
  close(r.state[0], Math.SQRT1_2, 1e-12); close(r.state[6], Math.SQRT1_2, 1e-12);
  close(r.probabilities[0], 0.5, 1e-12); close(r.probabilities[3], 0.5, 1e-12);
  deepEq(Object.keys(r.counts).sort(), ['00', '11']);
  ok(Math.abs(r.counts['00'] - 2000) < 150, 'counts roughly balanced');
  eq(r.counts['00'] + r.counts['11'], 4000);
});
test('seeded runs are reproducible', () => {
  const c = new Circuit(3, 3).add('h', 0).add('h', 1).add('h', 2).measureAll();
  deepEq(SV.run(c, { seed: 5 }).counts, SV.run(c, { seed: 5 }).counts);
});
test('little-endian bit strings', () => {
  const c = new Circuit(3, 3).add('x', 0).measureAll();
  deepEq(SV.run(c, { shots: 10 }).counts, { '001': 10 });
  const d = new Circuit(2, 2).add('x', 1).measure(1, 0);
  deepEq(SV.run(d, { shots: 10 }).counts, { '01': 10 });
});
test('QFT of |0…0⟩ is uniform and unitary() is unitary', () => {
  const n = 4, c = new Circuit(n);
  for (let j = n - 1; j >= 0; j--) { c.add('h', j); for (let k = j - 1; k >= 0; k--) c.add('cp', [k, j], [Math.PI / (1 << (j - k))]); }
  const r = SV.run(c);
  for (let i = 0; i < 16; i++) close(r.probabilities[i], 1 / 16, 1e-12);
  ok(L.isUnitary(SV.unitary(c)));
});
test('Toffoli truth table and multi-controlled X', () => {
  for (let i = 0; i < 8; i++) {
    const c = new Circuit(3);
    for (let q = 0; q < 3; q++) if (i & (1 << q)) c.add('x', q);
    c.add('ccx', [0, 1, 2]);
    const p = SV.run(c).probabilities;
    const want = (i & 3) === 3 ? i ^ 4 : i;
    close(p[want], 1, 1e-12);
  }
  const m = new Circuit(5).add('x', 0).add('x', 1).add('x', 2).add('x', 3).add('mcx', [0, 1, 2, 3, 4]);
  close(SV.run(m).probabilities[31], 1, 1e-12);
});
test('expectation values', () => {
  const bell = SV.evolve(new Circuit(2).add('h', 0).add('cx', [0, 1])).state;
  close(SV.expectationPauli(bell, 2, 'ZZ'), 1); close(SV.expectationPauli(bell, 2, 'XX'), 1);
  close(SV.expectationPauli(bell, 2, 'YY'), -1); close(SV.expectationPauli(bell, 2, 'ZI'), 0);
  close(SV.expectation(bell, 2, { ZZ: 0.5, XX: 0.25, YY: 1 }), -0.25);
  const plusI = SV.evolve(new Circuit(1).add('h', 0).add('s', 0)).state;
  close(SV.expectationPauli(plusI, 1, 'Y'), 1);
});
test('Bloch vectors and entropy', () => {
  const st = SV.evolve(new Circuit(1).add('h', 0).add('s', 0)).state;
  const b = SV.blochVector(st, 1, 0);
  close(b.x, 0, 1e-12); close(b.y, 1, 1e-12); close(b.z, 0, 1e-12);
  const bell = SV.evolve(new Circuit(2).add('h', 0).add('cx', [0, 1])).state;
  close(SV.blochVector(bell, 2, 0).purity, 0.5, 1e-12);
  close(SV.qubitEntropy(bell, 2, 1), 1, 1e-12);
  const rho = SV.reducedDensity(bell, 2, [0]);
  close(rho[0], 0.5, 1e-12); close(rho[6], 0.5, 1e-12); close(rho[2], 0, 1e-12);
});
test('teleportation with feed-forward (dynamic circuit)', () => {
  const c = new Circuit(3, 3);
  c.add('ry', 0, [1.1]).add('rz', 0, [0.4]);                  // state to send
  c.add('h', 1).add('cx', [1, 2]);                            // Bell pair
  c.add('cx', [0, 1]).add('h', 0);
  c.measure(0, 0).measure(1, 1);
  c.add('x', 2, [], { cond: { bits: [1], value: 1 } });
  c.add('z', 2, [], { cond: { bits: [0], value: 1 } });
  ok(SV.isDynamic(c));
  const want = SV.blochVector(SV.evolve(new Circuit(1).add('ry', 0, [1.1]).add('rz', 0, [0.4])).state, 1, 0);
  const rand = L.rng(3);
  for (let k = 0; k < 8; k++) {
    const tr = SV.trajectory(c, rand);
    const got = SV.blochVector(tr.state, 3, 2);
    close(got.x, want.x, 1e-9); close(got.y, want.y, 1e-9); close(got.z, want.z, 1e-9);
  }
  const r = SV.run(c, { shots: 200, seed: 2 });
  eq(Object.values(r.counts).reduce((a, b) => a + b, 0), 200);
});
test('reset returns a qubit to |0⟩', () => {
  const c = new Circuit(1, 1).add('h', 0).reset(0).measure(0, 0);
  deepEq(SV.run(c, { shots: 50 }).counts, { '0': 50 });
});
test('Q-sphere nodes', () => {
  const ghz = SV.evolve(new Circuit(3).add('h', 0).add('cx', [0, 1]).add('cx', [1, 2]).add('z', 2)).state;
  const nodes = SV.qsphere(ghz, 3);
  eq(nodes.length, 2);
  close(nodes[0].z, 1); close(nodes[1].z, -1);
  close(nodes[1].phase, Math.PI, 1e-9); close(nodes[0].phase, 0, 1e-9);
});
test('hard qubit guard', () => { throws(() => SV.zeroState(40), /limited to/); });
test('unitary matches opMatrix for an op with extra controls', () => {
  const c = new Circuit(3).add('ry', 1, [0.9], { controls: [2, 0] });
  const m = opMatrix({ gate: 'ry', qubits: [1], params: [0.9], controls: [2, 0] }); // order: [1,2,0]
  // permute circuit qubits so local order [1,2,0] → compare by simulating the permuted circuit
  const p = new Circuit(3).add('ry', 0, [0.9], { controls: [1, 2] });
  ok(L.frobeniusDistance(SV.unitary(p), m) < 1e-12);
  ok(L.isUnitary(SV.unitary(c)));
});

done();
