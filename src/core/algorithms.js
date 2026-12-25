/**
 * src/core/algorithms.js — catalogue of circuit templates for the composer's "Algorithms"
 * gallery and the notebook.
 *
 * Every entry of ALGORITHMS is
 *   { id, name, category, summary, description,
 *     params: [{ name, label, type: 'int'|'float'|'bits'|'select'|'bool'|'text', default, min, max, options, list }],
 *     build(params)  → Circuit JSON, with meta.description, meta.expected (what to look for),
 *                      meta.params (the resolved parameters) and, for symbolic templates,
 *                      meta.bindings (an example { symbol: value } map to run it with),
 *     check(params, result, bindings?) → { ok, message, details } }
 *
 * `check` verifies the template's claim numerically from a statevector run of the built circuit
 * (statevector.run): it compares the result with a closed form, a brute-force computation or an
 * independent direct simulation. Nothing is tabulated. For symbolic templates run the circuit with
 * `meta.bindings` (or pass the bindings you used as the third argument).
 *
 * Parameter types: 'bits' is a string of 0/1 with qubit 0 rightmost (`list: true` = several,
 * comma-separated); 'text' is free text (edge lists such as "0-1, 1-2, 2-0").
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit, bitstring, isCliffordOp } from './circuit.js';
import { rng, isUnitary } from './linalg.js';
import { run, probabilities, probabilityOfOne, expectationPauli, blochVector, reducedDensity, stateFidelity } from './statevector.js';
import { qaoaCircuit, cutValue, exactEvolution, isingHamiltonian, heisenbergHamiltonian, h2Hamiltonian, chainBonds, pauliString } from './variational.js';

export class AlgorithmError extends Error {}

/** Gallery categories, in display order. */
export const CATEGORIES = ['Basics', 'Entanglement', 'Oracles & search', 'Transforms', 'Arithmetic', 'Protocols', 'Variational', 'Simulation', 'Error correction demos', 'Benchmarks', 'Linear algebra & walks'];

/** @type {any[]} */
export const ALGORITHMS = [];

const TOL = 1e-9;
const PI = Math.PI;

// ═════════════════════════════════════════════════════════════════════════════
// Parameter handling
// ═════════════════════════════════════════════════════════════════════════════
const P = {
  int: (name, label, def, min, max) => ({ name, label, type: 'int', default: def, min, max }),
  float: (name, label, def, min, max) => ({ name, label, type: 'float', default: def, min, max }),
  bits: (name, label, def, list = false) => ({ name, label, type: 'bits', default: def, list }),
  select: (name, label, def, options) => ({ name, label, type: 'select', default: def, options }),
  bool: (name, label, def) => ({ name, label, type: 'bool', default: def }),
  text: (name, label, def) => ({ name, label, type: 'text', default: def }),
};

function parseBits(text, what) {
  const s = String(text).trim();
  if (!/^[01]+$/.test(s)) throw new AlgorithmError(`${what} must be a string of 0s and 1s (qubit 0 rightmost), got "${text}".`);
  return s;
}
const bitList = (text) => String(text).split(/[\s,;]+/).filter(Boolean);
const bitsValue = (s) => parseInt(s, 2);

function resolveParams(entry, given) {
  const input = given || {};
  for (const key of Object.keys(input)) if (!entry.params.some(p => p.name === key)) throw new AlgorithmError(`Algorithm "${entry.id}" has no parameter "${key}" (it has: ${entry.params.map(p => p.name).join(', ') || 'none'}).`);
  const out = {};
  for (const p of entry.params) {
    let v = input[p.name];
    if (v === undefined || v === null || v === '') v = p.default;
    const what = `${entry.id}: parameter "${p.name}"`;
    switch (p.type) {
      case 'int': case 'float':
        v = Number(v);
        if (!Number.isFinite(v) || (p.type === 'int' && !Number.isInteger(v))) throw new AlgorithmError(`${what} must be ${p.type === 'int' ? 'an integer' : 'a finite number'}.`);
        if ((p.min !== undefined && v < p.min) || (p.max !== undefined && v > p.max)) throw new AlgorithmError(`${what} must be between ${p.min} and ${p.max} (got ${v}).`);
        break;
      case 'bool': v = v === true || v === 'true' || v === 1 || v === '1'; break;
      case 'select': {
        const hit = p.options.find(o => String(o) === String(v));
        if (hit === undefined) throw new AlgorithmError(`${what} must be one of ${p.options.join(', ')} (got "${v}").`);
        v = hit;
        break;
      }
      case 'bits':
        if (p.list) {
          const items = bitList(v).map(s => parseBits(s, what));
          if (!items.length) throw new AlgorithmError(`${what} needs at least one bit string.`);
          v = items.join(',');
        } else v = parseBits(v, what);
        break;
      default: v = String(v);
    }
    out[p.name] = v;
  }
  return out;
}

/**
 * What kind of thing each template really is. Every template carries one of these, so nothing here
 * can be read as more than it is: a worked instance is not the general algorithm, and a variational
 * trial state is not a solver.
 */
export const KINDS = Object.freeze({
  exact: 'The algorithm itself, run exactly for the size you ask for.',
  fixed_instance: 'The real method, wired to one worked instance; it does not generalise as it stands.',
  heuristic: 'A trial state or heuristic: the answer it gives has no guarantee, and depends on the angles you give it.',
  approximate: 'An approximation with a knob: more steps means less error, and the error is reported.',
  demonstration: 'A teaching-scale demonstration of the mechanism, not a protective code or a protocol you should rely on.',
});

/** The truth label for every template. A new template with no label here is refused at load. */
const KIND_OF = Object.freeze({
  bell: 'exact', superposition: 'exact', qrng: 'exact',
  ghz: 'exact', w_state: 'exact', chsh: 'exact',
  deutsch_jozsa: 'exact', bernstein_vazirani: 'exact', simon: 'exact', grover: 'exact',
  amplitude_amplification: 'exact', quantum_counting: 'exact', hidden_shift: 'exact',
  qft: 'exact', iqft: 'exact', qpe: 'exact',
  cuccaro_adder: 'exact', draper_adder: 'exact',
  modmul_15: 'fixed_instance', shor_15: 'fixed_instance',
  teleportation: 'exact', superdense_coding: 'exact', entanglement_swapping: 'exact', bb84: 'exact',
  swap_test: 'exact', hadamard_test: 'exact',
  hardware_efficient_ansatz: 'heuristic', real_amplitudes: 'heuristic', qaoa_maxcut: 'heuristic',
  ucc_h2: 'fixed_instance',
  ising_trotter: 'approximate', heisenberg_xxz: 'approximate',
  repetition_code: 'demonstration', steane_encoder: 'demonstration',
  quantum_volume: 'exact', random_clifford: 'exact', mirror_circuit: 'exact',
  hhl_2x2: 'fixed_instance', iterative_qpe: 'exact', amplitude_estimation: 'exact',
  quantum_walk: 'exact', qsp: 'fixed_instance', block_encoding: 'fixed_instance',
});

function define(spec) {
  const kind = KIND_OF[spec.id];
  if (!kind) throw new AlgorithmError(`${spec.id}: no truth label. Add one to KIND_OF, so nobody reads this template as more than it is.`);
  const entry = {
    id: spec.id, name: spec.name, category: spec.category, summary: spec.summary, description: spec.description, kind, params: spec.params || [],
    build(params) {
      const p = resolveParams(entry, params);
      const c = spec.build(p);
      c.name = spec.id;
      c.meta = { ...c.meta, algorithm: spec.id, kind, params: p, description: spec.description };
      if (!c.meta.expected) throw new AlgorithmError(`${spec.id}: template did not state its expected outcome.`);
      if (spec.bindings) c.meta.bindings = spec.bindings(p, c);
      c.validate();
      return c.toJSON();
    },
    check(params, result, bindings) {
      const p = resolveParams(entry, params);
      if (!result || !result.state) throw new AlgorithmError(`${spec.id}: check needs the result of a statevector run (with its state).`);
      return spec.check(p, result, bindings || (spec.bindings ? spec.bindings(p) : undefined));
    },
  };
  if (!CATEGORIES.includes(entry.category)) throw new AlgorithmError(`Bad category "${entry.category}" for ${entry.id}`);
  ALGORITHMS.push(entry);
}

// ═════════════════════════════════════════════════════════════════════════════
// Result helpers
// ═════════════════════════════════════════════════════════════════════════════
const verdict = (ok, message, details = {}) => ({ ok: !!ok, message, details });
const f = (x, digits = 6) => String(Number(Number(x).toFixed(digits)));

function probsOf(result) {
  if (result.probabilities) return result.probabilities;
  if (result.dynamic) throw new AlgorithmError('This check needs the exact probabilities of a static circuit, but the run was dynamic.');
  return probabilities(result.state);
}
function staticState(result) {
  if (result.dynamic) throw new AlgorithmError('This check needs the final state of a static circuit, but the run was dynamic.');
  return result.state;
}
/** Marginal distribution over `qubits` (qubits[j] becomes bit j of the index). */
function marginal(probs, qubits) {
  const out = new Float64Array(1 << qubits.length);
  for (let i = 0; i < probs.length; i++) {
    if (probs[i] === 0) continue;
    let v = 0;
    for (let b = 0; b < qubits.length; b++) if (i & (1 << qubits[b])) v |= 1 << b;
    out[v] += probs[i];
  }
  return out;
}
const range = (n, from = 0) => Array.from({ length: n }, (_, i) => from + i);
const argmax = (arr) => { let best = 0; for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i; return best; };
const maxDiff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };
const countBit = (key, bit) => key[key.length - 1 - bit] === '1';
function basisState(n, index) { const st = new Float64Array(2 << n); st[2 * index] = 1; return st; }
function stateDistance(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) * (a[i] - b[i]); return Math.sqrt(s); }
function popcount(x) { let c = 0; while (x) { x &= x - 1; c++; } return c; }

// ═════════════════════════════════════════════════════════════════════════════
// Shared circuit fragments
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Append a quantum Fourier transform on `qubits` (qubits[0] is the least-significant bit):
 * QFT|x⟩ = 2^{-n/2} Σ_y e^{2πi·xy/2^n}|y⟩ when swaps are on and approximation is 0.
 * @param {{swaps?: boolean, approximation?: number, inverse?: boolean}} [opts]
 *   approximation = a drops the controlled phases with angle below π/2^{n−1−a}.
 */
export function appendQft(c, qubits, opts = {}) {
  const { swaps = true, approximation = 0, inverse = false } = opts;
  const n = qubits.length, maxDistance = n - 1 - approximation;
  const ops = [];
  for (let j = n - 1; j >= 0; j--) {
    ops.push(['h', [qubits[j]], []]);
    for (let k = j - 1; k >= 0; k--) if (j - k <= maxDistance) ops.push(['cp', [qubits[k], qubits[j]], [PI / Math.pow(2, j - k)]]);
  }
  if (swaps) for (let i = 0; i < n >> 1; i++) ops.push(['swap', [qubits[i], qubits[n - 1 - i]], []]);
  if (inverse) { ops.reverse(); for (const op of ops) op[2] = op[2].map(x => -x); }
  for (const [gate, qs, params] of ops) c.add(gate, qs, params);
  return c;
}

/** Closed form of ⟨y| AQFT |x⟩ (product formula), independent of the gate sequence above. */
function qftAmplitude(n, x, y, swaps, approximation) {
  const maxDistance = n - 1 - approximation;
  let phase = 0;
  for (let j = 0; j < n; j++) {
    const pos = swaps ? n - 1 - j : j;
    if (!((y >> pos) & 1)) continue;
    for (let k = Math.max(0, j - maxDistance); k <= j; k++) if ((x >> k) & 1) phase += PI / Math.pow(2, j - k);
  }
  const amp = Math.pow(2, -n / 2);
  return [amp * Math.cos(phase), amp * Math.sin(phase)];
}

function appendMCZ(c, qubits, controls = []) {
  const extra = controls.length ? { controls: controls.slice() } : {};
  if (qubits.length === 1) c.add('z', qubits[0], [], extra); else c.add('mcz', qubits, [], extra);
}
/** Flip the sign of the basis state `value` of `qubits` (optionally only when `controls` are all 1). */
function appendPhaseFlip(c, qubits, value, controls = []) {
  const zeros = qubits.filter((_, i) => !((value >> i) & 1));
  for (const q of zeros) c.add('x', q);
  appendMCZ(c, qubits, controls);
  for (const q of zeros) c.add('x', q);
}
/** I − 2|s⟩⟨s| with |s⟩ = H^n|0⟩: the Grover diffusion up to a global −1. */
function appendDiffusion(c, qubits, controls = []) {
  for (const q of qubits) c.add('h', q);
  appendPhaseFlip(c, qubits, 0, controls);
  for (const q of qubits) c.add('h', q);
}
function parseMarked(text, n, id) {
  const items = [...new Set(bitList(text))];
  for (const s of items) if (s.length !== n) throw new AlgorithmError(`${id}: marked state "${s}" must have ${n} bits.`);
  return items.map(bitsValue);
}
const optimalGroverIterations = (theta) => Math.max(1, Math.floor(PI / (4 * theta)));
/** QPE outcome probability for a true phase `phi` and outcome m on t counting qubits. */
function qpeKernel(phi, m, t) {
  const T = Math.pow(2, t);
  const delta = phi - m / T;
  const s = Math.sin(PI * delta);
  if (Math.abs(s) < 1e-12) return 1;
  const num = Math.sin(PI * T * delta);
  return (num * num) / (T * T * s * s);
}
function measureRegister(c, qubits) { qubits.forEach((q, i) => c.measure(q, i)); }

// ═════════════════════════════════════════════════════════════════════════════
// Basics
// ═════════════════════════════════════════════════════════════════════════════
define({
  id: 'bell', name: 'Bell states', category: 'Basics',
  summary: 'Prepare one of the four maximally entangled two-qubit Bell states.',
  description: 'A Hadamard followed by a CNOT entangles two qubits; an extra X and/or Z selects which of the four Bell states is made. Measuring gives perfectly correlated (Φ) or anti-correlated (Ψ) bits, each outcome with probability ½. The sign (±) is invisible in the histogram but shows up as the relative phase in the state view.',
  params: [P.select('state', 'Bell state', 'phi+', ['phi+', 'phi-', 'psi+', 'psi-'])],
  build(p) {
    const c = new Circuit(2, 2);
    if (p.state.startsWith('psi')) c.add('x', 1);
    c.add('h', 0).add('cx', [0, 1]);
    if (p.state.endsWith('-')) c.add('z', 0);
    c.measureAll();
    c.meta.expected = p.state.startsWith('phi') ? 'Only 00 and 11 appear, each with probability 1/2.' : 'Only 01 and 10 appear, each with probability 1/2.';
    return c;
  },
  check(p, result) {
    const st = staticState(result);
    const [i, j] = p.state.startsWith('phi') ? [0, 3] : [1, 2];
    const sign = p.state.endsWith('-') ? -1 : 1;
    const target = new Float64Array(8);
    target[2 * i] = Math.SQRT1_2; target[2 * j] = sign * Math.SQRT1_2;
    const fid = stateFidelity(target, st);
    return verdict(Math.abs(fid - 1) < TOL, `Fidelity with the ${p.state} Bell state: ${f(fid)}.`, { fidelity: fid });
  },
});

