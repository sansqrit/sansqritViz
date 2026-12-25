/**
 * src/core/sim_mps.js — matrix-product-state (tensor-train) simulator.
 *
 * The state of n qubits is a chain of site tensors A_q[l, s, r] (left bond,
 * physical bit, right bond), qubit q on site q, stored as interleaved complex
 * Float64Array with index 2·((l·2 + s)·dr + r). Memory is ~16·n·2·χ² bytes for
 * bond dimension χ, so wide registers are fine as long as the entanglement
 * across every cut of the qubit line stays small.
 *
 * What is exact and what is not:
 *   • one-qubit gates act locally and are exact;
 *   • a gate on k ≥ 2 qubits is applied by contracting the k sites into one
 *     block, multiplying by the gate matrix and splitting the block again with
 *     singular value decompositions. Qubits that are not neighbours are first
 *     brought together with a swap network (and moved back afterwards);
 *   • each SVD keeps at most `maxBond` singular values and discards trailing
 *     ones whose total weight is ≤ `cutoff`. The discarded weight (relative
 *     squared norm) of every truncation is accumulated in `truncationError`.
 *     If it is 0 the state is exact up to rounding; otherwise the state is an
 *     approximation. Two figures come out of this, and they are different
 *     things: `truncationError` is the sum of the discarded weights, an
 *     indicator of how hard the state was to hold, which can come out SMALLER
 *     than the error actually made, because separate truncations can push the
 *     state the same way; `fidelityAtLeast` is 1 - (sum of their square roots)²,
 *     which does hold, because the distance from the true state is at most that
 *     sum. The promise is the second one, and the result says so.
 *
 * The orthogonality centre is tracked so every truncation is done on true
 * Schmidt coefficients, and sampling is exact ("perfect sampling", site by site).
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef, opMatrix, GATES } from './gates.js';
import { rng } from './linalg.js';
import { isDynamic } from './statevector.js';

export const DEFAULT_MAX_BOND = 64;
export const DEFAULT_CUTOFF = 1e-10;
/** Largest number of qubits one gate may act on in this backend. */
export const MAX_GATE_QUBITS = 8;
const RANK_TOLERANCE = 1e-14;   // singular values below this fraction of the largest are rounding noise

