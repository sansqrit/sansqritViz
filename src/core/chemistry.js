/**
 * src/core/chemistry.js — small-molecule electronic structure from first
 * principles: STO-3G Gaussian integrals (McMurchie–Davidson, s and p, H–Ne),
 * restricted Hartree–Fock, active spaces, full CI, fermion-to-qubit mappings
 * (Jordan–Wigner, parity, Bravyi–Kitaev), UCCSD / ADAPT-VQE / VQD, dipoles,
 * energy scans and model spin and Hubbard Hamiltonians.
 *
 * Teaching-scale: minimal basis, no geometry optimisation; not for research claims.
 * Energies are in Hartree; input geometry in ångström.
 */
import { PauliSum } from './qinfo.js';

const ANG = 1.8897259886;
const Z = { H: 1, He: 2, Li: 3, Be: 4, B: 5, C: 6, N: 7, O: 8, F: 9, Ne: 10 };
const EXP = {
  H: [[3.425250914, 0.6239137298, 0.168855404]],
  He: [[6.362421394, 1.158922999, 0.3136497915]],
  Li: [[16.11957475, 2.936200663, 0.794650487], [0.6362897469, 0.1478600533, 0.0480886784]],
  Be: [[30.16787069, 5.495115306, 1.487192653], [1.31483311, 0.3055389383, 0.0993707456]],
  B: [[48.79111318, 8.887362172, 2.40526704], [2.236956142, 0.5198204999, 0.16906176]],
  C: [[71.61683735, 13.04509632, 3.53051216], [2.941249355, 0.6834830964, 0.2222899159]],
  N: [[99.10616896, 18.05231239, 4.885660238], [3.780455879, 0.8784966449, 0.2857143744]],
  O: [[130.7093214, 23.80886605, 6.443608313], [5.033151319, 1.169596125, 0.38038896]],
  F: [[166.679134, 30.36081233, 8.216820672], [6.464803249, 1.502281245, 0.4885884864]],
  Ne: [[207.015607, 37.70815124, 10.20529731], [8.24631512, 1.916266291, 0.6232292721]],
};
const D1S = [0.1543289673, 0.5353281423, 0.4446345422], D2S = [-0.09996722919, 0.3995128261, 0.7001154689], D2P = [0.155916275, 0.6076837186, 0.3919573931];

export function parseXYZ(text) {
  const atoms = [];
  for (const line of String(text).split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p.length === 4 && /^[A-Za-z]{1,2}$/.test(p[0])) {
      const el = p[0][0].toUpperCase() + p[0].slice(1).toLowerCase(), xyz = p.slice(1).map(Number);
      if (!(el in Z)) throw new Error(`element ${el} is not available (H to Ne only)`);
      if (xyz.some(v => !Number.isFinite(v))) throw new Error(`bad coordinates: ${line}`);
      atoms.push({ el, xyz });
    }
  }
  if (!atoms.length) throw new Error('no atoms found; use lines like "H 0 0 0.74"');
  if (atoms.length > 8) throw new Error('at most 8 atoms');
  return atoms;
}

export const MOLECULES = {
  H2: 'H 0 0 0\nH 0 0 0.7414', 'HeH+': 'He 0 0 0\nH 0 0 0.772', H4: 'H 0 0 0\nH 0 0 1.0\nH 0 0 2.0\nH 0 0 3.0', LiH: 'Li 0 0 0\nH 0 0 1.595',
  BeH2: 'Be 0 0 0\nH 0 0 1.326\nH 0 0 -1.326', H2O: 'O 0 0 0\nH 0 0.757 0.587\nH 0 -0.757 0.587', NH3: 'N 0 0 0\nH 0 -0.937 -0.381\nH 0.812 0.469 -0.381\nH -0.812 0.469 -0.381',
};
const CHARGE = { 'HeH+': 1 };

// ── integrals ───────────────────────────────────────────────────────────────
const dfact = (n) => { let r = 1; for (let k = n; k > 1; k -= 2) r *= k; return r; };
function basisFor(atoms) {
  const out = [];
  for (const a of atoms) {
    const R = a.xyz.map(v => v * ANG), shells = EXP[a.el];
    const add = (exps, d, lmn) => {
      const L = lmn[0] + lmn[1] + lmn[2];
      const prim = exps.map((e, i) => ({ a: e, c: d[i] * Math.pow((2 * e) / Math.PI, 0.75) * Math.pow(4 * e, L / 2) / Math.sqrt(dfact(2 * lmn[0] - 1) * dfact(2 * lmn[1] - 1) * dfact(2 * lmn[2] - 1)) }));
      const f = { R, lmn, prim };
      const s = contract2(f, f, overlapPrim);
      prim.forEach(p => { p.c /= Math.sqrt(s); });
      out.push(f);
    };
    add(shells[0], D1S, [0, 0, 0]);
    if (shells[1]) { add(shells[1], D2S, [0, 0, 0]); for (const lmn of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) add(shells[1], D2P, lmn); }
  }
  return out;
}

