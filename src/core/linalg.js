/**
 * src/core/linalg.js — small dense complex linear algebra.
 *
 * A complex d×d matrix is a Float64Array of length 2*d*d, row-major,
 * interleaved (re, im). A complex vector of length d is a Float64Array(2*d).
 * Everything here is O(d^3) at worst and meant for gate-sized matrices
 * (d ≤ 2^10 or so), not for state vectors.
 *
 * Isomorphic: runs in the browser and in Node.
 */

export function zeros(d) { return new Float64Array(2 * d * d); }

export function identity(d) {
  const m = zeros(d);
  for (let i = 0; i < d; i++) m[2 * (i * d + i)] = 1;
  return m;
}

/** Build a matrix from a flat row-major list whose entries are numbers or [re, im]. */
export function cmat(d, vals) {
  if (vals.length !== d * d) throw new Error(`cmat: expected ${d * d} entries, got ${vals.length}`);
  const m = zeros(d);
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (typeof v === 'number') m[2 * i] = v;
    else { m[2 * i] = v[0]; m[2 * i + 1] = v[1]; }
  }
  return m;
}

export function dim(m) { return Math.round(Math.sqrt(m.length / 2)); }

export function mul(a, b) {
  const d = dim(a);
  const out = zeros(d);
  for (let i = 0; i < d; i++) {
    for (let k = 0; k < d; k++) {
      const ar = a[2 * (i * d + k)], ai = a[2 * (i * d + k) + 1];
      if (ar === 0 && ai === 0) continue;
      for (let j = 0; j < d; j++) {
        const br = b[2 * (k * d + j)], bi = b[2 * (k * d + j) + 1];
        out[2 * (i * d + j)] += ar * br - ai * bi;
        out[2 * (i * d + j) + 1] += ar * bi + ai * br;
      }
    }
  }
  return out;
}

export function dagger(a) {
  const d = dim(a);
  const out = zeros(d);
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    out[2 * (j * d + i)] = a[2 * (i * d + j)];
    out[2 * (j * d + i) + 1] = -a[2 * (i * d + j) + 1];
  }
  return out;
}

export function scale(a, re, im = 0) {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i += 2) {
    out[i] = a[i] * re - a[i + 1] * im;
    out[i + 1] = a[i] * im + a[i + 1] * re;
  }
  return out;
}

export function add(a, b, sb = 1) {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] + sb * b[i];
  return out;
}

/**
 * Kronecker product with the *low* factor first: kronLow(A, B) acts with A on
 * the low index bits and B on the high bits (little-endian qubit order), i.e.
 * result[(iB*dA + iA), (jB*dA + jA)] = B[iB,jB] * A[iA,jA].
 */
export function kronLow(a, b) {
  const da = dim(a), db = dim(b), d = da * db;
  const out = zeros(d);
  for (let ib = 0; ib < db; ib++) for (let jb = 0; jb < db; jb++) {
    const br = b[2 * (ib * db + jb)], bi = b[2 * (ib * db + jb) + 1];
    if (br === 0 && bi === 0) continue;
    for (let ia = 0; ia < da; ia++) for (let ja = 0; ja < da; ja++) {
      const ar = a[2 * (ia * da + ja)], ai = a[2 * (ia * da + ja) + 1];
      const r = ib * da + ia, c = jb * da + ja;
      out[2 * (r * d + c)] = ar * br - ai * bi;
      out[2 * (r * d + c) + 1] = ar * bi + ai * br;
    }
  }
  return out;
}

/** Controlled version of U with `nc` control qubits on the LOW index bits. */
export function controlled(u, nc = 1) {
  const du = dim(u), dc = 1 << nc, d = du * dc;
  const out = identity(d);
  const all = dc - 1;
  for (let iu = 0; iu < du; iu++) for (let ju = 0; ju < du; ju++) {
    const r = iu * dc + all, c = ju * dc + all;
    out[2 * (r * d + c)] = u[2 * (iu * du + ju)];
    out[2 * (r * d + c) + 1] = u[2 * (iu * du + ju) + 1];
  }
  return out;
}

export function trace(a) {
  const d = dim(a);
  let re = 0, im = 0;
  for (let i = 0; i < d; i++) { re += a[2 * (i * d + i)]; im += a[2 * (i * d + i) + 1]; }
  return [re, im];
}

export function frobeniusDistance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - b[i]; s += x * x; }
  return Math.sqrt(s);
}

