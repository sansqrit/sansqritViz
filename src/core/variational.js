/**
 * src/core/variational.js — hybrid quantum–classical tooling.
 *
 *   • Pauli-sum observables  { "ZZ": 0.5, "XI": -1.2 }  (strings are written like bit
 *     strings: the LAST character acts on qubit 0, exactly as statevector.expectationPauli).
 *   • Classical references: dense matrix, Hermitian eigen-solvers (Jacobi / Lanczos),
 *     exact time evolution of a state under a Pauli sum.
 *   • Model Hamiltonians: H2 (one published geometry), transverse-field Ising, Heisenberg XXZ, MaxCut.
 *   • Primitives modelled on Qiskit's Estimator / Sampler.
 *   • Gradients: parameter-shift (two- and four-term rules, chain rule over affine expressions)
 *     and central finite differences.
 *   • Optimisers with one interface: Nelder–Mead, SPSA, Adam, gradient descent, L-BFGS.
 *   • Drivers: vqe, qaoa, vqeScan.
 *
 * Everything is simulated with the exact dense state vector (statevector.js), so the limits
 * of that backend apply. Nothing here returns a tabulated answer: exact reference energies are
 * computed by diagonalisation, and when they cannot be computed the result says so.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit, bitstring } from './circuit.js';
import { gateDef } from './gates.js';
import { parseExpr, evalAst, freeSymbols } from './expr.js';
import { rng } from './linalg.js';
import { evolve, run, probabilities, expectation, apply1, sampleIndices, isDynamic } from './statevector.js';

export class VariationalError extends Error {}

const asCircuit = (x) => (x instanceof Circuit ? x : Circuit.from(x));
function parity(x) { x ^= x >> 16; x ^= x >> 8; x ^= x >> 4; x &= 0xf; return (0x6996 >> x) & 1; }

// ═════════════════════════════════════════════════════════════════════════════
// Observables
// ═════════════════════════════════════════════════════════════════════════════

/** Validate a Pauli sum and merge duplicate keys. Returns { terms, qubits }. */
function normalizeObservable(observable) {
  if (!observable || typeof observable !== 'object') throw new VariationalError('Observable must be a Pauli-sum object such as { "ZZ": 0.5, "XI": -1 }.');
  const terms = {};
  let n = -1;
  for (const [key, coeff] of Object.entries(observable)) {
    const pauli = key.toUpperCase();
    if (!/^[IXYZ]+$/.test(pauli)) throw new VariationalError(`Bad Pauli string "${key}": only the characters I, X, Y, Z are allowed.`);
    if (n < 0) n = pauli.length;
    else if (pauli.length !== n) throw new VariationalError(`Pauli strings must all have the same length (found ${n} and ${pauli.length}).`);
    if (typeof coeff !== 'number' || !Number.isFinite(coeff)) throw new VariationalError(`Coefficient of "${key}" must be a finite real number.`);
    terms[pauli] = (terms[pauli] || 0) + coeff;
  }
  if (n < 0) throw new VariationalError('Observable has no terms.');
  return { terms, qubits: n };
}

/** Number of qubits a Pauli-sum observable acts on (the common length of its strings). */
export function pauliSumQubits(observable) { return normalizeObservable(observable).qubits; }

/** Bit masks of a Pauli string: x (bit flips), z (sign bits), ny (number of Y factors). */
function pauliMasks(pauli) {
  const n = pauli.length;
  let x = 0, z = 0, ny = 0;
  for (let q = 0; q < n; q++) {
    const ch = pauli[n - 1 - q];
    if (ch === 'X') x |= 1 << q;
    else if (ch === 'Z') z |= 1 << q;
    else if (ch === 'Y') { x |= 1 << q; z |= 1 << q; ny++; }
  }
  return { x, z, ny, support: x | z };
}

/** Pauli string with the given single-qubit factors, e.g. pauliString(3, { 0: 'Z', 2: 'X' }) → "XIZ". */
export function pauliString(n, factors) {
  const chars = new Array(n).fill('I');
  for (const [q, ch] of Object.entries(factors)) chars[n - 1 - Number(q)] = ch;
  return chars.join('');
}

/**
 * Split a Pauli sum into qubit-wise commuting groups: all terms of a group can be estimated
 * from one measurement setting.
 * @returns {{basis: string, terms: {pauli: string, coeff: number}[]}[]} `basis` gives the
 *   measurement axis per qubit (same string convention; 'I' = that qubit is not needed).
 */
export function groupCommuting(observable) {
  const { terms, qubits: n } = normalizeObservable(observable);
  const list = Object.entries(terms).map(([pauli, coeff]) => ({ pauli, coeff })).sort((a, b) => Math.abs(b.coeff) - Math.abs(a.coeff));
  const groups = [];
  for (const term of list) {
    let placed = false;
    for (const g of groups) {
      let fits = true;
      for (let i = 0; i < n && fits; i++) if (term.pauli[i] !== 'I' && g.basis[i] !== 'I' && g.basis[i] !== term.pauli[i]) fits = false;
      if (!fits) continue;
      for (let i = 0; i < n; i++) if (term.pauli[i] !== 'I') g.basis[i] = term.pauli[i];
      g.terms.push(term);
      placed = true;
      break;
    }
    if (!placed) groups.push({ basis: term.pauli.split(''), terms: [term] });
  }
  return groups.map(g => ({ basis: g.basis.join(''), terms: g.terms }));
}

/** H|ψ⟩ for a Pauli sum, without building a matrix. Returns a new state vector. */
export function applyPauliSum(state, n, observable) {
  const { terms, qubits } = normalizeObservable(observable);
  if (qubits !== n) throw new VariationalError(`Observable acts on ${qubits} qubits but the state has ${n}.`);
  const N = 1 << n;
  if (state.length !== 2 * N) throw new VariationalError(`State vector must have ${2 * N} entries for ${n} qubits.`);
  const out = new Float64Array(2 * N);
  for (const [pauli, coeff] of Object.entries(terms)) {
    if (coeff === 0) continue;
    const { x, z, ny } = pauliMasks(pauli);
    // P|i⟩ = i^{ny} (−1)^{popcount(i & z)} |i ^ x⟩
    const k = ny % 4;
    const pr = k === 0 ? 1 : k === 2 ? -1 : 0, pi = k === 1 ? 1 : k === 3 ? -1 : 0;
    for (let i = 0; i < N; i++) {
      const s = parity(i & z) ? -coeff : coeff;
      const re = state[2 * i] * s, im = state[2 * i + 1] * s;
      const j = i ^ x;
      out[2 * j] += re * pr - im * pi;
      out[2 * j + 1] += re * pi + im * pr;
    }
  }
  return out;
}

/** Dense matrix of a Pauli sum (row-major interleaved complex, see linalg.js). At most 10 qubits. */
export function matrixOf(observable) {
  const { terms, qubits: n } = normalizeObservable(observable);
  if (n > 10) throw new VariationalError(`matrixOf is limited to 10 qubits (a ${n}-qubit matrix needs ${Math.pow(4, n) * 16} bytes); use applyPauliSum or exactGroundState, which work matrix-free.`);
  const d = 1 << n;
  const m = new Float64Array(2 * d * d);
  for (const [pauli, coeff] of Object.entries(terms)) {
    const { x, z, ny } = pauliMasks(pauli);
    const k = ny % 4;
    const pr = k === 0 ? 1 : k === 2 ? -1 : 0, pi = k === 1 ? 1 : k === 3 ? -1 : 0;
    for (let col = 0; col < d; col++) {
      const s = parity(col & z) ? -coeff : coeff;
      const row = col ^ x;
      m[2 * (row * d + col)] += s * pr;
      m[2 * (row * d + col) + 1] += s * pi;
    }
  }
  return m;
}

/**
 * exp(−i H t)|ψ⟩ for a Pauli-sum Hamiltonian, by a scaled Taylor series applied to the state
 * (no matrix, no Trotter splitting). Accurate to ~1e-13; cost grows with ‖H‖·|t|.
 */
export function exactEvolution(observable, state, t) {
  const { terms, qubits: n } = normalizeObservable(observable);
  let bound = 0;
  for (const c of Object.values(terms)) bound += Math.abs(c);
  const substeps = Math.max(1, Math.ceil((bound * Math.abs(t)) / 0.5));
  if (substeps > 200000) throw new VariationalError(`exactEvolution: ‖H‖·t ≈ ${(bound * Math.abs(t)).toFixed(0)} is too large for the Taylor propagator (limit 1e5).`);
  const dt = t / substeps;
  let psi = Float64Array.from(state);
  for (let s = 0; s < substeps; s++) {
    const sum = Float64Array.from(psi);
    let term = psi;
    for (let k = 1; k <= 40; k++) {
      const h = applyPauliSum(term, n, terms);
      // term ← (−i dt / k) · H term
      const next = new Float64Array(h.length);
      const f = dt / k;
      let norm = 0;
      for (let i = 0; i < h.length; i += 2) {
        next[i] = h[i + 1] * f;
        next[i + 1] = -h[i] * f;
        norm += next[i] * next[i] + next[i + 1] * next[i + 1];
      }
      for (let i = 0; i < sum.length; i++) sum[i] += next[i];
      term = next;
      if (norm < 1e-34) break;
    }
    psi = sum;
  }
  return psi;
}

