/**
 * Building any unitary out of gates a machine has, by recursion.
 *
 * The transpiler could already write one- and two-qubit matrices exactly (ZYZ and KAK). Past that
 * it refused: "Explicit unitary matrices on 3 qubits are not supported". This is the construction
 * that fills the gap, and it is honest about its price.
 *
 *   1. Any d×d unitary is a product of at most d(d−1)/2 two-level unitaries: ones that touch two
 *      basis states and leave the rest alone. Found here by Givens elimination — zero the entries
 *      below the diagonal one at a time, and whatever is left is the product in reverse.
 *   2. A two-level unitary on two basis states that differ in one bit is a single-qubit gate on
 *      that bit, controlled on every other qubit holding the pattern the two states share. States
 *      that differ in more than one bit are walked together along a Gray path of CNOTs first.
 *   3. A gate controlled on k qubits is built from a gate controlled on k−1, and the square root of
 *      itself: C^k(U) = C(V) · C^{k-1}(X) · C(V†) · C^{k-1}(X) · C^{k-1}(V), with V·V = U. That
 *      recursion is where the name of this file comes from, and it bottoms out in the two-qubit
 *      synthesis that already existed.
 *
 * The cost is exponential in the number of qubits — about 4^n gates — because writing down an
 * arbitrary unitary is itself exponential: a 5-qubit matrix has a million numbers in it. Nothing
 * here is a shortcut around that, and `estimateCost` says what it will be before you run it. This
 * is for teaching-scale unitaries, 2 to 5 qubits, where a matrix is the clearest way to say what
 * you mean. A structured operator should be written as structure, not as a matrix.
 */
import { synthesize1q, synthesize2q } from './transpiler.js';

const EPS = 1e-12;

/** Complex helpers on plain {re, im} pairs. Small, local, and no library. */
const c = {
  mul: (a, b) => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }),
  add: (a, b) => ({ re: a.re + b.re, im: a.im + b.im }),
  conj: (a) => ({ re: a.re, im: -a.im }),
  abs: (a) => Math.hypot(a.re, a.im),
};

/** A flat interleaved d×d matrix (the shape circuits use) as rows of {re, im}. */
export function toRows(flat, d) {
  if (flat.length !== 2 * d * d) throw new Error(`a ${d}×${d} matrix needs ${2 * d * d} numbers, and this has ${flat.length}`);
  const rows = [];
  for (let r = 0; r < d; r++) {
    const row = [];
    for (let k = 0; k < d; k++) row.push({ re: flat[2 * (r * d + k)], im: flat[2 * (r * d + k) + 1] });
    rows.push(row);
  }
  return rows;
}

export const fromRows = (rows) => {
  const flat = [];
  for (const row of rows) for (const z of row) flat.push(z.re, z.im);
  return flat;
};

/** Is this really a unitary? Said with the number, not with a yes. */
export function unitarity(rows) {
  const d = rows.length;
  let worst = 0;
  for (let i = 0; i < d; i++) {
    for (let j = 0; j < d; j++) {
      let sum = { re: 0, im: 0 };
      for (let k = 0; k < d; k++) sum = c.add(sum, c.mul(c.conj(rows[k][i]), rows[k][j]));
      worst = Math.max(worst, c.abs({ re: sum.re - (i === j ? 1 : 0), im: sum.im }));
    }
  }
  return worst;
}

/**
 * Givens elimination: U = G_1 · G_2 · … · G_m, each G a two-level unitary.
 * Returned in the order they are applied to a state (first in the list acts first).
 */
export function twoLevelFactors(rows) {
  const d = rows.length;
  const work = rows.map((row) => row.map((z) => ({ ...z })));
  const factors = [];
  for (let col = 0; col < d - 1; col++) {
    for (let row = d - 1; row > col; row--) {
      const a = work[row - 1][col], b = work[row][col];
      if (c.abs(b) < EPS) continue;
      const norm = Math.hypot(c.abs(a), c.abs(b));
      // the 2×2 rotation that puts all of the weight on the upper row
      const g = [
        [{ re: a.re / norm, im: -a.im / norm }, { re: b.re / norm, im: -b.im / norm }],
        [{ re: -b.re / norm, im: -b.im / norm }, { re: a.re / norm, im: a.im / norm }],
      ];
      // apply it to the two rows
      for (let k = 0; k < d; k++) {
        const upper = work[row - 1][k], lower = work[row][k];
        work[row - 1][k] = c.add(c.mul(g[0][0], upper), c.mul(g[0][1], lower));
        work[row][k] = c.add(c.mul(g[1][0], upper), c.mul(g[1][1], lower));
      }
      // what we applied has to be undone when rebuilding U, so keep its inverse
      factors.push({ i: row - 1, j: row, matrix: [[c.conj(g[0][0]), c.conj(g[1][0])], [c.conj(g[0][1]), c.conj(g[1][1])]] });
    }
  }
  // whatever is left on the diagonal is a phase on each basis state
  const diagonal = [];
  for (let i = 0; i < d; i++) diagonal.push(work[i][i]);
  return { factors: factors.reverse(), diagonal };
}