export class MPSError extends Error {
  constructor(message) { super(message); this.name = 'MPSError'; }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const SWAP = GATES.swap.u([]);

function prepare(circuit, params) {
  const c = Circuit.from(circuit);
  c.validate();
  return c.bind(params || {});
}

// ── complex SVD (one-sided Jacobi) ───────────────────────────────────────────
/**
 * Singular value decomposition A = U·diag(s)·Vh of a complex m×n matrix
 * (row-major interleaved Float64Array), by one-sided Jacobi rotations. Slow
 * compared with LAPACK but simple, dependency-free and accurate to high
 * relative precision, including for rank-deficient input.
 *
 * @param {Float64Array} a m×n matrix
 * @param {number} m rows
 * @param {number} n columns
 * @returns {{ u: Float64Array, s: Float64Array, vh: Float64Array, k: number }}
 *   k = min(m, n); u is m×k, vh is k×n (both row-major), s is sorted descending.
 *   Columns of u / rows of vh that belong to a zero singular value are zero.
 */
export function svd(a, m, n) {
  if (a.length !== 2 * m * n) throw new MPSError(`svd: expected ${2 * m * n} numbers for a ${m}×${n} matrix, got ${a.length}`);
  // Work on G with M ≥ N columns: G = A, or G = A† when A is wide.
  const wide = m < n;
  const M = wide ? n : m, N = wide ? m : n;
  const gr = new Float64Array(M * N), gi = new Float64Array(M * N);   // column-major
  if (!wide) {
    for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) { gr[j * M + i] = a[2 * (i * n + j)]; gi[j * M + i] = a[2 * (i * n + j) + 1]; }
  } else {
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { gr[j * M + i] = a[2 * (j * n + i)]; gi[j * M + i] = -a[2 * (j * n + i) + 1]; }
  }
  const vr = new Float64Array(N * N), vi = new Float64Array(N * N);   // column-major, accumulates the rotations
  for (let j = 0; j < N; j++) vr[j * N + j] = 1;
  const norms = new Float64Array(N);
  const columnNorms = () => {
    for (let j = 0; j < N; j++) {
      let s = 0;
      const o = j * M;
      for (let i = 0; i < M; i++) s += gr[o + i] * gr[o + i] + gi[o + i] * gi[o + i];
      norms[j] = s;
    }
  };
  const tol = Math.max(1e-15, 2.3e-16 * Math.sqrt(M));
  const tol2 = tol * tol;
  for (let sweep = 0; sweep < 80; sweep++) {
    columnNorms();
    let rotated = false;
    for (let p = 0; p < N - 1; p++) {
      const po = p * M;
      for (let q = p + 1; q < N; q++) {
        const alpha = norms[p], beta = norms[q];
        if (alpha === 0 || beta === 0) continue;
        const qo = q * M;
        // γ = ⟨g_p, g_q⟩
        let cr = 0, ci = 0;
        for (let i = 0; i < M; i++) {
          const ar = gr[po + i], ai = gi[po + i], br = gr[qo + i], bi = gi[qo + i];
          cr += ar * br + ai * bi; ci += ar * bi - ai * br;
        }
        const g2 = cr * cr + ci * ci;
        if (g2 <= tol2 * alpha * beta) continue;
        rotated = true;
        const absg = Math.sqrt(g2), er = cr / absg, ei = ci / absg;
        const zeta = (beta - alpha) / (2 * absg);
        const t = (zeta >= 0 ? 1 : -1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t), s = c * t;
        // g_p ← c·g_p − s·e^{−iφ}·g_q ,  g_q ← s·e^{iφ}·g_p + c·g_q   (same for V)
        for (let i = 0; i < M; i++) {
          const ar = gr[po + i], ai = gi[po + i], br = gr[qo + i], bi = gi[qo + i];
          gr[po + i] = c * ar - s * (er * br + ei * bi); gi[po + i] = c * ai - s * (er * bi - ei * br);
          gr[qo + i] = s * (er * ar - ei * ai) + c * br; gi[qo + i] = s * (er * ai + ei * ar) + c * bi;
        }
        const pv = p * N, qv = q * N;
        for (let i = 0; i < N; i++) {
          const ar = vr[pv + i], ai = vi[pv + i], br = vr[qv + i], bi = vi[qv + i];
          vr[pv + i] = c * ar - s * (er * br + ei * bi); vi[pv + i] = c * ai - s * (er * bi - ei * br);
          vr[qv + i] = s * (er * ar - ei * ai) + c * br; vi[qv + i] = s * (er * ai + ei * ar) + c * bi;
        }
        norms[p] = Math.max(0, alpha - t * absg);
        norms[q] = Math.max(0, beta + t * absg);
      }
    }
    if (!rotated) break;
  }
  columnNorms();
  const order = Array.from({ length: N }, (_, j) => j).sort((x, y) => norms[y] - norms[x]);
  const k = N;
  const s = new Float64Array(k), u = new Float64Array(2 * m * k), vh = new Float64Array(2 * k * n);
  for (let c = 0; c < k; c++) {
    const j = order[c];
    const sigma = Math.sqrt(norms[j]);
    s[c] = sigma;
    const inv = sigma > 0 ? 1 / sigma : 0;
    if (!wide) {
      for (let i = 0; i < m; i++) { u[2 * (i * k + c)] = gr[j * M + i] * inv; u[2 * (i * k + c) + 1] = gi[j * M + i] * inv; }
      for (let i = 0; i < n; i++) { vh[2 * (c * n + i)] = vr[j * N + i]; vh[2 * (c * n + i) + 1] = -vi[j * N + i]; }
    } else {
      // A† = U'ΣV'†  ⇒  A = V' Σ U'†
      for (let i = 0; i < m; i++) { u[2 * (i * k + c)] = vr[j * N + i]; u[2 * (i * k + c) + 1] = vi[j * N + i]; }
      for (let i = 0; i < n; i++) { vh[2 * (c * n + i)] = gr[j * M + i] * inv; vh[2 * (c * n + i) + 1] = -gi[j * M + i] * inv; }
    }
  }
  return { u, s, vh, k };
}

/** C = A·B for complex row-major matrices (A: ra×ca, B: ca×cb). */
function matmul(a, ra, ca, b, cb) {
  const out = new Float64Array(2 * ra * cb);
  for (let i = 0; i < ra; i++) {
    for (let k = 0; k < ca; k++) {
      const ar = a[2 * (i * ca + k)], ai = a[2 * (i * ca + k) + 1];
      if (ar === 0 && ai === 0) continue;
      const bo = 2 * k * cb, oo = 2 * i * cb;
      for (let j = 0; j < cb; j++) {
        const br = b[bo + 2 * j], bi = b[bo + 2 * j + 1];
        out[oo + 2 * j] += ar * br - ai * bi;
        out[oo + 2 * j + 1] += ar * bi + ai * br;
      }
    }
  }
  return out;
}

// ── MPS data structure ───────────────────────────────────────────────────────
/**
 * Product state |0…0⟩ as an MPS.
 * @param {number} n qubits
 * @param {{ maxBond?: number, cutoff?: number }} [opts]
 * @returns {object} mps { n, tensors:[{dl,dr,data}], center, maxBond, cutoff, truncationError, maxBondReached, truncations }
 */
