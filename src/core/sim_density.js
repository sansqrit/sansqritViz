/**
 * src/core/sim_density.js — exact density-matrix simulator with noise.
 *
 * ρ is a row-major 2^n × 2^n complex matrix stored as Float64Array(2·4^n);
 * element (r, c) lives at index 2·((r << n) | c). Internally ρ is treated as a
 * 2n-"qubit" vector (column bits are positions 0…n−1, row bits n…2n−1), so a
 * unitary U is applied as U on the row bits and conj(U) on the column bits and
 * a Kraus channel as the superoperator Σ K ⊗ conj(K).
 *
 * Memory is 16·4^n bytes: 8 qubits = 1 MiB, 10 = 16 MiB, 12 = 256 MiB. The
 * hard cap is MAX_DENSITY_QUBITS = 12; beyond that use the Monte-Carlo
 * trajectory backend (sim_trajectory.js), which samples instead of being exact.
 *
 * Measurement:
 *   • terminal measurements are not simulated shot by shot: the diagonal of ρ
 *     is the exact outcome distribution, shots are sampled from it and the
 *     classical readout error is applied to each sampled bit;
 *   • mid-circuit measurements, and operations conditioned on classical bits,
 *     are handled exactly by keeping one unnormalised ρ per value of the
 *     classical register ("branches"). The number of branches can double with
 *     each mid-circuit measurement, so it is capped (`maxBranches`, memory);
 *   • reset is the channel { |0⟩⟨0|, |0⟩⟨1| }.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef, resolveOp } from './gates.js';
import { rng, zeros } from './linalg.js';
import { applyK, fmtBytes, sampleIndices } from './statevector.js';
import { normalizeNoiseModel, noiseForOp, readoutFor, flipReadoutBits, readoutConfusedProbabilities } from './noise.js';

export const MAX_DENSITY_QUBITS = 12;

export class DensityError extends Error {
  constructor(message) { super(message); this.name = 'DensityError'; }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function prepare(circuit, params) {
  const c = Circuit.from(circuit);
  c.validate();
  return c.bind(params || {});
}

function checkSize(n) {
  if (n > MAX_DENSITY_QUBITS) {
    throw new DensityError(`Density-matrix simulation is limited to ${MAX_DENSITY_QUBITS} qubits (requested ${n}): ρ would need ${fmtBytes(16 * Math.pow(4, n))}. Use the trajectory backend (sim_trajectory.js) for noisy circuits up to ~20 qubits.`);
  }
}

// ── state construction ───────────────────────────────────────────────────────
/** ρ = |0…0⟩⟨0…0| on n qubits. */
export function zeroDensity(n) {
  checkSize(n);
  const rho = new Float64Array(2 * Math.pow(4, n));
  rho[0] = 1;
  return rho;
}

/** ρ = |ψ⟩⟨ψ| from a dense state vector (interleaved Float64Array). */
export function fromStatevector(state) {
  const d = state.length / 2, n = Math.round(Math.log2(d));
  checkSize(n);
  const rho = new Float64Array(2 * d * d);
  for (let r = 0; r < d; r++) {
    const ar = state[2 * r], ai = state[2 * r + 1];
    if (ar === 0 && ai === 0) continue;
    for (let c = 0; c < d; c++) {
      const br = state[2 * c], bi = state[2 * c + 1];
      rho[2 * (r * d + c)] = ar * br + ai * bi;
      rho[2 * (r * d + c) + 1] = ai * br - ar * bi;
    }
  }
  return rho;
}

// ── kernels ──────────────────────────────────────────────────────────────────
function conjugate(m) {
  const out = Float64Array.from(m);
  for (let i = 1; i < out.length; i += 2) out[i] = -out[i];
  return out;
}

/** ρ → U ρ U† for a unitary circuit op (numeric params), in place. */
export function applyUnitaryOp(rho, n, op) {
  const { targets, controls, u } = resolveOp(op);
  let cmask = 0;
  for (const c of controls) cmask |= 1 << c;
  applyK(rho, 2 * n, targets.map(t => t + n), u, cmask << n);
  applyK(rho, 2 * n, targets, conjugate(u), cmask);
}