function E(i, j, t, Q, a, b) {
  if (t < 0 || t > i + j) return 0;
  const p = a + b, q = (a * b) / p;
  if (i === 0 && j === 0) return Math.exp(-q * Q * Q);
  if (j === 0) return E(i - 1, j, t - 1, Q, a, b) / (2 * p) - (q * Q / a) * E(i - 1, j, t, Q, a, b) + (t + 1) * E(i - 1, j, t + 1, Q, a, b);
  return E(i, j - 1, t - 1, Q, a, b) / (2 * p) + (q * Q / b) * E(i, j - 1, t, Q, a, b) + (t + 1) * E(i, j - 1, t + 1, Q, a, b);
}
function boys(n, x) {
  if (x > 35) return dfact(2 * n - 1) / Math.pow(2, n + 1) * Math.sqrt(Math.PI / Math.pow(x, 2 * n + 1));
  let term = 1 / (2 * n + 1), sum = term;
  for (let k = 1; k < 200; k++) { term *= (2 * x) / (2 * n + 2 * k + 1); sum += term; if (term < 1e-17 * sum) break; }
  return Math.exp(-x) * sum;
}
function R(t, u, v, n, p, d, F) {
  if (t === 0 && u === 0 && v === 0) return Math.pow(-2 * p, n) * F[n];
  if (t > 0) return (t > 1 ? (t - 1) * R(t - 2, u, v, n + 1, p, d, F) : 0) + d[0] * R(t - 1, u, v, n + 1, p, d, F);
  if (u > 0) return (u > 1 ? (u - 1) * R(t, u - 2, v, n + 1, p, d, F) : 0) + d[1] * R(t, u - 1, v, n + 1, p, d, F);
  return (v > 1 ? (v - 1) * R(t, u, v - 2, n + 1, p, d, F) : 0) + d[2] * R(t, u, v - 1, n + 1, p, d, F);
}
const contract2 = (f, g, fn) => { let s = 0; for (const x of f.prim) for (const y of g.prim) s += x.c * y.c * fn(x.a, f, y.a, g); return s; };
function overlapPrim(a, f, b, g, lb = g.lmn) {
  let s = Math.pow(Math.PI / (a + b), 1.5);
  for (let k = 0; k < 3; k++) { if (lb[k] < 0) return 0; s *= E(f.lmn[k], lb[k], 0, f.R[k] - g.R[k], a, b); }
  return s;
}
function kineticPrim(a, f, b, g) {
  const [l, m, n] = g.lmn, S = (lb) => overlapPrim(a, f, b, g, lb);
  return b * (2 * (l + m + n) + 3) * S([l, m, n])
    - 2 * b * b * (S([l + 2, m, n]) + S([l, m + 2, n]) + S([l, m, n + 2]))
    - 0.5 * (l * (l - 1) * S([l - 2, m, n]) + m * (m - 1) * S([l, m - 2, n]) + n * (n - 1) * S([l, m, n - 2]));
}
/** Hermite expansion of a primitive pair: [{t,u,v,e}], total exponent and centre. */
function hermite(a, f, b, g) {
  const p = a + b, P = f.R.map((x, k) => (a * x + b * g.R[k]) / p);
  const dims = [0, 1, 2].map(k => Array.from({ length: f.lmn[k] + g.lmn[k] + 1 }, (_, t) => E(f.lmn[k], g.lmn[k], t, f.R[k] - g.R[k], a, b)));
  const terms = [];
  dims[0].forEach((x, t) => dims[1].forEach((y, u) => dims[2].forEach((z, v) => { const e = x * y * z; if (e !== 0) terms.push({ t, u, v, e }); })));
  return { p, P, terms };
}