// ═════════════════════════════════════════════════════════════════════════════
// Hermitian eigen-solvers (the honest classical reference)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Cyclic Jacobi eigen-solver for a real symmetric matrix (flat row-major Float64Array, n×n).
 * @returns {{values: Float64Array, vectors: Float64Array}} unsorted eigenvalues; eigenvector k is column k.
 */
export function jacobiEigen(matrix, n) {
  const a = Float64Array.from(matrix);
  const v = new Float64Array(n * n);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  let scale = 0;
  for (let i = 0; i < a.length; i++) scale += a[i] * a[i];
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q] * a[p * n + q];
    if (off <= 1e-30 * scale || off === 0) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = a[p * n + q];
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) {
        const akp = a[k * n + p], akq = a[k * n + q];
        a[k * n + p] = c * akp - s * akq; a[k * n + q] = s * akp + c * akq;
      }
      for (let k = 0; k < n; k++) {
        const apk = a[p * n + k], aqk = a[q * n + k];
        a[p * n + k] = c * apk - s * aqk; a[q * n + k] = s * apk + c * aqk;
      }
      for (let k = 0; k < n; k++) {
        const vkp = v[k * n + p], vkq = v[k * n + q];
        v[k * n + p] = c * vkp - s * vkq; v[k * n + q] = s * vkp + c * vkq;
      }
    }
  }
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) values[i] = a[i * n + i];
  return { values, vectors: v };
}

/**
 * Full eigendecomposition of a complex Hermitian matrix (row-major interleaved, d×d, d ≤ 128)
 * through the real symmetric embedding [[A, −B], [B, A]] of H = A + iB.
 * @returns {{values: Float64Array, vectors: Float64Array}} eigenvalues ascending; `vectors` is a
 *   d×d complex matrix whose column k is the k-th orthonormal eigenvector.
 */
export function eigenHermitian(matrix) {
  const d = Math.round(Math.sqrt(matrix.length / 2));
  if (d > 128) throw new VariationalError(`eigenHermitian is limited to 128×128 matrices (got ${d}×${d}); use exactGroundState (Lanczos) for larger problems.`);
  const m = 2 * d;
  const emb = new Float64Array(m * m);
  for (let r = 0; r < d; r++) for (let c = 0; c < d; c++) {
    const re = matrix[2 * (r * d + c)], im = matrix[2 * (r * d + c) + 1];
    emb[r * m + c] = re; emb[(r + d) * m + (c + d)] = re;
    emb[r * m + (c + d)] = -im; emb[(r + d) * m + c] = im;
  }
  const { values, vectors } = jacobiEigen(emb, m);
  const order = Array.from({ length: m }, (_, i) => i).sort((i, j) => values[i] - values[j]);
  // Every eigenvalue appears twice: (u; v) and (−v; u) are the same complex vector up to a factor i.
  // Complex Gram–Schmidt keeps exactly d independent ones.
  const outVals = new Float64Array(d);
  const kept = [];
  for (const idx of order) {
    if (kept.length === d) break;
    const w = new Float64Array(2 * d);
    for (let r = 0; r < d; r++) { w[2 * r] = vectors[r * m + idx]; w[2 * r + 1] = vectors[(r + d) * m + idx]; }
    for (let pass = 0; pass < 2; pass++) for (const u of kept) {
      let pr = 0, pi = 0;
      for (let i = 0; i < 2 * d; i += 2) { pr += u[i] * w[i] + u[i + 1] * w[i + 1]; pi += u[i] * w[i + 1] - u[i + 1] * w[i]; }
      for (let i = 0; i < 2 * d; i += 2) { w[i] -= pr * u[i] - pi * u[i + 1]; w[i + 1] -= pr * u[i + 1] + pi * u[i]; }
    }
    let norm = 0;
    for (let i = 0; i < 2 * d; i++) norm += w[i] * w[i];
    norm = Math.sqrt(norm);
    if (norm < 1e-6) continue;
    for (let i = 0; i < 2 * d; i++) w[i] /= norm;
    outVals[kept.length] = values[idx];
    kept.push(w);
  }
  if (kept.length !== d) throw new VariationalError('eigenHermitian: could not extract a complete eigenbasis (matrix is probably not Hermitian).');
  const outVecs = new Float64Array(2 * d * d);
  kept.forEach((w, k) => { for (let r = 0; r < d; r++) { outVecs[2 * (r * d + k)] = w[2 * r]; outVecs[2 * (r * d + k) + 1] = w[2 * r + 1]; } });
  return { values: outVals, vectors: outVecs };
}

/** Lowest eigenpair of a symmetric tridiagonal matrix (diagonal alpha[0..m), off-diagonal beta[0..m−1)). */
function tridiagLowest(alpha, beta, m) {
  let lo = Infinity, hi = -Infinity, scale = 0;
  for (let i = 0; i < m; i++) {
    const r = (i > 0 ? Math.abs(beta[i - 1]) : 0) + (i < m - 1 ? Math.abs(beta[i]) : 0);
    lo = Math.min(lo, alpha[i] - r); hi = Math.max(hi, alpha[i] + r);
    scale = Math.max(scale, Math.abs(alpha[i]) + r);
  }
  if (m === 1) return { value: alpha[0], vector: Float64Array.of(1) };
  // Sturm sequence: number of eigenvalues below x.
  const below = (x) => {
    let count = 0, q = 1;
    for (let i = 0; i < m; i++) {
      q = alpha[i] - x - (i > 0 ? (beta[i - 1] * beta[i - 1]) / q : 0);
      if (q === 0) q = 1e-300;
      if (q < 0) count++;
    }
    return count;
  };
  for (let it = 0; it < 200 && hi - lo > 4e-16 * Math.max(1, scale); it++) {
    const mid = 0.5 * (lo + hi);
    if (below(mid) >= 1) hi = mid; else lo = mid;
  }
  const value = 0.5 * (lo + hi);
  // Inverse iteration with a shift just below the eigenvalue: T − μI is positive definite, so the
  // Thomas algorithm needs no pivoting.
  const mu = value - 1e-9 * Math.max(1, scale);
  let vec = new Float64Array(m);
  for (let i = 0; i < m; i++) vec[i] = 1 / Math.sqrt(m) + 0.01 * ((i * 7919) % 13) / 13;
  const cp = new Float64Array(m), dp = new Float64Array(m);
  for (let iter = 0; iter < 6; iter++) {
    cp[0] = (m > 1 ? beta[0] : 0) / (alpha[0] - mu);
    dp[0] = vec[0] / (alpha[0] - mu);
    for (let i = 1; i < m; i++) {
      const denom = alpha[i] - mu - beta[i - 1] * cp[i - 1];
      cp[i] = (i < m - 1 ? beta[i] : 0) / denom;
      dp[i] = (vec[i] - beta[i - 1] * dp[i - 1]) / denom;
    }
    const next = new Float64Array(m);
    next[m - 1] = dp[m - 1];
    for (let i = m - 2; i >= 0; i--) next[i] = dp[i] - cp[i] * next[i + 1];
    let norm = 0;
    for (let i = 0; i < m; i++) norm += next[i] * next[i];
    norm = Math.sqrt(norm);
    for (let i = 0; i < m; i++) next[i] /= norm;
    vec = next;
  }
  return { value, vector: vec };
}

/** Lanczos with full re-orthogonalisation for the lowest eigenpair of a Pauli sum. */
function lanczosGround(terms, n, { tol = 1e-10, maxIter = 300, seed = 1 } = {}) {
  const d = 1 << n;
  const rand = rng(seed);
  const basis = [];
  let v = new Float64Array(2 * d);
  let norm = 0;
  for (let i = 0; i < 2 * d; i++) { v[i] = rand() - 0.5; norm += v[i] * v[i]; }
  norm = Math.sqrt(norm);
  for (let i = 0; i < 2 * d; i++) v[i] /= norm;
  const alpha = [], beta = [];
  const limit = Math.min(d, maxIter);
  let ritz = null, estimate = Infinity;
  for (let j = 0; j < limit; j++) {
    basis.push(v);
    const w = applyPauliSum(v, n, terms);
    let a = 0;
    for (let i = 0; i < 2 * d; i++) a += v[i] * w[i];
    alpha.push(a);
    for (let pass = 0; pass < 2; pass++) for (const u of basis) {
      let pr = 0, pi = 0;
      for (let i = 0; i < 2 * d; i += 2) { pr += u[i] * w[i] + u[i + 1] * w[i + 1]; pi += u[i] * w[i + 1] - u[i + 1] * w[i]; }
      for (let i = 0; i < 2 * d; i += 2) { w[i] -= pr * u[i] - pi * u[i + 1]; w[i + 1] -= pr * u[i + 1] + pi * u[i]; }
    }
    let b = 0;
    for (let i = 0; i < 2 * d; i++) b += w[i] * w[i];
    b = Math.sqrt(b);
    const m = j + 1;
    const last = m === limit || b < 1e-12;
    if (last || (m >= 4 && m % 4 === 0)) {
      ritz = tridiagLowest(alpha, beta, m);
      estimate = Math.abs(b * ritz.vector[m - 1]);
      if (estimate < tol || last) break;
    }
    beta.push(b);
    const next = new Float64Array(2 * d);
    for (let i = 0; i < 2 * d; i++) next[i] = w[i] / b;
    v = next;
  }
  const psi = new Float64Array(2 * d);
  ritz.vector.forEach((s, k) => { const u = basis[k]; for (let i = 0; i < 2 * d; i++) psi[i] += s * u[i]; });
  let pn = 0;
  for (let i = 0; i < 2 * d; i++) pn += psi[i] * psi[i];
  pn = Math.sqrt(pn);
  for (let i = 0; i < 2 * d; i++) psi[i] /= pn;
  return { energy: ritz.value, state: psi, iterations: basis.length };
}