export function zeroMPS(n, opts = {}) {
  const maxBond = opts.maxBond ?? DEFAULT_MAX_BOND, cutoff = opts.cutoff ?? DEFAULT_CUTOFF;
  if (!Number.isInteger(n) || n < 1) throw new MPSError(`MPS needs at least one qubit, got ${n}`);
  if (!Number.isInteger(maxBond) || maxBond < 1) throw new MPSError(`maxBond must be a positive integer, got ${maxBond}`);
  if (!(cutoff >= 0) || cutoff >= 1) throw new MPSError(`cutoff must be in [0, 1), got ${cutoff}`);
  const tensors = [];
  for (let q = 0; q < n; q++) tensors.push({ dl: 1, dr: 1, data: Float64Array.from([1, 0, 0, 0]) });
  return { n, tensors, center: 0, maxBond, cutoff, truncationError: 0, truncationErrorSqrt: 0, maxBondReached: 1, truncations: 0 };
}

function cloneMPS(mps) {
  return { ...mps, tensors: mps.tensors.map(t => ({ dl: t.dl, dr: t.dr, data: Float64Array.from(t.data) })) };
}

function numericalRank(s) {
  let rank = 0;
  while (rank < s.length && s[rank] > RANK_TOLERANCE * s[0]) rank++;
  return Math.max(1, rank);
}

/** Move the orthogonality centre one site to the right (exact, drops only numerically-zero singular values). */
function shiftRight(mps, j) {
  const t = mps.tensors[j], next = mps.tensors[j + 1];
  const rows = t.dl * 2;
  const { u, s, vh, k } = svd(t.data, rows, t.dr);
  const keep = numericalRank(s);
  const a = new Float64Array(2 * rows * keep);
  for (let i = 0; i < rows; i++) for (let c = 0; c < keep; c++) { a[2 * (i * keep + c)] = u[2 * (i * k + c)]; a[2 * (i * keep + c) + 1] = u[2 * (i * k + c) + 1]; }
  const carry = new Float64Array(2 * keep * t.dr);
  for (let c = 0; c < keep; c++) for (let i = 0; i < t.dr; i++) { carry[2 * (c * t.dr + i)] = s[c] * vh[2 * (c * t.dr + i)]; carry[2 * (c * t.dr + i) + 1] = s[c] * vh[2 * (c * t.dr + i) + 1]; }
  next.data = matmul(carry, keep, t.dr, next.data, 2 * next.dr);
  next.dl = keep;
  t.data = a; t.dr = keep;
  mps.center = j + 1;
  return s;
}

/** Move the orthogonality centre one site to the left. */
function shiftLeft(mps, j) {
  const t = mps.tensors[j], prev = mps.tensors[j - 1];
  const cols = 2 * t.dr;
  const { u, s, vh, k } = svd(t.data, t.dl, cols);
  const keep = numericalRank(s);
  const b = new Float64Array(2 * keep * cols);
  b.set(vh.subarray(0, 2 * keep * cols));
  const carry = new Float64Array(2 * t.dl * keep);
  for (let i = 0; i < t.dl; i++) for (let c = 0; c < keep; c++) { carry[2 * (i * keep + c)] = u[2 * (i * k + c)] * s[c]; carry[2 * (i * keep + c) + 1] = u[2 * (i * k + c) + 1] * s[c]; }
  prev.data = matmul(prev.data, prev.dl * 2, t.dl, carry, keep);
  prev.dr = keep;
  t.data = b; t.dl = keep;
  mps.center = j - 1;
  return s;
}

function moveCenter(mps, target) {
  while (mps.center < target) shiftRight(mps, mps.center);
  while (mps.center > target) shiftLeft(mps, mps.center);
}

/** Apply a 2×2 matrix to the physical index of one site (exact, keeps the canonical form). */
function applySite(mps, q, u) {
  const t = mps.tensors[q], d = t.data, dr = t.dr;
  for (let l = 0; l < t.dl; l++) for (let r = 0; r < dr; r++) {
    const i0 = 2 * ((l * 2) * dr + r), i1 = 2 * ((l * 2 + 1) * dr + r);
    const ar = d[i0], ai = d[i0 + 1], br = d[i1], bi = d[i1 + 1];
    d[i0] = u[0] * ar - u[1] * ai + u[2] * br - u[3] * bi;
    d[i0 + 1] = u[0] * ai + u[1] * ar + u[2] * bi + u[3] * br;
    d[i1] = u[4] * ar - u[5] * ai + u[6] * br - u[7] * bi;
    d[i1 + 1] = u[4] * ai + u[5] * ar + u[6] * bi + u[7] * br;
  }
}

/**
 * Apply a 2^k × 2^k matrix to the k neighbouring sites start … start+k−1
 * (matrix bit j ↔ site start+j), truncating every internal bond.
 */