export function integrals(atoms) {
  const basis = basisFor(atoms), n = basis.length;
  const centres = atoms.map(a => ({ Z: Z[a.el], R: a.xyz.map(v => v * ANG) }));
  const mat = () => Array.from({ length: n }, () => new Array(n).fill(0));
  const S = mat(), H = mat(), dip = [mat(), mat(), mat()];
  const pairs = [];
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    const f = basis[i], g = basis[j], list = [];
    let s = 0, t = 0, v = 0; const d = [0, 0, 0];
    for (const x of f.prim) for (const y of g.prim) {
      const c = x.c * y.c, h = hermite(x.a, f, y.a, g);
      list.push({ ...h, c });
      s += c * overlapPrim(x.a, f, y.a, g); t += c * kineticPrim(x.a, f, y.a, g);
      for (const C of centres) {
        const PC = h.P.map((q, k) => q - C.R[k]), r2 = PC[0] ** 2 + PC[1] ** 2 + PC[2] ** 2, L = f.lmn[0] + f.lmn[1] + f.lmn[2] + g.lmn[0] + g.lmn[1] + g.lmn[2];
        const F = Array.from({ length: L + 1 }, (_, k) => boys(k, h.p * r2));
        for (const q of h.terms) v -= C.Z * c * (2 * Math.PI / h.p) * q.e * R(q.t, q.u, q.v, 0, h.p, PC, F);
      }
      for (let axis = 0; axis < 3; axis++) {
        let val = Math.pow(Math.PI / h.p, 1.5);
        for (let k = 0; k < 3; k++) {
          const Qk = f.R[k] - g.R[k];
          val *= k === axis ? E(f.lmn[k], g.lmn[k], 1, Qk, x.a, y.a) + h.P[k] * E(f.lmn[k], g.lmn[k], 0, Qk, x.a, y.a) : E(f.lmn[k], g.lmn[k], 0, Qk, x.a, y.a);
        }
        d[axis] += c * val;
      }
    }
    S[i][j] = S[j][i] = s; H[i][j] = H[j][i] = t + v;
    for (let k = 0; k < 3; k++) dip[k][i][j] = dip[k][j][i] = d[k];
    pairs.push({ i, j, list, L: f.lmn[0] + f.lmn[1] + f.lmn[2] + g.lmn[0] + g.lmn[1] + g.lmn[2] });
  }
  const eri = new Float64Array(n ** 4), at = (i, j, k, l) => ((i * n + j) * n + k) * n + l;
  for (let a = 0; a < pairs.length; a++) for (let b = 0; b <= a; b++) {
    const A = pairs[a], B = pairs[b], L = A.L + B.L;
    let val = 0;
    for (const x of A.list) for (const y of B.list) {
      const alpha = (x.p * y.p) / (x.p + y.p), d = x.P.map((q, k) => q - y.P[k]), r2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
      const F = Array.from({ length: L + 1 }, (_, k) => boys(k, alpha * r2));
      let s = 0;
      for (const q of x.terms) for (const w of y.terms) s += q.e * w.e * ((w.t + w.u + w.v) % 2 ? -1 : 1) * R(q.t + w.t, q.u + w.u, q.v + w.v, 0, alpha, d, F);
      val += x.c * y.c * s * (2 * Math.pow(Math.PI, 2.5)) / (x.p * y.p * Math.sqrt(x.p + y.p));
    }
    const { i, j } = A, { i: k, j: l } = B;
    for (const [p, q, r, s] of [[i, j, k, l], [j, i, k, l], [i, j, l, k], [j, i, l, k], [k, l, i, j], [l, k, i, j], [k, l, j, i], [l, k, j, i]]) eri[at(p, q, r, s)] = val;
  }
  let Enuc = 0;
  centres.forEach((a, i) => centres.slice(i + 1).forEach(b => { const r = Math.hypot(...a.R.map((v, k) => v - b.R[k])); if (r < 0.1) throw new Error('two atoms are on top of each other'); Enuc += (a.Z * b.Z) / r; }));
  return { n, S, H, eri, at, Enuc, dip, centres };
}

// ── linear algebra ──────────────────────────────────────────────────────────
export function jacobi(M) {
  const n = M.length, a = M.map(r => r.slice()), v = M.map((_, i) => M.map((_, j) => (i === j ? 1 : 0)));
  for (let s = 0; s < 80; s++) {
    let off = 0; for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p][q] ** 2;
    if (off < 1e-22) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const th = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]), c = Math.cos(th), sn = Math.sin(th);
      for (let k = 0; k < n; k++) {
        const x = a[k][p], y = a[k][q]; a[k][p] = c * x - sn * y; a[k][q] = sn * x + c * y;
        const u = v[k][p], w = v[k][q]; v[k][p] = c * u - sn * w; v[k][q] = sn * u + c * w;
      }
      for (let k = 0; k < n; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - sn * y; a[q][k] = sn * x + c * y; }
    }
  }
  const order = a.map((_, i) => i).sort((x, y) => a[x][x] - a[y][y]);
  return { values: order.map(i => a[i][i]), vectors: order.map(j => v.map(r => r[j])) };
}
const mm = (A, B) => A.map(r => B[0].map((_, j) => r.reduce((s, x, k) => s + x * B[k][j], 0)));
const T = (A) => A[0].map((_, j) => A.map(r => r[j]));