/**
 * Exact ground state of a Pauli-sum Hamiltonian by classical diagonalisation.
 *   ≤ 6 qubits: dense Jacobi (also returns the whole spectrum); 7–14 qubits: matrix-free Lanczos.
 * @param {Record<string, number>} observable
 * @param {{method?: 'auto'|'jacobi'|'lanczos', tol?: number, maxIter?: number, seed?: number}} [opts]
 * @returns {{energy: number, state: Float64Array, qubits: number, method: string, residual: number,
 *   converged: boolean, eigenvalues: number[]|null, iterations: number|null}}
 *   `residual` is ‖Hψ − Eψ‖ computed afterwards; `converged` is residual < 1e-7·max(1, Σ|coeff|).
 */
export function exactGroundState(observable, opts = {}) {
  const { terms, qubits: n } = normalizeObservable(observable);
  if (n > 14) throw new VariationalError(`exactGroundState is limited to 14 qubits (requested ${n}); beyond that there is no exact classical reference here.`);
  let method = opts.method || 'auto';
  if (method === 'auto') method = n <= 6 ? 'jacobi' : 'lanczos';
  if (method === 'jacobi' && n > 6) throw new VariationalError(`The dense Jacobi solver is limited to 6 qubits (requested ${n}); use method "lanczos".`);
  let energy, state, eigenvalues = null, iterations = null;
  if (method === 'jacobi') {
    const d = 1 << n;
    const eig = eigenHermitian(matrixOf(terms));
    energy = eig.values[0];
    eigenvalues = Array.from(eig.values);
    state = new Float64Array(2 * d);
    for (let r = 0; r < d; r++) { state[2 * r] = eig.vectors[2 * (r * d)]; state[2 * r + 1] = eig.vectors[2 * (r * d) + 1]; }
  } else if (method === 'lanczos') {
    const out = lanczosGround(terms, n, opts);
    energy = out.energy; state = out.state; iterations = out.iterations;
  } else throw new VariationalError(`Unknown eigen-solver "${method}" (use "auto", "jacobi" or "lanczos").`);
  const h = applyPauliSum(state, n, terms);
  let residual = 0, weight = 0;
  for (let i = 0; i < h.length; i++) { const r = h[i] - energy * state[i]; residual += r * r; }
  residual = Math.sqrt(residual);
  for (const c of Object.values(terms)) weight += Math.abs(c);
  return { energy, state, qubits: n, method, residual, converged: residual < 1e-7 * Math.max(1, weight), eigenvalues, iterations };
}

// ═════════════════════════════════════════════════════════════════════════════
// Hamiltonians
// ═════════════════════════════════════════════════════════════════════════════

const BOHR_IN_ANGSTROM = 0.529177210903;

/**
 * Bond lengths (Å) for which h2Hamiltonian has coefficients. Only ONE geometry is provided: the
 * coefficients below are the widely reproduced two-qubit H2 Hamiltonian at 0.735 Å. No table over
 * other bond lengths is shipped, because none could be reproduced here from a verifiable source.
 */
export const H2_BOND_LENGTHS = [0.735];

/**
 * Two-qubit electronic Hamiltonian of H2 at a bond length of 0.735 Å.
 *
 * Source: STO-3G basis, parity mapping with two-qubit reduction, as printed by the Qiskit Nature
 * ground-state tutorials (PySCF driver, `ParityMapper(num_particles=(1, 1))`):
 *   −1.052373245772859 II + 0.39793742484318045 IZ − 0.39793742484318045 ZI
 *   −0.01128010425623538 ZZ + 0.18093119978423156 XX
 * This is the ELECTRONIC energy operator; add the nuclear repulsion (h2Metadata) for the total energy.
 * Its lowest eigenvalue (≈ −1.85727503 Ha, computed, not stored) plus the repulsion 0.71996899 Ha
 * gives the familiar −1.13730604 Ha. The Hartree–Fock state is |01⟩ (qubit 0 set).
 *
 * @param {number} [bondLength=0.735] must be 0.735: other geometries throw (no invented tables).
 * @returns {Record<string, number>} Pauli sum on 2 qubits.
 */
export function h2Hamiltonian(bondLength = 0.735) {
  if (Math.abs(bondLength - 0.735) > 1e-9) {
    throw new VariationalError(`h2Hamiltonian only has coefficients for a bond length of 0.735 Å (requested ${bondLength} Å). No table for other geometries is shipped; compute the integrals with a chemistry package and pass the Pauli sum directly.`);
  }
  return { II: -1.052373245772859, IZ: 0.39793742484318045, ZI: -0.39793742484318045, ZZ: -0.01128010425623538, XX: 0.18093119978423156 };
}

/** Provenance and constants that go with h2Hamiltonian(bondLength). */
export function h2Metadata(bondLength = 0.735) {
  h2Hamiltonian(bondLength);
  return {
    bondLength, unit: 'angstrom', qubits: 2, basis: 'STO-3G', mapping: 'parity, two-qubit reduction',
    hartreeFock: '01', nuclearRepulsion: BOHR_IN_ANGSTROM / bondLength,
    source: 'Qiskit Nature ground-state tutorials (PySCF driver, STO-3G, ParityMapper with two-qubit reduction)',
  };
}

/**
 * Transverse-field Ising chain  H = −J Σ Z_i Z_{i+1} − h Σ X_i.
 * @param {number} n qubits (≥ 1)  @param {number} [J=1]  @param {number} [h=1]  @param {boolean} [periodic=false]
 * @returns {Record<string, number>}
 */
export function isingHamiltonian(n, J = 1, h = 1, periodic = false) {
  if (!Number.isInteger(n) || n < 1) throw new VariationalError('isingHamiltonian: n must be a positive integer.');
  const obs = {};
  const put = (key, c) => { obs[key] = (obs[key] || 0) + c; };
  for (const [a, b] of chainBonds(n, periodic)) put(pauliString(n, { [a]: 'Z', [b]: 'Z' }), -J);
  for (let q = 0; q < n; q++) put(pauliString(n, { [q]: 'X' }), -h);
  return obs;
}

/**
 * Heisenberg XXZ chain  H = J Σ (X_i X_{i+1} + Y_i Y_{i+1} + Δ Z_i Z_{i+1}) + field Σ Z_i.
 * @param {number} n qubits (≥ 2)  @param {number} [J=1]  @param {number} [delta=1]
 * @param {boolean} [periodic=false]  @param {number} [field=0]
 * @returns {Record<string, number>}
 */
export function heisenbergHamiltonian(n, J = 1, delta = 1, periodic = false, field = 0) {
  if (!Number.isInteger(n) || n < 2) throw new VariationalError('heisenbergHamiltonian: n must be an integer ≥ 2.');
  const obs = {};
  const put = (key, c) => { if (c !== 0) obs[key] = (obs[key] || 0) + c; };
  for (const [a, b] of chainBonds(n, periodic)) {
    put(pauliString(n, { [a]: 'X', [b]: 'X' }), J);
    put(pauliString(n, { [a]: 'Y', [b]: 'Y' }), J);
    put(pauliString(n, { [a]: 'Z', [b]: 'Z' }), J * delta);
  }
  for (let q = 0; q < n; q++) put(pauliString(n, { [q]: 'Z' }), field);
  return obs;
}

/** Nearest-neighbour bonds of a chain; the wrap-around bond is added only when it is a new bond (n ≥ 3). */
export function chainBonds(n, periodic = false) {
  const bonds = [];
  for (let q = 0; q + 1 < n; q++) bonds.push([q, q + 1]);
  if (periodic && n >= 3) bonds.push([n - 1, 0]);
  return bonds;
}

function normalizeGraph(edges, weights, n) {
  if (!Array.isArray(edges) || !edges.length) throw new VariationalError('MaxCut needs a non-empty edge list such as [[0, 1], [1, 2]].');
  let maxNode = -1;
  for (const e of edges) {
    if (!Array.isArray(e) || e.length < 2 || !Number.isInteger(e[0]) || !Number.isInteger(e[1]) || e[0] < 0 || e[1] < 0 || e[0] === e[1]) throw new VariationalError(`Bad edge ${JSON.stringify(e)}: expected [a, b] with distinct non-negative integers.`);
    maxNode = Math.max(maxNode, e[0], e[1]);
  }
  const nodes = n ?? maxNode + 1;
  if (nodes <= maxNode) throw new VariationalError(`Edge list uses node ${maxNode} but n = ${nodes}.`);
  const w = weights ? Array.from(weights) : edges.map(e => (e.length > 2 ? e[2] : 1));
  if (w.length !== edges.length || w.some(x => typeof x !== 'number' || !Number.isFinite(x))) throw new VariationalError('weights must be one finite number per edge.');
  return { edges: edges.map(e => [e[0], e[1]]), weights: w, n: nodes };
}

