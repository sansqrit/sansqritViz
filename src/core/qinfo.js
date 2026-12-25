/**
 * src/core/qinfo.js — quantum information: Hermitian eigen-solver, entropies,
 * entanglement measures, distances, Schmidt decomposition, channel
 * representations, sparse Pauli algebra, tomography and classical shadows.
 * Matrices are interleaved Float64Array d×d (row major), little-endian qubits.
 */
import { Circuit } from './circuit.js';
import { resolveOp, gateDef } from './gates.js';
import { rng, mul, dagger } from './linalg.js';
import * as SV from './statevector.js';

export const dimOf = (m) => Math.round(Math.sqrt(m.length / 2));

/** Cyclic Jacobi for a complex Hermitian matrix. → { values (ascending), vectors: [Float64Array(2d)] } */
export function eigh(H, sweeps = 60) {
  const d = dimOf(H), a = Float64Array.from(H), v = new Float64Array(2 * d * d);
  for (let i = 0; i < d; i++) v[2 * (i * d + i)] = 1;
  const idx = (r, c) => 2 * (r * d + c);
  for (let s = 0; s < sweeps; s++) {
    let off = 0;
    for (let p = 0; p < d; p++) for (let q = p + 1; q < d; q++) off += a[idx(p, q)] ** 2 + a[idx(p, q) + 1] ** 2;
    if (off < 1e-24) break;
    for (let p = 0; p < d; p++) for (let q = p + 1; q < d; q++) {
      const re = a[idx(p, q)], im = a[idx(p, q) + 1], mag = Math.hypot(re, im);
      if (mag < 1e-14) continue;
      const er = re / mag, ei = im / mag;
      const theta = 0.5 * Math.atan2(2 * mag, a[idx(q, q)] - a[idx(p, p)]);
      const c = Math.cos(theta), sn = Math.sin(theta);
      // Rotation J: col p = c·e_p − s·e^{-iφ}·e_q, col q = s·e^{iφ}·e_p + c·e_q
      const rot = (m, i, j) => {
        const xr = m[i], xi = m[i + 1], yr = m[j], yi = m[j + 1];
        m[i] = c * xr - sn * (er * yr + ei * yi); m[i + 1] = c * xi - sn * (er * yi - ei * yr);
        m[j] = sn * (er * xr - ei * xi) + c * yr; m[j + 1] = sn * (er * xi + ei * xr) + c * yi;
      };
      for (let k = 0; k < d; k++) { rot(a, idx(k, p), idx(k, q)); rot(v, idx(k, p), idx(k, q)); }
      // rows: J† · A
      for (let k = 0; k < d; k++) {
        const i = idx(p, k), j = idx(q, k), xr = a[i], xi = a[i + 1], yr = a[j], yi = a[j + 1];
        a[i] = c * xr - sn * (er * yr - ei * yi); a[i + 1] = c * xi - sn * (er * yi + ei * yr);
        a[j] = sn * (er * xr + ei * xi) + c * yr; a[j + 1] = sn * (er * xi - ei * xr) + c * yi;
      }
    }
  }
  const order = Array.from({ length: d }, (_, i) => i).sort((x, y) => a[idx(x, x)] - a[idx(y, y)]);
  return {
    values: order.map(i => a[idx(i, i)]),
    vectors: order.map(j => { const out = new Float64Array(2 * d); for (let k = 0; k < d; k++) { out[2 * k] = v[idx(k, j)]; out[2 * k + 1] = v[idx(k, j) + 1]; } return out; }),
  };
}

/** f(H) through the eigen-decomposition. */
export function funm(H, f) {
  const d = dimOf(H), { values, vectors } = eigh(H), out = new Float64Array(2 * d * d);
  values.forEach((lam, k) => {
    const w = f(lam), x = vectors[k];
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
      out[2 * (i * d + j)] += w * (x[2 * i] * x[2 * j] + x[2 * i + 1] * x[2 * j + 1]);
      out[2 * (i * d + j) + 1] += w * (x[2 * i + 1] * x[2 * j] - x[2 * i] * x[2 * j + 1]);
    }
  });
  return out;
}
const sqrtm = (H) => funm(H, l => Math.sqrt(Math.max(0, l)));
const tr = (m) => { const d = dimOf(m); let s = 0; for (let i = 0; i < d; i++) s += m[2 * (i * d + i)]; return s; };

