// Writing an arbitrary unitary as gates, by recursion — and checking the circuit really is the
// matrix it came from, column by column.
import assert from 'node:assert/strict';
import { synthesizeUnitary, estimateCost, twoLevelFactors, sqrtUnitary2, unitarity, toRows, fromRows } from '../src/core/synthesis_recursive.js';
import { evolve } from '../src/core/statevector.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const seeded = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };

/** A unitary nobody chose: a product of random two-level rotations. */
function randomUnitary(d, seed) {
  const random = seeded(seed);
  const rows = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => ({ re: i === j ? 1 : 0, im: 0 })));
  for (let turn = 0; turn < 4 * d; turn++) {
    const i = Math.floor(random() * d);
    let j = Math.floor(random() * d);
    if (i === j) j = (i + 1) % d;
    const theta = random() * Math.PI, phi = random() * 2 * Math.PI, lam = random() * 2 * Math.PI;
    const g = [
      [{ re: Math.cos(theta), im: 0 }, { re: -Math.sin(theta) * Math.cos(lam), im: -Math.sin(theta) * Math.sin(lam) }],
      [{ re: Math.sin(theta) * Math.cos(phi), im: Math.sin(theta) * Math.sin(phi) }, { re: Math.cos(theta) * Math.cos(phi + lam), im: Math.cos(theta) * Math.sin(phi + lam) }],
    ];
    for (let k = 0; k < d; k++) {
      const a = rows[i][k], b = rows[j][k];
      rows[i][k] = { re: g[0][0].re * a.re - g[0][0].im * a.im + g[0][1].re * b.re - g[0][1].im * b.im, im: g[0][0].re * a.im + g[0][0].im * a.re + g[0][1].re * b.im + g[0][1].im * b.re };
      rows[j][k] = { re: g[1][0].re * a.re - g[1][0].im * a.im + g[1][1].re * b.re - g[1][1].im * b.im, im: g[1][0].re * a.im + g[1][0].im * a.re + g[1][1].re * b.im + g[1][1].im * b.re };
    }
  }
  return rows;
}

/** Rebuild the circuit's matrix with the project's own simulator and compare it to the target. */
function worstDifference(flat, n, out) {
  const d = 1 << n;
  let worst = 0;
  for (let col = 0; col < d; col++) {
    const start = new Float64Array(2 * d);
    start[2 * col] = 1;
    const amps = evolve({ qubits: n, ops: out.ops }, { initial: start }).state;
    const spin = { re: Math.cos(out.phase), im: Math.sin(out.phase) };
    for (let row = 0; row < d; row++) {
      const got = { re: amps[2 * row] * spin.re - amps[2 * row + 1] * spin.im, im: amps[2 * row] * spin.im + amps[2 * row + 1] * spin.re };
      worst = Math.max(worst, Math.hypot(got.re - flat[2 * (row * d + col)], got.im - flat[2 * (row * d + col) + 1]));
    }
  }
  return worst;
}

const qft = (n) => {
  const d = 1 << n, flat = [];
  for (let r = 0; r < d; r++) for (let k = 0; k < d; k++) { const a = 2 * Math.PI * r * k / d; flat.push(Math.cos(a) / Math.sqrt(d), Math.sin(a) / Math.sqrt(d)); }
  return flat;
};

check('the square root of a one-qubit unitary really squares back to it', () => {
  for (const m of [
    [[{ re: 0, im: 0 }, { re: 1, im: 0 }], [{ re: 1, im: 0 }, { re: 0, im: 0 }]],                       // X
    [[{ re: 1, im: 0 }, { re: 0, im: 0 }], [{ re: 0, im: 0 }, { re: -1, im: 0 }]],                      // Z
    [[{ re: Math.SQRT1_2, im: 0 }, { re: Math.SQRT1_2, im: 0 }], [{ re: Math.SQRT1_2, im: 0 }, { re: -Math.SQRT1_2, im: 0 }]], // H
    [[{ re: 1, im: 0 }, { re: 0, im: 0 }], [{ re: 0, im: 0 }, { re: Math.cos(0.7), im: Math.sin(0.7) }]], // a phase
  ]) {
    const r = sqrtUnitary2(m);
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      let s = { re: 0, im: 0 };
      for (let k = 0; k < 2; k++) s = { re: s.re + r[i][k].re * r[k][j].re - r[i][k].im * r[k][j].im, im: s.im + r[i][k].re * r[k][j].im + r[i][k].im * r[k][j].re };
      assert.ok(Math.hypot(s.re - m[i][j].re, s.im - m[i][j].im) < 1e-12, `the square root of this gate does not square back (${i},${j})`);
    }
  }
});

