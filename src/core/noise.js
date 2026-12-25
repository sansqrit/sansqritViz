/**
 * src/core/noise.js — noise channels (Kraus operators) and the JSON noise model.
 *
 * A channel is an array of Kraus matrices K_k (interleaved row-major Float64Array,
 * 2×2 for one qubit, 4×4 for two) with Σ K_k† K_k = I, acting as ρ → Σ K_k ρ K_k†.
 * For a two-qubit channel local bit 0 is the first qubit it is applied to.
 *
 * Noise-model JSON (everything optional):
 *
 *   {
 *     name: "my model", description: "...",
 *     oneQubit:  [ { channel: "depolarizing", p: 1e-3 } ],     // after every 1-qubit gate
 *     twoQubit:  [ { channel: "depolarizing2", p: 1e-2 } ],    // after every gate on ≥ 2 qubits
 *     idle:      [ { channel: "phaseDamping", lambda: 1e-4 } ],// for every explicit `delay` op
 *     measure:   [ ... ],                                      // just BEFORE a measurement
 *     reset:     [ ... ],                                      // just after a reset
 *     readout:   { p01: 0.01, p10: 0.02 },                     // p01 = P(read 1 | state 0), p10 = P(read 0 | state 1)
 *     perGate:   { cx: [ ... ], "cx:0,1": [ ... ] },           // replaces oneQubit/twoQubit for that gate (or gate on exactly those qubits)
 *     perQubit:  { "3": { oneQubit: [...], idle: [...], measure: [...], readout: {...}, t1, t2 } },
 *     t1: 100e-6, t2: 80e-6, excitedPopulation: 0,             // thermal relaxation during every gate / delay / measurement
 *     gateTimes: { oneQubit: 50e-9, twoQubit: 300e-9, measure: 1e-6, reset: 1e-6, cx: 250e-9 }
 *   }
 *
 * Rules (kept deliberately simple, and stated so results can be interpreted):
 *   • A 1-qubit channel in a list is applied to every qubit the gate touches;
 *     a 2-qubit channel is applied to the pair of a 2-qubit gate, and to each
 *     consecutive pair (q0,q1), (q1,q2), … of a gate on three or more qubits.
 *     That last rule is a crude stand-in: real hardware decomposes such gates
 *     into many 2-qubit gates, so transpile first for a realistic estimate.
 *   • Idle noise is applied only where the circuit has an explicit `delay` op
 *     (its parameter is the duration, in the same unit as t1/t2). There is no
 *     automatic scheduling of idle periods.
 *   • Thermal relaxation needs t1/t2 and a positive duration from `gateTimes`.
 *
 * The PRESETS are generic, illustrative, order-of-magnitude models of a
 * hardware *style*. They are NOT calibration data of any real device.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { cmat, identity, zeros, mul, dagger, dim, kronLow, scale, frobeniusDistance } from './linalg.js';
import { GATES, gateDef } from './gates.js';

export class NoiseError extends Error {
  constructor(message) { super(message); this.name = 'NoiseError'; }
}

const I2 = identity(2);
const PX = cmat(2, [0, 1, 1, 0]);
const PY = cmat(2, [0, [0, -1], [0, 1], 0]);
const PZ = cmat(2, [1, 0, 0, -1]);
const PAULIS = [I2, PX, PY, PZ];

function checkProbability(name, value, max = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max + 1e-12) {
    throw new NoiseError(`${name} must be a number in [0, ${max === 1 ? 1 : max.toFixed(4)}], got ${value}`);
  }
  return Math.min(value, max);
}

/** Drop Kraus operators that are exactly zero (they contribute nothing). */
function compact(kraus) {
  return kraus.filter(k => k.some(v => v !== 0));
}

// ── channel constructors ─────────────────────────────────────────────────────
/**
 * One-qubit depolarizing channel ρ → (1−p)·ρ + p·I/2 (the Qiskit convention:
 * `p` is the probability of replacing the state by the maximally mixed one,
 * so each of X, Y, Z is applied with probability p/4). Valid for 0 ≤ p ≤ 4/3.
 * @param {number} p
 * @returns {Float64Array[]} Kraus operators
 */