export function densityOf(state) {
  const d = state.length / 2, out = new Float64Array(2 * d * d);
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    out[2 * (i * d + j)] = state[2 * i] * state[2 * j] + state[2 * i + 1] * state[2 * j + 1];
    out[2 * (i * d + j) + 1] = state[2 * i + 1] * state[2 * j] - state[2 * i] * state[2 * j + 1];
  }
  return out;
}

/** Trace out every qubit not in `keep` (keep[0] becomes the lowest bit). */
export function partialTrace(rho, keep) {
  const n = Math.log2(dimOf(rho)), k = keep.length, D = dimOf(rho), d = 1 << k;
  const rest = []; for (let q = 0; q < n; q++) if (!keep.includes(q)) rest.push(q);
  const place = (qs, v) => qs.reduce((s, q, j) => s | (((v >> j) & 1) << q), 0);
  const out = new Float64Array(2 * d * d);
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    const bi = place(keep, i), bj = place(keep, j);
    for (let e = 0; e < 1 << rest.length; e++) {
      const b = place(rest, e), p = 2 * ((bi | b) * D + (bj | b));
      out[2 * (i * d + j)] += rho[p]; out[2 * (i * d + j) + 1] += rho[p + 1];
    }
  }
  return out;
}

export const purity = (rho) => { let s = 0; for (let i = 0; i < rho.length; i++) s += rho[i] * rho[i]; return s; };
export const entropy = (rho) => eigh(rho).values.reduce((s, l) => (l > 1e-12 ? s - l * Math.log2(l) : s), 0);
export const mutualInformation = (rho, a, b) => entropy(partialTrace(rho, a)) + entropy(partialTrace(rho, b)) - entropy(partialTrace(rho, [...a, ...b]));

/** Wootters concurrence of a two-qubit state. */
export function concurrence(rho) {
  if (dimOf(rho) !== 4) throw new Error('concurrence is defined here for two qubits');
  const yy = new Float64Array(32);
  [[0, 3, -1], [1, 2, 1], [2, 1, 1], [3, 0, -1]].forEach(([r, c, v]) => { yy[2 * (r * 4 + c)] = v; });
  const conj = Float64Array.from(rho, (x, i) => (i % 2 ? -x : x));
  const tilde = mul(mul(yy, conj), yy), s = sqrtm(rho);
  const lam = eigh(mul(mul(s, tilde), s)).values.map(l => Math.sqrt(Math.max(0, l))).sort((x, y) => y - x);
  return Math.max(0, lam[0] - lam[1] - lam[2] - lam[3]);
}
export function entanglementOfFormation(rho) {
  const c = concurrence(rho), x = (1 + Math.sqrt(Math.max(0, 1 - c * c))) / 2;
  return [x, 1 - x].reduce((s, p) => (p > 1e-15 ? s - p * Math.log2(p) : s), 0);
}
/** Negativity across the cut (qubits in `a` | rest). */
export function negativity(rho, a) {
  const d = dimOf(rho), mask = a.reduce((m, q) => m | (1 << q), 0), pt = new Float64Array(rho.length);
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    const i2 = (i & ~mask) | (j & mask), j2 = (j & ~mask) | (i & mask);
    pt[2 * (i2 * d + j2)] = rho[2 * (i * d + j)]; pt[2 * (i2 * d + j2) + 1] = rho[2 * (i * d + j) + 1];
  }
  return eigh(pt).values.reduce((s, l) => (l < 0 ? s - l : s), 0);
}
export function fidelity(rho, sigma) {
  const s = sqrtm(rho);
  const t = eigh(mul(mul(s, sigma), s)).values.reduce((acc, l) => acc + Math.sqrt(Math.max(0, l)), 0);
  return t * t;
}
export function traceDistance(rho, sigma) {
  return 0.5 * eigh(Float64Array.from(rho, (x, i) => x - sigma[i])).values.reduce((s, l) => s + Math.abs(l), 0);
}

