/**
 * src/core/statevector.js — exact dense state-vector simulator.
 *
 * State: Float64Array(2 * 2^n), interleaved (re, im), little-endian basis index.
 * Memory is 16 bytes per amplitude: 20 qubits = 16 MiB, 24 = 256 MiB, 26 = 1 GiB.
 * `MAX_QUBITS` is a hard guard so that nothing here ever pretends to hold a
 * state it cannot hold; larger structured circuits go to the stabilizer / MPS /
 * sparse backends through the planner.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit, bitstring } from './circuit.js';
import { gateDef, resolveOp } from './gates.js';
import { rng, zeros } from './linalg.js';

export const MAX_QUBITS = 26;

export class SimulationError extends Error {}

export function zeroState(n) {
  if (n > MAX_QUBITS) throw new SimulationError(`Dense state vector limited to ${MAX_QUBITS} qubits (requested ${n}): ${n} qubits would need ${fmtBytes(16 * Math.pow(2, n))}.`);
  const st = new Float64Array(2 * (1 << n));
  st[0] = 1;
  return st;
}

export function fmtBytes(b) {
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB', 'ZiB', 'YiB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b >= 100 ? b.toFixed(0) : b.toFixed(1)} ${u[i]}`;
}

// ── kernels ──────────────────────────────────────────────────────────────────
/** Apply a 2×2 matrix `m` to qubit `t`, on the subspace where all bits in `cmask` are 1. */
export function apply1(st, n, t, m, cmask = 0) {
  const N = 1 << n, bit = 1 << t;
  const m00r = m[0], m00i = m[1], m01r = m[2], m01i = m[3], m10r = m[4], m10i = m[5], m11r = m[6], m11i = m[7];
  const diag = m01r === 0 && m01i === 0 && m10r === 0 && m10i === 0;
  for (let base = 0; base < N; base += bit << 1) {
    for (let k = 0; k < bit; k++) {
      const i0 = base | k;
      if ((i0 & cmask) !== cmask) continue;
      const a = 2 * i0, b = 2 * (i0 | bit);
      const ar = st[a], ai = st[a + 1], br = st[b], bi = st[b + 1];
      if (diag) {
        st[a] = m00r * ar - m00i * ai; st[a + 1] = m00r * ai + m00i * ar;
        st[b] = m11r * br - m11i * bi; st[b + 1] = m11r * bi + m11i * br;
      } else {
        st[a] = m00r * ar - m00i * ai + m01r * br - m01i * bi;
        st[a + 1] = m00r * ai + m00i * ar + m01r * bi + m01i * br;
        st[b] = m10r * ar - m10i * ai + m11r * br - m11i * bi;
        st[b + 1] = m10r * ai + m10i * ar + m11r * bi + m11i * br;
      }
    }
  }
}

/** Apply a 2^k × 2^k matrix to `targets` (targets[j] is local bit j), controlled on `cmask`. */
export function applyK(st, n, targets, m, cmask = 0) {
  const k = targets.length;
  if (k === 1) return apply1(st, n, targets[0], m, cmask);
  const N = 1 << n, d = 1 << k;
  let tmask = 0;
  for (const t of targets) tmask |= 1 << t;
  const offs = new Int32Array(d);
  for (let j = 0; j < d; j++) { let o = 0; for (let b = 0; b < k; b++) if (j & (1 << b)) o |= 1 << targets[b]; offs[j] = o; }
  const tr = new Float64Array(d), ti = new Float64Array(d);
  for (let i = 0; i < N; i++) {
    if (i & tmask) continue;
    if ((i & cmask) !== cmask) continue;
    for (let j = 0; j < d; j++) { const idx = 2 * (i | offs[j]); tr[j] = st[idx]; ti[j] = st[idx + 1]; }
    for (let r = 0; r < d; r++) {
      let sr = 0, si = 0;
      const row = 2 * r * d;
      for (let c = 0; c < d; c++) {
        const mr = m[row + 2 * c], mi = m[row + 2 * c + 1];
        if (mr === 0 && mi === 0) continue;
        sr += mr * tr[c] - mi * ti[c];
        si += mr * ti[c] + mi * tr[c];
      }
      const idx = 2 * (i | offs[r]);
      st[idx] = sr; st[idx + 1] = si;
    }
  }
}