/**
 * MaxCut as a minimisation problem: H = Σ_(a,b) w/2 · (Z_a Z_b − 1), so that ⟨z|H|z⟩ = −cut(z).
 * @param {number[][]} edges  @param {number[]} [weights] (default 1 each)  @param {number} [n] nodes
 * @returns {Record<string, number>} Pauli sum including the identity offset.
 */
export function maxcutHamiltonian(edges, weights, n) {
  const g = normalizeGraph(edges, weights, n);
  const obs = {};
  const id = 'I'.repeat(g.n);
  obs[id] = 0;
  g.edges.forEach(([a, b], k) => {
    const key = pauliString(g.n, { [a]: 'Z', [b]: 'Z' });
    obs[key] = (obs[key] || 0) + g.weights[k] / 2;
    obs[id] -= g.weights[k] / 2;
  });
  return obs;
}

/** Weight of the cut defined by the bits of `assignment` (bit q = side of node q). */
export function cutValue(assignment, edges, weights) {
  let cut = 0;
  for (let k = 0; k < edges.length; k++) {
    const [a, b] = edges[k];
    if (((assignment >> a) ^ (assignment >> b)) & 1) cut += weights ? weights[k] : 1;
  }
  return cut;
}

/**
 * Exhaustive MaxCut (≤ 20 nodes).
 * @returns {{optimalCut: number, bitstrings: string[]}} all optimal assignments (qubit 0 rightmost).
 */
export function bruteForceMaxCut(edges, weights, n) {
  const g = normalizeGraph(edges, weights, n);
  if (g.n > 20) throw new VariationalError(`Brute-force MaxCut is limited to 20 nodes (requested ${g.n}).`);
  const N = 1 << g.n;
  let best = -Infinity, winners = [];
  for (let z = 0; z < N; z++) {
    const c = cutValue(z, g.edges, g.weights);
    if (c > best + 1e-12) { best = c; winners = [z]; } else if (Math.abs(c - best) <= 1e-12) winners.push(z);
  }
  return { optimalCut: best, bitstrings: winners.map(z => bitstring(z, g.n)) };
}

/**
 * QAOA ansatz for MaxCut with symbolic parameters γ[l], β[l]:
 *   |+⟩^n, then per layer  exp(−iγ C) with C = Σ w(1 − Z Z)/2  (as rzz(−γ·w)), then exp(−iβ Σ X) (as rx(2β)).
 * @returns {Circuit}
 */
export function qaoaCircuit(edges, weights, layers = 1, n) {
  const g = normalizeGraph(edges, weights, n);
  if (!Number.isInteger(layers) || layers < 1) throw new VariationalError('qaoaCircuit: layers must be an integer ≥ 1.');
  const c = new Circuit(g.n, 0, 'qaoa_maxcut');
  for (let q = 0; q < g.n; q++) c.add('h', q);
  for (let l = 0; l < layers; l++) {
    g.edges.forEach(([a, b], k) => c.add('rzz', [a, b], [g.weights[k] === 1 ? `-γ[${l}]` : `-(${g.weights[k]})*γ[${l}]`]));
    for (let q = 0; q < g.n; q++) c.add('rx', q, [`2*β[${l}]`]);
  }
  return c;
}

// ═════════════════════════════════════════════════════════════════════════════
// Parameters and primitives
// ═════════════════════════════════════════════════════════════════════════════

