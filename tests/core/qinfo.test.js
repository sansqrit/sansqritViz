import { suite, test, ok, eq, close, done } from '../harness.js';
import { Circuit } from '../../src/core/circuit.js';
import * as SV from '../../src/core/statevector.js';
import * as Q from '../../src/core/qinfo.js';
import { amplitudeDamping, depolarizing } from '../../src/core/noise.js';

const bell = () => { const c = new Circuit(2); c.add('h', 0).add('cx', [0, 1]); return c.toJSON(); };

suite('eigen-solver and measures');
test('eigh reconstructs random Hermitian matrices', () => {
  let x = 0.3;
  const r = () => ((x = (x * 9301 + 0.49297) % 1) - 0.5);
  for (const d of [2, 4, 8, 16]) {
    const H = new Float64Array(2 * d * d);
    for (let i = 0; i < d; i++) for (let j = i; j < d; j++) { const re = r(), im = i === j ? 0 : r(); H[2 * (i * d + j)] = re; H[2 * (i * d + j) + 1] = im; H[2 * (j * d + i)] = re; H[2 * (j * d + i) + 1] = -im; }
    const back = Q.funm(H, l => l);
    for (let i = 0; i < H.length; i++) close(back[i], H[i], 1e-9, `d=${d}`);
  }
});
test('Bell state: entropy, concurrence, negativity, Schmidt rank', () => {
  const rho = Q.densityOf(SV.evolve(bell()).state);
  close(Q.entropy(Q.partialTrace(rho, [0])), 1, 1e-9);
  close(Q.concurrence(rho), 1, 1e-6);
  close(Q.negativity(rho, [0]), 0.5, 1e-9);
  close(Q.mutualInformation(rho, [0], [1]), 2, 1e-9);
  close(Q.entanglementOfFormation(rho), 1, 1e-6);
  eq(Q.analyzeCircuit(bell()).schmidt.rank, 2);
});
test('fidelity and trace distance', () => {
  const a = Q.densityOf(Float64Array.of(1, 0, 0, 0)), b = Q.densityOf(Float64Array.of(Math.SQRT1_2, 0, Math.SQRT1_2, 0));
  close(Q.fidelity(a, b), 0.5, 1e-7); close(Q.traceDistance(a, b), Math.SQRT1_2, 1e-9);
});

suite('channels and Pauli algebra');
test('Choi → Kraus reproduces the superoperator', () => {
  const k = amplitudeDamping(0.3), k2 = Q.choiToKraus(Q.krausToChoi(k));
  const a = Q.krausToSuperop(k), b = Q.krausToSuperop(k2);
  for (let i = 0; i < a.length; i++) close(a[i], b[i], 1e-9);
});
test('depolarizing channel report', () => {
  const r = Q.channelReport(depolarizing(0.3));
  ok(r.completelyPositive); ok(r.tracePreservingError < 1e-9);
  close(r.ptm[1][1], r.ptm[3][3], 1e-9); ok(r.averageGateFidelity < 1 && r.averageGateFidelity > 0.5);
});
test('PauliSum multiplication matches matrices', () => {
  const a = Q.PauliSum.from({ XY: 0.5, ZI: -1 }), b = Q.PauliSum.from({ YY: 1, IZ: 2 });
  const m = a.mul(b).matrix();
  const A = a.matrix(), B = b.matrix(), d = 4;
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    let re = 0, im = 0;
    for (let k = 0; k < d; k++) { const x = 2 * (i * d + k), y = 2 * (k * d + j); re += A[x] * B[y] - A[x + 1] * B[y + 1]; im += A[x] * B[y + 1] + A[x + 1] * B[y]; }
    close(m[2 * (i * d + j)], re, 1e-12); close(m[2 * (i * d + j) + 1], im, 1e-12);
  }
  eq(Q.PauliSum.from({ ZZ: 1, ZI: 1, XX: 1 }).groups().length, 2);
});

suite('tomography and shadows');
test('state tomography recovers a Bell state', () => ok(Q.stateTomography(bell(), { shots: 4000 }).fidelity > 0.98));
test('process tomography of H', () => { const c = new Circuit(1); c.add('h', 0); ok(Math.abs(Q.processTomography(c.toJSON()).processFidelity - 1) < 0.03); });
test('classical shadows estimate Bell correlations', () => {
  const r = Q.classicalShadows(bell(), ['ZZ', 'XX', 'YY'], { snapshots: 6000 });
  for (const e of r.estimates) close(e.estimate, e.exact, 0.15, e.observable);
});

done();