/** Superoperator Σ K ⊗ conj(K) of a k-qubit channel; local index = column bits | row bits << k. */
function superoperator(kraus) {
  const d = Math.round(Math.sqrt(kraus[0].length / 2)), D = d * d;
  const s = zeros(D);
  for (const K of kraus) {
    for (let r = 0; r < d; r++) for (let rp = 0; rp < d; rp++) {
      const ar = K[2 * (r * d + rp)], ai = K[2 * (r * d + rp) + 1];
      if (ar === 0 && ai === 0) continue;
      for (let c = 0; c < d; c++) for (let cp = 0; cp < d; cp++) {
        const br = K[2 * (c * d + cp)], bi = -K[2 * (c * d + cp) + 1];
        if (br === 0 && bi === 0) continue;
        const idx = 2 * ((c + r * d) * D + (cp + rp * d));
        s[idx] += ar * br - ai * bi;
        s[idx + 1] += ar * bi + ai * br;
      }
    }
  }
  return s;
}
const SUPEROPS = new WeakMap();

/**
 * ρ → Σ K ρ K† on `qubits` (1 or 2 of them; local bit j of the Kraus matrices
 * is qubits[j]), in place.
 * @param {Float64Array} rho
 * @param {number} n
 * @param {number[]} qubits
 * @param {Float64Array[]} kraus
 */
export function applyChannel(rho, n, qubits, kraus) {
  let s = SUPEROPS.get(kraus);
  if (!s) { s = superoperator(kraus); SUPEROPS.set(kraus, s); }
  applyK(rho, 2 * n, [...qubits, ...qubits.map(q => q + n)], s, 0);
}

const RESET_KRAUS = [Float64Array.from([1, 0, 0, 0, 0, 0, 0, 0]), Float64Array.from([0, 0, 1, 0, 0, 0, 0, 0])];

/** Keep only the block of ρ where qubit q has value `outcome` on both sides (P ρ P, not renormalised). */
function project(rho, n, q, outcome) {
  const out = new Float64Array(rho.length);
  const total = rho.length / 2, rowBit = 1 << (q + n), colBit = 1 << q;
  for (let i = 0; i < total; i++) {
    if (((i & rowBit) !== 0) === !!outcome && ((i & colBit) !== 0) === !!outcome) { out[2 * i] = rho[2 * i]; out[2 * i + 1] = rho[2 * i + 1]; }
  }
  return out;
}

// ── observables ──────────────────────────────────────────────────────────────
/** tr ρ (real part). */
export function trace(rho) {
  const d = Math.round(Math.sqrt(rho.length / 2));
  let t = 0;
  for (let i = 0; i < d; i++) t += rho[2 * (i * d + i)];
  return t;
}

/** Purity tr ρ² (1 for a pure state, 1/2^n for the maximally mixed state). Assumes ρ is Hermitian. */
export function purity(rho) {
  let s = 0;
  for (let i = 0; i < rho.length; i++) s += rho[i] * rho[i];
  return s;
}

/** Diagonal of ρ: the probability of each computational basis state. */
export function diagonalProbabilities(rho) {
  const d = Math.round(Math.sqrt(rho.length / 2));
  const p = new Float64Array(d);
  for (let i = 0; i < d; i++) p[i] = rho[2 * (i * d + i)];
  return p;
}

function parity(x) { x ^= x >> 16; x ^= x >> 8; x ^= x >> 4; x &= 0xf; return (0x6996 >> x) & 1; }

/** tr(ρ P) for a Pauli string (last character acts on qubit 0, as in statevector.expectationPauli). */
export function expectationPauli(rho, n, pauli) {
  if (pauli.length !== n) throw new DensityError(`Pauli string "${pauli}" must have ${n} characters`);
  let xmask = 0, zmask = 0, ny = 0;
  for (let q = 0; q < n; q++) {
    const ch = pauli[n - 1 - q].toUpperCase();
    if (ch === 'X') xmask |= 1 << q;
    else if (ch === 'Z') zmask |= 1 << q;
    else if (ch === 'Y') { xmask |= 1 << q; zmask |= 1 << q; ny++; }
    else if (ch !== 'I') throw new DensityError(`Bad Pauli character "${ch}"`);
  }
  // P|i⟩ = i^{ny} (−1)^{popcount(i & zmask)} |i ^ xmask⟩  ⇒  tr(ρP) = Σ_i ρ[i, i^x] · phase(i)
  const d = 1 << n;
  let re = 0, im = 0;
  for (let i = 0; i < d; i++) {
    const idx = 2 * (i * d + (i ^ xmask));
    if (parity(i & zmask)) { re -= rho[idx]; im -= rho[idx + 1]; } else { re += rho[idx]; im += rho[idx + 1]; }
  }
  const k = ny & 3;
  return k === 0 ? re : k === 1 ? -im : k === 2 ? -re : im;
}

/**
 * tr(ρ H) for a Pauli sum { "ZZ": 0.5, "XI": -1.2, … }.
 * @param {Float64Array} rho
 * @param {number} n
 * @param {Record<string, number>} pauliSum
 */
