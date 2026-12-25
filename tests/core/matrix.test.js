import { suite, test, ok, eq, close, throws, deepEq, done } from '../harness.js';
import { sha256, Sha256, toHex, fromHex, utf8 } from '../../src/core/sha256.js';
import * as M from '../../src/core/matrix_engine.js';
import { Circuit } from '../../src/core/circuit.js';
import { GATES } from '../../src/core/gates.js';
import * as L from '../../src/core/linalg.js';
import * as SV from '../../src/core/statevector.js';

const { SparseMatrix, SparseState, IR, MatrixEngine } = M;

/** Assert that fn throws an instance of `cls` (optionally matching `pattern`); returns the error. */
function throwsType(fn, cls, pattern) {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  if (!err) throw new Error(`expected ${cls.name}, nothing was thrown`);
  if (!(err instanceof cls)) throw new Error(`expected ${cls.name}, got ${err.name}: ${err.message}`);
  if (pattern && !pattern.test(err.message)) throw new Error(`"${err.message}" does not match ${pattern}`);
  return err;
}

/** Random rows×cols sparse complex matrix as { dense (interleaved), sparse }. */
function randomMatrix(rand, rows, cols, density, opts = {}) {
  const dense = new Float64Array(2 * rows * cols);
  for (let i = 0; i < rows * cols; i++) if (rand() < density) { dense[2 * i] = rand() * 2 - 1; dense[2 * i + 1] = rand() * 2 - 1; }
  return { dense, sparse: SparseMatrix.fromDense(dense, { rows, cols, ...opts }) };
}
/** Brute-force rectangular complex product: the independent reference. */
function refMul(a, b, m, k, n) {
  const out = new Float64Array(2 * m * n);
  for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) {
    let sr = 0, si = 0;
    for (let x = 0; x < k; x++) {
      const ar = a[2 * (i * k + x)], ai = a[2 * (i * k + x) + 1], br = b[2 * (x * n + j)], bi = b[2 * (x * n + j) + 1];
      sr += ar * br - ai * bi; si += ar * bi + ai * br;
    }
    out[2 * (i * n + j)] = sr; out[2 * (i * n + j) + 1] = si;
  }
  return out;
}
function maxDiff(a, b) { let w = 0; for (let i = 0; i < a.length; i++) w = Math.max(w, Math.abs(a[i] - b[i])); return w; }
const bytesEq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ─────────────────────────────────────────────────────────────────────────────
suite('sha256');
test('FIPS 180-4 / NIST vectors', () => {
  eq(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  eq(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  eq(sha256('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  eq(sha256('abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu'), 'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1');
  eq(sha256(new Uint8Array(1_000_000).fill(97)), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
});
test('incremental hashing equals one-shot at every split, incl. block boundaries', () => {
  const data = new Uint8Array(200).map((_, i) => (i * 37 + 11) & 255);
  const want = sha256(data);
  for (const cut of [0, 1, 55, 56, 63, 64, 65, 119, 128, 200]) eq(new Sha256().update(data.subarray(0, cut)).update(data.subarray(cut)).hex(), want, `split ${cut}`);
  for (const n of [55, 56, 57, 63, 64, 65]) eq(sha256(new Uint8Array(n)).length, 64);
  eq(sha256(new Uint8Array(55)), '02779466cdec163811d078815c633f21901413081449002f24aa3e80f0b88ef7');
  eq(sha256(new Uint8Array(64)), 'f5a5fd42d16a20302798ef6ed309979b43003d2320d9f0e8ea9831a92759fb4b');
});
test('hex and utf8 helpers', () => {
  ok(bytesEq(fromHex(toHex(Uint8Array.of(0, 1, 254, 255))), Uint8Array.of(0, 1, 254, 255)));
  ok(bytesEq(utf8('é€😀'), Uint8Array.of(0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80)));
  throws(() => fromHex('abc'), /hex/);
  throws(() => { const h = new Sha256(); h.digest(); h.update('x'); }, /after digest/);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('coefficient palette');
test('exact-byte interning, +0 vs −0, near-equal values stay distinct', () => {
  const p = new M.CoefficientPalette();
  const a = p.intern(0.5, -0.25);
  eq(p.intern(0.5, -0.25), a);
  ok(p.intern(0, 0) !== p.intern(-0, 0), '+0 and −0 are different scalars');
  ok(p.intern(0, 0) !== p.intern(0, -0));
  ok(p.intern(0.1 + 0.2, 0) !== p.intern(0.3, 0), '0.1+0.2 is not 0.3 bit for bit');
  ok(p.intern(1, 0) !== p.intern(0, 1), 're and im are not interchangeable');
  deepEq(p.get(a), [0.5, -0.25]);
  ok(Object.is(p.get(p.intern(-0, 0))[0], -0));
  ok(bytesEq(p.bytesOf(p.intern(1, 0)), Uint8Array.of(0, 0, 0, 0, 0, 0, 0xf0, 0x3f, 0, 0, 0, 0, 0, 0, 0, 0)), 'little-endian complex128 bytes');
});
test('NaN and Infinity are rejected', () => {
  const p = new M.CoefficientPalette();
  throwsType(() => p.intern(NaN, 0), M.ValidationError, /non-finite/);
  throwsType(() => p.intern(0, Infinity), M.ValidationError);
  throwsType(() => p.intern(-Infinity, 0), M.ValidationError);
  eq(p.size, 0);
  throwsType(() => SparseMatrix.fromTriplets([2, 2], [[0, 0, NaN]]), M.ValidationError);
});
test('statistics are honest: big saving on repeats, loss on unique values', () => {
  const rep = new M.CoefficientPalette();
  for (let i = 0; i < 4000; i++) rep.intern((i % 4) + 1, 0);
  const s = rep.stats();
  eq(s.entries, 4); eq(s.references, 4000); eq(s.dedupRatio, 1000); eq(s.codeBits, 2);
  eq(s.codedBytes, 64 + 1000); eq(s.denseBytes, 64000); eq(s.bytesSaved, 64000 - 1064);
  ok(s.equalityChecks >= 3996, 'every hash hit is followed by an equality check');
  const uniq = new M.CoefficientPalette(), r = L.rng(3);
  for (let i = 0; i < 1000; i++) uniq.intern(r(), r());
  const u = uniq.stats();
  eq(u.entries, 1000); eq(u.dedupRatio, 1);
  ok(u.bytesSaved < 0, `unique values must not show a saving (got ${u.bytesSaved})`);
});
test('many entries: growth and lookups stay exact', () => {
  const p = new M.CoefficientPalette(), ids = [];
  for (let i = 0; i < 5000; i++) ids.push(p.intern(i * 0.001, -i));
  for (let i = 0; i < 5000; i += 97) { eq(p.intern(i * 0.001, -i), ids[i]); deepEq(p.get(ids[i]), [i * 0.001, -i]); }
  eq(p.size, 5000);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('sparse matrices and classification');
test('constructors, canonical order, duplicates, zeros policy', () => {
  const m = SparseMatrix.fromTriplets([3, 4], [[2, 1, 5], [0, 3, [1, -1]], [0, 0, 2, 3], [1, 1, 0]]);
  deepEq(m.entries(), [[0, 0, 2, 3], [0, 3, 1, -1], [2, 1, 5, 0]]);
  eq(SparseMatrix.fromTriplets([3, 4], [[1, 1, 0]], { zeros: 'keep' }).nnz, 1);
  throwsType(() => SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [0, 0, 2]]), M.ValidationError, /duplicate/);
  deepEq(SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [0, 0, 2]], { duplicates: 'sum' }).entries(), [[0, 0, 3, 0]]);
  throwsType(() => SparseMatrix.fromTriplets([2, 2], [[2, 0, 1]]), M.ValidationError, /out of range/);
  throwsType(() => SparseMatrix.fromTriplets([0, 2], []), M.ValidationError);
  deepEq(m.get(0, 3), [1, -1]); deepEq(m.get(1, 1), [0, 0]); eq(m.slotOf(2, 1), 2); eq(m.slotOf(2, 2), -1);
});
test('dense / CSR / gate round trips', () => {
  const r = L.rng(5), { dense, sparse } = randomMatrix(r, 5, 7, 0.4);
  ok(maxDiff(sparse.toDense(), dense) === 0);
  const back = SparseMatrix.fromCSR(sparse.toCSR());
  eq(back.patternKey, sparse.patternKey); eq(back.valueDigest, sparse.valueDigest);
  const cx = SparseMatrix.fromGate({ gate: 'cx', qubits: [0, 1] });
  deepEq(cx.entries().map(e => [e[0], e[1]]), [[0, 0], [1, 3], [2, 2], [3, 1]]);
  ok(maxDiff(sparse.adjoint().adjoint().toDense(), dense) === 0);
  throwsType(() => sparse.toDense({ maxBytes: 100 }), M.ResourceLimitExceeded);
});
test('structural key and value digest are separate', () => {
  const a = SparseMatrix.fromTriplets([4, 4], [[0, 1, 1], [2, 3, 2]]);
  const b = SparseMatrix.fromTriplets([4, 4], [[2, 3, 7], [0, 1, 9]]);
  const c = SparseMatrix.fromTriplets([4, 4], [[0, 1, 1], [2, 2, 2]]);
  eq(a.patternKey, b.patternKey, 'same positions → same pattern key');
  ok(a.valueDigest !== b.valueDigest); ok(a.patternKey !== c.patternKey);
  eq(a.valueDigest, c.valueDigest, 'same slot values → same value digest, whatever the positions');
  ok(a.patternKey !== SparseMatrix.fromTriplets([4, 5], [[0, 1, 1], [2, 3, 2]]).patternKey, 'shape is part of the pattern key');
  eq(a.withValues([5, 6]).patternKey, a.patternKey);
});
test('classify: diagonal, permutation, monomial, dense, sparse', () => {
  const k = (m) => M.classify(m).kind;
  eq(k(GATES.z.u([])), 'diagonal'); eq(k(GATES.rz.u([0.3])), 'diagonal');
  ok(M.classify(L.identity(4)).isIdentity); ok(!M.classify(GATES.z.u([])).isIdentity);
  eq(k(GATES.x.u([])), 'permutation'); eq(k(SparseMatrix.fromGate({ gate: 'cx', qubits: [0, 1] })), 'permutation');
  eq(k(GATES.swap.u([])), 'permutation'); eq(k(GATES.y.u([])), 'monomial'); eq(k(GATES.iswap.u([])), 'monomial');
  eq(k(GATES.h.u([])), 'dense'); eq(k(GATES.rxx.u([0.4])), 'dense');
  eq(k(SparseMatrix.fromTriplets([8, 8], [[0, 1, 1], [0, 2, 1], [3, 3, 1]])), 'sparse');
  const c = M.classify(SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [0, 1, 0], [1, 1, 1]], { zeros: 'keep' }));
  eq(c.kind, 'diagonal'); eq(c.explicitZeros, 1); eq(c.nnz, 2);
  eq(k(SparseMatrix.permutation([2, 0, 1])), 'permutation');
  deepEq(SparseMatrix.permutation([2, 0, 1]).entries().map(e => [e[0], e[1]]), [[0, 1], [1, 2], [2, 0]]);
});
test('wide (2^500) coordinates and storage model', () => {
  const n = 1n << 500n;
  const m = SparseMatrix.fromTriplets([n, n], [[n - 1n, 0, 4], [0, 0, 3], [0, n - 1n, 2]]);
  ok(m.wide); deepEq(m.get(n - 1n, 0n), [4, 0]); deepEq(m.get(0, n - 1n), [2, 0]);
  throwsType(() => SparseMatrix.fromTriplets([n, n], [[n, 0, 1]]), M.ValidationError);
  throwsType(() => m.toDense(), M.ResourceLimitExceeded); throwsType(() => m.toCSR(), M.ResourceLimitExceeded);
  eq(m.storageBytes().indexBytes, 63);
  // specification worked example: 1000×1000 with 10,000 values of 2 distinct kinds
  const tr = [];
  for (let i = 0; i < 10000; i++) tr.push([Math.floor(i / 10), (i % 10) * 100 + (Math.floor(i / 10) % 100), i % 2 ? 1 : -1]);
  const s = SparseMatrix.fromTriplets([1000, 1000], tr).storageBytes();
  eq(s.dense, 16000064); eq(s.coo, 200064, 'K(V+2I)+H with I = 2 index bytes'); eq(s.distinctValues, 2);
  eq(s.dictionary, 10000 * 4 + 32 + 1250 + 64);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('symbolic sparse products');
test('2×2 executable demo (ME-059): terms are four integers, doubling A doubles C', () => {
  const a = SparseMatrix.fromDense([1, 0, 2, 0, 3, 0, 4, 0]), b = SparseMatrix.fromDense([5, 0, 6, 0, 7, 0, 8, 0]);
  const p = M.compileProduct(a, b);
  deepEq([...p.terms()], [[0, 0, 0, 0], [0, 0, 1, 2], [0, 1, 0, 1], [0, 1, 1, 3], [1, 0, 2, 0], [1, 0, 3, 2], [1, 1, 2, 1], [1, 1, 3, 3]]);
  deepEq(p.formulas(), { '0,0': 'A[0,0]*B[0,0] + A[0,1]*B[1,0]', '0,1': 'A[0,0]*B[0,1] + A[0,1]*B[1,1]', '1,0': 'A[1,0]*B[0,0] + A[1,1]*B[1,0]', '1,1': 'A[1,0]*B[0,1] + A[1,1]*B[1,1]' });
  deepEq(p.evaluate(a, b).entries(), [[0, 0, 19, 0], [0, 1, 22, 0], [1, 0, 43, 0], [1, 1, 50, 0]]);
  deepEq(p.evaluate(a.withValues([2, 4, 6, 8]), b).entries().map(e => e[2]), [38, 44, 86, 100]);
});
test('20 seeded random complex products match the dense reference (rectangular shapes)', () => {
  const r = L.rng(2024), engine = new MatrixEngine();
  for (let t = 0; t < 20; t++) {
    const m = 1 + Math.floor(r() * 9), k = 1 + Math.floor(r() * 9), n = 1 + Math.floor(r() * 9);
    const A = randomMatrix(r, m, k, 0.15 + 0.6 * r()), B = randomMatrix(r, k, n, 0.15 + 0.6 * r());
    const want = refMul(A.dense, B.dense, m, k, n);
    const got = engine.multiply(A.sparse, B.sparse);
    deepEq(got.shape, [m, n]);
    ok(maxDiff(got.toDense(), want) < 1e-13, `product ${t} differs`);
    ok(maxDiff(M.compileProduct(A.sparse, B.sparse).evaluate(A.sparse, B.sparse, { zeros: 'keep' }).toDense(), want) < 1e-13);
  }
  throwsType(() => M.compileProduct(SparseMatrix.identity(3), SparseMatrix.identity(4)), M.ValidationError, /inner dimensions/);
});
test('fingerprint: stable for equal structure, changes with pattern, shape, selection', () => {
  const a1 = SparseMatrix.fromTriplets([3, 3], [[0, 0, 1], [1, 2, 2]]), a2 = SparseMatrix.fromTriplets([3, 3], [[1, 2, -7], [0, 0, 0.5]]);
  const b = SparseMatrix.fromTriplets([3, 3], [[0, 1, 1], [2, 2, 1]]);
  const f = M.fingerprint(M.compileProduct(a1, b));
  eq(f, M.fingerprint(M.compileProduct(a2, b)), 'values do not enter the fingerprint');
  eq(f.length, 64);
  ok(f !== M.fingerprint(M.compileProduct(SparseMatrix.fromTriplets([3, 3], [[0, 0, 1], [1, 1, 2]]), b)));
  ok(f !== M.fingerprint(M.compileProduct(a1, b, { select: [[0, 1]] })));
  ok(M.fingerprint(M.compileProduct(a1, b, { select: [[0, 1], [1, 2]] })) === M.fingerprint(M.compileProduct(a1, b, { select: { entries: [[1, 2], [0, 1], [0, 1]] } })), 'selection is canonicalised');
});
test('a changed sparsity pattern is rejected until recompile; zero-valued slots rebind', () => {
  const a = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [0, 1, 2], [1, 1, 3]]), b = SparseMatrix.fromDense([1, 0, 1, 0, 1, 0, 1, 0]);
  const p = M.compileProduct(a, b);
  const moved = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [1, 0, 2], [1, 1, 3]]);
  throwsType(() => p.evaluate(moved, b), M.PatternMismatchError, /[Rr]ecompile/);
  throwsType(() => p.evaluate(SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [1, 1, 3]]), b), M.PatternMismatchError);
  ok(maxDiff(M.compileProduct(moved, b).evaluate(moved, b).toDense(), refMul(moved.toDense(), b.toDense(), 2, 2, 2)) === 0, 'recompiling works');
  // a slot bound to zero keeps its place and can be rebound to a non-zero value
  const zeroed = a.withValues([1, 0, 3]);
  eq(zeroed.nnz, 3); eq(zeroed.patternKey, a.patternKey);
  deepEq(p.evaluate(zeroed, b).toDense(), Float64Array.from([1, 0, 1, 0, 3, 0, 3, 0]));
  deepEq(p.evaluate(zeroed.withValues([1, 5, 3]), b).toDense(), Float64Array.from([6, 0, 6, 0, 3, 0, 3, 0]));
  throwsType(() => a.withValues([1, 2]), M.PatternMismatchError);
  throwsType(() => a.withValues([1, NaN, 3]), M.ValidationError);
});
test('deterministic accumulation in term order; cancellation leaves no stored value', () => {
  const a = SparseMatrix.fromDense([1e16, 0, 1, 0, -1e16, 0], { rows: 1, cols: 3 }), b = SparseMatrix.fromDense([1, 0, 1, 0, 1, 0], { rows: 3, cols: 1 });
  const p = M.compileProduct(a, b);
  const kept = p.evaluate(a, b, { zeros: 'keep' });
  eq(kept.vals[0], (1e16 * 1 + 1 * 1) + -1e16 * 1, 'summed strictly in (A slot, B slot) order');
  eq(kept.vals[0], 0); eq(kept.nnz, 1);
  eq(p.evaluate(a, b).nnz, 0, 'an output that cancels to zero is not stored');
  // reordering the same three terms would give 1: the plan must not do that
  ok((1e16 + -1e16) + 1 !== kept.vals[0]);
  const h = SparseMatrix.fromDense(GATES.h.u([]));
  const hh = M.compileProduct(h, h).evaluate(h, h);
  eq(hh.nnz, 2, 'H·H: off-diagonal terms cancel exactly'); close(hh.get(0, 0)[0], 1, 1e-15); close(hh.get(1, 1)[0], 1, 1e-15);
  // no last-write-wins: three paths into one output all count
  const ones = SparseMatrix.fromDense(new Float64Array(18).map((_, i) => (i % 2 ? 0 : 1)));
  deepEq(M.compileProduct(ones, ones).evaluate(ones, ones).get(1, 2), [3, 0]);
});
test('selected-output evaluation equals the full result and does less work', () => {
  const r = L.rng(77), A = randomMatrix(r, 12, 12, 0.4), B = randomMatrix(r, 12, 12, 0.4);
  const full = M.compileProduct(A.sparse, B.sparse), C = full.evaluate(A.sparse, B.sparse, { zeros: 'keep' });
  const want = [[0, 0], [3, 7], [11, 11], [5, 2]];
  const sel = M.compileProduct(A.sparse, B.sparse, { select: want });
  ok(sel.nTerms < full.nTerms, 'a selected plan holds fewer terms');
  const part = sel.evaluate(A.sparse, B.sparse, { zeros: 'keep' });
  for (const [i, j] of want) deepEq(part.get(i, j), C.get(i, j));
  ok(part.nnz <= want.length);
  const got = full.selected(A.sparse, B.sparse, want);
  for (const [i, j] of want) deepEq(got.get(`${i},${j}`), C.get(i, j));
  // rows / cols selection through the IR, with measured work
  const expr = IR.product(IR.matrixRef('A', A.sparse), IR.matrixRef('B', B.sparse));
  const p = M.plan(expr);
  const all = M.evaluateDetailed(p, { A: A.sparse, B: B.sparse }, { zeros: 'keep' });
  const row = M.evaluateDetailed(p, { A: A.sparse, B: B.sparse }, { select: { rows: [4] }, zeros: 'keep' });
  ok(row.report.work < all.report.work && row.report.work > 0, `row work ${row.report.work} vs full ${all.report.work}`);
  for (let j = 0; j < 12; j++) deepEq(row.value.get(4, j), all.value.get(4, j));
  ok(row.value.entries().every(e => e[0] === 4));
  const col = M.evaluate(p, { A: A.sparse, B: B.sparse }, { select: { rows: [1, 2], cols: [9] }, zeros: 'keep' });
  deepEq(col.entries().map(e => [e[0], e[1]]).filter(e => e[1] !== 9), []);
  deepEq(col.get(2, 9), all.value.get(2, 9));
  throwsType(() => full.selected(A.sparse, B.sparse, [[12, 0]]), M.ValidationError);
});
test('"explain C(i,j)" lists exactly the contributing terms (ME-051)', () => {
  const a = SparseMatrix.fromTriplets([3, 3], [[0, 0, 2], [0, 2, 3], [1, 1, 5]]), b = SparseMatrix.fromTriplets([3, 3], [[0, 1, 7], [2, 1, [0, 1]], [1, 0, 1]]);
  const p = M.compileProduct(a, b);
  const e = p.explain(0, 1, a, b);
  eq(e.status, 'retained'); eq(e.expression, 'A[0,0]*B[0,1] + A[0,2]*B[2,1]');
  deepEq(e.terms.map(t => [t.leftSlot, t.rightSlot]), [[0, 0], [1, 2]]);
  deepEq(e.value, [14, 3]); deepEq(e.value, p.evaluate(a, b).get(0, 1));
  eq(p.explain(2, 2).status, 'structural_zero'); eq(p.explain(2, 2).expression, '0');
  eq(M.compileProduct(a, b, { select: [[1, 0]] }).explain(0, 1).status, 'outside_plan');
  throwsType(() => p.explain(3, 0), M.ValidationError);
  const sp = M.plan(IR.product(IR.matrixRef('A', a), IR.matrixRef('B', b)));
  const se = M.explainEntry(sp, 0, 1, { A: a, B: b });
  eq(se.expression, 'A[0,0]*B[0,1] + A[0,2]*B[2,1]'); deepEq(se.value, [14, 3]);
});
test('wide products: 2^500 × 2^500 with a handful of terms', () => {
  const n = 1n << 500n;
  const a = SparseMatrix.fromTriplets([n, n], [[0, 0, 1], [0, n - 1n, 2]]), b = SparseMatrix.fromTriplets([n, n], [[0, 0, 3], [n - 1n, 0, 4]]);
  const p = M.compileProduct(a, b);
  eq(p.nTerms, 2, 'the 500-width coordinate fixture stores two terms');
  deepEq(p.evaluate(a, b).get(0, 0), [11, 0]);
  deepEq(p.evaluate(a.withValues([2, 3]), b).get(0, 0), [18, 0]);
  const x = SparseMatrix.fromTriplets([n, n], [[1n << 499n, 0, 1], [0, 1n << 499n, 1]]);   // X on bit 499 restricted to two columns
  deepEq(M.compileProduct(x, SparseMatrix.fromTriplets([n, 1], [[0, 0, 1]])).evaluate(x, SparseMatrix.fromTriplets([n, 1], [[0, 0, 1]])).entries().map(e => e.map(String)), [[String(1n << 499n), '0', '1', '0']]);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('MatrixIR, plans and explainPlan');
test('invalid shapes fail when the expression is built', () => {
  const a = IR.matrixRef('A', [2, 3]), b = IR.matrixRef('B', [4, 2]);
  throwsType(() => IR.product(a, b), M.ValidationError, /inner dimensions/);
  throwsType(() => IR.sum(a, b), M.ValidationError, /shape mismatch/);
  throwsType(() => IR.apply(a, IR.matrixRef('v', [3, 2])), M.ValidationError, /column vector/);
  throwsType(() => IR.trace(a), M.ValidationError, /square/);
  throwsType(() => IR.conjugate(a, 'sideways'), M.ValidationError);
  throwsType(() => IR.select(a, [[5, 0]]), M.ValidationError);
  throwsType(() => IR.product(IR.coefficientRef('c')), M.ValidationError);
  throwsType(() => IR.product(a, 'B*A'), M.ValidationError, /MatrixIR/);
  throwsType(() => M.plan(IR.product(b, a)), M.ValidationError, /no sparsity pattern/);
  deepEq(IR.product(b, a).shape, [4, 3]); deepEq(IR.tensor(a, b).shape, [8, 6]); deepEq(IR.adjoint(a).shape, [3, 2]);
  deepEq(IR.compose(a, IR.matrixRef('C', [5, 2])).shape, [5, 3]);
  eq(IR.shape(2, 3).kind, 'Shape'); eq(IR.index('k').kind, 'Index');
});
test('every node kind evaluates to the dense reference', () => {
  const r = L.rng(9), A = randomMatrix(r, 4, 4, 0.6), B = randomMatrix(r, 4, 4, 0.6), V = randomMatrix(r, 4, 1, 0.9);
  const a = IR.matrixRef('A', A.sparse), b = IR.matrixRef('B', B.sparse), v = IR.matrixRef('v', V.sparse);
  const vals = { A: A.sparse, B: B.sparse };
  const run = (e, extra = {}) => { const p = M.plan(e), all = { ...vals, ...extra }, use = {}; for (const k of [...Object.keys(p.operands), ...Object.keys(extra)]) use[k] = all[k]; return M.evaluate(p, use, { zeros: 'keep' }); };
  const AB = refMul(A.dense, B.dense, 4, 4, 4);
  ok(maxDiff(run(IR.product(a, b)).toDense(), AB) < 1e-14);
  ok(maxDiff(run(IR.compose(a, b)).toDense(), refMul(B.dense, A.dense, 4, 4, 4)) < 1e-14, 'compose(A, B) = B·A');
  ok(maxDiff(run(IR.sum(a, b, a)).toDense(), L.add(L.add(A.dense, B.dense), A.dense)) < 1e-14);
  ok(maxDiff(run(IR.adjoint(a)).toDense(), L.dagger(A.dense)) === 0);
  ok(maxDiff(run(IR.conjugate(a, 'conj')).toDense(), L.dagger(L.dagger(A.dense)).map((x, i) => (i % 2 ? -x : x))) === 0);
  ok(maxDiff(run(IR.tensor(a, b)).toDense(), L.kronLow(B.dense, A.dense)) < 1e-14, 'tensor(a, b) = kronLow(b, a)');
  ok(maxDiff(M.evaluate(M.plan(IR.apply(a, v)), { A: A.sparse, v: V.sparse }, { zeros: 'keep' }).toDense(), refMul(A.dense, V.dense, 4, 4, 1)) < 1e-14);
  const tr = L.trace(AB), got = run(IR.trace(IR.product(a, b))).get(0, 0);
  close(got[0], tr[0], 1e-13); close(got[1], tr[1], 1e-13);
  const scaled = run(IR.product(IR.coefficientRef('alpha'), a, b), { alpha: [0, 2] });
  ok(maxDiff(scaled.toDense(), L.scale(AB, 0, 2)) < 1e-14);
  ok(maxDiff(run(IR.product(a, b, a)).toDense(), refMul(AB, A.dense, 4, 4, 4)) < 1e-13, 'n-ary product keeps the order');
  ok(maxDiff(run(IR.product(IR.identity(4), a, IR.identity(4))).toDense(), A.dense) === 0);
  ok(maxDiff(run(IR.sum(a, IR.identity(4))).toDense(), L.add(A.dense, L.identity(4))) === 0);
  const sel = run(IR.select(IR.sum(a, b), { rows: [2] }));
  ok(sel.entries().every(e => e[0] === 2)); deepEq(sel.get(2, 1), [A.dense[2 * 9] + B.dense[2 * 9], A.dense[2 * 9 + 1] + B.dense[2 * 9 + 1]]);
});
test('bind: missing, extra and mismatching bindings are typed errors; raw slot values work', () => {
  const a = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [1, 1, 2]]), p = M.plan(IR.product(IR.matrixRef('A', a), IR.matrixRef('B', a)));
  throwsType(() => M.bind(p, { A: a }), M.ValidationError, /missing binding/);
  throwsType(() => M.bind(p, { A: a, B: a, C: a }), M.ValidationError, /unexpected/);
  throwsType(() => M.bind(p, { A: a, B: SparseMatrix.fromTriplets([2, 2], [[0, 1, 1], [1, 1, 2]]) }), M.PatternMismatchError);
  throwsType(() => M.bind(p, { A: a, B: [1, 2, 3] }), M.PatternMismatchError, /slots/);
  throwsType(() => M.bind(p, { A: a, B: [1, Infinity] }), M.ValidationError);
  deepEq(M.evaluate(p, { A: [3, 4], B: Float64Array.from([0, 1, 5, 0]) }).entries(), [[0, 0, 0, 3], [1, 1, 20, 0]]);
  const bound = M.bind(p, { A: a, B: a });
  deepEq(bound.slots, { total: 4, bound: 4 });
  deepEq(M.evaluate(bound).entries(), [[0, 0, 1, 0], [1, 1, 4, 0]]);
});
test('hash-consing: shared subexpressions are planned and computed once', () => {
  const r = L.rng(4), A = randomMatrix(r, 6, 6, 0.5), B = randomMatrix(r, 6, 6, 0.5);
  const ab = () => IR.product(IR.matrixRef('A', A.sparse), IR.matrixRef('B', B.sparse));
  eq(ab().key, ab().key); ok(ab().key !== IR.product(IR.matrixRef('B', B.sparse), IR.matrixRef('A', A.sparse)).key);
  const dag = new M.ExprDag(), x = dag.intern(ab()), y = dag.intern(ab());
  ok(x === y, 'structurally equal nodes become one object'); eq(dag.stats().internHits > 0, true);
  const p = M.plan(IR.sum(ab(), ab()));
  eq(p.nodes.filter(n => n.op === 'product').length, 1);
  const { value, report } = M.evaluateDetailed(p, { A: A.sparse, B: B.sparse }, { zeros: 'keep' });
  ok(maxDiff(value.toDense(), L.scale(refMul(A.dense, B.dense, 6, 6, 6), 2)) < 1e-13);
  eq(report.perNode.filter(n => p.nodes[n.id].op === 'product').length, 1);
  const tree = M.explainPlan(p, report);
  eq(tree.root.children.length, 2); eq(tree.root.children[1].ref, true); eq(tree.root.children[1].reuse, 'expression');
  eq(tree.root.children[0].sharedBy, 2);
});
test('plan fingerprint includes patterns, selection and template version; not values', () => {
  const a = SparseMatrix.fromTriplets([3, 3], [[0, 0, 1], [1, 2, 2]]), a2 = a.withValues([9, 9]), a3 = SparseMatrix.fromTriplets([3, 3], [[0, 0, 1], [2, 2, 2]]);
  const mk = (m, opts) => M.fingerprint(M.plan(IR.product(IR.matrixRef('A', m), IR.matrixRef('A', m)), opts));
  eq(mk(a), mk(a2)); ok(mk(a) !== mk(a3)); ok(mk(a) !== mk(a, { select: [[0, 0]] }));
  eq(M.plan(IR.matrixRef('A', a)).version, M.TEMPLATE_VERSION);
  const late = M.plan(IR.product(IR.matrixRef('A', [3, 3]), IR.matrixRef('B', [3, 3])), { patterns: { A: a, B: a } });
  ok(late.fingerprint() !== M.plan(IR.product(IR.matrixRef('A', [3, 3]), IR.matrixRef('B', [3, 3])), { patterns: { A: a, B: a3 } }).fingerprint());
});
test('explainPlan: JSON tree with reuse source, cache state, bound/unbound slots, estimated and actual work', () => {
  const r = L.rng(21), A = randomMatrix(r, 8, 8, 0.4), B = randomMatrix(r, 8, 8, 0.4);
  const engine = new MatrixEngine();
  const expr = () => IR.sum(IR.product(IR.matrixRef('A', A.sparse), IR.matrixRef('B', B.sparse)), IR.constant(SparseMatrix.identity(8)));
  const p1 = engine.plan(expr());
  const cold = engine.explainPlan(p1);
  JSON.parse(JSON.stringify(cold));
  eq(cold.planKind, 'StructuralPlan'); eq(cold.reuse.source, 'none'); eq(cold.reuse.cache, 'miss');
  eq(cold.root.kind, 'Sum'); eq(cold.root.children[0].kind, 'Product'); eq(cold.root.children[0].children[0].kind, 'MatrixRef');
  eq(cold.root.children[0].reuse, 'none'); eq(cold.root.children[0].cache, 'miss');
  const total = A.sparse.nnz + B.sparse.nnz + 8;
  deepEq(cold.totals.coefficientSlots, { total, bound: 8, unbound: total - 8 }, 'only the embedded constant is bound before binding');
  eq(cold.totals.actualWork, null); eq(cold.root.children[0].actualWork, null);
  eq(cold.root.children[0].estimatedWork, M.compileProduct(A.sparse, B.sparse).nTerms);
  ok(cold.operands.A.bound === false && cold.operands.A.nnz === A.sparse.nnz);
  const { report } = engine.evaluateDetailed(p1, { A: A.sparse, B: B.sparse });
  const ran = engine.explainPlan(p1, report);
  deepEq(ran.totals.coefficientSlots, { total, bound: total, unbound: 0 });
  eq(ran.root.children[0].actualWork, ran.root.children[0].estimatedWork);
  eq(ran.totals.actualWork, report.work); ok(ran.measured.numericMs >= 0);
  ok(typeof ran.root.children[0].nnzActual === 'number' && ran.root.children[0].nnzActual <= ran.root.children[0].nnzEstimate);
  // the same expression again: expression-cache hit
  const p2 = engine.plan(expr());
  eq(engine.explainPlan(p2).reuse.source, 'expression'); eq(engine.explainPlan(p2).reuse.cache, 'hit');
  eq(p2.fingerprint(), p1.fingerprint());
  // a different expression over the same operand patterns: the product kernel comes from the plan cache
  const p3 = engine.plan(IR.adjoint(IR.product(IR.matrixRef('X', A.sparse), IR.matrixRef('Y', B.sparse))));
  const t3 = engine.explainPlan(p3);
  eq(t3.reuse.source, 'none'); eq(t3.root.children[0].reuse, 'plan'); eq(t3.root.children[0].cache, 'hit');
  // selection reported; kernel-level plans explain too
  const ps = M.explainPlan(M.plan(IR.product(IR.matrixRef('A', A.sparse), IR.matrixRef('B', B.sparse)), { select: [[0, 0]] }));
  deepEq(ps.select, { entries: [[0, 0]] });
  eq(M.explainPlan(M.compileProduct(A.sparse, B.sparse)).root.children.length, 2);
  const lg = M.explainPlan(M.compileLocalGate(300, [299], GATES.h.u([]), { controls: [0] }));
  eq(lg.planKind, 'LocalGatePlan'); eq(lg.root.structure, 'general'); deepEq(lg.shape, ['2^300', '2^300']); eq(lg.totals.coefficientSlots.unbound, 4);
  // scalar reuse is reported for a bound leaf whose values were all in the palette already
  const one = engine.sparse([2, 2], [[0, 0, 1], [1, 1, 1]]), again = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [1, 1, 1]]);
  void one;
  const pl = engine.plan(IR.product(IR.matrixRef('P', again), IR.matrixRef('P', again)));
  eq(engine.explainPlan(engine.bind(pl, { P: again })).root.children[0].reuse, 'scalar');
});

