/**
 * src/core/transpiler.js — staged circuit compiler for Sansqrit Visual.
 *
 * The pipeline follows the usual preset pass-manager shape:
 *
 *   init          unroll custom gates, decompose multi-controlled gates and `controls` modifiers
 *   layout        choose logical → physical qubits (trivial / dense subgraph / SABRE trials)
 *   routing       insert SWAPs so every multi-qubit gate acts on coupled qubits (basic / SABRE)
 *   translation   rewrite everything into the target basis (equivalence rules, KAK, Euler forms),
 *                 fix gate direction on one-way couplers
 *   optimization  cancellation, rotation merging, commutation-aware cancellation, 1q fusion,
 *                 two-qubit block resynthesis, state-aware removals, fixed-point loop
 *   scheduling    ASAP start times and total duration from illustrative gate durations,
 *                 optional X–X dynamical decoupling on idle windows
 *
 * `transpile()` returns the physical circuit together with full provenance (per-pass
 * before/after metrics), the initial and final layouts and an equivalence check against
 * the input circuit. Nothing here talks to hardware: targets are the generic profiles of
 * `devices.js`, and every duration / fidelity number derived from them is an estimate.
 *
 * Conventions are those of gates.js / circuit.js (little-endian, controls first). Global
 * phase is tracked exactly through every rewrite.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit, cloneOp, range } from './circuit.js';
import { GATES, gateDef, resolveOp, opMatrix } from './gates.js';
import { cmat, identity, zeros, mul, dagger, scale, kronLow, equalUpToPhase, zyz, rng } from './linalg.js';
import { applyOp, unitary as circuitUnitary, isDynamic, MAX_QUBITS } from './statevector.js';
import { DEVICES, resolveBasis, makeTarget, targetGraph, distanceMatrix, validateTarget } from './devices.js';
import { synthesizeUnitary as synthesizeUnitaryRecursive } from './synthesis_recursive.js';

/**
 * Error thrown by the transpiler. `code` is one of
 * 'CIRCUIT_TOO_WIDE' | 'UNSUPPORTED_OP' | 'NOT_EXACT_IN_BASIS' | 'DISCONNECTED_TARGET' |
 * 'BAD_LAYOUT' | 'BAD_OPTION' | 'INTERNAL'.
 */
export class TranspilerError extends Error {
  constructor(message, code = 'INTERNAL') {
    super(message);
    this.name = 'TranspilerError';
    this.code = code;
  }
}

// ── small utilities ──────────────────────────────────────────────────────────

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;
const EPS = 1e-9;

function now() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }

/** Wrap an angle into (−π, π]. */
function wrapAngle(x) {
  let y = x % TWO_PI;
  if (y > PI) y -= TWO_PI;
  else if (y <= -PI) y += TWO_PI;
  return y;
}

function nearZeroAngle(x, tol = EPS) { return Math.abs(wrapAngle(x)) < tol; }

/** Build an op object. */
function G(gate, qubits, params) {
  const op = { gate, qubits: Array.isArray(qubits) ? qubits.slice() : [qubits] };
  if (params && params.length) op.params = params.slice();
  return op;
}

function kindOf(op) { return gateDef(op.gate).kind; }

/** All qubits an op touches (targets and extra controls). */
function wiresOf(op) { return op.controls && op.controls.length ? op.qubits.concat(op.controls) : op.qubits; }

/** A unitary gate with no classical condition. */
function isPlainUnitary(op) { return !op.cond && kindOf(op) === 'unitary'; }

/** Copy an op, mapping its qubits through `f`. */
function remapOp(op, f) {
  const o = cloneOp(op);
  o.qubits = o.qubits.map(f);
  if (o.controls) o.controls = o.controls.map(f);
  return o;
}

function withCond(op, cond) {
  if (!cond) return op;
  return { ...op, cond: { bits: cond.bits.slice(), value: cond.value } };
}

/** New circuit with the same registers / name / meta as `base` and the given ops and phase. */
function rebuild(base, ops, phase) {
  const c = new Circuit(base.qubits, base.clbits, base.name);
  c.ops = ops;
  c.phase = wrapAngle(phase === undefined ? base.phase || 0 : phase);
  c.meta = base.meta ? JSON.parse(JSON.stringify(base.meta)) : {};
  return c;
}

/** Validate, inline custom gates and make every parameter numeric. */
function prepare(circuit, params) {
  const c = Circuit.from(circuit);
  c.validate();
  const bound = c.bind(params || {});
  for (const op of bound.ops) {
    for (const p of op.params || []) {
      if (!Number.isFinite(p)) throw new TranspilerError(`Gate "${op.gate}" has a non-finite parameter (${p}).`, 'UNSUPPORTED_OP');
    }
  }
  return bound;
}

// ── small-matrix helpers ─────────────────────────────────────────────────────

/** Unitary of a list of unitary ops acting on local qubits 0..n−1 (later ops multiply on the left). */
function seqMatrix(ops, n) {
  const d = 1 << n;
  const u = zeros(d);
  const st = new Float64Array(2 * d);
  for (let j = 0; j < d; j++) {
    st.fill(0);
    st[2 * j] = 1;
    for (const op of ops) applyOp(st, n, op);
    for (let i = 0; i < d; i++) { u[2 * (i * d + j)] = st[2 * i]; u[2 * (i * d + j) + 1] = st[2 * i + 1]; }
  }
  return u;
}

/** Matrix of one op in the wire order `wires` (wires[j] is local bit j). */
function localMatrix(op, wires) {
  const index = new Map(wires.map((w, i) => [w, i]));
  return seqMatrix([remapOp(op, q => index.get(q))], wires.length);
}

/** 2×2 matrix of a single-qubit op without controls. */
function matrix1(op) {
  if (op.gate === 'unitary') return Float64Array.from(op.matrix);
  return gateDef(op.gate).u(op.params || []);
}

/** If `m` is e^{iφ}·I return φ, otherwise null. */
function identityPhase(m, tol = 1e-9) {
  const d = Math.round(Math.sqrt(m.length / 2));
  const re = m[0], im = m[1];
  if (Math.abs(Math.hypot(re, im) - 1) > tol) return null;
  for (let r = 0; r < d; r++) for (let c = 0; c < d; c++) {
    const xr = m[2 * (r * d + c)], xi = m[2 * (r * d + c) + 1];
    if (r === c) { if (Math.abs(xr - re) > tol || Math.abs(xi - im) > tol) return null; }
    else if (Math.abs(xr) > tol || Math.abs(xi) > tol) return null;
  }
  return Math.atan2(im, re);
}

function isDiagonalMatrix(m, tol = 1e-9) {
  const d = Math.round(Math.sqrt(m.length / 2));
  for (let r = 0; r < d; r++) for (let c = 0; c < d; c++) {
    if (r !== c && (Math.abs(m[2 * (r * d + c)]) > tol || Math.abs(m[2 * (r * d + c) + 1]) > tol)) return false;
  }
  return true;
}

function transpose(a) {
  const d = Math.round(Math.sqrt(a.length / 2));
  const out = zeros(d);
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    out[2 * (j * d + i)] = a[2 * (i * d + j)];
    out[2 * (j * d + i) + 1] = a[2 * (i * d + j) + 1];
  }
  return out;
}

/** Complex determinant by Gaussian elimination with partial pivoting. Returns [re, im]. */
function determinant(a) {
  const d = Math.round(Math.sqrt(a.length / 2));
  const m = Float64Array.from(a);
  let dr = 1, di = 0;
  for (let col = 0; col < d; col++) {
    let best = col, bestMag = -1;
    for (let r = col; r < d; r++) {
      const mag = Math.hypot(m[2 * (r * d + col)], m[2 * (r * d + col) + 1]);
      if (mag > bestMag) { bestMag = mag; best = r; }
    }
    if (bestMag < 1e-300) return [0, 0];
    if (best !== col) {
      for (let c = 0; c < d; c++) {
        const x = 2 * (col * d + c), y = 2 * (best * d + c);
        const tr = m[x], ti = m[x + 1]; m[x] = m[y]; m[x + 1] = m[y + 1]; m[y] = tr; m[y + 1] = ti;
      }
      dr = -dr; di = -di;
    }
    const pr = m[2 * (col * d + col)], pi = m[2 * (col * d + col) + 1];
    const nr = dr * pr - di * pi, ni = dr * pi + di * pr;
    dr = nr; di = ni;
    const den = pr * pr + pi * pi;
    for (let r = col + 1; r < d; r++) {
      const xr = m[2 * (r * d + col)], xi = m[2 * (r * d + col) + 1];
      const fr = (xr * pr + xi * pi) / den, fi = (xi * pr - xr * pi) / den;
      for (let c = col; c < d; c++) {
        const yr = m[2 * (col * d + c)], yi = m[2 * (col * d + c) + 1];
        m[2 * (r * d + c)] -= fr * yr - fi * yi;
        m[2 * (r * d + c) + 1] -= fr * yi + fi * yr;
      }
    }
  }
  return [dr, di];
}

/**
 * Eigen-decomposition of a real symmetric n×n matrix (row-major number[]), cyclic Jacobi.
 * Returns the eigenvector matrix (columns are eigenvectors) as a row-major number[].
 */
function jacobiEigenvectors(sym, n) {
  const a = sym.slice();
  const v = new Array(n * n).fill(0);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q] * a[p * n + q];
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = a[p * n + q];
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) {
        const akp = a[k * n + p], akq = a[k * n + q];
        a[k * n + p] = c * akp - s * akq;
        a[k * n + q] = s * akp + c * akq;
      }
      for (let k = 0; k < n; k++) {
        const apk = a[p * n + k], aqk = a[q * n + k];
        a[p * n + k] = c * apk - s * aqk;
        a[q * n + k] = s * apk + c * aqk;
      }
      for (let k = 0; k < n; k++) {
        const vkp = v[k * n + p], vkq = v[k * n + q];
        v[k * n + p] = c * vkp - s * vkq;
        v[k * n + q] = s * vkp + c * vkq;
      }
    }
  }
  return v;
}

const M_I = identity(2);
const M_X = GATES.x.u([]);
const M_Y = GATES.y.u([]);
const M_Z = GATES.z.u([]);
const M_H = GATES.h.u([]);
const M_S = GATES.s.u([]);
const M_SDG = GATES.sdg.u([]);
const M_SX = GATES.sx.u([]);
const M_SXDG = GATES.sxdg.u([]);
const rzM = (t) => GATES.rz.u([t]);
const ryM = (t) => GATES.ry.u([t]);
const rxM = (t) => GATES.rx.u([t]);

/**
 * U = e^{iα}·(cos(γ/2)·I − i·sin(γ/2)·n·σ). Returns { alpha, gamma, n:[x,y,z] }.
 */
function axisAngle(u) {
  const { phase: alpha } = zyz(u);
  const cr = Math.cos(-alpha), ci = Math.sin(-alpha);
  const v00r = u[0] * cr - u[1] * ci, v00i = u[0] * ci + u[1] * cr;
  const v10r = u[4] * cr - u[5] * ci, v10i = u[4] * ci + u[5] * cr;
  const w = [-v10i, v10r, -v00i];                 // sin(γ/2)·n
  const s = Math.hypot(w[0], w[1], w[2]);
  const gamma = 2 * Math.atan2(s, v00r);
  const n = s > 1e-12 ? [w[0] / s, w[1] / s, w[2] / s] : [0, 0, 1];
  return { alpha, gamma, n };
}

function fromAxisAngle(alpha, gamma, n) {
  const c = Math.cos(gamma / 2), s = Math.sin(gamma / 2);
  const m = cmat(2, [[c, -s * n[2]], [-s * n[1], -s * n[0]], [s * n[1], -s * n[0]], [c, s * n[2]]]);
  return scale(m, Math.cos(alpha), Math.sin(alpha));
}

/** A matrix V with V^(1/power) … i.e. returns U^power for a 2×2 unitary (principal branch of the axis–angle form). */
function unitaryPower(u, power) {
  const { alpha, gamma, n } = axisAngle(u);
  return fromAxisAngle(alpha * power, gamma * power, n);
}

// ── single-qubit synthesis ───────────────────────────────────────────────────

const NAMED_1Q = ['h', 'x', 'y', 'z', 's', 'sdg', 't', 'tdg', 'sx', 'sxdg'];

/** Product of a time-ordered list of parameterised single-qubit gates [{gate, params}]. */
function product1(gates) {
  let m = M_I;
  for (const g of gates) m = mul(gateDef(g.gate).u(g.params || []), m);
  return m;
}

/** Attach the exact global phase: U = e^{i·phase} · product(gates). Throws if the gates do not reproduce U. */
function finish1(u, gates, what) {
  const r = equalUpToPhase(u, product1(gates), 1e-7);
  if (!r.equal) throw new TranspilerError(`Internal error: ${what} single-qubit synthesis is off by ${r.distance.toExponential(2)}.`, 'INTERNAL');
  return { ops: gates, phase: r.phase };
}

function rot(gate, angle) { return { gate, params: [wrapAngle(angle)] }; }
/** Remove zero-angle rotations and merge neighbouring rotations about the same axis. */
function dropZeroRotations(gates) {
  const isRot = (g) => ['rz', 'rx', 'ry'].includes(g.gate);
  const out = [];
  for (const g of gates) {
    if (isRot(g) && Math.abs(g.params[0]) < EPS) continue;
    const last = out[out.length - 1];
    if (last && isRot(g) && last.gate === g.gate) {
      const sum = wrapAngle(last.params[0] + g.params[0]);
      if (Math.abs(sum) < EPS) out.pop(); else out[out.length - 1] = { gate: g.gate, params: [sum] };
    } else out.push(g);
  }
  return out;
}

function synthZsx(u, hasX) {
  const { theta, phi, lam } = zyz(u);
  let gates;
  if (Math.abs(theta) < EPS) gates = [rot('rz', phi + lam)];
  else if (Math.abs(theta - PI) < EPS && hasX) gates = [rot('rz', lam - phi + PI), { gate: 'x' }];
  else if (Math.abs(theta - PI / 2) < EPS) gates = [rot('rz', lam - PI / 2), { gate: 'sx' }, rot('rz', phi + PI / 2)];
  else gates = [rot('rz', lam), { gate: 'sx' }, rot('rz', theta + PI), { gate: 'sx' }, rot('rz', phi + PI)];
  return finish1(u, dropZeroRotations(gates), 'ZSX');
}

function synthRotations(u, available) {
  const has = (g) => available.includes(g);
  const candidates = [];
  if (has('rz') && has('ry')) {
    const { theta, phi, lam } = zyz(u);
    candidates.push([rot('rz', lam), rot('ry', theta), rot('rz', phi)]);
  }
  if (has('rz') && has('rx')) {
    const { theta, phi, lam } = zyz(u);
    candidates.push([rot('rz', lam - PI / 2), rot('rx', theta), rot('rz', phi + PI / 2)]);
  }
  if (has('rx') && has('ry')) {
    const { theta, phi, lam } = zyz(mul(mul(M_H, u), M_H));
    candidates.push([rot('rx', lam), rot('ry', -theta), rot('rx', phi)]);
  }
  if (!candidates.length) throw new TranspilerError('Basis needs at least two of rx / ry / rz for single-qubit synthesis.', 'BAD_OPTION');
  let best = null;
  for (const cand of candidates) {
    const gates = dropZeroRotations(cand);
    if (!best || gates.length < best.length) best = gates;
  }
  return finish1(u, best, 'Euler');
}

function synthU(u) {
  if (identityPhase(u) !== null) return finish1(u, [], 'U');
  const { theta, phi, lam } = zyz(u);
  return finish1(u, [{ gate: 'u', params: [theta, wrapAngle(phi), wrapAngle(lam)] }], 'U');
}

const Z_STEPS = [[], ['t'], ['s'], ['s', 't'], ['z'], ['z', 't'], ['sdg'], ['tdg']];

/** k if x ≈ k·π/4, else null. */
function eighthTurns(x) {
  const k = x / (PI / 4);
  const r = Math.round(k);
  return Math.abs(k - r) < 1e-7 ? ((r % 8) + 8) % 8 : null;
}

function synthDiscrete(u) {
  for (const name of ['h', 'x', 'z', 's', 'sdg', 't', 'tdg']) {
    if (equalUpToPhase(u, GATES[name].u([]), 1e-9).equal) return finish1(u, [{ gate: name }], 'Clifford+T');
  }
  if (identityPhase(u) !== null) return finish1(u, [], 'Clifford+T');
  // U ∝ Rz(φ)·Rx(θ)·Rz(λ) with Rx(θ) = H·Rz(θ)·H
  const e = zyz(u);
  let lamX = e.lam - PI / 2, phiX = e.phi + PI / 2;
  if (Math.abs(e.theta) < 1e-9) { phiX += lamX; lamX = 0; }                 // only the sum matters
  else if (Math.abs(e.theta - PI) < 1e-9) { phiX -= lamX; lamX = 0; }       // Rz(λ) moves through X with a sign flip
  const kLam = eighthTurns(lamX), kTheta = eighthTurns(e.theta), kPhi = eighthTurns(phiX);
  if (kLam === null || kTheta === null || kPhi === null) {
    throw new TranspilerError(
      'This single-qubit gate is not exactly expressible in the Clifford+T basis by the Euler-angle method (its angles are not multiples of π/4). ' +
      'Exact translation only: no approximate (Solovay–Kitaev / grid) synthesis is performed. Use a continuous basis such as "universal" or "ibm-cx", or restrict rotation angles to multiples of π/4.',
      'NOT_EXACT_IN_BASIS');
  }
  // sequence of z-steps (numbers, in eighth turns) and 'h'
  let seq = kTheta === 0 ? [(kLam + kPhi) % 8] : [kLam, 'h', kTheta, 'h', kPhi];
  if (seq.length === 5 && kLam >= 4 && kPhi >= 4) seq = [kLam - 4, 'h', (8 - kTheta) % 8, 'h', kPhi - 4];   // Z·Rx(θ)·Z = Rx(−θ)
  if (seq.length === 5 && seq[2] === 4) seq = [seq[0], 'x', seq[4]];            // H·Z·H = X
  const gates = [];
  for (const item of seq) {
    if (typeof item === 'number') for (const name of Z_STEPS[item]) gates.push({ gate: name });
    else gates.push({ gate: item });
  }
  return finish1(u, gates, 'Clifford+T');
}

/**
 * Write a 2×2 unitary in a basis' single-qubit gates.
 * @param {Float64Array} u       2×2 unitary
 * @param {object|string} basis  basis object or id of BASIS_SETS
 * @returns {{ ops: {gate:string, params?:number[]}[], phase: number }} time-ordered gates with U = e^{i·phase}·(last … first)
 * @throws {TranspilerError} code 'NOT_EXACT_IN_BASIS' for a discrete basis when U is not exactly reachable
 */
export function synthesize1q(u, basis) {
  const b = resolveBasis(basis);
  const m = u instanceof Float64Array ? u : Float64Array.from(u);
  switch (b.euler) {
    case 'u': return synthU(m);
    case 'zsx': return synthZsx(m, b.gates.includes('x'));
    case 'zyz': return synthRotations(m, b.gates);
    case 'discrete': return synthDiscrete(m);
    default: throw new TranspilerError(`Unknown Euler form "${b.euler}"`, 'BAD_OPTION');
  }
}

// ── two-qubit synthesis (KAK / Cartan decomposition) ─────────────────────────

const S2 = Math.SQRT1_2;
const MAGIC = cmat(4, [S2, 0, 0, [0, S2], 0, [0, S2], S2, 0, 0, [0, S2], -S2, 0, S2, 0, 0, [0, -S2]]);
const MAGIC_DG = dagger(MAGIC);
/** Eigenvalues (±1) of XX, YY, ZZ on the four magic-basis states. */
const MAGIC_SIGNS = [M_X, M_Y, M_Z].map(p => {
  const d = mul(mul(MAGIC_DG, kronLow(p, p)), MAGIC);
  return [0, 1, 2, 3].map(k => Math.round(d[2 * (k * 4 + k)]));
});
const KAK_ANGLES = [0.3711, 1.2345, 2.0817, 0.7533, 2.7191, 1.6402, 0.1173, 2.3939];

