/**
 * src/core/sim_sparse.js — sparse state-vector simulator.
 *
 * Stores only the non-zero amplitudes, as a Map from basis index (a BigInt, so
 * registers wider than 32 or 53 qubits work) to a slot in an amplitude array.
 * Exact, and cheap whenever the state has few non-zero amplitudes: GHZ and W
 * states, basis-state arithmetic, oracles on a handful of superposed inputs,
 * on any number of qubits. It is the wrong tool for states that spread over
 * the whole basis (a layer of Hadamards on n qubits has 2^n amplitudes): the
 * `maxAmplitudes` guard (default 2^20) then throws instead of grinding on.
 *
 * Amplitudes smaller than 1e-14 in magnitude after a gate are treated as
 * destructive-interference zeros and dropped; the dropped weight is reported
 * as `prunedWeight` (normally ~1e-30 or exactly 0).
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef, resolveOp } from './gates.js';
import { rng } from './linalg.js';
import { isDynamic } from './statevector.js';

export const DEFAULT_MAX_AMPLITUDES = 1 << 20;
const PRUNE_BELOW = 1e-28;   // |amplitude|² below this is dropped

export class SparseError extends Error {
  constructor(message) { super(message); this.name = 'SparseError'; }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function prepare(circuit, params) {
  const c = Circuit.from(circuit);
  c.validate();
  return c.bind(params || {});
}

/** Sparse state: `index` maps basis index (BigInt) → slot; amplitude of slot s is (amps[2s], amps[2s+1]). */
export class SparseState {
  /** @param {number} n qubits; starts in |0…0⟩ */
  constructor(n) {
    this.n = n;
    this.index = new Map([[0n, 0]]);
    this.amps = new Float64Array(8);
    this.amps[0] = 1;
    this.prunedWeight = 0;
    this.peak = 1;
  }
  get size() { return this.index.size; }
}

function describeOp(op, position) {
  return `op ${position} (${op.gate} on [${[...op.qubits, ...(op.controls || [])].join(', ')}])`;
}

/**
 * Apply a unitary circuit op (numeric params) in place.
 * @param {SparseState} state
 * @param {object} op
 * @param {{ maxAmplitudes?: number, position?: number }} [opts]
 */
export function applyOp(state, op, opts = {}) {
  const maxAmplitudes = opts.maxAmplitudes ?? DEFAULT_MAX_AMPLITUDES;
  const { targets, controls, u } = resolveOp(op);
  const k = targets.length, d = 1 << k;
  let cmask = 0n, tmask = 0n;
  for (const q of controls) cmask |= 1n << BigInt(q);
  const tbits = targets.map(t => 1n << BigInt(t));
  for (const b of tbits) tmask |= b;
  const offsets = new Array(d);
  for (let j = 0; j < d; j++) { let o = 0n; for (let b = 0; b < k; b++) if (j & (1 << b)) o |= tbits[b]; offsets[j] = o; }
  const local = (key) => { let j = 0; for (let b = 0; b < k; b++) if (key & tbits[b]) j |= 1 << b; return j; };
  let diagonal = true;
  for (let r = 0; r < d && diagonal; r++) for (let c = 0; c < d; c++) if (r !== c && (u[2 * (r * d + c)] !== 0 || u[2 * (r * d + c) + 1] !== 0)) { diagonal = false; break; }
  const amps = state.amps;
  if (diagonal) {
    for (const [key, slot] of state.index) {
      if ((key & cmask) !== cmask) continue;
      const j = local(key), mr = u[2 * (j * d + j)], mi = u[2 * (j * d + j) + 1];
      const ar = amps[2 * slot], ai = amps[2 * slot + 1];
      amps[2 * slot] = mr * ar - mi * ai; amps[2 * slot + 1] = mr * ai + mi * ar;
    }
    return;
  }
  // general gate: rebuild the map
  const next = new Map();
  let out = new Float64Array(Math.max(8, 2 * state.index.size * 2)), used = 0;
  const hardCap = 2 * maxAmplitudes;   // interference may shrink the support again, so allow some slack while building
  const add = (key, re, im) => {
    const slot = next.get(key);
    if (slot !== undefined) { out[2 * slot] += re; out[2 * slot + 1] += im; return; }
    if (used >= hardCap) {
      throw new SparseError(`Sparse state exceeded ${maxAmplitudes} non-zero amplitudes at ${describeOp(op, opts.position ?? '?')}. This state is not sparse; use the statevector backend (≤ 26 qubits) or the MPS backend, or raise maxAmplitudes.`);
    }
    if (2 * used >= out.length) { const grown = new Float64Array(out.length * 2); grown.set(out); out = grown; }
    next.set(key, used); out[2 * used] = re; out[2 * used + 1] = im; used++;
  };
  for (const [key, slot] of state.index) {
    const ar = amps[2 * slot], ai = amps[2 * slot + 1];
    if ((key & cmask) !== cmask) { add(key, ar, ai); continue; }
    const j = local(key), base = key & ~tmask;
    for (let r = 0; r < d; r++) {
      const mr = u[2 * (r * d + j)], mi = u[2 * (r * d + j) + 1];
      if (mr === 0 && mi === 0) continue;
      add(base | offsets[r], mr * ar - mi * ai, mr * ai + mi * ar);
    }
  }
  // drop interference zeros
  let tiny = 0;
  for (let s = 0; s < used; s++) if (out[2 * s] * out[2 * s] + out[2 * s + 1] * out[2 * s + 1] < PRUNE_BELOW) tiny++;
  if (tiny) {
    const kept = new Map(), compact = new Float64Array(Math.max(8, 2 * (used - tiny)));
    let w = 0;
    for (const [key, slot] of next) {
      const re = out[2 * slot], im = out[2 * slot + 1], p = re * re + im * im;
      if (p < PRUNE_BELOW) { state.prunedWeight += p; continue; }
      kept.set(key, w); compact[2 * w] = re; compact[2 * w + 1] = im; w++;
    }
    state.index = kept; state.amps = compact;
  } else { state.index = next; state.amps = out; }
  if (state.index.size > maxAmplitudes) {
    throw new SparseError(`Sparse state has ${state.index.size} non-zero amplitudes after ${describeOp(op, opts.position ?? '?')}, more than maxAmplitudes = ${maxAmplitudes}. This state is not sparse; use the statevector backend (≤ 26 qubits) or the MPS backend, or raise maxAmplitudes.`);
  }
  if (state.index.size > state.peak) state.peak = state.index.size;
}