// ─────────────────────────────────────────────────────────────────────────────
suite('local gate kernel vs the dense statevector simulator');
const FIXED = Object.values(GATES).filter(g => g.kind === 'unitary' && !g.variadic && g.nq > 0);
function randomCircuit(rand, n, len) {
  const c = new Circuit(n);
  const pick = (k, avoid = []) => { const pool = [...Array(n).keys()].filter(q => !avoid.includes(q)); const out = []; while (out.length < k) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]); return out; };
  for (let i = 0; i < len; i++) {
    const roll = rand();
    if (roll < 0.08 && n >= 4) { const k = 3 + Math.floor(rand() * Math.min(3, n - 2)); c.add(['mcx', 'mcz', 'mcp'][Math.floor(rand() * 3)], pick(k), []); if (c.ops[c.ops.length - 1].gate === 'mcp') c.ops[c.ops.length - 1].params = [rand() * 6 - 3]; continue; }
    if (roll < 0.14) { const qs = pick(1 + Math.floor(rand() * Math.min(2, n))); const u = SV.unitary(randomCircuit(rand, qs.length, 4)); c.ops.push({ gate: 'unitary', qubits: qs, matrix: Array.from(u) }); continue; }
    const pool = FIXED.filter(g => g.nq <= n);
    const g = pool[Math.floor(rand() * pool.length)];
    const qs = pick(g.nq), extra = {};
    if (rand() < 0.2 && n - g.nq >= 1) extra.controls = pick(1 + (rand() < 0.3 && n - g.nq >= 2 ? 1 : 0), qs);
    c.add(g.id, qs, g.params.map(() => rand() * 6.28 - 3.14), extra);
  }
  return c;
}
test('every fixed gate, on shuffled wires, matches the dense kernel', () => {
  const rand = L.rng(31), engine = new MatrixEngine();
  for (const g of FIXED) {
    const n = g.nq + 2, c = new Circuit(n);
    for (let q = 0; q < n; q++) c.add('u', q, [0.3 + q, 0.7 * q - 1, 0.2 * q]);   // generic product state
    const qs = [...Array(n).keys()].sort(() => rand() - 0.5).slice(0, g.nq);
    c.add(g.id, qs, g.params.map((_, i) => 0.37 + 0.41 * i));
    ok(maxDiff(engine.runCircuit(c).state.toDense(), SV.evolve(c).state) < 1e-12, `gate ${g.id} on [${qs}]`);
  }
});
test('40 random circuits (2–10 qubits; controls, variadic, custom unitaries) match the dense simulator', () => {
  const rand = L.rng(4242), engine = new MatrixEngine();
  const paths = { diagonal: 0, monomial: 0, general: 0 };
  for (let t = 0; t < 40; t++) {
    const n = 2 + (t % 9), c = randomCircuit(rand, n, 12 + Math.floor(rand() * 30));
    c.phase = rand();
    const res = engine.runCircuit(c);
    const want = SV.evolve(c).state;
    ok(maxDiff(res.state.toDense(), want) < 1e-10, `circuit ${t} (${n} qubits) differs by ${maxDiff(res.state.toDense(), want)}`);
    close(res.norm, 1, 1e-9);
    ok(maxDiff(res.probabilities, SV.probabilities(want)) < 1e-10);
    for (const k of Object.keys(paths)) paths[k] += res.engine.paths[k];
  }
  ok(paths.diagonal > 20 && paths.monomial > 20 && paths.general > 20, `all three kernel paths were exercised: ${JSON.stringify(paths)}`);
});
test('diagonal and permutation fast paths give one output per input', () => {
  const st = SparseState.from(6, [[5, [0.6, 0]], [40, [0, 0.8]]]);
  const z = M.applyGate(st, M.compileLocalGate(6, [0], GATES.t.u([])), GATES.t.u([]));
  eq(z.info.path, 'diagonal'); eq(z.size, 2); eq(z.info.work, 2);
  close(z.get(5)[0], 0.6 * Math.SQRT1_2); close(z.get(5)[1], 0.6 * Math.SQRT1_2); deepEq(z.get(40), [0, 0.8]);
  const sw = M.applyGate(st, M.compileLocalGate(6, [0, 5], GATES.swap.u([])), GATES.swap.u([]));
  eq(sw.info.path, 'monomial'); deepEq([...sw.amps.keys()].map(Number).sort((p, q) => p - q), [9, 36]);
  const h = M.applyGate(st, M.compileLocalGate(6, [1], GATES.h.u([])), GATES.h.u([]));
  eq(h.info.path, 'general'); eq(h.size, 4); eq(h.info.work, 4);
  eq(st.size, 2, 'the input state is not modified');
});
test('controls filter on control bits; pattern violations and bad wires are typed errors', () => {
  const x = GATES.x.u([]), plan = M.compileLocalGate(5, [4], x, { controls: [0, 2] });
  const out = M.applyGate(SparseState.from(5, [[0b00101, 1], [0b00001, 1], [0b10101, 1]]), plan, x);
  deepEq(out.entries().map(([k]) => Number(k)), [0b00001, 0b00101, 0b10101]);
  eq(out.info.work, 2, 'only the two states that satisfy both controls are touched');
  throwsType(() => M.applyGate(SparseState.basis(5), plan, GATES.h.u([])), M.PatternMismatchError, /outside the planned pattern/);
  ok(M.applyGate(SparseState.basis(5, 5n), plan, [0, 0, 0.5, 0, 0, 0, 0, 0]).size === 0, 'a zero in a planned slot rebinds (amplitude vanishes exactly)');
  throwsType(() => M.compileLocalGate(5, [1, 1], GATES.swap.u([])), M.ValidationError, /repeated/);
  throwsType(() => M.compileLocalGate(5, [1], x, { controls: [1] }), M.ValidationError);
  throwsType(() => M.compileLocalGate(5, [5], x), M.ValidationError); throwsType(() => M.compileLocalGate(501, [0], x), M.ValidationError);
  throwsType(() => M.compileLocalGate(0, [0], x), M.ValidationError); throwsType(() => M.compileLocalGate(5, [0, 1], x), M.ValidationError, /does not fit/);
  throwsType(() => M.compileLocalGate(12, [0, 1, 2, 3, 4, 5, 6, 7, 8], L.identity(512)), M.ValidationError);
  throwsType(() => M.applyGate(SparseState.basis(4), plan, x), M.ValidationError, /wires/);
  throwsType(() => new MatrixEngine().runCircuit(new Circuit(2, 1).add('h', 0).measure(0, 0).add('x', 1, [], { cond: { bits: [0], value: 1 } })), M.ValidationError, /static circuits only/);
});
test('8-wire local gate equals eight single-qubit gates', () => {
  let u = GATES.h.u([]);
  for (let q = 1; q < 8; q++) u = L.kronLow(u, q % 2 ? GATES.t.u([]) : GATES.sx.u([]));
  const c = new Circuit(9).add('x', 8).add('x', 3);
  const big = Circuit.from(c); big.ops.push({ gate: 'unitary', qubits: [0, 1, 2, 3, 4, 5, 6, 7], matrix: Array.from(u) });
  const small = Circuit.from(c).add('h', 0);
  for (let q = 1; q < 8; q++) small.add(q % 2 ? 't' : 'sx', q);
  ok(maxDiff(new MatrixEngine().runCircuit(big).state.toDense(), SV.evolve(small).state) < 1e-12);
});
test('measurement counts follow the sparse distribution and the clbit map', () => {
  const c = new Circuit(3, 2).add('h', 0).add('cx', [0, 2]).add('x', 1).measure(2, 0).measure(1, 1);
  const r = new MatrixEngine().runCircuit(c, { shots: 2000, seed: 5 });
  deepEq(Object.keys(r.counts).sort(), ['10', '11']);
  eq(r.counts['10'] + r.counts['11'], 2000); ok(Math.abs(r.counts['10'] - 1000) < 120);
  deepEq(new MatrixEngine().runCircuit(c, { shots: 2000, seed: 5 }).counts, r.counts, 'seeded');
  eq(r.backend, 'matrix-engine'); eq(r.measured, true); eq(r.dynamic, false); eq(r.clbits, 2);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('wide registers: structured states only');
test('300-wire GHZ has exactly two amplitudes of 1/√2', () => {
  const n = 300, c = new Circuit(n, n).add('h', 0);
  for (let q = 0; q < n - 1; q++) c.add('cx', [q, q + 1]);
  c.measureAll();
  const engine = new MatrixEngine(), r = engine.runCircuit(c, { shots: 100, seed: 3 });
  eq(r.support, 2); eq(r.engine.peakSupport, 2); eq(r.probabilities, null);
  const all = (1n << 300n) - 1n;
  deepEq(r.state.get(0n), [Math.SQRT1_2, 0]); deepEq(r.state.get(all), [Math.SQRT1_2, 0]); deepEq(r.state.get(1n), [0, 0]);
  deepEq(Object.keys(r.counts).sort(), ['0'.repeat(300), '1'.repeat(300)]);
  eq(r.memoryBytes, 2 * (38 + 16)); eq(r.engine.workUnits, 2 + 299, 'H: 2 terms; each CX touches only the one state whose control bit is 1');
  ok(r.notes.some(s => /not general 300-qubit simulation/.test(s)), 'the result is labelled as structured');
  eq(r.amplitudes.length, 2); eq(r.amplitudes[0].index.length > 80 || r.amplitudes[1].index.length > 80, true);
});
test('high bit positions 63, 64, 99, 127, 255, 499 (no 64-bit overflow)', () => {
  const x = GATES.x.u([]), h = GATES.h.u([]);
  for (const bit of [63, 64, 99, 127, 255, 499]) {
    const out = M.localFormula(500, [bit], x).evaluate({ 0: 1 });
    deepEq(out.entries().map(([k, a]) => [String(k), a]), [[String(1n << BigInt(bit)), [1, 0]]]);
  }
  const amp = M.localFormula(500, [499], h).evaluate({ 0: 1 }, h);
  eq(amp.size, 2); deepEq(amp.get(1n << 499n), [Math.SQRT1_2, 0]);
  throwsType(() => SparseState.basis(500, 1n << 500n), M.ValidationError);
  throwsType(() => amp.toDense(), M.ResourceLimitExceeded);
});
test('200-wire ripple-carry adder on basis states: exact sums, plus a two-branch superposition', () => {
  const n = 99, width = 2 * n + 2;
  eq(width, 200);
  const bw = (i) => 1 + 2 * i, aw = (i) => 2 + 2 * i, z = 2 * n + 1;
  const build = (a, b, superposeBit = -1) => {
    const c = new Circuit(width);
    for (let i = 0; i < n; i++) { if ((a >> BigInt(i)) & 1n) c.add('x', aw(i)); if ((b >> BigInt(i)) & 1n) c.add('x', bw(i)); }
    if (superposeBit >= 0) c.add('h', aw(superposeBit));
    const carry = (i) => (i === 0 ? 0 : aw(i - 1));
    for (let i = 0; i < n; i++) c.add('cx', [aw(i), bw(i)]).add('cx', [aw(i), carry(i)]).add('ccx', [carry(i), bw(i), aw(i)]);
    c.add('cx', [aw(n - 1), z]);
    for (let i = n - 1; i >= 0; i--) c.add('ccx', [carry(i), bw(i), aw(i)]).add('cx', [aw(i), carry(i)]).add('cx', [carry(i), bw(i)]);
    return c;
  };
  const index = (a, sum) => {
    let idx = 0n;
    for (let i = 0; i < n; i++) { if ((a >> BigInt(i)) & 1n) idx |= 1n << BigInt(aw(i)); if ((sum >> BigInt(i)) & 1n) idx |= 1n << BigInt(bw(i)); }
    if ((sum >> BigInt(n)) & 1n) idx |= 1n << BigInt(z);
    return idx;
  };
  const rand = L.rng(99), big = () => { let v = 0n; for (let i = 0; i < n; i++) if (rand() < 0.5) v |= 1n << BigInt(i); return v; };
  const engine = new MatrixEngine();
  const cases = [[big(), big()], [(1n << 99n) - 1n, 1n], [0n, 0n], [big(), big()]];
  for (const [a, b] of cases) {
    const r = engine.runCircuit(build(a, b));
    eq(r.support, 1);
    deepEq(r.state.entries().map(([k, v]) => [String(k), v]), [[String(index(a, a + b)), [1, 0]]], `${a} + ${b}`);
    eq(r.engine.paths.general, 0, 'a reversible circuit on a basis state never branches');
  }
  ok(engine.stats().plans.reused > 0, 'later additions reuse the gate plans of earlier ones');
  // a = a0 with bit 40 in superposition: two branches, each added exactly
  const a0 = big() & ~(1n << 40n), b0 = big();
  const r = engine.runCircuit(build(a0, b0, 40));
  eq(r.support, 2);
  const a1 = a0 | (1n << 40n);
  close(r.state.get(index(a0, a0 + b0))[0], Math.SQRT1_2, 1e-15); close(r.state.get(index(a1, a1 + b0))[0], Math.SQRT1_2, 1e-15);
  close(r.norm, 1, 1e-12);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('resource caps');
test('a wide Hadamard layer is refused with an estimate and alternatives', () => {
  const c = new Circuit(60);
  for (let q = 0; q < 60; q++) c.add('h', q);
  const engine = new MatrixEngine({ caps: { maxPositions: 4096 } });
  const e = throwsType(() => engine.runCircuit(c), M.ResourceLimitExceeded, /maxPositions/);
  eq(e.cap, 'maxPositions'); eq(e.limit, 4096); eq(e.code, 'SQ-400');
  eq(e.estimate.gateIndex, 12, '2^12 = 4096 fits; the 13th Hadamard does not');
  eq(e.estimate.supportBefore, 4096); eq(e.estimate.supportUpperBoundAtEnd, (1n << 60n).toString());
  eq(e.estimate.denseStateBytes, (16n << 60n).toString());
  ok(e.alternatives.length >= 2 && e.alternatives.some(a => /stabilizer/.test(a)));
  ok(/Use instead/.test(e.message));
  eq(DEFAULT().maxPositions, 100000);
  // default caps: 2^17 > 100,000 → refused as well, in bounded time
  throwsType(() => new MatrixEngine().runCircuit(c), M.ResourceLimitExceeded);
  // under the cap the same kind of circuit is fine and exact
  const small = new Circuit(10); for (let q = 0; q < 10; q++) small.add('h', q);
  const r = engine.runCircuit(small);
  eq(r.support, 1024); close(r.probabilities[777], 1 / 1024, 1e-15);
});
function DEFAULT() { return M.DEFAULT_CAPS; }
test('default caps are the documented conservative values', () => {
  deepEq({ ...M.DEFAULT_CAPS }, { maxPositions: 100000, maxTerms: 250000, maxBytes: 64 * 1024 * 1024, maxMs: 10000, maxWork: 5000000 });
  throwsType(() => M.resolveCaps({ maxTerms: -1 }), M.ValidationError);
  deepEq(new MatrixEngine({ caps: { maxTerms: 10 } }).stats().caps.maxTerms, 10);
});
test('adversarial fill-in (first column × first row) is refused before expansion with the exact term count', () => {
  const n = 600, col = [], row = [];
  for (let i = 0; i < n; i++) { col.push([i, 0, 1]); row.push([0, i, 1]); }
  const a = SparseMatrix.fromTriplets([n, n], col), b = SparseMatrix.fromTriplets([n, n], row);
  const e = throwsType(() => M.compileProduct(a, b), M.ResourceLimitExceeded, /maxTerms/);
  eq(e.estimate.terms, n * n, '1,200 inputs → 360,000 products'); eq(e.limit, 250000);
  ok(e.alternatives.some(s => /select/.test(s)));
  eq(M.compileProduct(a, b, { select: { rows: [5] } }).nTerms, n, 'selecting one row is feasible');
  eq(M.compileProduct(b, a).nTerms, n, 'the other order has a single output');
  deepEq(M.compileProduct(b, a).evaluate(b, a).entries(), [[0, 0, n, 0]]);
  throwsType(() => M.compileProduct(a, b, { caps: { maxPositions: 100 } }), M.ResourceLimitExceeded, /maxPositions/);
  throwsType(() => M.plan(IR.tensor(IR.matrixRef('A', a), IR.matrixRef('B', b))), M.ResourceLimitExceeded, /tensor/);
  { const w = 1n << 300n; throwsType(() => M.plan(IR.sum(IR.matrixRef('W', SparseMatrix.fromTriplets([w, w], [[0, 0, 1]])), IR.identity(w))), M.ResourceLimitExceeded, /identity/); }
  deepEq(M.plan(IR.product(IR.matrixRef('A', a), IR.identity(n))).nodes.length, 1, 'an identity factor is a rule, not a matrix');
});
test('time, work and byte caps raise ResourceLimitExceeded', () => {
  const r = L.rng(8), A = randomMatrix(r, 40, 40, 0.9), B = randomMatrix(r, 40, 40, 0.9);
  const p = M.plan(IR.product(IR.matrixRef('A', A.sparse), IR.matrixRef('B', B.sparse)));
  const e = throwsType(() => M.evaluate(p, { A: A.sparse, B: B.sparse }, { caps: { maxWork: 1000 } }), M.ResourceLimitExceeded, /maxWork/);
  ok(e.estimate.work > 1000);
  throwsType(() => M.plan(IR.product(IR.matrixRef('A', A.sparse), IR.matrixRef('B', B.sparse)), { maxBytes: 1000 }), M.ResourceLimitExceeded, /maxBytes/);
  const c = new Circuit(14); for (let q = 0; q < 14; q++) c.add('h', q); for (let i = 0; i < 400; i++) c.add('rx', i % 14, [0.1 * i]);
  const t0 = Date.now();
  const te = throwsType(() => new MatrixEngine().runCircuit(c, { caps: { maxMs: 30 } }), M.ResourceLimitExceeded, /maxMs/);
  ok(Date.now() - t0 < 3000, 'the time cap stops the run promptly'); eq(te.cap, 'maxMs');
  throwsType(() => M.applyGate(SparseState.from(3, [[0, 1], [1, 1], [2, 1]]), M.compileLocalGate(3, [2], GATES.h.u([])), GATES.h.u([]), { caps: { maxPositions: 2 } }), M.ResourceLimitExceeded);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('caches: accounting, admission, namespaces');
test('plan cache hit / miss accounting and LRU bound', () => {
  const r = L.rng(12), engine = new MatrixEngine({ maxPlans: 2 });
  const mats = [0, 1, 2, 3].map(() => randomMatrix(r, 6, 6, 0.5).sparse);
  engine.multiply(mats[0], mats[1]);
  deepEq([engine.stats().plans.compiled, engine.stats().plans.reused], [1, 0]);
  engine.multiply(mats[0].withValues(new Float64Array(2 * mats[0].nnz).fill(1)), mats[1]);
  deepEq([engine.stats().plans.compiled, engine.stats().plans.reused], [1, 1]);
  const p = engine.plan(mats[0], mats[1]);
  deepEq(p.provenance, { reuse: 'plan', cache: 'hit' });
  engine.multiply(mats[1], mats[2]); engine.multiply(mats[2], mats[3]);
  eq(engine.stats().plans.cached, 2); eq(engine.stats().plans.evictions, 1);
  deepEq(engine.plan(mats[0], mats[1]).provenance, { reuse: 'none', cache: 'miss' }, 'the evicted plan is recompiled, not invented');
  ok(engine.stats().work.units > 0 && engine.stats().cacheBytes > 0);
  engine.reset();
  deepEq([engine.stats().plans.compiled, engine.stats().plans.cached, engine.stats().scalars.entries], [0, 0, 0]);
});
test('runCircuit: block → plan → workflow reuse is counted per call; warm time is measured', () => {
  const engine = new MatrixEngine();
  const layer = (theta) => { const c = new Circuit(8); for (let q = 0; q < 8; q++) c.add('ry', q, [theta + q]); for (let q = 0; q < 7; q++) c.add('cz', [q, q + 1]); return c; };
  const r1 = engine.runCircuit(layer(0.3), { measureWarm: true });
  eq(r1.engine.gates, 15); eq(r1.engine.plansCompiled, 15); eq(r1.engine.plansReused, 0); eq(r1.engine.expressionHits, 0);
  eq(r1.engine.blockHits, 15, 'ry and cz patterns are in the seeded block library and serve every position');
  ok(r1.engine.coldMs > 0 && r1.engine.warmMs > 0); eq(r1.engine.scalarInterned > 0, true);
  const r2 = engine.runCircuit(layer(1.1));      // new angles, same structure
  eq(r2.engine.plansCompiled, 0); eq(r2.engine.plansReused, 15); eq(r2.engine.expressionHits, 1); eq(r2.engine.workflowHit, true);
  eq(r2.engine.blockHits, 0, 'the workflow hit skips block probes'); eq(r2.engine.coldMs, null); ok(r2.engine.warmMs > 0);
  ok(maxDiff(r2.state.toDense(), SV.evolve(layer(1.1)).state) < 1e-12, 'reuse never returns stale values');
  eq(r2.engine.workUnits, r1.engine.workUnits, 'reuse does not remove arithmetic');
  // a shifted circuit: blocks hit, plans for new positions compile
  const c3 = new Circuit(9); for (let q = 1; q < 9; q++) c3.add('ry', q, [0.2]);
  const r3 = engine.runCircuit(c3);
  eq(r3.engine.plansCompiled, 8); eq(r3.engine.blockHits, 8); eq(r3.engine.expressionHits, 0);
  // rx(0) is diagonal in value → a different structural block than rx(0.4)
  const unseeded = new MatrixEngine({ seedBlocks: false });
  const u1 = unseeded.runCircuit(new Circuit(3).add('rx', 0, [0.4]).add('rx', 1, [0.9]).add('rx', 2, [0]));
  eq(u1.engine.blockHits, 1); eq(unseeded.stats().blocks.misses, 2); eq(unseeded.stats().blocks.seeded, 0);
  const s = engine.stats();
  eq(s.workflows.hits, 2, 'the measureWarm pass and the second run'); ok(s.blocks.seeded > 5 && s.scalars.entries === r3.engine.paletteSize);
});
test('numeric session: same handle and zero work on the second call; changed inputs recompute', () => {
  const r = L.rng(15), engine = new MatrixEngine(), session = engine.numericSession('work_priority');
  const A = randomMatrix(r, 16, 16, 1), B = randomMatrix(r, 16, 16, 1), Cm = randomMatrix(r, 16, 16, 1);
  const expr = (a, b) => IR.sum(IR.product(IR.constant(a), IR.constant(b)), IR.constant(a));
  const first = session.evaluate(expr(A.sparse, B.sparse));
  ok(first.work >= 16 * 16 * 16 && first.misses === 2 && first.hits === 0);
  ok(maxDiff(first.value.toDense(), L.add(refMul(A.dense, B.dense, 16, 16, 16), A.dense)) < 1e-12);
  const second = session.evaluate(expr(A.sparse, B.sparse));
  ok(second.handle === first.handle, 'same bound expression → same handle'); eq(second.work, 0); eq(second.misses, 0); eq(second.hits, 1);
  ok(session.resolve(first.handle) === second.value || maxDiff(session.resolve(first.handle).toDense(), first.value.toDense()) === 0);
  // new values with the same pattern: structural plan reused, numeric result NOT reused
  const third = session.evaluate(expr(A.sparse.withValues(Cm.sparse.vals), B.sparse));
  ok(third.handle !== first.handle && third.work > 0);
  ok(maxDiff(third.value.toDense(), L.add(refMul(Cm.dense, B.dense, 16, 16, 16), Cm.dense)) < 1e-12, 'changing parameters never returns stale results');
  // a different root over a cached subexpression: only the new part is computed
  const partial = session.evaluate(IR.adjoint(IR.product(IR.constant(A.sparse), IR.constant(B.sparse))));
  eq(partial.work, 0); eq(partial.hits, 1); eq(partial.misses, 1);
  const st = session.stats();
  eq(st.policy, 'work_priority'); ok(st.hits >= 2 && st.admitted >= 3 && st.savedWork > 0 && st.entries >= 3);
  throwsType(() => engine.numericSession().resolve(first.handle), M.ValidationError, /foreign/);
  session.close(); throwsType(() => session.evaluate(expr(A.sparse, B.sparse)), M.ValidationError, /closed/);
});
test('admission rule: a result that saves less than its hashing cost is not cached', () => {
  const engine = new MatrixEngine(), session = engine.numericSession({ policy: 'lru' });
  const a = SparseMatrix.fromDense([1, 0, 2, 0, 3, 0, 4, 0]), b = SparseMatrix.fromDense([5, 0, 6, 0, 7, 0, 8, 0]);
  const e = () => IR.product(IR.constant(a), IR.constant(b));
  const one = session.evaluate(e()), two = session.evaluate(e());
  eq(one.work, 8); eq(two.work, 8, '8 multiply-adds < (128 input bytes / 4): recomputing is cheaper than caching');
  deepEq(two.value.entries(), [[0, 0, 19, 0], [0, 1, 22, 0], [1, 0, 43, 0], [1, 1, 50, 0]]);
  eq(session.stats().admitted, 0); eq(session.stats().rejectedUnprofitable, 2); eq(session.stats().hits, 0);
  eq(M.HASH_BYTES_PER_WORK_UNIT, 4);
  const always = engine.numericSession({ admission: 'always' });
  always.evaluate(e()); eq(always.evaluate(e()).work, 0);
  const off = engine.numericSession('disabled');
  off.evaluate(e()); eq(off.evaluate(e()).work, 8); eq(off.stats().entries, 0);
  throwsType(() => engine.numericSession('fastest'), M.ValidationError);
});
test('exact and approximate namespaces are separate; approximation reports and enforces its error', () => {
  const r = L.rng(33), engine = new MatrixEngine(), session = engine.numericSession({ admission: 'always' });
  const A = randomMatrix(r, 8, 8, 1), B = randomMatrix(r, 8, 8, 1);
  const e = () => IR.product(IR.constant(A.sparse), IR.constant(B.sparse));
  const exact = session.evaluate(e());
  eq(exact.error, 0); ok(/^exact\|/.test(exact.namespace));
  const approx = session.evaluate(e(), {}, { precision: 'complex64', tolerance: 1e-4 });
  ok(/^approx\|.*complex64.*tol=0.0001/.test(approx.namespace));
  ok(approx.work > 0, 'an exact result is never served for an approximate request (and vice versa)');
  ok(approx.handle !== exact.handle && approx.handle.namespace !== exact.handle.namespace);
  ok(approx.error > 0 && approx.error < 1e-4, `measured error ${approx.error}`);
  ok(maxDiff(approx.value.toDense(), exact.value.toDense()) > 0, 'single precision really differs');
  const approx2 = session.evaluate(e(), {}, { precision: 'complex64', tolerance: 1e-4 });
  eq(approx2.work, 0); eq(approx2.error, approx.error); ok(approx2.handle === approx.handle);
  const otherTol = session.evaluate(e(), {}, { precision: 'complex64', tolerance: 1e-3 });
  ok(otherTol.work > 0 && otherTol.handle !== approx.handle, 'the tolerance is part of the namespace');
  eq(session.evaluate(e()).work, 0, 'the exact entry is still there and still exact');
  ok(maxDiff(session.evaluate(e()).value.toDense(), refMul(A.dense, B.dense, 8, 8, 8)) < 1e-13);
  throwsType(() => session.evaluate(e(), {}, { precision: 'complex64', tolerance: 1e-12 }), M.ValidationError, /exceeds the tolerance/);
  throwsType(() => session.evaluate(e(), {}, { precision: 'complex64' }), M.ValidationError, /tolerance/);
  throwsType(() => session.evaluate(e(), {}, { tolerance: 1 }), M.ValidationError);
  throwsType(() => session.evaluate(e(), {}, { precision: 'float16', tolerance: 1 }), M.ValidationError);
});
test('NumericCache policies: LRU evicts oldest, work-priority keeps the more valuable entry', () => {
  const v = new Float64Array(8);
  const lru = new M.NumericCache({ policy: 'lru', admission: 'always', maxEntries: 2 });
  lru.admit('a', v, 64, 10, 0); lru.admit('b', v, 64, 10, 0); lru.get('a'); lru.admit('c', v, 64, 1, 0);
  ok(lru.get('a') && lru.get('c') && !lru.get('b'));
  const wp = new M.NumericCache({ policy: 'work_priority', admission: 'always', maxEntries: 2 });
  wp.admit('cheap', v, 64, 5, 0); wp.admit('dear', v, 64, 500, 0);
  eq(wp.admit('cheaper', v, 64, 1, 0), false, 'a less valuable result does not displace a more valuable one');
  eq(wp.admit('dearest', v, 64, 900, 0), true);
  ok(wp.get('dear') && wp.get('dearest') && !wp.get('cheap'));
  deepEq([wp.stats().evictions, wp.stats().rejectedBudget, wp.stats().entries], [1, 1, 2]);
  eq(new M.NumericCache({ maxBytes: 100 }).admit('big', v, 64, 1e9, 0), false);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('SQR1 / SQCSR1 codec and chunk store');
// Reference bytes produced by a scratch copy of the pure Python encode_row / manifest code (stdlib only).
const PY = {
  rowSmall: '535152310004000000040003000200000003000000000000f03f00000000000000000000000000000000000000000000f03f000000000000e0bf000000000000d03f084012',
  rowSingle: '53515231000300000001000300010000000100000000000004400000000000000000a000',
  rowNegZero: '5351523100020000000200010001000000020000000000000080000000000000f03f0000000000000000000000000000f03f8040',
  rowWide: '5351523101f40000000301f4000100000002000000000000f03f0000000000000000000000000000f0bf000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000067fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7040',
  clusteredSha: '77f64e81e61ecbc628fba945a1cbf58b9c71ceaf1f204dc97571ea0c701e0f27', clusteredLen: 182,
  a20RepeatedLen: 274, a20UniqueLen: 8850,
  m44Root: '6114724aad6f41f1e3e8a30567275511d5806ddebf032d7dc19f4a59cbe1935a',
  m44Manifest: '{"format":"SQCSR1","nnz":4,"rows":[["0",["d4e341bb695d2e599614731f136550ff2f89b0c8ef8b75131de1e4694fcfaf69"]],["2",["abc24ee65d11555c8f83df036ebcbf80bfc423b824bd91e5a43048b11fedac40"]],["3",["bf0e64c7f3f386cdab54bcb22e36570aea2bc1a17e3621840d4a75244e43c5c8"]]],"shape":["4","4"]}',
  wideRoot: '245a6a45e961272ffbf6c302e86ffe577084f311846339035b0519bf4b8a4de3',
  wideChunks: ['3994afa37186e9f816a6065de1178aa4c2d8fbba4030c6a0f88c76cea4b03b9b', '87c002ccf3310454e02712f02fc07b50ad10ecde0a0c4f65495270d979d83222'],
  chunkedRoot: '5cf7b46fb51efee534f9b1675f23035fcca1bc83fa2d0ecf49cc9679e3588c38', chunkedN: 3,
};
test('SQR1 bytes equal the Python reference layout', () => {
  eq(toHex(M.encodeSQR1({ columns: [0, 3, 4, 9], values: [1, [0, 1], 1, [-0.5, 0.25]], coordinateBits: 4 })), PY.rowSmall);
  eq(toHex(M.encodeSQR1({ columns: [5], values: [2.5], coordinateBits: 3 })), PY.rowSingle);
  eq(toHex(M.encodeSQR1({ columns: [1, 2], values: [[-0, 1], [0, 1]], coordinateBits: 2 })), PY.rowNegZero, '−0 and +0 components get separate dictionary entries');
  eq(toHex(M.encodeSQR1({ columns: [0n, (1n << 499n) + 7n, (1n << 500n) - 1n], values: [1, -1, 1], coordinateBits: 500 })), PY.rowWide);
  const cols = [], vals = [];
  for (let c = 0; c < 600; c += 3) { cols.push(c); vals.push((cols.length - 1) % 4 + 1); }
  const clustered = M.encodeSQR1({ columns: cols, values: vals, coordinateBits: 10 });
  eq(clustered.length, PY.clusteredLen); eq(sha256(clustered), PY.clusteredSha);
});
test('SQR1 round trips: random rows, wide coordinates, exact bytes', () => {
  const r = L.rng(64);
  for (const bits of [1, 7, 16, 64, 500]) for (let t = 0; t < 4; t++) {
    const limit = 1n << BigInt(bits), set = new Set();
    const count = bits === 1 ? 1 + (t % 2) : 1 + Math.floor(r() * 40);
    while (set.size < count) { let v = 0n; for (let b = 0; b < bits; b++) if (r() < 0.5) v |= 1n << BigInt(b); set.add(v % limit); }
    const columns = [...set].sort((x, y) => (x < y ? -1 : 1));
    const values = new Float64Array(2 * columns.length).map(() => (r() < 0.5 ? Math.round(r() * 3) + 1 : r() - 0.5));
    const raw = M.encodeSQR1({ columns, values, coordinateBits: bits }), back = M.decodeSQR1(raw);
    eq(back.coordinateBits, bits); deepEq(back.columns.map(String), columns.map(String));
    ok(bytesEq(new Uint8Array(back.values.buffer), new Uint8Array(values.buffer)), 'values are bit-exact');
    ok(bytesEq(M.encodeSQR1({ columns: back.columns, values: back.values, coordinateBits: bits }), raw), 'canonical: re-encoding is identical');
    eq(back.encodedBytes, raw.length);
  }
});
test('palette storage: large win on repeated values, almost none on unique values (A20 fixtures)', () => {
  const cols = Array.from({ length: 512 }, (_, i) => i);
  const repeated = M.encodeSQR1({ columns: cols, values: cols.map(i => (i % 4) + 1), coordinateBits: 16 });
  const unique = M.encodeSQR1({ columns: cols, values: cols.map(i => [i + 1, i / 7]), coordinateBits: 16 });
  eq(repeated.length, PY.a20RepeatedLen); eq(unique.length, PY.a20UniqueLen);
  const fixed = 512 * (2 + 16);
  eq(fixed, 9216); ok(repeated.length / fixed < 0.03, '274 of 9,216 bytes');
  ok(unique.length / fixed > 0.96, `unique values: ${unique.length} of ${fixed} bytes — the saving is the clustered index only`);
  const r = L.rng(500), wide = new Set();
  while (wide.size < 512) { let v = 0n; for (let b = 0; b < 500; b++) if (r() < 0.5) v |= 1n << BigInt(b); wide.add(v); }
  const wcols = [...wide].sort((x, y) => (x < y ? -1 : 1));
  const wraw = M.encodeSQR1({ columns: wcols, values: wcols.map((_, i) => [i + 1, i / 7]), coordinateBits: 500 });
  ok(wraw.length / (512 * (63 + 16)) > 0.99, `random 500-bit coordinates with unique values: ${wraw.length} vs ${512 * 79} bytes`);
});
test('SQR1 rejects invalid and non-canonical input', () => {
  throwsType(() => M.encodeSQR1({ columns: [3, 3], values: [1, 1], coordinateBits: 4 }), M.ValidationError, /ordering/);
  throwsType(() => M.encodeSQR1({ columns: [16], values: [1], coordinateBits: 4 }), M.ValidationError);
  throwsType(() => M.encodeSQR1({ columns: [1], values: [0], coordinateBits: 4 }), M.ValidationError, /zero/);
  throwsType(() => M.encodeSQR1({ columns: [1], values: [NaN], coordinateBits: 4 }), M.ValidationError);
  throwsType(() => M.encodeSQR1({ columns: [1], values: [1], coordinateBits: 501 }), M.ValidationError);
  throwsType(() => M.encodeSQR1({ columns: [], values: [], coordinateBits: 4 }), M.ResourceLimitExceeded);
  const good = fromHex(PY.rowSmall);
  const mutate = (i, v) => { const b = good.slice(); b[i] = v; return b; };
  throwsType(() => M.decodeSQR1(mutate(3, 0x32)), M.ValidationError, /schema/);          // magic SQR2
  throwsType(() => M.decodeSQR1(mutate(9, 5)), M.ValidationError);                         // count 5, payload for 4
  throwsType(() => M.decodeSQR1(good.subarray(0, good.length - 1)), M.ValidationError, /length/);
  throwsType(() => M.decodeSQR1(mutate(good.length - 1, 0x13)), M.ValidationError, /padding|order/);
  throwsType(() => M.decodeSQR1(good, { maxEntries: 3 }), M.ValidationError);
  throwsType(() => M.decodeSQR1(good, { maxBytes: 20 }), M.ResourceLimitExceeded);
  throwsType(() => M.decodeSQR1(new Uint8Array(4)), M.ResourceLimitExceeded);
  // duplicate dictionary entry: copy value 0 over value 1
  const dup = good.slice(); dup.set(dup.subarray(18, 34), 34);
  throwsType(() => M.decodeSQR1(dup), M.ValidationError, /duplicate/);
});
test('SQCSR1 manifest, chunk digests and root equal the Python reference', () => {
  const m = SparseMatrix.fromTriplets([4, 4], [[0, 0, 1], [0, 3, 2], [2, 1, [0, 1]], [3, 3, 1]]);
  const enc = M.encodeSQCSR1(m);
  eq(new TextDecoder().decode(enc.manifest), PY.m44Manifest); eq(enc.root, PY.m44Root);
  const n = 1n << 500n;
  const wide = M.encodeSQCSR1(SparseMatrix.fromTriplets([n, n], [[0, 0, 1], [0, n - 1n, 2], [n - 1n, 0, 3]]));
  eq(wide.root, PY.wideRoot); deepEq([...wide.chunks.keys()].sort(), PY.wideChunks);
  const tr = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) tr.push([r, c, (c % 2) + 1]);
  const chunked = M.encodeSQCSR1(SparseMatrix.fromTriplets([8, 8], tr), { chunkEntries: 3 });
  eq(chunked.root, PY.chunkedRoot); eq(chunked.chunks.size, PY.chunkedN);
  deepEq([chunked.stats.rows, chunked.stats.chunkRefs, chunked.stats.uniqueChunks], [8, 24, 3], '24 chunk references, 3 distinct chunks');
});
test('SQCSR1 round trips (bundle and manifest + chunks), incl. 2^500 dimensions', () => {
  const r = L.rng(71), { sparse } = randomMatrix(r, 30, 50, 0.3);
  for (const chunkEntries of [2048, 4]) {
    const enc = M.encodeSQCSR1(sparse, { chunkEntries });
    for (const back of [M.decodeSQCSR1(enc.bytes), M.decodeSQCSR1({ root: enc.root, manifest: enc.manifest, chunks: enc.chunks }), M.decodeSQCSR1({ manifest: enc.manifest, chunks: Object.fromEntries(enc.chunks) })]) {
      eq(back.patternKey, sparse.patternKey); eq(back.valueDigest, sparse.valueDigest); deepEq(back.shape, [30, 50]);
    }
  }
  const n = 1n << 500n, w = SparseMatrix.fromTriplets([n, n], [[0, 0, [1, -2]], [n - 1n, n - 1n, 0.5], [n - 1n, 5, -1]]);
  const wb = M.decodeSQCSR1(M.encodeSQCSR1(w).bytes);
  ok(wb.wide); deepEq(wb.entries().map(e => e.map(String)), w.entries().map(e => e.map(String)));
  const z = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [1, 1, 0]], { zeros: 'keep' });
  throwsType(() => M.encodeSQCSR1(z), M.ValidationError, /zero-valued/);
  eq(M.decodeSQCSR1(M.encodeSQCSR1(z, { zeroPolicy: 'drop' }).bytes).nnz, 1);
});
test('tampering is detected: chunk, manifest, bundle, missing chunk → IntegrityError', () => {
  const m = SparseMatrix.fromTriplets([4, 4], [[0, 0, 1], [0, 3, 2], [2, 1, [0, 1]], [3, 3, 1]]), enc = M.encodeSQCSR1(m);
  const key = [...enc.chunks.keys()][0];
  const badChunks = new Map(enc.chunks); const flipped = enc.chunks.get(key).slice(); flipped[20] ^= 1; badChunks.set(key, flipped);
  throwsType(() => M.decodeSQCSR1({ root: enc.root, manifest: enc.manifest, chunks: badChunks }), M.IntegrityError, /SHA-256/);
  const badManifest = enc.manifest.slice(); badManifest[badManifest.length - 4] = 0x35;   // shape "4" → "5"
  throwsType(() => M.decodeSQCSR1({ root: enc.root, manifest: badManifest, chunks: enc.chunks }), M.IntegrityError, /root manifest/);
  const less = new Map(enc.chunks); less.delete(key);
  throwsType(() => M.decodeSQCSR1({ root: enc.root, manifest: enc.manifest, chunks: less }), M.IntegrityError, /missing/);
  for (const pos of [10, 60, enc.bytes.length - 3]) { const b = enc.bytes.slice(); b[pos] ^= 0x40; throwsType(() => M.decodeSQCSR1(b), M.ValidationError); }
  { const b = enc.bytes.slice(); b[enc.bytes.length - 3] ^= 1; throwsType(() => M.decodeSQCSR1(b), M.IntegrityError); }
  throwsType(() => M.decodeSQCSR1(enc.bytes.subarray(0, enc.bytes.length - 5)), M.ValidationError, /truncated/);
  throwsType(() => M.decodeSQCSR1(new Uint8Array(60)), M.ValidationError, /bundle/);
  ok(M.decodeSQCSR1(enc.bytes).valueDigest === m.valueDigest, 'the untouched bundle still decodes');
});
test('ChunkStore: put / get / has by digest, deduplication, row reads, quota rollback, corruption', () => {
  const store = new M.ChunkStore();
  const raw = M.encodeSQR1({ columns: [1, 2], values: [1, 1], coordinateBits: 4 });
  const d = store.put(raw);
  eq(d, sha256(raw)); ok(store.has(d)); ok(bytesEq(store.get(d), raw)); eq(store.put(raw), d);
  deepEq([store.stats().chunks, store.stats().dedupHits, store.stats().bytesDeduped], [1, 1, raw.length]);
  throwsType(() => store.get('0'.repeat(64)), M.ValidationError); throwsType(() => store.get('xyz'), M.ValidationError);
  const tr = [];
  for (let r = 0; r < 50; r++) for (let c = 0; c < 10; c++) tr.push([r, c * 3, (c % 3) + 1]);     // 50 identical rows
  const m = SparseMatrix.fromTriplets([64, 64], tr);
  const before = store.stats();
  const root = store.putMatrix(m);
  eq(store.stats().chunks - before.chunks, 1, '50 identical rows are stored as one chunk');
  eq(store.putMatrix(m), root); eq(store.stats().roots, 1);
  ok(store.getMatrix(root).valueDigest === m.valueDigest && store.getMatrix(root).patternKey === m.patternKey);
  deepEq([...store.row(root, 7)].map(([c, v]) => [Number(c), v[0]]), tr.filter(t => t[0] === 7).map(t => [t[1], t[2]]));
  eq(store.row(root, 60).size, 0); throwsType(() => store.row(root, 64), M.ValidationError);
  const tiny = new M.ChunkStore({ maxBytes: 600 }), r2 = L.rng(2), bigM = randomMatrix(r2, 20, 20, 0.9).sparse;
  throwsType(() => tiny.putMatrix(bigM), M.ResourceLimitExceeded, /nothing was stored/);
  deepEq([tiny.stats().chunks, tiny.stats().roots, tiny.stats().logicalBytes], [0, 0, 0], 'all-or-nothing');
  store.chunks.get(d)[19] ^= 0xff;   // corrupt stored bytes behind the store's back
  throwsType(() => store.get(d), M.IntegrityError, /integrity/);
  const victim = [...store.chunks.keys()].find(k => k !== d); store.chunks.get(victim)[20] ^= 1;
  throwsType(() => store.getMatrix(root), M.IntegrityError); throwsType(() => store.row(root, 3), M.IntegrityError);
});
test('chunk formula plan over 2^500 × 2^500 stored matrices: 11, then 18 after rebinding (A20 example)', () => {
  const engine = new MatrixEngine(), store = engine.chunkStore(), n = 1n << 500n;
  const a = store.putMatrix(SparseMatrix.fromTriplets([n, n], [[0, 0, 1], [0, n - 1n, 2]]));
  const b = store.putMatrix(SparseMatrix.fromTriplets([n, n], [[0, 0, 3], [n - 1n, 0, 4]]));
  const plan = engine.chunkFormulaPlan(store, a, b, [[0, 0]]);
  deepEq(plan.terms.map(t => t.map(String)), [['0', '0', '0'], ['0', '0', String(n - 1n)]]);
  deepEq(plan.evaluate(store, a, b).get('0,0'), [11, 0]);
  const aNew = store.putMatrix(SparseMatrix.fromTriplets([n, n], [[0, 0, 2], [0, n - 1n, 3]]));
  deepEq(plan.evaluate(store, aNew, b).get('0,0'), [18, 0]);
  const moved = store.putMatrix(SparseMatrix.fromTriplets([n, n], [[0, 0, 2], [0, n - 2n, 3]]));
  throwsType(() => plan.evaluate(store, moved, b), M.PatternMismatchError, /recompile/);
  throwsType(() => engine.chunkFormulaPlan(store, a, b, [[n, 0]]), M.ValidationError);
  deepEq(engine.chunkFormulaPlan(store, a, b, [[5, 5]]).evaluate(store, a, b).get('5,5'), [0, 0]);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('benchmark and API map');
test('benchmark returns consistent, measured numbers', () => {
  const b = M.benchmark({ size: 96, density: 0.08, distinctValues: 4, repeats: 3, seed: 7 });
  JSON.parse(JSON.stringify(b));
  for (const k of ['engineCold', 'engineWarm', 'engineWarmFreshObjects', 'csr', 'dense']) { const s = b.timingsMs[k]; ok(s.samples === 3 && s.min <= s.median && s.median <= s.max && s.min >= 0, k); }
  ok(b.maxAbsError.engineVsCsr < 1e-12 && b.maxAbsError.engineVsDense < 1e-12, 'all three kernels agree');
  ok(b.terms >= b.nnzC && b.nnzA > 0 && b.nnzB > 0);
  const names = Object.keys(b.timingsMs);
  ok(names.includes(b.fastest)); for (const k of names) ok(b.timingsMs[b.fastest].median <= b.timingsMs[k].median, 'fastest really is the smallest median');
  close(b.ratios.warmOverCsr, b.timingsMs.engineWarm.median / b.timingsMs.csr.median, 1e-12);
  close(b.ratios.coldOverWarm, b.timingsMs.engineCold.median / b.timingsMs.engineWarm.median, 1e-12);
  eq(b.storageBytes.dictionaryEntries, 4); close(b.storageBytes.paletteOverRaw, b.storageBytes.paletteCoded / b.storageBytes.rawCoo, 1e-12);
  // same seed → same workload (timings differ, structure does not)
  const again = M.benchmark({ size: 96, density: 0.08, distinctValues: 4, repeats: 1, seed: 7 });
  deepEq([again.nnzA, again.nnzB, again.nnzC, again.terms, again.storageBytes], [b.nnzA, b.nnzB, b.nnzC, b.terms, b.storageBytes]);
  // negative control: unique random values → the dictionary cannot help the values
  const uniq = M.benchmark({ size: 96, density: 0.08, distinctValues: 0, repeats: 1, seed: 7 });
  eq(uniq.storageBytes.dictionaryEntries, uniq.nnzA);
  ok(uniq.storageBytes.paletteCoded > b.storageBytes.paletteCoded, 'unique values cost more bytes than 4 repeated ones');
  ok(uniq.storageBytes.paletteOverRaw > 1, 'short rows with unique values: the chunked palette format is LARGER than raw COO, and the benchmark says so');
  eq(M.benchmark({ size: 600, density: 0.002, repeats: 1 }).timingsMs.dense, null);
  throwsType(() => M.benchmark({ size: 1 }), M.ValidationError); throwsType(() => M.benchmark({ density: 0 }), M.ValidationError);
});
test('CSR and dense baselines are correct on their own', () => {
  const r = L.rng(19), A = randomMatrix(r, 9, 9, 0.5), B = randomMatrix(r, 9, 9, 0.5), want = refMul(A.dense, B.dense, 9, 9, 9);
  ok(maxDiff(M.denseMultiply(A.dense, B.dense, 9, 9, 9), want) < 1e-14);
  ok(maxDiff(SparseMatrix.fromCSR(M.csrMultiply(A.sparse.toCSR(), B.sparse.toCSR())).toDense(), want) < 1e-14);
});
test('PY_API_MAP names every Python entry point with an existing JS export', () => {
  for (const name of ['engine.plan', 'plan.formulas', 'plan.evaluate', 'engine.multiply', 'compile_product', 'compile_local_gate', 'apply_gate', 'engine.local_formula', 'engine.numeric_session', 'engine.chunk_formula_plan', 'explain_plan']) ok(typeof M.PY_API_MAP[name] === 'string', name);
  const e = new MatrixEngine();
  for (const fn of ['plan', 'multiply', 'compileProduct', 'compileLocalGate', 'applyGate', 'localFormula', 'numericSession', 'chunkFormulaPlan', 'explainPlan', 'runCircuit', 'stats', 'reset', 'evaluate', 'bind']) eq(typeof e[fn], 'function', fn);
  for (const fn of ['plan', 'formulas', 'evaluate', 'bind', 'fingerprint', 'explainPlan', 'explainEntry', 'compileProduct', 'compileLocalGate', 'applyGate', 'localFormula', 'chunkFormulaPlan', 'encodeSQR1', 'decodeSQR1', 'encodeSQCSR1', 'decodeSQCSR1', 'benchmark', 'classify']) eq(typeof M[fn], 'function', fn);
  ok(M.FORMULA_TEMPLATES.matmul.formula.includes('SUM(k'));
});

test('runCircuitPlain: plain JSON in and out, shared engine gives a measured warm run, typed errors as data', () => {
  const ghz = { qubits: 60, clbits: 60, ops: [{ gate: 'h', qubits: [0] }] };
  for (let q = 0; q < 59; q++) ghz.ops.push({ gate: 'cx', qubits: [q, q + 1] });
  for (let q = 0; q < 60; q++) ghz.ops.push({ gate: 'measure', qubits: [q], clbits: [q] });
  const cold = M.runCircuitPlain(ghz, { fresh: true, shots: 50, seed: 2 });
  ok(cold.ok); structuredClone(cold);
  eq(cold.result.support, 2); eq(cold.result.state, undefined); eq(cold.result.probabilities, null);
  eq(cold.result.engine.plansCompiled, 60); ok(cold.result.engine.coldMs > 0);
  deepEq(Object.keys(cold.result.counts).sort(), ['0'.repeat(60), '1'.repeat(60)]);
  const warm = M.runCircuitPlain(ghz, { shots: 50, seed: 2 });
  eq(warm.result.engine.plansCompiled, 0); eq(warm.result.engine.workflowHit, true); ok(warm.result.engine.warmMs > 0);
  deepEq(warm.result.counts, cold.result.counts); eq(warm.stats.workflows.hits, 1);
  eq(M.runCircuitPlain(ghz, { fresh: true, shots: 0 }).result.engine.plansCompiled, 60, 'fresh drops the caches');
  const small = M.runCircuitPlain({ qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] });
  ok(Array.isArray(small.result.probabilities)); close(small.result.probabilities[3], 0.5, 1e-12);
  const layer = { qubits: 40, clbits: 0, ops: Array.from({ length: 40 }, (_, q) => ({ gate: 'h', qubits: [q] })) };
  const bad = M.runCircuitPlain(layer, { caps: { maxPositions: 1024 } });
  eq(bad.ok, false); structuredClone(bad);
  eq(bad.error.name, 'ResourceLimitExceeded'); eq(bad.error.cap, 'maxPositions'); eq(bad.error.limit, 1024);
  eq(bad.error.estimate.gateIndex, 10); eq(bad.error.estimate.supportUpperBoundAtEnd, String(2 ** 40)); ok(bad.error.alternatives.length >= 2);
  const dyn = M.runCircuitPlain({ qubits: 1, clbits: 1, ops: [{ gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'x', qubits: [0] }] });
  eq(dyn.ok, false); eq(dyn.error.name, 'ValidationError'); ok(/statevector/.test(dyn.error.message));
});

done();