/** Split K = A1 ⊗ A0 (A0 on local qubit 0). Returns null when K is not a tensor product. */
function splitKron(k) {
  let bi = 0, bj = 0, bestNorm = -1;
  const block = (i1, j1) => {
    const b = zeros(2);
    for (let i0 = 0; i0 < 2; i0++) for (let j0 = 0; j0 < 2; j0++) {
      b[2 * (i0 * 2 + j0)] = k[2 * ((i1 * 2 + i0) * 4 + (j1 * 2 + j0))];
      b[2 * (i0 * 2 + j0) + 1] = k[2 * ((i1 * 2 + i0) * 4 + (j1 * 2 + j0)) + 1];
    }
    return b;
  };
  for (let i1 = 0; i1 < 2; i1++) for (let j1 = 0; j1 < 2; j1++) {
    const b = block(i1, j1);
    let norm = 0;
    for (let x = 0; x < b.length; x++) norm += b[x] * b[x];
    if (norm > bestNorm) { bestNorm = norm; bi = i1; bj = j1; }
  }
  const b = block(bi, bj);
  const [dr, di] = determinant(b);
  const mag = Math.hypot(dr, di);
  if (mag < 1e-12) return null;
  const half = Math.atan2(di, dr) / 2, root = Math.sqrt(mag);
  const a0 = scale(b, Math.cos(-half) / root, Math.sin(-half) / root);   // det = 1
  const a0dg = dagger(a0);
  const a1 = zeros(2);
  for (let i1 = 0; i1 < 2; i1++) for (let j1 = 0; j1 < 2; j1++) {
    const p = mul(a0dg, block(i1, j1));
    a1[2 * (i1 * 2 + j1)] = (p[0] + p[6]) / 2;
    a1[2 * (i1 * 2 + j1) + 1] = (p[1] + p[7]) / 2;
  }
  const back = kronLow(a0, a1);
  let err = 0;
  for (let x = 0; x < back.length; x++) err += (back[x] - k[x]) * (back[x] - k[x]);
  return Math.sqrt(err) < 1e-6 ? [a0, a1] : null;
}

/** exp(i(a·XX + b·YY + c·ZZ)) as a 4×4 matrix. */
function weylMatrix(a, b, c) {
  const d = zeros(4);
  for (let k = 0; k < 4; k++) {
    const t = a * MAGIC_SIGNS[0][k] + b * MAGIC_SIGNS[1][k] + c * MAGIC_SIGNS[2][k];
    d[2 * (k * 4 + k)] = Math.cos(t); d[2 * (k * 4 + k) + 1] = Math.sin(t);
  }
  return mul(mul(MAGIC, d), MAGIC_DG);
}

/**
 * KAK (Cartan) decomposition of a two-qubit unitary:
 *
 *   U = e^{i·phase} · (after[1] ⊗ after[0]) · exp(i(a·XX + b·YY + c·ZZ)) · (before[1] ⊗ before[0])
 *
 * where index 0 / 1 is the local qubit (qubit 0 is the low bit of the matrix index).
 * The coordinates are not reduced to the Weyl chamber here (see `synthesize2q`).
 * @param {Float64Array|number[]} u4  4×4 unitary, row-major interleaved
 * @returns {{ phase:number, a:number, b:number, c:number, before:Float64Array[], after:Float64Array[] }}
 * @throws {TranspilerError} when the matrix is not unitary
 */
export function kakDecompose(u4) {
  const u = u4 instanceof Float64Array ? u4 : Float64Array.from(u4);
  if (u.length !== 32) throw new TranspilerError('kakDecompose needs a 4×4 matrix.', 'BAD_OPTION');
  {
    const p = mul(dagger(u), u);
    let err = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const x = p[2 * (i * 4 + j)] - (i === j ? 1 : 0), y = p[2 * (i * 4 + j) + 1]; err += x * x + y * y; }
    if (Math.sqrt(err) > 1e-6) throw new TranspilerError('Two-qubit matrix is not unitary (‖U†U − I‖ = ' + Math.sqrt(err).toExponential(2) + ').', 'UNSUPPORTED_OP');
  }
  const [dr, di] = determinant(u);
  const phase0 = Math.atan2(di, dr) / 4;
  const su = scale(u, Math.cos(-phase0), Math.sin(-phase0));
  const m = mul(mul(MAGIC_DG, su), MAGIC);
  const m2 = mul(transpose(m), m);
  let lastError = Infinity;
  for (const angle of KAK_ANGLES) {
    const cs = Math.cos(angle), sn = Math.sin(angle);
    const sym = new Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const re = (m2[2 * (i * 4 + j)] + m2[2 * (j * 4 + i)]) / 2, im = (m2[2 * (i * 4 + j) + 1] + m2[2 * (j * 4 + i) + 1]) / 2;
      sym[i * 4 + j] = cs * re + sn * im;
    }
    const pv = jacobiEigenvectors(sym, 4);
    // orthogonal P as a complex matrix, det +1
    const p = zeros(4);
    for (let i = 0; i < 16; i++) p[2 * i] = pv[i];
    if (determinant(p)[0] < 0) for (let i = 0; i < 4; i++) p[2 * (i * 4)] = -p[2 * (i * 4)];
    const pt = transpose(p);
    const diag = mul(mul(pt, m2), p);
    let off = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (i !== j) off += diag[2 * (i * 4 + j)] ** 2 + diag[2 * (i * 4 + j) + 1] ** 2;
    if (Math.sqrt(off) > 1e-7) { lastError = Math.min(lastError, Math.sqrt(off)); continue; }
    const theta = [0, 1, 2, 3].map(k => Math.atan2(diag[2 * (k * 4 + k) + 1], diag[2 * (k * 4 + k)]) / 2);
    const build = () => {
      const dinv = zeros(4);
      for (let k = 0; k < 4; k++) { dinv[2 * (k * 4 + k)] = Math.cos(theta[k]); dinv[2 * (k * 4 + k) + 1] = -Math.sin(theta[k]); }
      return mul(mul(m, p), dinv);
    };
    let o1 = build();
    if (determinant(o1)[0] < 0) { theta[0] += PI; o1 = build(); }
    const k1 = splitKron(mul(mul(MAGIC, o1), MAGIC_DG));
    const k2 = splitKron(mul(mul(MAGIC, pt), MAGIC_DG));
    if (!k1 || !k2) { lastError = Math.min(lastError, 1); continue; }
    const sum = (signs) => (signs[0] * theta[0] + signs[1] * theta[1] + signs[2] * theta[2] + signs[3] * theta[3]) / 4;
    const result = {
      phase: phase0 + (theta[0] + theta[1] + theta[2] + theta[3]) / 4,
      a: sum(MAGIC_SIGNS[0]), b: sum(MAGIC_SIGNS[1]), c: sum(MAGIC_SIGNS[2]),
      before: k2, after: k1,
    };
    const back = scale(mul(mul(kronLow(k1[0], k1[1]), weylMatrix(result.a, result.b, result.c)), kronLow(k2[0], k2[1])), Math.cos(result.phase), Math.sin(result.phase));
    let err = 0;
    for (let x = 0; x < back.length; x++) err += (back[x] - u[x]) * (back[x] - u[x]);
    if (Math.sqrt(err) < 1e-7) return result;
    lastError = Math.min(lastError, Math.sqrt(err));
  }
  throw new TranspilerError(`Internal error: KAK decomposition did not converge (residual ${lastError.toExponential(2)}).`, 'INTERNAL');
}

/**
 * Bring KAK coordinates into the Weyl chamber π/4 ≥ a ≥ b ≥ |c| (with c ≥ 0 when a = π/4),
 * moving the difference into the local gates. Mutates and returns `k`.
 */
function weylCanonical(k) {
  const pre = (q, m) => { k.before[q] = mul(m, k.before[q]); };     // applied right after the existing "before" gate
  const post = (q, m) => { k.after[q] = mul(k.after[q], m); };      // applied right before the existing "after" gate
  const names = ['a', 'b', 'c'];
  const paulis = [M_X, M_Y, M_Z];
  // 1. shift every coordinate into (−π/4, π/4]:  W(a) = i^m · W(a − m·π/2) · (P ⊗ P)^m
  names.forEach((name, i) => {
    let mShift = Math.round(k[name] / (PI / 2));
    if (k[name] - mShift * (PI / 2) <= -PI / 4 + 1e-12) mShift -= 1;
    if (mShift !== 0) {
      k[name] -= mShift * (PI / 2);
      k.phase += mShift * (PI / 2);
      if (Math.abs(mShift) % 2 === 1) { pre(0, paulis[i]); pre(1, paulis[i]); }
    }
  });
  // conjugating both qubits by the same Clifford permutes the axes
  const swapCoords = (i, j) => {
    // R with R·P_i·R† = ±P_j and R·P_j·R† = ±P_i :  W(…x_i…x_j…) = (R†⊗R†)·W(…x_j…x_i…)·(R⊗R)
    const key = `${Math.min(i, j)}${Math.max(i, j)}`;
    const r = key === '01' ? M_S : key === '02' ? M_H : M_SX;
    const rdg = dagger(r);
    const t = k[names[i]]; k[names[i]] = k[names[j]]; k[names[j]] = t;
    pre(0, r); pre(1, r); post(0, rdg); post(1, rdg);
  };
  // flipping the sign of two coordinates = conjugating qubit 0 by the third Pauli
  const flip = (i, j) => {
    const third = paulis[3 - i - j];
    k[names[i]] = -k[names[i]]; k[names[j]] = -k[names[j]];
    pre(0, third); post(0, third);
  };
  // 2. sort by magnitude
  if (Math.abs(k.a) < Math.abs(k.b)) swapCoords(0, 1);
  if (Math.abs(k.b) < Math.abs(k.c)) swapCoords(1, 2);
  if (Math.abs(k.a) < Math.abs(k.b)) swapCoords(0, 1);
  // 3. signs
  if (k.a < 0) { if (k.b < 0) flip(0, 1); else flip(0, 2); }
  if (k.b < 0) flip(1, 2);
  // 4. on the a = π/4 face the sign of c is a gauge choice
  if (Math.abs(k.a - PI / 4) < 1e-9 && k.c < 0) {
    flip(0, 2);                       // (−π/4, b, −c)
    k.a += PI / 2; k.phase -= PI / 2; pre(0, M_X); pre(1, M_X);
  }
  return k;
}

/** Process fidelity between exp(i(a,b,c)·ΣPP) and exp(i(a',b',c')·ΣPP), turned into an average gate fidelity. */
function weylFidelity(d) {
  let re = 0, im = 0;
  for (let k = 0; k < 4; k++) {
    const t = d[0] * MAGIC_SIGNS[0][k] + d[1] * MAGIC_SIGNS[1][k] + d[2] * MAGIC_SIGNS[2][k];
    re += Math.cos(t); im += Math.sin(t);
  }
  const process = (re * re + im * im) / 16;
  return (4 * process + 1) / 5;
}

/** Collects single-qubit matrices per local qubit and flushes them as `u` gates around entanglers. */
class TwoQubitBuilder {
  constructor() { this.ops = []; this.phase = 0; this.pending = [M_I, M_I]; this.entanglers = 0; }
  one(q, m) { this.pending[q] = mul(m, this.pending[q]); }
  flush(q) {
    const m = this.pending[q];
    this.pending[q] = M_I;
    const idPhase = identityPhase(m, 1e-10);
    if (idPhase !== null) { this.phase += idPhase; return; }
    const { theta, phi, lam, phase } = zyz(m);
    this.ops.push(G('u', [q], [theta, wrapAngle(phi), wrapAngle(lam)]));
    // zyz: m = e^{i(α − (φ+λ)/2)}·u(θ, φ, λ); wrapping φ or λ by 2π does not change u()
    this.phase += phase - (phi + lam) / 2;
  }
  two(gate, qubits, params) { this.flush(0); this.flush(1); this.ops.push(G(gate, qubits, params)); this.entanglers++; }
  /** CX(control, target) written with the requested entangler. */
  cx(control, target, entangler) {
    switch (entangler) {
      case 'cx': this.two('cx', [control, target]); break;
      case 'cz': this.one(target, M_H); this.two('cz', [control, target]); this.one(target, M_H); break;
      case 'ecr':
        this.one(control, rzM(-PI / 2)); this.one(target, rxM(-PI / 2));
        this.two('ecr', [control, target]);
        this.one(control, M_X); this.phase -= PI / 4;
        break;
      case 'iswap':
        this.one(target, rxM(-PI / 2)); this.one(control, rzM(-PI / 2)); this.one(target, M_S);
        this.two('iswap', [control, target]);
        this.one(control, rxM(PI / 2));
        this.two('iswap', [control, target]);
        this.one(target, M_X); this.one(target, M_SDG); this.phase -= PI / 4;
        break;
      case 'rxx':
        this.one(control, M_H);
        this.two('rxx', [control, target], [-PI / 2]);
        this.one(control, M_H); this.one(target, rxM(PI / 2)); this.one(control, rzM(PI / 2)); this.phase += PI / 4;
        break;
      default: throw new TranspilerError(`Unsupported entangler "${entangler}". Supported: cx, cz, ecr, iswap, rxx.`, 'BAD_OPTION');
    }
  }
  done() { this.flush(0); this.flush(1); return this; }
}

const M_V = cmat(2, [0, [S2, -S2], [S2, S2], 0]);   // (X + Y)/√2 : swaps the X and Y axes
const M_VDG = dagger(M_V);

/**
 * Synthesise an arbitrary two-qubit unitary over an entangling gate.
 *
 *   'cx' | 'cz' | 'ecr'  minimal number (0–3) of entanglers from the Weyl-chamber coordinates
 *   'rxx'                one RXX(θ) per non-zero interaction coordinate (0–3)
 *   'iswap'              via the CX form, two iSWAPs per CX (correct, not minimal)
 *
 * @param {Float64Array|number[]} u4   4×4 unitary on local qubits [0, 1]
 * @param {string} [entangler='cx']
 * @param {object} [opts]
 * @param {number} [opts.approximationDegree=1]  accept fewer entanglers when the average gate fidelity stays ≥ this value
 * @returns {{ ops: object[], phase: number, entanglers: number, fidelity: number, coordinates: number[] }}
 *   time-ordered ops on qubits 0/1 (single-qubit gates are `u`), with U = e^{i·phase}·ops when fidelity is 1
 */
export function synthesize2q(u4, entangler = 'cx', opts = {}) {
  const u = u4 instanceof Float64Array ? u4 : Float64Array.from(u4);
  const degree = opts.approximationDegree ?? 1;
  const k = kakDecompose(u);
  const b = new TwoQubitBuilder();
  let fidelity = 1;
  if (entangler === 'rxx') {
    // reduce every coordinate to [−π/4, π/4]
    const paulis = [M_X, M_Y, M_Z];
    ['a', 'b', 'c'].forEach((name, i) => {
      const mShift = Math.round(k[name] / (PI / 2));
      if (mShift !== 0) {
        k[name] -= mShift * (PI / 2);
        k.phase += mShift * (PI / 2);
        if (Math.abs(mShift) % 2 === 1) { k.before[0] = mul(paulis[i], k.before[0]); k.before[1] = mul(paulis[i], k.before[1]); }
      }
    });
    const keep = [k.a, k.b, k.c].map(x => Math.abs(x) > 1e-9);
    if (degree < 1) {
      // drop the smallest interactions while the fidelity budget allows
      const order = [0, 1, 2].filter(i => keep[i]).sort((i, j) => Math.abs([k.a, k.b, k.c][i]) - Math.abs([k.a, k.b, k.c][j]));
      const dropped = [0, 0, 0];
      for (const i of order) {
        const trial = dropped.slice(); trial[i] = [k.a, k.b, k.c][i];
        if (weylFidelity(trial) >= degree) { dropped[i] = trial[i]; keep[i] = false; }
      }
      fidelity = weylFidelity(dropped);
    }
    b.phase += k.phase;
    b.one(0, k.before[0]); b.one(1, k.before[1]);
    if (keep[0]) b.two('rxx', [0, 1], [-2 * k.a]);
    if (keep[1]) { b.one(0, M_SDG); b.one(1, M_SDG); b.two('rxx', [0, 1], [-2 * k.b]); b.one(0, M_S); b.one(1, M_S); }
    if (keep[2]) { b.one(0, M_H); b.one(1, M_H); b.two('rxx', [0, 1], [-2 * k.c]); b.one(0, M_H); b.one(1, M_H); }
    b.one(0, k.after[0]); b.one(1, k.after[1]);
  } else {
    weylCanonical(k);
    const tol = 1e-9;
    let count;
    if (Math.abs(k.a) < tol && Math.abs(k.b) < tol && Math.abs(k.c) < tol) count = 0;
    else if (Math.abs(k.a - PI / 4) < tol && Math.abs(k.b) < tol && Math.abs(k.c) < tol) count = 1;
    else if (Math.abs(k.c) < tol) count = 2;
    else count = 3;
    if (degree < 1) {
      const options = [
        [0, weylFidelity([k.a, k.b, k.c])],
        [1, weylFidelity([k.a - PI / 4, k.b, k.c])],
        [2, weylFidelity([0, 0, k.c])],
      ];
      for (const [n, f] of options) if (n < count && f >= degree) { count = n; fidelity = f; break; }
    }
    b.phase += k.phase;
    b.one(0, k.before[0]); b.one(1, k.before[1]);
    if (count === 1) {
      // exp(iπ/4·XX) = e^{−iπ/4} · H0 · Rz0(−π/2) · Rx1(−π/2) · CX(0→1) · H0
      b.one(0, M_H); b.cx(0, 1, entangler); b.one(1, rxM(-PI / 2)); b.one(0, rzM(-PI / 2)); b.one(0, M_H); b.phase -= PI / 4;
    } else if (count === 2) {
      // exp(i(a·XX + b·YY)) = (R⊗R) · CX · Rx0(−2a)·Rz1(−2b) · CX · (R†⊗R†),  R = Rx(π/2)
      b.one(0, M_SXDG); b.one(1, M_SXDG);
      b.cx(0, 1, entangler); b.one(0, rxM(-2 * k.a)); b.one(1, rzM(-2 * k.b)); b.cx(0, 1, entangler);
      b.one(0, M_SX); b.one(1, M_SX);
    } else if (count === 3) {
      // three-CX circuit: V0 · CX(1→0) · Ry1(π/2−2b) · CX(0→1) · Rz0(2c−π/2)·Ry1(π/2−2a) · CX(1→0) · V1†, times e^{iπ/4}
      b.one(1, M_VDG);
      b.cx(1, 0, entangler);
      b.one(0, rzM(2 * k.c - PI / 2)); b.one(1, ryM(PI / 2 - 2 * k.a));
      b.cx(0, 1, entangler);
      b.one(1, ryM(PI / 2 - 2 * k.b));
      b.cx(1, 0, entangler);
      b.one(0, M_V);
      b.phase += PI / 4;
    }
    b.one(0, k.after[0]); b.one(1, k.after[1]);
  }
  b.done();
  const phase = wrapAngle(b.phase);
  if (fidelity === 1) {
    const got = seqMatrix(b.ops, 2);
    const want = scale(u, Math.cos(-phase), Math.sin(-phase));
    let err = 0;
    for (let x = 0; x < got.length; x++) err += (got[x] - want[x]) * (got[x] - want[x]);
    if (Math.sqrt(err) > 1e-6) throw new TranspilerError(`Internal error: two-qubit synthesis residual ${Math.sqrt(err).toExponential(2)}.`, 'INTERNAL');
  }
  return { ops: b.ops, phase, entanglers: b.entanglers, fidelity, coordinates: [k.a, k.b, k.c] };
}

// ── controlled and multi-controlled gates ────────────────────────────────────

function matricesEqual(a, b, tol = 1e-9) {
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tol) return false;
  return true;
}