/** Schmidt decomposition of a pure state across (qubits in `a` | rest). */
export function schmidt(state, a) {
  const n = Math.log2(state.length / 2), keep = [...a].sort((x, y) => x - y);
  const rhoA = partialTrace(densityOf(state), keep);
  const coefficients = eigh(rhoA).values.map(l => Math.sqrt(Math.max(0, l))).filter(c => c > 1e-7).sort((x, y) => y - x);
  return { qubits: n, cut: keep, coefficients, rank: coefficients.length, entropy: coefficients.reduce((s, c) => s - c * c * Math.log2(c * c), 0) };
}

/** Full report for the state produced by a circuit (≤ 8 qubits for the matrix measures). */
export function analyzeCircuit(circuit, opts = {}) {
  const c = Circuit.from(circuit).bind(opts.params || {});
  if (c.qubits > 8) throw new Error('quantum-information report is limited to 8 qubits (it builds the density matrix)');
  const st = SV.evolve(c).state, rho = densityOf(st), n = c.qubits;
  const single = Array.from({ length: n }, (_, q) => { const r = partialTrace(rho, [q]); return { qubit: q, entropy: entropy(r), purity: purity(r) }; });
  const pairs = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const r = partialTrace(rho, [i, j]);
    pairs.push({ pair: `q${i}–q${j}`, concurrence: concurrence(r), mutualInformation: mutualInformation(rho, [i], [j]), negativity: negativity(r, [0]) });
  }
  const half = Array.from({ length: Math.floor(n / 2) }, (_, i) => i);
  return { qubits: n, purity: purity(rho), single, pairs, schmidt: n > 1 ? schmidt(st, half) : null };
}