/** Apply a unitary op (numeric params) in place. */
export function applyOp(st, n, op) {
  const { targets, controls, u } = resolveOp(op);
  let cmask = 0;
  for (const c of controls) cmask |= 1 << c;
  applyK(st, n, targets, u, cmask);
}

export function probabilityOfOne(st, n, q) {
  const N = 1 << n, bit = 1 << q;
  let p = 0;
  for (let i = 0; i < N; i++) if (i & bit) p += st[2 * i] * st[2 * i] + st[2 * i + 1] * st[2 * i + 1];
  return p;
}

/** Project qubit q onto `outcome` and renormalise. Returns the probability of that outcome. */
export function collapse(st, n, q, outcome) {
  const N = 1 << n, bit = 1 << q;
  const p1 = probabilityOfOne(st, n, q);
  const p = outcome ? p1 : 1 - p1;
  const s = p > 0 ? 1 / Math.sqrt(p) : 0;
  for (let i = 0; i < N; i++) {
    if (((i & bit) !== 0) === !!outcome) { st[2 * i] *= s; st[2 * i + 1] *= s; }
    else { st[2 * i] = 0; st[2 * i + 1] = 0; }
  }
  return p;
}

export function probabilities(st) {
  const N = st.length / 2;
  const p = new Float64Array(N);
  for (let i = 0; i < N; i++) p[i] = st[2 * i] * st[2 * i] + st[2 * i + 1] * st[2 * i + 1];
  return p;
}

export function norm2(st) { let s = 0; for (let i = 0; i < st.length; i++) s += st[i] * st[i]; return s; }

function applyPhase(st, phase) {
  if (!phase) return;
  const c = Math.cos(phase), s = Math.sin(phase);
  for (let i = 0; i < st.length; i += 2) { const r = st[i], im = st[i + 1]; st[i] = r * c - im * s; st[i + 1] = r * s + im * c; }
}

function condHolds(cond, clreg) {
  if (!cond) return true;
  let v = 0;
  cond.bits.forEach((b, j) => { if (clreg[b]) v |= 1 << j; });
  return v === cond.value;
}

/** Does the circuit need per-shot trajectories (mid-circuit measurement, reset or feed-forward)? */
export function isDynamic(circuit) {
  const measured = new Set();
  for (const op of circuit.ops) {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') continue;
    if (op.cond) return true;
    if (g.kind === 'reset') return true;
    const qs = [...op.qubits, ...(op.controls || [])];
    if (g.kind === 'measure') { if (measured.has(op.qubits[0])) return true; measured.add(op.qubits[0]); continue; }
    if (qs.some(q => measured.has(q))) return true;
  }
  return false;
}

/**
 * Run the unitary part of a (bound, expanded) circuit once.
 * Measurements are NOT applied (they are terminal in a static circuit);
 * returns the final state and the qubit→clbit measurement map.
 */
export function evolve(circuit, opts = {}) {
  const c = prepare(circuit, opts.params);
  const n = c.qubits;
  const st = opts.initial ? Float64Array.from(opts.initial) : zeroState(n);
  const measureMap = [];
  const upto = opts.upto ?? c.ops.length;
  for (let i = 0; i < upto; i++) {
    const op = c.ops[i];
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') continue;
    if (g.kind === 'measure') { measureMap.push([op.qubits[0], op.clbits[0]]); continue; }
    if (g.kind === 'reset' || op.cond) throw new SimulationError('evolve() needs a static circuit; use run() for mid-circuit measurement, reset or feed-forward.');
    applyOp(st, n, op);
  }
  applyPhase(st, c.phase);
  return { state: st, measureMap, qubits: n, clbits: c.clbits };
}

/** One stochastic trajectory of a dynamic circuit. Returns { state, clreg }. */
export function trajectory(circuit, rand, opts = {}) {
  const c = opts.prepared ? circuit : prepare(circuit, opts.params);
  const n = c.qubits;
  const st = zeroState(n);
  const clreg = new Uint8Array(Math.max(1, c.clbits));
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') continue;
    if (!condHolds(op.cond, clreg)) continue;
    if (g.kind === 'measure') {
      const q = op.qubits[0];
      const out = rand() < probabilityOfOne(st, n, q) ? 1 : 0;
      collapse(st, n, q, out);
      clreg[op.clbits[0]] = out;
    } else if (g.kind === 'reset') {
      const q = op.qubits[0];
      const out = rand() < probabilityOfOne(st, n, q) ? 1 : 0;
      collapse(st, n, q, out);
      if (out) apply1(st, n, q, gateDef('x').u([]));
    } else applyOp(st, n, op);
  }
  applyPhase(st, c.phase);
  return { state: st, clreg };
}