function applyBlock(mps, start, k, gate) {
  const last = start + k - 1;
  if (mps.center < start) moveCenter(mps, start);
  else if (mps.center > last) moveCenter(mps, last);
  // contract the block: theta[l, p, r], p little-endian over the block's sites
  const first = mps.tensors[start];
  const dl = first.dl;
  let theta = first.data, P = 2, dr = first.dr;
  for (let j = 1; j < k; j++) {
    const t = mps.tensors[start + j];
    const out = new Float64Array(2 * dl * 2 * P * t.dr);
    for (let l = 0; l < dl; l++) for (let p = 0; p < P; p++) for (let mid = 0; mid < dr; mid++) {
      const ar = theta[2 * ((l * P + p) * dr + mid)], ai = theta[2 * ((l * P + p) * dr + mid) + 1];
      if (ar === 0 && ai === 0) continue;
      for (let s = 0; s < 2; s++) {
        const to = 2 * ((mid * 2 + s) * t.dr), oo = 2 * ((l * 2 * P + (p + s * P)) * t.dr);
        for (let r = 0; r < t.dr; r++) {
          const br = t.data[to + 2 * r], bi = t.data[to + 2 * r + 1];
          out[oo + 2 * r] += ar * br - ai * bi;
          out[oo + 2 * r + 1] += ar * bi + ai * br;
        }
      }
    }
    theta = out; P *= 2; dr = t.dr;
  }
  // multiply by the gate on the physical index
  const gated = new Float64Array(theta.length);
  for (let l = 0; l < dl; l++) for (let row = 0; row < P; row++) for (let col = 0; col < P; col++) {
    const mr = gate[2 * (row * P + col)], mi = gate[2 * (row * P + col) + 1];
    if (mr === 0 && mi === 0) continue;
    const from = 2 * ((l * P + col) * dr), to = 2 * ((l * P + row) * dr);
    for (let r = 0; r < dr; r++) {
      const ar = theta[from + 2 * r], ai = theta[from + 2 * r + 1];
      gated[to + 2 * r] += mr * ar - mi * ai;
      gated[to + 2 * r + 1] += mr * ai + mi * ar;
    }
  }
  // split site by site from the left
  let rest = gated, restDl = dl, restP = P;
  for (let j = 0; j < k - 1; j++) {
    const rows = restDl * 2, half = restP / 2, cols = half * dr;
    const m = new Float64Array(2 * rows * cols);
    for (let l = 0; l < restDl; l++) for (let p = 0; p < restP; p++) {
      const from = 2 * ((l * restP + p) * dr), to = 2 * ((l * 2 + (p & 1)) * cols + (p >> 1) * dr);
      for (let r = 0; r < 2 * dr; r++) m[to + r] = rest[from + r];
    }
    const { u, s, vh, k: kk } = svd(m, rows, cols);
    const rank = numericalRank(s);
    let keep = Math.min(rank, mps.maxBond);
    let total = 0, discarded = 0;
    for (let c = 0; c < rank; c++) total += s[c] * s[c];
    for (let c = keep; c < rank; c++) discarded += s[c] * s[c];
    while (keep > 1 && discarded + s[keep - 1] * s[keep - 1] <= mps.cutoff * total) { discarded += s[keep - 1] * s[keep - 1]; keep--; }
    if (discarded > 0) {
      mps.truncationError += discarded / total;
      // The sum of square roots is the part of the accounting that bounds the error: the distance
      // from the true state is at most this sum, so the fidelity is at least 1 - sum². The plain
      // sum above is an indicator and can come out smaller than the error actually made.
      mps.truncationErrorSqrt += Math.sqrt(discarded / total);
      mps.truncations++;
    }
    const renorm = Math.sqrt(total / (total - discarded));
    const a = new Float64Array(2 * rows * keep);
    for (let i = 0; i < rows; i++) for (let c = 0; c < keep; c++) { a[2 * (i * keep + c)] = u[2 * (i * kk + c)]; a[2 * (i * keep + c) + 1] = u[2 * (i * kk + c) + 1]; }
    const next = new Float64Array(2 * keep * cols);
    for (let c = 0; c < keep; c++) {
      const f = s[c] * renorm;
      for (let i = 0; i < 2 * cols; i++) next[2 * c * cols + i] = f * vh[2 * c * cols + i];
    }
    mps.tensors[start + j] = { dl: restDl, dr: keep, data: a };
    if (keep > mps.maxBondReached) mps.maxBondReached = keep;
    rest = next; restDl = keep; restP = half;
  }
  mps.tensors[last] = { dl: restDl, dr, data: rest };
  mps.center = last;
}