// ── channels ────────────────────────────────────────────────────────────────
/** Choi matrix Σ_K |K⟩⟩⟨⟨K| on input ⊗ output (index = in·d + out). */
export function krausToChoi(kraus) {
  const d = dimOf(kraus[0]), D = d * d, choi = new Float64Array(2 * D * D);
  for (const K of kraus) {
    const vec = new Float64Array(2 * D);
    for (let i = 0; i < d; i++) for (let o = 0; o < d; o++) { vec[2 * (i * d + o)] = K[2 * (o * d + i)]; vec[2 * (i * d + o) + 1] = K[2 * (o * d + i) + 1]; }
    const p = densityOf(vec);
    for (let k = 0; k < choi.length; k++) choi[k] += p[k];
  }
  return choi;
}
export function choiToKraus(choi) {
  const D = dimOf(choi), d = Math.round(Math.sqrt(D)), { values, vectors } = eigh(choi), out = [];
  values.forEach((l, k) => {
    if (l < 1e-10) return;
    const K = new Float64Array(2 * d * d), s = Math.sqrt(l);
    for (let i = 0; i < d; i++) for (let o = 0; o < d; o++) { K[2 * (o * d + i)] = s * vectors[k][2 * (i * d + o)]; K[2 * (o * d + i) + 1] = s * vectors[k][2 * (i * d + o) + 1]; }
    out.push(K);
  });
  return out;
}
/** Superoperator S with vec(ρ') = S·vec(ρ), row-major vec. */
export function krausToSuperop(kraus) {
  const d = dimOf(kraus[0]), D = d * d, S = new Float64Array(2 * D * D);
  for (const K of kraus) for (let a = 0; a < d; a++) for (let b = 0; b < d; b++) for (let c = 0; c < d; c++) for (let e = 0; e < d; e++) {
    const x = 2 * (a * d + c), y = 2 * (b * d + e), p = 2 * ((a * d + b) * D + (c * d + e));
    S[p] += K[x] * K[y] + K[x + 1] * K[y + 1]; S[p + 1] += K[x + 1] * K[y] - K[x] * K[y + 1];
  }
  return S;
}
const PAULIS = { I: [1, 0, 0, 0, 0, 0, 1, 0], X: [0, 0, 1, 0, 1, 0, 0, 0], Y: [0, 0, 0, -1, 0, 1, 0, 0], Z: [1, 0, 0, 0, 0, 0, -1, 0] };
export function pauliMatrix(label) {
  let m = Float64Array.of(1, 0), d = 1;
  for (const ch of label) {           // leftmost = highest qubit
    const p = PAULIS[ch.toUpperCase()], D = d * 2, out = new Float64Array(2 * D * D);
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
      const x = 2 * (i * d + j), y = 2 * (a * 2 + b), o = 2 * ((i * 2 + a) * D + (j * 2 + b));
      out[o] = m[x] * p[y] - m[x + 1] * p[y + 1]; out[o + 1] = m[x] * p[y + 1] + m[x + 1] * p[y];
    }
    m = out; d = D;
  }
  return m;
}
export function pauliLabels(n) { let out = ['']; for (let i = 0; i < n; i++) out = out.flatMap(p => ['I', 'X', 'Y', 'Z'].map(c => p + c)); return out; }
/** Pauli transfer matrix R_ij = Tr(P_i E(P_j)) / d (real). */
export function krausToPTM(kraus) {
  const d = dimOf(kraus[0]), labels = pauliLabels(Math.log2(d)), P = labels.map(pauliMatrix);
  return P.map(Pi => P.map(Pj => {
    let e = new Float64Array(2 * d * d);
    for (const K of kraus) { const t = mul(mul(K, Pj), dagger(K)); for (let k = 0; k < e.length; k++) e[k] += t[k]; }
    return tr(mul(Pi, e)) / d;
  }));
}
export function channelReport(kraus) {
  const d = dimOf(kraus[0]), choi = krausToChoi(kraus);
  const sum = new Float64Array(2 * d * d);
  for (const K of kraus) { const t = mul(dagger(K), K); for (let k = 0; k < sum.length; k++) sum[k] += t[k]; }
  let tp = 0; for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) tp = Math.max(tp, Math.hypot(sum[2 * (i * d + j)] - (i === j ? 1 : 0), sum[2 * (i * d + j) + 1]));
  const processFidelity = kraus.reduce((s, K) => { let re = 0, im = 0; for (let i = 0; i < d; i++) { re += K[2 * (i * d + i)]; im += K[2 * (i * d + i) + 1]; } return s + re * re + im * im; }, 0) / (d * d);
  return { choiEigenvalues: eigh(choi).values, tracePreservingError: tp, completelyPositive: eigh(choi).values[0] > -1e-9, processFidelity, averageGateFidelity: (d * processFidelity + 1) / (d + 1), ptm: krausToPTM(kraus) };
}