function prepare(circuit, params) {
  const c = Circuit.from(circuit);
  c.validate();
  const bound = c.bind(params || {});
  return bound;
}

/** Sample `shots` indices from a probability vector (cumulative + binary search). */
export function sampleIndices(probs, shots, rand) {
  const N = probs.length;
  const cdf = new Float64Array(N);
  let acc = 0;
  for (let i = 0; i < N; i++) { acc += probs[i]; cdf[i] = acc; }
  const out = new Int32Array(shots);
  for (let s = 0; s < shots; s++) {
    const r = rand() * acc;
    let lo = 0, hi = N - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] > r) hi = mid; else lo = mid + 1; }
    out[s] = lo;
  }
  return out;
}

/**
 * Full run: counts over the classical register.
 *
 * opts: { shots=1024, seed=1, params={}, returnState=true }
 * Returns {
 *   backend:'statevector', qubits, clbits, shots, dynamic,
 *   state: Float64Array | null   (final state of the static circuit, or of the first trajectory when dynamic),
 *   probabilities: Float64Array | null (over qubit basis states; static circuits only),
 *   counts: { "<clbit string, clbit 0 rightmost>": n }   (empty when the circuit has no measurements),
 *   measured: boolean, elapsedMs
 * }
 */
export function run(circuit, opts = {}) {
  const t0 = now();
  const shots = opts.shots ?? 1024;
  const rand = rng(opts.seed ?? 1);
  const c = prepare(circuit, opts.params);
  const dynamic = isDynamic(c);
  const counts = {};
  let state = null, probs = null, measured = false;
  if (!dynamic) {
    const ev = evolve(c);
    state = ev.state;
    probs = probabilities(state);
    measured = ev.measureMap.length > 0;
    if (measured && shots > 0) {
      const idx = sampleIndices(probs, shots, rand);
      // Build keys as bit arrays so registers wider than 31 classical bits stay correct.
      const tally = new Map();
      const bits = new Uint8Array(c.clbits);
      for (let s = 0; s < shots; s++) {
        bits.fill(0);
        for (const [q, b] of ev.measureMap) bits[b] = (idx[s] >>> q) & 1;
        let key = '';
        for (let b = c.clbits - 1; b >= 0; b--) key += bits[b] ? '1' : '0';
        tally.set(key, (tally.get(key) || 0) + 1);
      }
      for (const [key, k] of tally) counts[key] = k;
    }
  } else {
    measured = true;
    const tally = new Map();
    for (let s = 0; s < Math.max(1, shots); s++) {
      const tr = trajectory(c, rand, { prepared: true });
      if (s === 0) state = tr.state;
      let key = '';
      for (let b = c.clbits - 1; b >= 0; b--) key += tr.clreg[b] ? '1' : '0';
      tally.set(key, (tally.get(key) || 0) + 1);
    }
    for (const [k, v] of tally) counts[k] = v;
  }
  return { backend: 'statevector', qubits: c.qubits, clbits: c.clbits, shots, dynamic, state, probabilities: probs, counts, measured, elapsedMs: now() - t0 };
}

/** Full unitary of a static, measurement-free circuit (n ≤ 12). Column j = U|j⟩. */
export function unitary(circuit, params) {
  const c = prepare(circuit, params);
  const n = c.qubits;
  if (n > 12) throw new SimulationError(`Unitary matrix limited to 12 qubits (requested ${n}).`);
  const d = 1 << n;
  const u = zeros(d);
  const ops = c.ops.filter(op => { const k = gateDef(op.gate).kind; return k !== 'barrier' && k !== 'delay' && k !== 'measure'; });
  for (const op of ops) if (gateDef(op.gate).kind !== 'unitary' || op.cond) throw new SimulationError('Circuit is not unitary (reset or classical control present).');
  for (let j = 0; j < d; j++) {
    const st = new Float64Array(2 * d);
    st[2 * j] = 1;
    for (const op of ops) applyOp(st, n, op);
    applyPhase(st, c.phase);
    for (let i = 0; i < d; i++) { u[2 * (i * d + j)] = st[2 * i]; u[2 * (i * d + j) + 1] = st[2 * i + 1]; }
  }
  return u;
}