/** Apply a unitary circuit op (numeric params) to the MPS in place. */
export function applyOp(mps, op) {
  const qubits = [...op.qubits, ...(op.controls || [])];
  const k = qubits.length;
  if (k > MAX_GATE_QUBITS) {
    throw new MPSError(`The MPS backend applies gates on at most ${MAX_GATE_QUBITS} qubits at once; "${op.gate}" acts on ${k}. Decompose it into smaller gates first (transpile), or use another backend.`);
  }
  const matrix = opMatrix(op);            // bit j ↔ qubits[j]
  if (k === 1) { applySite(mps, qubits[0], matrix); return; }
  const sorted = qubits.slice().sort((a, b) => a - b);
  // bring the qubits next to each other: sorted[j] goes to site sorted[0] + j
  const swaps = [];
  for (let j = 1; j < k; j++) for (let site = sorted[j] - 1; site >= sorted[0] + j; site--) swaps.push(site);
  for (const site of swaps) applyBlock(mps, site, 2, SWAP);
  // re-index the matrix so that block bit j is the qubit sorted[j]
  let block = matrix;
  const position = sorted.map(q => qubits.indexOf(q));    // block bit j → matrix bit position[j]
  if (position.some((p, j) => p !== j)) {
    const d = 1 << k;
    const map = new Int32Array(d);
    for (let i = 0; i < d; i++) { let v = 0; for (let j = 0; j < k; j++) if (i & (1 << j)) v |= 1 << position[j]; map[i] = v; }
    block = new Float64Array(matrix.length);
    for (let r = 0; r < d; r++) for (let c = 0; c < d; c++) {
      block[2 * (r * d + c)] = matrix[2 * (map[r] * d + map[c])];
      block[2 * (r * d + c) + 1] = matrix[2 * (map[r] * d + map[c]) + 1];
    }
  }
  applyBlock(mps, sorted[0], k, block);
  for (let i = swaps.length - 1; i >= 0; i--) applyBlock(mps, swaps[i], 2, SWAP);
}

/** Projective Z measurement of one qubit; collapses the MPS and returns 0 or 1. */
function measureSite(mps, q, rand) {
  moveCenter(mps, q);
  const t = mps.tensors[q], d = t.data, dr = t.dr;
  let p0 = 0, p1 = 0;
  for (let l = 0; l < t.dl; l++) for (let r = 0; r < dr; r++) {
    const i0 = 2 * ((l * 2) * dr + r), i1 = 2 * ((l * 2 + 1) * dr + r);
    p0 += d[i0] * d[i0] + d[i0 + 1] * d[i0 + 1];
    p1 += d[i1] * d[i1] + d[i1 + 1] * d[i1 + 1];
  }
  const outcome = rand() * (p0 + p1) < p1 ? 1 : 0;
  const scale = 1 / Math.sqrt(outcome ? p1 : p0);
  for (let l = 0; l < t.dl; l++) for (let r = 0; r < dr; r++) {
    const keep = 2 * ((l * 2 + outcome) * dr + r), drop = 2 * ((l * 2 + (outcome ^ 1)) * dr + r);
    d[keep] *= scale; d[keep + 1] *= scale; d[drop] = 0; d[drop + 1] = 0;
  }
  return outcome;
}

// ── queries ──────────────────────────────────────────────────────────────────
/** Bond dimensions between neighbouring qubits: entry j is the bond between qubit j and j+1. */
export function bondDimensions(mps) { return mps.tensors.slice(0, -1).map(t => t.dr); }

/** Bytes held by the site tensors. */
export function memoryBytes(mps) { return mps.tensors.reduce((sum, t) => sum + t.data.byteLength, 0); }

function bitsOf(bitstring, n) {
  if (typeof bitstring !== 'string' || bitstring.length !== n || /[^01]/.test(bitstring)) throw new MPSError(`Expected a bit string of ${n} characters (qubit 0 rightmost), got "${bitstring}"`);
  return Array.from({ length: n }, (_, q) => (bitstring.charCodeAt(n - 1 - q) === 49 ? 1 : 0));
}

/**
 * Amplitude ⟨bitstring|ψ⟩ (qubit 0 is the rightmost character).
 * @returns {[number, number]} [re, im]
 */
export function amplitude(mps, bitstring) {
  const bits = bitsOf(bitstring, mps.n);
  let vec = Float64Array.from([1, 0]);
  for (let q = 0; q < mps.n; q++) {
    const t = mps.tensors[q];
    const next = new Float64Array(2 * t.dr);
    for (let l = 0; l < t.dl; l++) {
      const ar = vec[2 * l], ai = vec[2 * l + 1];
      if (ar === 0 && ai === 0) continue;
      const o = 2 * ((l * 2 + bits[q]) * t.dr);
      for (let r = 0; r < t.dr; r++) {
        next[2 * r] += ar * t.data[o + 2 * r] - ai * t.data[o + 2 * r + 1];
        next[2 * r + 1] += ar * t.data[o + 2 * r + 1] + ai * t.data[o + 2 * r];
      }
    }
    vec = next;
  }
  return [vec[0], vec[1]];
}

