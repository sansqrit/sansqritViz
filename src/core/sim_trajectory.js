/**
 * src/core/sim_trajectory.js — Monte-Carlo wavefunction ("quantum trajectory")
 * simulator for noisy circuits on the dense state vector.
 *
 * Instead of the 4^n-element density matrix, every shot evolves one 2^n state
 * vector and each noise channel ρ → Σ K_k ρ K_k† is unravelled stochastically:
 * Kraus operator k is chosen with probability ‖K_k ψ‖² and ψ ← K_k ψ / ‖K_k ψ‖.
 * Averaged over shots this reproduces the density-matrix result exactly; any
 * finite number of shots carries the usual sampling error ~1/√shots. Nothing
 * else is approximated.
 *
 * Cost is shots × gates × 2^n, so ~20 qubits is practical for a few hundred
 * shots. Two things keep it cheap for light noise:
 *   • channels that are mixtures of unitaries (depolarizing, Pauli, bit/phase
 *     flip, coherent errors) are sampled without looking at the state;
 *   • when every channel is such a mixture and all measurements are terminal,
 *     shots in which every channel takes its most likely branch all share one
 *     pre-computed "baseline" state, so only the shots that actually suffer an
 *     error are simulated individually.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef, resolveOp, GATES } from './gates.js';
import { rng, mul, dagger, scale } from './linalg.js';
import { applyK, apply1, zeroState, probabilityOfOne, collapse, probabilities, reducedDensity, MAX_QUBITS, fmtBytes } from './statevector.js';
import { normalizeNoiseModel, noiseForOp, readoutFor, flipReadoutBits } from './noise.js';
import { terminalMeasurements } from './sim_density.js';

export class TrajectoryError extends Error {
  constructor(message) { super(message); this.name = 'TrajectoryError'; }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const X_MATRIX = GATES.x.u([]);

function prepare(circuit, params) {
  const c = Circuit.from(circuit);
  c.validate();
  return c.bind(params || {});
}

function condHolds(cond, clreg) {
  if (!cond) return true;
  let v = 0;
  cond.bits.forEach((b, j) => { if (clreg[b]) v += Math.pow(2, j); });
  return v === cond.value;
}

/** Turn a noise.js channel application into the form the sampler uses. */
function compileChannel(ch) {
  if (ch.mixture) {
    const { probs, unitaries, identity } = ch.mixture;
    let best = 0;
    for (let k = 1; k < probs.length; k++) if (probs[k] > probs[best]) best = k;
    return { mixture: true, qubits: ch.qubits, probs, unitaries, identity, best };
  }
  return { mixture: false, qubits: ch.qubits, kraus: ch.kraus, effects: ch.kraus.map(k => mul(dagger(k), k)) };
}

function pickBranch(probs, r) {
  let acc = 0;
  for (let k = 0; k < probs.length; k++) { acc += probs[k]; if (r < acc) return k; }
  return probs.length - 1;
}

/** Apply one channel stochastically to a normalised state (in place). */
function applyChannelSampled(state, n, ch, rand) {
  if (ch.mixture) {
    const k = pickBranch(ch.probs, rand());
    if (!ch.identity[k]) applyK(state, n, ch.qubits, ch.unitaries[k]);
    return;
  }
  // p_k = tr(K_k† K_k ρ_red), with ρ_red the reduced state of the channel's qubits
  const rho = reducedDensity(state, n, ch.qubits);
  const d = 1 << ch.qubits.length;
  const weights = ch.effects.map(e => {
    let p = 0;
    for (let a = 0; a < d; a++) for (let b = 0; b < d; b++) p += e[2 * (a * d + b)] * rho[2 * (b * d + a)] - e[2 * (a * d + b) + 1] * rho[2 * (b * d + a) + 1];
    return Math.max(0, p);
  });
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rand() * total, k = 0;
  for (; k < weights.length - 1; k++) { if (r < weights[k]) break; r -= weights[k]; }
  while (k > 0 && weights[k] === 0) k--;
  applyK(state, n, ch.qubits, scale(ch.kraus[k], 1 / Math.sqrt(weights[k])));
}