// ── observables ──────────────────────────────────────────────────────────────
/**
 * ⟨ψ| P |ψ⟩ for a Pauli string. The string is written like a bit string:
 * the LAST character acts on qubit 0 ("ZI" = Z on qubit 1). Returns a real number.
 */
export function expectationPauli(st, n, pauli) {
  if (pauli.length !== n) throw new SimulationError(`Pauli string "${pauli}" must have ${n} characters`);
  let xmask = 0, zmask = 0, ny = 0;
  for (let q = 0; q < n; q++) {
    const ch = pauli[n - 1 - q].toUpperCase();
    if (ch === 'X') xmask |= 1 << q;
    else if (ch === 'Z') zmask |= 1 << q;
    else if (ch === 'Y') { xmask |= 1 << q; zmask |= 1 << q; ny++; }
    else if (ch !== 'I') throw new SimulationError(`Bad Pauli character "${ch}"`);
  }
  // P|i> = i^{ny} (-1)^{popcount(i & zmask)} |i ^ xmask>
  const N = 1 << n;
  let re = 0, im = 0;
  for (let i = 0; i < N; i++) {
    const j = i ^ xmask;
    const sign = parity(i & zmask) ? -1 : 1;
    // <j| contributes conj(psi_j) * sign * psi_i
    const ar = st[2 * j], ai = -st[2 * j + 1], br = st[2 * i] * sign, bi = st[2 * i + 1] * sign;
    re += ar * br - ai * bi; im += ar * bi + ai * br;
  }
  // multiply by i^{ny}
  const k = ((ny % 4) + 4) % 4;
  return k === 0 ? re : k === 1 ? -im : k === 2 ? -re : im;
}

/** ⟨H⟩ for a Pauli sum { "ZZ": 0.5, "XI": -1.2, ... }. */
export function expectation(st, n, observable) {
  let e = 0;
  for (const [p, coeff] of Object.entries(observable)) e += coeff * expectationPauli(st, n, p);
  return e;
}

function parity(x) { x ^= x >> 16; x ^= x >> 8; x ^= x >> 4; x &= 0xf; return (0x6996 >> x) & 1; }

/** Single-qubit reduced density matrix → Bloch vector {x,y,z} and purity. */
export function blochVector(st, n, q) {
  const N = 1 << n, bit = 1 << q;
  let p0 = 0, p1 = 0, cr = 0, ci = 0; // rho01 = sum conj(a_{..1..})? see below
  for (let i = 0; i < N; i++) {
    if (i & bit) continue;
    const ar = st[2 * i], ai = st[2 * i + 1], br = st[2 * (i | bit)], bi = st[2 * (i | bit) + 1];
    p0 += ar * ar + ai * ai; p1 += br * br + bi * bi;
    // rho_01 = sum a * conj(b)
    cr += ar * br + ai * bi; ci += ai * br - ar * bi;
  }
  const x = 2 * cr, y = -2 * ci, z = p0 - p1;
  return { x, y, z, purity: 0.5 * (1 + x * x + y * y + z * z), p1 };
}

/** Reduced density matrix of a subset of qubits (≤ 8), as a 2^k × 2^k complex matrix. */
export function reducedDensity(st, n, qubits) {
  const k = qubits.length;
  if (k > 8) throw new SimulationError('Reduced density matrix limited to 8 qubits');
  const d = 1 << k, N = 1 << n;
  let mask = 0;
  for (const q of qubits) mask |= 1 << q;
  const rho = zeros(d);
  const local = (i) => { let v = 0; for (let b = 0; b < k; b++) if (i & (1 << qubits[b])) v |= 1 << b; return v; };
  const offs = new Int32Array(d);
  for (let j = 0; j < d; j++) { let o = 0; for (let b = 0; b < k; b++) if (j & (1 << b)) o |= 1 << qubits[b]; offs[j] = o; }
  for (let i = 0; i < N; i++) {
    if (i & mask) continue;
    for (let r = 0; r < d; r++) {
      const ar = st[2 * (i | offs[r])], ai = st[2 * (i | offs[r]) + 1];
      if (ar === 0 && ai === 0) continue;
      for (let c = 0; c < d; c++) {
        const br = st[2 * (i | offs[c])], bi = st[2 * (i | offs[c]) + 1];
        rho[2 * (r * d + c)] += ar * br + ai * bi;
        rho[2 * (r * d + c) + 1] += ai * br - ar * bi;
      }
    }
  }
  void local;
  return rho;
}