function naturalCompare(a, b) {
  const ma = /^(.*)\[(\d+)\]$/.exec(a), mb = /^(.*)\[(\d+)\]$/.exec(b);
  const ka = ma ? ma[1] : a, kb = mb ? mb[1] : b;
  if (ka !== kb) return ka < kb ? -1 : 1;
  if (ma && mb) return Number(ma[2]) - Number(mb[2]);
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Free parameters of a circuit in natural order (θ[2] before θ[10]). This is the order used
 * whenever parameter values are given or returned as an array.
 */
export function parameterNames(circuit) { return asCircuit(circuit).parameters().sort(naturalCompare); }

/** Turn an array (in parameterNames order) or a { name: value } map into a binding map. */
function bindingOf(circuit, values, names = parameterNames(circuit)) {
  if (values === undefined || values === null) values = {};
  if (Array.isArray(values) || values instanceof Float64Array) {
    if (values.length !== names.length) throw new VariationalError(`Expected ${names.length} parameter value(s) (${names.join(', ') || 'none'}), got ${values.length}.`);
    const map = {};
    names.forEach((name, i) => { map[name] = values[i]; });
    return map;
  }
  const missing = names.filter(name => !(name in values));
  if (missing.length) throw new VariationalError(`Missing value for parameter(s): ${missing.join(', ')}.`);
  return values;
}

function staticState(circuit, binding) {
  const bound = circuit.bind(binding);
  if (isDynamic(bound)) throw new VariationalError('Expectation values need a static circuit: this one has mid-circuit measurement, reset or feed-forward. Use sampler() with shots instead.');
  return evolve(bound).state;
}

/**
 * Estimate ⟨ψ(θ)| H |ψ(θ)⟩.
 * @param {Circuit|object} circuit static circuit (terminal measurements are ignored)
 * @param {Record<string, number>} observable Pauli sum
 * @param {number[]|Record<string, number>} [paramValues] array in parameterNames order, or a map
 * @param {{shots?: number, seed?: number}} [opts] without `shots` the value is exact; with `shots`
 *   every qubit-wise commuting group is sampled `shots` times after its basis rotation.
 * @returns {{value: number, stderr: number, variance: number, shots: number|null, exact: boolean,
 *   groups: {basis: string, value: number, stderr: number, terms: number}[]}}
 */
export function estimator(circuit, observable, paramValues, opts = {}) {
  const c = asCircuit(circuit);
  c.validate();
  const { terms, qubits: n } = normalizeObservable(observable);
  if (n !== c.qubits) throw new VariationalError(`Observable acts on ${n} qubits but the circuit has ${c.qubits}.`);
  const state = staticState(c, bindingOf(c, paramValues));
  const groups = groupCommuting(terms);
  if (opts.shots === undefined || opts.shots === null) {
    return {
      value: expectation(state, n, terms), stderr: 0, variance: 0, shots: null, exact: true,
      groups: groups.map(g => ({ basis: g.basis, value: g.terms.reduce((acc, t) => acc + t.coeff * expectation(state, n, { [t.pauli]: 1 }), 0), stderr: 0, terms: g.terms.length })),
    };
  }
  const shots = opts.shots;
  if (!Number.isInteger(shots) || shots < 1) throw new VariationalError('estimator: shots must be a positive integer (or omitted for the exact value).');
  const rand = rng(opts.seed ?? 1);
  const H = gateDef('h').u([]), SDG = gateDef('sdg').u([]);
  let value = 0, variance = 0;
  const report = [];
  for (const g of groups) {
    let constant = 0;
    const active = [];
    for (const t of g.terms) { const m = pauliMasks(t.pauli); if (m.support === 0) constant += t.coeff; else active.push({ coeff: t.coeff, mask: m.support }); }
    let mean = 0, groupVar = 0;
    if (active.length) {
      const st = Float64Array.from(state);
      for (let q = 0; q < n; q++) {
        const ch = g.basis[n - 1 - q];
        if (ch === 'Y') apply1(st, n, q, SDG);
        if (ch === 'X' || ch === 'Y') apply1(st, n, q, H);
      }
      const idx = sampleIndices(probabilities(st), shots, rand);
      let sum = 0, sumSq = 0;
      for (let s = 0; s < shots; s++) {
        let v = 0;
        for (const t of active) v += parity(idx[s] & t.mask) ? -t.coeff : t.coeff;
        sum += v; sumSq += v * v;
      }
      mean = sum / shots;
      groupVar = shots > 1 ? Math.max(0, (sumSq - shots * mean * mean) / (shots - 1)) / shots : 0;
    }
    value += mean + constant;
    variance += groupVar;
    report.push({ basis: g.basis, value: mean + constant, stderr: Math.sqrt(groupVar), terms: g.terms.length });
  }
  return { value, stderr: Math.sqrt(variance), variance, shots, exact: false, groups: report };
}

/**
 * Sample (or compute exactly) the output distribution of a circuit.
 * Keys are classical-register strings when the circuit measures, otherwise qubit bit strings
 * (bit 0 rightmost in both cases).
 * @param {{shots?: number, seed?: number}} [opts] without `shots` the exact distribution is returned
 *   (static circuits only).
 * @returns {{quasi: Record<string, number>, counts: Record<string, number>|null, shots: number|null,
 *   exact: boolean, bits: number, measured: boolean}}
 */
export function sampler(circuit, paramValues, opts = {}) {
  const c = asCircuit(circuit);
  c.validate();
  const bound = c.bind(bindingOf(c, paramValues));
  const dynamic = isDynamic(bound);
  const measured = bound.ops.some(op => gateDef(op.gate).kind === 'measure');
  const bits = measured ? bound.clbits : bound.qubits;
  const quasi = {};
  if (opts.shots === undefined || opts.shots === null) {
    if (dynamic) throw new VariationalError('sampler: the exact distribution of a dynamic circuit is not available; pass { shots } to sample trajectories.');
    const ev = evolve(bound);
    const probs = probabilities(ev.state);
    const acc = new Map();
    for (let i = 0; i < probs.length; i++) {
      if (probs[i] < 1e-15) continue;
      let key = i;
      if (measured) { key = 0; for (const [q, b] of ev.measureMap) if (i & (1 << q)) key |= 1 << b; else key &= ~(1 << b); }
      acc.set(key, (acc.get(key) || 0) + probs[i]);
    }
    for (const [key, p] of [...acc].sort((a, b) => a[0] - b[0])) quasi[bitstring(key >>> 0, bits)] = p;
    return { quasi, counts: null, shots: null, exact: true, bits, measured };
  }
  const shots = opts.shots;
  if (!Number.isInteger(shots) || shots < 1) throw new VariationalError('sampler: shots must be a positive integer (or omitted for the exact distribution).');
  let counts = {};
  if (measured) counts = run(bound, { shots, seed: opts.seed ?? 1 }).counts;
  else {
    const idx = sampleIndices(probabilities(evolve(bound).state), shots, rng(opts.seed ?? 1));
    for (let s = 0; s < shots; s++) { const key = bitstring(idx[s], bits); counts[key] = (counts[key] || 0) + 1; }
  }
  for (const [key, k] of Object.entries(counts)) quasi[key] = k / shots;
  return { quasi, counts, shots, exact: false, bits, measured };
}

// ═════════════════════════════════════════════════════════════════════════════
// Gradients
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Shift-rule class of every parameter slot of a gate:
 *   'rot'   generator eigenvalues ±1/2          → two-term rule, shifts ±π/2
 *   'phase' generator eigenvalues {0, 1}        → two-term rule, shifts ±π/2
 *   'crot'  generator eigenvalues {0, ±1/2}     → four-term rule, shifts ±π/2 and ±3π/2
 *   null    no shift rule implemented.
 */
const SHIFT_CLASS = {
  rx: ['rot'], ry: ['rot'], rz: ['rot'], rxx: ['rot'], ryy: ['rot'], rzz: ['rot'], rzx: ['rot'],
  p: ['phase'], u: ['rot', 'phase', 'phase'], u2: ['phase', 'phase'], r: ['rot', null],
  crx: ['crot'], cry: ['crot'], crz: ['crot'], cp: ['phase'], mcp: ['phase'], cu: ['crot', 'phase', 'phase'],
};
const FOUR_TERM_A = (Math.SQRT2 + 1) / (4 * Math.SQRT2);
const FOUR_TERM_B = (Math.SQRT2 - 1) / (4 * Math.SQRT2);

/** Affine form of a parameter expression: value = constant + Σ coeff[s]·s. Throws when it is not affine. */
function affineForm(param) {
  if (typeof param === 'number') return { constant: param, coeffs: {} };
  const fail = () => { throw new VariationalError(`Parameter expression "${param}" is not affine in its symbols; the parameter-shift rule needs expressions like "2*a + b/3 - 0.1". Use finiteDifferenceGradient for this circuit.`); };
  const isConst = (f) => Object.keys(f.coeffs).length === 0;
  const walk = (ast) => {
    switch (ast.k) {
      case 'num': return { constant: ast.v, coeffs: {} };
      case 'sym': return freeSymbols(ast.n).size ? { constant: 0, coeffs: { [ast.n]: 1 } } : { constant: evalAst(ast), coeffs: {} };
      case 'un': { const f = walk(ast.a); return scaleForm(f, -1); }
      case 'bin': {
        const a = walk(ast.a), b = walk(ast.b);
        if (ast.op === '+' || ast.op === '-') {
          const out = { constant: a.constant + (ast.op === '+' ? b.constant : -b.constant), coeffs: { ...a.coeffs } };
          for (const [s, k] of Object.entries(b.coeffs)) out.coeffs[s] = (out.coeffs[s] || 0) + (ast.op === '+' ? k : -k);
          return out;
        }
        if (ast.op === '*') { if (isConst(a)) return scaleForm(b, a.constant); if (isConst(b)) return scaleForm(a, b.constant); return fail(); }
        if (ast.op === '/') { if (isConst(b)) return scaleForm(a, 1 / b.constant); return fail(); }
        if (isConst(a) && isConst(b)) return { constant: Math.pow(a.constant, b.constant), coeffs: {} };
        return fail();
      }
      case 'call': {
        if (ast.args.every(arg => isConst(walk(arg)))) return { constant: evalAst(ast), coeffs: {} };
        return fail();
      }
      default: return fail();
    }
  };
  return walk(parseExpr(param));
}
function scaleForm(f, k) {
  const coeffs = {};
  for (const [s, c] of Object.entries(f.coeffs)) coeffs[s] = c * k;
  return { constant: f.constant * k, coeffs };
}

/**
 * Exact gradient of ⟨H⟩ by the parameter-shift rule.
 *
 * Supported parameter slots: rx ry rz rxx ryy rzz rzx p u u2 r(θ only) cp mcp (two-term rule) and
 * crx cry crz cu(θ) or any of the rotations with extra `controls` (four-term rule). A symbol may
 * appear in several gates and inside affine expressions (chain rule). Anything else throws a
 * VariationalError that names the gate or expression.
 *
 * @param {Circuit|object} circuit  @param {Record<string, number>} observable
 * @param {number[]|Record<string, number>} values array in parameterNames order, or a map
 * @param {{shots?: number, seed?: number}} [opts] with `shots` every shifted evaluation is sampled
 * @returns {{names: string[], gradient: number[], evaluations: number}}
 */
export function parameterShiftGradient(circuit, observable, values, opts = {}) {
  const c = asCircuit(circuit);
  c.validate();
  const { terms, qubits: n } = normalizeObservable(observable);
  if (n !== c.qubits) throw new VariationalError(`Observable acts on ${n} qubits but the circuit has ${c.qubits}.`);
  const names = parameterNames(c);
  const binding = bindingOf(c, values, names);
  const flat = c.expand();
  const bound = flat.bind(binding);
  if (isDynamic(bound)) throw new VariationalError('parameterShiftGradient needs a static circuit (no mid-circuit measurement, reset or feed-forward).');
  let evaluations = 0;
  const seed = opts.seed ?? 1;
  const evaluate = (circ) => {
    evaluations++;
    if (opts.shots === undefined || opts.shots === null) return expectation(evolve(circ).state, n, terms);
    return estimator(circ, terms, {}, { shots: opts.shots, seed: seed + 7919 * evaluations }).value;
  };
  const shifted = (opIndex, slot, delta) => {
    const copy = bound.clone();
    copy.ops[opIndex].params[slot] += delta;
    return evaluate(copy);
  };
  const index = new Map(names.map((name, i) => [name, i]));
  const gradient = new Array(names.length).fill(0);
  flat.ops.forEach((op, opIndex) => {
    (op.params || []).forEach((param, slot) => {
      if (typeof param === 'number' || freeSymbols(param).size === 0) return;
      const def = gateDef(op.gate);
      const classes = SHIFT_CLASS[def.id];
      let kind = classes ? classes[slot] : null;
      if (!kind) throw new VariationalError(`No parameter-shift rule for parameter "${def.params[slot] || slot}" of gate "${def.id}". Use finiteDifferenceGradient for this circuit.`);
      if (op.cond) throw new VariationalError('parameterShiftGradient does not support classically conditioned gates.');
      if (kind === 'rot' && op.controls && op.controls.length) kind = 'crot';
      const form = affineForm(param);
      let slope;
      if (kind === 'crot') {
        slope = FOUR_TERM_A * (shifted(opIndex, slot, Math.PI / 2) - shifted(opIndex, slot, -Math.PI / 2))
              - FOUR_TERM_B * (shifted(opIndex, slot, 3 * Math.PI / 2) - shifted(opIndex, slot, -3 * Math.PI / 2));
      } else {
        slope = 0.5 * (shifted(opIndex, slot, Math.PI / 2) - shifted(opIndex, slot, -Math.PI / 2));
      }
      for (const [symbol, k] of Object.entries(form.coeffs)) if (index.has(symbol)) gradient[index.get(symbol)] += k * slope;
    });
  });
  return { names, gradient, evaluations };
}

/**
 * Central finite-difference gradient of ⟨H⟩ (exact expectation values), as a cross-check.
 * @param {{eps?: number}} [opts] step (default 1e-5)
 * @returns {{names: string[], gradient: number[], evaluations: number}}
 */
export function finiteDifferenceGradient(circuit, observable, values, opts = {}) {
  const c = asCircuit(circuit);
  c.validate();
  const { terms, qubits: n } = normalizeObservable(observable);
  if (n !== c.qubits) throw new VariationalError(`Observable acts on ${n} qubits but the circuit has ${c.qubits}.`);
  const names = parameterNames(c);
  const binding = { ...bindingOf(c, values, names) };
  const eps = opts.eps ?? 1e-5;
  const gradient = names.map((name) => {
    const x = binding[name];
    binding[name] = x + eps;
    const plus = expectation(staticState(c, binding), n, terms);
    binding[name] = x - eps;
    const minus = expectation(staticState(c, binding), n, terms);
    binding[name] = x;
    return (plus - minus) / (2 * eps);
  });
  return { names, gradient, evaluations: 2 * names.length };
}

// ═════════════════════════════════════════════════════════════════════════════
// Optimisers:  minimize(fn, x0, opts) → { x, fun, nfev, nit, converged, history, message }
// ═════════════════════════════════════════════════════════════════════════════

function numericGradient(fn, x, eps = 1e-6) {
  const g = new Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const xp = x.slice(), xm = x.slice();
    xp[i] += eps; xm[i] -= eps;
    g[i] = (fn(xp) - fn(xm)) / (2 * eps);
  }
  return g;
}
const infNorm = (v) => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);