export function depolarizing(p) {
  checkProbability('depolarizing p', p, 4 / 3);
  const a = Math.sqrt(Math.max(0, 1 - 0.75 * p)), b = Math.sqrt(p / 4);
  return compact([scale(I2, a), scale(PX, b), scale(PY, b), scale(PZ, b)]);
}

/**
 * Two-qubit depolarizing channel ρ → (1−p)·ρ + p·I/4 (each of the 15
 * non-identity two-qubit Paulis with probability p/16). Valid for 0 ≤ p ≤ 16/15.
 * @param {number} p
 * @returns {Float64Array[]} 4×4 Kraus operators
 */
export function depolarizing2(p) {
  checkProbability('depolarizing2 p', p, 16 / 15);
  const a = Math.sqrt(Math.max(0, 1 - (15 / 16) * p)), b = Math.sqrt(p / 16);
  const out = [];
  for (let hi = 0; hi < 4; hi++) for (let lo = 0; lo < 4; lo++) {
    out.push(scale(kronLow(PAULIS[lo], PAULIS[hi]), hi === 0 && lo === 0 ? a : b));
  }
  return compact(out);
}

/** General Pauli channel: X with probability px, Y with py, Z with pz. */
export function pauliChannel(px, py, pz) {
  checkProbability('pauliChannel px', px); checkProbability('pauliChannel py', py); checkProbability('pauliChannel pz', pz);
  const rest = 1 - px - py - pz;
  if (rest < -1e-12) throw new NoiseError(`pauliChannel: px + py + pz = ${px + py + pz} exceeds 1`);
  return compact([scale(I2, Math.sqrt(Math.max(0, rest))), scale(PX, Math.sqrt(px)), scale(PY, Math.sqrt(py)), scale(PZ, Math.sqrt(pz))]);
}

/** Bit flip: X with probability p. */
export function bitFlip(p) { return pauliChannel(checkProbability('bitFlip p', p), 0, 0); }
/** Phase flip: Z with probability p. */
export function phaseFlip(p) { return pauliChannel(0, 0, checkProbability('phaseFlip p', p)); }
/** Bit-phase flip: Y with probability p. */
export function bitPhaseFlip(p) { return pauliChannel(0, checkProbability('bitPhaseFlip p', p), 0); }

/**
 * Amplitude damping (energy relaxation to |0⟩): |1⟩ decays with probability γ.
 * K0 = [[1,0],[0,√(1−γ)]], K1 = [[0,√γ],[0,0]].
 */
export function amplitudeDamping(gamma) {
  checkProbability('amplitudeDamping gamma', gamma);
  return compact([cmat(2, [1, 0, 0, Math.sqrt(1 - gamma)]), cmat(2, [0, Math.sqrt(gamma), 0, 0])]);
}

/**
 * Phase damping (pure dephasing): off-diagonal elements are multiplied by √(1−λ).
 * K0 = diag(1, √(1−λ)), K1 = diag(0, √λ).
 */
export function phaseDamping(lambda) {
  checkProbability('phaseDamping lambda', lambda);
  return compact([cmat(2, [1, 0, 0, Math.sqrt(1 - lambda)]), cmat(2, [0, 0, 0, Math.sqrt(lambda)])]);
}

/**
 * Generalized amplitude damping (relaxation towards a thermal state).
 * `p` is the stationary population of |0⟩ (p = 1 is ordinary amplitude damping),
 * `gamma` the damping probability. Nielsen & Chuang eq. (8.110)-(8.113).
 */
export function generalizedAmplitudeDamping(p, gamma) {
  checkProbability('generalizedAmplitudeDamping p', p); checkProbability('generalizedAmplitudeDamping gamma', gamma);
  const sp = Math.sqrt(p), sq = Math.sqrt(1 - p), sg = Math.sqrt(gamma), s1 = Math.sqrt(1 - gamma);
  return compact([
    cmat(2, [sp, 0, 0, sp * s1]), cmat(2, [0, sp * sg, 0, 0]),
    cmat(2, [sq * s1, 0, 0, sq]), cmat(2, [0, 0, sq * sg, 0]),
  ]);
}

/**
 * Thermal relaxation for an idle time `time` with relaxation time `t1` and
 * coherence time `t2` (all in the same unit; Infinity allowed). Populations
 * relax as e^{−t/T1} towards the thermal state (excited population
 * `excitedPopulation`, default 0) and coherences decay as e^{−t/T2}.
 * Physical only for T2 ≤ 2·T1; anything else throws.
 */