/** The square root of a 2×2 unitary, through its rotation axis rather than its eigenvectors. */
export function sqrtUnitary2(m) {
  // split off the global phase so what is left turns on an axis
  const det = { re: m[0][0].re * m[1][1].re - m[0][0].im * m[1][1].im - (m[0][1].re * m[1][0].re - m[0][1].im * m[1][0].im),
    im: m[0][0].re * m[1][1].im + m[0][0].im * m[1][1].re - (m[0][1].re * m[1][0].im + m[0][1].im * m[1][0].re) };
  const alpha = Math.atan2(det.im, det.re) / 2;
  const phase = { re: Math.cos(-alpha), im: Math.sin(-alpha) };
  const v = m.map((row) => row.map((z) => c.mul(z, phase)));

  const cosHalf = (v[0][0].re + v[1][1].re) / 2;
  const axis = [-(v[0][1].im + v[1][0].im) / 2, (v[1][0].re - v[0][1].re) / 2, (v[1][1].im - v[0][0].im) / 2];
  const sinHalf = Math.hypot(...axis);
  const omega = 2 * Math.atan2(sinHalf, cosHalf);
  const n = sinHalf < EPS ? [0, 0, 1] : axis.map((x) => x / sinHalf);

  const cq = Math.cos(omega / 4), sq = Math.sin(omega / 4);
  const half = { re: Math.cos(alpha / 2), im: Math.sin(alpha / 2) };
  // cos(ω/4)·I − i·sin(ω/4)·(n·σ), then the half of the phase we took off
  const root = [
    [{ re: cq, im: -n[2] * sq }, { re: -n[1] * sq, im: -n[0] * sq }],
    [{ re: n[1] * sq, im: -n[0] * sq }, { re: cq, im: n[2] * sq }],
  ].map((row) => row.map((z) => c.mul(z, half)));
  return root;
}

const dagger2 = (m) => [[c.conj(m[0][0]), c.conj(m[1][0])], [c.conj(m[0][1]), c.conj(m[1][1])]];

/**
 * C(U) as a 4×4 matrix on local qubits [control, target].
 * The first listed qubit is the low bit of the matrix index here, the same way the `unitary` gate
 * reads one, so the controlled block sits on the odd indices.
 */
function controlled4(m) {
  const flat = new Array(32).fill(0);
  const put = (r, k, z) => { flat[2 * (r * 4 + k)] = z.re; flat[2 * (r * 4 + k) + 1] = z.im; };
  put(0, 0, { re: 1, im: 0 });
  put(2, 2, { re: 1, im: 0 });
  put(1, 1, m[0][0]); put(1, 3, m[0][1]);
  put(3, 1, m[1][0]); put(3, 3, m[1][1]);
  return flat;
}

/** A gate on one qubit, controlled on `controls`, built from the same gate on fewer controls. */
export function controlledGate(m, controls, target, { basis = 'universal', depth = 0 } = {}) {
  if (!controls.length) {
    const { ops, phase } = synthesize1q(Float64Array.from([m[0][0].re, m[0][0].im, m[0][1].re, m[0][1].im, m[1][0].re, m[1][0].im, m[1][1].re, m[1][1].im]), basis);
    return { ops: ops.map((o) => ({ ...o, qubits: [target] })), phase };
  }
  if (controls.length === 1) {
    const { ops, phase } = synthesize2q(Float64Array.from(controlled4(m)), 'cx');
    const where = [controls[0], target];
    return { ops: ops.map((o) => ({ ...o, qubits: o.qubits.map((q) => where[q]) })), phase };
  }
  // the recursion itself
  const v = sqrtUnitary2(m);
  const last = controls[controls.length - 1], rest = controls.slice(0, -1);
  const out = [];
  let phase = 0;
  const push = (part) => { out.push(...part.ops); phase += part.phase || 0; };
  push(controlledGate(v, [last], target, { basis, depth: depth + 1 }));
  push(multiControlledX(rest, last));
  push(controlledGate(dagger2(v), [last], target, { basis, depth: depth + 1 }));
  push(multiControlledX(rest, last));
  push(controlledGate(v, rest, target, { basis, depth: depth + 1 }));
  return { ops: out, phase };
}

/** X controlled on several qubits, as ops the rest of the pipeline already knows. */
export function multiControlledX(controls, target) {
  if (!controls.length) return { ops: [{ gate: 'x', qubits: [target] }], phase: 0 };
  if (controls.length === 1) return { ops: [{ gate: 'cx', qubits: [controls[0], target] }], phase: 0 };
  if (controls.length === 2) return { ops: [{ gate: 'ccx', qubits: [controls[0], controls[1], target] }], phase: 0 };
  return { ops: [{ gate: 'mcx', qubits: [...controls, target] }], phase: 0 };
}