/** Shared bookkeeping: counts evaluations, records history, forwards the callback. */
function tracker(fn, opts) {
  const state = { nfev: 0, ngev: 0, history: [], notes: [] };
  state.f = (x) => { state.nfev++; const v = fn(x); if (typeof v !== 'number' || Number.isNaN(v)) throw new VariationalError('Objective function returned a non-numeric value.'); return v; };
  if (typeof opts.grad === 'function') state.g = (x) => { state.ngev++; return Array.from(opts.grad(x)); };
  else {
    state.g = (x) => { state.ngev++; return numericGradient(state.f, x); };
    state.notes.push('no gradient function supplied: using central finite differences of the objective');
  }
  state.record = (iter, fun, x, extra) => {
    const entry = { iter, fun, x: x.slice(), ...extra };
    state.history.push(entry);
    if (opts.callback) opts.callback(entry);
  };
  return state;
}

/**
 * Nelder–Mead simplex search (derivative-free).
 * @param {(x: number[]) => number} fn  @param {number[]} x0
 * @param {{maxIter?: number, tol?: number, xtol?: number, initialStep?: number, callback?: Function}} [opts]
 *   converged when the simplex's function spread ≤ tol (1e-8) and its size ≤ xtol (√tol).
 */
export function nelderMead(fn, x0, opts = {}) {
  const n = x0.length;
  const t = tracker(fn, { ...opts, grad: () => [] });
  t.notes.length = 0;
  if (n === 0) { const fun = t.f([]); t.record(0, fun, []); return { x: [], fun, nfev: t.nfev, nit: 0, converged: true, history: t.history, message: 'no parameters' }; }
  const maxIter = opts.maxIter ?? 200 * n;
  const tol = opts.tol ?? 1e-8;
  const xtol = opts.xtol ?? Math.sqrt(tol);
  const step = opts.initialStep ?? 0.25;
  const reflectK = 1, expandK = n > 1 ? 1 + 2 / n : 2, contractK = n > 1 ? 0.75 - 1 / (2 * n) : 0.5, shrinkK = n > 1 ? 1 - 1 / n : 0.5;
  let simplex = [{ x: Array.from(x0) }];
  for (let i = 0; i < n; i++) { const x = Array.from(x0); x[i] += step; simplex.push({ x }); }
  for (const v of simplex) v.f = t.f(v.x);
  let nit = 0, converged = false;
  for (;;) {
    simplex.sort((a, b) => a.f - b.f);
    t.record(nit, simplex[0].f, simplex[0].x);
    let size = 0;
    for (let i = 1; i <= n; i++) for (let k = 0; k < n; k++) size = Math.max(size, Math.abs(simplex[i].x[k] - simplex[0].x[k]));
    if (Math.abs(simplex[n].f - simplex[0].f) <= tol && size <= xtol) { converged = true; break; }
    if (nit >= maxIter) break;
    nit++;
    const centroid = new Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) centroid[k] += simplex[i].x[k] / n;
    const worst = simplex[n];
    const along = (k) => centroid.map((cv, i) => cv + k * (worst.x[i] - cv));
    const xr = along(-reflectK), fr = t.f(xr);
    if (fr < simplex[0].f) {
      const xe = along(-reflectK * expandK), fe = t.f(xe);
      simplex[n] = fe < fr ? { x: xe, f: fe } : { x: xr, f: fr };
    } else if (fr < simplex[n - 1].f) {
      simplex[n] = { x: xr, f: fr };
    } else {
      const outside = fr < worst.f;
      const xc = along(outside ? -reflectK * contractK : contractK), fc = t.f(xc);
      if (fc < (outside ? fr : worst.f)) simplex[n] = { x: xc, f: fc };
      else {
        const best = simplex[0];
        simplex = simplex.map((v, i) => (i === 0 ? v : { x: v.x.map((xv, k) => best.x[k] + shrinkK * (xv - best.x[k])) }));
        for (let i = 1; i <= n; i++) simplex[i].f = t.f(simplex[i].x);
      }
    }
  }
  return { x: simplex[0].x.slice(), fun: simplex[0].f, nfev: t.nfev, nit, converged, history: t.history, message: converged ? 'simplex converged' : 'maximum number of iterations reached' };
}

/**
 * SPSA (simultaneous-perturbation stochastic approximation): two evaluations per iteration
 * whatever the dimension; meant for noisy objectives. Deterministic for a given `seed`.
 * @param {{maxIter?: number, tol?: number, seed?: number, a?: number, c?: number, A?: number,
 *   alpha?: number, gamma?: number, callback?: Function}} [opts]
 *   History entries carry fun = (f₊ + f₋)/2 (an estimate, flagged `estimate: true`); the returned
 *   `fun` is evaluated at the final point. `converged` is true only when the last 10 estimates
 *   vary by less than `tol` (default: never, SPSA normally runs its full budget).
 */
export function spsa(fn, x0, opts = {}) {
  const n = x0.length;
  const t = tracker(fn, { ...opts, grad: () => [] });
  t.notes.length = 0;
  const maxIter = opts.maxIter ?? 200;
  const a0 = opts.a ?? 0.2, c0 = opts.c ?? 0.1, A = opts.A ?? 0.1 * maxIter;
  const alpha = opts.alpha ?? 0.602, gamma = opts.gamma ?? 0.101;
  const rand = rng(opts.seed ?? 1);
  let x = Array.from(x0);
  let nit = 0, converged = false;
  const recent = [];
  for (let k = 0; k < maxIter && n > 0; k++) {
    const ak = a0 / Math.pow(k + 1 + A, alpha), ck = c0 / Math.pow(k + 1, gamma);
    const delta = Array.from({ length: n }, () => (rand() < 0.5 ? -1 : 1));
    const fp = t.f(x.map((v, i) => v + ck * delta[i])), fm = t.f(x.map((v, i) => v - ck * delta[i]));
    const slope = (fp - fm) / (2 * ck);
    x = x.map((v, i) => v - ak * slope / delta[i]);
    nit = k + 1;
    const estimate = 0.5 * (fp + fm);
    t.record(nit, estimate, x, { estimate: true });
    recent.push(estimate);
    if (recent.length > 10) recent.shift();
    if (opts.tol !== undefined && recent.length === 10 && Math.max(...recent) - Math.min(...recent) < opts.tol) { converged = true; break; }
  }
  const fun = t.f(x);
  return { x, fun, nfev: t.nfev, nit, converged, history: t.history, message: converged ? 'estimates stopped changing' : 'iteration budget used (SPSA has no convergence certificate)' };
}

/**
 * Plain gradient descent.
 * @param {{grad?: (x: number[]) => number[], learningRate?: number, maxIter?: number, tol?: number, callback?: Function}} [opts]
 *   converged when ‖∇f‖∞ ≤ tol (default 1e-6). Without `grad`, central finite differences are used (noted in `notes`).
 */
export function gradientDescent(fn, x0, opts = {}) {
  const t = tracker(fn, opts);
  const maxIter = opts.maxIter ?? 500, tol = opts.tol ?? 1e-6, lr = opts.learningRate ?? 0.1;
  let x = Array.from(x0), fun = t.f(x), nit = 0, converged = false;
  t.record(0, fun, x);
  for (;;) {
    const g = t.g(x);
    if (infNorm(g) <= tol) { converged = true; break; }
    if (nit >= maxIter) break;
    x = x.map((v, i) => v - lr * g[i]);
    fun = t.f(x);
    nit++;
    t.record(nit, fun, x);
  }
  return { x, fun, nfev: t.nfev, ngev: t.ngev, nit, converged, history: t.history, notes: t.notes, message: converged ? 'gradient below tolerance' : 'maximum number of iterations reached' };
}

/**
 * Adam.
 * @param {{grad?: Function, learningRate?: number, beta1?: number, beta2?: number, maxIter?: number, tol?: number, callback?: Function}} [opts]
 *   converged when ‖∇f‖∞ ≤ tol (default 1e-6).
 */
export function adam(fn, x0, opts = {}) {
  const t = tracker(fn, opts);
  const maxIter = opts.maxIter ?? 500, tol = opts.tol ?? 1e-6, lr = opts.learningRate ?? 0.05;
  const b1 = opts.beta1 ?? 0.9, b2 = opts.beta2 ?? 0.999;
  let x = Array.from(x0), fun = t.f(x), nit = 0, converged = false;
  const m = new Array(x.length).fill(0), v = new Array(x.length).fill(0);
  let best = { x: x.slice(), fun };
  t.record(0, fun, x);
  for (;;) {
    const g = t.g(x);
    if (infNorm(g) <= tol) { converged = true; break; }
    if (nit >= maxIter) break;
    nit++;
    x = x.map((xv, i) => {
      m[i] = b1 * m[i] + (1 - b1) * g[i];
      v[i] = b2 * v[i] + (1 - b2) * g[i] * g[i];
      return xv - lr * (m[i] / (1 - Math.pow(b1, nit))) / (Math.sqrt(v[i] / (1 - Math.pow(b2, nit))) + 1e-8);
    });
    fun = t.f(x);
    if (fun < best.fun) best = { x: x.slice(), fun };
    t.record(nit, fun, x);
  }
  if (!converged && best.fun < fun) { x = best.x; fun = best.fun; }
  return { x, fun, nfev: t.nfev, ngev: t.ngev, nit, converged, history: t.history, notes: t.notes, message: converged ? 'gradient below tolerance' : 'maximum number of iterations reached (best point returned)' };
}