export function thermalRelaxation(t1, t2, time, excitedPopulation = 0) {
  if (!(t1 > 0)) throw new NoiseError(`thermalRelaxation: T1 must be positive, got ${t1}`);
  if (!(t2 > 0)) throw new NoiseError(`thermalRelaxation: T2 must be positive, got ${t2}`);
  if (!(time >= 0) || !Number.isFinite(time)) throw new NoiseError(`thermalRelaxation: time must be a finite number ≥ 0, got ${time}`);
  if (t2 > 2 * t1 * (1 + 1e-12)) throw new NoiseError(`thermalRelaxation: T2 = ${t2} exceeds 2·T1 = ${2 * t1}; such a channel is not physical (not completely positive).`);
  checkProbability('thermalRelaxation excitedPopulation', excitedPopulation);
  const rate1 = Number.isFinite(t1) ? time / t1 : 0;
  const rate2 = Number.isFinite(t2) ? time / t2 : 0;
  const gamma = 1 - Math.exp(-rate1);
  // amplitude damping already shrinks coherences by e^{-t/(2 T1)}; the rest is pure dephasing
  const lambda = 1 - Math.exp(Math.min(0, -2 * rate2 + rate1));
  const damp = generalizedAmplitudeDamping(1 - excitedPopulation, gamma);
  const deph = phaseDamping(Math.max(0, lambda));
  return composeChannels(damp, deph);
}

/**
 * Coherent (unitary) over-rotation error: a single Kraus operator
 * exp(−i·angle/2·P) with P = X, Y, Z (one qubit) or XX, YY, ZZ, ZX (two qubits).
 */
export function coherentOverRotation(axis, angle) {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) throw new NoiseError(`coherentOverRotation: angle must be a finite number, got ${angle}`);
  const gate = { x: 'rx', y: 'ry', z: 'rz', xx: 'rxx', yy: 'ryy', zz: 'rzz', zx: 'rzx' }[String(axis).toLowerCase()];
  if (!gate) throw new NoiseError(`coherentOverRotation: unknown axis "${axis}" (use x, y, z, xx, yy, zz or zx)`);
  return [GATES[gate].u([angle])];
}

/** Channel `second` applied after channel `first` (same dimension): Kraus products, zero operators dropped. */
export function composeChannels(first, second) {
  const out = [];
  for (const b of second) for (const a of first) {
    const m = mul(b, a);
    if (m.some(v => Math.abs(v) > 1e-300)) out.push(m);
  }
  return out;
}

// ── channel inspection ───────────────────────────────────────────────────────
/**
 * Is the list a valid quantum channel, i.e. Σ K†K = I (trace preserving; the
 * Kraus form is completely positive by construction)?
 * @param {Float64Array[]} kraus
 * @param {number} [tol=1e-9]
 */
export function isCPTP(kraus, tol = 1e-9) {
  if (!Array.isArray(kraus) || !kraus.length) return false;
  const d = dim(kraus[0]);
  if (d < 1 || 2 * d * d !== kraus[0].length) return false;
  let sum = zeros(d);
  for (const k of kraus) {
    if (!k || k.length !== 2 * d * d) return false;
    const kk = mul(dagger(k), k);
    for (let i = 0; i < sum.length; i++) sum[i] += kk[i];
  }
  return frobeniusDistance(sum, identity(d)) <= tol * d;
}

/** Number of qubits a Kraus list acts on (1 or 2), or throws. */
export function channelQubits(kraus) {
  const d = dim(kraus[0]);
  if (d === 2 && kraus[0].length === 8) return 1;
  if (d === 4 && kraus[0].length === 32) return 2;
  throw new NoiseError(`Kraus operators must be 2×2 or 4×4 (got ${kraus[0].length / 2} complex entries)`);
}

/**
 * If every Kraus operator is a scaled unitary, K_k = √p_k·U_k, return
 * { probs, unitaries, identity:[bool] }: the channel is then a probabilistic
 * mixture of unitaries whose branch probabilities do not depend on the state.
 * Returns null for genuinely non-unitary channels (e.g. amplitude damping).
 */