export function hartreeFock(ints, nElectrons) {
  const { n, S, H, eri, at, Enuc } = ints;
  if (nElectrons % 2) throw new Error('restricted Hartree–Fock needs an even number of electrons');
  const nocc = nElectrons / 2;
  if (nocc > n) throw new Error('more electrons than the basis can hold');
  const se = jacobi(S);
  const X = S.map((_, i) => S.map((_, j) => se.values.reduce((s, l, k) => s + se.vectors[k][i] * se.vectors[k][j] / Math.sqrt(l), 0)));
  let D = S.map(r => r.map(() => 0)), energy = 0, C = null, orbital = [], converged = false, iterations = 0;
  const history = [];
  for (; iterations < 300; iterations++) {
    const F = H.map((r, i) => r.map((h, j) => { let s = h; for (let k = 0; k < n; k++) for (let l = 0; l < n; l++) s += D[k][l] * (eri[at(i, j, k, l)] - 0.5 * eri[at(i, k, j, l)]); return s; }));
    const next = H.reduce((s, r, i) => s + r.reduce((t, h, j) => t + 0.5 * D[i][j] * (h + F[i][j]), 0), 0);
    const e = jacobi(mm(mm(T(X), F), X));
    orbital = e.values;
    C = T(mm(X, T(e.vectors)));                     // C[k] = k-th MO coefficients
    const Dn = S.map((_, i) => S.map((_, j) => { let s = 0; for (let k = 0; k < nocc; k++) s += 2 * C[k][i] * C[k][j]; return s; }));
    const delta = Math.abs(next - energy);
    const mix = iterations > 40 ? 0.5 : 0;
    D = Dn.map((r, i) => r.map((x, j) => (1 - mix) * x + mix * D[i][j]));
    energy = next; history.push(energy + Enuc);
    if (delta < 1e-10 && iterations > 3) { converged = true; break; }
  }
  const dipole = [0, 1, 2].map(k => ints.centres.reduce((s, a) => s + a.Z * a.R[k], 0) - D.reduce((s, r, i) => s + r.reduce((t, x, j) => t + x * ints.dip[k][i][j], 0), 0));
  return { energy: energy + Enuc, electronic: energy, C, orbital, D, converged, iterations, history, dipoleDebye: Math.hypot(...dipole) * 2.541746 };
}

/** MO-basis one/two-electron integrals restricted to an active space. */
export function activeSpace(ints, hf, nElectrons, opts = {}) {
  const { n, H, eri, at, Enuc } = ints, C = hf.C;
  const frozen = opts.frozen ?? 0;
  const nActive = Math.min(opts.active ?? n - frozen, n - frozen);
  if (frozen < 0 || 2 * frozen > nElectrons || nActive < 1) throw new Error('invalid active space');
  const ne = nElectrons - 2 * frozen;
  if (ne > 2 * nActive) throw new Error('active space is too small for the electrons');
  // four-index transformation
  let cur = eri;
  for (let step = 0; step < 4; step++) {
    const next = new Float64Array(n ** 4), stride = n ** (3 - step), block = n ** (4 - step);
    for (let hi = 0; hi < n ** 4; hi += block) for (let lo = 0; lo < stride; lo++) for (let p = 0; p < n; p++) {
      let s = 0; for (let m = 0; m < n; m++) s += C[p][m] * cur[hi + m * stride + lo];
      next[hi + p * stride + lo] = s;
    }
    cur = next;
  }
  const h = mm(mm(C, H), T(C)), g = (p, q, r, s) => cur[at(p, q, r, s)];
  let core = Enuc;
  for (let i = 0; i < frozen; i++) { core += 2 * h[i][i]; for (let j = 0; j < frozen; j++) core += 2 * g(i, i, j, j) - g(i, j, j, i); }
  const idx = Array.from({ length: nActive }, (_, k) => k + frozen);
  const one = idx.map(p => idx.map(q => { let s = h[p][q]; for (let i = 0; i < frozen; i++) s += 2 * g(p, q, i, i) - g(p, i, i, q); return s; }));
  const two = (p, q, r, s) => g(idx[p], idx[q], idx[r], idx[s]);
  return { norb: nActive, nelec: ne, core, one, two };
}

// ── determinant space ───────────────────────────────────────────────────────
// Spin orbital 2p = α of spatial p, 2p+1 = β.
function combos(n, k) { const out = []; const rec = (s, m, left) => { if (!left) { out.push(m); return; } for (let i = s; i <= n - left; i++) rec(i + 1, m | (1 << i), left - 1); }; rec(0, 0, k); return out; }
const spread = (m, off) => { let out = 0; for (let i = 0; m >> i; i++) if (m >> i & 1) out |= 1 << (2 * i + off); return out; };
const bitsBelow = (m, p) => { let x = m & ((1 << p) - 1), c = 0; while (x) { x &= x - 1; c ^= 1; } return c; };
/** Apply annihilators then creators (right-to-left order as listed). → [mask, sign] or null */
function act(mask, ops) {
  let sign = 1;
  for (const [p, create] of ops) {
    if (Boolean(mask >> p & 1) === create) return null;
    if (bitsBelow(mask, p)) sign = -sign;
    mask ^= 1 << p;
  }
  return [mask, sign];
}
export function determinantSpace(sp) {
  const na = Math.ceil(sp.nelec / 2), nb = sp.nelec - na;
  if (sp.norb > 10) throw new Error(`full CI is limited to 10 active orbitals (${sp.norb} requested); freeze or drop orbitals`);
  const dets = combos(sp.norb, na).flatMap(a => combos(sp.norb, nb).map(b => spread(a, 0) | spread(b, 1)));
  if (dets.length > 20000) throw new Error(`${dets.length} determinants exceeds the limit of 20000`);
  return { dets, index: new Map(dets.map((d, i) => [d, i])) };
}