/** Toffoli as 6 CX + 7 T/T† + 2 H (exact, no global phase). */
function ccxOps(a, b, t) {
  return [
    G('h', t), G('cx', [b, t]), G('tdg', t), G('cx', [a, t]), G('t', t), G('cx', [b, t]), G('tdg', t), G('cx', [a, t]),
    G('t', b), G('t', t), G('h', t), G('cx', [a, b]), G('t', a), G('tdg', b), G('cx', [a, b]),
  ];
}

/** Append a rotation unless its angle is exactly zero (a 2π rotation is −I and must stay inside controlled blocks). */
function pushRot(ops, gate, q, angle) { if (Math.abs(angle) > 1e-12) ops.push(G(gate, q, [angle])); }

/**
 * Singly-controlled 2×2 unitary, exact including the phase of `u`:
 *   identity·e^{iα}        → P(α) on the control
 *   diagonal               → P on the control + CP
 *   π-rotation (tr U = 0)  → W†·CX·W (one CX) + P on the control
 *   general                → ABC decomposition (two CX) + P on the control
 */
function controlledU1(c, t, u) {
  const idPhase = identityPhase(u, 1e-10);
  if (idPhase !== null) return Math.abs(idPhase) < 1e-12 ? [] : [G('p', c, [idPhase])];
  if (matricesEqual(u, M_X)) return [G('cx', [c, t])];
  if (isDiagonalMatrix(u, 1e-10)) {
    const a = Math.atan2(u[1], u[0]), b = Math.atan2(u[7], u[6]);
    const ops = [];
    if (Math.abs(a) > 1e-12) ops.push(G('p', c, [a]));
    ops.push(G('cp', [c, t], [wrapAngle(b - a)]));
    return ops;
  }
  const ops = [];
  if (Math.hypot(u[0] + u[6], u[1] + u[7]) < 1e-9) {
    // U = e^{i(α−π/2)} · n·σ = e^{i(α−π/2)} · W·X·W†,  W = Rz(Φ)·Ry(Θ−π/2)
    const { alpha, gamma, n } = axisAngle(u);
    const sign = Math.sin(gamma / 2) >= 0 ? 1 : -1;
    const polar = Math.acos(Math.max(-1, Math.min(1, sign * n[2])));
    const azimuth = Math.atan2(sign * n[1], sign * n[0]);
    const beta = polar - PI / 2;
    pushRot(ops, 'rz', t, -azimuth); pushRot(ops, 'ry', t, -beta);
    ops.push(G('cx', [c, t]));
    pushRot(ops, 'ry', t, beta); pushRot(ops, 'rz', t, azimuth);
    const controlPhase = wrapAngle(alpha - sign * PI / 2);
    if (Math.abs(controlPhase) > 1e-12) ops.push(G('p', c, [controlPhase]));
    return ops;
  }
  const { theta, phi, lam, phase: alpha } = zyz(u);
  pushRot(ops, 'rz', t, (lam - phi) / 2);
  ops.push(G('cx', [c, t]));
  pushRot(ops, 'rz', t, -(phi + lam) / 2); pushRot(ops, 'ry', t, -theta / 2);
  ops.push(G('cx', [c, t]));
  pushRot(ops, 'ry', t, theta / 2); pushRot(ops, 'rz', t, phi);
  if (Math.abs(wrapAngle(alpha)) > 1e-12) ops.push(G('p', c, [wrapAngle(alpha)]));
  return ops;
}

/** Entangling-gate cost of a decomposition written with cx / cp / ccx and single-qubit gates. */
function entanglingCost(ops) {
  let cost = 0;
  for (const op of ops) {
    const w = op.qubits.length;
    if (w === 2) cost += op.gate === 'cx' ? 1 : 2;
    else if (w === 3) cost += 6;
    else if (w > 3) cost += 1000;
  }
  return cost;
}

/**
 * Gray-code construction of a k-controlled U without ancillas:
 * 2^k − 1 controlled roots V^{±1} (V^(2^(k−1)) = U) and 2^k − 2 CX.
 */
function mcuGray(controls, t, u) {
  const k = controls.length;
  const v = unitaryPower(u, 1 / (1 << (k - 1)));
  const vdg = dagger(v);
  const hold = controls.map((_, i) => 1 << i);        // parity currently stored on each control
  const ops = [];
  for (let i = 1; i < (1 << k); i++) {
    const pattern = i ^ (i >> 1);
    const top = 31 - Math.clz32(pattern);
    const diff = hold[top] ^ pattern;
    if (diff) {
      const j = 31 - Math.clz32(diff);
      if ((diff & (diff - 1)) !== 0 || hold[j] !== (1 << j)) throw new TranspilerError('Internal error: Gray-code walk lost track of a parity.', 'INTERNAL');
      ops.push(G('cx', [controls[j], controls[top]]));
      hold[top] = pattern;
    }
    let bits = 0;
    for (let x = pattern; x; x &= x - 1) bits++;
    ops.push(...controlledU1(controls[top], t, bits % 2 === 1 ? v : vdg));
  }
  return ops;
}

/** k-controlled X with k − 2 borrowed (dirty) qubits: 4(k − 2) Toffolis, borrowed qubits are restored. */
function mcxVChain(controls, t, dirty) {
  const k = controls.length;
  const gate = (j) => (j === 2
    ? G('ccx', [controls[0], controls[1], dirty[0]])
    : G('ccx', [controls[j - 1], dirty[j - 3], j === k ? t : dirty[j - 2]]));
  const ops = [];
  for (let j = k; j >= 3; j--) ops.push(gate(j));
  ops.push(gate(2));
  for (let j = 3; j <= k; j++) ops.push(gate(j));
  for (let j = k - 1; j >= 3; j--) ops.push(gate(j));
  ops.push(gate(2));
  for (let j = 3; j <= k - 1; j++) ops.push(gate(j));
  return ops;
}

/** k-controlled X with one borrowed qubit: two half-size MCX gates, each applied twice. */
function mcxSplit(controls, t, free, opts) {
  const k = controls.length;
  const borrowed = free[0];
  const rest = free.slice(1);
  const m1 = Math.ceil(k / 2);
  const first = controls.slice(0, m1), second = controls.slice(m1);
  const partA = mcxBest(first, borrowed, [...second, t, ...rest], opts);
  const partB = mcxBest([...second, borrowed], t, [...first, ...rest], opts);
  return [...partA, ...partB, ...partA.map(cloneOp), ...partB.map(cloneOp)];
}

/** Lemma 7.5 recursion: C^k(U) = C(V)·C^{k−1}X·C(V†)·C^{k−1}X·C^{k−1}(V), V² = U. */
function mcuRecursive(controls, t, u, free, opts) {
  const k = controls.length;
  const last = controls[k - 1], head = controls.slice(0, k - 1);
  const v = unitaryPower(u, 0.5);
  const inner = mcxBest(head, last, [t, ...free], opts);
  return [
    ...controlledU1(last, t, v), ...inner, ...controlledU1(last, t, dagger(v)), ...inner.map(cloneOp),
    ...mcuBest(head, t, v, [last, ...free], opts),
  ];
}

/**
 * Multi-controlled X written with x / cx / ccx and controlled single-qubit gates. No clean ancilla is
 * ever needed; `free` lists other qubits that may be borrowed in any state and are returned unchanged.
 */
function mcxBest(controls, t, free, opts = {}) {
  const k = controls.length;
  if (k === 0) return [G('x', t)];
  if (k === 1) return [G('cx', [controls[0], t])];
  if (k === 2) return [G('ccx', [controls[0], controls[1], t])];
  const candidates = [];
  if (free.length >= k - 2) candidates.push(mcxVChain(controls, t, free));
  else if (free.length >= 1) candidates.push(mcxSplit(controls, t, free, opts));
  const toffoliOnly = opts.preferToffoli && candidates.length > 0;
  if (!toffoliOnly) {
    if (k <= 8) candidates.push(mcuGray(controls, t, M_X));
    if (k > 8 && free.length === 0) candidates.push(mcuRecursive(controls, t, M_X, free, opts));
  }
  let best = null, bestCost = Infinity;
  for (const cand of candidates) {
    const cost = entanglingCost(cand);
    if (cost < bestCost) { best = cand; bestCost = cost; }
  }
  return best;
}

/** Phase e^{iα} applied when all `controls` are 1. */
function mcPhase(controls, alpha, free, opts) {
  if (Math.abs(wrapAngle(alpha)) < 1e-12) return [];
  const k = controls.length;
  if (k === 1) return [G('p', controls[0], [wrapAngle(alpha)])];
  return mcuBest(controls.slice(0, k - 1), controls[k - 1], GATES.p.u([alpha]), free, opts);
}

/** Multi-controlled 2×2 unitary (k ≥ 1 controls), exact including the phase of `u`. */
function mcuBest(controls, t, u, free, opts = {}) {
  const k = controls.length;
  if (k === 1) return controlledU1(controls[0], t, u);
  if (matricesEqual(u, M_X)) return mcxBest(controls, t, free, opts);
  if (Math.hypot(u[0] + u[6], u[1] + u[7]) < 1e-9) {
    // π-rotation: conjugate a multi-controlled X
    const { alpha, gamma, n } = axisAngle(u);
    const sign = Math.sin(gamma / 2) >= 0 ? 1 : -1;
    const ops = [];
    const after = [];
    if (Math.abs(sign * n[2] - 1) < 1e-9) { ops.push(G('h', t)); after.push(G('h', t)); }       // Z = H·X·H
    else {
      const polar = Math.acos(Math.max(-1, Math.min(1, sign * n[2])));
      const azimuth = Math.atan2(sign * n[1], sign * n[0]);
      const beta = polar - PI / 2;
      pushRot(ops, 'rz', t, -azimuth); pushRot(ops, 'ry', t, -beta);
      pushRot(after, 'ry', t, beta); pushRot(after, 'rz', t, azimuth);
    }
    ops.push(...mcxBest(controls, t, free, opts), ...after);
    ops.push(...mcPhase(controls, alpha - sign * PI / 2, [t, ...free], opts));
    return ops;
  }
  if (k <= 8) return mcuGray(controls, t, u);
  return mcuRecursive(controls, t, u, free, opts);
}

// ── equivalence rules: two-qubit gates → single-qubit gates + CX ─────────────

/** Rewrite a two-qubit gate (no extra controls) with single-qubit gates and CX. Returns { ops, phase }. */
function toCx(op) {
  const [a, b] = op.qubits;
  const p = op.params || [];
  switch (op.gate) {
    case 'cx': return { ops: [G('cx', [a, b])], phase: 0 };
    case 'cz': return { ops: [G('h', b), G('cx', [a, b]), G('h', b)], phase: 0 };
    case 'cy': return { ops: [G('sdg', b), G('cx', [a, b]), G('s', b)], phase: 0 };
    case 'swap': return { ops: [G('cx', [a, b]), G('cx', [b, a]), G('cx', [a, b])], phase: 0 };
    case 'iswap': return { ops: [G('s', a), G('s', b), G('h', a), G('cx', [a, b]), G('cx', [b, a]), G('h', b)], phase: 0 };
    case 'iswapdg': return { ops: [G('h', b), G('cx', [b, a]), G('cx', [a, b]), G('h', a), G('sdg', a), G('sdg', b)], phase: 0 };
    case 'dcx': return { ops: [G('cx', [a, b]), G('cx', [b, a])], phase: 0 };
    case 'dcxdg': return { ops: [G('cx', [b, a]), G('cx', [a, b])], phase: 0 };
    case 'ecr': return { ops: [G('rz', a, [PI / 2]), G('rx', b, [PI / 2]), G('cx', [a, b]), G('x', a)], phase: PI / 4 };
    case 'rzz': return { ops: [G('cx', [a, b]), G('rz', b, [p[0]]), G('cx', [a, b])], phase: 0 };
    case 'rxx': return { ops: [G('h', a), G('h', b), G('cx', [a, b]), G('rz', b, [p[0]]), G('cx', [a, b]), G('h', a), G('h', b)], phase: 0 };
    case 'ryy': return { ops: [G('rx', a, [PI / 2]), G('rx', b, [PI / 2]), G('cx', [a, b]), G('rz', b, [p[0]]), G('cx', [a, b]), G('rx', a, [-PI / 2]), G('rx', b, [-PI / 2])], phase: 0 };
    case 'rzx': return { ops: [G('h', b), G('cx', [a, b]), G('rz', b, [p[0]]), G('cx', [a, b]), G('h', b)], phase: 0 };
    case 'cp': return { ops: [G('p', a, [p[0] / 2]), G('cx', [a, b]), G('p', b, [-p[0] / 2]), G('cx', [a, b]), G('p', b, [p[0] / 2])], phase: 0 };
    case 'crz': return { ops: [G('rz', b, [p[0] / 2]), G('cx', [a, b]), G('rz', b, [-p[0] / 2]), G('cx', [a, b])], phase: 0 };
    case 'unitary': {
      const s = synthesize2q(op.matrix, 'cx');
      return { ops: s.ops.map(o => remapOp(o, q => op.qubits[q])), phase: s.phase };
    }
    default: {
      const g = gateDef(op.gate);
      if (g.ctrl === 1 && GATES[g.base].nq === 1) {
        // controlled single-qubit gate: expand any CP produced for diagonal bases
        const ops = [];
        for (const o of controlledU1(a, b, GATES[g.base].u(p))) {
          if (o.gate === 'cp') ops.push(...toCx(o).ops); else ops.push(o);
        }
        return { ops, phase: 0 };
      }
      throw new TranspilerError(`No translation rule for gate "${op.gate}".`, 'UNSUPPORTED_OP');
    }
  }
}

/** CX(c, t) written with another entangler. Returns { ops, phase }. */
function cxTo(entangler, c, t) {
  switch (entangler) {
    case 'cx': return { ops: [G('cx', [c, t])], phase: 0 };
    case 'cz': return { ops: [G('h', t), G('cz', [c, t]), G('h', t)], phase: 0 };
    case 'ecr': return { ops: [G('rz', c, [-PI / 2]), G('rx', t, [-PI / 2]), G('ecr', [c, t]), G('x', c)], phase: -PI / 4 };
    case 'iswap': return {
      ops: [G('rx', t, [-PI / 2]), G('rz', c, [-PI / 2]), G('s', t), G('iswap', [c, t]), G('rx', c, [PI / 2]), G('iswap', [c, t]), G('x', t), G('sdg', t)],
      phase: -PI / 4,
    };
    case 'rxx': return { ops: [G('h', c), G('rxx', [c, t], [-PI / 2]), G('h', c), G('rx', t, [PI / 2]), G('rz', c, [PI / 2])], phase: PI / 4 };
    default: throw new TranspilerError(`Unsupported entangler "${entangler}". Supported: cx, cz, ecr, iswap, rxx.`, 'BAD_OPTION');
  }
}

// ── init-stage passes ────────────────────────────────────────────────────────

function unrollCustomImpl(c) { return rebuild(c, c.ops.map(cloneOp)); }

/**
 * Inline custom (hierarchical) gates, resolve aliases and bind parameters.
 * @param {Circuit|object} circuit
 * @param {object} [params] values for symbolic parameters
 * @returns {Circuit} flat circuit with numeric parameters
 */
export function unrollCustom(circuit, params) { return unrollCustomImpl(prepare(circuit, params)); }

function decomposeOne(op, nq, opts, addPhase) {
  const g = gateDef(op.gate);
  const extra = op.controls || [];
  if (g.kind !== 'unitary') {
    if (extra.length) throw new TranspilerError(`Operation "${op.gate}" cannot take control qubits.`, 'UNSUPPORTED_OP');
    return null;
  }
  const wireCount = op.qubits.length + extra.length;
  const native3q = opts.native3q || [];
  if (!extra.length && g.variadic === 'controls' && wireCount === 2) return [G('c' + g.base, op.qubits, op.params || [])];
  if (!extra.length && (wireCount <= 2 || native3q.includes(op.gate))) return null;
  const { targets, controls, u } = resolveOp(op);
  if (op.gate === 'unitary' && targets.length > 2) {
    if (controls.length) {
      throw new TranspilerError(
        `An explicit unitary matrix on ${targets.length} qubits with ${controls.length} control(s) is not supported. ` +
        'Synthesise the matrix on its own qubits first, then control the result.', 'UNSUPPORTED_OP');
    }
    // Recursive construction: two-level factors, each a single-qubit gate controlled on the rest,
    // each of those from its own square root. Exact, and exponential in the qubit count.
    const built = synthesizeUnitaryRecursive(op.matrix, op.qubits, { basis: 'universal' });
    if (built.phase) opts.extraPhase = (opts.extraPhase || 0) + built.phase;
    if (opts.stats) opts.stats.recursiveSyntheses = (opts.stats.recursiveSyntheses || 0) + 1;
    return built.ops;
  }
  const used = new Set(wiresOf(op));
  const free = opts.useDirtyAncillas === false ? [] : range(nq).filter(q => !used.has(q));
  const p = op.params || [];
  let ops;
  if (targets.length === 1) {
    const t = targets[0];
    if (controls.length === 1) {
      const baseId = g.ctrl > 0 || g.variadic === 'controls' ? g.base : op.gate;
      const named = 'c' + baseId;
      if (op.gate !== 'unitary' && GATES[named] && GATES[named].ctrl === 1) ops = [G(named, [controls[0], t], p)];
      else ops = controlledU1(controls[0], t, u);
    } else if (controls.length === 2 && native3q.includes('ccz') && (matricesEqual(u, M_X) || matricesEqual(u, M_Z))) {
      const isX = matricesEqual(u, M_X);
      ops = isX ? [G('h', t), G('ccz', [controls[0], controls[1], t]), G('h', t)] : [G('ccz', [controls[0], controls[1], t])];
    } else ops = mcuBest(controls, t, u, free, opts);
  } else if (targets.length === 2) {
    const baseId = g.ctrl > 0 ? g.base : op.gate;
    const [a, b] = targets;
    const zz = (theta) => [G('cx', [a, b]), ...mcuBest(controls, b, rzM(theta), free, opts), G('cx', [a, b])];
    if (baseId === 'swap') ops = [G('cx', [b, a]), ...mcxBest([...controls, a], b, free, opts), G('cx', [b, a])];
    else if (baseId === 'rzz') ops = zz(p[0]);
    else if (baseId === 'rxx') ops = [G('h', a), G('h', b), ...zz(p[0]), G('h', a), G('h', b)];
    else if (baseId === 'ryy') ops = [G('rx', a, [PI / 2]), G('rx', b, [PI / 2]), ...zz(p[0]), G('rx', a, [-PI / 2]), G('rx', b, [-PI / 2])];
    else if (baseId === 'rzx') ops = [G('h', b), ...zz(p[0]), G('h', b)];
    else {
      const base = { gate: baseId, qubits: [a, b] };
      if (p.length) base.params = p;
      if (op.matrix) base.matrix = op.matrix;
      const rule = toCx(base);
      ops = [];
      for (const o of rule.ops) {
        if (o.qubits.length === 1) ops.push(...mcuBest(controls, o.qubits[0], matrix1(o), free, opts));
        else ops.push(...mcxBest([...controls, o.qubits[0]], o.qubits[1], free, opts));
      }
      ops.push(...mcPhase(controls, rule.phase, free, opts));
    }
  } else {
    throw new TranspilerError(`Controlled "${op.gate}" on ${targets.length} target qubits is not supported.`, 'UNSUPPORTED_OP');
  }
  void addPhase;
  // expand Toffolis
  const out = [];
  for (const o of ops) {
    if (o.gate === 'ccx') {
      if (native3q.includes('ccx')) out.push(o);
      else if (native3q.includes('ccz')) out.push(G('h', o.qubits[2]), G('ccz', o.qubits), G('h', o.qubits[2]));
      else out.push(...ccxOps(o.qubits[0], o.qubits[1], o.qubits[2]));
    } else out.push(o);
  }
  return out;
}