export function asUnitaryMixture(kraus, tol = 1e-10) {
  const d = dim(kraus[0]);
  const probs = [], unitaries = [], isId = [];
  for (const k of kraus) {
    const kk = mul(dagger(k), k);
    const p = kk[0];
    if (p <= 0) return null;
    if (frobeniusDistance(kk, scale(identity(d), p)) > tol * d) return null;
    const u = scale(k, 1 / Math.sqrt(p));
    probs.push(p); unitaries.push(u);
    // identity up to a global phase?
    const phase = Math.hypot(u[0], u[1]);
    isId.push(Math.abs(phase - 1) < 1e-9 && frobeniusDistance(u, scale(identity(d), u[0], u[1])) < 1e-9 * d);
  }
  const total = probs.reduce((a, b) => a + b, 0);
  if (Math.abs(total - 1) > 1e-8) return null;
  return { probs: probs.map(p => p / total), unitaries, identity: isId };
}

// ── JSON channel specs ───────────────────────────────────────────────────────
const need = (spec, key) => {
  if (typeof spec[key] !== 'number') throw new NoiseError(`Channel "${spec.channel}" needs a numeric "${key}"`);
  return spec[key];
};
const CHANNEL_BUILDERS = {
  depolarizing: (s) => depolarizing(need(s, 'p')),
  depolarizing2: (s) => depolarizing2(need(s, 'p')),
  bitFlip: (s) => bitFlip(need(s, 'p')),
  phaseFlip: (s) => phaseFlip(need(s, 'p')),
  bitPhaseFlip: (s) => bitPhaseFlip(need(s, 'p')),
  pauli: (s) => pauliChannel(s.px || 0, s.py || 0, s.pz || 0),
  amplitudeDamping: (s) => amplitudeDamping(need(s, 'gamma')),
  phaseDamping: (s) => phaseDamping(need(s, 'lambda')),
  generalizedAmplitudeDamping: (s) => generalizedAmplitudeDamping(need(s, 'p'), need(s, 'gamma')),
  thermalRelaxation: (s) => thermalRelaxation(need(s, 't1'), need(s, 't2'), need(s, 'time'), s.excitedPopulation || 0),
  overRotation: (s) => coherentOverRotation(s.axis, need(s, 'angle')),
  kraus: (s) => {
    if (!Array.isArray(s.kraus) || !s.kraus.length) throw new NoiseError('Channel "kraus" needs a non-empty "kraus" array of matrices');
    return s.kraus.map(k => (k instanceof Float64Array ? k : Float64Array.from(k)));
  },
};
/** Names accepted in `{ channel: ... }` specs. */
export const CHANNEL_TYPES = Object.keys(CHANNEL_BUILDERS);
const CHANNEL_ALIASES = {
  depolarising: 'depolarizing', depolarizing1: 'depolarizing', depolarising2: 'depolarizing2', bitflip: 'bitFlip', phaseflip: 'phaseFlip',
  bitphaseflip: 'bitPhaseFlip', paulichannel: 'pauli', amplitudedamping: 'amplitudeDamping', phasedamping: 'phaseDamping', dephasing: 'phaseDamping',
  generalizedamplitudedamping: 'generalizedAmplitudeDamping', thermalrelaxation: 'thermalRelaxation', thermal: 'thermalRelaxation',
  overrotation: 'overRotation', coherent: 'overRotation',
};

/**
 * Build a channel from its JSON spec, e.g. { channel: "depolarizing", p: 0.01 }.
 * @returns {{ name: string, qubits: 1|2, kraus: Float64Array[], mixture: object|null }}
 */
export function channelFromSpec(spec) {
  if (!spec || typeof spec.channel !== 'string') throw new NoiseError(`Channel spec must look like { channel: "depolarizing", p: 0.01 }, got ${JSON.stringify(spec)}`);
  const type = CHANNEL_BUILDERS[spec.channel] ? spec.channel : CHANNEL_ALIASES[spec.channel.toLowerCase()];
  if (!type) throw new NoiseError(`Unknown noise channel "${spec.channel}" (known: ${CHANNEL_TYPES.join(', ')})`);
  const kraus = CHANNEL_BUILDERS[type](spec);
  const qubits = channelQubits(kraus);
  for (const k of kraus) if (k.length !== kraus[0].length) throw new NoiseError(`Channel "${type}": Kraus operators have different sizes`);
  if (!isCPTP(kraus, 1e-8)) throw new NoiseError(`Channel "${type}" is not trace preserving (Σ K†K ≠ I)`);
  return { name: type, qubits, kraus, mixture: asUnitaryMixture(kraus) };
}