/**
 * L-BFGS with a backtracking Armijo line search.
 * @param {{grad?: Function, memory?: number, maxIter?: number, tol?: number, callback?: Function}} [opts]
 *   converged when ‖∇f‖∞ ≤ tol (default 1e-8).
 */
export function lbfgs(fn, x0, opts = {}) {
  const t = tracker(fn, opts);
  const maxIter = opts.maxIter ?? 200, tol = opts.tol ?? 1e-8, memory = opts.memory ?? 8;
  let x = Array.from(x0), fun = t.f(x), g = t.g(x), nit = 0, converged = false, message = 'maximum number of iterations reached';
  const pairs = [];
  t.record(0, fun, x);
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  for (;;) {
    if (infNorm(g) <= tol) { converged = true; message = 'gradient below tolerance'; break; }
    if (nit >= maxIter) break;
    // two-loop recursion
    let dir = g.map(v => -v);
    const alphas = [];
    for (let i = pairs.length - 1; i >= 0; i--) { const { s, y, rho } = pairs[i]; const a = rho * dot(s, dir); alphas[i] = a; dir = dir.map((v, k) => v - a * y[k]); }
    if (pairs.length) { const { s, y } = pairs[pairs.length - 1]; const k0 = dot(s, y) / dot(y, y); dir = dir.map(v => v * k0); }
    else { const k0 = 1 / Math.max(1, infNorm(g)); dir = dir.map(v => v * k0); }
    for (let i = 0; i < pairs.length; i++) { const { s, y, rho } = pairs[i]; const b = rho * dot(y, dir); dir = dir.map((v, k) => v + (alphas[i] - b) * s[k]); }
    let slope = dot(g, dir);
    if (!(slope < 0)) { dir = g.map(v => -v); slope = -dot(g, g); pairs.length = 0; }
    let stepLen = 1, xn = null, fn2 = 0, found = false;
    for (let ls = 0; ls < 40; ls++) {
      xn = x.map((v, i) => v + stepLen * dir[i]);
      fn2 = t.f(xn);
      if (fn2 <= fun + 1e-4 * stepLen * slope) { found = true; break; }
      stepLen *= 0.5;
    }
    if (!found) { message = 'line search could not decrease the objective (at numerical precision)'; converged = infNorm(g) <= Math.sqrt(tol); break; }
    const gn = t.g(xn);
    const s = xn.map((v, i) => v - x[i]), y = gn.map((v, i) => v - g[i]);
    const sy = dot(s, y);
    if (sy > 1e-14) { pairs.push({ s, y, rho: 1 / sy }); if (pairs.length > memory) pairs.shift(); }
    x = xn; fun = fn2; g = gn;
    nit++;
    t.record(nit, fun, x);
  }
  return { x, fun, nfev: t.nfev, ngev: t.ngev, nit, converged, history: t.history, notes: t.notes, message };
}

/** Optimisers by name; every entry has the signature (fn, x0, opts) → result. */
export const OPTIMIZERS = { 'nelder-mead': nelderMead, spsa, adam, 'gradient-descent': gradientDescent, 'l-bfgs': lbfgs };
const GRADIENT_BASED = new Set(['adam', 'gradient-descent', 'l-bfgs']);

/**
 * Minimise a function with a named method.
 * @param {(x: number[]) => number} fn  @param {number[]} x0
 * @param {{method?: 'nelder-mead'|'spsa'|'adam'|'gradient-descent'|'l-bfgs', grad?: Function,
 *   maxIter?: number, tol?: number, seed?: number, callback?: (entry: {iter, fun, x}) => void}} [opts]
 *   default method: 'l-bfgs' when `grad` is given, otherwise 'nelder-mead'.
 * @returns {{x: number[], fun: number, nfev: number, nit: number, converged: boolean,
 *   history: {iter: number, fun: number, x: number[]}[], message: string, method: string}}
 */
export function minimize(fn, x0, opts = {}) {
  const method = opts.method || (typeof opts.grad === 'function' ? 'l-bfgs' : 'nelder-mead');
  const impl = OPTIMIZERS[method];
  if (!impl) throw new VariationalError(`Unknown optimiser "${method}". Available: ${Object.keys(OPTIMIZERS).join(', ')}.`);
  return { ...impl(fn, Array.from(x0), opts), method };
}

function resolveOptimizer(optimizer) {
  if (typeof optimizer === 'function') return { name: optimizer.name || 'custom', impl: optimizer, gradientBased: true };
  const impl = OPTIMIZERS[optimizer];
  if (!impl) throw new VariationalError(`Unknown optimiser "${optimizer}". Available: ${Object.keys(OPTIMIZERS).join(', ')}.`);
  return { name: optimizer, impl, gradientBased: GRADIENT_BASED.has(optimizer) };
}

// ═════════════════════════════════════════════════════════════════════════════
// Drivers
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Variational quantum eigensolver.
 *
 * @param {object} cfg
 * @param {Circuit|object} cfg.ansatz parameterised circuit
 * @param {Record<string, number>} cfg.observable Hamiltonian as a Pauli sum
 * @param {string|Function} [cfg.optimizer='l-bfgs'] name from OPTIMIZERS or a function (fn, x0, opts)
 * @param {number[]|Record<string, number>} [cfg.initial] start point (default: seeded uniform in [−0.5, 0.5])
 * @param {number} [cfg.shots] sample the energy (and shifted energies) with this many shots per group; omit for exact
 * @param {number} [cfg.seed=1]  @param {number} [cfg.maxIter]  @param {number} [cfg.tol]
 * @param {number} [cfg.tolerance=1e-3] |energy − exact| below which the run counts as converged
 * @param {number} [cfg.restarts=1] independent seeded starts; the best run is reported
 * @param {(entry: {iter, energy, x}) => void} [cfg.callback]
 * @returns {{energy: number, parameters: Record<string, number>, x: number[], names: string[],
 *   history: {iter: number, energy: number, x: number[]}[], nfev: number, nit: number,
 *   exactEnergy: number|null, error: number|null, converged: boolean|null, optimizerConverged: boolean,
 *   sampledEnergy: number|null, stderr: number|null, optimizer: string, shots: number|null, notes: string[]}}
 *   `energy` is the exact expectation value at the final parameters (this is a simulator);
 *   with `shots`, `sampledEnergy` ± `stderr` is what the sampled estimator reports there.
 *   `converged` is true/false only when the exact ground energy is known (≤ 12 qubits);
 *   otherwise it is null and `notes` explains why.
 */
export function vqe(cfg) {
  const { ansatz, observable, optimizer = 'l-bfgs', shots, seed = 1, callback, tolerance = 1e-3, restarts = 1 } = cfg;
  const circuit = asCircuit(ansatz);
  circuit.validate();
  const { terms, qubits: n } = normalizeObservable(observable);
  if (n !== circuit.qubits) throw new VariationalError(`Observable acts on ${n} qubits but the ansatz has ${circuit.qubits}.`);
  const names = parameterNames(circuit);
  const notes = [];
  const opt = resolveOptimizer(optimizer);
  const sampled = shots !== undefined && shots !== null;
  let evalCount = 0;
  const exactEnergyAt = (x) => estimator(circuit, terms, x).value;
  const energy = (x) => { evalCount++; return sampled ? estimator(circuit, terms, x, { shots, seed: seed + 104729 * evalCount }).value : exactEnergyAt(x); };
  let shiftRuleOk = true;
  const grad = (x) => {
    if (shiftRuleOk) {
      try { return parameterShiftGradient(circuit, terms, x, sampled ? { shots, seed: seed + 15485863 * (++evalCount) } : {}).gradient; }
      catch (e) {
        if (!(e instanceof VariationalError) || sampled) throw e;
        shiftRuleOk = false;
        notes.push(`parameter-shift rule not applicable (${e.message}); using finite differences`);
      }
    }
    return finiteDifferenceGradient(circuit, terms, x).gradient;
  };
  const rand = rng(seed);
  const startPoints = [];
  if (cfg.initial !== undefined && cfg.initial !== null) {
    const map = bindingOf(circuit, cfg.initial, names);
    startPoints.push(names.map(name => Number(map[name])));
  }
  while (startPoints.length < Math.max(1, restarts)) startPoints.push(names.map(() => rand() - 0.5));
  let best = null;
  startPoints.forEach((x0, runIndex) => {
    const history = [];
    const res = opt.impl(energy, x0, {
      maxIter: cfg.maxIter, tol: cfg.tol, seed: seed + runIndex, grad: opt.gradientBased ? grad : undefined,
      callback: (entry) => { const item = { iter: entry.iter, energy: entry.fun, x: entry.x }; history.push(item); if (callback) callback({ ...item, run: runIndex }); },
    });
    const finalEnergy = exactEnergyAt(res.x);
    if (!best || finalEnergy < best.energy) best = { res, history, energy: finalEnergy };
  });
  const { res, history } = best;
  for (const note of res.notes || []) notes.push(note);
  let exactEnergy = null, error = null, converged = null;
  if (n <= 12) {
    const ref = exactGroundState(terms);
    if (ref.converged) {
      exactEnergy = ref.energy; error = best.energy - ref.energy; converged = Math.abs(error) < tolerance;
    } else notes.push(`exact reference did not converge (residual ${ref.residual.toExponential(2)}); convergence cannot be certified`);
  } else notes.push(`no exact reference for ${n} qubits (limit 12): convergence to the ground state cannot be certified`);
  let sampledEnergy = null, stderr = null;
  if (sampled) { const est = estimator(circuit, terms, res.x, { shots, seed: seed + 999331 }); sampledEnergy = est.value; stderr = est.stderr; }
  const parameters = {};
  names.forEach((name, i) => { parameters[name] = res.x[i]; });
  return {
    energy: best.energy, parameters, x: res.x.slice(), names, history, nfev: evalCount, nit: res.nit,
    exactEnergy, error, converged, optimizerConverged: !!res.converged, sampledEnergy, stderr,
    optimizer: opt.name, shots: sampled ? shots : null, notes,
  };
}