/** Contract the MPS to a dense state vector (≤ 24 qubits). */
export function toStatevector(mps) {
  if (mps.n > 24) throw new MPSError(`toStatevector is limited to 24 qubits (the MPS has ${mps.n}); use amplitude() or expectationPauli() instead.`);
  let vec = Float64Array.from([1, 0]), size = 1, dr = 1;
  for (let q = 0; q < mps.n; q++) {
    const t = mps.tensors[q];
    const next = new Float64Array(2 * size * 2 * t.dr);
    for (let i = 0; i < size; i++) for (let l = 0; l < dr; l++) {
      const ar = vec[2 * (i * dr + l)], ai = vec[2 * (i * dr + l) + 1];
      if (ar === 0 && ai === 0) continue;
      for (let s = 0; s < 2; s++) {
        const from = 2 * ((l * 2 + s) * t.dr), to = 2 * ((i | (s << q)) * t.dr);
        for (let r = 0; r < t.dr; r++) {
          next[to + 2 * r] += ar * t.data[from + 2 * r] - ai * t.data[from + 2 * r + 1];
          next[to + 2 * r + 1] += ar * t.data[from + 2 * r + 1] + ai * t.data[from + 2 * r];
        }
      }
    }
    vec = next; size *= 2; dr = t.dr;
  }
  return vec;
}

const PAULI_SITE = {
  I: [1, 0, 0, 0, 0, 0, 1, 0], X: [0, 0, 1, 0, 1, 0, 0, 0], Y: [0, 0, 0, -1, 0, 1, 0, 0], Z: [1, 0, 0, 0, 0, 0, -1, 0],
};

/**
 * ⟨ψ|P|ψ⟩ for a Pauli string (last character acts on qubit 0, as in
 * statevector.expectationPauli). Cost n·χ³; works for any register width.
 */
export function expectationPauli(mps, pauli) {
  const n = mps.n;
  if (typeof pauli !== 'string' || pauli.length !== n) throw new MPSError(`Pauli string "${pauli}" must have ${n} characters`);
  // env[a, b]: bra bond a, ket bond b
  let env = Float64Array.from([1, 0]), dim = 1;
  for (let q = 0; q < n; q++) {
    const p = PAULI_SITE[pauli[n - 1 - q].toUpperCase()];
    if (!p) throw new MPSError(`Bad Pauli character "${pauli[n - 1 - q]}"`);
    const t = mps.tensors[q], dr = t.dr, d = t.data;
    // ket[a, s, r] = Σ_b env[a, b]·A[b, s, r]
    const ket = matmul(env, dim, dim, d, 2 * dr);
    // apply P on the physical index: pk[a, s, r] = Σ_s' P[s, s']·ket[a, s', r]
    const pk = new Float64Array(ket.length);
    for (let a = 0; a < dim; a++) for (let s = 0; s < 2; s++) for (let sp = 0; sp < 2; sp++) {
      const mr = p[2 * (s * 2 + sp)], mi = p[2 * (s * 2 + sp) + 1];
      if (mr === 0 && mi === 0) continue;
      const from = 2 * ((a * 2 + sp) * dr), to = 2 * ((a * 2 + s) * dr);
      for (let r = 0; r < dr; r++) {
        pk[to + 2 * r] += mr * ket[from + 2 * r] - mi * ket[from + 2 * r + 1];
        pk[to + 2 * r + 1] += mr * ket[from + 2 * r + 1] + mi * ket[from + 2 * r];
      }
    }
    // next[r', r] = Σ_{a, s} conj(A[a, s, r'])·pk[a, s, r]
    const next = new Float64Array(2 * dr * dr);
    for (let row = 0; row < dim * 2; row++) for (let rb = 0; rb < dr; rb++) {
      const ar = d[2 * (row * dr + rb)], ai = -d[2 * (row * dr + rb) + 1];
      if (ar === 0 && ai === 0) continue;
      const from = 2 * row * dr, to = 2 * rb * dr;
      for (let r = 0; r < dr; r++) {
        next[to + 2 * r] += ar * pk[from + 2 * r] - ai * pk[from + 2 * r + 1];
        next[to + 2 * r + 1] += ar * pk[from + 2 * r + 1] + ai * pk[from + 2 * r];
      }
    }
    env = next; dim = dr;
  }
  return env[0];
}

/** ⟨H⟩ for a Pauli sum { "ZZ": 0.5, "XI": -1.2, … }. */
export function expectation(mps, pauliSum) {
  let e = 0;
  for (const [p, coeff] of Object.entries(pauliSum)) e += coeff * expectationPauli(mps, p);
  return e;
}

/**
 * Von Neumann entanglement entropy (bits) across every cut of the qubit line:
 * entry j is the entropy between qubits 0…j and j+1…n−1. Does not modify `mps`.
 */
export function entanglementEntropies(mps) {
  const work = cloneMPS(mps);
  moveCenter(work, 0);
  const out = [];
  for (let j = 0; j < work.n - 1; j++) {
    const s = shiftRight(work, j);
    let total = 0, h = 0;
    for (const v of s) total += v * v;
    for (const v of s) { const p = (v * v) / total; if (p > 1e-300) h -= p * Math.log2(p); }
    out.push(h);
  }
  return out;
}