// ── noise model ──────────────────────────────────────────────────────────────
const ILLUSTRATIVE = 'Generic illustrative preset with order-of-magnitude numbers for this hardware style. It is NOT calibration data of any real device.';

/** Ready-made noise models. Times are in seconds. */
export const PRESETS = {
  ideal: { name: 'Ideal (no noise)', description: 'No noise at all.' },
  'light-depolarizing': {
    name: 'Light depolarizing',
    description: 'Textbook model: depolarizing error 0.1 % after 1-qubit gates, 1 % after 2-qubit gates, 1 % symmetric readout error. Illustrative only.',
    illustrative: true,
    oneQubit: [{ channel: 'depolarizing', p: 1e-3 }],
    twoQubit: [{ channel: 'depolarizing2', p: 1e-2 }],
    readout: { p01: 0.01, p10: 0.01 },
  },
  'superconducting-like': {
    name: 'Superconducting-like (illustrative)',
    description: `Fast gates, T1/T2 ≈ 0.1 ms, 2-qubit error of several 10⁻³, percent-level readout error. ${ILLUSTRATIVE}`,
    illustrative: true,
    t1: 100e-6, t2: 100e-6,
    gateTimes: { oneQubit: 50e-9, twoQubit: 300e-9, measure: 1e-6, reset: 1e-6 },
    oneQubit: [{ channel: 'depolarizing', p: 3e-4 }],
    twoQubit: [{ channel: 'depolarizing2', p: 7e-3 }],
    readout: { p01: 0.01, p10: 0.02 },
  },
  'trapped-ion-like': {
    name: 'Trapped-ion-like (illustrative)',
    description: `Slow gates, very long coherence (T1 ≈ 10 s, T2 ≈ 1 s), 2-qubit error of a few 10⁻³, low readout error. ${ILLUSTRATIVE}`,
    illustrative: true,
    t1: 10, t2: 1,
    gateTimes: { oneQubit: 10e-6, twoQubit: 200e-6, measure: 200e-6, reset: 50e-6 },
    oneQubit: [{ channel: 'depolarizing', p: 1e-4 }],
    twoQubit: [{ channel: 'depolarizing2', p: 4e-3 }],
    readout: { p01: 0.003, p10: 0.003 },
  },
  'neutral-atom-like': {
    name: 'Neutral-atom-like (illustrative)',
    description: `Second-scale coherence, sub-microsecond entangling gates with error of several 10⁻³, slow and asymmetric readout. Atom loss is not modelled. ${ILLUSTRATIVE}`,
    illustrative: true,
    t1: 4, t2: 1,
    gateTimes: { oneQubit: 1e-6, twoQubit: 0.5e-6, measure: 10e-3, reset: 10e-3 },
    oneQubit: [{ channel: 'depolarizing', p: 5e-4 }],
    twoQubit: [{ channel: 'depolarizing2', p: 6e-3 }],
    readout: { p01: 0.01, p10: 0.03 },
  },
};

const NORMALIZED = new WeakMap();   // normalized model → { cache: Map }
const LIST_KEYS = ['oneQubit', 'twoQubit', 'idle', 'measure', 'reset'];

function normalizeReadout(r, where) {
  if (r == null) return null;
  if (typeof r === 'number') r = { p01: r, p10: r };
  const p01 = checkProbability(`${where} readout p01`, r.p01 ?? 0), p10 = checkProbability(`${where} readout p10`, r.p10 ?? 0);
  return p01 === 0 && p10 === 0 ? null : { p01, p10 };
}
function normalizeList(list, where) {
  if (list == null) return [];
  const arr = Array.isArray(list) ? list : [list];
  return arr.map((spec, i) => {
    try { channelFromSpec(spec); } catch (e) { throw new NoiseError(`${where}[${i}]: ${e.message}`); }
    return { ...spec };
  });
}
/** t1 alone means T2 = 2·T1 (relaxation-limited); t2 alone means pure dephasing (T1 = ∞). */
function checkTimes(t1, t2, where) {
  if (t1 != null && !(t1 > 0)) throw new NoiseError(`${where}: t1 must be positive, got ${t1}`);
  if (t2 != null && !(t2 > 0)) throw new NoiseError(`${where}: t2 must be positive, got ${t2}`);
  if (t1 != null && t2 != null && t2 > 2 * t1 * (1 + 1e-12)) throw new NoiseError(`${where}: T2 = ${t2} exceeds 2·T1 = ${2 * t1}; not physical.`);
}