export function expectation(rho, n, pauliSum) {
  let e = 0;
  for (const [p, coeff] of Object.entries(pauliSum)) e += coeff * expectationPauli(rho, n, p);
  return e;
}

/** Fidelity ⟨ψ|ρ|ψ⟩ of ρ with a pure state given as a dense state vector. */
export function fidelityWithState(rho, state) {
  const d = state.length / 2;
  if (rho.length !== 2 * d * d) throw new DensityError(`fidelityWithState: ρ is ${Math.round(Math.sqrt(rho.length / 2))}-dimensional but the state has ${d} amplitudes`);
  let f = 0;
  for (let r = 0; r < d; r++) {
    const ar = state[2 * r], ai = -state[2 * r + 1];
    if (ar === 0 && ai === 0) continue;
    let sr = 0, si = 0;
    for (let c = 0; c < d; c++) {
      const mr = rho[2 * (r * d + c)], mi = rho[2 * (r * d + c) + 1], br = state[2 * c], bi = state[2 * c + 1];
      sr += mr * br - mi * bi; si += mr * bi + mi * br;
    }
    f += ar * sr - ai * si;
  }
  return f;
}

/**
 * Reduced density matrix of `qubits` (local bit j is qubits[j]), as a 2^k × 2^k complex matrix.
 */
export function reducedDensity(rho, n, qubits) {
  const k = qubits.length;
  if (k > 8) throw new DensityError('Reduced density matrix limited to 8 qubits');
  const d = 1 << k, N = 1 << n;
  let mask = 0;
  for (const q of qubits) mask |= 1 << q;
  const offs = new Int32Array(d);
  for (let j = 0; j < d; j++) { let o = 0; for (let b = 0; b < k; b++) if (j & (1 << b)) o |= 1 << qubits[b]; offs[j] = o; }
  const out = zeros(d);
  for (let rest = 0; rest < N; rest++) {
    if (rest & mask) continue;
    for (let a = 0; a < d; a++) for (let b = 0; b < d; b++) {
      const idx = 2 * ((rest | offs[a]) * N + (rest | offs[b]));
      out[2 * (a * d + b)] += rho[idx]; out[2 * (a * d + b) + 1] += rho[idx + 1];
    }
  }
  return out;
}

/** Bloch vector { x, y, z, purity, p1 } of one qubit of ρ. */
export function blochVector(rho, n, q) {
  const r = reducedDensity(rho, n, [q]);
  // ρ_q = (I + xX + yY + zZ)/2  ⇒  ρ01 = (x − i·y)/2
  const x = 2 * r[2], y = -2 * r[3], z = r[0] - r[6];
  return { x, y, z, purity: 0.5 * (1 + x * x + y * y + z * z), p1: r[6] };
}

// ── simulation ───────────────────────────────────────────────────────────────
function condHolds(cond, clreg) {
  if (!cond) return true;
  let v = 0;
  cond.bits.forEach((b, j) => { if (clreg[b]) v += Math.pow(2, j); });
  return v === cond.value;
}

/**
 * Which measurement ops can be deferred to the end and sampled from the final
 * distribution: nothing later touches the qubit, reads the classical bit in a
 * condition, or overwrites the bit. (Barriers and delays do not count as touching.)
 * @param {Circuit} c bound, expanded circuit
 * @returns {boolean[]} one flag per op; true only for deferrable measure ops
 */
export function terminalMeasurements(c) {
  const terminal = new Array(c.ops.length).fill(false);
  const qubitUsedLater = new Uint8Array(c.qubits), bitReadLater = new Uint8Array(Math.max(1, c.clbits)), bitWrittenLater = new Uint8Array(Math.max(1, c.clbits));
  for (let i = c.ops.length - 1; i >= 0; i--) {
    const op = c.ops[i], g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') continue;
    if (g.kind === 'measure') {
      const q = op.qubits[0], b = op.clbits[0];
      terminal[i] = !op.cond && !qubitUsedLater[q] && !bitReadLater[b] && !bitWrittenLater[b];
      bitWrittenLater[b] = 1;
    }
    for (const q of [...op.qubits, ...(op.controls || [])]) qubitUsedLater[q] = 1;
    if (op.cond) for (const b of op.cond.bits) bitReadLater[b] = 1;
  }
  return terminal;
}

/**
 * Core loop shared by run() and evolve(). Returns the classical branches
 * [{ clreg: Uint8Array, rho }] (unnormalised, traces sum to 1) and the
 * deferred terminal measurements [[qubit, clbit], …] in circuit order.
 */