function probabilityOfOne(state, q) {
  const bit = 1n << BigInt(q);
  let p = 0, total = 0;
  for (const [key, slot] of state.index) {
    const w = state.amps[2 * slot] * state.amps[2 * slot] + state.amps[2 * slot + 1] * state.amps[2 * slot + 1];
    total += w;
    if (key & bit) p += w;
  }
  return p / total;
}

/** Project qubit q onto `outcome`, renormalise, and optionally flip it to 0 afterwards (reset). */
function collapse(state, q, outcome, flipToZero) {
  const bit = 1n << BigInt(q);
  const next = new Map(), out = new Float64Array(Math.max(8, 2 * state.index.size));
  let used = 0, weight = 0;
  for (const [key, slot] of state.index) {
    if (((key & bit) !== 0n) !== !!outcome) continue;
    const re = state.amps[2 * slot], im = state.amps[2 * slot + 1];
    weight += re * re + im * im;
    next.set(flipToZero && outcome ? key ^ bit : key, used); out[2 * used] = re; out[2 * used + 1] = im; used++;
  }
  const scale = 1 / Math.sqrt(weight);
  for (let i = 0; i < 2 * used; i++) out[i] *= scale;
  state.index = next; state.amps = out;
}

function applyPhase(state, phase) {
  if (!phase) return;
  const c = Math.cos(phase), s = Math.sin(phase), a = state.amps;
  for (let i = 0; i < 2 * state.index.size; i += 2) { const re = a[i], im = a[i + 1]; a[i] = re * c - im * s; a[i + 1] = re * s + im * c; }
}

function condHolds(cond, clreg) {
  if (!cond) return true;
  let v = 0;
  cond.bits.forEach((b, j) => { if (clreg[b]) v += Math.pow(2, j); });
  return v === cond.value;
}

// ── queries ──────────────────────────────────────────────────────────────────
/** Number of stored (non-zero) amplitudes. */
export function nonZeroCount(state) { return state.index.size; }

function keyToBitstring(key, n) { return key.toString(2).padStart(n, '0'); }

/**
 * The k largest amplitudes, by probability.
 * @param {SparseState} state
 * @param {number} [k=16]
 * @returns {{ bitstring: string, re: number, im: number, probability: number }[]} bitstring has qubit 0 rightmost
 */