/**
 * Validate a noise model and fill in defaults. Accepts null/undefined (ideal),
 * a preset id ("superconducting-like"), or a model object. Idempotent.
 * Throws NoiseError on any invalid entry (unknown channel, bad probability, T2 > 2·T1 …).
 * @returns {object} normalized model with all list fields present and `ideal: boolean`
 */
export function normalizeNoiseModel(model) {
  if (model && NORMALIZED.has(model)) return model;
  if (model == null || model === false) model = PRESETS.ideal;
  if (typeof model === 'string') {
    if (!PRESETS[model]) throw new NoiseError(`Unknown noise preset "${model}" (known: ${Object.keys(PRESETS).join(', ')})`);
    model = PRESETS[model];
  }
  if (typeof model !== 'object') throw new NoiseError('Noise model must be an object, a preset id or null');
  const out = {
    name: model.name || 'custom', description: model.description || '', illustrative: !!model.illustrative,
    readout: normalizeReadout(model.readout, 'model'),
    perGate: {}, perQubit: {},
    t1: model.t1 ?? null, t2: model.t2 ?? null, excitedPopulation: model.excitedPopulation ?? 0,
    gateTimes: { ...(model.gateTimes || {}) },
  };
  for (const key of LIST_KEYS) out[key] = normalizeList(model[key], key);
  checkTimes(out.t1, out.t2, 'model');
  checkProbability('excitedPopulation', out.excitedPopulation);
  for (const [k, v] of Object.entries(out.gateTimes)) if (!(v >= 0) || !Number.isFinite(v)) throw new NoiseError(`gateTimes.${k} must be a finite number ≥ 0, got ${v}`);
  for (const [key, list] of Object.entries(model.perGate || {})) {
    const id = key.split(':')[0];
    if (!GATES[id]) throw new NoiseError(`perGate: unknown gate "${id}"`);
    out.perGate[key.replace(/\s+/g, '')] = normalizeList(list, `perGate.${key}`);
  }
  for (const [q, entry] of Object.entries(model.perQubit || {})) {
    if (!/^\d+$/.test(String(q))) throw new NoiseError(`perQubit: "${q}" is not a qubit index`);
    const e = {};
    for (const key of ['oneQubit', 'idle', 'measure', 'reset']) if (entry[key] != null) e[key] = normalizeList(entry[key], `perQubit.${q}.${key}`);
    if (entry.readout != null) e.readout = normalizeReadout(entry.readout, `perQubit.${q}`) || { p01: 0, p10: 0 };
    if (entry.t1 != null) e.t1 = entry.t1;
    if (entry.t2 != null) e.t2 = entry.t2;
    checkTimes(e.t1 ?? out.t1, e.t2 ?? out.t2, `perQubit.${q}`);
    out.perQubit[q] = e;
  }
  const entryIsNoisy = (e) => ['oneQubit', 'idle', 'measure', 'reset'].some(k => e[k] && e[k].length)
    || (e.readout && (e.readout.p01 > 0 || e.readout.p10 > 0)) || e.t1 != null || e.t2 != null;
  const hasLists = LIST_KEYS.some(k => out[k].length) || Object.values(out.perGate).some(l => l.length)
    || Object.values(out.perQubit).some(entryIsNoisy);
  const hasThermal = out.t1 != null || out.t2 != null;
  out.ideal = !hasLists && !hasThermal && !out.readout;
  NORMALIZED.set(out, { cache: new Map() });
  return out;
}

/** True when the (raw or normalized) model adds no noise at all. */
export function isIdealModel(model) { return normalizeNoiseModel(model).ideal; }