// ── sparse Pauli algebra ────────────────────────────────────────────────────
const PROD = { II: ['I', 0], IX: ['X', 0], IY: ['Y', 0], IZ: ['Z', 0], XI: ['X', 0], XX: ['I', 0], XY: ['Z', 1], XZ: ['Y', 3], YI: ['Y', 0], YX: ['Z', 3], YY: ['I', 0], YZ: ['X', 1], ZI: ['Z', 0], ZX: ['Y', 1], ZY: ['X', 3], ZZ: ['I', 0] };
export class PauliSum {
  /** terms: Map label → [re, im] */
  constructor(n, terms = new Map()) { this.n = n; this.terms = terms; }
  static from(obj) { const keys = Object.keys(obj); const p = new PauliSum(keys[0].length); for (const k of keys) p.addTerm(k, Array.isArray(obj[k]) ? obj[k][0] : obj[k], Array.isArray(obj[k]) ? obj[k][1] : 0); return p; }
  addTerm(label, re, im = 0) {
    if (label.length !== this.n || /[^IXYZ]/.test(label)) throw new Error(`bad Pauli label "${label}"`);
    const c = this.terms.get(label) || [0, 0];
    c[0] += re; c[1] += im;
    if (Math.abs(c[0]) < 1e-12 && Math.abs(c[1]) < 1e-12) this.terms.delete(label); else this.terms.set(label, c);
    return this;
  }
  add(o, s = 1) { const r = new PauliSum(this.n); for (const [k, v] of this.terms) r.addTerm(k, v[0], v[1]); for (const [k, v] of o.terms) r.addTerm(k, s * v[0], s * v[1]); return r; }
  scale(re, im = 0) { const r = new PauliSum(this.n); for (const [k, [a, b]] of this.terms) r.addTerm(k, a * re - b * im, a * im + b * re); return r; }
  mul(o) {
    const r = new PauliSum(this.n);
    for (const [ka, [ar, ai]] of this.terms) for (const [kb, [br, bi]] of o.terms) {
      let label = '', phase = 0;
      for (let i = 0; i < this.n; i++) { const [c, p] = PROD[ka[i] + kb[i]]; label += c; phase += p; }
      let re = ar * br - ai * bi, im = ar * bi + ai * br;
      for (let p = 0; p < phase % 4; p++) [re, im] = [-im, re];
      r.addTerm(label, re, im);
    }
    return r;
  }
  commutator(o) { return this.mul(o).add(o.mul(this), -1); }
  toObject() { return Object.fromEntries([...this.terms].map(([k, v]) => [k, Math.abs(v[1]) < 1e-12 ? v[0] : v])); }
  matrix() { const d = 2 ** this.n, m = new Float64Array(2 * d * d); for (const [k, [a, b]] of this.terms) { const p = pauliMatrix(k); for (let i = 0; i < m.length; i += 2) { m[i] += a * p[i] - b * p[i + 1]; m[i + 1] += a * p[i + 1] + b * p[i]; } } return m; }
  /** Greedy qubit-wise commuting groups: each group needs one measurement setting. */
  groups() {
    const out = [];
    for (const k of [...this.terms.keys()].sort()) {
      let g = out.find(x => [...k].every((c, i) => c === 'I' || x.basis[i] === 'I' || x.basis[i] === c));
      if (!g) { g = { basis: 'I'.repeat(this.n), terms: [] }; out.push(g); }
      g.basis = [...g.basis].map((c, i) => (c === 'I' ? k[i] : c)).join(''); g.terms.push(k);
    }
    return out;
  }
}

// ── tomography and classical shadows ────────────────────────────────────────
/** Sample the outcome counts of `state` after rotating into the Pauli basis (label, leftmost = highest qubit). */
function sampleBasis(state, n, basis, shots, rand) {
  const st = Float64Array.from(state), H = gateDef('h').u([]), Sdg = gateDef('sdg').u([]);
  for (let q = 0; q < n; q++) {
    const b = basis[n - 1 - q];
    if (b === 'Y') SV.apply1(st, n, q, Sdg);
    if (b === 'X' || b === 'Y') SV.apply1(st, n, q, H);
  }
  return SV.sampleIndices(SV.probabilities(st), shots, rand);
}
const parityOf = (x) => { let p = 0; while (x) { x &= x - 1; p ^= 1; } return p; };

/** Linear-inversion state tomography with projection onto physical states (≤ 4 qubits). */
export function stateTomography(circuit, opts = {}) {
  const c = Circuit.from(circuit).bind(opts.params || {}), n = c.qubits;
  if (n > 4) throw new Error('state tomography needs 3^n settings; limited to 4 qubits');
  const shots = opts.shots ?? 2000, rand = rng(opts.seed ?? 1), ideal = SV.evolve(c).state;
  let settings = ['']; for (let i = 0; i < n; i++) settings = settings.flatMap(p => ['X', 'Y', 'Z'].map(x => p + x));
  const data = settings.map(s => [s, sampleBasis(ideal, n, s, shots, rand)]);
  const d = 2 ** n, rho = new Float64Array(2 * d * d);
  for (const label of pauliLabels(n)) {
    let support = 0; for (let q = 0; q < n; q++) if (label[n - 1 - q] !== 'I') support |= 1 << q;
    let sum = 0, count = 0;
    for (const [s, idx] of data) if ([...label].every((ch, i) => ch === 'I' || ch === s[i])) for (const x of idx) { sum += parityOf(x & support) ? -1 : 1; count++; }
    const value = sum / count, P = pauliMatrix(label);
    for (let i = 0; i < rho.length; i++) rho[i] += value * P[i] / d;
  }
  // Nearest physical state: clip negative eigenvalues and renormalise.
  const raw = eigh(rho).values;
  const clipped = funm(rho, l => Math.max(0, l)), t = tr(clipped);
  for (let i = 0; i < clipped.length; i++) clipped[i] /= t;
  return { qubits: n, settings: settings.length, shotsPerSetting: shots, rho: clipped, fidelity: fidelity(densityOf(ideal), clipped), minRawEigenvalue: raw[0], purity: purity(clipped) };
}