/**
 * QAOA for MaxCut.
 *
 * @param {object} cfg
 * @param {number[][]} cfg.edges [[a, b], …]  @param {number[]} [cfg.weights]  @param {number} [cfg.n]
 * @param {number} [cfg.layers=1]  @param {string|Function} [cfg.optimizer='nelder-mead']
 * @param {number} [cfg.seed=1]  @param {number} [cfg.maxIter]  @param {number} [cfg.tol]
 * @param {number} [cfg.restarts=3] seeded random starts (γ ∈ (0, π), β ∈ (0, π/2)); best one is kept
 * @param {number[]} [cfg.initial] start point in `names` order (β[0..p−1], then γ[0..p−1])
 * @param {number} [cfg.shots=1024] samples drawn from the final state to pick `bestBitstring`
 * @param {(entry: {iter, expectedCut, x}) => void} [cfg.callback]
 * @returns {{bestCut: number, bestBitstring: string, expectedCut: number, optimalCut: number|null,
 *   optimalBitstrings: string[]|null, approximationRatio: number|null, probabilityOfOptimal: number|null,
 *   parameters: Record<string, number>, gamma: number[], beta: number[], x: number[], names: string[],
 *   history: {iter: number, expectedCut: number, x: number[]}[], distribution: Record<string, number>,
 *   counts: Record<string, number>, nfev: number, optimizerConverged: boolean, optimizer: string, notes: string[]}}
 *   `expectedCut` is the exact ⟨C⟩ of the final state; `bestBitstring` is the best cut among the
 *   sampled shots; `optimalCut` comes from brute force (≤ 20 nodes, otherwise null with a note);
 *   `distribution` holds the exact probabilities (the 256 most likely outcomes when there are more).
 */
export function qaoa(cfg) {
  const { layers = 1, optimizer = 'nelder-mead', seed = 1, restarts = 3, shots = 1024, callback } = cfg;
  const g = normalizeGraph(cfg.edges, cfg.weights, cfg.n);
  if (g.n > 20) throw new VariationalError(`qaoa() simulates the ansatz with a dense state vector and is limited to 20 nodes here (requested ${g.n}).`);
  const circuit = qaoaCircuit(g.edges, g.weights, layers, g.n);
  const names = parameterNames(circuit);
  const N = 1 << g.n;
  const cuts = new Float64Array(N);
  for (let z = 0; z < N; z++) cuts[z] = cutValue(z, g.edges, g.weights);
  const notes = [];
  const opt = resolveOptimizer(optimizer);
  const hamiltonian = maxcutHamiltonian(g.edges, g.weights, g.n);
  let nfev = 0;
  const probsAt = (x) => probabilities(staticState(circuit, bindingOf(circuit, x, names)));
  const objective = (x) => { nfev++; const p = probsAt(x); let e = 0; for (let z = 0; z < N; z++) e += p[z] * cuts[z]; return -e; };
  const grad = (x) => parameterShiftGradient(circuit, hamiltonian, x).gradient;
  const rand = rng(seed);
  const starts = [];
  if (cfg.initial) { if (cfg.initial.length !== names.length) throw new VariationalError(`qaoa: initial must have ${names.length} values (${names.join(', ')}).`); starts.push(Array.from(cfg.initial)); }
  while (starts.length < Math.max(1, restarts)) starts.push(names.map(name => (name.startsWith('γ') ? rand() * Math.PI : rand() * Math.PI / 2)));
  let best = null;
  starts.forEach((x0, runIndex) => {
    const history = [];
    const res = opt.impl(objective, x0, {
      maxIter: cfg.maxIter, tol: cfg.tol, seed: seed + runIndex, grad: opt.gradientBased ? grad : undefined,
      callback: (entry) => { const item = { iter: entry.iter, expectedCut: -entry.fun, x: entry.x }; history.push(item); if (callback) callback({ ...item, run: runIndex }); },
    });
    const value = objective(res.x);
    if (!best || value < best.value) best = { res, history, value };
  });
  const x = best.res.x.slice();
  const probs = probsAt(x);
  const expectedCut = -best.value;
  const idx = sampleIndices(probs, shots, rng(seed + 31337));
  const counts = {};
  let bestCut = -Infinity, bestIndex = 0;
  for (let s = 0; s < shots; s++) {
    const z = idx[s];
    const key = bitstring(z, g.n);
    counts[key] = (counts[key] || 0) + 1;
    if (cuts[z] > bestCut) { bestCut = cuts[z]; bestIndex = z; }
  }
  let optimalCut = null, optimalBitstrings = null, approximationRatio = null, probabilityOfOptimal = null;
  let maxCut = -Infinity;
  for (let z = 0; z < N; z++) maxCut = Math.max(maxCut, cuts[z]);
  optimalCut = maxCut;
  optimalBitstrings = [];
  probabilityOfOptimal = 0;
  for (let z = 0; z < N; z++) if (Math.abs(cuts[z] - maxCut) <= 1e-12) { optimalBitstrings.push(bitstring(z, g.n)); probabilityOfOptimal += probs[z]; }
  approximationRatio = optimalCut > 0 ? expectedCut / optimalCut : null;
  if (!(optimalCut > 0)) notes.push('optimal cut is not positive: approximation ratio undefined');
  const ranked = Array.from({ length: N }, (_, z) => z).filter(z => probs[z] > 1e-12).sort((a, b) => probs[b] - probs[a]);
  if (ranked.length > 256) notes.push(`distribution truncated to the 256 most likely of ${ranked.length} outcomes`);
  const distribution = {};
  for (const z of ranked.slice(0, 256)) distribution[bitstring(z, g.n)] = probs[z];
  const parameters = {}, gamma = [], beta = [];
  names.forEach((name, i) => { parameters[name] = x[i]; });
  for (let l = 0; l < layers; l++) { gamma.push(parameters[`γ[${l}]`]); beta.push(parameters[`β[${l}]`]); }
  for (const note of best.res.notes || []) notes.push(note);
  return {
    bestCut, bestBitstring: bitstring(bestIndex, g.n), expectedCut, optimalCut, optimalBitstrings, approximationRatio, probabilityOfOptimal,
    parameters, gamma, beta, x, names, history: best.history, distribution, counts, nfev,
    optimizerConverged: !!best.res.converged, optimizer: opt.name, notes,
  };
}

/**
 * Run VQE along a one-parameter family of Hamiltonians (field strength, coupling, bond length when
 * a table exists…), warm-starting each point from the previous optimum.
 *
 * @param {object} cfg everything vqe() accepts, plus:
 * @param {number[]} cfg.values the scan parameter values
 * @param {(value: number) => Record<string, number>} cfg.hamiltonian observable for one value
 * @param {Circuit|object|((value: number) => Circuit|object)} cfg.ansatz
 * @param {boolean} [cfg.warmStart=true]
 * @returns {{points: {value: number, energy: number, exactEnergy: number|null, error: number|null,
 *   converged: boolean|null, parameters: Record<string, number>, x: number[], nfev: number}[], notes: string[]}}
 */
export function vqeScan(cfg) {
  const { values, hamiltonian, ansatz, warmStart = true, ...rest } = cfg;
  if (!Array.isArray(values) || !values.length) throw new VariationalError('vqeScan: values must be a non-empty array.');
  if (typeof hamiltonian !== 'function') throw new VariationalError('vqeScan: hamiltonian must be a function value → Pauli sum.');
  const points = [];
  const notes = [];
  let previous = cfg.initial;
  for (const value of values) {
    const circuit = typeof ansatz === 'function' ? ansatz(value) : ansatz;
    const out = vqe({ ...rest, ansatz: circuit, observable: hamiltonian(value), initial: warmStart ? previous : cfg.initial });
    points.push({ value, energy: out.energy, exactEnergy: out.exactEnergy, error: out.error, converged: out.converged, parameters: out.parameters, x: out.x, nfev: out.nfev });
    for (const note of out.notes) if (!notes.includes(note)) notes.push(note);
    previous = out.x;
  }
  return { points, notes };
}