/** Draw `shots` basis states exactly from |ψ|²; returns an array of Uint8Array(n) (bit of qubit q at index q). */
export function sample(mps, shots, rand) {
  moveCenter(mps, 0);
  const out = [];
  const maxDim = Math.max(1, ...mps.tensors.map(t => t.dr));
  let vec = new Float64Array(2 * maxDim), w0 = new Float64Array(2 * maxDim), w1 = new Float64Array(2 * maxDim);
  for (let shot = 0; shot < shots; shot++) {
    const bits = new Uint8Array(mps.n);
    vec[0] = 1; vec[1] = 0;
    for (let q = 0; q < mps.n; q++) {
      const t = mps.tensors[q], dr = t.dr, d = t.data;
      w0.fill(0, 0, 2 * dr); w1.fill(0, 0, 2 * dr);
      for (let l = 0; l < t.dl; l++) {
        const ar = vec[2 * l], ai = vec[2 * l + 1];
        if (ar === 0 && ai === 0) continue;
        const o0 = 2 * ((l * 2) * dr), o1 = 2 * ((l * 2 + 1) * dr);
        for (let r = 0; r < dr; r++) {
          w0[2 * r] += ar * d[o0 + 2 * r] - ai * d[o0 + 2 * r + 1]; w0[2 * r + 1] += ar * d[o0 + 2 * r + 1] + ai * d[o0 + 2 * r];
          w1[2 * r] += ar * d[o1 + 2 * r] - ai * d[o1 + 2 * r + 1]; w1[2 * r + 1] += ar * d[o1 + 2 * r + 1] + ai * d[o1 + 2 * r];
        }
      }
      let p0 = 0, p1 = 0;
      for (let r = 0; r < 2 * dr; r++) { p0 += w0[r] * w0[r]; p1 += w1[r] * w1[r]; }
      const one = rand() * (p0 + p1) < p1;
      bits[q] = one ? 1 : 0;
      const chosen = one ? w1 : w0, scale = 1 / Math.sqrt(one ? p1 : p0);
      for (let r = 0; r < 2 * dr; r++) vec[r] = chosen[r] * scale;
    }
    out.push(bits);
  }
  return out;
}

// ── running circuits ─────────────────────────────────────────────────────────
function applyPhase(mps, phase) {
  if (!phase) return;
  const c = Math.cos(phase), s = Math.sin(phase);
  const d = mps.tensors[mps.center].data;
  for (let i = 0; i < d.length; i += 2) { const re = d[i], im = d[i + 1]; d[i] = re * c - im * s; d[i + 1] = re * s + im * c; }
}

function condHolds(cond, clreg) {
  if (!cond) return true;
  let v = 0;
  cond.bits.forEach((b, j) => { if (clreg[b]) v += Math.pow(2, j); });
  return v === cond.value;
}

/**
 * Evolve |0…0⟩ through a static circuit (terminal measurements are recorded,
 * not applied). Throws for dynamic circuits: use run().
 *
 * @param {Circuit|object} circuit
 * @param {{ params?: object, maxBond?: number, cutoff?: number }} [opts]
 * @returns {{ state: object, measureMap: number[][], qubits: number, clbits: number }} `state` is the MPS
 */
export function evolve(circuit, opts = {}) {
  const c = opts.prepared ? circuit : prepare(circuit, opts.params);
  const mps = zeroMPS(c.qubits, opts);
  const measureMap = [];
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') continue;
    if (g.kind === 'measure') { measureMap.push([op.qubits[0], op.clbits[0]]); continue; }
    if (g.kind === 'reset' || op.cond) throw new MPSError('evolve() needs a static circuit; use run() for mid-circuit measurement, reset or feed-forward.');
    applyOp(mps, op);
  }
  applyPhase(mps, c.phase);
  return { state: mps, measureMap, qubits: c.qubits, clbits: c.clbits };
}

/** One stochastic run of a dynamic circuit. */
function trajectory(c, rand, opts) {
  const mps = zeroMPS(c.qubits, opts);
  const clreg = new Uint8Array(Math.max(1, c.clbits));
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') continue;
    if (!condHolds(op.cond, clreg)) continue;
    if (g.kind === 'measure') clreg[op.clbits[0]] = measureSite(mps, op.qubits[0], rand);
    else if (g.kind === 'reset') { if (measureSite(mps, op.qubits[0], rand)) applySite(mps, op.qubits[0], GATES.x.u([])); }
    else applyOp(mps, op);
  }
  applyPhase(mps, c.phase);
  return { mps, clreg };
}