define({
  id: 'superposition', name: 'Uniform superposition', category: 'Basics',
  summary: 'Hadamard on every qubit: all 2^n basis states with equal amplitude.',
  description: 'Applying H to each of n qubits turns |0…0⟩ into an equal superposition of all 2^n bit strings. This is the starting point of most quantum algorithms. Every amplitude should equal 2^(−n/2) with the same phase.',
  params: [P.int('n', 'Qubits', 3, 1, 16)],
  build(p) {
    const c = new Circuit(p.n, 0);
    for (let q = 0; q < p.n; q++) c.add('h', q);
    c.meta.expected = `All ${1 << p.n} amplitudes equal ${f(Math.pow(2, -p.n / 2))}.`;
    return c;
  },
  check(p, result) {
    const st = staticState(result), amp = Math.pow(2, -p.n / 2);
    let dev = 0;
    for (let i = 0; i < st.length; i += 2) dev = Math.max(dev, Math.abs(st[i] - amp), Math.abs(st[i + 1]));
    return verdict(dev < TOL, `Largest deviation of an amplitude from 2^(-n/2): ${dev.toExponential(2)}.`, { deviation: dev });
  },
});

define({
  id: 'qrng', name: 'Quantum random number generator', category: 'Basics',
  summary: 'Measure qubits in superposition to draw uniformly random bits.',
  description: 'Each qubit is put into (|0⟩+|1⟩)/√2 and measured, giving an unbiased random bit. With n qubits every n-bit number is equally likely. Look for a flat histogram; each shot is one random number.',
  params: [P.int('n', 'Random bits', 4, 1, 16)],
  build(p) {
    const c = new Circuit(p.n, p.n);
    for (let q = 0; q < p.n; q++) c.add('h', q);
    c.measureAll();
    c.meta.expected = `Each of the ${1 << p.n} outcomes has probability ${f(1 / (1 << p.n))}.`;
    return c;
  },
  check(p, result) {
    const probs = probsOf(result), want = 1 / (1 << p.n);
    let dev = 0;
    for (const x of probs) dev = Math.max(dev, Math.abs(x - want));
    const sample = Object.keys(result.counts || {})[0];
    return verdict(dev < TOL, `Outcome distribution is uniform to ${dev.toExponential(2)}${sample ? `; one sampled number: ${parseInt(sample, 2)}` : ''}.`, { deviation: dev });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Entanglement
// ═════════════════════════════════════════════════════════════════════════════
define({
  id: 'ghz', name: 'GHZ state', category: 'Entanglement',
  summary: 'n-qubit Greenberger–Horne–Zeilinger state (|0…0⟩ + |1…1⟩)/√2.',
  description: 'One Hadamard and a chain of CNOTs spread a superposition over all qubits. Only the all-zeros and all-ones strings are ever measured, each half of the time. The check also confirms the + relative phase through ⟨X…X⟩ = 1.',
  params: [P.int('n', 'Qubits', 3, 2, 20)],
  build(p) {
    const c = new Circuit(p.n, p.n).add('h', 0);
    for (let q = 0; q + 1 < p.n; q++) c.add('cx', [q, q + 1]);
    c.measureAll();
    c.meta.expected = `Only ${'0'.repeat(p.n)} and ${'1'.repeat(p.n)}, each with probability 1/2.`;
    return c;
  },
  check(p, result) {
    const st = staticState(result), last = (1 << p.n) - 1;
    const p0 = st[0] * st[0] + st[1] * st[1], p1 = st[2 * last] ** 2 + st[2 * last + 1] ** 2;
    const coherence = 2 * (st[0] * st[2 * last] + st[1] * st[2 * last + 1]);   // = ⟨X…X⟩ for this state
    const ok = Math.abs(p0 - 0.5) < TOL && Math.abs(p1 - 0.5) < TOL && Math.abs(coherence - 1) < TOL;
    return verdict(ok, `P(0…0) = ${f(p0)}, P(1…1) = ${f(p1)}, ⟨X…X⟩ = ${f(coherence)}.`, { p0, p1, coherence });
  },
});

define({
  id: 'w_state', name: 'W state', category: 'Entanglement',
  summary: 'Exact n-qubit W state: an equal superposition of all single-excitation strings.',
  description: 'Starting from one excited qubit, a cascade of controlled-RY and CNOT gates hands on exactly the right share of amplitude so that every qubit is the excited one with probability 1/n. Unlike GHZ, the W state stays entangled when a qubit is lost. Look for n outcomes of Hamming weight one, equally likely.',
  params: [P.int('n', 'Qubits', 3, 2, 16)],
  build(p) {
    const n = p.n, c = new Circuit(n, n).add('x', 0);
    for (let k = 0; k + 1 < n; k++) {
      c.add('cry', [k, k + 1], [2 * Math.acos(Math.sqrt(1 / (n - k)))]);
      c.add('cx', [k + 1, k]);
    }
    c.measureAll();
    c.meta.expected = `The ${n} one-hot strings, each with probability ${f(1 / n)}.`;
    return c;
  },
  check(p, result) {
    const st = staticState(result), amp = 1 / Math.sqrt(p.n);
    const target = new Float64Array(st.length);
    for (let q = 0; q < p.n; q++) target[2 * (1 << q)] = amp;
    const dist = stateDistance(st, target);
    return verdict(dist < 1e-9, `Distance from the exact W state (all amplitudes +1/√n): ${dist.toExponential(2)}.`, { distance: dist });
  },
});

const CHSH_SETTINGS = { ab: [0, 0], "ab'": [0, 1], "a'b": [1, 0], "a'b'": [1, 1] };
define({
  id: 'chsh', name: 'CHSH Bell test', category: 'Entanglement',
  summary: 'Measure a Bell pair in the four CHSH settings; quantum mechanics gives S = 2√2 > 2.',
  description: 'Alice measures Z or X, Bob measures (Z+X)/√2 or (Z−X)/√2 on a shared Bell pair. "all" lays the four settings side by side on four independent pairs so one run yields every correlator. The check computes E = P(same) − P(different) per setting and S = E(ab) + E(ab′) + E(a′b) − E(a′b′), which should be 2√2 ≈ 2.828, above the classical bound of 2.',
  params: [P.select('setting', 'Setting', 'all', ['all', 'ab', "ab'", "a'b", "a'b'"])],
  build(p) {
    const list = p.setting === 'all' ? Object.values(CHSH_SETTINGS) : [CHSH_SETTINGS[p.setting]];
    const c = new Circuit(2 * list.length, 2 * list.length);
    list.forEach(([a, b], k) => {
      const alice = 2 * k, bob = 2 * k + 1;
      c.add('h', alice).add('cx', [alice, bob]);
      if (a) c.add('h', alice);
      c.add('ry', bob, [b ? PI / 4 : -PI / 4]);
    });
    c.measureAll();
    c.meta.registers = list.map((s, k) => ({ name: `pair ${k} (a${s[0] ? "'" : ''} b${s[1] ? "'" : ''})`, qubits: [2 * k, 2 * k + 1] }));
    c.meta.expected = p.setting === 'all' ? 'S = E(ab) + E(ab′) + E(a′b) − E(a′b′) = 2√2 ≈ 2.8284.' : `Correlator E = ${p.setting === "a'b'" ? '−' : '+'}1/√2 ≈ ${p.setting === "a'b'" ? '-' : ''}0.7071.`;
    return c;
  },
  check(p, result) {
    const probs = probsOf(result), pairs = p.setting === 'all' ? 4 : 1;
    const E = [];
    for (let k = 0; k < pairs; k++) { const m = marginal(probs, [2 * k, 2 * k + 1]); E.push(m[0] + m[3] - m[1] - m[2]); }
    if (pairs === 1) {
      const want = (p.setting === "a'b'" ? -1 : 1) * Math.SQRT1_2;
      return verdict(Math.abs(E[0] - want) < TOL, `E(${p.setting}) = ${f(E[0])} (expected ${f(want)}).`, { correlators: E });
    }
    const S = E[0] + E[1] + E[2] - E[3];
    return verdict(Math.abs(S - 2 * Math.SQRT2) < TOL, `S = ${f(S)} (Tsirelson bound 2√2 = ${f(2 * Math.SQRT2)}, classical bound 2).`, { correlators: E, S });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Oracles & search
// ═════════════════════════════════════════════════════════════════════════════
define({
  id: 'deutsch_jozsa', name: 'Deutsch–Jozsa', category: 'Oracles & search',
  summary: 'Decide with one query whether a Boolean function is constant or balanced.',
  description: 'The oracle is either constant (always 0 or always 1) or the balanced parity function f(x) = mask·x. After one oracle call sandwiched between Hadamards, the input register reads all zeros exactly when f is constant. A classical algorithm needs up to 2^(n−1)+1 queries to be certain.',
  params: [P.int('n', 'Input qubits', 3, 1, 12), P.select('oracle', 'Oracle', 'balanced', ['balanced', 'constant-0', 'constant-1']), P.bits('mask', 'Parity mask (balanced)', '101')],
  build(p) {
    const n = p.n, c = new Circuit(n + 1, n);
    let mask = 0;
    if (p.oracle === 'balanced') {
      if (p.mask.length !== n) throw new AlgorithmError(`deutsch_jozsa: mask must have ${n} bits (got "${p.mask}").`);
      mask = bitsValue(p.mask);
      if (mask === 0) throw new AlgorithmError('deutsch_jozsa: an all-zero mask makes the "balanced" oracle constant; set at least one bit.');
    }
    c.add('x', n);
    for (let q = 0; q <= n; q++) c.add('h', q);
    c.barrier();
    if (p.oracle === 'constant-1') c.add('x', n);
    for (let q = 0; q < n; q++) if ((mask >> q) & 1) c.add('cx', [q, n]);
    c.barrier();
    for (let q = 0; q < n; q++) c.add('h', q);
    measureRegister(c, range(n));
    c.meta.registers = [{ name: 'input', qubits: range(n) }, { name: 'ancilla', qubits: [n] }];
    c.meta.expected = p.oracle === 'balanced' ? `Never ${'0'.repeat(n)} (it reads the mask ${p.mask}).` : `Always ${'0'.repeat(n)}.`;
    return c;
  },
  check(p, result) {
    const p0 = marginal(probsOf(result), range(p.n))[0];
    const want = p.oracle === 'balanced' ? 0 : 1;
    return verdict(Math.abs(p0 - want) < TOL, `P(input = 0…0) = ${f(p0)} → the function is ${p0 > 0.5 ? 'constant' : 'balanced'}.`, { pZero: p0 });
  },
});

define({
  id: 'bernstein_vazirani', name: 'Bernstein–Vazirani', category: 'Oracles & search',
  summary: 'Recover a hidden bit string s from f(x) = s·x with a single query.',
  description: 'The oracle computes the parity of the input bits selected by a secret string. Phase kickback writes the whole secret into the input register in one call, where classically n calls are needed. The measured string should be the secret with certainty.',
  params: [P.bits('secret', 'Secret string', '1011')],
  build(p) {
    const n = p.secret.length;
    if (n > 14) throw new AlgorithmError('bernstein_vazirani: the secret is limited to 14 bits.');
    const s = bitsValue(p.secret), c = new Circuit(n + 1, n);
    c.add('x', n);
    for (let q = 0; q <= n; q++) c.add('h', q);
    c.barrier();
    for (let q = 0; q < n; q++) if ((s >> q) & 1) c.add('cx', [q, n]);
    c.barrier();
    for (let q = 0; q < n; q++) c.add('h', q);
    measureRegister(c, range(n));
    c.meta.expected = `Always ${p.secret}.`;
    return c;
  },
  check(p, result) {
    const m = marginal(probsOf(result), range(p.secret.length));
    const best = argmax(m);
    return verdict(Math.abs(m[bitsValue(p.secret)] - 1) < TOL, `Measured ${bitstring(best, p.secret.length)} with probability ${f(m[best])}.`, { recovered: bitstring(best, p.secret.length) });
  },
});

define({
  id: 'simon', name: "Simon's algorithm", category: 'Oracles & search',
  summary: 'Find the hidden period s of a two-to-one function with f(x) = f(x ⊕ s).',
  description: 'The oracle copies x into a second register and, when a chosen bit of x is set, XORs s into it, which makes f(x) = f(x⊕s) and nothing else collide. Every measurement of the first register returns a random y with y·s = 0 (mod 2); n−1 independent ones determine s by linear algebra. The check confirms that exactly those y occur, uniformly, and solves for s.',
  params: [P.bits('secret', 'Hidden period s', '110')],
  build(p) {
    const n = p.secret.length;
    if (n > 8) throw new AlgorithmError('simon: the secret is limited to 8 bits (16 qubits).');
    const s = bitsValue(p.secret), c = new Circuit(2 * n, n);
    for (let q = 0; q < n; q++) c.add('h', q);
    c.barrier();
    for (let q = 0; q < n; q++) c.add('cx', [q, n + q]);
    if (s) {
      const pivot = Math.log2(s & -s);
      for (let q = 0; q < n; q++) if ((s >> q) & 1) c.add('cx', [pivot, n + q]);
    }
    c.barrier();
    for (let q = 0; q < n; q++) c.add('h', q);
    measureRegister(c, range(n));
    c.meta.registers = [{ name: 'x', qubits: range(n) }, { name: 'f(x)', qubits: range(n, n) }];
    c.meta.expected = s ? `Only strings y with y·s even, ${1 << (n - 1)} of them, equally likely.` : 'All strings equally likely (s = 0: the function is one-to-one).';
    return c;
  },
  check(p, result) {
    const n = p.secret.length, s = bitsValue(p.secret);
    const m = marginal(probsOf(result), range(n));
    const want = s ? 1 / (1 << (n - 1)) : 1 / (1 << n);
    let dev = 0;
    const support = [];
    for (let y = 0; y < m.length; y++) {
      const allowed = popcount(y & s) % 2 === 0;
      dev = Math.max(dev, Math.abs(m[y] - (allowed ? want : 0)));
      if (m[y] > 1e-12) support.push(y);
    }
    const solutions = [];
    for (let z = 1; z < 1 << n; z++) if (support.every(y => popcount(y & z) % 2 === 0)) solutions.push(z);
    const recovered = solutions.length === 1 ? solutions[0] : solutions.length === 0 ? 0 : -1;
    const ok = dev < TOL && recovered === s;
    return verdict(ok, `Every outcome is orthogonal to s (deviation ${dev.toExponential(2)}); solving the linear system gives s = ${recovered < 0 ? 'ambiguous' : bitstring(recovered, n)}.`, { recovered: recovered < 0 ? null : bitstring(recovered, n), support: support.map(y => bitstring(y, n)) });
  },
});

define({
  id: 'grover', name: "Grover's search", category: 'Oracles & search',
  summary: 'Amplify the marked states of an unstructured search in about √(N/M) iterations.',
  description: 'Each iteration flips the sign of the marked states (multi-controlled Z) and reflects about the uniform superposition. After k iterations the success probability is sin²((2k+1)θ) with sin θ = √(M/N); the default k is the optimal ⌊π/4θ⌋. Look for the marked strings dominating the histogram.',
  params: [P.int('n', 'Qubits', 3, 2, 12), P.bits('marked', 'Marked states', '101', true), P.int('iterations', 'Iterations (−1 = optimal)', -1, -1, 200)],
  build(p) {
    const n = p.n, marked = parseMarked(p.marked, n, 'grover'), qs = range(n);
    const theta = Math.asin(Math.sqrt(marked.length / (1 << n)));
    const k = p.iterations < 0 ? optimalGroverIterations(theta) : p.iterations;
    const c = new Circuit(n, n);
    for (const q of qs) c.add('h', q);
    for (let it = 0; it < k; it++) {
      c.barrier();
      for (const m of marked) appendPhaseFlip(c, qs, m);
      appendDiffusion(c, qs);
    }
    c.measureAll();
    c.meta.iterations = k;
    c.meta.expected = `Marked states found with probability sin²((2·${k}+1)θ) = ${f(Math.sin((2 * k + 1) * theta) ** 2)}.`;
    return c;
  },
  check(p, result) {
    const marked = parseMarked(p.marked, p.n, 'grover'), probs = probsOf(result);
    const theta = Math.asin(Math.sqrt(marked.length / (1 << p.n)));
    const k = p.iterations < 0 ? optimalGroverIterations(theta) : p.iterations;
    const want = Math.sin((2 * k + 1) * theta) ** 2;
    let got = 0, spread = 0;
    for (const m of marked) { got += probs[m]; spread = Math.max(spread, Math.abs(probs[m] - want / marked.length)); }
    return verdict(Math.abs(got - want) < TOL && spread < TOL, `P(marked) = ${f(got)} after ${k} iteration(s); theory sin²((2k+1)θ) = ${f(want)}.`, { success: got, theory: want, iterations: k });
  },
});

function amplificationSetup(p) {
  const marked = parseMarked(p.marked, p.n, 'amplitude_amplification');
  const p1 = Math.sin(p.angle / 2) ** 2;
  let a = 0;
  for (const m of marked) a += Math.pow(p1, popcount(m)) * Math.pow(1 - p1, p.n - popcount(m));
  const theta = Math.asin(Math.sqrt(a));
  return { marked, a, theta, k: p.iterations < 0 ? optimalGroverIterations(theta) : p.iterations };
}
define({
  id: 'amplitude_amplification', name: 'Amplitude amplification', category: 'Oracles & search',
  summary: 'Grover generalised: boost the success probability of any state-preparation circuit.',
  description: 'Here the preparation A is a biased rotation RY(angle) on every qubit, so the "good" states start with a small probability a. The operator Q = A·S₀·A†·S_good rotates towards the good subspace; after k rounds the probability is sin²((2k+1)·asin√a). Compare the histogram with a = the initial probability shown in the check.',
  params: [P.int('n', 'Qubits', 3, 2, 10), P.float('angle', 'RY angle of the preparation', PI / 3, 0.05, 3.09), P.bits('marked', 'Good states', '111', true), P.int('iterations', 'Rounds (−1 = optimal)', -1, -1, 200)],
  build(p) {
    const { marked, a, theta, k } = amplificationSetup(p), qs = range(p.n);
    const c = new Circuit(p.n, p.n);
    for (const q of qs) c.add('ry', q, [p.angle]);
    for (let it = 0; it < k; it++) {
      c.barrier();
      for (const m of marked) appendPhaseFlip(c, qs, m);
      for (const q of qs) c.add('ry', q, [-p.angle]);
      appendPhaseFlip(c, qs, 0);
      for (const q of qs) c.add('ry', q, [p.angle]);
    }
    c.measureAll();
    c.meta.iterations = k;
    c.meta.expected = `Good states: ${f(a)} before, sin²((2·${k}+1)·asin√a) = ${f(Math.sin((2 * k + 1) * theta) ** 2)} after ${k} round(s).`;
    return c;
  },
  check(p, result) {
    const { marked, a, theta, k } = amplificationSetup(p), probs = probsOf(result);
    const want = Math.sin((2 * k + 1) * theta) ** 2;
    let got = 0;
    for (const m of marked) got += probs[m];
    return verdict(Math.abs(got - want) < TOL, `P(good) = ${f(got)} after ${k} round(s) (initially ${f(a)}); theory ${f(want)}.`, { success: got, theory: want, initial: a, iterations: k });
  },
});

define({
  id: 'quantum_counting', name: 'Quantum counting', category: 'Oracles & search',
  summary: 'Estimate how many solutions a search problem has, by phase estimation on the Grover operator.',
  description: 'The Grover operator rotates by 2θ with sin²θ = M/N, so its eigenphases ±θ/π encode the number of marked states M. Phase estimation with t counting qubits reads that phase; M ≈ N·sin²(π·m/2^t) for outcome m. The check compares the whole counting-register distribution with the analytic one and decodes M from the most likely outcome.',
  params: [P.int('n', 'Search qubits', 3, 2, 5), P.int('counting', 'Counting qubits', 4, 2, 8), P.bits('marked', 'Marked states', '011,101', true)],
  build(p) {
    const t = p.counting, n = p.n, marked = parseMarked(p.marked, n, 'quantum_counting');
    const search = range(n, t), c = new Circuit(t + n, t);
    for (let q = 0; q < t + n; q++) c.add('h', q);
    for (let j = 0; j < t; j++) {
      c.barrier();
      for (let rep = 0; rep < 1 << j; rep++) {
        for (const m of marked) appendPhaseFlip(c, search, m, [j]);
        appendDiffusion(c, search, [j]);
      }
      // The diffusion above is −(2|s⟩⟨s|−1); controlled, that sign is a Z on the control. It
      // cancels for an even number of applications, so only counting qubit 0 needs it.
      if (j === 0) c.add('z', j);
    }
    c.barrier();
    appendQft(c, range(t), { inverse: true });
    measureRegister(c, range(t));
    c.meta.registers = [{ name: 'counting', qubits: range(t) }, { name: 'search', qubits: search }];
    c.meta.expected = `Peaks near m = 2^t·θ/π and its mirror; N·sin²(π·m/2^t) ≈ ${marked.length} marked states.`;
    return c;
  },
  check(p, result) {
    const t = p.counting, N = 1 << p.n, T = 1 << t;
    const M = parseMarked(p.marked, p.n, 'quantum_counting').length;
    const got = marginal(probsOf(result), range(t));
    const phase = Math.asin(Math.sqrt(M / N)) / PI;
    const want = Array.from({ length: T }, (_, m) => 0.5 * (qpeKernel(phase, m, t) + qpeKernel(-phase, m, t)));
    const dev = maxDiff(got, want);
    const peak = argmax(got);
    const estimate = N * Math.sin((PI * peak) / T) ** 2;
    const bound = (2 * PI * Math.sqrt(M * (N - M))) / T + (PI * PI * N) / (T * T);
    const ok = dev < 1e-8 && Math.abs(estimate - M) <= bound + 1e-9;
    return verdict(ok, `Most likely outcome m = ${peak} → M ≈ ${f(estimate, 3)} (true M = ${M}, guaranteed within ±${f(bound, 3)}); distribution matches theory to ${dev.toExponential(2)}.`, { estimate, rounded: Math.round(estimate), marked: M, bound, deviation: dev });
  },
});

define({
  id: 'hidden_shift', name: 'Hidden shift (bent function)', category: 'Oracles & search',
  summary: 'Find the shift s hidden in g(x) = f(x ⊕ s) for a bent function f, with one query to each.',
  description: 'f is the inner-product bent function f(u,v) = u·v, whose Fourier transform is again ±1 everywhere. Hadamards, the shifted oracle, Hadamards, the dual oracle and Hadamards map |0…0⟩ straight to |s⟩. Classically this needs many queries; here the shift is read off deterministically.',
  params: [P.bits('shift', 'Hidden shift', '1011')],
  build(p) {
    const n = p.shift.length;
    if (n % 2 || n > 12) throw new AlgorithmError('hidden_shift: the shift must have an even number of bits, at most 12.');
    const s = bitsValue(p.shift), half = n / 2, c = new Circuit(n, n);
    const hadamards = () => { for (let q = 0; q < n; q++) c.add('h', q); };
    const oracle = () => { for (let q = 0; q < half; q++) c.add('cz', [q, q + half]); };
    const shift = () => { for (let q = 0; q < n; q++) if ((s >> q) & 1) c.add('x', q); };
    hadamards(); shift(); oracle(); shift(); c.barrier();
    hadamards(); oracle(); c.barrier();
    hadamards();
    c.measureAll();
    c.meta.expected = `Always ${p.shift}.`;
    return c;
  },
  check(p, result) {
    const probs = probsOf(result), best = argmax(probs);
    return verdict(Math.abs(probs[bitsValue(p.shift)] - 1) < TOL, `Measured ${bitstring(best, p.shift.length)} with probability ${f(probs[best])}.`, { recovered: bitstring(best, p.shift.length) });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Transforms
// ═════════════════════════════════════════════════════════════════════════════
function defineQft(id, inverse) {
  define({
    id, name: inverse ? 'Inverse quantum Fourier transform' : 'Quantum Fourier transform', category: 'Transforms',
    summary: inverse ? 'Inverse QFT applied to a computational basis state.' : 'QFT applied to a computational basis state.',
    description: `The ${inverse ? 'inverse ' : ''}QFT maps |x⟩ to an equal-magnitude superposition whose phases wind ${inverse ? 'backwards ' : ''}x times around the circle: amplitude e^(${inverse ? '−' : ''}2πi·xy/2^n)/√(2^n) on |y⟩. All outcomes are equally likely; the information is in the phases (use the phase/Q-sphere view). Without the final swaps the output bits come out reversed; a non-zero approximation degree drops the smallest rotations.`,
    params: [P.int('n', 'Qubits', 4, 1, 12), P.int('input', 'Input basis state x', 5, 0, 4095), P.bool('swaps', 'Final swaps', true), P.int('approximation', 'Approximation degree', 0, 0, 11)],
    build(p) {
      if (p.input >= 1 << p.n) throw new AlgorithmError(`${id}: input ${p.input} does not fit in ${p.n} qubits.`);
      if (p.approximation > p.n - 1) throw new AlgorithmError(`${id}: approximation degree must be at most n − 1 = ${p.n - 1}.`);
      const c = new Circuit(p.n, 0);
      for (let q = 0; q < p.n; q++) if ((p.input >> q) & 1) c.add('x', q);
      c.barrier();
      appendQft(c, range(p.n), { swaps: p.swaps, approximation: p.approximation, inverse });
      c.meta.expected = `Uniform probabilities 1/${1 << p.n}; phase of |y⟩ is ${inverse ? '−' : ''}2π·${p.input}·y/${1 << p.n}${p.swaps ? '' : ' (bit-reversed y)'}.`;
      return c;
    },
    check(p, result) {
      const st = staticState(result), N = 1 << p.n;
      const ideal = new Float64Array(2 * N), model = new Float64Array(2 * N);
      for (let y = 0; y < N; y++) {
        // forward: ⟨y|A|x⟩; inverse: ⟨y|A†|x⟩ = conj⟨x|A|y⟩
        let [re, im] = inverse ? qftAmplitude(p.n, y, p.input, p.swaps, p.approximation) : qftAmplitude(p.n, p.input, y, p.swaps, p.approximation);
        model[2 * y] = re; model[2 * y + 1] = inverse ? -im : im;
        [re, im] = inverse ? qftAmplitude(p.n, y, p.input, p.swaps, 0) : qftAmplitude(p.n, p.input, y, p.swaps, 0);
        ideal[2 * y] = re; ideal[2 * y + 1] = inverse ? -im : im;
      }
      const dist = stateDistance(st, model), fid = stateFidelity(ideal, st);
      return verdict(dist < 1e-9, `State matches the closed-form ${p.approximation ? 'approximate ' : ''}transform to ${dist.toExponential(2)}; fidelity with the exact ${inverse ? 'inverse ' : ''}QFT: ${f(fid)}.`, { distance: dist, fidelityWithExact: fid });
    },
  });
}
defineQft('qft', false);
defineQft('iqft', true);

define({
  id: 'qpe', name: 'Quantum phase estimation', category: 'Transforms',
  summary: 'Estimate the eigenphase φ of the gate P(2πφ) to t bits.',
  description: 'The target qubit is the eigenstate |1⟩ of the phase gate P(2πφ). Controlled powers of the gate write φ into the phases of t counting qubits and an inverse QFT turns them into a binary number m ≈ φ·2^t. If φ has an exact t-bit expansion the answer is certain; otherwise the two nearest values dominate (the best one with probability ≥ 4/π² ≈ 0.405).',
  params: [P.float('phase', 'Phase φ (turns)', 0.3125, 0, 1), P.int('counting', 'Counting qubits', 4, 1, 12)],
  build(p) {
    const t = p.counting, c = new Circuit(t + 1, t);
    c.add('x', t);
    for (let q = 0; q < t; q++) c.add('h', q);
    for (let j = 0; j < t; j++) c.add('cp', [j, t], [2 * PI * p.phase * Math.pow(2, j)]);
    c.barrier();
    appendQft(c, range(t), { inverse: true });
    measureRegister(c, range(t));
    c.meta.registers = [{ name: 'counting', qubits: range(t) }, { name: 'eigenstate', qubits: [t] }];
    c.meta.expected = `Outcome m ≈ φ·2^t = ${f(p.phase * (1 << t), 4)} (read the counts as an integer and divide by ${1 << t}).`;
    return c;
  },
  check(p, result) {
    const t = p.counting, T = 1 << t;
    const got = marginal(probsOf(result), range(t));
    const want = Array.from({ length: T }, (_, m) => qpeKernel(p.phase, m, t));
    const dev = maxDiff(got, want), peak = argmax(got), estimate = peak / T;
    let err = Math.abs(estimate - p.phase); err = Math.min(err, 1 - err);
    const ok = dev < 1e-9 && err <= 0.5 / T + 1e-12 && got[peak] >= 4 / (PI * PI) - 1e-9;
    return verdict(ok, `Most likely outcome ${peak}/${T} = ${f(estimate)} (true φ = ${f(p.phase)}, error ${err.toExponential(2)} ≤ 1/2^(t+1)), probability ${f(got[peak])}.`, { estimate, error: err, peakProbability: got[peak], deviation: dev });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Arithmetic
// ═════════════════════════════════════════════════════════════════════════════
define({
  id: 'cuccaro_adder', name: 'Ripple-carry adder (Cuccaro)', category: 'Arithmetic',
  summary: 'Add two n-bit numbers in place with MAJ/UMA blocks and a single ancilla.',
  description: 'Register b is overwritten with the low n bits of a + b and the carry-out qubit receives the top bit, using only CNOT and Toffoli gates and one carry-in ancilla. Register a is returned unchanged. The measured value (carry bit on the left) is the integer a + b.',
  params: [P.int('n', 'Bits per operand', 3, 1, 6), P.int('a', 'a', 5, 0, 63), P.int('b', 'b', 6, 0, 63), P.bool('carryIn', 'Carry in', false)],
  build(p) {
    const n = p.n;
    if (p.a >= 1 << n || p.b >= 1 << n) throw new AlgorithmError(`cuccaro_adder: a and b must fit in ${n} bits.`);
    const A = (i) => 1 + i, B = (i) => 1 + n + i, cin = 0, cout = 2 * n + 1;
    const c = new Circuit(2 * n + 2, n + 1);
    if (p.carryIn) c.add('x', cin);
    for (let i = 0; i < n; i++) { if ((p.a >> i) & 1) c.add('x', A(i)); if ((p.b >> i) & 1) c.add('x', B(i)); }
    c.barrier();
    const carry = (i) => (i === 0 ? cin : A(i - 1));
    for (let i = 0; i < n; i++) c.add('cx', [A(i), B(i)]).add('cx', [A(i), carry(i)]).add('ccx', [carry(i), B(i), A(i)]);       // MAJ
    c.add('cx', [A(n - 1), cout]);
    for (let i = n - 1; i >= 0; i--) c.add('ccx', [carry(i), B(i), A(i)]).add('cx', [A(i), carry(i)]).add('cx', [carry(i), B(i)]); // UMA
    c.barrier();
    measureRegister(c, [...range(n, 1 + n), cout]);
    c.meta.registers = [{ name: 'carry in', qubits: [cin] }, { name: 'a', qubits: range(n, 1) }, { name: 'b → sum', qubits: range(n, 1 + n) }, { name: 'carry out', qubits: [cout] }];
    c.meta.expected = `Counts read ${bitstring(p.a + p.b + (p.carryIn ? 1 : 0), n + 1)} = ${p.a + p.b + (p.carryIn ? 1 : 0)}.`;
    return c;
  },
  check(p, result) {
    const n = p.n, probs = probsOf(result), want = p.a + p.b + (p.carryIn ? 1 : 0);
    const sum = marginal(probs, [...range(n, 1 + n), 2 * n + 1]);
    const aReg = marginal(probs, range(n, 1)), cin = marginal(probs, [0]);
    const ok = Math.abs(sum[want] - 1) < TOL && Math.abs(aReg[p.a] - 1) < TOL && Math.abs(cin[p.carryIn ? 1 : 0] - 1) < TOL;
    return verdict(ok, `Sum register reads ${argmax(sum)} (${p.a} + ${p.b}${p.carryIn ? ' + 1' : ''} = ${want}); a and the carry-in are restored.`, { sum: argmax(sum), expected: want });
  },
});

define({
  id: 'draper_adder', name: 'QFT adder (Draper)', category: 'Arithmetic',
  summary: 'Add a into b in Fourier space using only controlled phase rotations.',
  description: 'Register b (n+1 qubits, so the sum cannot overflow) is Fourier transformed; each bit of a then adds its weight as a phase, and the inverse transform turns the phases back into the binary number a + b. No carry qubits and no Toffolis are needed. The measured value is a + b.',
  params: [P.int('n', 'Bits per operand', 3, 1, 6), P.int('a', 'a', 5, 0, 63), P.int('b', 'b', 6, 0, 63)],
  build(p) {
    const n = p.n;
    if (p.a >= 1 << n || p.b >= 1 << n) throw new AlgorithmError(`draper_adder: a and b must fit in ${n} bits.`);
    const bReg = range(n + 1, n), c = new Circuit(2 * n + 1, n + 1);
    for (let i = 0; i < n; i++) { if ((p.a >> i) & 1) c.add('x', i); if ((p.b >> i) & 1) c.add('x', n + i); }
    c.barrier();
    appendQft(c, bReg, { swaps: false });
    c.barrier();
    for (let j = 0; j <= n; j++) for (let k = 0; k <= Math.min(j, n - 1); k++) c.add('cp', [k, bReg[j]], [PI / Math.pow(2, j - k)]);
    c.barrier();
    appendQft(c, bReg, { swaps: false, inverse: true });
    measureRegister(c, bReg);
    c.meta.registers = [{ name: 'a', qubits: range(n) }, { name: 'b → a+b', qubits: bReg }];
    c.meta.expected = `Counts read ${bitstring(p.a + p.b, n + 1)} = ${p.a + p.b}.`;
    return c;
  },
  check(p, result) {
    const n = p.n, probs = probsOf(result);
    const sum = marginal(probs, range(n + 1, n)), aReg = marginal(probs, range(n));
    const ok = Math.abs(sum[p.a + p.b] - 1) < 1e-9 && Math.abs(aReg[p.a] - 1) < 1e-9;
    return verdict(ok, `b register reads ${argmax(sum)} with probability ${f(sum[argmax(sum)])} (${p.a} + ${p.b} = ${p.a + p.b}).`, { sum: argmax(sum), expected: p.a + p.b });
  },
});

/**
 * Append |x⟩ → |a·x mod 15⟩ on a 4-qubit register (work[0] = least-significant bit), optionally
 * controlled. Multiplying by 2 modulo 15 = 2⁴−1 is a cyclic bit rotation and −1 is a bitwise NOT,
 * so every unit modulo 15 is a few (controlled) swaps and NOTs.
 */
export function appendMultiply15(c, a, work, control) {
  const swap = (i, j) => (control === undefined ? c.add('swap', [work[i], work[j]]) : c.add('cswap', [control, work[i], work[j]]));
  switch (a) {
    case 1: case 14: break;
    case 2: case 13: swap(2, 3); swap(1, 2); swap(0, 1); break;
    case 7: case 8: swap(0, 1); swap(1, 2); swap(2, 3); break;
    case 4: case 11: swap(1, 3); swap(0, 2); break;
    default: throw new AlgorithmError(`Multiplication by ${a} modulo 15 is not a permutation of 4-bit strings supported here (use a coprime to 15).`);
  }
  if ([7, 11, 13, 14].includes(a)) for (const q of work) (control === undefined ? c.add('x', q) : c.add('cx', [control, q]));
  return c;
}
const modpow = (base, exp, mod) => { let r = 1; for (let i = 0; i < exp; i++) r = (r * base) % mod; return r; };
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const lcm = (a, b) => (a / gcd(a, b)) * b;
/** Largest-denominator continued-fraction convergent of num/den with denominator ≤ maxDen. */
function bestDenominator(num, den, maxDen) {
  let q0 = 1, q1 = 0, a = num, b = den, best = 1;   // denominators of successive convergents
  while (b) {
    const t = Math.floor(a / b);
    [q0, q1] = [q1, t * q1 + q0];
    [a, b] = [b, a - t * b];
    if (q1 <= maxDen) best = q1; else break;
  }
  return best;
}
const UNITS_15 = [2, 4, 7, 8, 11, 13];

define({
  id: 'modmul_15', name: 'Modular multiplication mod 15', category: 'Arithmetic',
  summary: 'Reversible circuit for x → a·x mod 15, the building block of Shor’s demo.',
  description: 'Because 15 = 2⁴ − 1, doubling modulo 15 is a cyclic rotation of the four bits and negation is a bitwise NOT, so multiplication by any unit is just swaps and X gates. Shor’s algorithm applies controlled versions of these multipliers. The output register should read a·x mod 15. This shortcut only works for 15; a general modulus needs real modular arithmetic, which is far larger.',
  params: [P.select('a', 'Multiplier a', 7, UNITS_15), P.int('x', 'Input x', 3, 1, 14)],
  build(p) {
    const c = new Circuit(4, 4);
    for (let q = 0; q < 4; q++) if ((p.x >> q) & 1) c.add('x', q);
    c.barrier();
    appendMultiply15(c, p.a, range(4));
    c.measureAll();
    c.meta.expected = `Counts read ${bitstring((p.a * p.x) % 15, 4)} = ${(p.a * p.x) % 15}.`;
    return c;
  },
  check(p, result) {
    const probs = probsOf(result), want = (p.a * p.x) % 15;
    return verdict(Math.abs(probs[want] - 1) < TOL, `Output ${argmax(probs)}; ${p.a}·${p.x} mod 15 = ${want}.`, { output: argmax(probs), expected: want });
  },
});

define({
  id: 'shor_15', name: "Shor's period finding (N = 15)", category: 'Arithmetic',
  summary: 'Find the order r of a modulo 15 by phase estimation, then factor 15 = 3 × 5.',
  description: 'Counting qubit j controls multiplication by a^(2^j) mod 15 on a work register that starts in |1⟩; an inverse QFT then concentrates the counting register on multiples of 2^t/r. Continued fractions turn a measured m/2^t into a fraction with denominator r (or a divisor of it), and gcd(a^(r/2) ± 1, 15) gives the factors. The check recovers r from the peaks and compares it with the order found by brute force. This is the real method on one worked instance: the multipliers are hand-built for 15 only, so it factors nothing else, and it is no evidence about factoring numbers that matter.',
  params: [P.select('a', 'Base a', 7, UNITS_15), P.int('counting', 'Counting qubits', 4, 3, 10)],
  build(p) {
    const t = p.counting, work = range(4, t), c = new Circuit(t + 4, t);
    for (let q = 0; q < t; q++) c.add('h', q);
    c.add('x', work[0]);
    c.barrier();
    for (let j = 0; j < t; j++) appendMultiply15(c, modpow(p.a, Math.pow(2, j), 15), work, j);
    c.barrier();
    appendQft(c, range(t), { inverse: true });
    measureRegister(c, range(t));
    c.meta.registers = [{ name: 'counting', qubits: range(t) }, { name: 'work (a^x mod 15)', qubits: work }];
    c.meta.expected = 'Peaks at multiples of 2^t/r; continued fractions give the period r, and gcd(a^(r/2) ± 1, 15) = 3 and 5.';
    return c;
  },
  check(p, result) {
    const t = p.counting, T = 1 << t;
    let order = 1;
    while (modpow(p.a, order, 15) !== 1) order++;
    const got = marginal(probsOf(result), range(t));
    let dev = 0, found = 1, oneShot = 0;
    for (let m = 0; m < T; m++) {
      const onPeak = (m * order) % T === 0;
      dev = Math.max(dev, Math.abs(got[m] - (onPeak ? 1 / order : 0)));
      if (got[m] < 1e-9) continue;
      const den = bestDenominator(m, T, 14);
      found = lcm(found, den);
      if (modpow(p.a, den, 15) === 1) oneShot += got[m];
    }
    const half = modpow(p.a, found / 2, 15);
    const factors = found % 2 === 0 ? [gcd(half + 1, 15), gcd(half + 14, 15)].sort((x, y) => x - y) : [];
    const ok = dev < 1e-9 && found === order && factors.join('×') === '3×5';
    return verdict(ok, `Recovered period r = ${found} (brute force: ${order}); a single shot yields r directly with probability ${f(oneShot)}; factors ${factors.join(' × ') || 'not found'}.`, { period: found, order, factors, singleShotSuccess: oneShot, deviation: dev });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Protocols
// ═════════════════════════════════════════════════════════════════════════════
define({
  id: 'teleportation', name: 'Quantum teleportation', category: 'Protocols',
  summary: 'Move an unknown qubit state to another qubit with a Bell pair and two classical bits.',
  description: 'Alice entangles her message qubit with her half of a Bell pair and measures both; Bob applies X and/or Z depending on her two bits (feed-forward) and ends up holding the original state. With "verify" on, Bob undoes the state preparation and measures, so the third classical bit must always be 0. Without it, inspect Bob’s Bloch vector: it equals the prepared one in every shot.',
  params: [P.float('theta', 'θ of the message state', 1.1, 0, PI), P.float('phi', 'φ of the message state', 0.4, -PI, PI), P.bool('verify', 'Verify by un-preparing on Bob', true)],
  build(p) {
    const c = new Circuit(3, p.verify ? 3 : 2);
    c.add('u', 0, [p.theta, p.phi, 0]);
    c.add('h', 1).add('cx', [1, 2]);
    c.barrier();
    c.add('cx', [0, 1]).add('h', 0);
    c.measure(0, 0).measure(1, 1);
    c.add('x', 2, [], { cond: { bits: [1], value: 1 } });
    c.add('z', 2, [], { cond: { bits: [0], value: 1 } });
    if (p.verify) { c.barrier(); c.add('u', 2, [-p.theta, 0, -p.phi]); c.measure(2, 2); }
    c.meta.registers = [{ name: 'message', qubits: [0] }, { name: 'Alice', qubits: [1] }, { name: 'Bob', qubits: [2] }];
    c.meta.expected = p.verify ? 'The leftmost classical bit (Bob’s verification) is always 0; the other two are uniformly random.' : 'Bob’s qubit has the message’s Bloch vector in every shot.';
    return c;
  },
  check(p, result) {
    const b = blochVector(result.state, 3, 2);
    const want = p.verify ? [0, 0, 1] : [Math.sin(p.theta) * Math.cos(p.phi), Math.sin(p.theta) * Math.sin(p.phi), Math.cos(p.theta)];
    const blochErr = Math.hypot(b.x - want[0], b.y - want[1], b.z - want[2]);
    let bad = 0, total = 0;
    if (p.verify) for (const [key, k] of Object.entries(result.counts || {})) { total += k; if (countBit(key, 2)) bad += k; }
    const fidelity = 0.5 * (1 + b.x * want[0] + b.y * want[1] + b.z * want[2]);
    return verdict(blochErr < 1e-9 && bad === 0, `Teleportation fidelity ${f(fidelity)}${p.verify ? `; verification bit was 0 in ${total - bad} of ${total} shots` : ''}.`, { fidelity, blochError: blochErr, failedShots: bad, shots: total });
  },
});

define({
  id: 'superdense_coding', name: 'Superdense coding', category: 'Protocols',
  summary: 'Send two classical bits by transmitting a single qubit of a shared Bell pair.',
  description: 'Alice applies X and/or Z to her half of a Bell pair depending on her two-bit message and sends that one qubit to Bob. Bob’s Bell-basis measurement (CNOT, H, measure) recovers both bits with certainty. The counts show exactly the message.',
  params: [P.bits('message', 'Two-bit message', '10')],
  build(p) {
    if (p.message.length !== 2) throw new AlgorithmError('superdense_coding: the message must have exactly 2 bits.');
    const m = bitsValue(p.message), c = new Circuit(2, 2);
    c.add('h', 0).add('cx', [0, 1]);
    c.barrier();
    if (m & 2) c.add('x', 0);
    if (m & 1) c.add('z', 0);
    c.barrier();
    c.add('cx', [0, 1]).add('h', 0);
    c.measureAll();
    c.meta.expected = `Always ${p.message}.`;
    return c;
  },
  check(p, result) {
    const probs = probsOf(result);
    return verdict(Math.abs(probs[bitsValue(p.message)] - 1) < TOL, `Bob decodes ${bitstring(argmax(probs), 2)} with probability ${f(probs[argmax(probs)])}.`, { decoded: bitstring(argmax(probs), 2) });
  },
});

define({
  id: 'entanglement_swapping', name: 'Entanglement swapping', category: 'Protocols',
  summary: 'Entangle two qubits that never interacted by a Bell measurement on their partners.',
  description: 'Qubits 0–1 and 2–3 start as two independent Bell pairs. A Bell measurement on the middle qubits 1 and 2, followed by X/Z corrections on qubit 3, leaves the outer qubits 0 and 3 in the Bell state Φ⁺. With "verify" on, a final Bell-basis measurement of qubits 0 and 3 must give 00 in the two leftmost classical bits.',
  params: [P.bool('verify', 'Verify with a Bell measurement of qubits 0 and 3', true)],
  build(p) {
    const c = new Circuit(4, p.verify ? 4 : 2);
    c.add('h', 0).add('cx', [0, 1]).add('h', 2).add('cx', [2, 3]);
    c.barrier();
    c.add('cx', [1, 2]).add('h', 1);
    c.measure(1, 0).measure(2, 1);
    c.add('x', 3, [], { cond: { bits: [1], value: 1 } });
    c.add('z', 3, [], { cond: { bits: [0], value: 1 } });
    if (p.verify) { c.barrier(); c.add('cx', [0, 3]).add('h', 0); c.measure(0, 2).measure(3, 3); }
    c.meta.expected = p.verify ? 'The two leftmost classical bits are always 00.' : 'Qubits 0 and 3 end in Φ⁺: ⟨Z₀Z₃⟩ = ⟨X₀X₃⟩ = 1.';
    return c;
  },
  check(p, result) {
    if (p.verify) {
      let bad = 0, total = 0;
      for (const [key, k] of Object.entries(result.counts || {})) { total += k; if (countBit(key, 2) || countBit(key, 3)) bad += k; }
      return verdict(bad === 0 && total > 0, `Bell verification of the outer qubits gave 00 in ${total - bad} of ${total} shots.`, { failedShots: bad, shots: total });
    }
    const zz = expectationPauli(result.state, 4, 'ZIIZ'), xx = expectationPauli(result.state, 4, 'XIIX');
    return verdict(Math.abs(zz - 1) < 1e-9 && Math.abs(xx - 1) < 1e-9, `⟨Z₀Z₃⟩ = ${f(zz)}, ⟨X₀X₃⟩ = ${f(xx)}: the outer qubits are in Φ⁺.`, { zz, xx });
  },
});

function bb84Choices(p) {
  const rand = rng(p.seed), draw = () => Array.from({ length: p.rounds }, () => (rand() < 0.5 ? 0 : 1));
  const aliceBits = draw(), aliceBases = draw(), bobBases = draw(), eveBases = draw();
  const sifted = range(p.rounds).filter(i => aliceBases[i] === bobBases[i]);
  return { aliceBits, aliceBases, bobBases, eveBases, sifted, key: sifted.map(i => aliceBits[i]) };
}
define({
  id: 'bb84', name: 'BB84 key distribution (sketch)', category: 'Protocols',
  summary: 'One qubit per round: Alice encodes a random bit in a random basis, Bob measures in a random basis.',
  description: 'Rounds where Alice and Bob happened to pick the same basis (Z or X) form the sifted key: there Bob’s bit always equals Alice’s. In the other rounds his result is a coin flip and is discarded. With the eavesdropper on, Eve measures every qubit in her own random basis and resends it, which makes 50 % errors in the sifted rounds where she guessed the basis wrong: that disturbance is how she is detected. The seeded choices are stored in meta.bb84.',
  params: [P.int('rounds', 'Rounds (qubits)', 6, 1, 12), P.int('seed', 'Seed for bits and bases', 7, 0, 1000000), P.bool('eavesdropper', 'Intercept–resend eavesdropper', false)],
  build(p) {
    const ch = bb84Choices(p), n = p.rounds, c = new Circuit(n, p.eavesdropper ? 2 * n : n);
    for (let i = 0; i < n; i++) { if (ch.aliceBits[i]) c.add('x', i); if (ch.aliceBases[i]) c.add('h', i); }
    if (p.eavesdropper) {
      c.barrier();
      for (let i = 0; i < n; i++) { if (ch.eveBases[i]) c.add('h', i); c.measure(i, n + i); if (ch.eveBases[i]) c.add('h', i); }
    }
    c.barrier();
    for (let i = 0; i < n; i++) { if (ch.bobBases[i]) c.add('h', i); c.measure(i, i); }
    c.meta.bb84 = ch;
    c.meta.expected = p.eavesdropper ? 'Sifted rounds where Eve chose the wrong basis show ~50 % errors (about 25 % of the sifted key overall).' : `In the sifted rounds [${ch.sifted.join(', ')}] Bob’s bit equals Alice’s: key ${ch.key.join('') || '(empty)'}.`;
    return c;
  },
  check(p, result) {
    const ch = bb84Choices(p), n = p.rounds;
    if (!p.eavesdropper) {
      let dev = 0;
      for (let i = 0; i < n; i++) dev = Math.max(dev, Math.abs(probabilityOfOne(staticState(result), n, i) - (ch.aliceBases[i] === ch.bobBases[i] ? ch.aliceBits[i] : 0.5)));
      return verdict(dev < TOL, `Sifted key ${ch.key.join('') || '(empty)'} is reproduced exactly on rounds [${ch.sifted.join(', ')}]; the other rounds are 50/50 (deviation ${dev.toExponential(2)}).`, { key: ch.key.join(''), sifted: ch.sifted });
    }
    const errors = new Array(n).fill(0), eveWrong = new Array(n).fill(0);
    let total = 0;
    for (const [key, k] of Object.entries(result.counts || {})) {
      total += k;
      for (let i = 0; i < n; i++) {
        if (countBit(key, i) !== !!ch.aliceBits[i]) errors[i] += k;
        if (countBit(key, n + i) !== !!ch.aliceBits[i]) eveWrong[i] += k;
      }
    }
    let ok = total > 0, siftedErrors = 0, expected = 0;
    for (const i of ch.sifted) {
      const sameBasis = ch.eveBases[i] === ch.aliceBases[i];
      if (sameBasis) ok = ok && errors[i] === 0 && eveWrong[i] === 0;
      else ok = ok && Math.abs(errors[i] / total - 0.5) <= 5 * Math.sqrt(0.25 / total) + 1e-12;
      siftedErrors += errors[i];
      expected += sameBasis ? 0 : 0.5;
    }
    const qber = ch.sifted.length ? siftedErrors / (total * ch.sifted.length) : 0;
    return verdict(ok, `Sifted-key error rate ${f(qber, 4)} over ${total} shots (expected ${f(ch.sifted.length ? expected / ch.sifted.length : 0, 4)} for these basis choices; 0 without Eve).`, { qber, expectedQber: ch.sifted.length ? expected / ch.sifted.length : 0, shots: total });
  },
});

define({
  id: 'swap_test', name: 'Swap test', category: 'Protocols',
  summary: 'Estimate the overlap |⟨ψ|φ⟩|² of two states with one ancilla and a controlled-SWAP.',
  description: 'The ancilla is put in superposition, controls a swap of the two states and is interfered again. It reads 0 with probability ½ + ½|⟨ψ|φ⟩|², so identical states always give 0 and orthogonal states give 0 half of the time. The two single-qubit states are set by their Bloch angles.',
  params: [P.float('theta1', 'θ of ψ', 0.9, 0, PI), P.float('phi1', 'φ of ψ', 0.3, -PI, PI), P.float('theta2', 'θ of φ', 1.7, 0, PI), P.float('phi2', 'φ of φ', -0.8, -PI, PI)],
  build(p) {
    const c = new Circuit(3, 1);
    c.add('u', 1, [p.theta1, p.phi1, 0]).add('u', 2, [p.theta2, p.phi2, 0]);
    c.barrier();
    c.add('h', 0).add('cswap', [0, 1, 2]).add('h', 0);
    c.measure(0, 0);
    c.meta.expected = 'P(ancilla = 0) = 1/2 + |⟨ψ|φ⟩|²/2.';
    return c;
  },
  check(p, result) {
    const d = p.phi2 - p.phi1;
    const re = Math.cos(p.theta1 / 2) * Math.cos(p.theta2 / 2) + Math.cos(d) * Math.sin(p.theta1 / 2) * Math.sin(p.theta2 / 2);
    const im = Math.sin(d) * Math.sin(p.theta1 / 2) * Math.sin(p.theta2 / 2);
    const overlap = re * re + im * im;
    const p0 = 1 - probabilityOfOne(staticState(result), 3, 0);
    return verdict(Math.abs(p0 - (0.5 + 0.5 * overlap)) < TOL, `P(0) = ${f(p0)} → |⟨ψ|φ⟩|² = ${f(2 * p0 - 1)} (closed form ${f(overlap)}).`, { p0, overlapEstimate: 2 * p0 - 1, overlap });
  },
});

define({
  id: 'hadamard_test', name: 'Hadamard test', category: 'Protocols',
  summary: 'Read the real or imaginary part of ⟨ψ|U|ψ⟩ from one ancilla qubit.',
  description: 'The ancilla controls U between two Hadamards; its ⟨Z⟩ = P(0) − P(1) equals Re⟨ψ|U|ψ⟩, and with an extra S† it equals Im⟨ψ|U|ψ⟩. Here ψ = RY(α)|0⟩ and U is the phase gate P(λ), so the exact value is cos²(α/2) + e^{iλ}·sin²(α/2). This primitive underlies many variational and phase-estimation routines.',
  params: [P.float('alpha', 'α (state RY angle)', 1.2, 0, PI), P.float('lambda', 'λ (phase of U)', 0.7, -PI, PI), P.select('part', 'Part', 'real', ['real', 'imag'])],
  build(p) {
    const c = new Circuit(2, 1);
    c.add('ry', 1, [p.alpha]);
    c.barrier();
    c.add('h', 0);
    if (p.part === 'imag') c.add('sdg', 0);
    c.add('cp', [0, 1], [p.lambda]).add('h', 0);
    c.measure(0, 0);
    c.meta.expected = `P(0) − P(1) = ${p.part === 'real' ? 'Re' : 'Im'}⟨ψ|U|ψ⟩.`;
    return c;
  },
  check(p, result) {
    const s2 = Math.sin(p.alpha / 2) ** 2;
    const want = p.part === 'real' ? 1 - s2 + Math.cos(p.lambda) * s2 : Math.sin(p.lambda) * s2;
    const got = 1 - 2 * probabilityOfOne(staticState(result), 2, 0);
    return verdict(Math.abs(got - want) < TOL, `⟨Z⟩ of the ancilla = ${f(got)}; ${p.part === 'real' ? 'Re' : 'Im'}⟨ψ|U|ψ⟩ = ${f(want)}.`, { measured: got, exact: want });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Variational
// ═════════════════════════════════════════════════════════════════════════════
function entanglerPairs(n, pattern) {
  const pairs = [];
  if (pattern === 'full') { for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push([i, j]); return pairs; }
  for (let i = 0; i + 1 < n; i++) pairs.push([i, i + 1]);
  if (pattern === 'circular' && n > 2) pairs.push([n - 1, 0]);
  return pairs;
}
/**
 * Layered ansatz: a rotation layer, then `layers` × (entangling layer + rotation layer), with
 * symbolic parameters θ[0], θ[1], … in order of appearance.
 * @param {number} n  @param {number} layers  @param {{rotations?: string[], entangler?: string, entanglement?: 'linear'|'circular'|'full'}} [opts]
 * @returns {Circuit}
 */
export function layeredAnsatz(n, layers, opts = {}) {
  const { rotations = ['ry', 'rz'], entangler = 'cx', entanglement = 'linear' } = opts;
  const c = new Circuit(n, 0, 'ansatz');
  let index = 0;
  const rotationLayer = () => { for (const gate of rotations) for (let q = 0; q < n; q++) c.add(gate, q, [`θ[${index++}]`]); };
  rotationLayer();
  for (let l = 0; l < layers; l++) {
    for (const pair of entanglerPairs(n, entanglement)) c.add(entangler, pair);
    rotationLayer();
  }
  return c;
}
function seededAngles(circuitOrCount, seed) {
  const rand = rng(seed), out = {};
  for (let i = 0; i < circuitOrCount; i++) out[`θ[${i}]`] = (2 * rand() - 1) * PI;
  return out;
}
const ansatzCounts = (p, perQubit) => ({ parameters: p.n * perQubit * (p.layers + 1), entanglers: p.layers * entanglerPairs(p.n, p.entanglement).length });

define({
  id: 'hardware_efficient_ansatz', name: 'Hardware-efficient ansatz', category: 'Variational',
  summary: 'Layers of single-qubit rotations and entangling gates with symbolic angles θ[i].',
  description: 'The standard VQE trial circuit: alternating layers of parameterised rotations on every qubit and a fixed pattern of two-qubit gates (linear chain, ring or all pairs). The angles are free symbols θ[0], θ[1], … to be bound by an optimiser; meta.bindings holds a seeded example so the circuit can be run as is. All angles zero gives |0…0⟩.',
  params: [P.int('n', 'Qubits', 4, 1, 12), P.int('layers', 'Entangling layers', 2, 0, 8), P.select('entanglement', 'Entanglement', 'linear', ['linear', 'circular', 'full']), P.select('rotations', 'Rotation block', 'ry-rz', ['ry-rz', 'ry', 'rx-rz']), P.select('entangler', 'Entangling gate', 'cx', ['cx', 'cz']), P.int('seed', 'Seed of the example angles', 1, 0, 1000000)],
  build(p) {
    const c = layeredAnsatz(p.n, p.layers, { rotations: p.rotations.split('-'), entangler: p.entangler, entanglement: p.entanglement });
    const k = ansatzCounts(p, p.rotations.split('-').length);
    c.meta.expected = `${k.parameters} free parameters θ[0…${k.parameters - 1}] and ${k.entanglers} ${p.entangler} gates; a normalised state for any binding.`;
    return c;
  },
  bindings: (p) => seededAngles(ansatzCounts(p, p.rotations.split('-').length).parameters, p.seed),
  check(p, result) {
    const built = Circuit.from(buildAlgorithm('hardware_efficient_ansatz', p)), k = ansatzCounts(p, p.rotations.split('-').length);
    let norm = 0;
    for (const x of staticState(result)) norm += x * x;
    const ok = built.parameters().length === k.parameters && (built.countOps()[p.entangler] || 0) === k.entanglers && Math.abs(norm - 1) < 1e-9 && result.qubits === p.n;
    return verdict(ok, `${built.parameters().length} parameters (formula n·r·(L+1) = ${k.parameters}), ${k.entanglers} entangling gates, state norm ${f(norm)}.`, { parameters: built.parameters().length, entanglers: k.entanglers, norm });
  },
});

define({
  id: 'real_amplitudes', name: 'Real-amplitudes ansatz', category: 'Variational',
  summary: 'RY rotations and CNOTs only: a trial state whose amplitudes are all real.',
  description: 'Because RY and CNOT have real matrices, every state this circuit can reach has real amplitudes, which is enough for many chemistry and optimisation Hamiltonians and halves the parameter count. Parameters are θ[i]; meta.bindings holds a seeded example. The check confirms that no amplitude has an imaginary part.',
  params: [P.int('n', 'Qubits', 3, 1, 12), P.int('layers', 'Repetitions', 2, 0, 8), P.select('entanglement', 'Entanglement', 'linear', ['linear', 'circular', 'full']), P.int('seed', 'Seed of the example angles', 1, 0, 1000000)],
  build(p) {
    const c = layeredAnsatz(p.n, p.layers, { rotations: ['ry'], entangler: 'cx', entanglement: p.entanglement });
    c.meta.expected = `${ansatzCounts(p, 1).parameters} parameters; all amplitudes real.`;
    return c;
  },
  bindings: (p) => seededAngles(ansatzCounts(p, 1).parameters, p.seed),
  check(p, result) {
    const st = staticState(result);
    let imag = 0, norm = 0;
    for (let i = 0; i < st.length; i += 2) { imag = Math.max(imag, Math.abs(st[i + 1])); norm += st[i] * st[i] + st[i + 1] * st[i + 1]; }
    const count = Circuit.from(buildAlgorithm('real_amplitudes', p)).parameters().length;
    return verdict(imag < 1e-12 && Math.abs(norm - 1) < 1e-9 && count === ansatzCounts(p, 1).parameters, `Largest imaginary part ${imag.toExponential(2)}; ${count} parameters; norm ${f(norm)}.`, { maxImaginary: imag, parameters: count });
  },
});

/** Parse "0-1, 1-2:0.5" into edges and weights. */
export function parseEdges(text) {
  const edges = [], weights = [];
  for (const item of String(text).split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d+)-(\d+)(?::(-?\d*\.?\d+(?:[eE][+-]?\d+)?))?$/.exec(item);
    if (!m) throw new AlgorithmError(`Bad edge "${item}": write edges as "0-1" or weighted "0-1:0.5", separated by commas.`);
    const a = Number(m[1]), b = Number(m[2]);
    if (a === b) throw new AlgorithmError(`Bad edge "${item}": a node cannot be joined to itself.`);
    edges.push([a, b]); weights.push(m[3] === undefined ? 1 : Number(m[3]));
  }
  if (!edges.length) throw new AlgorithmError('The edge list is empty.');
  return { edges, weights };
}
function qaoaGraph(p) {
  let edges, weights, n = p.n;
  if (p.graph === 'custom') { ({ edges, weights } = parseEdges(p.edges)); n = Math.max(...edges.flat()) + 1; }
  else {
    if (p.graph === 'triangle') n = 3;
    edges = p.graph === 'complete' ? entanglerPairs(n, 'full') : p.graph === 'path' ? entanglerPairs(n, 'linear')
      : p.graph === 'star' ? range(n - 1, 1).map(q => [0, q]) : entanglerPairs(n, 'circular');
    weights = edges.map(() => 1);
  }
  if (n > 14) throw new AlgorithmError('qaoa_maxcut: the template is limited to 14 nodes.');
  return { edges, weights, n };
}
/** Direct QAOA simulation (diagonal phases and per-qubit mixer on the amplitudes), independent of the gate library. */
function qaoaDirect(g, gammas, betas) {
  const N = 1 << g.n;
  const st = new Float64Array(2 * N).fill(0);
  for (let z = 0; z < N; z++) st[2 * z] = 1 / Math.sqrt(N);
  const cuts = new Float64Array(N);
  for (let z = 0; z < N; z++) cuts[z] = cutValue(z, g.edges, g.weights);
  gammas.forEach((gamma, l) => {
    for (let z = 0; z < N; z++) {
      const cs = Math.cos(gamma * cuts[z]), sn = -Math.sin(gamma * cuts[z]);
      const re = st[2 * z], im = st[2 * z + 1];
      st[2 * z] = re * cs - im * sn; st[2 * z + 1] = re * sn + im * cs;
    }
    const cb = Math.cos(betas[l]), sb = Math.sin(betas[l]);
    for (let q = 0; q < g.n; q++) for (let z = 0; z < N; z++) {
      if (z & (1 << q)) continue;
      const w = z | (1 << q);
      const ar = st[2 * z], ai = st[2 * z + 1], br = st[2 * w], bi = st[2 * w + 1];
      // exp(−iβX) = [[cos β, −i sin β], [−i sin β, cos β]]
      st[2 * z] = cb * ar + sb * bi; st[2 * z + 1] = cb * ai - sb * br;
      st[2 * w] = cb * br + sb * ai; st[2 * w + 1] = cb * bi - sb * ar;
    }
  });
  let expected = 0;
  for (let z = 0; z < N; z++) expected += (st[2 * z] ** 2 + st[2 * z + 1] ** 2) * cuts[z];
  return { expected, cuts };
}
define({
  id: 'qaoa_maxcut', name: 'QAOA for MaxCut', category: 'Variational',
  summary: 'Alternating cost and mixer layers with symbolic γ[i], β[i] for a graph’s maximum cut.',
  description: 'Each layer applies exp(−iγC), a ZZ rotation per edge that phases bit strings by their cut value, then exp(−iβΣX), which mixes them. An optimiser tunes γ[i], β[i] to maximise the expected cut ⟨C⟩ (see the qaoa driver), which is a heuristic with no guarantee: at these sizes a classical solver finds the true maximum cut faster, and the honest use of this template is to study the method, not to beat it. meta.bindings holds an untuned example; the check reproduces its ⟨C⟩ with an independent direct simulation.',
  params: [P.select('graph', 'Graph', 'ring', ['ring', 'triangle', 'complete', 'path', 'star', 'custom']), P.int('n', 'Nodes', 4, 2, 14), P.text('edges', 'Edges (custom graph)', '0-1, 1-2, 2-0, 2-3'), P.int('layers', 'Layers p', 1, 1, 6)],
  build(p) {
    const g = qaoaGraph(p);
    const c = qaoaCircuit(g.edges, g.weights, p.layers, g.n);
    c.clbits = g.n;
    c.measureAll();
    c.meta.graph = g;
    c.meta.expected = `With tuned angles the high-cut bit strings dominate; parameters γ[0…${p.layers - 1}], β[0…${p.layers - 1}].`;
    return c;
  },
  bindings(p) {
    const out = {};
    for (let l = 0; l < p.layers; l++) { out[`γ[${l}]`] = (0.6 * (l + 1)) / p.layers; out[`β[${l}]`] = 0.5 * (1 - l / (p.layers + 1)); }
    return out;
  },
  check(p, result, bindings) {
    const g = qaoaGraph(p), probs = probsOf(result);
    const direct = qaoaDirect(g, range(p.layers).map(l => bindings[`γ[${l}]`]), range(p.layers).map(l => bindings[`β[${l}]`]));
    let got = 0, best = 0;
    for (let z = 0; z < probs.length; z++) { got += probs[z] * direct.cuts[z]; best = Math.max(best, direct.cuts[z]); }
    return verdict(Math.abs(got - direct.expected) < 1e-9, `Expected cut ⟨C⟩ = ${f(got)} at these angles (independent simulation: ${f(direct.expected)}); the optimum cut is ${f(best)}.`, { expectedCut: got, reference: direct.expected, optimalCut: best });
  },
});

define({
  id: 'ucc_h2', name: 'UCC ansatz for H₂ (2 qubits)', category: 'Variational',
  summary: 'One-parameter unitary-coupled-cluster circuit for the two-qubit H₂ Hamiltonian.',
  description: 'Starting from the Hartree–Fock state |01⟩, the single excitation exp(−iθ·Y₀X₁) mixes in |10⟩: the state is cos θ|01⟩ − sin θ|10⟩, which spans the whole symmetry sector of the ground state. Minimising the energy of the 0.735 Å H₂ Hamiltonian over the single angle θ[0] reaches the exact ground energy (see the vqe driver). The check compares the state and its energy with the closed form. This is one worked instance: the Hamiltonian is the published two-qubit H₂ reduction at one bond length, and a 2×2 eigenvalue problem that any laptop solves directly — real molecules need an integral pipeline this template does not have.',
  params: [],
  build() {
    const c = new Circuit(2, 0);
    c.add('x', 0);
    c.barrier();
    c.add('sdg', 0).add('h', 0).add('h', 1).add('rzz', [0, 1], ['2*θ[0]']).add('h', 0).add('s', 0).add('h', 1);
    c.meta.expected = 'State cos θ|01⟩ − sin θ|10⟩; its energy is a 2×2 quadratic form in (cos θ, sin θ).';
    return c;
  },
  bindings: () => ({ 'θ[0]': 0.2 }),
  check(p, result, bindings) {
    const theta = bindings['θ[0]'], st = staticState(result), h = h2Hamiltonian(0.735);
    const target = new Float64Array(8);
    target[2] = Math.cos(theta); target[4] = -Math.sin(theta);
    const dist = stateDistance(st, target);
    const e01 = h.II - h.ZZ - h.IZ + h.ZI, e10 = h.II - h.ZZ + h.IZ - h.ZI;
    const closed = e01 * Math.cos(theta) ** 2 + e10 * Math.sin(theta) ** 2 - 2 * h.XX * Math.sin(theta) * Math.cos(theta);
    let energy = 0;
    for (const [pauli, coeff] of Object.entries(h)) energy += coeff * expectationPauli(st, 2, pauli);
    const minimum = 0.5 * (e01 + e10) - Math.hypot(0.5 * (e01 - e10), h.XX);
    return verdict(dist < 1e-9 && Math.abs(energy - closed) < 1e-9, `E(θ = ${f(theta)}) = ${f(energy)} Ha (closed form ${f(closed)}); the minimum over θ is ${f(minimum)} Ha.`, { energy, closedForm: closed, minimum, distance: dist });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Simulation
// ═════════════════════════════════════════════════════════════════════════════
/** Rigorous (loose) product-formula error bounds from ‖[A,B]‖ ≤ 2‖A‖‖B‖ (Childs et al., PRX 11, 011020). */
function trotterBound(order, time, steps, normA, normB) {
  const t = Math.abs(time);
  return order === 1 ? (t * t * normA * normB) / steps : (t * t * t * normA * normB * (normA + normB)) / (3 * steps * steps);
}
function trotterVerdict(result, hamiltonian, initial, p, normA, normB, extra = '', extraOk = true, details = {}) {
  const st = staticState(result);
  const exact = exactEvolution(hamiltonian, initial, p.time);
  const error = stateDistance(st, exact), fidelity = stateFidelity(exact, st);
  const bound = trotterBound(p.order, p.time, p.steps, normA, normB);
  return verdict(error <= bound + 1e-9 && extraOk, `Fidelity with exact exp(−iHt): ${f(fidelity)}; state error ${error.toExponential(3)} ≤ order-${p.order} Trotter bound ${bound.toExponential(3)}.${extra}`, { fidelity, error, bound, ...details });
}

define({
  id: 'ising_trotter', name: 'Trotterised transverse-field Ising model', category: 'Simulation',
  summary: 'Time evolution under H = −J ΣZZ − h ΣX by first- or second-order Trotter steps.',
  description: 'The evolution exp(−iHt) is split into `steps` slices; each applies the ZZ couplings (RZZ gates) and the transverse field (RX gates) one after the other, or symmetrically for order 2. The splitting error falls like 1/steps (order 1) or 1/steps² (order 2). The check compares the state with the exact evolution of the same Hamiltonian and with the analytic error bound.',
  params: [P.int('n', 'Spins', 4, 2, 10), P.float('J', 'Coupling J', 1, -5, 5), P.float('h', 'Field h', 0.8, -5, 5), P.float('time', 'Time t', 1, 0, 10), P.int('steps', 'Trotter steps', 4, 1, 200), P.select('order', 'Order', 1, [1, 2]), P.bool('periodic', 'Periodic chain', false)],
  build(p) {
    const c = new Circuit(p.n, 0), dt = p.time / p.steps, bonds = chainBonds(p.n, p.periodic);
    const couplings = () => { for (const b of bonds) c.add('rzz', b, [-2 * p.J * dt]); };
    const field = (fraction) => { for (let q = 0; q < p.n; q++) c.add('rx', q, [-2 * p.h * dt * fraction]); };
    for (let s = 0; s < p.steps; s++) {
      if (p.order === 1) { couplings(); field(1); } else { field(0.5); couplings(); field(0.5); }
      if (s + 1 < p.steps) c.barrier();
    }
    c.meta.expected = `Approximates exp(−iHt)|0…0⟩ with error O(t^${p.order + 1}/steps^${p.order}).`;
    return c;
  },
  check(p, result) {
    const bonds = chainBonds(p.n, p.periodic).length;
    return trotterVerdict(result, isingHamiltonian(p.n, p.J, p.h, p.periodic), basisState(p.n, 0), p, Math.abs(p.J) * bonds, Math.abs(p.h) * p.n);
  },
});

function xxzInitial(p) {
  let index = 0;
  for (let q = 0; q < p.n; q++) if (p.initial === 'neel' ? q % 2 === 1 : q >= p.n / 2) index |= 1 << q;
  return index;
}
define({
  id: 'heisenberg_xxz', name: 'Heisenberg XXZ Trotter evolution', category: 'Simulation',
  summary: 'Spin-chain dynamics under H = J Σ(XX + YY + ΔZZ) with even/odd bond Trotter steps.',
  description: 'Each bond term is applied exactly with RXX, RYY and RZZ rotations (they commute on one bond); even and odd bonds are alternated, which is the only source of Trotter error. Starting from a Néel or domain-wall state, the spins exchange while the total magnetisation ΣZ stays exactly conserved. The check verifies the conservation law and the distance from the exact evolution.',
  params: [P.int('n', 'Spins', 4, 2, 10), P.float('J', 'Exchange J', 1, -5, 5), P.float('delta', 'Anisotropy Δ', 0.5, -5, 5), P.float('time', 'Time t', 0.8, 0, 10), P.int('steps', 'Trotter steps', 4, 1, 200), P.select('order', 'Order', 1, [1, 2]), P.select('initial', 'Initial state', 'neel', ['neel', 'domain-wall'])],
  build(p) {
    const c = new Circuit(p.n, 0), dt = p.time / p.steps, start = xxzInitial(p);
    for (let q = 0; q < p.n; q++) if ((start >> q) & 1) c.add('x', q);
    c.barrier();
    const bonds = chainBonds(p.n), even = bonds.filter(b => b[0] % 2 === 0), odd = bonds.filter(b => b[0] % 2 === 1);
    const apply = (set, fraction) => { for (const b of set) c.add('rxx', b, [2 * p.J * dt * fraction]).add('ryy', b, [2 * p.J * dt * fraction]).add('rzz', b, [2 * p.J * p.delta * dt * fraction]); };
    for (let s = 0; s < p.steps; s++) {
      if (p.order === 1) { apply(even, 1); apply(odd, 1); } else { apply(even, 0.5); apply(odd, 1); apply(even, 0.5); }
      if (s + 1 < p.steps) c.barrier();
    }
    c.meta.expected = `Total magnetisation ΣZ stays at ${p.n - 2 * popcount(start)}; state error O(t^${p.order + 1}/steps^${p.order}).`;
    return c;
  },
  check(p, result) {
    const start = xxzInitial(p), st = staticState(result);
    let magnetisation = 0;
    for (let q = 0; q < p.n; q++) magnetisation += expectationPauli(st, p.n, pauliString(p.n, { [q]: 'Z' }));
    const want = p.n - 2 * popcount(start);
    const bonds = chainBonds(p.n), perBond = Math.abs(p.J) * (2 + Math.abs(p.delta));
    const nEven = bonds.filter(b => b[0] % 2 === 0).length;
    return trotterVerdict(result, heisenbergHamiltonian(p.n, p.J, p.delta), basisState(p.n, start), p, perBond * nEven, perBond * (bonds.length - nEven),
      ` ΣZ = ${f(magnetisation)} (conserved value ${want}).`, Math.abs(magnetisation - want) < 1e-9, { magnetisation });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Error correction demos
// ═════════════════════════════════════════════════════════════════════════════
const REPETITION_ERRORS = { none: { qubit: -1, syndrome: 0 }, x0: { qubit: 0, syndrome: 1 }, x1: { qubit: 1, syndrome: 3 }, x2: { qubit: 2, syndrome: 2 } };
define({
  id: 'repetition_code', name: 'Three-qubit bit-flip code', category: 'Error correction demos',
  summary: 'Encode, inject an X error, extract the syndrome with ancillas and correct by feed-forward.',
  description: 'A qubit α|0⟩+β|1⟩ is encoded as α|000⟩+β|111⟩. Two ancillas measure the parities Z₀Z₁ and Z₁Z₂ without disturbing the encoded information; the two syndrome bits locate a single bit flip, which a classically controlled X then undoes. This is a demonstration of the mechanism: it catches one bit flip and nothing else — not phase errors, not two flips — so it protects nothing on real hardware. With "verify" on, the data is decoded and un-prepared so the three leftmost classical bits must read 000.',
  params: [P.float('theta', 'θ of the encoded state', 1.0, 0, PI), P.select('error', 'Injected error', 'x1', ['none', 'x0', 'x1', 'x2']), P.bool('verify', 'Decode and verify', true)],
  build(p) {
    const c = new Circuit(5, p.verify ? 5 : 2), err = REPETITION_ERRORS[p.error];
    c.add('ry', 0, [p.theta]).add('cx', [0, 1]).add('cx', [0, 2]);
    c.barrier();
    if (err.qubit >= 0) c.add('x', err.qubit);
    c.barrier();
    c.add('cx', [0, 3]).add('cx', [1, 3]).add('cx', [1, 4]).add('cx', [2, 4]);
    c.measure(3, 0).measure(4, 1);
    c.add('x', 0, [], { cond: { bits: [0, 1], value: 1 } });
    c.add('x', 1, [], { cond: { bits: [0, 1], value: 3 } });
    c.add('x', 2, [], { cond: { bits: [0, 1], value: 2 } });
    if (p.verify) { c.barrier(); c.add('cx', [0, 2]).add('cx', [0, 1]).add('ry', 0, [-p.theta]); c.measure(0, 2).measure(1, 3).measure(2, 4); }
    c.meta.registers = [{ name: 'data', qubits: [0, 1, 2] }, { name: 'syndrome ancillas', qubits: [3, 4] }];
    c.meta.expected = `Syndrome bits (rightmost two) read ${bitstring(err.syndrome, 2)}${p.verify ? '; the three verification bits read 000' : '; the data returns to α|000⟩+β|111⟩'}.`;
    return c;
  },
  check(p, result) {
    const err = REPETITION_ERRORS[p.error];
    let bad = 0, total = 0;
    for (const [key, k] of Object.entries(result.counts || {})) {
      total += k;
      const syndrome = (countBit(key, 0) ? 1 : 0) | (countBit(key, 1) ? 2 : 0);
      if (syndrome !== err.syndrome || (p.verify && (countBit(key, 2) || countBit(key, 3) || countBit(key, 4)))) bad += k;
    }
    let stateOk = true, note = '';
    if (!p.verify) {
      const rho = reducedDensity(result.state, 5, [0, 1, 2]);
      const c2 = Math.cos(p.theta / 2) ** 2, cs = Math.cos(p.theta / 2) * Math.sin(p.theta / 2);
      const dev = Math.max(Math.abs(rho[0] - c2), Math.abs(rho[2 * (7 * 8 + 7)] - (1 - c2)), Math.abs(rho[2 * 7] - cs), Math.abs(rho[2 * 7 + 1]));
      stateOk = dev < 1e-9;
      note = ` Encoded state restored to ${dev.toExponential(2)}.`;
    }
    return verdict(bad === 0 && total > 0 && stateOk, `Syndrome ${bitstring(err.syndrome, 2)} identified ${err.qubit < 0 ? 'no error' : `the flip on qubit ${err.qubit}`} in ${total - bad} of ${total} shots.${note}`, { failedShots: bad, shots: total, syndrome: bitstring(err.syndrome, 2) });
  },
});

const STEANE_SUPPORTS = [[3, 4, 5, 6], [1, 2, 5, 6], [0, 2, 4, 6]];   // rows of the Hamming parity-check matrix (syndrome weights 4, 2, 1)
const steanePauli = (support, ch) => pauliString(7, Object.fromEntries(support.map(q => [q, ch])));
define({
  id: 'steane_encoder', name: 'Steane [[7,1,3]] encoder', category: 'Error correction demos',
  summary: 'Encode one logical qubit in seven with the CSS code built from the Hamming code.',
  description: 'The input state on qubit 2 is copied onto the logical-X support {2,4,5}; three Hadamards with CNOT fans then symmetrise over the Hamming code’s parity checks. The result is a +1 eigenstate of all six stabilisers (three X-type, three Z-type). An optional single-qubit error flips some of them: read as a binary number, the flipped Z-checks (for X errors) or X-checks (for Z errors) give the position of the faulty qubit plus one.',
  params: [P.select('state', 'Logical state', '0', ['0', '1', '+', '-']), P.select('error', 'Injected error', 'none', ['none', 'X', 'Y', 'Z']), P.int('errorQubit', 'Error on qubit', 4, 0, 6)],
  build(p) {
    const c = new Circuit(7, 0);
    if (p.state === '1' || p.state === '-') c.add('x', 2);
    if (p.state === '+' || p.state === '-') c.add('h', 2);
    c.barrier();
    c.add('cx', [2, 4]).add('cx', [2, 5]);
    for (const q of [3, 1, 0]) c.add('h', q);
    for (const support of STEANE_SUPPORTS) { const pivot = support[0]; for (const q of support.slice(1)) c.add('cx', [pivot, q]); }
    if (p.error !== 'none') { c.barrier(); c.add(p.error.toLowerCase(), p.errorQubit); }
    c.meta.stabilizers = [...STEANE_SUPPORTS.map(s => steanePauli(s, 'X')), ...STEANE_SUPPORTS.map(s => steanePauli(s, 'Z'))];
    c.meta.expected = p.error === 'none' ? 'All six stabilisers have expectation +1.' : `Syndrome ${p.errorQubit + 1} (binary) in the ${p.error === 'Z' ? 'X' : p.error === 'X' ? 'Z' : 'X and Z'} checks locates the error on qubit ${p.errorQubit}.`;
    return c;
  },
  check(p, result) {
    const st = staticState(result);
    const syndrome = (ch) => {
      let value = 0, clean = true;
      STEANE_SUPPORTS.forEach((support, row) => {
        const e = expectationPauli(st, 7, steanePauli(support, ch));
        if (Math.abs(Math.abs(e) - 1) > 1e-9) clean = false;
        if (e < 0) value |= 4 >> row;
      });
      return { value, clean };
    };
    const fromZ = syndrome('Z'), fromX = syndrome('X');    // Z-checks see X errors, X-checks see Z errors
    const hasX = p.error === 'X' || p.error === 'Y', hasZ = p.error === 'Z' || p.error === 'Y';
    const basis = p.state === '0' || p.state === '1' ? 'Z' : 'X';
    const logical = expectationPauli(st, 7, basis.repeat(7));
    let wantLogical = p.state === '0' || p.state === '+' ? 1 : -1;
    if (basis === 'Z' ? hasX : hasZ) wantLogical = -wantLogical;       // a single error anticommutes with the transversal logical operator
    const ok = fromZ.clean && fromX.clean && fromZ.value === (hasX ? p.errorQubit + 1 : 0) && fromX.value === (hasZ ? p.errorQubit + 1 : 0) && Math.abs(logical - wantLogical) < 1e-9;
    return verdict(ok, `Z-check syndrome ${fromZ.value}, X-check syndrome ${fromX.value} (${p.error === 'none' ? 'no error' : `${p.error} error on qubit ${p.errorQubit}`}); logical ⟨${basis}…${basis}⟩ = ${f(logical)}.`, { zSyndrome: fromZ.value, xSyndrome: fromX.value, logical });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Benchmarks
// ═════════════════════════════════════════════════════════════════════════════
/** Haar-random d×d unitary (Gram–Schmidt on a complex Gaussian matrix), row-major interleaved. */
export function haarUnitary(d, rand) {
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-300))) * Math.cos(2 * PI * rand());
  const cols = [];
  for (let k = 0; k < d; k++) {
    const v = new Float64Array(2 * d);
    for (let i = 0; i < 2 * d; i++) v[i] = gauss();
    for (let pass = 0; pass < 2; pass++) for (const u of cols) {
      let pr = 0, pi = 0;
      for (let i = 0; i < 2 * d; i += 2) { pr += u[i] * v[i] + u[i + 1] * v[i + 1]; pi += u[i] * v[i + 1] - u[i + 1] * v[i]; }
      for (let i = 0; i < 2 * d; i += 2) { v[i] -= pr * u[i] - pi * u[i + 1]; v[i + 1] -= pr * u[i + 1] + pi * u[i]; }
    }
    let norm = 0;
    for (const x of v) norm += x * x;
    norm = Math.sqrt(norm);
    cols.push(v.map(x => x / norm));
  }
  const m = new Float64Array(2 * d * d);
  cols.forEach((v, k) => { for (let r = 0; r < d; r++) { m[2 * (r * d + k)] = v[2 * r]; m[2 * (r * d + k) + 1] = v[2 * r + 1]; } });
  return m;
}
function shuffled(n, rand) {
  const order = range(n);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  return order;
}

define({
  id: 'quantum_volume', name: 'Quantum volume model circuit', category: 'Benchmarks',
  summary: 'Square random circuit: layers of Haar-random SU(4) gates on randomly paired qubits.',
  description: 'Each layer shuffles the qubits, pairs them up and applies an independent Haar-random two-qubit unitary to every pair (drawn from the seed). A device "achieves" quantum volume 2^n if it returns heavy outputs (those with above-median ideal probability) more than two thirds of the time. The check verifies every random gate is unitary and reports the ideal heavy-output probability, which approaches (1+ln 2)/2 ≈ 0.85 for large circuits.',
  params: [P.int('n', 'Qubits', 4, 2, 10), P.int('depth', 'Layers (0 = n)', 0, 0, 20), P.int('seed', 'Seed', 1, 0, 1000000)],
  build(p) {
    const rand = rng(p.seed), depth = p.depth || p.n, c = new Circuit(p.n, p.n);
    for (let layer = 0; layer < depth; layer++) {
      const order = shuffled(p.n, rand);
      for (let k = 0; k + 1 < p.n; k += 2) c.add('unitary', [order[k], order[k + 1]], [], { matrix: Array.from(haarUnitary(4, rand)), label: 'SU4' });
      if (layer + 1 < depth) c.barrier();
    }
    c.measureAll();
    c.meta.expected = 'Heavy outputs (above-median probability) carry well over half of the probability, about 0.85 for large random circuits.';
    return c;
  },
  check(p, result) {
    const built = buildAlgorithm('quantum_volume', p);
    let gates = 0, unitary = true;
    for (const op of built.ops) if (op.gate === 'unitary') { gates++; if (!isUnitary(Float64Array.from(op.matrix), 1e-9)) unitary = false; }
    const probs = probsOf(result), sorted = Float64Array.from(probs).sort();
    const median = 0.5 * (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]);
    let heavy = 0, total = 0;
    for (const x of probs) { total += x; if (x > median) heavy += x; }
    const depth = p.depth || p.n;
    const ok = unitary && gates === depth * Math.floor(p.n / 2) && Math.abs(total - 1) < 1e-9 && heavy > 0.5;
    return verdict(ok, `${gates} random SU(4) gates, all unitary; ideal heavy-output probability ${f(heavy, 4)} (pass threshold 2/3, asymptotic value 0.8466).`, { heavyOutputProbability: heavy, gates });
  },
});

const CLIFFORD_1Q = ['h', 's', 'sdg', 'x', 'y', 'z', 'sx'];
const CLIFFORD_2Q = ['cx', 'cz', 'swap', 'iswap'];
define({
  id: 'random_clifford', name: 'Random Clifford circuit', category: 'Benchmarks',
  summary: 'Seeded random layers of Clifford gates: classically easy, yet highly entangling.',
  description: 'Every layer applies a random single-qubit Clifford gate to each qubit and random two-qubit Clifford gates to a random pairing. Such circuits scramble quickly but can be simulated efficiently with the stabilizer formalism, which makes them the workhorse of randomized benchmarking. The output is a stabilizer state: its non-zero probabilities are all equal and their number is a power of two.',
  params: [P.int('n', 'Qubits', 4, 1, 12), P.int('depth', 'Layers', 5, 1, 50), P.int('seed', 'Seed', 1, 0, 1000000)],
  build(p) {
    const rand = rng(p.seed), pick = (list) => list[Math.floor(rand() * list.length)], c = new Circuit(p.n, p.n);
    for (let layer = 0; layer < p.depth; layer++) {
      for (let q = 0; q < p.n; q++) c.add(pick(CLIFFORD_1Q), q);
      const order = shuffled(p.n, rand);
      for (let k = 0; k + 1 < p.n; k += 2) c.add(pick(CLIFFORD_2Q), [order[k], order[k + 1]]);
      if (layer + 1 < p.depth) c.barrier();
    }
    c.measureAll();
    c.meta.expected = 'A stabilizer state: 2^k outcomes, all equally likely.';
    return c;
  },
  check(p, result) {
    const built = buildAlgorithm('random_clifford', p);
    const allClifford = built.ops.every(op => isCliffordOp(op));
    const probs = probsOf(result);
    let support = 0, top = 0;
    for (const x of probs) { if (x > 1e-12) support++; top = Math.max(top, x); }
    let flat = true;
    for (const x of probs) if (x > 1e-12 && Math.abs(x - 1 / support) > 1e-9) flat = false;
    const powerOfTwo = (support & (support - 1)) === 0;
    return verdict(allClifford && flat && powerOfTwo, `All gates are Clifford; the output has ${support} = 2^${Math.log2(support)} equally likely outcomes (probability ${f(top)} each).`, { support, rank: Math.log2(support) });
  },
});

define({
  id: 'mirror_circuit', name: 'Mirror circuit', category: 'Benchmarks',
  summary: 'A random circuit followed by its exact inverse: the ideal output is |0…0⟩.',
  description: 'The first half is a seeded random circuit of U gates and CNOTs; the second half undoes it gate by gate. Ideally every shot returns all zeros, so any other outcome on a noisy backend directly measures the accumulated error at this depth and width. This is the idea behind mirror benchmarking.',
  params: [P.int('n', 'Qubits', 4, 1, 12), P.int('depth', 'Layers in each half', 4, 1, 30), P.int('seed', 'Seed', 1, 0, 1000000)],
  build(p) {
    const rand = rng(p.seed), half = new Circuit(p.n, 0);
    for (let layer = 0; layer < p.depth; layer++) {
      for (let q = 0; q < p.n; q++) half.add('u', q, [rand() * PI, (2 * rand() - 1) * PI, (2 * rand() - 1) * PI]);
      const order = shuffled(p.n, rand);
      for (let k = 0; k + 1 < p.n; k += 2) half.add('cx', [order[k], order[k + 1]]);
    }
    const c = new Circuit(p.n, p.n);
    c.ops.push(...half.ops);
    c.barrier();
    c.ops.push(...half.inverse().ops);
    c.measureAll();
    c.meta.expected = `Always ${'0'.repeat(p.n)}.`;
    return c;
  },
  check(p, result) {
    const p0 = probsOf(result)[0];
    return verdict(Math.abs(p0 - 1) < 1e-9, `P(0…0) = ${f(p0, 12)} after ${2 * p.depth} layers.`, { survival: p0 });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Linear algebra & walks
// ═════════════════════════════════════════════════════════════════════════════
define({
  id: 'hhl_2x2', name: 'HHL linear solver (2×2)', category: 'Linear algebra & walks',
  summary: 'Solve A·x = b for A = [[1.5, 0.5], [0.5, 1.5]] and b = |0⟩ by phase estimation and a controlled rotation.',
  description: 'The eigenvalues of A are 1 and 2, so a 2-bit clock register holds them exactly. An ancilla is rotated in proportion to 1/λ; after uncomputing the clock, keeping only ancilla = 1 leaves the system register in a state proportional to A⁻¹b. This is a teaching instance: it shows the mechanism, not a speed-up.',
  params: [],
  build() {
    const c = new Circuit(4, 2), sys = 0, clock = [1, 2], anc = 3, t = PI / 2;
    for (const q of clock) c.add('h', q);
    const evolve = (j, sign) => { const tau = sign * t * (1 << j); c.add('p', clock[j], [1.5 * tau]); c.add('crx', [clock[j], sys], [-tau]); };
    for (let j = 0; j < 2; j++) evolve(j, 1);
    appendQft(c, clock, { inverse: true });
    c.add('cry', [clock[0], anc], [PI]);                        // λ = 1: asin(1)
    c.add('cry', [clock[1], anc], [2 * Math.asin(0.5)]);        // λ = 2: asin(1/2)
    appendQft(c, clock, { inverse: false });
    for (let j = 1; j >= 0; j--) evolve(j, -1);
    for (const q of clock) c.add('h', q);
    measureRegister(c, [sys, anc]);
    c.meta.expected = 'Given ancilla = 1, the system reads 0 with probability 0.9 and 1 with probability 0.1 (A⁻¹b ∝ (3, −1)).';
    return c;
  },
  check(p, result) {
    const m = marginal(probsOf(result), [0, 3]), success = m[2] + m[3], p1 = m[3] / success;
    return verdict(Math.abs(p1 - 0.1) < 1e-9, `Post-selection succeeds with probability ${f(success)}; then P(system = 1) = ${f(p1)} (expected 0.1).`, { success, p1 });
  },
});

define({
  id: 'iterative_qpe', name: 'Iterative phase estimation', category: 'Linear algebra & walks',
  summary: 'Phase estimation with one ancilla, mid-circuit measurement and feed-forward.',
  description: 'Bits of the phase are measured from least to most significant. Each round removes the already known bits with a conditional rotation, then measures and resets the single ancilla.',
  params: [P.float('phase', 'Phase φ (turns)', 0.3125, 0, 1), P.int('bits', 'Bits', 4, 1, 10)],
  build(p) {
    const t = p.bits, c = new Circuit(2, t), a = 0, s = 1;
    c.add('x', s);
    for (let k = t; k >= 1; k--) {
      c.add('h', a);
      c.add('cp', [a, s], [2 * PI * p.phase * Math.pow(2, k - 1)]);
      for (let j = k + 1; j <= t; j++) c.add('p', a, [-2 * PI / Math.pow(2, j - k + 1)], { cond: { bits: [t - j], value: 1 } });
      c.add('h', a);
      c.measure(a, t - k);
      if (k > 1) c.reset(a);
    }
    c.meta.expected = `The classical register read as an integer is ≈ φ·2^t = ${f(p.phase * (1 << t), 4)}.`;
    return c;
  },
  check(p, result) {
    const T = 1 << p.bits;
    const top = Object.entries(result.counts).sort((x, y) => y[1] - x[1])[0];
    const estimate = parseInt(top[0].replace(/\s/g, ''), 2) / T;
    let err = Math.abs(estimate - p.phase); err = Math.min(err, 1 - err);
    return verdict(err <= 1 / T, `Most frequent reading gives φ ≈ ${f(estimate)} (true ${f(p.phase)}, error ${err.toExponential(2)}).`, { estimate, error: err });
  },
});

define({
  id: 'amplitude_estimation', name: 'Amplitude estimation', category: 'Linear algebra & walks',
  summary: 'Estimate an unknown probability a with phase estimation on the Grover operator.',
  description: 'A rotation prepares a qubit that reads 1 with probability a. The Grover operator for it is a rotation by twice that angle; phase estimation on it returns m, and the estimate is sin²(πm / 2^t).',
  params: [P.float('a', 'Probability a', 0.3, 0, 1), P.int('counting', 'Counting qubits', 5, 1, 10)],
  build(p) {
    const t = p.counting, c = new Circuit(t + 1, t), theta = Math.asin(Math.sqrt(p.a));
    c.add('ry', t, [2 * theta]);
    for (let q = 0; q < t; q++) c.add('h', q);
    for (let j = 0; j < t; j++) c.add('cry', [j, t], [4 * theta * Math.pow(2, j)]);
    appendQft(c, range(t), { inverse: true });
    measureRegister(c, range(t));
    c.meta.expected = `sin²(πm/2^t) ≈ ${f(p.a)}.`;
    return c;
  },
  check(p, result) {
    const T = 1 << p.counting, got = marginal(probsOf(result), range(p.counting)), m = argmax(got);
    const estimate = Math.sin((PI * m) / T) ** 2, bound = PI / T + (PI * PI) / (T * T);
    return verdict(Math.abs(estimate - p.a) <= bound + 1e-9, `Estimate ${f(estimate)} for a = ${f(p.a)} (standard error bound ${f(bound)}).`, { estimate, bound });
  },
});

define({
  id: 'quantum_walk', name: 'Coined quantum walk on a cycle', category: 'Linear algebra & walks',
  summary: 'A discrete-time walk on 2^n nodes, driven by a coin qubit.',
  description: 'Each step applies a Hadamard to the coin and then moves the walker one node forward or back depending on the coin. Interference makes the distribution spread linearly in the number of steps, unlike a random walk.',
  params: [P.int('n', 'Position qubits', 3, 2, 6), P.int('steps', 'Steps', 4, 1, 20)],
  build(p) {
    const n = p.n, coin = n, c = new Circuit(n + 1, n);
    const flip = (i) => c.add('x', i, [], { controls: [coin, ...range(i)] });
    for (let s = 0; s < p.steps; s++) {
      c.add('h', coin);
      for (let i = n - 1; i >= 0; i--) flip(i);       // +1 when coin = 1
      c.add('x', coin);
      for (let i = 0; i < n; i++) flip(i);            // −1 when coin = 0
      c.add('x', coin);
    }
    measureRegister(c, range(n));
    c.meta.expected = 'The position distribution of the discrete-time Hadamard walk started at node 0.';
    return c;
  },
  check(p, result) {
    const N = 1 << p.n;
    let amp = [new Array(N).fill(0), new Array(N).fill(0)];
    amp[0][0] = 1;
    for (let s = 0; s < p.steps; s++) {
      const next = [new Array(N).fill(0), new Array(N).fill(0)];
      for (let x = 0; x < N; x++) {
        const up = (amp[0][x] + amp[1][x]) * Math.SQRT1_2, down = (amp[0][x] - amp[1][x]) * Math.SQRT1_2;
        next[0][(x + N - 1) % N] += up;               // coin 0 moves back
        next[1][(x + 1) % N] += down;                 // coin 1 moves forward
      }
      amp = next;
    }
    const want = amp[0].map((v, x) => v * v + amp[1][x] * amp[1][x]);
    const dev = maxDiff(marginal(probsOf(result), range(p.n)), want);
    return verdict(dev < 1e-9, `Position distribution matches a direct simulation of the walk (largest difference ${dev.toExponential(2)}).`, { deviation: dev });
  },
});

define({
  id: 'qsp', name: 'Quantum signal processing (Chebyshev)', category: 'Linear algebra & walks',
  summary: 'With all processing phases zero, d signal rotations realise the Chebyshev polynomial T_d(x).',
  description: 'Quantum signal processing alternates a fixed signal rotation encoding x with chosen phase rotations to build polynomials of x. It is the single-qubit core of QSVT. The all-zero phase sequence is the Chebyshev case.',
  params: [P.float('x', 'Signal value x', 0.6, -1, 1), P.int('degree', 'Degree d', 5, 1, 40)],
  build(p) {
    const c = new Circuit(1, 1), angle = -2 * Math.acos(p.x);
    for (let k = 0; k < p.degree; k++) c.add('rz', 0, [0]).add('rx', 0, [angle]);
    measureRegister(c, [0]);
    c.meta.expected = `P(0) = T_${p.degree}(${f(p.x)})² = ${f(Math.cos(p.degree * Math.acos(p.x)) ** 2)}.`;
    return c;
  },
  check(p, result) {
    const got = probsOf(result)[0], want = Math.cos(p.degree * Math.acos(p.x)) ** 2;
    return verdict(Math.abs(got - want) < 1e-9, `P(0) = ${f(got)}, T_d(x)² = ${f(want)}.`, { got, want });
  },
});

define({
  id: 'block_encoding', name: 'Block encoding by linear combination of unitaries', category: 'Linear algebra & walks',
  summary: 'Apply the non-unitary matrix w·X + (1−w)·Z using one ancilla and post-selection.',
  description: 'The ancilla is prepared with amplitudes √w and √(1−w), selects X or Z on the system, and is then unprepared. On the runs where it reads 0 the system has had w·X + (1−w)·Z applied to it. Only this two-term combination is wired up, and the runs where the ancilla reads 1 are thrown away, so the cost grows as the success probability falls.',
  params: [P.float('w', 'Weight w of X', 0.7, 0, 1), P.float('angle', 'Input rotation', 0.8, -6.3, 6.3)],
  build(p) {
    const c = new Circuit(2, 2), sys = 0, anc = 1, a = 2 * Math.acos(Math.sqrt(p.w));
    c.add('ry', sys, [p.angle]).add('ry', anc, [a]);
    c.add('x', anc).add('cx', [anc, sys]).add('x', anc);
    c.add('cz', [anc, sys]).add('ry', anc, [-a]);
    measureRegister(c, [sys, anc]);
    c.meta.expected = 'Given ancilla = 0, the system is (w·X + (1−w)·Z) applied to the input, normalised.';
    return c;
  },
  check(p, result) {
    const probs = probsOf(result), c0 = Math.cos(p.angle / 2), s0 = Math.sin(p.angle / 2), w = p.w;
    const v0 = w * s0 + (1 - w) * c0, v1 = w * c0 - (1 - w) * s0, norm = v0 * v0 + v1 * v1;
    const ok = Math.abs(probs[0] - v0 * v0) < 1e-9 && Math.abs(probs[1] - v1 * v1) < 1e-9;
    return verdict(ok, `Success probability ${f(norm)}; post-selected P(0) = ${f(probs[0] / norm)}.`, { success: norm });
  },
});

// ═════════════════════════════════════════════════════════════════════════════
// Public API
// ═════════════════════════════════════════════════════════════════════════════
function entryOf(id) {
  const entry = ALGORITHMS.find(a => a.id === id);
  if (!entry) throw new AlgorithmError(`Unknown algorithm "${id}". Available: ${ALGORITHMS.map(a => a.id).join(', ')}.`);
  return entry;
}

/**
 * Build a template.
 * @param {string} id  @param {Record<string, any>} [params] missing parameters take their defaults
 * @returns {object} Circuit JSON (see circuit.js) with meta.{algorithm, params, description, expected, bindings?}
 */
export function buildAlgorithm(id, params) { return entryOf(id).build(params); }

/** Verify the result of a statevector run against the template's claim → { ok, message, details }. */
export function checkAlgorithm(id, params, result, bindings) { return entryOf(id).check(params, result, bindings); }

/** Catalogue without functions (safe to send over the API): [{ id, name, category, summary, description, params }]. */
export function listAlgorithms() {
  return ALGORITHMS.map(({ id, name, category, summary, description, kind, params }) => ({ id, name, category, summary, description, kind, kindMeans: KINDS[kind], params: params.map(p => ({ ...p })) }));
}

/**
 * Build, run on the exact statevector simulator and check, in one call.
 * @param {{shots?: number, seed?: number, bindings?: Record<string, number>}} [opts] defaults: 1024 shots, seed 1, meta.bindings
 * @returns {{circuit: object, result: object, check: {ok: boolean, message: string, details: object}, bindings: object|null}}
 */
export function runAlgorithm(id, params, opts = {}) {
  const circuit = buildAlgorithm(id, params);
  const bindings = opts.bindings || circuit.meta.bindings || null;
  const result = run(circuit, { shots: opts.shots ?? 1024, seed: opts.seed ?? 1, params: bindings || {} });
  return { circuit, result, check: checkAlgorithm(id, params, result, bindings || undefined), bindings };
}