function decomposeMultiControlledImpl(c, opts = {}) {
  const carry = { ...opts, extraPhase: 0 };
  // Recursive synthesis of an explicit matrix produces mcx / mcp of its own, so this runs to a
  // fixed point rather than once: anything still needing decomposition goes round again.
  let ops = c.ops;
  for (let round = 0; round < 8; round++) {
    const next = [];
    let changed = false;
    for (const op of ops) {
      const rep = decomposeOne(op, c.qubits, carry);
      if (!rep) next.push(op);
      else { changed = true; for (const o of rep) next.push(withCond(o, op.cond)); }
    }
    ops = next;
    if (!changed) break;
  }
  // the global phase that synthesis leaves behind belongs on the circuit
  return rebuild(c, ops, (c.phase || 0) + (carry.extraPhase || 0));
}

/**
 * Rewrite every gate on three or more qubits and every `controls` modifier with one- and two-qubit
 * gates: CCX → 6 CX + T, CCZ, CSWAP, MCX / MCZ / MCP and controlled-U by exact ancilla-free
 * constructions (Gray code, V-chain / split with borrowed idle qubits, Lemma-7.5 recursion; the
 * cheapest in CX count is chosen). The global phase is unchanged.
 * @param {Circuit|object} circuit
 * @param {object} [opts]
 * @param {string[]} [opts.native3q=[]]        three-qubit gates to keep ('ccz' and/or 'ccx')
 * @param {boolean} [opts.useDirtyAncillas=true]  borrow idle circuit qubits (they are restored)
 * @param {boolean} [opts.preferToffoli=false] use only Toffoli-based MCX constructions when a qubit can be borrowed (for Clifford+T)
 * @returns {Circuit}
 * @throws {TranspilerError} 'UNSUPPORTED_OP' for explicit matrices on more than two qubits
 */
export function decomposeMultiControlled(circuit, opts) { return decomposeMultiControlledImpl(prepare(circuit), opts); }

function decomposeUnitaryImpl(c, opts = {}) {
  const entangler = opts.entangler || 'cx';
  const ops = [];
  let phase = c.phase || 0;
  for (const op of c.ops) {
    if (op.gate !== 'unitary' || (op.controls && op.controls.length)) { ops.push(op); continue; }
    if (op.qubits.length === 1) {
      const s = synthU(Float64Array.from(op.matrix));
      for (const g of s.ops) ops.push(withCond(G(g.gate, op.qubits[0], g.params), op.cond));
      if (!op.cond) phase += s.phase;
    } else if (op.qubits.length === 2) {
      const s = synthesize2q(op.matrix, entangler, { approximationDegree: opts.approximationDegree });
      if (opts.stats && s.fidelity < 1) { opts.stats.approximations++; opts.stats.minFidelity = Math.min(opts.stats.minFidelity, s.fidelity); }
      for (const o of s.ops) ops.push(withCond(remapOp(o, q => op.qubits[q]), op.cond));
      if (!op.cond) phase += s.phase;
    } else if (op.cond) {
      throw new TranspilerError(`A conditional explicit unitary on ${op.qubits.length} qubits is not supported: synthesise it first, then make the result conditional.`, 'UNSUPPORTED_OP');
    } else {
      // Past two qubits the recursive construction takes over: two-level factors, each a
      // single-qubit gate controlled on the rest, each of those built from its own square root.
      // Exact, and exponential — src/core/synthesis_recursive.js says why.
      const s = synthesizeUnitaryRecursive(op.matrix, op.qubits, { basis: 'universal' });
      if (opts.stats) { opts.stats.recursiveSyntheses = (opts.stats.recursiveSyntheses || 0) + 1; }
      for (const o of s.ops) ops.push(o);
      phase += s.phase;
    }
  }
  return rebuild(c, ops, phase);
}

/**
 * Replace explicit-matrix `unitary` ops: one qubit → U(θ,φ,λ) (ZYZ), two qubits → KAK synthesis.
 * @param {Circuit|object} circuit
 * @param {object} [opts] { entangler = 'cx', approximationDegree = 1 }
 * @returns {Circuit}
 * @throws {TranspilerError} 'UNSUPPORTED_OP' for matrices on more than two qubits
 */
export function decomposeUnitary(circuit, opts) { return decomposeUnitaryImpl(prepare(circuit), opts); }

// ── translation ──────────────────────────────────────────────────────────────

function translate2qImpl(c, basis, opts = {}) {
  const ops = [];
  let phase = c.phase || 0;
  for (const op of c.ops) {
    if (kindOf(op) !== 'unitary') { ops.push(op); continue; }
    const wireCount = wiresOf(op).length;
    if (wireCount === 1 && !(op.controls && op.controls.length)) { ops.push(op); continue; }
    if (!(op.controls && op.controls.length) && basis.gates.includes(op.gate)) { ops.push(op); continue; }
    if (wireCount !== 2 || (op.controls && op.controls.length)) {
      throw new TranspilerError(`Gate "${op.gate}" on ${wireCount} qubits must be decomposed before basis translation (run decomposeMultiControlled).`, 'UNSUPPORTED_OP');
    }
    let rep, repPhase;
    if (basis.entangler === 'rxx' || op.gate === 'unitary') {
      const s = synthesize2q(opMatrix(op), basis.entangler, { approximationDegree: opts.approximationDegree });
      if (opts.stats && s.fidelity < 1) { opts.stats.approximations++; opts.stats.minFidelity = Math.min(opts.stats.minFidelity, s.fidelity); }
      rep = s.ops.map(o => remapOp(o, q => op.qubits[q]));
      repPhase = s.phase;
    } else {
      const rule = toCx(op);
      rep = [];
      repPhase = rule.phase;
      for (const o of rule.ops) {
        if (o.gate === 'cx' && basis.entangler !== 'cx') {
          const e = cxTo(basis.entangler, o.qubits[0], o.qubits[1]);
          rep.push(...e.ops);
          repPhase += e.phase;
        } else rep.push(o);
      }
    }
    for (const o of rep) ops.push(withCond(o, op.cond));
    if (!op.cond) phase += repPhase;
  }
  return rebuild(c, ops, phase);
}

/**
 * Rewrite every two-qubit gate that is not native into the basis entangler plus single-qubit gates
 * (equivalence rules through CX; KAK synthesis for explicit matrices and for the RXX basis).
 * Single-qubit gates are left for `translate1q`.
 * @param {Circuit|object} circuit  circuit whose gates act on at most two qubits (or are native)
 * @param {object|string|string[]} basis
 * @param {object} [opts] { approximationDegree = 1 }
 * @returns {Circuit}
 */
export function translate2q(circuit, basis, opts) { return translate2qImpl(prepare(circuit), resolveBasis(basis), opts); }

function translate1qImpl(c, basis, fuse) {
  const ops = [];
  let phase = c.phase || 0;
  const inBasis = (op) => basis.gates.includes(op.gate);
  const pending = new Map();
  const emitSynth = (q, s, cond) => {
    for (const g of s.ops) ops.push(withCond(G(g.gate, q, g.params), cond));
    if (!cond) phase += s.phase;
  };
  const single = (op) => {
    if (op.gate !== 'id' && inBasis(op)) { ops.push(op); return; }
    emitSynth(op.qubits[0], synthesize1q(matrix1(op), basis), op.cond);
  };
  const flush = (q) => {
    const run = pending.get(q);
    if (!run || !run.length) return;
    pending.set(q, []);
    let m = M_I;
    for (const op of run) m = mul(matrix1(op), m);
    let s = null;
    try { s = synthesize1q(m, basis); } catch (e) {
      if (!(e instanceof TranspilerError) || e.code !== 'NOT_EXACT_IN_BASIS') throw e;
    }
    const allNative = run.every(op => op.gate !== 'id' && inBasis(op));
    if (s && !(allNative && s.ops.length >= run.length)) emitSynth(q, s, null);
    else for (const op of run) single(op);
  };
  for (const op of c.ops) {
    const oneQubitGate = kindOf(op) === 'unitary' && op.qubits.length === 1 && !(op.controls && op.controls.length);
    if (oneQubitGate && !op.cond && fuse) {
      const q = op.qubits[0];
      if (!pending.has(q)) pending.set(q, []);
      pending.get(q).push(op);
      continue;
    }
    if (fuse) for (const q of wiresOf(op)) flush(q);
    if (oneQubitGate) single(op); else ops.push(op);
  }
  if (fuse) for (const q of [...pending.keys()].sort((x, y) => x - y)) flush(q);
  return rebuild(c, ops, phase);
}

/**
 * Write single-qubit gates in the basis' Euler form. Without `fuse` each gate is translated on its own;
 * with `fuse` (see also `fuse1q`) maximal runs on a wire are multiplied and resynthesised.
 * @param {Circuit|object} circuit
 * @param {object|string|string[]} basis
 * @param {object} [opts] { fuse = false }
 * @returns {Circuit}
 * @throws {TranspilerError} 'NOT_EXACT_IN_BASIS' in a discrete basis
 */
export function translate1q(circuit, basis, opts = {}) { return translate1qImpl(prepare(circuit), resolveBasis(basis), !!opts.fuse); }

/**
 * Single-qubit gate fusion: multiply each maximal run of single-qubit gates on a wire and resynthesise it
 * in the basis (ZSX, rotations, U or Clifford+T). A run that is already native and not longer is kept.
 * @param {Circuit|object} circuit
 * @param {object|string|string[]} [basis='universal']
 * @returns {Circuit}
 */
export function fuse1q(circuit, basis = 'universal') { return translate1qImpl(prepare(circuit), resolveBasis(basis), true); }

function translateToBasisImpl(c, basis, opts = {}) {
  const d = decomposeMultiControlledImpl(c, { native3q: basis.native3q || [], preferToffoli: basis.euler === 'discrete', useDirtyAncillas: opts.useDirtyAncillas });
  const t = translate2qImpl(d, basis, opts);
  return translate1qImpl(t, basis, !!opts.fuse);
}

/**
 * Full basis translation of a logical circuit (no layout / routing): decompose multi-controlled gates,
 * rewrite two-qubit gates into the entangler, write single-qubit gates in the Euler form.
 * @param {Circuit|object} circuit
 * @param {object|string|string[]} basis  basis object, id of BASIS_SETS, or list of gate ids
 * @param {object} [opts] { fuse = false, approximationDegree = 1, useDirtyAncillas = true }
 * @returns {Circuit} circuit using only `basis.gates` (plus measure / reset / barrier / delay)
 */
export function translateToBasis(circuit, basis, opts) { return translateToBasisImpl(prepare(circuit), resolveBasis(basis), opts); }

function fixDirectionImpl(c, target) {
  if (!target.directed) return c;
  const graph = targetGraph(target);
  const ops = [];
  for (const op of c.ops) {
    if (kindOf(op) !== 'unitary' || op.qubits.length !== 2 || (op.controls && op.controls.length)) { ops.push(op); continue; }
    const [a, b] = op.qubits;
    if (graph.hasDirected(a, b) || !graph.hasDirected(b, a)) { ops.push(op); continue; }
    const g = gateDef(op.gate);
    let rep;
    if (g.symmetric) { const o = cloneOp(op); o.qubits = [b, a]; rep = [o]; }
    else if (op.gate === 'cx') rep = [G('h', a), G('h', b), G('cx', [b, a]), G('h', a), G('h', b)];
    else if (op.gate === 'ecr') rep = [G('h', b), G('h', a), G('ecr', [b, a]), G('x', b), G('h', b), G('h', a), G('x', a)];
    else throw new TranspilerError(`Gate "${op.gate}" on [${a}, ${b}] runs against the coupler direction and has no reversal rule (supported: cx, ecr and symmetric gates).`, 'UNSUPPORTED_OP');
    for (const o of rep) ops.push(withCond(o, op.cond));
  }
  return rebuild(c, ops);
}

/**
 * Reverse two-qubit gates that run against a one-way coupler (CX and ECR get Hadamard / X corrections,
 * symmetric gates just swap their qubit list). No-op for undirected targets.
 * @param {Circuit|object} circuit  physical circuit
 * @param {object} target
 * @returns {Circuit}
 */
export function fixDirection(circuit, target) { return fixDirectionImpl(prepare(circuit), target); }

// ── layout and routing ───────────────────────────────────────────────────────

/** Does this op constrain where its qubits sit (a unitary gate on two or more qubits)? */
function needsCoupling(op) { return kindOf(op) === 'unitary' && wiresOf(op).length >= 2; }

function checkLayout(layout, logical, target) {
  if (!Array.isArray(layout) || layout.length < logical) throw new TranspilerError(`Layout must list a physical qubit for each of the ${logical} circuit qubits.`, 'BAD_LAYOUT');
  const seen = new Set();
  for (let l = 0; l < logical; l++) {
    const p = layout[l];
    if (!Number.isInteger(p) || p < 0 || p >= target.qubits) throw new TranspilerError(`Layout entry ${l} → ${p} is outside the target (0..${target.qubits - 1}).`, 'BAD_LAYOUT');
    if (seen.has(p)) throw new TranspilerError(`Layout uses physical qubit ${p} twice.`, 'BAD_LAYOUT');
    seen.add(p);
  }
  return layout.slice(0, logical);
}

/** Dependency graph over qubit and classical-bit wires. */
function buildDag(ops, nq) {
  const lastOnWire = new Map();
  const preds = new Int32Array(ops.length);
  const succs = ops.map(() => []);
  ops.forEach((op, i) => {
    const keys = wiresOf(op).slice();
    for (const b of op.clbits || []) keys.push(nq + b);
    if (op.cond) for (const b of op.cond.bits) keys.push(nq + b);
    const seen = new Set();
    for (const k of keys) {
      const prev = lastOnWire.get(k);
      if (prev !== undefined && !seen.has(prev)) { seen.add(prev); succs[prev].push(i); preds[i]++; }
      lastOnWire.set(k, i);
    }
  });
  return { preds, succs };
}

/**
 * Core router. `ops` act on logical qubits; returns physical ops with SWAPs inserted.
 * method 'basic': gates in order, SWAP along a shortest path. method 'sabre': front layer + lookahead heuristic.
 */
function routeCore(allOps, logical, target, layout, method, rand) {
  const N = target.qubits;
  // Terminal measurements are emitted last, so that no SWAP ever moves a qubit that was already measured
  // (a static circuit stays static and the final layout tells where every measured qubit sits).
  const ops = [], deferred = [];
  {
    const seenQubit = new Set(), seenClbit = new Set();
    for (let i = allOps.length - 1; i >= 0; i--) {
      const op = allOps[i];
      if (kindOf(op) === 'measure' && !op.cond && !seenQubit.has(op.qubits[0]) && !seenClbit.has(op.clbits[0])) deferred.push(op);
      else ops.push(op);
      for (const q of wiresOf(op)) seenQubit.add(q);
      for (const b of op.clbits || []) seenClbit.add(b);
      if (op.cond) for (const b of op.cond.bits) seenClbit.add(b);
    }
    ops.reverse(); deferred.reverse();
  }
  const { adjacency } = targetGraph(target);
  const dist = distanceMatrix(target);
  const l2p = layout.slice();
  const p2l = new Int32Array(N).fill(-1);
  l2p.forEach((p, l) => { p2l[p] = l; });
  const content = Int32Array.from({ length: N }, (_, i) => i);
  const out = [];
  let swaps = 0;

  const applySwap = (p, r) => {
    out.push(G('swap', [p, r]));
    swaps++;
    const lp = p2l[p], lr = p2l[r];
    p2l[p] = lr; p2l[r] = lp;
    if (lp >= 0) l2p[lp] = r;
    if (lr >= 0) l2p[lr] = p;
    const t = content[p]; content[p] = content[r]; content[r] = t;
  };
  const d = (p, r) => {
    const x = dist[p][r];
    if (x < 0) throw new TranspilerError(`Physical qubits ${p} and ${r} are in disconnected parts of the coupling graph; the circuit cannot be routed with this layout.`, 'DISCONNECTED_TARGET');
    return x;
  };
  /** Routing cost of a gate under the current mapping: it is executable when cost === wires − 1. */
  const cost = (op) => {
    const w = wiresOf(op);
    if (w.length === 2) return d(l2p[w[0]], l2p[w[1]]);
    const a = d(l2p[w[0]], l2p[w[1]]), b = d(l2p[w[0]], l2p[w[2]]), c = d(l2p[w[1]], l2p[w[2]]);
    return a + b + c - Math.max(a, b, c);
  };
  const executable = (op) => !needsCoupling(op) || cost(op) === wiresOf(op).length - 1;
  const stepToward = (p, goal) => {
    const want = d(p, goal) - 1;
    for (const nb of adjacency[p]) if (dist[nb][goal] === want) return nb;
    throw new TranspilerError('Internal error: no shortest-path step found.', 'INTERNAL');
  };
  const basicRoute = (op) => {
    const w = wiresOf(op);
    if (w.length === 2) {
      while (d(l2p[w[0]], l2p[w[1]]) > 1) applySwap(l2p[w[0]], stepToward(l2p[w[0]], l2p[w[1]]));
      return;
    }
    // three qubits: pull the two outer ones next to the most central one
    let centre = w[0], bestSum = Infinity;
    for (const x of w) {
      let sum = 0;
      for (const y of w) sum += d(l2p[x], l2p[y]);
      if (sum < bestSum) { bestSum = sum; centre = x; }
    }
    const others = w.filter(x => x !== centre).sort((x, y) => d(l2p[x], l2p[centre]) - d(l2p[y], l2p[centre]));
    for (const x of others) {
      let guard = 4 * N;
      while (!executable(op) && d(l2p[x], l2p[centre]) > 1) {
        applySwap(l2p[x], stepToward(l2p[x], l2p[centre]));
        if (--guard < 0) throw new TranspilerError('Internal error: three-qubit routing did not terminate.', 'INTERNAL');
      }
    }
    if (!executable(op)) throw new TranspilerError('Internal error: three-qubit gate could not be placed on a connected path.', 'INTERNAL');
  };
  const emit = (op) => { out.push(remapOp(op, q => l2p[q])); };

  for (const op of ops) {
    const w = wiresOf(op).length;
    if (needsCoupling(op) && w > 3) throw new TranspilerError(`Gate "${op.gate}" on ${w} qubits cannot be routed; decompose it first.`, 'UNSUPPORTED_OP');
  }

  if (method === 'basic') {
    for (const op of ops) {
      if (needsCoupling(op) && !executable(op)) basicRoute(op);
      emit(op);
    }
  } else {
    const { preds, succs } = buildDag(ops, logical);
    const remaining = Int32Array.from(preds);
    let front = [];
    for (let i = 0; i < ops.length; i++) if (remaining[i] === 0) front.push(i);
    const decay = new Float64Array(N).fill(1);
    let sinceProgress = 0, sinceReset = 0;
    const stallLimit = 10 * Math.max(4, Math.ceil(Math.sqrt(N)) * 2);
    const EXTENDED = 20, WEIGHT = 0.5, DECAY = 0.001;
    while (front.length) {
      // run everything that can run
      let progressed = false;
      for (let scan = true; scan;) {
        scan = false;
        const next = [];
        for (const i of front) {
          if (executable(ops[i])) {
            emit(ops[i]);
            progressed = true; scan = true;
            for (const s of succs[i]) if (--remaining[s] === 0) next.push(s);
          } else next.push(i);
        }
        front = next;
      }
      if (progressed) { decay.fill(1); sinceProgress = 0; sinceReset = 0; continue; }
      if (!front.length) break;
      if (sinceProgress >= stallLimit) {
        // release valve: force the oldest blocked gate through by shortest-path swaps
        basicRoute(ops[Math.min(...front)]);
        decay.fill(1); sinceProgress = 0; sinceReset = 0;
        continue;
      }
      // lookahead set: the next gates behind the front layer
      const extended = [];
      {
        const seen = new Set(front);
        const queue = front.slice();
        for (let head = 0; head < queue.length && extended.length < EXTENDED; head++) {
          for (const s of succs[queue[head]]) {
            if (seen.has(s)) continue;
            seen.add(s); queue.push(s);
            if (needsCoupling(ops[s])) { extended.push(s); if (extended.length >= EXTENDED) break; }
          }
        }
      }
      // candidate swaps touch a qubit of a blocked gate
      const candidates = new Map();
      for (const i of front) for (const q of wiresOf(ops[i])) {
        const p = l2p[q];
        for (const nb of adjacency[p]) candidates.set(Math.min(p, nb) * N + Math.max(p, nb), [Math.min(p, nb), Math.max(p, nb)]);
      }
      let bestScore = Infinity, best = [];
      for (const [p, r] of candidates.values()) {
        // apply virtually
        const lp = p2l[p], lr = p2l[r];
        if (lp >= 0) l2p[lp] = r;
        if (lr >= 0) l2p[lr] = p;
        let f = 0;
        for (const i of front) f += cost(ops[i]) - (wiresOf(ops[i]).length - 2);
        let score = f / front.length;
        if (extended.length) {
          let e = 0;
          for (const i of extended) e += cost(ops[i]) - (wiresOf(ops[i]).length - 2);
          score += WEIGHT * e / extended.length;
        }
        score *= Math.max(decay[p], decay[r]);
        if (lp >= 0) l2p[lp] = p;
        if (lr >= 0) l2p[lr] = r;
        if (score < bestScore - 1e-12) { bestScore = score; best = [[p, r]]; }
        else if (Math.abs(score - bestScore) <= 1e-12) best.push([p, r]);
      }
      const [p, r] = best[best.length === 1 ? 0 : Math.floor(rand() * best.length)];
      applySwap(p, r);
      decay[p] += DECAY; decay[r] += DECAY;
      sinceProgress++;
      if (++sinceReset >= 5) { decay.fill(1); sinceReset = 0; }
    }
  }
  for (const op of deferred) emit(op);
  const wirePermutation = new Array(N);
  for (let p = 0; p < N; p++) wirePermutation[content[p]] = p;
  return { ops: out, finalLayout: l2p, swaps, wirePermutation };
}