/** Sparse Hamiltonian over the determinants: rows of [column, value]. */
export function hamiltonianMatrix(sp, space) {
  const { dets, index } = space, m = sp.norb;
  return dets.map((det) => {
    const row = new Map();
    const add = (mask, v) => { const j = index.get(mask); if (j !== undefined) row.set(j, (row.get(j) || 0) + v); };
    for (let p = 0; p < m; p++) for (let q = 0; q < m; q++) {
      if (Math.abs(sp.one[p][q]) > 1e-12) for (let s = 0; s < 2; s++) { const r = act(det, [[2 * q + s, false], [2 * p + s, true]]); if (r) add(r[0], sp.one[p][q] * r[1]); }
      for (let r = 0; r < m; r++) for (let s = 0; s < m; s++) {
        const g = sp.two(p, q, r, s);
        if (Math.abs(g) < 1e-12) continue;
        for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
          const x = act(det, [[2 * q + a, false], [2 * s + b, false], [2 * r + b, true], [2 * p + a, true]]);
          if (x) add(x[0], 0.5 * g * x[1]);
        }
      }
    }
    return [...row].filter(([, v]) => Math.abs(v) > 1e-12);
  });
}
const apply = (H, v) => { const out = new Float64Array(v.length); for (let i = 0; i < H.length; i++) for (const [j, x] of H[i]) out[j] += x * v[i]; return out; };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

/** Lanczos with full reorthogonalisation for the lowest eigenpair of a symmetric operator. */
export function lanczos(op, dimension, opts = {}) {
  const max = Math.min(opts.steps ?? 120, dimension);
  let v = opts.start ? Float64Array.from(opts.start) : Float64Array.from({ length: dimension }, (_, i) => Math.sin(i * 12.9898 + 1) + (i === 0 ? 3 : 0));
  const norm = (x) => Math.sqrt(dot(x, x));
  let nv = norm(v); v = v.map(x => x / nv);
  const V = [v], alpha = [], beta = [];
  let value = Infinity, coef = null;
  for (let k = 0; k < max; k++) {
    const w = op(V[k]);
    alpha.push(dot(V[k], w));
    for (let pass = 0; pass < 2; pass++) for (const u of V) { const c = dot(u, w); for (let i = 0; i < w.length; i++) w[i] -= c * u[i]; }
    const b = norm(w);
    const Tm = alpha.map((a, i) => alpha.map((_, j) => (i === j ? a : Math.abs(i - j) === 1 ? beta[Math.min(i, j)] : 0)));
    const e = jacobi(Tm);
    const prev = value; value = e.values[0]; coef = e.vectors[0];
    if (b < 1e-10 || (k > 4 && Math.abs(prev - value) < 1e-11)) break;
    beta.push(b); V.push(w.map(x => x / b));
  }
  const vec = new Float64Array(dimension);
  coef.forEach((c, k) => { for (let i = 0; i < dimension; i++) vec[i] += c * V[k][i]; });
  return { value, vector: vec };
}

// ── variational ─────────────────────────────────────────────────────────────
export function excitations(sp) {
  const nso = 2 * sp.norb, na = Math.ceil(sp.nelec / 2), nb = sp.nelec - na;
  const occ = [], vir = [];
  for (let p = 0; p < nso; p++) ((p >> 1) < (p % 2 ? nb : na) ? occ : vir).push(p);
  const out = [];
  for (const i of occ) for (const a of vir) if (i % 2 === a % 2) out.push({ from: [i], to: [a] });
  for (let x = 0; x < occ.length; x++) for (let y = x + 1; y < occ.length; y++) for (let u = 0; u < vir.length; u++) for (let v = u + 1; v < vir.length; v++) {
    const i = occ[x], j = occ[y], a = vir[u], b = vir[v];
    if ((i % 2) + (j % 2) === (a % 2) + (b % 2)) out.push({ from: [i, j], to: [a, b] });
  }
  return out;
}
/** Sparse generator G = T − T† of one excitation. */
function generator(space, ex) {
  const links = [];
  space.dets.forEach((det, i) => {
    const r = act(det, [...ex.from.map(p => [p, false]), ...ex.to.map(p => [p, true])]);
    if (r) links.push([i, space.index.get(r[0]), r[1]]);
  });
  return links;
}
const applyG = (links, v) => { const out = new Float64Array(v.length); for (const [i, j, s] of links) { out[j] += s * v[i]; out[i] -= s * v[j]; } return out; };
/** exp(θG) exactly: G³ = −G for a single excitation. */
function rotate(v, links, theta) {
  const g = applyG(links, v), g2 = applyG(links, g), s = Math.sin(theta), c = 1 - Math.cos(theta);
  return v.map((x, i) => x + s * g[i] + c * g2[i]);
}
export function optimise(f, x0, opts = {}) {
  let x = x0.slice(), fx = f(x), rate = 1, evals = 1;
  const grad = () => x.map((_, i) => { const a = x.slice(), b = x.slice(); a[i] += 1e-5; b[i] -= 1e-5; evals += 2; return (f(a) - f(b)) / 2e-5; });
  let g = grad(), H = x.map((_, i) => x.map((_, j) => (i === j ? 1 : 0)));
  for (let it = 0; it < (opts.iterations ?? 100) && Math.hypot(...g) > 1e-6; it++) {
    const d = H.map(r => -r.reduce((s, h, j) => s + h * g[j], 0));
    let next, fn;
    for (rate = 1; rate > 1e-8; rate /= 2) { next = x.map((v, i) => v + rate * d[i]); fn = f(next); evals++; if (fn < fx) break; }
    if (!(fn < fx)) break;
    const s = next.map((v, i) => v - x[i]);
    x = next; fx = fn;
    const gn = grad(), y = gn.map((v, i) => v - g[i]); g = gn;
    const sy = dot(s, y);
    if (sy > 1e-12) {           // BFGS update of the inverse Hessian
      const Hy = H.map(r => r.reduce((t, h, j) => t + h * y[j], 0)), yHy = dot(y, Hy);
      H = H.map((r, i) => r.map((h, j) => h + (sy + yHy) * s[i] * s[j] / (sy * sy) - (Hy[i] * s[j] + s[i] * Hy[j]) / sy));
    }
  }
  return { x, value: fx, evaluations: evals, gradientNorm: Math.hypot(...g) };
}