/**
 * Run a circuit on the MPS backend.
 *
 * @param {Circuit|object} circuit
 * @param {{ shots?: number, seed?: number, params?: object, maxBond?: number, cutoff?: number }} [opts]
 *   maxBond (default 64) caps the bond dimension, cutoff (default 1e-10) is the
 *   relative weight that may be discarded at each truncation.
 * @returns {{
 *   backend: 'mps', qubits: number, clbits: number, shots: number, dynamic: boolean,
 *   counts: Record<string, number>, measured: boolean,
 *   probabilities: Float64Array|null,     // only for ≤ 14 qubits (static circuits)
 *   state: object,                        // the MPS (of the first shot when dynamic); pass it to amplitude(), expectationPauli(), …
 *   truncationError: number,              // accumulated discarded weight (largest over shots when dynamic)
 *   exact: boolean,                       // truncationError === 0
 *   maxBond: number,                      // largest bond dimension reached
 *   maxBondLimit: number, cutoff: number, bondDimensions: number[], truncations: number,
 *   memoryBytes: number, notes: string[], elapsedMs: number
 * }}
 */
export function run(circuit, opts = {}) {
  const t0 = now();
  const shots = opts.shots ?? 1024;
  const rand = rng(opts.seed ?? 1);
  const c = prepare(circuit, opts.params);
  const dynamic = isDynamic(c);
  const settings = { maxBond: opts.maxBond ?? DEFAULT_MAX_BOND, cutoff: opts.cutoff ?? DEFAULT_CUTOFF };
  const tally = new Map();
  const chars = new Array(c.clbits);
  const notes = [];
  let mps, measured, probabilities = null, truncationError = 0, truncationErrorSqrt = 0, maxBondReached = 1, truncations = 0;
  if (!dynamic) {
    const ev = evolve(c, { ...settings, prepared: true });
    mps = ev.state;
    measured = ev.measureMap.length > 0;
    if (measured && shots > 0) {
      for (const bits of sample(mps, shots, rand)) {
        chars.fill('0');
        for (const [q, b] of ev.measureMap) chars[c.clbits - 1 - b] = bits[q] ? '1' : '0';
        const key = chars.join('');
        tally.set(key, (tally.get(key) || 0) + 1);
      }
    }
    truncationError = mps.truncationError; truncationErrorSqrt = mps.truncationErrorSqrt; maxBondReached = mps.maxBondReached; truncations = mps.truncations;
    if (c.qubits <= 14) {
      const dense = toStatevector(mps);
      probabilities = new Float64Array(dense.length / 2);
      for (let i = 0; i < probabilities.length; i++) probabilities[i] = dense[2 * i] * dense[2 * i] + dense[2 * i + 1] * dense[2 * i + 1];
    }
  } else {
    measured = true;
    notes.push('Dynamic circuit: the MPS is re-evolved for every shot; `state` is the final state of the first shot and `truncationError` the largest over all shots.');
    for (let shot = 0; shot < Math.max(1, shots); shot++) {
      const tr = trajectory(c, rand, settings);
      if (shot === 0) mps = tr.mps;
      truncationError = Math.max(truncationError, tr.mps.truncationError);
      truncationErrorSqrt = Math.max(truncationErrorSqrt, tr.mps.truncationErrorSqrt);
      maxBondReached = Math.max(maxBondReached, tr.mps.maxBondReached);
      truncations = Math.max(truncations, tr.mps.truncations);
      if (shots > 0) {
        for (let b = 0; b < c.clbits; b++) chars[c.clbits - 1 - b] = tr.clreg[b] ? '1' : '0';
        const key = chars.join('');
        tally.set(key, (tally.get(key) || 0) + 1);
      }
    }
  }
  const counts = {};
  for (const [key, value] of tally) counts[key] = value;
  const fidelityAtLeast = Math.max(0, 1 - truncationErrorSqrt * truncationErrorSqrt);
  if (truncationError > 0) {
    notes.push(`Approximate result: ${truncations} truncation(s) discarded a total weight of ${truncationError.toExponential(2)} (maxBond ${settings.maxBond}, cutoff ${settings.cutoff}). The fidelity this run can promise is at least ${fidelityAtLeast.toFixed(4)} — that is fidelityAtLeast, which holds; truncationError is an indicator of difficulty and can come out smaller than the error actually made. Raise maxBond or lower cutoff to check convergence.`);
  } else notes.push('No truncation occurred: the result is exact up to floating-point rounding.');
  return {
    backend: 'mps', qubits: c.qubits, clbits: c.clbits, shots, dynamic, counts, measured, probabilities, state: mps,
    truncationError, truncationErrorSqrt, fidelityAtLeast, exact: truncationError === 0,
    maxBond: maxBondReached, maxBondLimit: settings.maxBond, cutoff: settings.cutoff,
    bondDimensions: bondDimensions(mps), truncations, memoryBytes: memoryBytes(mps), notes, elapsedMs: now() - t0,
  };
}