/** Von Neumann entanglement entropy (bits) of one qubit with the rest. */
export function qubitEntropy(st, n, q) {
  const { x, y, z } = blochVector(st, n, q);
  const r = Math.min(1, Math.hypot(x, y, z));
  const l1 = (1 + r) / 2, l2 = (1 - r) / 2;
  const h = (l) => (l > 1e-15 ? -l * Math.log2(l) : 0);
  return h(l1) + h(l2);
}

/** |⟨a|b⟩|² */
export function stateFidelity(a, b) {
  let re = 0, im = 0;
  for (let i = 0; i < a.length; i += 2) { re += a[i] * b[i] + a[i + 1] * b[i + 1]; im += a[i] * b[i + 1] - a[i + 1] * b[i]; }
  return re * re + im * im;
}

/**
 * Data for the Q-sphere: one node per basis state with non-negligible amplitude.
 * Latitude is set by Hamming weight (|0…0⟩ at the north pole, |1…1⟩ at the south),
 * nodes of equal weight are spread evenly in longitude, radius ∝ sqrt(probability),
 * colour = phase relative to the largest-amplitude state.
 */
export function qsphere(st, n, eps = 1e-6) {
  const N = 1 << n;
  let best = 0, bestP = -1;
  for (let i = 0; i < N; i++) { const p = st[2 * i] * st[2 * i] + st[2 * i + 1] * st[2 * i + 1]; if (p > bestP) { bestP = p; best = i; } }
  const ref = Math.atan2(st[2 * best + 1], st[2 * best]);
  const byWeight = new Map();
  for (let i = 0; i < N; i++) { const w = popcount(i); if (!byWeight.has(w)) byWeight.set(w, 0); }
  const binom = (a, b) => { let r = 1; for (let i = 1; i <= b; i++) r = (r * (a - b + i)) / i; return Math.round(r); };
  const seen = new Map();
  const nodes = [];
  for (let i = 0; i < N; i++) {
    const w = popcount(i);
    const rank = seen.get(w) || 0; seen.set(w, rank + 1);
    const p = st[2 * i] * st[2 * i] + st[2 * i + 1] * st[2 * i + 1];
    if (p < eps) continue;
    const total = binom(n, w);
    const theta = n === 0 ? 0 : (Math.PI * w) / n;         // polar angle from north pole
    const phi = total > 1 ? (2 * Math.PI * rank) / total : 0;
    let phase = Math.atan2(st[2 * i + 1], st[2 * i]) - ref;
    phase = ((phase % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (2 * Math.PI - phase < 1e-9) phase = 0;
    nodes.push({ index: i, label: bitstring(i, n), weight: w, probability: p, phase, x: Math.sin(theta) * Math.cos(phi), y: Math.sin(theta) * Math.sin(phi), z: Math.cos(theta) });
  }
  return nodes;
}

function popcount(x) { let c = 0; while (x) { x &= x - 1; c++; } return c; }
function now() { return (typeof performance !== 'undefined' ? performance.now() : Date.now()); }

/** Convenience used by the composer's "inspect" mode: state after each of the first k ops. */
export function prefixStates(circuit, params) {
  const c = prepare(circuit, params);
  if (isDynamic(c)) throw new SimulationError('Step-through of dynamic circuits uses trajectories; not available in prefix mode.');
  const n = c.qubits;
  const st = zeroState(n);
  const out = [Float64Array.from(st)];
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (g.kind === 'unitary') applyOp(st, n, op);
    out.push(Float64Array.from(st));
  }
  return out;
}