function ansatzRunner(space, Hm, core) {
  const hf = new Float64Array(space.dets.length); hf[0] = 1;
  const state = (gens, theta) => gens.reduce((v, g, k) => rotate(v, g, theta[k]), hf);
  const energy = (v) => dot(v, apply(Hm, v)) + core;
  return { hf, state, energy };
}

export function uccsd(sp, space, Hm) {
  const ex = excitations(sp), gens = ex.map(e => generator(space, e));
  if (ex.length > 250) throw new Error(`UCCSD would need ${ex.length} parameters; reduce the active space`);
  const run = ansatzRunner(space, Hm, sp.core);
  const r = optimise(t => run.energy(run.state(gens, t)), ex.map(() => 0));
  return { energy: r.value, parameters: ex.length, evaluations: r.evaluations, state: run.state(gens, r.x) };
}
export function adaptVqe(sp, space, Hm, opts = {}) {
  const ex = excitations(sp), pool = ex.map(e => generator(space, e)), run = ansatzRunner(space, Hm, sp.core);
  const chosen = [], history = [];
  let theta = [], v = run.hf, energy = run.energy(v);
  for (let it = 0; it < (opts.maxOperators ?? 30) && pool.length; it++) {
    const Hv = apply(Hm, v);
    const grads = pool.map(g => 2 * dot(Hv, applyG(g, v)));
    const k = grads.reduce((b, g, i) => (Math.abs(g) > Math.abs(grads[b]) ? i : b), 0);
    if (Math.abs(grads[k]) < (opts.tolerance ?? 1e-4)) break;
    chosen.push(k);
    const gens = chosen.map(i => pool[i]);
    const r = optimise(t => run.energy(run.state(gens, t)), [...theta, 0]);
    theta = r.x; energy = r.value; v = run.state(gens, theta);
    history.push({ operators: chosen.length, energy, maxGradient: Math.abs(grads[k]), excitation: `${ex[k].from.join(',')} → ${ex[k].to.join(',')}` });
  }
  return { energy, operators: chosen.length, pool: ex.length, history };
}
/** Excited state by variational quantum deflation on the UCCSD ansatz. */
export function vqd(sp, space, Hm, ground, opts = {}) {
  const ex = excitations(sp), gens = ex.map(e => generator(space, e));
  const beta = opts.beta ?? 5;
  let best = null;
  for (let start = 1; start < Math.min(space.dets.length, 5); start++) {
    const ref = new Float64Array(space.dets.length); ref[start] = 1;
    const state = (t) => gens.reduce((v, g, k) => rotate(v, g, t[k]), ref);
    const r = optimise(t => { const v = state(t); return dot(v, apply(Hm, v)) + sp.core + beta * dot(v, ground) ** 2; }, ex.map((_, i) => 0.05 * Math.sin(i + start)));
    const v = state(r.x), e = dot(v, apply(Hm, v)) + sp.core, overlap = Math.abs(dot(v, ground));
    if (overlap < 0.05 && (!best || e < best.energy)) best = { energy: e, overlap };
  }
  return best;
}