/** Weighted interaction graph of the logical circuit: weight[a][b] = number of multi-qubit gates touching both. */
function interactionWeights(c) {
  const n = c.qubits;
  const weight = Array.from({ length: n }, () => new Float64Array(n));
  for (const op of c.ops) {
    if (!needsCoupling(op)) continue;
    const w = wiresOf(op);
    for (let i = 0; i < w.length; i++) for (let j = i + 1; j < w.length; j++) { weight[w[i]][w[j]]++; weight[w[j]][w[i]]++; }
  }
  return weight;
}

/** Densest connected set of `size` physical qubits found by greedy growth from every start qubit. */
function denseSubset(target, size) {
  const N = target.qubits;
  const { adjacency } = targetGraph(target);
  let best = null, bestEdges = -1;
  for (let start = 0; start < N; start++) {
    const inSet = new Uint8Array(N);
    const links = new Int32Array(N);       // number of neighbours already in the set
    const set = [start];
    inSet[start] = 1;
    for (const nb of adjacency[start]) links[nb]++;
    let edges = 0;
    while (set.length < size) {
      let pick = -1;
      for (let q = 0; q < N; q++) if (!inSet[q] && links[q] > 0 && (pick < 0 || links[q] > links[pick])) pick = q;
      if (pick < 0) break;
      inSet[pick] = 1; set.push(pick); edges += links[pick];
      for (const nb of adjacency[pick]) links[nb]++;
    }
    if (set.length === size && edges > bestEdges) { bestEdges = edges; best = set; }
  }
  if (!best) throw new TranspilerError(`The target has no connected region of ${size} qubits, so the ${size}-qubit circuit cannot be placed.`, 'DISCONNECTED_TARGET');
  return best;
}

/** Place logical qubits inside a physical subset so that strongly interacting qubits sit close together. */
function placeInSubset(c, target, subset) {
  const n = c.qubits;
  const dist = distanceMatrix(target);
  const { adjacency } = targetGraph(target);
  const weight = interactionWeights(c);
  const inSubset = new Set(subset);
  const internalDegree = new Map(subset.map(p => [p, adjacency[p].filter(x => inSubset.has(x)).length]));
  const total = weight.map(row => row.reduce((a, b) => a + b, 0));
  const layout = new Array(n).fill(-1);
  const freePhysical = new Set(subset);
  const placed = [];
  for (let step = 0; step < n; step++) {
    // next logical qubit: strongest tie to what is already placed, then busiest overall
    let pick = -1, pickKey = [-1, -1];
    for (let l = 0; l < n; l++) {
      if (layout[l] >= 0) continue;
      let tie = 0;
      for (const m of placed) tie += weight[l][m];
      if (tie > pickKey[0] || (tie === pickKey[0] && total[l] > pickKey[1])) { pick = l; pickKey = [tie, total[l]]; }
    }
    let bestP = -1, bestCost = Infinity, bestDeg = -1;
    for (const p of freePhysical) {
      let cst = 0;
      for (const m of placed) if (weight[pick][m]) cst += weight[pick][m] * dist[p][layout[m]];
      const deg = internalDegree.get(p);
      if (cst < bestCost - 1e-12 || (Math.abs(cst - bestCost) <= 1e-12 && deg > bestDeg)) { bestP = p; bestCost = cst; bestDeg = deg; }
    }
    layout[pick] = bestP;
    freePhysical.delete(bestP);
    placed.push(pick);
  }
  return layout;
}

function denseLayoutImpl(c, target) { return placeInSubset(c, target, denseSubset(target, c.qubits)); }

/** SABRE layout: refine start layouts by routing the circuit forwards and backwards, keep the one needing fewest SWAPs. */
function sabreLayoutImpl(c, target, seed, trials) {
  const n = c.qubits;
  const rand = rng(seed);
  const forward = c.ops, backward = c.ops.slice().reverse();
  const starts = [];
  const dense = denseSubset(target, n);
  starts.push(placeInSubset(c, target, dense));
  if (trials > 1) starts.push(range(n));
  if (starts.length < trials) {
    // further starts: breadth-first balls around the best-connected qubits (random order among equals)
    const { adjacency, degree } = targetGraph(target);
    const centres = range(target.qubits).map(q => [q, rand()]).sort((x, y) => (degree[y[0]] - degree[x[0]]) || (x[1] - y[1])).map(x => x[0]);
    for (const centre of centres) {
      if (starts.length >= trials) break;
      const seen = new Set([centre]);
      const ball = [centre];
      for (let head = 0; head < ball.length && ball.length < n; head++) {
        for (const nb of adjacency[ball[head]]) if (!seen.has(nb) && ball.length < n) { seen.add(nb); ball.push(nb); }
      }
      if (ball.length === n) starts.push(placeInSubset(c, target, ball));
    }
  }
  let best = null, bestSwaps = Infinity;
  for (const start of starts) {
    let layout = start;
    let ok = true;
    try {
      const startScore = routeCore(forward, n, target, start, 'sabre', rand).swaps;
      if (startScore < bestSwaps) { bestSwaps = startScore; best = start.slice(); }
      if (bestSwaps === 0) break;
      for (let iteration = 0; iteration < 2; iteration++) {
        layout = routeCore(forward, n, target, layout, 'sabre', rand).finalLayout;
        layout = routeCore(backward, n, target, layout, 'sabre', rand).finalLayout;
      }
      const score = routeCore(forward, n, target, layout, 'sabre', rand).swaps;
      if (score < bestSwaps) { bestSwaps = score; best = layout.slice(); }
    } catch (e) {
      if (!(e instanceof TranspilerError) || e.code !== 'DISCONNECTED_TARGET') throw e;
      ok = false;
    }
    if (ok && bestSwaps === 0) break;
  }
  if (!best) throw new TranspilerError('No start layout lies inside a single connected region of the target.', 'DISCONNECTED_TARGET');
  return best;
}

function chooseLayoutImpl(c, target, method, seed, trials) {
  if (c.qubits > target.qubits) {
    throw new TranspilerError(`The circuit has ${c.qubits} qubits but target "${target.name || target.id}" only has ${target.qubits}. Choose a larger target or reduce the circuit.`, 'CIRCUIT_TOO_WIDE');
  }
  switch (method) {
    case 'trivial': return range(c.qubits);
    case 'dense': return denseLayoutImpl(c, target);
    case 'sabre': return sabreLayoutImpl(c, target, seed, trials);
    default: throw new TranspilerError(`Unknown layout method "${method}" (use trivial, dense or sabre).`, 'BAD_OPTION');
  }
}

/**
 * Choose an initial layout.
 * @param {Circuit|object} circuit  circuit whose gates act on ≤ 2 qubits (3 for native three-qubit gates)
 * @param {object} target
 * @param {object} [opts] { method: 'trivial' | 'dense' | 'sabre' = 'sabre', seed = 1, trials = 4 }
 * @returns {number[]} layout[logical] = physical qubit
 * @throws {TranspilerError} 'CIRCUIT_TOO_WIDE', 'DISCONNECTED_TARGET'
 */
export function chooseLayout(circuit, target, opts = {}) {
  return chooseLayoutImpl(prepare(circuit), target, opts.method || 'sabre', opts.seed ?? 1, opts.trials ?? 4);
}

function routeImpl(c, target, layout, method, seed) {
  if (method !== 'basic' && method !== 'sabre') throw new TranspilerError(`Unknown routing method "${method}" (use basic or sabre).`, 'BAD_OPTION');
  const r = routeCore(c.ops, c.qubits, target, layout, method, rng(seed));
  const out = new Circuit(target.qubits, c.clbits, c.name);
  out.ops = r.ops;
  out.phase = c.phase || 0;
  out.meta = c.meta ? JSON.parse(JSON.stringify(c.meta)) : {};
  return { circuit: out, initialLayout: layout.slice(), finalLayout: r.finalLayout, wirePermutation: r.wirePermutation, swaps: r.swaps };
}

/**
 * Map a circuit onto the target and insert SWAP gates so that every multi-qubit gate acts on coupled
 * qubits (a native three-qubit gate needs its qubits on a connected path). Measurements, resets and
 * classically conditioned gates follow their qubits; classical bits are untouched.
 * @param {Circuit|object} circuit
 * @param {object} target
 * @param {object} [opts] { method: 'basic' | 'sabre' = 'sabre', initialLayout = trivial, seed = 1 }
 * @returns {{ circuit: Circuit, initialLayout: number[], finalLayout: number[], wirePermutation: number[], swaps: number }}
 *   `circuit` has `target.qubits` qubits and still contains `swap` ops; `finalLayout[logical]` is where each
 *   logical qubit ends; `wirePermutation[p]` is where the state that started on physical qubit p ends.
 */
export function route(circuit, target, opts = {}) {
  const c = prepare(circuit);
  if (c.qubits > target.qubits) {
    throw new TranspilerError(`The circuit has ${c.qubits} qubits but target "${target.name || target.id}" only has ${target.qubits}.`, 'CIRCUIT_TOO_WIDE');
  }
  const layout = checkLayout(opts.initialLayout || range(c.qubits), c.qubits, target);
  return routeImpl(c, target, layout, opts.method || 'sabre', opts.seed ?? 1);
}

// ── optimisation passes ──────────────────────────────────────────────────────

/** Wire keys of an op for dependency tracking: qubits, then classical bits offset by the qubit count. */
function wireKeys(op, nq) {
  const keys = wiresOf(op).slice();
  for (const b of op.clbits || []) keys.push(nq + b);
  if (op.cond) for (const b of op.cond.bits) keys.push(nq + b);
  return keys;
}

function sameWireSet(a, b) {
  const wa = wiresOf(a), wb = wiresOf(b);
  if (wa.length !== wb.length) return false;
  for (const q of wa) if (!wb.includes(q)) return false;
  return true;
}

/** φ when the op is e^{iφ}·identity (ops on ≤ 3 qubits are checked numerically), else null. */
function identityPhaseOfOp(op) {
  if (kindOf(op) !== 'unitary') return null;
  if (op.gate === 'id') return 0;
  if (!(op.params && op.params.length) && op.gate !== 'unitary') return null;   // no fixed library gate is the identity
  const wires = wiresOf(op);
  if (wires.length > 3) return null;
  return identityPhase(localMatrix(op, wires), 1e-9);
}

/** φ when b·a = e^{iφ}·identity (same wires, ≤ 3 qubits), else null. */
function inversePhase(a, b) {
  const wires = wiresOf(a);
  if (wires.length > 3 || !sameWireSet(a, b)) return null;
  const ga = gateDef(a.gate), gb = gateDef(b.gate);
  // cheap rejections: two fixed gates can only cancel when one is the declared inverse of the other
  if (!(a.params && a.params.length) && !(b.params && b.params.length) && a.gate !== 'unitary' && b.gate !== 'unitary' && ga.inv && ga.inv([])[0] !== gb.id) return null;
  const index = new Map(wires.map((w, i) => [w, i]));
  const m = seqMatrix([remapOp(a, q => index.get(q)), remapOp(b, q => index.get(q))], wires.length);
  return identityPhase(m, 1e-9);
}

const AXIS_GATES = {
  z: ['rz', PI, PI / 2], s: ['rz', PI / 2, PI / 4], sdg: ['rz', -PI / 2, -PI / 4], t: ['rz', PI / 4, PI / 8], tdg: ['rz', -PI / 4, -PI / 8],
  x: ['rx', PI, PI / 2], sx: ['rx', PI / 2, PI / 4], sxdg: ['rx', -PI / 2, -PI / 4], y: ['ry', PI, PI / 2],
};

/** A single-qubit gate as e^{i·phase}·R_axis(angle), or null when it is not a rotation about X, Y or Z. */
function axisRotation(op) {
  if (op.qubits.length !== 1 || (op.controls && op.controls.length)) return null;
  const fixed = AXIS_GATES[op.gate];
  if (fixed) return { axis: fixed[0], angle: fixed[1], phase: fixed[2] };
  if (op.gate === 'rz' || op.gate === 'rx' || op.gate === 'ry') return { axis: op.gate, angle: op.params[0], phase: 0 };
  if (op.gate === 'p') return { axis: 'rz', angle: op.params[0], phase: op.params[0] / 2 };
  return null;
}

const ADDITIVE_GATES = ['rzz', 'rxx', 'ryy', 'rzx', 'cp', 'crz', 'crx', 'cry', 'mcp'];

/** Merge two plain unitary ops on the same wires into one. Returns { op | null, phase } or undefined when they do not merge. */
function mergePair(a, b) {
  const ra = axisRotation(a), rb = axisRotation(b);
  if (ra && rb) {
    if (ra.axis !== rb.axis || a.qubits[0] !== b.qubits[0]) return undefined;
    const q = a.qubits[0];
    if (a.gate === 'p' && b.gate === 'p') {
      const lam = wrapAngle(a.params[0] + b.params[0]);
      return { op: Math.abs(lam) < EPS ? null : G('p', q, [lam]), phase: 0 };
    }
    const sum = ra.angle + rb.angle;
    const angle = wrapAngle(sum);
    const turns = Math.round((sum - angle) / TWO_PI);
    const phase = ra.phase + rb.phase + (Math.abs(turns) % 2 === 1 ? PI : 0);
    return { op: Math.abs(angle) < EPS ? null : G(ra.axis, q, [angle]), phase };
  }
  if (a.gate !== b.gate || !ADDITIVE_GATES.includes(a.gate)) return undefined;
  if ((a.controls && a.controls.length) || (b.controls && b.controls.length)) return undefined;
  const g = gateDef(a.gate);
  const ordered = a.qubits.length === b.qubits.length && a.qubits.every((q, i) => q === b.qubits[i]);
  if (!ordered && !(g.symmetric && sameWireSet(a, b))) return undefined;
  const merged = G(a.gate, a.qubits, [a.params[0] + b.params[0]]);
  const idPhase = identityPhaseOfOp(merged);
  if (idPhase !== null) return { op: null, phase: idPhase };
  return { op: merged, phase: 0 };
}

/** Shared engine of the adjacent-pair passes. */
function peephole(c, { cancel, merge }) {
  const nq = c.qubits;
  const out = [];
  const stacks = new Map();
  let phase = c.phase || 0;
  const stackOf = (k) => { let s = stacks.get(k); if (!s) { s = []; stacks.set(k, s); } return s; };
  for (const op of c.ops) {
    const keys = wireKeys(op, nq);
    if (isPlainUnitary(op)) {
      let j = -2;
      for (const k of keys) {
        const s = stackOf(k);
        const top = s.length ? s[s.length - 1] : -1;
        if (j === -2) j = top; else if (j !== top) { j = -1; break; }
      }
      if (j >= 0 && isPlainUnitary(out[j]) && sameWireSet(out[j], op)) {
        let done = false;
        if (merge) {
          const r = mergePair(out[j], op);
          if (r) {
            phase += r.phase;
            if (r.op) out[j] = r.op;
            else { out[j] = null; for (const k of keys) stackOf(k).pop(); }
            done = true;
          }
        }
        if (!done && cancel) {
          const ph = inversePhase(out[j], op);
          if (ph !== null) { phase += ph; out[j] = null; for (const k of keys) stackOf(k).pop(); done = true; }
        }
        if (done) continue;
      }
    }
    const idx = out.length;
    out.push(op);
    for (const k of keys) stackOf(k).push(idx);
  }
  return rebuild(c, out.filter(Boolean), phase);
}

/**
 * Cancel adjacent gate pairs whose product is the identity (H·H, CX·CX, CZ·CZ in either qubit order,
 * S·S†, RZ(a)·RZ(−a), …); cascades are resolved in one sweep. Pairs are compared numerically, so the
 * global phase is tracked exactly.
 * @param {Circuit|object} circuit
 * @returns {Circuit}
 */
export function cancelInversePairs(circuit) { return peephole(prepare(circuit), { cancel: true, merge: false }); }

/**
 * Merge adjacent rotations about the same axis: Z-family (z, s, t, p, rz), X-family (x, sx, rx),
 * Y-family, and rzz / rxx / ryy / rzx / cp / crz / crx / cry / mcp on the same qubits.
 * @param {Circuit|object} circuit
 * @returns {Circuit}
 */
export function mergeRotations(circuit) { return peephole(prepare(circuit), { cancel: false, merge: true }); }

function removeIdentitiesImpl(c) {
  let phase = c.phase || 0;
  const ops = [];
  for (const op of c.ops) {
    const ph = identityPhaseOfOp(op);
    if (ph === null) { ops.push(op); continue; }
    if (!op.cond) phase += ph;
  }
  return rebuild(c, ops, phase);
}

/**
 * Remove identity gates: `id`, rotations by multiples of 2π, U(0,0,0), explicit matrices equal to e^{iφ}·I.
 * @param {Circuit|object} circuit
 * @returns {Circuit}
 */
export function removeIdentities(circuit) { return removeIdentitiesImpl(prepare(circuit)); }

const AXIS_Z = 1, AXIS_X = 2, AXIS_Y = 4;
const BASE_AXIS = { id: 7, z: 1, s: 1, sdg: 1, t: 1, tdg: 1, p: 1, rz: 1, x: 2, sx: 2, sxdg: 2, rx: 2, y: 4, ry: 4 };

/** Which Paulis on `wire` commute with the op (bit mask Z=1, X=2, Y=4). */
function commutingAxes(op, wire) {
  if (op.controls && op.controls.includes(wire)) return AXIS_Z;
  const g = gateDef(op.gate);
  const idx = op.qubits.indexOf(wire);
  if (g.variadic === 'controls') return idx < op.qubits.length - 1 ? AXIS_Z : (BASE_AXIS[g.base] || 0);
  if (g.ctrl > 0) return idx < g.ctrl ? AXIS_Z : (BASE_AXIS[g.base] || 0);
  switch (g.id) {
    case 'rzz': return AXIS_Z;
    case 'rxx': return AXIS_X;
    case 'ryy': return AXIS_Y;
    case 'rzx': return idx === 0 ? AXIS_Z : AXIS_X;
    case 'ecr': return idx === 1 ? AXIS_X : 0;
    default: return BASE_AXIS[g.id] || 0;
  }
}