function simulate(c, model, opts = {}) {
  const n = c.qubits;
  checkSize(n);
  const bytesPerBranch = 16 * Math.pow(4, n);
  const maxBranches = opts.maxBranches ?? 64;
  const memoryLimit = opts.memoryLimitBytes ?? 1024 * 1024 * 1024;
  const terminal = terminalMeasurements(c);
  let branches = new Map([['', { clreg: new Uint8Array(Math.max(1, c.clbits)), rho: opts.initial ? Float64Array.from(opts.initial) : zeroDensity(n) }]]);
  const deferred = [], measuredTerminally = new Uint8Array(n);
  let midCircuit = false;
  const noisy = !model.ideal;
  const applyNoise = (rho, op) => { if (noisy) for (const ch of noiseForOp(model, op)) applyChannel(rho, n, ch.qubits, ch.kraus); };
  const key = (clreg) => Array.from(clreg).join('');
  c.ops.forEach((op, index) => {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier') return;
    if (g.kind === 'delay') {
      // noise on a qubit whose (deferred) measurement already happened cannot change the outcome
      if (noisy && !measuredTerminally[op.qubits[0]]) for (const br of branches.values()) applyNoise(br.rho, op);
      return;
    }
    if (g.kind === 'measure') {
      const q = op.qubits[0], bit = op.clbits[0];
      if (terminal[index]) {
        for (const br of branches.values()) applyNoise(br.rho, op);
        deferred.push([q, bit]); measuredTerminally[q] = 1;
        return;
      }
      midCircuit = true;
      const readout = readoutFor(model, q);
      const next = new Map();
      const put = (clreg, rho, weight) => {
        const k = key(clreg), have = next.get(k);
        if (have) { for (let i = 0; i < rho.length; i++) have.rho[i] += weight * rho[i]; return; }
        const copy = weight === 1 ? rho : rho.map(v => v * weight);
        next.set(k, { clreg: Uint8Array.from(clreg), rho: copy });
        if (next.size > maxBranches || next.size * bytesPerBranch > memoryLimit) {
          throw new DensityError(`Mid-circuit measurement (op ${index}) needs more than ${Math.min(maxBranches, Math.floor(memoryLimit / bytesPerBranch))} classical branches of ${fmtBytes(bytesPerBranch)} each. The exact density backend keeps one ρ per classical-register value; for this circuit use runTrajectories() from sim_trajectory.js (Monte-Carlo sampling) or the statevector backend when there is no noise.`);
        }
      };
      for (const br of branches.values()) {
        if (!condHolds(op.cond, br.clreg)) { put(br.clreg, br.rho, 1); continue; }
        applyNoise(br.rho, op);
        for (const outcome of [0, 1]) {
          const part = project(br.rho, n, q, outcome);
          if (trace(part) < 1e-15) continue;
          const pFlip = readout ? (outcome ? readout.p10 : readout.p01) : 0;
          const clreg = Uint8Array.from(br.clreg);
          if (pFlip < 1) { clreg[bit] = outcome; put(clreg, part, 1 - pFlip); }
          if (pFlip > 0) { clreg[bit] = outcome ^ 1; put(clreg, part, pFlip); }
        }
      }
      branches = next;
      return;
    }
    for (const br of branches.values()) {
      if (!condHolds(op.cond, br.clreg)) continue;
      if (g.kind === 'reset') applyChannel(br.rho, n, [op.qubits[0]], RESET_KRAUS);
      else applyUnitaryOp(br.rho, n, op);
      applyNoise(br.rho, op);
    }
    if (g.kind === 'reset' || op.cond) midCircuit = true;
  });
  return { branches: [...branches.values()], deferred, dynamic: midCircuit };
}

function averageState(branches) {
  if (branches.length === 1) return branches[0].rho;
  const rho = Float64Array.from(branches[0].rho);
  for (let b = 1; b < branches.length; b++) { const other = branches[b].rho; for (let i = 0; i < rho.length; i++) rho[i] += other[i]; }
  return rho;
}

/**
 * Evolve ρ through the whole circuit with noise and return the final state
 * averaged over all measurement outcomes (terminal measurements are not
 * applied; a mid-circuit measurement therefore acts as dephasing, followed by
 * whatever feed-forward the circuit contains).
 *
 * @param {Circuit|object} circuit
 * @param {{ params?: object, noise?: object|string|null, initial?: Float64Array, maxBranches?: number, memoryLimitBytes?: number }} [opts]
 * @returns {{ rho: Float64Array, qubits: number, clbits: number, measureMap: number[][], branches: number, dynamic: boolean }}
 */