export function topAmplitudes(state, k = 16) {
  const all = [];
  for (const [key, slot] of state.index) {
    const re = state.amps[2 * slot], im = state.amps[2 * slot + 1];
    all.push({ key, re, im, probability: re * re + im * im });
  }
  all.sort((a, b) => b.probability - a.probability || (a.key < b.key ? -1 : 1));
  return all.slice(0, k).map(e => ({ bitstring: keyToBitstring(e.key, state.n), re: e.re, im: e.im, probability: e.probability }));
}

/** Amplitude ⟨bitstring|ψ⟩ as [re, im] (qubit 0 is the rightmost character). */
export function amplitude(state, bitstring) {
  if (typeof bitstring !== 'string' || bitstring.length !== state.n || /[^01]/.test(bitstring)) throw new SparseError(`Expected a bit string of ${state.n} characters, got "${bitstring}"`);
  const slot = state.index.get(BigInt('0b' + bitstring));
  return slot === undefined ? [0, 0] : [state.amps[2 * slot], state.amps[2 * slot + 1]];
}

/** Dense state vector (≤ 24 qubits). */
export function toStatevector(state) {
  if (state.n > 24) throw new SparseError(`toStatevector is limited to 24 qubits (the state has ${state.n}); use topAmplitudes() or amplitude().`);
  const out = new Float64Array(2 * (1 << state.n));
  for (const [key, slot] of state.index) { const i = Number(key); out[2 * i] = state.amps[2 * slot]; out[2 * i + 1] = state.amps[2 * slot + 1]; }
  return out;
}

/** ⟨ψ|P|ψ⟩ for a Pauli string (last character acts on qubit 0). Works for any register width. */
export function expectationPauli(state, pauli) {
  const n = state.n;
  if (typeof pauli !== 'string' || pauli.length !== n) throw new SparseError(`Pauli string "${pauli}" must have ${n} characters`);
  let xmask = 0n, zmask = 0n, ny = 0;
  for (let q = 0; q < n; q++) {
    const ch = pauli[n - 1 - q].toUpperCase(), bit = 1n << BigInt(q);
    if (ch === 'X') xmask |= bit;
    else if (ch === 'Z') zmask |= bit;
    else if (ch === 'Y') { xmask |= bit; zmask |= bit; ny++; }
    else if (ch !== 'I') throw new SparseError(`Bad Pauli character "${ch}"`);
  }
  let re = 0, im = 0;
  for (const [key, slot] of state.index) {
    const other = state.index.get(key ^ xmask);
    if (other === undefined) continue;
    let v = key & zmask, odd = 0;
    while (v) { v &= v - 1n; odd ^= 1; }
    const sign = odd ? -1 : 1;
    const ar = state.amps[2 * other], ai = -state.amps[2 * other + 1], br = state.amps[2 * slot] * sign, bi = state.amps[2 * slot + 1] * sign;
    re += ar * br - ai * bi; im += ar * bi + ai * br;
  }
  const k = ny & 3;
  return k === 0 ? re : k === 1 ? -im : k === 2 ? -re : im;
}

// ── running circuits ─────────────────────────────────────────────────────────
/**
 * Evolve |0…0⟩ through a static circuit (terminal measurements are recorded, not applied).
 * @param {Circuit|object} circuit
 * @param {{ params?: object, maxAmplitudes?: number }} [opts]
 * @returns {{ state: SparseState, measureMap: number[][], qubits: number, clbits: number }}
 */
export function evolve(circuit, opts = {}) {
  const c = opts.prepared ? circuit : prepare(circuit, opts.params);
  const state = new SparseState(c.qubits);
  const measureMap = [];
  c.ops.forEach((op, position) => {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') return;
    if (g.kind === 'measure') { measureMap.push([op.qubits[0], op.clbits[0]]); return; }
    if (g.kind === 'reset' || op.cond) throw new SparseError('evolve() needs a static circuit; use run() for mid-circuit measurement, reset or feed-forward.');
    applyOp(state, op, { maxAmplitudes: opts.maxAmplitudes, position });
  });
  applyPhase(state, c.phase);
  return { state, measureMap, qubits: c.qubits, clbits: c.clbits };
}