/** Sufficient test: two gates commute when on every shared wire both commute with a common Pauli. */
function gatesCommute(a, b) {
  const wb = wiresOf(b);
  for (const w of wiresOf(a)) {
    if (!wb.includes(w)) continue;
    if ((commutingAxes(a, w) & commutingAxes(b, w)) === 0) return false;
  }
  return true;
}

function commutativeCancellationImpl(c) {
  const nq = c.qubits;
  let phase = c.phase || 0;
  let ops = c.ops.slice();
  for (let sweep = 0; sweep < 4; sweep++) {
    let changed = false;
    const keysOf = ops.map(op => wireKeys(op, nq));
    const lists = new Map();
    const position = ops.map(() => []);
    ops.forEach((op, i) => {
      keysOf[i].forEach((k, slot) => {
        let list = lists.get(k);
        if (!list) { list = []; lists.set(k, list); }
        position[i][slot] = list.length;
        list.push(i);
      });
    });
    for (let i = 0; i < ops.length; i++) {
      const a = ops[i];
      if (!a || !isPlainUnitary(a) || wiresOf(a).length > 3) continue;
      const keys = keysOf[i];
      const ptr = position[i].map(p => p + 1);
      for (let steps = 0; steps < 256; steps++) {
        let j = Infinity;
        for (let slot = 0; slot < keys.length; slot++) {
          const list = lists.get(keys[slot]);
          while (ptr[slot] < list.length && ops[list[ptr[slot]]] === null) ptr[slot]++;
          if (ptr[slot] < list.length && list[ptr[slot]] < j) j = list[ptr[slot]];
        }
        if (j === Infinity) break;
        for (let slot = 0; slot < keys.length; slot++) {
          const list = lists.get(keys[slot]);
          if (ptr[slot] < list.length && list[ptr[slot]] === j) ptr[slot]++;
        }
        const b = ops[j];
        if (!isPlainUnitary(b)) break;
        if (sameWireSet(a, b)) {
          const r = mergePair(a, b);
          if (r) { ops[i] = null; ops[j] = r.op; phase += r.phase; changed = true; break; }
          const ph = inversePhase(a, b);
          if (ph !== null) { ops[i] = null; ops[j] = null; phase += ph; changed = true; break; }
        }
        if (!gatesCommute(a, b)) break;
      }
    }
    ops = ops.filter(Boolean);
    if (!changed) break;
  }
  return rebuild(c, ops, phase);
}

/**
 * Commutation-aware cancellation: a gate is moved forward past gates it commutes with (RZ through a CX
 * control or a CZ, X / RX through a CX target, CX past CX sharing a control or a target, …) and is
 * cancelled against its inverse or merged with a rotation about the same axis.
 * @param {Circuit|object} circuit
 * @returns {Circuit}
 */
export function commutativeCancellation(circuit) { return commutativeCancellationImpl(prepare(circuit)); }

function consolidate2qImpl(c, basis, opts = {}) {
  const out = [];
  let phase = c.phase || 0;
  const open = new Map();        // qubit → block
  const pending = new Map();     // qubit → single-qubit ops waiting for a block
  const pend = (q) => { let p = pending.get(q); if (!p) { p = []; pending.set(q, p); } return p; };
  const closeBlock = (block) => {
    open.delete(block.a); open.delete(block.b);
    if (block.count >= 2) {
      const local = block.ops.map(op => remapOp(op, q => (q === block.a ? 0 : 1)));
      const s = synthesize2q(seqMatrix(local, 2), basis.entangler, { approximationDegree: opts.approximationDegree });
      if (s.entanglers < block.count) {
        if (opts.stats) {
          opts.stats.blocksResynthesised = (opts.stats.blocksResynthesised || 0) + 1;
          if (s.fidelity < 1) { opts.stats.approximations++; opts.stats.minFidelity = Math.min(opts.stats.minFidelity, s.fidelity); }
        }
        for (const o of s.ops) out.push(remapOp(o, q => (q === 0 ? block.a : block.b)));
        phase += s.phase;
        return;
      }
    }
    for (const op of block.ops) out.push(op);
  };
  const flushQubit = (q) => {
    const block = open.get(q);
    if (block) closeBlock(block);
    const p = pending.get(q);
    if (p && p.length) { for (const op of p) out.push(op); pending.set(q, []); }
  };
  for (const op of c.ops) {
    if (isPlainUnitary(op) && !(op.controls && op.controls.length) && op.qubits.length <= 2) {
      if (op.qubits.length === 1) {
        const q = op.qubits[0];
        const block = open.get(q);
        if (block) block.ops.push(op); else pend(q).push(op);
        continue;
      }
      const [a, b] = op.qubits;
      const block = open.get(a);
      if (block && block === open.get(b)) { block.ops.push(op); block.count++; continue; }
      if (block) closeBlock(block);
      if (open.get(b)) closeBlock(open.get(b));
      const fresh = { a, b, ops: [...pend(a), ...pend(b), op], count: 1 };
      pending.set(a, []); pending.set(b, []);
      open.set(a, fresh); open.set(b, fresh);
      continue;
    }
    for (const q of wiresOf(op)) flushQubit(q);
    out.push(op);
  }
  for (const q of range(c.qubits)) flushQubit(q);
  return rebuild(c, out, phase);
}

/**
 * Two-qubit block resynthesis: every maximal run of gates on one pair of qubits is multiplied into a
 * 4×4 unitary and re-expressed with the minimal number of entanglers (KAK); the block is replaced only
 * when that lowers its two-qubit gate count. Single-qubit gates come out as `u` (run `fuse1q` afterwards).
 * @param {Circuit|object} circuit
 * @param {object|string|string[]} [basis='universal']
 * @param {object} [opts] { approximationDegree = 1 }
 * @returns {Circuit}
 */
export function consolidate2q(circuit, basis = 'universal', opts) { return consolidate2qImpl(prepare(circuit), resolveBasis(basis), opts); }

function isDiagonalOp(op) {
  const g = gateDef(op.gate);
  if (g.kind !== 'unitary') return false;
  if (g.diagonal) return true;
  const wires = wiresOf(op);
  if (wires.length > 2 || !(op.gate === 'u' || op.gate === 'unitary')) return false;
  return isDiagonalMatrix(localMatrix(op, wires), 1e-10);
}

function removeDiagonalBeforeMeasureImpl(c, info) {
  if (c.ops.some(op => op.cond || kindOf(op) === 'reset')) return c;
  const measuredNext = new Uint8Array(c.qubits);   // 1: only a terminal measurement follows on this wire
  const touched = new Uint8Array(c.qubits);
  const keep = new Array(c.ops.length).fill(true);
  let removed = 0;
  for (let i = c.ops.length - 1; i >= 0; i--) {
    const op = c.ops[i];
    const kind = kindOf(op);
    if (kind === 'barrier' || kind === 'delay') continue;
    const wires = wiresOf(op);
    if (kind === 'measure') {
      const q = op.qubits[0];
      measuredNext[q] = touched[q] ? 0 : 1;
      touched[q] = 1;
      continue;
    }
    if (kind === 'unitary' && wires.every(q => measuredNext[q]) && isDiagonalOp(op)) { keep[i] = false; removed++; continue; }
    for (const q of wires) { measuredNext[q] = 0; touched[q] = 1; }
  }
  if (info) info.removed = (info.removed || 0) + removed;
  return removed ? rebuild(c, c.ops.filter((_, i) => keep[i])) : c;
}

/**
 * Remove diagonal gates (z, s, t, rz, p, cz, cp, rzz, …) that sit directly in front of terminal
 * measurements on all their qubits. This keeps every measurement distribution but changes the
 * circuit's unitary by a final diagonal; static circuits only (no reset / feed-forward).
 * @param {Circuit|object} circuit
 * @returns {Circuit}
 */
export function removeDiagonalBeforeMeasure(circuit) { return removeDiagonalBeforeMeasureImpl(prepare(circuit)); }

function removeDiagonalOnZeroImpl(c, info) {
  const fresh = new Uint8Array(c.qubits).fill(1);    // qubit is still exactly |0⟩
  const ops = [];
  let phase = c.phase || 0;
  let removed = 0;
  for (const op of c.ops) {
    const kind = kindOf(op);
    if (kind === 'barrier' || kind === 'delay' || kind === 'measure') { ops.push(op); continue; }
    if (kind === 'reset') {
      if (fresh[op.qubits[0]]) { removed++; continue; }
      fresh[op.qubits[0]] = 1; ops.push(op);
      continue;
    }
    const wires = wiresOf(op);
    if (op.cond) { for (const q of wires) fresh[q] = 0; ops.push(op); continue; }
    const g = gateDef(op.gate);
    const { targets, controls, u } = resolveOp(op);
    if (controls.some(q => fresh[q])) { removed++; continue; }                       // a control is |0⟩: the gate never fires
    if (controls.length && targets.every(q => fresh[q]) && isDiagonalMatrix(u, 1e-12) && Math.abs(u[0] - 1) < 1e-12 && Math.abs(u[1]) < 1e-12) { removed++; continue; }
    if (wires.length <= 3 && wires.every(q => fresh[q]) && isDiagonalOp(op)) {
      const m = localMatrix(op, wires);
      phase += Math.atan2(m[1], m[0]);
      removed++;
      continue;
    }
    if (g.id === 'swap' && !controls.length) {
      const [a, b] = op.qubits;
      if (fresh[a] && fresh[b]) { removed++; continue; }
      if (fresh[a] !== fresh[b]) {
        const [full, empty] = fresh[b] ? [a, b] : [b, a];
        ops.push(G('cx', [full, empty]), G('cx', [empty, full]));     // SWAP with |0⟩ needs two CX
        fresh[full] = 1; fresh[empty] = 0;
        removed++;
        continue;
      }
    }
    for (const q of wires) fresh[q] = 0;
    ops.push(op);
  }
  if (info) info.removed = (info.removed || 0) + removed;
  return removed ? rebuild(c, ops, phase) : c;
}

/**
 * Simplify under the assumption that every qubit starts in |0⟩: drop diagonal gates acting on untouched
 * qubits (phase is tracked), gates whose control is still |0⟩, redundant resets, and turn a SWAP with an
 * untouched qubit into two CX. The result equals the input only on the |0…0⟩ input state.
 * @param {Circuit|object} circuit
 * @returns {Circuit}
 */
export function removeDiagonalOnZero(circuit) { return removeDiagonalOnZeroImpl(prepare(circuit)); }

function quickCounts(c) {
  let size = 0, twoQubit = 0;
  for (const op of c.ops) {
    const kind = kindOf(op);
    if (kind === 'barrier' || kind === 'delay' || kind === 'measure' || kind === 'reset') continue;
    size++;
    if (wiresOf(op).length >= 2) twoQubit++;
  }
  return { size, twoQubit };
}

/** Run a list of circuit → circuit functions repeatedly until neither the 2q count nor the size improves. */
function fixedPoint(c, steps, maxIterations = 8) {
  let best = c, bestCounts = quickCounts(c);
  let iterations = 0;
  for (; iterations < maxIterations; iterations++) {
    let cur = best;
    for (const step of steps) cur = step(cur);
    const counts = quickCounts(cur);
    const better = counts.twoQubit < bestCounts.twoQubit || (counts.twoQubit === bestCounts.twoQubit && counts.size < bestCounts.size);
    if (!better) { if (iterations === 0 && counts.twoQubit === bestCounts.twoQubit && counts.size === bestCounts.size) best = cur; break; }
    best = cur; bestCounts = counts;
  }
  return { circuit: best, iterations };
}

/**
 * Template clean-up loop: commutation-aware cancellation, inverse cancellation, rotation merging,
 * identity removal and single-qubit fusion (plus two-qubit block resynthesis when `resynthesis` is set),
 * repeated until the gate counts stop improving.
 * @param {Circuit|object} circuit
 * @param {object} [opts] { basis = 'universal', target (for direction fixing), resynthesis = false, approximationDegree = 1, maxIterations = 8 }
 * @returns {Circuit}
 */
export function optimizeToFixedPoint(circuit, opts = {}) {
  return optimizeLoopImpl(prepare(circuit), resolveBasis(opts.basis), opts.target || null, opts).circuit;
}

function optimizeLoopImpl(c, basis, target, opts = {}) {
  const steps = [commutativeCancellationImpl, (x) => peephole(x, { cancel: true, merge: true }), removeIdentitiesImpl];
  if (opts.resynthesis) {
    steps.push((x) => consolidate2qImpl(x, basis, opts));
    if (target && target.directed) steps.push((x) => fixDirectionImpl(x, target));
  }
  steps.push((x) => translate1qImpl(x, basis, true));
  return fixedPoint(c, steps, opts.maxIterations || 8);
}

// ── scheduling ───────────────────────────────────────────────────────────────

/** Illustrative duration of one op in ns (a per-gate entry in `target.durations` wins). */
function opDuration(op, target) {
  const d = target.durations || {};
  const kind = kindOf(op);
  if (kind === 'barrier') return 0;
  if (kind === 'delay') return Math.max(0, Number(op.params && op.params[0]) || 0);
  if (d[op.gate] !== undefined) return d[op.gate];
  if (kind === 'measure') return d.measure ?? 0;
  if (kind === 'reset') return d.reset ?? 0;
  const w = wiresOf(op).length;
  if (w === 1) return (BASE_AXIS[op.gate] === AXIS_Z || op.gate === 'id') ? (d.virtualZ ?? 0) : (d.oneQubit ?? 0);
  if (w === 2) return d.twoQubit ?? 0;
  return d.threeQubit ?? 2 * (d.twoQubit ?? 0);
}

function computeSchedule(c, target) {
  const ready = new Float64Array(c.qubits);
  const clReady = new Float64Array(Math.max(1, c.clbits));
  const first = new Float64Array(c.qubits).fill(-1), busy = new Float64Array(c.qubits);
  const start = [], duration = [];
  let total = 0;
  for (const op of c.ops) {
    const wires = wiresOf(op);
    const dur = opDuration(op, target);
    let t = 0;
    for (const q of wires) t = Math.max(t, ready[q]);
    const bits = [...(op.clbits || []), ...((op.cond && op.cond.bits) || [])];
    for (const b of bits) t = Math.max(t, clReady[b]);
    start.push(t); duration.push(dur);
    for (const q of wires) {
      ready[q] = t + dur;
      if (kindOf(op) !== 'barrier') { if (first[q] < 0) first[q] = t; busy[q] += dur; }
    }
    for (const b of bits) clReady[b] = t + dur;
    total = Math.max(total, t + dur);
  }
  let idle = 0;
  for (let q = 0; q < c.qubits; q++) if (first[q] >= 0) idle += Math.max(0, ready[q] - first[q] - busy[q]);
  return { unit: 'ns', start, duration, total, idleTotal: idle, estimate: true };
}

function scheduleImpl(c, target) {
  const out = rebuild(c, c.ops);
  out.meta.schedule = computeSchedule(c, target);
  return out;
}

/**
 * ASAP schedule from the target's illustrative durations. The circuit is unchanged; the result carries
 * `meta.schedule = { unit:'ns', start:number[], duration:number[], total, idleTotal, estimate:true }`
 * (arrays are indexed like `ops`; `delay` parameters are read as ns).
 * @param {Circuit|object} circuit
 * @param {object} target
 * @returns {Circuit}
 */
export function schedule(circuit, target) { return scheduleImpl(prepare(circuit), target); }

function ddImpl(c, target, opts = {}) {
  const basis = target.basis;
  const pulse = basis.gates.includes('x') ? [() => ({ gate: 'x' }), () => ({ gate: 'x' })]
    : basis.gates.includes('rx') ? [() => ({ gate: 'rx', params: [PI] }), () => ({ gate: 'rx', params: [-PI] })]
      : basis.gates.includes('u') ? [() => ({ gate: 'u', params: [PI, 0, PI] }), () => ({ gate: 'u', params: [PI, 0, PI] })]
        : null;
  if (!pulse) throw new TranspilerError('Dynamical decoupling needs an x, rx or u gate in the target basis.', 'BAD_OPTION');
  const sched = computeSchedule(c, target);
  const pulseDuration = opDuration(G(pulse[0]().gate, 0, pulse[0]().params), target);
  const minIdle = opts.minIdleNs ?? Math.max(4 * pulseDuration, 2 * pulseDuration + 1);
  const lastEnd = new Float64Array(c.qubits).fill(-1);
  const lastUnitary = new Uint8Array(c.qubits);
  const ops = [];
  let windows = 0;
  c.ops.forEach((op, i) => {
    const kind = kindOf(op);
    for (const q of wiresOf(op)) {
      const gap = sched.start[i] - lastEnd[q];
      if (kind !== 'barrier' && lastEnd[q] >= 0 && lastUnitary[q] && gap >= minIdle && gap > 2 * pulseDuration) {
        const free = gap - 2 * pulseDuration;
        const a = pulse[0](), b = pulse[1]();
        ops.push(G('delay', q, [free / 4]), G(a.gate, q, a.params), G('delay', q, [free / 2]), G(b.gate, q, b.params), G('delay', q, [free / 4]));
        windows++;
      }
    }
    ops.push(op);
    for (const q of wiresOf(op)) {
      if (kind === 'barrier') continue;
      lastEnd[q] = sched.start[i] + sched.duration[i];
      lastUnitary[q] = kind === 'unitary' || kind === 'delay' ? (kind === 'delay' ? lastUnitary[q] : 1) : 0;
    }
  });
  const out = rebuild(c, ops);
  out.meta.schedule = computeSchedule(out, target);
  out.meta.dynamicalDecoupling = { sequence: 'X-X', windows, pulses: 2 * windows, minIdleNs: minIdle, note: 'Identity on an ideal simulator; only matters for noisy runs.' };
  return out;
}

/**
 * Insert an X–X echo (delay τ/4 · X · delay τ/2 · X · delay τ/4) into every idle window of at least
 * `minIdleNs` that follows a gate on the same qubit. The inserted pair is the identity, so this only
 * affects noisy simulations. Re-schedules and records `meta.dynamicalDecoupling`.
 * @param {Circuit|object} circuit  physical circuit in the target basis
 * @param {object} target
 * @param {object} [opts] { minIdleNs = max(4·t_X, 2·t_X + 1) }
 * @returns {Circuit}
 */
export function insertDynamicalDecoupling(circuit, target, opts) { return ddImpl(prepare(circuit), target, opts); }

// ── metrics ──────────────────────────────────────────────────────────────────

/**
 * Size / depth statistics of a circuit.
 * @param {Circuit|object} circuit
 * @returns {{ qubits:number, clbits:number, activeQubits:number, size:number, depth:number, oneQubit:number, twoQubit:number,
 *   multiQubit:number, swaps:number, measurements:number, resets:number, conditionals:number, tCount:number, nonClifford:number,
 *   counts:Record<string, number> }}
 */
export function countMetrics(circuit) {
  const c = Circuit.from(circuit);
  const s = c.stats();
  const active = new Set();
  for (const op of c.ops) if (GATES[op.gate] === undefined || GATES[op.gate].kind !== 'barrier') for (const q of wiresOf(op)) active.add(q);
  return {
    qubits: s.qubits, clbits: s.clbits, activeQubits: active.size, size: s.size, depth: s.depth,
    oneQubit: s.size - s.twoQubit - s.multiQubit, twoQubit: s.twoQubit, multiQubit: s.multiQubit, swaps: s.counts.swap || 0,
    measurements: s.measurements, resets: s.resets, conditionals: s.conditionals, tCount: s.tCount, nonClifford: s.nonClifford,
    counts: s.counts,
  };
}

/**
 * Rough success-probability estimate: the product of (1 − error) over all gates and measurements, using the
 * target's illustrative error rates (Z-type gates are free when `durations.virtualZ` is 0). Idle decoherence
 * and crosstalk are ignored. This is an estimate for comparing compilations, not a prediction.
 * @param {Circuit|object} circuit  physical circuit
 * @param {object} target
 * @returns {{ fidelity:number, oneQubitGates:number, twoQubitGates:number, threeQubitGates:number, measurements:number, estimate:true, note:string }}
 */