export function isUnitary(a, tol = 1e-9) {
  const d = dim(a);
  return frobeniusDistance(mul(dagger(a), a), identity(d)) < tol * d;
}

/**
 * Compare two unitaries up to a global phase.
 * Returns { equal, phase, distance } where phase is arg of the factor e^{iφ}
 * with a ≈ e^{iφ} b, and distance is the Frobenius norm of a - e^{iφ} b.
 */
export function equalUpToPhase(a, b, tol = 1e-7) {
  if (a.length !== b.length) return { equal: false, phase: 0, distance: Infinity };
  // tr(b† a) = e^{iφ} d when a = e^{iφ} b
  let re = 0, im = 0;
  for (let i = 0; i < a.length; i += 2) {
    re += b[i] * a[i] + b[i + 1] * a[i + 1];
    im += b[i] * a[i + 1] - b[i + 1] * a[i];
  }
  const mag = Math.hypot(re, im);
  if (mag < 1e-12) return { equal: false, phase: 0, distance: frobeniusDistance(a, b) };
  const pr = re / mag, pi = im / mag;
  const distance = frobeniusDistance(a, scale(b, pr, pi));
  return { equal: distance < tol * Math.max(1, dim(a)), phase: Math.atan2(pi, pr), distance };
}

/** Process fidelity |tr(a† b)|² / d² between two unitaries. */
export function processFidelity(a, b) {
  const d = dim(a);
  let re = 0, im = 0;
  for (let i = 0; i < a.length; i += 2) {
    re += a[i] * b[i] + a[i + 1] * b[i + 1];
    im += a[i] * b[i + 1] - a[i + 1] * b[i];
  }
  return (re * re + im * im) / (d * d);
}

/**
 * ZYZ Euler decomposition of a 2×2 unitary:
 *   U = e^{iα} · Rz(φ) · Ry(θ) · Rz(λ)
 * Returns { theta, phi, lam, phase:α }. Equivalent to U = e^{i(α-(φ+λ)/2)} u(θ,φ,λ).
 */
export function zyz(u) {
  const a = [u[0], u[1]], b = [u[2], u[3]], c = [u[4], u[5]], dd = [u[6], u[7]];
  // det = ad - bc
  const detRe = a[0] * dd[0] - a[1] * dd[1] - (b[0] * c[0] - b[1] * c[1]);
  const detIm = a[0] * dd[1] + a[1] * dd[0] - (b[0] * c[1] + b[1] * c[0]);
  const alpha = 0.5 * Math.atan2(detIm, detRe);
  // V = e^{-iα} U is in SU(2): V = [[cos(θ/2) e^{-i(φ+λ)/2}, -sin(θ/2) e^{-i(φ-λ)/2}],[sin(θ/2) e^{i(φ-λ)/2}, cos(θ/2) e^{i(φ+λ)/2}]]
  const cr = Math.cos(-alpha), ci = Math.sin(-alpha);
  const v00 = [a[0] * cr - a[1] * ci, a[0] * ci + a[1] * cr];
  const v10 = [c[0] * cr - c[1] * ci, c[0] * ci + c[1] * cr];
  const v11 = [dd[0] * cr - dd[1] * ci, dd[0] * ci + dd[1] * cr];
  const theta = 2 * Math.atan2(Math.hypot(v10[0], v10[1]), Math.hypot(v00[0], v00[1]));
  let sum, diff; // sum = φ+λ, diff = φ-λ
  if (Math.hypot(v00[0], v00[1]) > 1e-12) sum = 2 * Math.atan2(v11[1], v11[0]); else sum = 0;
  if (Math.hypot(v10[0], v10[1]) > 1e-12) diff = 2 * Math.atan2(v10[1], v10[0]); else diff = 0;
  const phi = (sum + diff) / 2, lam = (sum - diff) / 2;
  return { theta, phi, lam, phase: alpha };
}

/** Format a complex number compactly. */
export function fmtComplex(re, im, digits = 3) {
  const z = (x) => (Math.abs(x) < 0.5 * Math.pow(10, -digits) ? 0 : x);
  re = z(re); im = z(im);
  const f = (x) => String(Number(x.toFixed(digits)));
  if (im === 0) return f(re);
  if (re === 0) return (im === 1 ? 'i' : im === -1 ? '-i' : f(im) + 'i');
  return `${f(re)}${im < 0 ? '-' : '+'}${f(Math.abs(im))}i`;
}

/** Seeded PRNG (mulberry32). Returns a function producing floats in [0,1). */
export function rng(seed = 1) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