function trajectory(c, rand, opts) {
  const state = new SparseState(c.qubits);
  const clreg = new Uint8Array(Math.max(1, c.clbits));
  c.ops.forEach((op, position) => {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') return;
    if (!condHolds(op.cond, clreg)) return;
    if (g.kind === 'measure' || g.kind === 'reset') {
      const outcome = rand() < probabilityOfOne(state, op.qubits[0]) ? 1 : 0;
      collapse(state, op.qubits[0], outcome, g.kind === 'reset');
      if (g.kind === 'measure') clreg[op.clbits[0]] = outcome;
    } else applyOp(state, op, { maxAmplitudes: opts.maxAmplitudes, position });
  });
  applyPhase(state, c.phase);
  return { state, clreg };
}

/**
 * Run a circuit on the sparse backend.
 *
 * @param {Circuit|object} circuit
 * @param {{ shots?: number, seed?: number, params?: object, maxAmplitudes?: number }} [opts]
 * @returns {{
 *   backend: 'sparse', qubits: number, clbits: number, shots: number, dynamic: boolean,
 *   counts: Record<string, number>, measured: boolean,
 *   probabilities: Float64Array|null,   // dense, only for ≤ 16 qubits (static circuits)
 *   state: SparseState,                 // final state (of the first shot when dynamic)
 *   nonZero: number, peakNonZero: number, prunedWeight: number, maxAmplitudes: number,
 *   memoryBytes: number, notes: string[], elapsedMs: number
 * }}
 */
export function run(circuit, opts = {}) {
  const t0 = now();
  const shots = opts.shots ?? 1024;
  const rand = rng(opts.seed ?? 1);
  const c = prepare(circuit, opts.params);
  const maxAmplitudes = opts.maxAmplitudes ?? DEFAULT_MAX_AMPLITUDES;
  const dynamic = isDynamic(c);
  const tally = new Map();
  const chars = new Array(c.clbits);
  const notes = [];
  let state, measured, probabilities = null, peak = 1;
  if (!dynamic) {
    const ev = evolve(c, { prepared: true, maxAmplitudes });
    state = ev.state; peak = state.peak;
    measured = ev.measureMap.length > 0;
    if (measured && shots > 0) {
      const keys = [...state.index.keys()], cdf = new Float64Array(keys.length), labels = new Array(keys.length);
      let acc = 0;
      keys.forEach((key, i) => { const slot = state.index.get(key); acc += state.amps[2 * slot] * state.amps[2 * slot] + state.amps[2 * slot + 1] * state.amps[2 * slot + 1]; cdf[i] = acc; });
      for (let shot = 0; shot < shots; shot++) {
        const r = rand() * acc;
        let lo = 0, hi = keys.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] > r) hi = mid; else lo = mid + 1; }
        if (labels[lo] === undefined) {
          chars.fill('0');
          for (const [q, b] of ev.measureMap) chars[c.clbits - 1 - b] = (keys[lo] >> BigInt(q)) & 1n ? '1' : '0';
          labels[lo] = chars.join('');
        }
        tally.set(labels[lo], (tally.get(labels[lo]) || 0) + 1);
      }
    }
    if (c.qubits <= 16) {
      probabilities = new Float64Array(1 << c.qubits);
      for (const [key, slot] of state.index) probabilities[Number(key)] = state.amps[2 * slot] * state.amps[2 * slot] + state.amps[2 * slot + 1] * state.amps[2 * slot + 1];
    }
  } else {
    measured = true;
    notes.push('Dynamic circuit: the state is re-evolved for every shot; `state` is the final state of the first shot.');
    for (let shot = 0; shot < Math.max(1, shots); shot++) {
      const tr = trajectory(c, rand, { maxAmplitudes });
      if (shot === 0) state = tr.state;
      peak = Math.max(peak, tr.state.peak);
      if (shots > 0) {
        for (let b = 0; b < c.clbits; b++) chars[c.clbits - 1 - b] = tr.clreg[b] ? '1' : '0';
        const key = chars.join('');
        tally.set(key, (tally.get(key) || 0) + 1);
      }
    }
  }
  const counts = {};
  for (const [key, value] of tally) counts[key] = value;
  if (state.prunedWeight > 0) notes.push(`Amplitudes below 1e-14 were dropped as interference zeros (total weight ${state.prunedWeight.toExponential(2)}).`);
  return {
    backend: 'sparse', qubits: c.qubits, clbits: c.clbits, shots, dynamic, counts, measured, probabilities, state,
    nonZero: state.index.size, peakNonZero: peak, prunedWeight: state.prunedWeight, maxAmplitudes,
    memoryBytes: peak * (16 + 64), notes, elapsedMs: now() - t0,
  };
}