/** Process tomography of a 1- or 2-qubit unitary circuit with optional sampled Pauli measurements. */
export function processTomography(circuit, opts = {}) {
  const c = Circuit.from(circuit).bind(opts.params || {}), n = c.qubits;
  if (n > 2) throw new Error('process tomography is limited to 2 qubits');
  const d = 2 ** n, labels = pauliLabels(n), shots = opts.shots ?? 4000, rand = rng(opts.seed ?? 1);
  const U = SV.unitary(c);
  const P = labels.map(pauliMatrix);
  const ptm = labels.map(() => new Array(labels.length).fill(0));
  labels.forEach((lj, j) => {
    const out = mul(mul(U, P[j]), dagger(U));
    labels.forEach((li, i) => {
      const exact = tr(mul(P[i], out)) / d;
      let v = exact;
      if (shots > 0 && i > 0 && j > 0) { const p = Math.min(1, Math.max(0, (1 + exact) / 2)); let k = 0; for (let s = 0; s < shots; s++) if (rand() < p) k++; v = (2 * k) / shots - 1; }
      ptm[i][j] = v;
    });
  });
  const ideal = krausToPTM([U]);
  let overlap = 0;
  for (let i = 0; i < labels.length; i++) for (let j = 0; j < labels.length; j++) overlap += ideal[i][j] * ptm[i][j];
  return { qubits: n, labels, ptm, processFidelity: overlap / (d * d), shotsPerEntry: shots, note: 'Entries are estimated by binomial sampling of the exact expectation values.' };
}

/** Classical shadows with random single-qubit Pauli bases. */
export function classicalShadows(circuit, observables, opts = {}) {
  const c = Circuit.from(circuit).bind(opts.params || {}), n = c.qubits;
  if (n > 14) throw new Error('shadow sampling here is limited to 14 qubits');
  const snapshots = opts.snapshots ?? 4000, rand = rng(opts.seed ?? 1), ideal = SV.evolve(c).state;
  const acc = Object.fromEntries(observables.map(o => [o, 0]));
  const cache = new Map();
  for (let s = 0; s < snapshots; s++) {
    let basis = ''; for (let q = 0; q < n; q++) basis += 'XYZ'[Math.floor(rand() * 3)];
    let probs = cache.get(basis);
    if (!probs) {
      const st = Float64Array.from(ideal), H = gateDef('h').u([]), Sdg = gateDef('sdg').u([]);
      for (let q = 0; q < n; q++) { const b = basis[n - 1 - q]; if (b === 'Y') SV.apply1(st, n, q, Sdg); if (b !== 'Z') SV.apply1(st, n, q, H); }
      probs = SV.probabilities(st);
      if (cache.size < 2000) cache.set(basis, probs);
    }
    const x = SV.sampleIndices(probs, 1, rand)[0];
    for (const o of observables) {
      let v = 1;
      for (let q = 0; q < n && v; q++) {
        const want = o[n - 1 - q];
        if (want === 'I') continue;
        v = want === basis[n - 1 - q] ? v * 3 * ((x >> q) & 1 ? -1 : 1) : 0;
      }
      acc[o] += v;
    }
  }
  return { snapshots, estimates: observables.map(o => ({ observable: o, estimate: acc[o] / snapshots, exact: SV.expectationPauli(ideal, n, o) })) };
}