export function evolve(circuit, opts = {}) {
  const c = prepare(circuit, opts.params);
  const model = normalizeNoiseModel(opts.noise);
  const sim = simulate(c, model, opts);
  return { rho: averageState(sim.branches), qubits: c.qubits, clbits: c.clbits, measureMap: sim.deferred, branches: sim.branches.length, dynamic: sim.dynamic };
}

/**
 * Run a circuit on the exact density-matrix backend.
 *
 * @param {Circuit|object} circuit
 * @param {{ shots?: number, seed?: number, params?: object, noise?: object|string|null, maxBranches?: number, memoryLimitBytes?: number }} [opts]
 *   `noise` is a noise model (see noise.js), a preset id or null for none.
 * @returns {{
 *   backend: 'density', qubits: number, clbits: number, shots: number, dynamic: boolean,
 *   counts: Record<string, number>, measured: boolean,
 *   probabilities: Float64Array,          // diagonal of ρ (true populations, before readout error)
 *   readoutProbabilities: Float64Array|null, // the same after readout error, when all measurements are terminal
 *   state: Float64Array,                  // ρ averaged over measurement outcomes
 *   purity: number, trace: number, branches: number, noise: string, memoryBytes: number, notes: string[], elapsedMs: number
 * }}
 */
export function run(circuit, opts = {}) {
  const t0 = now();
  const shots = opts.shots ?? 1024;
  const rand = rng(opts.seed ?? 1);
  const c = prepare(circuit, opts.params);
  const n = c.qubits;
  const model = normalizeNoiseModel(opts.noise);
  const sim = simulate(c, model, opts);
  const rho = averageState(sim.branches);
  const probabilities = diagonalProbabilities(rho);
  const measured = c.ops.some(op => gateDef(op.gate).kind === 'measure');
  const counts = {};
  const notes = [];

  // readout error on the deferred measurements: last measurement into a clbit wins
  const readoutPerClbit = new Array(Math.max(1, c.clbits)).fill(null);
  for (const [q, bit] of sim.deferred) readoutPerClbit[bit] = readoutFor(model, q);
  const hasReadout = readoutPerClbit.some(Boolean);

  if (measured && shots > 0) {
    const weights = sim.branches.map(br => trace(br.rho));
    const branchOf = sim.branches.length > 1 ? sampleIndices(Float64Array.from(weights), shots, rand) : new Int32Array(shots);
    const perBranchShots = new Int32Array(sim.branches.length);
    for (let s = 0; s < shots; s++) perBranchShots[branchOf[s]]++;
    const tally = new Map();
    const bits = new Uint8Array(Math.max(1, c.clbits));
    sim.branches.forEach((br, b) => {
      if (!perBranchShots[b]) return;
      const idx = sim.deferred.length ? sampleIndices(diagonalProbabilities(br.rho), perBranchShots[b], rand) : null;
      for (let s = 0; s < perBranchShots[b]; s++) {
        bits.set(br.clreg);
        if (idx) for (const [q, bit] of sim.deferred) bits[bit] = (idx[s] >> q) & 1;
        if (hasReadout) flipReadoutBits(bits, readoutPerClbit, rand);
        let k = '';
        for (let i = c.clbits - 1; i >= 0; i--) k += bits[i] ? '1' : '0';
        tally.set(k, (tally.get(k) || 0) + 1);
      }
    });
    for (const [k, v] of tally) counts[k] = v;
  }

  // exact distribution including readout error (static circuits, each measured qubit → its own readout error)
  let readoutProbabilities = null;
  if (measured && !sim.dynamic && sim.branches.length === 1) {
    const perQubit = new Array(n).fill(null);
    for (const [q] of sim.deferred) perQubit[q] = readoutFor(model, q);
    readoutProbabilities = readoutConfusedProbabilities(probabilities, n, perQubit);
  }
  if (!model.ideal) notes.push(`Noise model "${model.name}"${model.illustrative ? ' (illustrative preset, not device calibration data)' : ''}; idle noise is applied only at explicit delay ops.`);
  if (sim.branches.length > 1) notes.push(`${sim.branches.length} classical branches kept exactly (mid-circuit measurement / feed-forward).`);
  if (hasReadout) notes.push('`probabilities` are the true populations; readout error is applied to the sampled counts (and to `readoutProbabilities`).');
  return {
    backend: 'density', qubits: n, clbits: c.clbits, shots, dynamic: sim.dynamic, counts, measured,
    probabilities, readoutProbabilities, state: rho, purity: purity(rho), trace: trace(rho), branches: sim.branches.length,
    noise: model.name, memoryBytes: sim.branches.length * 16 * Math.pow(4, n), notes, elapsedMs: now() - t0,
  };
}