export function estimateFidelity(circuit, target) {
  const c = Circuit.from(circuit);
  const e = target.errors || {};
  const virtualZ = (target.durations || {}).virtualZ === 0;
  let logF = 0, one = 0, two = 0, three = 0, measurements = 0;
  for (const op of c.ops) {
    const kind = kindOf(op);
    let err = 0;
    if (kind === 'measure') { err = e.readout ?? 0; measurements++; }
    else if (kind === 'unitary') {
      const w = wiresOf(op).length;
      if (e[op.gate] !== undefined) err = e[op.gate];
      else if (w === 1) err = (virtualZ && (BASE_AXIS[op.gate] === AXIS_Z || op.gate === 'id')) ? 0 : (e.oneQubit ?? 0);
      else if (w === 2) err = e.twoQubit ?? 0;
      else err = e.threeQubit ?? Math.min(0.999, 3 * (e.twoQubit ?? 0));
      if (w === 1) { if (err > 0) one++; } else if (w === 2) two++; else three++;
    }
    logF += Math.log(Math.max(1e-300, 1 - err));
  }
  return {
    fidelity: Math.exp(logF), oneQubitGates: one, twoQubitGates: two, threeQubitGates: three, measurements, estimate: true,
    note: 'Product of (1 − error) over gates and readouts with illustrative error rates; ignores idle decoherence and crosstalk.',
  };
}

/**
 * Human-readable layout, e.g. "q0→5 q1→6 | final q0→6 q1→5".
 * @param {{ initial:number[], final?:number[] }|number[]} layout
 * @returns {string}
 */
export function layoutToString(layout) {
  const initial = Array.isArray(layout) ? layout : layout.initial;
  const final = Array.isArray(layout) ? null : layout.final;
  const fmt = (arr) => arr.map((p, l) => `q${l}→${p}`).join(' ');
  let s = fmt(initial);
  if (final && final.some((p, l) => p !== initial[l])) s += ` | final ${fmt(final)}`;
  return s;
}

/**
 * List everything in a physical circuit that the target cannot run as is.
 * @param {Circuit|object} circuit
 * @param {object} target
 * @returns {string[]} empty when the circuit only uses basis gates on coupled qubits in an allowed direction
 */
export function conformanceIssues(circuit, target) {
  const c = Circuit.from(circuit);
  const graph = targetGraph(target);
  const dist = distanceMatrix(target);
  const issues = [];
  if (c.qubits > target.qubits) issues.push(`circuit has ${c.qubits} qubits, target has ${target.qubits}`);
  c.ops.forEach((op, i) => {
    if (kindOf(op) !== 'unitary') return;
    if (!target.basis.gates.includes(op.gate) || (op.controls && op.controls.length)) issues.push(`op ${i}: "${op.gate}"${op.controls && op.controls.length ? ' with controls' : ''} is not a basis gate`);
    const w = wiresOf(op);
    if (w.some(q => q >= target.qubits)) return;
    if (w.length === 2) {
      if (!graph.coupled(w[0], w[1])) issues.push(`op ${i}: ${op.gate} on [${w.join(', ')}] is not on a coupled pair`);
      else if (!graph.hasDirected(w[0], w[1]) && !gateDef(op.gate).symmetric) issues.push(`op ${i}: ${op.gate} on [${w.join(', ')}] runs against the coupler direction`);
    } else if (w.length === 3) {
      const a = dist[w[0]][w[1]], b = dist[w[0]][w[2]], d3 = dist[w[1]][w[2]];
      if (a < 0 || b < 0 || d3 < 0 || a + b + d3 - Math.max(a, b, d3) !== 2) issues.push(`op ${i}: ${op.gate} on [${w.join(', ')}] is not on a connected path`);
    } else if (w.length > 3) issues.push(`op ${i}: ${op.gate} acts on ${w.length} qubits`);
  });
  return issues;
}

/**
 * Drop untouched qubits so that a circuit on a wide target can be simulated.
 * @param {Circuit|object} circuit
 * @param {number[]} [alsoKeep] physical qubits to keep even when idle (e.g. the layout)
 * @returns {{ circuit: Circuit, qubits: number[] }} `qubits[i]` is the original index of compact qubit i
 */
export function compactCircuit(circuit, alsoKeep = []) {
  const c = Circuit.from(circuit);
  const used = new Set(alsoKeep);
  for (const op of c.ops) for (const q of wiresOf(op)) used.add(q);
  const qubits = [...used].sort((x, y) => x - y);
  const index = new Map(qubits.map((q, i) => [q, i]));
  const out = new Circuit(Math.max(1, qubits.length), c.clbits, c.name);
  out.phase = c.phase; out.gates = c.gates; out.meta = c.meta;
  out.ops = c.ops.map(op => remapOp(op, q => index.get(q)));
  return { circuit: out, qubits };
}

// ── verification ─────────────────────────────────────────────────────────────

function isIgnorable(op) { const k = kindOf(op); return k === 'measure' || k === 'barrier' || k === 'delay'; }

function runOps(state, n, ops, phase) {
  for (const op of ops) applyOp(state, n, op);
  if (phase) {
    const cs = Math.cos(phase), sn = Math.sin(phase);
    for (let i = 0; i < state.length; i += 2) { const re = state[i], im = state[i + 1]; state[i] = re * cs - im * sn; state[i + 1] = re * sn + im * cs; }
  }
  return state;
}

/**
 * Check that a transpiled circuit implements the original one under the reported layouts:
 *
 *   U_transpiled = e^{iφ} · P_final · (U_original placed on layout.initial)
 *
 * restricted to the physical qubits that are actually used. Up to `maxUnitaryQubits` used qubits the
 * full unitaries are compared; up to `maxStateQubits` a few random product input states are compared;
 * beyond that nothing is checked and the reason is reported. Measurements are ignored (they must be
 * terminal); circuits with reset / feed-forward / mid-circuit measurement are not checked.
 *
 * @param {Circuit|object} original    logical circuit
 * @param {Circuit|object} transpiled  physical circuit
 * @param {{ initial:number[], final:number[], wirePermutation?:number[] }} layout
 * @param {object} [opts]
 * @param {'unitary'|'zero-state'} [opts.mode='unitary']  'zero-state' compares only the action on |0…0⟩
 * @param {boolean} [opts.allowFinalDiagonal=false]  accept a diagonal factor in front of the measurements (compare |amplitudes| only)
 * @param {number} [opts.maxUnitaryQubits=10] @param {number} [opts.maxStateQubits=20] @param {number} [opts.seed=1]
 * @param {number} [opts.maxWork=3e8]  budget in amplitude updates (gates × 2^qubits) per input state; above it the check is skipped with a reason
 * @returns {{ checked:boolean, method:string, equal?:boolean, fidelity?:number, qubits?:number, reason?:string }}
 */
export function verifyEquivalence(original, transpiled, layout, opts = {}) {
  const maxUnitary = Math.min(12, opts.maxUnitaryQubits ?? 10);
  const maxState = Math.min(MAX_QUBITS, opts.maxStateQubits ?? 20);
  const mode = opts.mode || 'unitary';
  const diagonal = !!opts.allowFinalDiagonal;
  const orig = prepare(original, opts.params);
  const phys = Circuit.from(transpiled);
  const nonUnitary = (c) => isDynamic(c) || c.ops.some(op => op.cond || kindOf(op) === 'reset');
  if (nonUnitary(orig) || nonUnitary(phys)) {
    return { checked: false, method: 'none', reason: 'The circuit has mid-circuit measurement, reset or classical feed-forward; unitary equivalence checking does not apply (routing still keeps every such operation on its qubit).' };
  }
  const initial = layout.initial, final = layout.final || layout.initial;
  // full wire permutation on the physical register
  let perm = layout.wirePermutation;
  let permNote = '';
  if (!perm) {
    perm = range(phys.qubits);
    const sources = new Set(initial), sinks = new Set(final);
    const freeSources = [...sources].filter(p => !sinks.has(p)).sort((x, y) => x - y);
    const freeSinks = [...sinks].filter(p => !sources.has(p)).sort((x, y) => x - y);
    initial.forEach((p, l) => { perm[p] = final[l]; });
    freeSinks.forEach((p, i) => { perm[p] = freeSources[i]; });
    permNote = ' (ancilla permutation inferred)';
  }
  const used = new Set([...initial, ...final]);
  for (const op of phys.ops) if (kindOf(op) !== 'barrier') for (const q of wiresOf(op)) used.add(q);
  perm.forEach((p, s) => { if (p !== s) { used.add(s); used.add(p); } });
  const list = [...used].sort((x, y) => x - y);
  const index = new Map(list.map((q, i) => [q, i]));
  const m = list.length;
  if (m > maxState) {
    return { checked: false, method: 'none', qubits: m, reason: `The transpiled circuit uses ${m} physical qubits; equivalence is only checked up to ${maxState} qubits (dense state vector).` };
  }
  const expectedOps = orig.ops.filter(op => !isIgnorable(op)).map(op => remapOp(op, q => index.get(initial[q])));
  // permutation as swaps: the state that starts on wire s must end on perm[s]
  {
    const at = list.map((_, i) => i);            // at[position] = id of the state currently there
    const where = list.map((_, i) => i);
    const wanted = new Array(m);
    list.forEach((s, i) => { wanted[index.get(perm[s])] = i; });
    for (let pos = 0; pos < m; pos++) {
      const need = wanted[pos];
      const cur = where[need];
      if (cur === pos) continue;
      expectedOps.push(G('swap', [pos, cur]));
      const other = at[pos];
      at[pos] = need; at[cur] = other; where[need] = pos; where[other] = cur;
    }
  }
  const actualOps = phys.ops.filter(op => !isIgnorable(op)).map(op => remapOp(op, q => index.get(q)));
  const expectedPhase = orig.phase || 0, actualPhase = phys.phase || 0;

  const unitaryWork = (actualOps.length + expectedOps.length) * (1 << m) * (1 << m);
  if (mode === 'unitary' && !diagonal && m <= maxUnitary && unitaryWork <= (opts.maxWork ?? 3e8) / 2) {
    const mk = (ops, phase) => { const c = new Circuit(m, 0); c.ops = ops; c.phase = phase; return c; };
    const ua = circuitUnitary(mk(actualOps, actualPhase)), ue = circuitUnitary(mk(expectedOps, expectedPhase));
    const r = equalUpToPhase(ua, ue, 1e-7);
    const d = 1 << m;
    let re = 0, im = 0;
    for (let i = 0; i < ua.length; i += 2) { re += ue[i] * ua[i] + ue[i + 1] * ua[i + 1]; im += ue[i] * ua[i + 1] - ue[i + 1] * ua[i]; }
    return { checked: true, method: 'unitary' + permNote, equal: r.equal, fidelity: (re * re + im * im) / (d * d), qubits: m, globalPhase: r.phase };
  }
  // state-based comparison
  const rand = rng(opts.seed ?? 1);
  // Honest time limit: one input costs about (gates × 2^m) amplitude updates.
  const workPerInput = (actualOps.length + expectedOps.length + 2 * m) * (1 << m);
  const maxWork = opts.maxWork ?? 3e8;
  if (workPerInput > maxWork) {
    return { checked: false, method: 'none', qubits: m, reason: `Checking ${actualOps.length} gates on ${m} qubits by dense simulation would take too long (about ${workPerInput.toExponential(1)} amplitude updates; limit ${maxWork.toExponential(1)}). Raise maxWork to check anyway.` };
  }
  const inputs = mode === 'zero-state' ? 1 : Math.max(1, Math.min(m <= 14 ? 4 : 2, Math.floor(maxWork / workPerInput)));
  let minFidelity = 1, maxAmplitudeGap = 0;
  for (let k = 0; k < inputs; k++) {
    const prep = [];
    if (mode !== 'zero-state') for (let q = 0; q < m; q++) prep.push(G('u', q, [Math.acos(1 - 2 * rand()), TWO_PI * rand(), TWO_PI * rand()]));
    const a = new Float64Array(2 * (1 << m)), e = new Float64Array(2 * (1 << m));
    a[0] = 1; e[0] = 1;
    runOps(a, m, prep, 0); runOps(e, m, prep, 0);
    runOps(a, m, actualOps, actualPhase); runOps(e, m, expectedOps, expectedPhase);
    if (diagonal) {
      for (let i = 0; i < a.length; i += 2) maxAmplitudeGap = Math.max(maxAmplitudeGap, Math.abs(Math.hypot(a[i], a[i + 1]) - Math.hypot(e[i], e[i + 1])));
    } else {
      let re = 0, im = 0;
      for (let i = 0; i < a.length; i += 2) { re += e[i] * a[i] + e[i + 1] * a[i + 1]; im += e[i] * a[i + 1] - e[i + 1] * a[i]; }
      minFidelity = Math.min(minFidelity, re * re + im * im);
    }
  }
  const what = mode === 'zero-state' ? 'zero-state' : `random-product-states(${inputs})`;
  if (diagonal) {
    return { checked: true, method: `${what}, measurement probabilities${permNote}`, equal: maxAmplitudeGap < 1e-6, fidelity: Math.max(0, 1 - maxAmplitudeGap), qubits: m };
  }
  return { checked: true, method: what + permNote, equal: minFidelity > 1 - 1e-7, fidelity: minFidelity, qubits: m };
}

// ── pass registry and pipeline ───────────────────────────────────────────────

/** Compact metrics recorded before and after every pass. */
function passMetrics(c) {
  const m = countMetrics(c);
  return { size: m.size, depth: m.depth, oneQubit: m.oneQubit, twoQubit: m.twoQubit, multiQubit: m.multiQubit, swaps: m.swaps, activeQubits: m.activeQubits };
}

function layoutPass(method) {
  return (c, ctx) => {
    ctx.layout = chooseLayoutImpl(c, ctx.target, method, ctx.seed, ctx.options.trials ?? ctx.layoutTrials ?? 4);
    ctx.note = layoutToString(ctx.layout);
    return c;
  };
}

function routingPass(method) {
  return (c, ctx) => {
    if (c.qubits > ctx.target.qubits) throw new TranspilerError(`The circuit has ${c.qubits} qubits but the target only has ${ctx.target.qubits}.`, 'CIRCUIT_TOO_WIDE');
    if (ctx.routed) throw new TranspilerError('The circuit has already been routed; a pipeline may contain one routing pass.', 'BAD_OPTION');
    const layout = checkLayout(ctx.layout || range(c.qubits), c.qubits, ctx.target);
    const r = routeImpl(c, ctx.target, layout, method, ctx.seed);
    ctx.layout = layout;
    ctx.routed = r;
    ctx.note = `${r.swaps} SWAP${r.swaps === 1 ? '' : 's'} inserted`;
    return r.circuit;
  };
}

/**
 * Registry of passes for the UI and for explicit pipelines (`transpile(circuit, { passes: [...] })`).
 * Each entry: { id, name, stage, description, levels (preset levels that use it), noisyOnly?, stateAware?, run(circuit, ctx) }.
 * `run` is used by `transpile`; the same transformations are exported as plain functions.
 */
export const PASSES = [
  { id: 'unroll-custom', name: 'Unroll custom gates', stage: 'init', levels: [0, 1, 2, 3],
    description: 'Inline hierarchical custom gates, resolve aliases and bind parameters.', run: (c) => unrollCustomImpl(c) },
  { id: 'decompose-multi-controlled', name: 'Decompose multi-controlled gates', stage: 'init', levels: [0, 1, 2, 3],
    description: 'CCX → 6 CX + T, CCZ, CSWAP, MCX / MCZ / MCP and `controls` modifiers → one- and two-qubit gates without clean ancillas (Gray code, borrowed-qubit V-chain, recursion).',
    run: (c, ctx) => decomposeMultiControlledImpl(c, { native3q: ctx.basis.native3q || [], preferToffoli: ctx.basis.euler === 'discrete', ...ctx.options }) },
  { id: 'decompose-unitary', name: 'Synthesise explicit matrices', stage: 'init', levels: [],
    description: 'One-qubit matrices → U(θ,φ,λ) by ZYZ; two-qubit matrices → at most three entanglers by KAK decomposition. (The preset pipeline does this inside basis translation.)',
    run: (c, ctx) => decomposeUnitaryImpl(c, { entangler: ctx.basis.entangler, approximationDegree: ctx.approximationDegree, stats: ctx.stats, ...ctx.options }) },
  { id: 'layout-trivial', name: 'Trivial layout', stage: 'layout', levels: [0, 1, 2, 3],
    description: 'Logical qubit i → physical qubit i.', run: layoutPass('trivial') },
  { id: 'layout-dense', name: 'Dense layout', stage: 'layout', levels: [1, 2, 3],
    description: 'Pick the most densely connected region of the device and place strongly interacting qubits next to each other.', run: layoutPass('dense') },
  { id: 'layout-sabre', name: 'SABRE layout', stage: 'layout', levels: [2, 3],
    description: 'Seeded trials refined by routing the circuit forwards and backwards; keeps the layout needing fewest SWAPs.', run: layoutPass('sabre') },
  { id: 'route-basic', name: 'Basic routing', stage: 'routing', levels: [0, 1, 2, 3],
    description: 'Gates in order; a blocked gate is unblocked by SWAPs along a shortest path.', run: routingPass('basic') },
  { id: 'route-sabre', name: 'SABRE routing', stage: 'routing', levels: [1, 2, 3],
    description: 'Front-layer routing with a lookahead heuristic and decay; SWAPs are chosen to help upcoming gates too.', run: routingPass('sabre') },
  { id: 'translate-2q', name: 'Translate two-qubit gates', stage: 'translation', levels: [0, 1, 2, 3],
    description: 'Rewrite every non-native two-qubit gate (and SWAP) into the basis entangler with local corrections; KAK synthesis for matrices and the RXX basis.',
    run: (c, ctx) => translate2qImpl(c, ctx.basis, { approximationDegree: ctx.approximationDegree, stats: ctx.stats }) },
  { id: 'fix-direction', name: 'Fix gate direction', stage: 'translation', levels: [0, 1, 2, 3],
    description: 'Reverse CX / ECR gates that run against a one-way coupler using Hadamard / X corrections.', run: (c, ctx) => fixDirectionImpl(c, ctx.target) },
  { id: 'translate-1q', name: 'Translate single-qubit gates', stage: 'translation', levels: [0],
    description: 'Write each single-qubit gate in the basis Euler form (ZSX, rotations, U, or exact Clifford+T).', run: (c, ctx) => translate1qImpl(c, ctx.basis, false) },
  { id: 'fuse-1q', name: 'Fuse single-qubit gates', stage: 'optimization', levels: [1, 2, 3],
    description: 'Multiply runs of single-qubit gates and resynthesise each run in the basis Euler form.', run: (c, ctx) => translate1qImpl(c, ctx.basis, true) },
  { id: 'remove-identities', name: 'Remove identity gates', stage: 'optimization', levels: [1, 2, 3],
    description: 'Drop id gates, zero-angle rotations and matrices equal to the identity.', run: (c) => removeIdentitiesImpl(c) },
  { id: 'cancel-inverses', name: 'Cancel inverse pairs', stage: 'optimization', levels: [1, 2, 3],
    description: 'Cancel adjacent pairs such as H·H, CX·CX, CZ·CZ, S·S†.', run: (c) => peephole(c, { cancel: true, merge: false }) },
  { id: 'merge-rotations', name: 'Merge rotations', stage: 'optimization', levels: [1, 2, 3],
    description: 'Add up adjacent rotations about the same axis.', run: (c) => peephole(c, { cancel: false, merge: true }) },
  { id: 'commutative-cancellation', name: 'Commutation-aware cancellation', stage: 'optimization', levels: [2, 3],
    description: 'Move gates past gates they commute with (RZ through a CX control, X through a CX target, …) to cancel or merge them.', run: (c) => commutativeCancellationImpl(c) },
  { id: 'consolidate-2q', name: 'Resynthesise two-qubit blocks', stage: 'optimization', levels: [3],
    description: 'Multiply each run of gates on one qubit pair and re-express it with the minimal number of entanglers (KAK) when that is fewer.',
    run: (c, ctx) => consolidate2qImpl(c, ctx.basis, { approximationDegree: ctx.approximationDegree, stats: ctx.stats }) },
  { id: 'remove-diagonal-before-measure', name: 'Remove diagonal gates before measurement', stage: 'optimization', levels: [2, 3], stateAware: true,
    description: 'Diagonal gates right before terminal measurements do not change any outcome distribution. Changes the unitary by a final diagonal.',
    run: (c, ctx) => removeDiagonalBeforeMeasureImpl(c, ctx.info.finalDiagonal) },
  { id: 'remove-diagonal-on-zero', name: 'Simplify gates on |0⟩', stage: 'optimization', levels: [3], stateAware: true,
    description: 'Assuming all qubits start in |0⟩: drop diagonal gates on untouched qubits and gates controlled by an untouched qubit; a SWAP with an untouched qubit becomes two CX. Equal to the input only on |0…0⟩.',
    run: (c, ctx) => removeDiagonalOnZeroImpl(c, ctx.info.zeroState) },
  { id: 'optimize-loop', name: 'Clean-up loop to fixed point', stage: 'optimization', levels: [2, 3],
    description: 'Repeat cancellation, merging, identity removal and fusion (and block resynthesis at level 3) until the gate counts stop improving.',
    run: (c, ctx) => {
      const r = optimizeLoopImpl(c, ctx.basis, ctx.target, { resynthesis: !!(ctx.options.resynthesis ?? ctx.level >= 3), approximationDegree: ctx.approximationDegree, stats: ctx.stats });
      ctx.note = `${r.iterations + 1} iteration${r.iterations ? 's' : ''}`;
      return r.circuit;
    } },
  { id: 'schedule-asap', name: 'ASAP schedule', stage: 'scheduling', levels: [0, 1, 2, 3],
    description: 'Start times and total duration from the target\'s illustrative gate durations (stored in meta.schedule).', run: (c, ctx) => scheduleImpl(c, ctx.target) },
  { id: 'dynamical-decoupling', name: 'Dynamical decoupling (X–X)', stage: 'scheduling', levels: [], noisyOnly: true,
    description: 'Insert an X–X echo into idle windows. Identity on an ideal simulator; only affects noisy runs.', run: (c, ctx) => ddImpl(c, ctx.target, ctx.options) },
];