function cachedChannel(model, spec) {
  const cache = NORMALIZED.get(model).cache;
  let ch = cache.get(spec);
  if (!ch) { ch = channelFromSpec(spec); cache.set(spec, ch); }
  return ch;
}
function thermalFor(model, qubit, time) {
  if (!(time > 0)) return null;
  const pq = model.perQubit[qubit] || {};
  const t1 = pq.t1 ?? model.t1, t2 = pq.t2 ?? model.t2;
  if (t1 == null && t2 == null) return null;
  const a = t1 ?? Infinity, b = t2 ?? Math.min(Infinity, 2 * a);
  const key = `thermal|${a}|${b}|${time}|${model.excitedPopulation}`;
  const cache = NORMALIZED.get(model).cache;
  let ch = cache.get(key);
  if (!ch) {
    const kraus = thermalRelaxation(a, b, time, model.excitedPopulation);
    ch = { name: 'thermalRelaxation', qubits: 1, kraus, mixture: asUnitaryMixture(kraus) };
    cache.set(key, ch);
  }
  return ch;
}

/**
 * Noise channels that accompany one circuit operation (numeric params).
 * They are to be applied AFTER a gate / reset / delay, and BEFORE a measurement
 * (the classical readout flip is separate: see `readoutFor`).
 * @param {object} model raw or normalized noise model
 * @param {object} op circuit op
 * @returns {{ qubits: number[], kraus: Float64Array[], name: string, mixture: object|null }[]}
 */
export function noiseForOp(model, op) {
  const m = normalizeNoiseModel(model);
  if (m.ideal) return [];
  const g = gateDef(op.gate);
  if (g.kind === 'barrier') return [];
  const qs = [...(op.qubits || []), ...(op.controls || [])];
  const out = [];
  const push = (ch, qubits) => out.push({ qubits, kraus: ch.kraus, name: ch.name, mixture: ch.mixture });
  const pushList = (specs) => {
    for (const spec of specs) {
      const ch = cachedChannel(m, spec);
      if (ch.qubits === 1) for (const q of qs) push(ch, [q]);
      else if (qs.length < 2) throw new NoiseError(`Two-qubit channel "${ch.name}" cannot follow the one-qubit operation "${op.gate}"`);
      else for (let i = 0; i + 1 < qs.length; i++) push(ch, [qs[i], qs[i + 1]]);
    }
  };
  const thermal = (time) => { for (const q of qs) { const ch = thermalFor(m, q, time); if (ch) push(ch, [q]); } };
  const pq = qs.length === 1 ? (m.perQubit[qs[0]] || {}) : {};
  if (g.kind === 'delay') { pushList(pq.idle || m.idle); thermal(Number(op.params && op.params[0]) || 0); return out; }
  if (g.kind === 'measure') { pushList(pq.measure || m.measure); thermal(m.gateTimes.measure || 0); return out; }
  if (g.kind === 'reset') { pushList(pq.reset || m.reset); thermal(m.gateTimes.reset || 0); return out; }
  const specific = m.perGate[`${g.id}:${qs.join(',')}`] || m.perGate[g.id];
  pushList(specific || (qs.length === 1 ? (pq.oneQubit || m.oneQubit) : m.twoQubit));
  const time = m.gateTimes[g.id] ?? (qs.length === 1 ? m.gateTimes.oneQubit : (qs.length === 2 ? m.gateTimes.twoQubit : (m.gateTimes.multiQubit ?? m.gateTimes.twoQubit)));
  thermal(time || 0);
  return out;
}

/** Readout error { p01, p10 } for measuring `qubit`, or null when there is none. */
export function readoutFor(model, qubit) {
  const m = normalizeNoiseModel(model);
  const pq = m.perQubit[qubit];
  const r = pq && pq.readout ? pq.readout : m.readout;
  return r && (r.p01 > 0 || r.p10 > 0) ? r : null;
}