// ── fermion → qubit mappings ────────────────────────────────────────────────
function encoding(kind, n) {
  const M = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  if (kind === 'parity') for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) M[i][j] = 1;
  if (kind === 'bravyi-kitaev') for (let i = 0; i < n; i++) { const k = i + 1, low = k & -k; for (let j = k - low; j < k; j++) M[i][j] = 1; }
  const A = M.map((r, i) => [...r, ...r.map((_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) { const p = A.findIndex((r, i) => i >= c && r[c]); [A[c], A[p]] = [A[p], A[c]]; for (let i = 0; i < n; i++) if (i !== c && A[i][c]) A[i] = A[i].map((v, j) => v ^ A[c][j]); }
  return { M, Minv: A.map(r => r.slice(n)) };
}
/** → (mode, create) ↦ PauliSum for a†_mode or a_mode. */
export function ladder(kind, n) {
  const { M, Minv } = encoding(kind, n), cache = new Map();
  const pauli = (x, z) => {
    // X^x Z^z as a labelled Pauli string with its phase (XZ = −iY).
    let label = '', ny = 0;
    for (let q = n - 1; q >= 0; q--) { const a = x[q], b = z[q]; label += a && b ? 'Y' : a ? 'X' : b ? 'Z' : 'I'; if (a && b) ny++; }
    return [label, ny % 4];
  };
  return (mode, create) => {
    const key = `${mode},${create}`;
    if (cache.has(key)) return cache.get(key);
    const U = M.map(r => r[mode]), F = Minv[mode], P = new Array(n).fill(0);
    for (let k = 0; k < mode; k++) for (let q = 0; q < n; q++) P[q] ^= Minv[k][q];
    const sum = new PauliSum(n);
    const term = (z, c) => { const [label, ny] = pauli(U, z); const phase = [[1, 0], [0, -1], [-1, 0], [0, 1]][ny]; sum.addTerm(label, c * phase[0], c * phase[1]); };
    term(P, 0.5);
    term(P.map((v, q) => v ^ F[q]), create ? 0.5 : -0.5);
    cache.set(key, sum);
    return sum;
  };
}

export function qubitHamiltonian(sp, mapping = 'jordan-wigner') {
  const n = 2 * sp.norb;
  if (n > 14) throw new Error(`qubit Hamiltonian is limited to 14 qubits here (${n} needed); reduce the active space`);
  const a = ladder(mapping, n), H = new PauliSum(n);
  H.addTerm('I'.repeat(n), sp.core);
  const acc = (s, c) => { for (const [k, v] of s.terms) H.addTerm(k, v[0] * c, v[1] * c); };
  const pairCache = new Map();
  const pair = (x, cx, y, cy) => { const k = `${x},${cx},${y},${cy}`; if (!pairCache.has(k)) pairCache.set(k, a(x, cx).mul(a(y, cy))); return pairCache.get(k); };
  for (let p = 0; p < sp.norb; p++) for (let q = 0; q < sp.norb; q++) {
    if (Math.abs(sp.one[p][q]) > 1e-10) for (let s = 0; s < 2; s++) acc(pair(2 * p + s, true, 2 * q + s, false), sp.one[p][q]);
    for (let r = 0; r < sp.norb; r++) for (let t = 0; t < sp.norb; t++) {
      const g = sp.two(p, q, r, t);
      if (Math.abs(g) < 1e-10) continue;
      for (let s1 = 0; s1 < 2; s1++) for (let s2 = 0; s2 < 2; s2++) {
        const i = 2 * p + s1, j = 2 * r + s2, k = 2 * t + s2, l = 2 * q + s1;
        if (i === j || k === l) continue;
        acc(pair(i, true, j, true).mul(pair(k, false, l, false)), 0.5 * g);
      }
    }
  }
  return H;
}

/** Lowest eigenvalue of a Hermitian PauliSum by Lanczos on the real embedding (≤ 14 qubits). */
export function pauliGroundState(H, opts = {}) {
  const n = H.n, N = 2 ** n;
  if (n > 16) throw new Error('at most 16 qubits');
  const terms = [...H.terms].map(([label, [re, im]]) => {
    let x = 0, z = 0, ny = 0;
    for (let q = 0; q < n; q++) { const c = label[n - 1 - q]; if (c === 'X' || c === 'Y') x |= 1 << q; if (c === 'Z' || c === 'Y') z |= 1 << q; if (c === 'Y') ny++; }
    const ph = [[1, 0], [0, 1], [-1, 0], [0, -1]][ny % 4];
    return { x, z, re: re * ph[0] - im * ph[1], im: re * ph[1] + im * ph[0] };
  });
  const op = (v) => {
    const out = new Float64Array(2 * N);
    for (const t of terms) for (let i = 0; i < N; i++) {
      let b = i & t.z, par = 0; while (b) { b &= b - 1; par ^= 1; }
      const s = par ? -1 : 1, j = i ^ t.x, r = v[i], m = v[N + i];
      out[j] += s * (t.re * r - t.im * m); out[N + j] += s * (t.re * m + t.im * r);
    }
    return out;
  };
  return lanczos(op, 2 * N, opts).value;
}

// ── drivers ─────────────────────────────────────────────────────────────────
export function solveMolecule(input, opts = {}) {
  const t0 = Date.now();
  const atoms = parseXYZ(MOLECULES[input] || input), charge = opts.charge ?? CHARGE[input] ?? 0;
  const ne = atoms.reduce((s, a) => s + Z[a.el], 0) - charge;
  if (ne < 2) throw new Error('at least two electrons are needed');
  const ints = integrals(atoms), hf = hartreeFock(ints, ne);
  const sp = activeSpace(ints, hf, ne, opts);
  const space = determinantSpace(sp), Hm = hamiltonianMatrix(sp, space);
  const start = new Float64Array(space.dets.length); start[0] = 1;
  for (let i = 1; i < start.length; i++) start[i] = 0.01 * Math.sin(i * 7.7);
  const fci = lanczos(v => apply(Hm, v), space.dets.length, { start });
  const out = {
    basis: 'STO-3G', electrons: ne, charge, basisFunctions: ints.n, activeOrbitals: sp.norb, activeElectrons: sp.nelec, qubits: 2 * sp.norb, determinants: space.dets.length,
    nuclearRepulsion: ints.Enuc, hartreeFock: hf.energy, scfConverged: hf.converged, dipoleDebye: hf.dipoleDebye, orbitalEnergies: hf.orbital,
    fci: fci.value + sp.core, correlation: fci.value + sp.core - hf.energy,
  };
  if (opts.uccsd !== false && excitations(sp).length <= (opts.maxParameters ?? 100)) { const u = uccsd(sp, space, Hm); out.uccsd = u.energy; out.uccsdParameters = u.parameters; }
  if (opts.adapt) out.adapt = adaptVqe(sp, space, Hm);
  if (opts.excited && space.dets.length > 1 && excitations(sp).length <= 40) out.excited = vqd(sp, space, Hm, fci.vector);
  if (opts.mapping && 2 * sp.norb <= 12) {
    const H = qubitHamiltonian(sp, opts.mapping);
    out.hamiltonian = { mapping: opts.mapping, terms: H.terms.size, measurementGroups: H.groups().length, largest: [...H.terms].map(([p, v]) => ({ pauli: p, coefficient: v[0] })).sort((a, b) => Math.abs(b.coefficient) - Math.abs(a.coefficient)).slice(0, 24) };
  }
  out.elapsedMs = Date.now() - t0;
  return out;
}

/** Potential energy curve of a diatomic (or a scaled geometry for larger molecules). */
export function energyScan(input, factors = [0.7, 0.85, 1, 1.15, 1.35, 1.6, 2, 2.5], opts = {}) {
  const atoms = parseXYZ(MOLECULES[input] || input);
  if (atoms.length < 2) throw new Error('a scan needs at least two atoms');
  return factors.map(f => {
    const text = atoms.map((a, i) => { const o = atoms[0].xyz; const p = a.xyz.map((v, k) => o[k] + (i ? f : 0) * (v - o[k])); return `${a.el} ${p.join(' ')}`; }).join('\n');
    const r = solveMolecule(text, { ...opts, charge: opts.charge ?? CHARGE[input] ?? 0 });
    const d = Math.hypot(...atoms[1].xyz.map((v, k) => v - atoms[0].xyz[k])) * f;
    return { factor: f, distance: d, hartreeFock: r.hartreeFock, uccsd: r.uccsd ?? null, fci: r.fci };
  });
}

/** Ising, Heisenberg and Fermi–Hubbard chains as Pauli sums with their ground energies. */
export function modelHamiltonian({ model = 'ising', sites = 6, J = 1, h = 1, U = 4, t = 1, periodic = false } = {}) {
  const n = model === 'hubbard' ? 2 * sites : sites;
  if (sites < 2 || n > 14) throw new Error('2 ≤ sites, and at most 14 qubits (7 Hubbard sites)');
  const H = new PauliSum(n);
  const label = (ops) => { const s = new Array(n).fill('I'); for (const [q, c] of ops) s[n - 1 - q] = c; return s.join(''); };
  const bonds = Array.from({ length: periodic && sites > 2 ? sites : sites - 1 }, (_, i) => [i, (i + 1) % sites]);
  if (model === 'ising') { for (const [a, b] of bonds) H.addTerm(label([[a, 'Z'], [b, 'Z']]), -J); for (let q = 0; q < sites; q++) H.addTerm(label([[q, 'X']]), -h); }
  else if (model === 'heisenberg') { for (const [a, b] of bonds) for (const c of 'XYZ') H.addTerm(label([[a, c], [b, c]]), J); if (h) for (let q = 0; q < sites; q++) H.addTerm(label([[q, 'Z']]), h); }
  else if (model === 'hubbard') {
    const a = ladder('jordan-wigner', n);
    const acc = (s, c) => { for (const [k, v] of s.terms) H.addTerm(k, v[0] * c, v[1] * c); };
    for (const [x, y] of bonds) for (let s = 0; s < 2; s++) { acc(a(2 * x + s, true).mul(a(2 * y + s, false)), -t); acc(a(2 * y + s, true).mul(a(2 * x + s, false)), -t); }
    for (let i = 0; i < sites; i++) acc(a(2 * i, true).mul(a(2 * i, false)).mul(a(2 * i + 1, true).mul(a(2 * i + 1, false))), U);
  } else throw new Error(`unknown model "${model}"`);
  return { model, qubits: n, terms: H.terms.size, measurementGroups: H.groups().length, groundEnergy: pauliGroundState(H), hamiltonian: H.toObject() };
}