/** The bits of `value`, as a boolean per qubit, little end first. */
const bitsOf = (value, n) => Array.from({ length: n }, (_, b) => ((value >> b) & 1) === 1);

/**
 * Write a 2^n × 2^n unitary as a circuit.
 *
 * @param matrix  flat interleaved, row major, length 2·d·d
 * @param qubits  which qubits it acts on, least significant first
 */
export function synthesizeUnitary(matrix, qubits, { basis = 'universal', check = true } = {}) {
  const n = qubits.length;
  const d = 1 << n;
  const rows = toRows(Array.from(matrix), d);
  if (check) {
    const off = unitarity(rows);
    if (off > 1e-8) throw new Error(`this matrix is not unitary: U†U differs from the identity by ${off.toExponential(2)}. Nothing was synthesised.`);
  }
  if (n === 1) {
    const { ops, phase } = synthesize1q(Float64Array.from(matrix), basis);
    return { ops: ops.map((o) => ({ ...o, qubits: [qubits[0]] })), phase, twoLevel: 1, recursionDepth: 0 };
  }

  const { factors, diagonal } = twoLevelFactors(rows);
  const ops = [];
  let phase = 0;
  let deepest = 0;

  // The elimination leaves G_k … G_1 · U = D, so U = G_1† … G_k† · D: the phases D go on first,
  // then the two-level factors in the order they were undone.
  for (let state = 0; state < d; state++) {
    const angle = Math.atan2(diagonal[state].im, diagonal[state].re);
    if (Math.abs(angle) < 1e-12) continue;
    const bits = bitsOf(state, n);
    const flips = bits.map((set, bit) => (set ? null : { gate: 'x', qubits: [qubits[bit]] })).filter(Boolean);
    ops.push(...flips);
    if (n === 1) ops.push({ gate: 'p', qubits: [qubits[0]], params: [angle] });
    else if (n === 2) ops.push({ gate: 'cp', qubits: [qubits[0], qubits[1]], params: [angle] });
    else ops.push({ gate: 'mcp', qubits: [...qubits], params: [angle] });
    ops.push(...flips);
  }

  for (const factor of factors) {
    const a = factor.i, b = factor.j;
    const differing = [];
    for (let bit = 0; bit < n; bit++) if (((a >> bit) & 1) !== ((b >> bit) & 1)) differing.push(bit);
    // walk the two states together until they differ in one bit only
    const walk = [];
    let from = a, to = b;
    const targetBit = differing[differing.length - 1];
    for (const bit of differing.slice(0, -1)) {
      walk.push({ gate: 'cx', qubits: [qubits[targetBit], qubits[bit]] });
      from ^= ((from >> targetBit) & 1) << bit;
      to ^= ((to >> targetBit) & 1) << bit;
    }
    ops.push(...walk);

    // now |from> and |to> differ only in targetBit: a controlled single-qubit gate does it
    const pattern = bitsOf(from, n);
    const flips = [];
    for (let bit = 0; bit < n; bit++) if (bit !== targetBit && !pattern[bit]) flips.push({ gate: 'x', qubits: [qubits[bit]] });
    const controls = qubits.filter((_, bit) => bit !== targetBit);
    // the two-level matrix is written in the order (lower index, higher index); the controlled gate
    // acts on |0>/|1> of the target, so swap its rows when the target bit of `from` is set
    const m = ((from >> targetBit) & 1) === 0 ? factor.matrix : [[factor.matrix[1][1], factor.matrix[1][0]], [factor.matrix[0][1], factor.matrix[0][0]]];
    ops.push(...flips);
    const built = controlledGate(m, controls, qubits[targetBit], { basis });
    ops.push(...built.ops);
    phase += built.phase || 0;
    ops.push(...flips);
    deepest = Math.max(deepest, controls.length);
    ops.push(...walk.slice().reverse());
  }

  return { ops, phase, twoLevel: factors.length, recursionDepth: deepest, qubits: n };
}

/** What it will cost, before it is paid. */
export function estimateCost(n) {
  const d = 1 << n;
  const twoLevel = (d * (d - 1)) / 2;
  return {
    qubits: n,
    matrixEntries: d * d,
    twoLevelFactors: twoLevel,
    roughGateCount: twoLevel * (n <= 2 ? 4 : 5 ** (n - 2)),
    reading: n <= 5
      ? `About ${twoLevel} two-level factors. This is exponential in the qubit count, because an arbitrary ${d}×${d} matrix is: there is no shortcut, only structure, and a matrix has thrown the structure away.`
      : `${n} qubits means a ${d}×${d} matrix, ${d * d} complex numbers and roughly ${twoLevel} two-level factors. This construction is exact but exponential; at this size, write the operator as structure instead.`,
  };
}