const PASS_BY_ID = new Map(PASSES.map(p => [p.id, p]));

function resolveTarget(spec, qubits) {
  if (!spec) return makeTarget({ id: `all-to-all-${qubits}`, name: `All-to-all ${qubits} (U · CX)`, topology: 'all-to-all', qubits, basis: 'universal' });
  if (typeof spec === 'string') {
    const d = DEVICES.find(x => x.id === spec);
    if (!d) throw new TranspilerError(`Unknown target "${spec}". Known profiles: ${DEVICES.map(x => x.id).join(', ')}.`, 'BAD_OPTION');
    return d;
  }
  if (!Array.isArray(spec.edges) || !spec.basis || typeof spec.basis !== 'object' || Array.isArray(spec.basis) || !spec.basis.euler) return makeTarget(spec);
  const check = validateTarget(spec);
  if (!check.valid) throw new TranspilerError(`Invalid target: ${check.errors.join('; ')}`, 'BAD_OPTION');
  return spec;
}

/**
 * Transpile a circuit for a target.
 *
 * @param {Circuit|object} circuit  logical circuit (instance or JSON)
 * @param {object} [opts]
 * @param {object|string} [opts.target]  target object, id of a `DEVICES` profile, or a `makeTarget` spec (default: all-to-all, {u, cx})
 * @param {0|1|2|3} [opts.optimizationLevel=1]
 * @param {number} [opts.seed=1]
 * @param {number[]} [opts.initialLayout]  logical → physical; overrides `layoutMethod`
 * @param {'trivial'|'dense'|'sabre'} [opts.layoutMethod]   default: best of several candidates for the level
 * @param {'basic'|'sabre'} [opts.routingMethod]
 * @param {number} [opts.approximationDegree=1]  < 1 lets two-qubit synthesis use fewer entanglers at that average gate fidelity
 * @param {boolean} [opts.keepMeasurements=true]
 * @param {Array<string|{id:string, options?:object}>} [opts.passes]  explicit pass list (ids of `PASSES`) instead of the preset pipeline
 * @param {object} [opts.params]  values for symbolic parameters
 * @param {boolean} [opts.assumeZeroInit]  allow |0⟩-state simplifications (default: only at level 3)
 * @param {boolean} [opts.removeFinalDiagonals]  drop diagonal gates before measurements (default: levels 2–3)
 * @param {boolean} [opts.dynamicalDecoupling=false]  append the X–X decoupling pass
 * @param {boolean} [opts.stages=false]  also return `stages: { logical, mapped }` (circuit JSON after the init stage and after routing)
 * @param {boolean} [opts.verify=true]  @param {number} [opts.verifyMaxQubits=20]  @param {number} [opts.verifyMaxWork=3e8]
 * @returns {{
 *   circuit: object, target: {id:string, name:string, qubits:number, basis:string[]},
 *   layout: { initial:number[], final:number[], wirePermutation:number[] }, usedQubits: number[],
 *   passes: {id:string, name:string, stage:string, ms:number, before:object, after:object, note:string}[],
 *   metrics: { before:object, after:object, swapsInserted:number, estimatedFidelity:number, estimatedDurationNs:number, candidates:object[], approximation:object|null },
 *   verification: { checked:boolean, method:string, equal?:boolean, fidelity?:number, qubits?:number, reason?:string },
 *   warnings: string[], elapsedMs: number
 * }}
 * @throws {TranspilerError} with `code` set (see the class)
 */
export function transpile(circuit, opts = {}) {
  const t0 = now();
  const level = opts.optimizationLevel ?? 1;
  if (![0, 1, 2, 3].includes(level)) throw new TranspilerError(`optimizationLevel must be 0, 1, 2 or 3 (got ${level}).`, 'BAD_OPTION');
  const seed = opts.seed ?? 1;
  const approximationDegree = opts.approximationDegree ?? 1;
  if (!(approximationDegree > 0 && approximationDegree <= 1)) throw new TranspilerError('approximationDegree must be in (0, 1].', 'BAD_OPTION');
  let original = prepare(circuit, opts.params);
  if (opts.keepMeasurements === false) original = rebuild(original, original.ops.filter(op => kindOf(op) !== 'measure'));
  const target = resolveTarget(opts.target, original.qubits);
  const basis = target.basis;
  if (original.qubits > target.qubits) {
    throw new TranspilerError(`The circuit has ${original.qubits} qubits but target "${target.name || target.id}" only has ${target.qubits}. Choose a larger target or reduce the circuit.`, 'CIRCUIT_TOO_WIDE');
  }
  const warnings = [];
  const records = [];
  const stats = { approximations: 0, minFidelity: 1 };
  const info = { finalDiagonal: { removed: 0 }, zeroState: { removed: 0 } };
  const ctx = { target, basis, seed, level, approximationDegree, stats, info, layout: null, routed: null, options: {}, note: '', layoutTrials: level >= 3 ? 10 : 4 };
  let cur = original;
  const stages = opts.stages ? { logical: null, mapped: null } : null;

  const runPass = (id, options, noteOverride) => {
    const pass = PASS_BY_ID.get(id);
    if (!pass) throw new TranspilerError(`Unknown pass "${id}". Known passes: ${PASSES.map(p => p.id).join(', ')}.`, 'BAD_OPTION');
    const before = passMetrics(cur);
    const started = now();
    ctx.options = options || {};
    ctx.note = '';
    cur = pass.run(cur, ctx);
    if (stages && !opts.passes ? false : stages) { if (pass.stage === 'init') stages.logical = cur.toJSON(); else if (pass.stage === 'routing') stages.mapped = cur.toJSON(); }
    records.push({ id: pass.id, name: pass.name, stage: pass.stage, ms: now() - started, before, after: passMetrics(cur), note: noteOverride || ctx.note || '' });
  };
  const record = (id, before, ms, note) => {
    const pass = PASS_BY_ID.get(id);
    records.push({ id: pass.id, name: pass.name, stage: pass.stage, ms, before, after: passMetrics(cur), note });
  };

  let candidatesReport = [];
  if (opts.passes) {
    for (const item of opts.passes) {
      if (typeof item === 'string') runPass(item); else runPass(item.id, item.options);
    }
    if (!ctx.routed) {
      if (cur.qubits < target.qubits) {
        // widen to the target register under the trivial (or chosen) layout without moving anything
        const layout = checkLayout(ctx.layout || range(cur.qubits), cur.qubits, target);
        const wide = new Circuit(target.qubits, cur.clbits, cur.name);
        wide.ops = cur.ops.map(op => remapOp(op, q => layout[q])); wide.phase = cur.phase; wide.meta = cur.meta;
        cur = wide;
        ctx.layout = layout;
      }
      const layout = ctx.layout || range(original.qubits);
      ctx.routed = { initialLayout: layout, finalLayout: layout.slice(), wirePermutation: range(target.qubits), swaps: 0 };
      warnings.push('The explicit pass list contains no routing pass: gates were not moved onto coupled qubits.');
    }
    const issues = conformanceIssues(cur, target);
    if (issues.length) warnings.push(`The explicit pass list left ${issues.length} operation(s) the target cannot run as is, e.g. ${issues[0]}.`);
  } else {
    // ── init ──
    runPass('unroll-custom');
    runPass('decompose-multi-controlled');
    const base = cur;
    let pre = base;
    if (level >= 2) {
      runPass('remove-identities');
      runPass('commutative-cancellation', null, 'before routing');
      pre = cur;
    }
    // ── layout + routing: evaluate candidates, keep the one with fewest entangling gates ──
    const layoutStart = now();
    const costCache = new Map();
    const entanglingCostOf = (op) => {
      if (kindOf(op) !== 'unitary') return 0;
      const w = wiresOf(op);
      if (w.length === 1) return 0;
      if (w.length > 2) return 1;
      const key = op.gate + '|' + (op.params || []).map(x => x.toFixed(10)).join(',') + (op.matrix ? '|' + Array.from(op.matrix).map(x => x.toFixed(8)).join(',') : '');
      let cost = costCache.get(key);
      if (cost === undefined) {
        const one = new Circuit(2, 0);
        const local = cloneOp(op); local.qubits = [0, 1]; delete local.cond;
        one.ops = [local];
        cost = translate2qImpl(one, basis, { approximationDegree }).ops.filter(o => o.qubits.length >= 2).length;
        costCache.set(key, cost);
      }
      return cost;
    };
    const score = (ops) => { let s = 0; for (const op of ops) s += entanglingCostOf(op); return s; };
    const evaluated = [];
    const evaluate = (variant, variantName, layoutName, layoutFn, routing) => {
      let layout;
      try { layout = layoutFn(); } catch (e) {
        if (e instanceof TranspilerError && e.code === 'DISCONNECTED_TARGET') { evaluated.push({ layout: layoutName, routing, circuit: variantName, failed: e.message }); return null; }
        throw e;
      }
      let r;
      try { r = routeImpl(variant, target, layout, routing, seed); } catch (e) {
        if (e instanceof TranspilerError && e.code === 'DISCONNECTED_TARGET') { evaluated.push({ layout: layoutName, routing, circuit: variantName, failed: e.message }); return null; }
        throw e;
      }
      const cand = { layout: layoutName, routing, circuit: variantName, swaps: r.swaps, entangling: score(r.circuit.ops), result: r, variant };
      evaluated.push(cand);
      return cand;
    };
    const userLayout = opts.initialLayout ? checkLayout(opts.initialLayout, original.qubits, target) : null;
    const defaultRouting = opts.routingMethod || (level === 0 ? 'basic' : 'sabre');
    if (userLayout || opts.layoutMethod) {
      const variant = level >= 2 ? pre : base;
      const name = userLayout ? 'initialLayout' : opts.layoutMethod;
      evaluate(variant, level >= 2 ? 'pre-optimised' : 'input', name, () => userLayout || chooseLayoutImpl(variant, target, opts.layoutMethod, seed, ctx.layoutTrials), defaultRouting);
    } else {
      const lowerBound = score(base.ops);
      const first = evaluate(base, 'input', 'trivial', () => range(base.qubits), opts.routingMethod || 'basic');
      const done = () => evaluated.some(c => !c.failed && c.swaps === 0) && first && !first.failed && first.entangling <= lowerBound;
      if (level >= 1 && !(first && first.swaps === 0)) {
        const variant = level >= 2 ? pre : base;
        const vName = level >= 2 ? 'pre-optimised' : 'input';
        const plans = [
          ['trivial', () => range(variant.qubits)],
          ['dense', () => denseLayoutImpl(variant, target)],
        ];
        if (level >= 2) plans.push(['sabre', () => sabreLayoutImpl(variant, target, seed, ctx.layoutTrials)]);
        for (const [name, fn] of plans) {
          const cand = evaluate(variant, vName, name, fn, opts.routingMethod || 'sabre');
          if (cand && cand.swaps === 0) break;
          if (done()) break;
        }
      } else if (level >= 2 && first && first.swaps === 0) {
        evaluate(pre, 'pre-optimised', 'trivial', () => range(pre.qubits), opts.routingMethod || 'basic');
      }
    }
    const viable = evaluated.filter(c => !c.failed);
    if (!viable.length) throw new TranspilerError(`The circuit could not be placed on target "${target.name || target.id}": ${evaluated[0].failed}`, 'DISCONNECTED_TARGET');
    let chosen = viable[0];
    for (const c of viable) if (c.entangling < chosen.entangling || (c.entangling === chosen.entangling && c.swaps < chosen.swaps)) chosen = c;
    candidatesReport = evaluated.map(c => ({ layout: c.layout, routing: c.routing, circuit: c.circuit, swaps: c.swaps, entangling: c.entangling, failed: c.failed, chosen: c === chosen }));
    {
      cur = chosen.variant;
      const before = passMetrics(cur);
      ctx.layout = chosen.result.initialLayout;
      const layoutId = chosen.layout === 'dense' ? 'layout-dense' : chosen.layout === 'sabre' ? 'layout-sabre' : 'layout-trivial';
      const layoutMs = now() - layoutStart;
      record(layoutId, before, layoutMs, `${chosen.layout === 'initialLayout' ? 'user layout: ' : ''}${layoutToString(ctx.layout)}${evaluated.length > 1 ? ` (best of ${evaluated.length} layout/routing candidates)` : ''}`);
      if (stages) { stages.logical = chosen.variant.toJSON(); stages.mapped = chosen.result.circuit.toJSON(); }
      cur = chosen.result.circuit;
      ctx.routed = chosen.result;
      record(chosen.routing === 'basic' ? 'route-basic' : 'route-sabre', before, 0, `${chosen.result.swaps} SWAP${chosen.result.swaps === 1 ? '' : 's'} inserted`);
    }
    const zeroInit = opts.assumeZeroInit ?? (level >= 3);
    const finalDiagonals = opts.removeFinalDiagonals ?? (level >= 2);
    if (zeroInit) runPass('remove-diagonal-on-zero', null, 'on the routed circuit');
    // ── translation ──
    runPass('translate-2q');
    if (target.directed) runPass('fix-direction');
    if (level === 0) runPass('translate-1q'); else runPass('fuse-1q');
    // ── optimisation ──
    if (level === 1) {
      runPass('cancel-inverses');
      runPass('merge-rotations');
      runPass('remove-identities');
      runPass('fuse-1q');
    } else if (level >= 2) {
      if (finalDiagonals) runPass('remove-diagonal-before-measure');
      runPass('optimize-loop');
      if (zeroInit) {
        const beforeRemoved = info.zeroState.removed;
        runPass('remove-diagonal-on-zero');
        if (info.zeroState.removed > beforeRemoved) runPass('optimize-loop');
      }
      if (finalDiagonals) {
        const beforeRemoved = info.finalDiagonal.removed;
        runPass('remove-diagonal-before-measure');
        if (info.finalDiagonal.removed > beforeRemoved) runPass('fuse-1q');
      }
    }
    // ── scheduling ──
    runPass('schedule-asap');
    if (opts.dynamicalDecoupling) runPass('dynamical-decoupling', typeof opts.dynamicalDecoupling === 'object' ? opts.dynamicalDecoupling : null);
    const issues = conformanceIssues(cur, target);
    if (issues.length) throw new TranspilerError(`Internal error: the transpiled circuit is not executable on the target (${issues.slice(0, 3).join('; ')}).`, 'INTERNAL');
  }

  const layout = {
    initial: ctx.routed.initialLayout.slice(),
    final: ctx.routed.finalLayout.slice(),
    wirePermutation: ctx.routed.wirePermutation.slice(),
  };
  // ── verification ──
  let verification;
  if (opts.verify === false) verification = { checked: false, method: 'none', reason: 'Verification was switched off (verify: false).' };
  else {
    const zeroMode = info.zeroState.removed > 0, diagMode = info.finalDiagonal.removed > 0;
    verification = verifyEquivalence(original, cur, layout, {
      mode: zeroMode ? 'zero-state' : 'unitary', allowFinalDiagonal: diagMode, seed,
      maxStateQubits: opts.verifyMaxQubits ?? 20, maxWork: opts.verifyMaxWork, maxUnitaryQubits: Math.min(10, opts.verifyMaxQubits ?? 10),
    });
    if (verification.checked) {
      const notes = [];
      if (zeroMode) notes.push('|0⟩-state simplifications were applied, so equality is checked on the |0…0⟩ input only');
      if (diagMode) notes.push('diagonal gates before measurements were removed, so measurement probabilities are compared');
      if (notes.length) verification.note = notes.join('; ') + '.';
      if (stats.approximations === 0 && !verification.equal) warnings.push('Equivalence check FAILED: the transpiled circuit does not reproduce the input. Please report this circuit.');
    }
  }
  if (stats.approximations > 0) warnings.push(`${stats.approximations} two-qubit block(s) were synthesised approximately (approximationDegree ${approximationDegree}); lowest block fidelity ${stats.minFidelity.toFixed(6)}.`);
  if (info.zeroState.removed > 0) warnings.push('The result assumes every qubit starts in |0⟩ (set assumeZeroInit: false to keep the exact unitary).');
  if (info.finalDiagonal.removed > 0) warnings.push('Diagonal gates in front of measurements were removed: outcome statistics are unchanged, the final state differs by phases (set removeFinalDiagonals: false to keep it).');

  const fidelity = estimateFidelity(cur, target);
  const sched = cur.meta && cur.meta.schedule ? cur.meta.schedule : computeSchedule(cur, target);
  const usedSet = new Set(layout.initial);
  for (const op of cur.ops) for (const q of wiresOf(op)) usedSet.add(q);
  const json = cur.toJSON();
  json.meta = { ...(json.meta || {}), transpile: { target: target.id, optimizationLevel: level, seed, initialLayout: layout.initial, finalLayout: layout.final, delayUnit: 'ns' } };
  return {
    circuit: json,
    target: { id: target.id, name: target.name, qubits: target.qubits, basis: basis.gates.slice() },
    layout,
    usedQubits: [...usedSet].sort((x, y) => x - y),
    passes: records,
    metrics: {
      before: countMetrics(original), after: countMetrics(cur), swapsInserted: ctx.routed.swaps,
      estimatedFidelity: fidelity.fidelity, estimatedDurationNs: sched.total, estimates: 'illustrative',
      candidates: candidatesReport,
      approximation: stats.approximations ? { blocks: stats.approximations, minFidelity: stats.minFidelity } : null,
    },
    verification,
    ...(stages ? { stages } : {}),
    warnings,
    elapsedMs: now() - t0,
  };
}