/** Short human-readable summary lines of a noise model (for the UI). */
export function describeNoiseModel(model) {
  const m = normalizeNoiseModel(model);
  if (m.ideal) return ['No noise.'];
  const fmt = (list) => list.map(s => `${s.channel}(${Object.entries(s).filter(([k]) => k !== 'channel' && k !== 'kraus').map(([k, v]) => `${k}=${v}`).join(', ')})`).join(' + ');
  const lines = [];
  if (m.oneQubit.length) lines.push(`After 1-qubit gates: ${fmt(m.oneQubit)}`);
  if (m.twoQubit.length) lines.push(`After multi-qubit gates: ${fmt(m.twoQubit)}`);
  if (m.idle.length) lines.push(`During explicit delays: ${fmt(m.idle)}`);
  if (m.measure.length) lines.push(`Before measurement: ${fmt(m.measure)}`);
  if (m.reset.length) lines.push(`After reset: ${fmt(m.reset)}`);
  if (m.t1 != null || m.t2 != null) lines.push(`Thermal relaxation: T1 = ${m.t1 ?? '∞'}, T2 = ${m.t2 ?? '∞'}, gate times ${JSON.stringify(m.gateTimes)}`);
  if (m.readout) lines.push(`Readout error: P(1|0) = ${m.readout.p01}, P(0|1) = ${m.readout.p10}`);
  for (const key of Object.keys(m.perGate)) lines.push(`Gate ${key}: ${fmt(m.perGate[key]) || 'no gate error'}`);
  for (const q of Object.keys(m.perQubit)) lines.push(`Qubit ${q}: custom ${Object.keys(m.perQubit[q]).join(', ')}`);
  if (m.illustrative) lines.push('Illustrative preset: not calibration data of any real device.');
  return lines;
}

// ── classical readout error ──────────────────────────────────────────────────
/**
 * Flip recorded bits in place. `perClbit[b]` is { p01, p10 } or null/undefined
 * (no error on that bit). Consumes one random number per noisy bit.
 * @param {Uint8Array|number[]} bits bits[b] is classical bit b
 */
export function flipReadoutBits(bits, perClbit, rand) {
  for (let b = 0; b < bits.length; b++) {
    const r = perClbit[b];
    if (!r) continue;
    const pFlip = bits[b] ? r.p10 : r.p01;
    if (pFlip > 0 && rand() < pFlip) bits[b] ^= 1;
  }
  return bits;
}

/**
 * Apply classical readout error to sampled results.
 *
 * `data` is either a counts object { "0110": 12, ... } (classical bit 0 is the
 * rightmost character) or one shot as a Uint8Array / number[] of bits (bit b at
 * index b, flipped in place). `readout` is { p01, p10 } for every bit, or an
 * array indexed by classical bit whose entries are { p01, p10 } or null.
 * @param {object|Uint8Array|number[]} data
 * @param {object|Array} readout
 * @param {() => number} rand random source in [0,1), e.g. rng(seed)
 * @returns new counts object, or the same bit array
 */
export function applyReadoutError(data, readout, rand) {
  if (typeof rand !== 'function') throw new NoiseError('applyReadoutError needs a random source, e.g. rng(seed)');
  const perBit = (width) => {
    if (Array.isArray(readout)) return readout.map(r => (r ? normalizeReadout(r, 'readout') : null));
    const r = normalizeReadout(readout, 'readout');
    return new Array(width).fill(r);
  };
  if (data instanceof Uint8Array || Array.isArray(data)) return flipReadoutBits(data, perBit(data.length), rand);
  const out = {};
  for (const [key, count] of Object.entries(data)) {
    const width = key.length, per = perBit(width);
    const bits = new Uint8Array(width);
    for (let shot = 0; shot < count; shot++) {
      for (let b = 0; b < width; b++) bits[b] = key.charCodeAt(width - 1 - b) === 49 ? 1 : 0;
      flipReadoutBits(bits, per, rand);
      let s = '';
      for (let b = width - 1; b >= 0; b--) s += bits[b] ? '1' : '0';
      out[s] = (out[s] || 0) + 1;
    }
  }
  return out;
}

/**
 * Exact effect of readout error on a probability vector over n measured
 * qubits: applies each qubit's 2×2 confusion matrix. `perQubit[q]` is
 * { p01, p10 } or null. Returns a new Float64Array.
 */
export function readoutConfusedProbabilities(probs, n, perQubit) {
  const out = Float64Array.from(probs);
  const N = 1 << n;
  for (let q = 0; q < n; q++) {
    const r = perQubit[q];
    if (!r || (!r.p01 && !r.p10)) continue;
    const bit = 1 << q;
    for (let i = 0; i < N; i++) {
      if (i & bit) continue;
      const p0 = out[i], p1 = out[i | bit];
      out[i] = (1 - r.p01) * p0 + r.p10 * p1;
      out[i | bit] = r.p01 * p0 + (1 - r.p10) * p1;
    }
  }
  return out;
}