check('two-level factors multiply back to the matrix they came from', () => {
  const rows = randomUnitary(8, 11);
  assert.ok(unitarity(rows) < 1e-12, 'the fixture itself is unitary');
  const { factors, diagonal } = twoLevelFactors(rows);
  assert.ok(factors.length <= (8 * 7) / 2, `at most 28 factors for an 8×8, and this had ${factors.length}`);
  // U = G_1† … G_k† · D, which is what the synthesis then emits in that order
  const d = 8;
  let product = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => ({ re: i === j ? (diagonal[i] ? diagonal[i].re : 1) : 0, im: i === j ? (diagonal[i] ? diagonal[i].im : 0) : 0 })));
  // left-multiply D by the factors in the order the synthesis emits them
  for (const factor of factors) {
    const { i, j, matrix } = factor;
    for (let k = 0; k < d; k++) {
      const a = product[i][k], b = product[j][k];
      product[i][k] = { re: matrix[0][0].re * a.re - matrix[0][0].im * a.im + matrix[0][1].re * b.re - matrix[0][1].im * b.im, im: matrix[0][0].re * a.im + matrix[0][0].im * a.re + matrix[0][1].re * b.im + matrix[0][1].im * b.re };
      product[j][k] = { re: matrix[1][0].re * a.re - matrix[1][0].im * a.im + matrix[1][1].re * b.re - matrix[1][1].im * b.im, im: matrix[1][0].re * a.im + matrix[1][0].im * a.re + matrix[1][1].re * b.im + matrix[1][1].im * b.re };
    }
  }
  let worst = 0;
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) worst = Math.max(worst, Math.hypot(product[i][j].re - rows[i][j].re, product[i][j].im - rows[i][j].im));
  assert.ok(worst < 1e-10, `the factors rebuild the matrix (worst ${worst.toExponential(2)})`);
});

check('a two-qubit matrix comes out exactly, the way it always did', () => {
  const flat = fromRows(randomUnitary(4, 5));
  const out = synthesizeUnitary(flat, [0, 1]);
  const worst = worstDifference(flat, 2, out);
  assert.ok(worst < 1e-10, `two qubits: worst entry off by ${worst.toExponential(2)}`);
});

check('three qubits: the QFT and a matrix nobody chose', () => {
  const three = qft(3);
  const out = synthesizeUnitary(three, [0, 1, 2]);
  assert.ok(out.twoLevel <= 28);
  assert.ok(out.recursionDepth >= 2, 'the recursion really went down two levels of control');
  assert.ok(worstDifference(three, 3, out) < 1e-10, 'the QFT-3 matrix is reproduced exactly');

  const random = fromRows(randomUnitary(8, 23));
  const other = synthesizeUnitary(random, [0, 1, 2]);
  const worst = worstDifference(random, 3, other);
  assert.ok(worst < 1e-10, `a random 8×8: worst entry off by ${worst.toExponential(2)}`);
  console.log(`     QFT-3 in ${out.ops.length} ops, a random 8×8 in ${other.ops.length}, both exact to 1e-10`);
});

check('four qubits still comes out exact, and the cost is stated before it is paid', () => {
  const flat = fromRows(randomUnitary(16, 101));
  const estimate = estimateCost(4);
  assert.equal(estimate.twoLevelFactors, 120);
  assert.match(estimate.reading, /exponential in the qubit count/);
  const out = synthesizeUnitary(flat, [0, 1, 2, 3]);
  const worst = worstDifference(flat, 4, out);
  assert.ok(worst < 1e-9, `four qubits: worst entry off by ${worst.toExponential(2)}`);
  assert.match(estimateCost(7).reading, /write the operator as structure instead/);
  console.log(`     a random 16×16 in ${out.ops.length} ops, worst entry off by ${worst.toExponential(1)}`);
});

check('a matrix that is not unitary is refused, and says by how much', () => {
  const flat = fromRows(randomUnitary(8, 7));
  flat[0] += 0.3;
  assert.throws(() => synthesizeUnitary(flat, [0, 1, 2]), /this matrix is not unitary: U†U differs from the identity by/);
  assert.throws(() => toRows([1, 0, 0, 0], 4), /a 4×4 matrix needs 32 numbers, and this has 4/);
});

console.log(failures ? `${failures} recursive synthesis checks failed` : 'all 6 recursive synthesis checks passed');
process.exitCode = failures ? 1 : 0;