/** Draw one basis index from |ψ|² (ψ normalised) with a single pass. */
function sampleOne(state, r) {
  const N = state.length / 2;
  let acc = 0, last = 0;
  for (let i = 0; i < N; i++) {
    const p = state[2 * i] * state[2 * i] + state[2 * i + 1] * state[2 * i + 1];
    if (p > 0) { acc += p; last = i; if (r < acc) return i; }
  }
  return last;
}

/**
 * Sample a noisy circuit with Monte-Carlo wavefunction trajectories.
 *
 * @param {Circuit|object} circuit
 * @param {{ shots?: number, seed?: number, params?: object, noise?: object|string|null }} [opts]
 * @returns {{
 *   backend: 'trajectory', qubits: number, clbits: number, shots: number, dynamic: boolean,
 *   counts: Record<string, number>, measured: boolean,
 *   probabilities: null, state: null,       // only sampled counts are available from this backend
 *   trajectories: number,                   // state evolutions actually simulated
 *   baselineShots: number,                  // shots served from the shared error-free baseline state
 *   noise: string, memoryBytes: number, notes: string[], elapsedMs: number
 * }}
 */
export function runTrajectories(circuit, opts = {}) {
  const t0 = now();
  const shots = opts.shots ?? 1024;
  const rand = rng(opts.seed ?? 1);
  const c = prepare(circuit, opts.params);
  const n = c.qubits;
  if (n > MAX_QUBITS) {
    throw new TrajectoryError(`Trajectory simulation holds a dense state vector and is limited to ${MAX_QUBITS} qubits (requested ${n}: ${fmtBytes(16 * Math.pow(2, n))}).`);
  }
  const model = normalizeNoiseModel(opts.noise);
  const terminal = terminalMeasurements(c);
  const channelsFor = (op) => (model.ideal ? [] : noiseForOp(model, op).map(compileChannel));

  // ── compile ────────────────────────────────────────────────────────────────
  const steps = [], deferred = [];
  let needsPerShot = false, allMixtures = true, measured = false;
  c.ops.forEach((op, index) => {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier') return;
    const channels = channelsFor(op);
    for (const ch of channels) if (!ch.mixture) allMixtures = false;
    if (g.kind === 'delay') { if (channels.length) steps.push({ type: 'noise', qubit: op.qubits[0], channels }); return; }
    if (g.kind === 'measure') {
      measured = true;
      if (terminal[index]) { steps.push({ type: 'measureEnd', qubit: op.qubits[0], channels }); deferred.push([op.qubits[0], op.clbits[0]]); return; }
      needsPerShot = true;
      steps.push({ type: 'measure', qubit: op.qubits[0], bit: op.clbits[0], cond: op.cond || null, channels, readout: readoutFor(model, op.qubits[0]) });
      return;
    }
    if (op.cond || g.kind === 'reset') needsPerShot = true;
    if (g.kind === 'reset') { steps.push({ type: 'reset', qubit: op.qubits[0], cond: op.cond || null, channels }); return; }
    const { targets, controls, u } = resolveOp(op);
    let cmask = 0;
    for (const q of controls) cmask |= 1 << q;
    steps.push({ type: 'gate', targets, cmask, u, cond: op.cond || null, channels });
  });
  const readoutPerClbit = new Array(Math.max(1, c.clbits)).fill(null);
  for (const [q, bit] of deferred) readoutPerClbit[bit] = readoutFor(model, q);
  const hasReadout = readoutPerClbit.some(Boolean);

  const tally = new Map();
  const bits = new Uint8Array(Math.max(1, c.clbits));
  const record = (clreg, index) => {
    if (clreg) bits.set(clreg); else bits.fill(0);
    for (const [q, bit] of deferred) bits[bit] = (index >>> q) & 1;
    if (hasReadout) flipReadoutBits(bits, readoutPerClbit, rand);
    let key = '';
    for (let i = c.clbits - 1; i >= 0; i--) key += bits[i] ? '1' : '0';
    tally.set(key, (tally.get(key) || 0) + 1);
  };

  let trajectories = 0, baselineShots = 0;
  if (measured && shots > 0) {
    if (!needsPerShot && allMixtures) {
      // ── fast path: state-independent error sampling around a shared baseline ──
      const flat = [];
      for (const step of steps) for (const ch of step.channels) flat.push(ch);
      const evolveWith = (choice) => {
        const state = zeroState(n);
        let j = 0;
        const measuredAlready = new Uint8Array(n);
        for (const step of steps) {
          if (step.type === 'gate') applyK(state, n, step.targets, step.u, step.cmask);
          const skip = step.type === 'noise' && measuredAlready[step.qubit];
          for (const ch of step.channels) {
            const k = choice ? (choice.get(j) ?? ch.best) : ch.best;
            j++;
            if (!skip && !ch.identity[k]) applyK(state, n, ch.qubits, ch.unitaries[k]);
          }
          if (step.type === 'measureEnd') measuredAlready[step.qubit] = 1;
        }
        trajectories++;
        return state;
      };
      const base = probabilities(evolveWith(null));
      const cdf = new Float64Array(base.length);
      let acc = 0;
      for (let i = 0; i < base.length; i++) { acc += base[i]; cdf[i] = acc; }
      for (let shot = 0; shot < shots; shot++) {
        let choice = null;
        for (let j = 0; j < flat.length; j++) {
          const k = pickBranch(flat[j].probs, rand());
          if (k !== flat[j].best) (choice = choice || new Map()).set(j, k);
        }
        if (!choice) {
          const r = rand() * acc;
          let lo = 0, hi = cdf.length - 1;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] > r) hi = mid; else lo = mid + 1; }
          baselineShots++;
          record(null, lo);
        } else record(null, sampleOne(evolveWith(choice), rand()));
      }
    } else {
      // ── general path: one full stochastic evolution per shot ──────────────────
      const clreg = new Uint8Array(Math.max(1, c.clbits));
      const measuredAlready = new Uint8Array(n);
      for (let shot = 0; shot < shots; shot++) {
        const state = zeroState(n);
        clreg.fill(0); measuredAlready.fill(0);
        for (const step of steps) {
          if (step.cond && !condHolds(step.cond, clreg)) continue;
          if (step.type === 'gate') {
            applyK(state, n, step.targets, step.u, step.cmask);
            for (const ch of step.channels) applyChannelSampled(state, n, ch, rand);
          } else if (step.type === 'noise') {
            if (!measuredAlready[step.qubit]) for (const ch of step.channels) applyChannelSampled(state, n, ch, rand);
          } else if (step.type === 'measureEnd') {
            for (const ch of step.channels) applyChannelSampled(state, n, ch, rand);
            measuredAlready[step.qubit] = 1;
          } else if (step.type === 'measure') {
            for (const ch of step.channels) applyChannelSampled(state, n, ch, rand);
            const outcome = rand() < probabilityOfOne(state, n, step.qubit) ? 1 : 0;
            collapse(state, n, step.qubit, outcome);
            let recorded = outcome;
            if (step.readout && rand() < (outcome ? step.readout.p10 : step.readout.p01)) recorded ^= 1;
            clreg[step.bit] = recorded;
          } else if (step.type === 'reset') {
            const outcome = rand() < probabilityOfOne(state, n, step.qubit) ? 1 : 0;
            collapse(state, n, step.qubit, outcome);
            if (outcome) apply1(state, n, step.qubit, X_MATRIX);
            for (const ch of step.channels) applyChannelSampled(state, n, ch, rand);
          }
        }
        trajectories++;
        record(clreg, deferred.length ? sampleOne(state, rand()) : 0);
      }
    }
  }
  const counts = {};
  for (const [key, value] of tally) counts[key] = value;
  const notes = ['Monte-Carlo trajectories: counts are samples of the exact noisy distribution (statistical error ~1/√shots); no state or exact probabilities are returned. Use the density backend (≤ 12 qubits) for exact results.'];
  if (!model.ideal) notes.push(`Noise model "${model.name}"${model.illustrative ? ' (illustrative preset, not device calibration data)' : ''}; idle noise is applied only at explicit delay ops.`);
  return {
    backend: 'trajectory', qubits: n, clbits: c.clbits, shots, dynamic: needsPerShot, counts, measured,
    probabilities: null, state: null, trajectories, baselineShots,
    noise: model.name, memoryBytes: 16 * Math.pow(2, n) * (needsPerShot || !allMixtures ? 1 : 2), notes, elapsedMs: now() - t0,
  };
}

/** Alias of runTrajectories so every backend module offers `run`. */
export const run = runTrajectories;
