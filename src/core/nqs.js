/**
 * src/core/nqs.js — neural quantum states.
 *
 * A statevector stores one amplitude per basis state. A neural quantum state
 * stores a function instead: give it a spin configuration and it returns that
 * configuration's amplitude. The one here is a restricted Boltzmann machine,
 *
 *     log psi(s) = sum_i a_i s_i + sum_j log 2 cosh( b_j + sum_i W_ij s_i )
 *
 * with s_i = ±1. For n spins and m hidden units that is n + m + n·m numbers
 * instead of 2^n, so the cost of *storing* a state stops being exponential. The
 * cost of *using* it does not disappear: every expectation value becomes a Monte
 * Carlo average over configurations drawn by Metropolis sampling, and the
 * variance of that average is what you pay instead.
 *
 * Honest limits, stated here because they decide what this can be used for:
 *  - The parameters are real, so the amplitudes are real and positive. That
 *    covers the transverse-field Ising chain's ground state in this convention,
 *    and the Heisenberg chain only after the Marshall sign rule is applied
 *    (`signRule: 'marshall'`). It does NOT cover a general complex state, and
 *    this module says so rather than returning a wrong number.
 *  - Nothing here beats the exact solver at the sizes this project simulates.
 *    The point is that the error against the exact answer is *measured* — on a
 *    held-out sample, not the one trained on — and reported with its standard
 *    error, so the approximation is visible.
 *  - A Monte Carlo energy is an estimate. Every energy this module returns
 *    carries its standard error, and `compareWithExact` reports the gap in units
 *    of that error.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { rng } from './linalg.js';
import { exactGroundState, pauliSumQubits } from './variational.js';

export class NqsError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'NqsError'; Object.assign(this, data); }
}

/** A fresh machine: small random weights, zero biases. */
export function rbm({ visible, hidden, seed = 1, scale = 0.05 }) {
  if (!Number.isInteger(visible) || visible < 1) throw new NqsError('rbm: `visible` is the number of spins and must be an integer >= 1.');
  if (!Number.isInteger(hidden) || hidden < 1) throw new NqsError('rbm: `hidden` must be an integer >= 1.');
  const random = rng(seed);
  return {
    visible, hidden,
    a: Float64Array.from({ length: visible }, () => (random() - 0.5) * scale),
    b: Float64Array.from({ length: hidden }, () => (random() - 0.5) * scale),
    W: Float64Array.from({ length: visible * hidden }, () => (random() - 0.5) * scale),
  };
}

/** The number of parameters: n + m + n·m, against 2^n amplitudes. */
export function parameterCount(net) { return net.visible + net.hidden + net.visible * net.hidden; }

const theta = (net, s) => {
  const out = new Float64Array(net.hidden);
  for (let j = 0; j < net.hidden; j++) {
    let t = net.b[j];
    for (let i = 0; i < net.visible; i++) t += net.W[i * net.hidden + j] * s[i];
    out[j] = t;
  }
  return out;
};

// log(2 cosh t), written so a large |t| does not overflow
const logCosh2 = (t) => Math.abs(t) + Math.log1p(Math.exp(-2 * Math.abs(t)));

/** log psi(s) for one configuration (s_i = ±1). */
export function logPsi(net, s) {
  let out = 0;
  for (let i = 0; i < net.visible; i++) out += net.a[i] * s[i];
  const th = theta(net, s);
  for (let j = 0; j < net.hidden; j++) out += logCosh2(th[j]);
  return out;
}

/** d log psi / d parameter, in the order [a, b, W]. */
export function logPsiGradient(net, s) {
  const th = theta(net, s);
  const tanh = Float64Array.from(th, Math.tanh);
  const out = new Float64Array(parameterCount(net));
  let at = 0;
  for (let i = 0; i < net.visible; i++) out[at++] = s[i];
  for (let j = 0; j < net.hidden; j++) out[at++] = tanh[j];
  for (let i = 0; i < net.visible; i++) for (let j = 0; j < net.hidden; j++) out[at++] = s[i] * tanh[j];
  return out;
}

/** Read and write the parameters as one flat vector, in the same order as the gradient. */
export function flatten(net) {
  const out = new Float64Array(parameterCount(net));
  out.set(net.a, 0); out.set(net.b, net.visible); out.set(net.W, net.visible + net.hidden);
  return out;
}
export function unflatten(net, x) {
  const next = { visible: net.visible, hidden: net.hidden, a: new Float64Array(net.visible), b: new Float64Array(net.hidden), W: new Float64Array(net.visible * net.hidden) };
  next.a.set(x.subarray(0, net.visible));
  next.b.set(x.subarray(net.visible, net.visible + net.hidden));
  next.W.set(x.subarray(net.visible + net.hidden));
  return next;
}

/** Every amplitude, for a small machine: this is the bridge to the exact solver. */
export function toStatevector(net, { signRule = 'none' } = {}) {
  const n = net.visible;
  if (n > 16) throw new NqsError(`Writing out all ${2 ** n} amplitudes is past what this does; use sampling instead.`);
  const dim = 2 ** n;
  const amps = new Float64Array(2 * dim);
  let norm = 0;
  for (let basis = 0; basis < dim; basis++) {
    const s = configOf(basis, n);
    let v = Math.exp(logPsi(net, s));
    if (signRule === 'marshall') v *= marshallSign(s);
    amps[2 * basis] = v;
    norm += v * v;
  }
  norm = Math.sqrt(norm);
  for (let i = 0; i < amps.length; i++) amps[i] /= norm;
  return amps;
}

/** Basis index -> spins. Bit set means spin down (-1), matching the |1> = down convention. */
export function configOf(basis, n) {
  const s = new Int8Array(n);
  for (let i = 0; i < n; i++) s[i] = (basis >> i) & 1 ? -1 : 1;
  return s;
}
export function basisOf(s) {
  let b = 0;
  for (let i = 0; i < s.length; i++) if (s[i] === -1) b |= 1 << i;
  return b;
}

/** The Marshall sign rule: (-1) raised to the number of down spins on the even sublattice. */
export function marshallSign(s) {
  let down = 0;
  for (let i = 0; i < s.length; i += 2) if (s[i] === -1) down++;
  return down % 2 ? -1 : 1;
}

/** A Pauli sum as a list of {coeff, z, x, y} masks over n spins. */
export function compileHamiltonian(observable, n) {
  const entries = Array.isArray(observable) ? observable.map((t) => [t.pauli ?? t[0], t.coefficient ?? t.coeff ?? t[1]]) : Object.entries(observable);
  const terms = [];
  for (const [label, coeff] of entries) {
    if (label.length !== n) throw new NqsError(`The term "${label}" is ${label.length} letters but there are ${n} spins.`);
    let z = 0, x = 0, y = 0;
    // the catalog's convention: the leftmost letter is the highest qubit index
    [...label].reverse().forEach((p, q) => {
      const bit = 1 << q;
      if (p === 'Z' || p === 'z') z |= bit;
      else if (p === 'X' || p === 'x') x |= bit;
      else if (p === 'Y' || p === 'y') { y |= bit; x |= bit; }
      else if (p !== 'I' && p !== 'i') throw new NqsError(`"${p}" is not a Pauli letter.`);
    });
    terms.push({ coeff, z, x, y, label });
  }
  return { terms, qubits: n };
}

const popcount = (v) => { let c = 0; while (v) { v &= v - 1; c++; } return c; };

/**
 * The local energy E_loc(s) = sum_{s'} <s|H|s'> psi(s')/psi(s).
 *
 * For a real, positive wavefunction a Y in any term would make this complex; such
 * a term is only allowed when its Ys pair up into a real contribution, which is
 * the case for the Heisenberg YY coupling. Anything else is refused.
 */
export function localEnergy(net, s, compiled, { signRule = 'none' } = {}) {
  const base = logPsi(net, s);
  const baseSign = signRule === 'marshall' ? marshallSign(s) : 1;
  let sum = 0;
  for (const term of compiled.terms) {
    const ys = popcount(term.y);
    if (ys % 2) throw new NqsError(`The term "${term.label}" has an odd number of Y operators, so its contribution is imaginary: a real RBM cannot represent that state.`, { term: term.label });
    // diagonal sign from Z (and from the Y pair's own Z factor)
    let signBits = 0;
    for (let i = 0; i < compiled.qubits; i++) {
      const bit = 1 << i;
      if ((term.z & bit) && s[i] === -1) signBits ^= 1;
    }
    let value = term.coeff * (signBits ? -1 : 1);
    // Y = i X Z, so a pair of Ys contributes i^2 = -1 times the Z signs of the flipped spins
    if (ys) {
      value *= (-1) ** (ys / 2);
      for (let i = 0; i < compiled.qubits; i++) {
        const bit = 1 << i;
        if ((term.y & bit) && s[i] === -1) value *= -1;
      }
    }
    if (!term.x) { sum += value; continue; }
    const flipped = Int8Array.from(s);
    for (let i = 0; i < compiled.qubits; i++) if (term.x & (1 << i)) flipped[i] = -flipped[i];
    const ratio = Math.exp(logPsi(net, flipped) - base)
      * (signRule === 'marshall' ? marshallSign(flipped) * baseSign : 1);
    sum += value * ratio;
  }
  return sum;
}

/**
 * Metropolis sampling: flip one spin (or exchange a neighbouring pair, which
 * keeps the magnetisation fixed) and accept with |psi(s')/psi(s)|^2.
 */
export function sample(net, compiled, opts = {}) {
  const sweeps = opts.sweeps ?? 400;
  const burnIn = opts.burnIn ?? 100;
  const thin = opts.thin ?? 1;
  const random = rng(opts.seed ?? 1);
  const n = net.visible;
  const move = opts.move ?? 'flip';
  let s = opts.start ? Int8Array.from(opts.start) : Int8Array.from({ length: n }, () => (random() < 0.5 ? 1 : -1));
  let base = logPsi(net, s);
  const configs = [];
  let accepted = 0, proposed = 0;
  for (let step = 0; step < (sweeps + burnIn) * n; step++) {
    const candidate = Int8Array.from(s);
    if (move === 'exchange') {
      const i = Math.floor(random() * n); const j = (i + 1) % n;
      if (candidate[i] === candidate[j]) { proposed++; continue; }
      candidate[i] = -candidate[i]; candidate[j] = -candidate[j];
    } else {
      candidate[Math.floor(random() * n)] *= -1;
    }
    proposed++;
    const next = logPsi(net, candidate);
    if (next >= base || random() < Math.exp(2 * (next - base))) { s = candidate; base = next; accepted++; }
    if (step >= burnIn * n && (step - burnIn * n) % (thin * n) === 0) configs.push(Int8Array.from(s));
  }
  return { configs, acceptance: accepted / proposed, sweeps, burnIn };
}

/** The mean and standard error of the local energy over a sample. */
export function sampledEnergy(net, compiled, configs, opts = {}) {
  if (!configs.length) throw new NqsError('No configurations to average over.');
  let sum = 0, sumSq = 0;
  const locals = new Float64Array(configs.length);
  configs.forEach((s, k) => { const e = localEnergy(net, s, compiled, opts); locals[k] = e; sum += e; sumSq += e * e; });
  const mean = sum / configs.length;
  const variance = Math.max(0, sumSq / configs.length - mean * mean);
  return { energy: mean, variance, stderr: Math.sqrt(variance / configs.length), samples: configs.length, locals };
}

/**
 * Train by variational Monte Carlo: the gradient of <E> is
 *     2 * ( <E_loc * d log psi> - <E_loc> * <d log psi> ).
 *
 * @param {{hamiltonian: object, spins: number, hidden?: number, steps?: number, rate?: number, sweeps?: number, seed?: number, signRule?: string, move?: string}} cfg
 */
export function train(cfg) {
  const n = cfg.spins ?? pauliSumQubits(cfg.hamiltonian);
  const compiled = compileHamiltonian(cfg.hamiltonian, n);
  const signRule = cfg.signRule ?? 'none';
  const steps = cfg.steps ?? 60;
  const rate = cfg.rate ?? 0.05;
  let net = cfg.net || rbm({ visible: n, hidden: cfg.hidden ?? 2 * n, seed: cfg.seed ?? 1 });
  const trace = [];
  const t0 = Date.now();
  for (let step = 0; step < steps; step++) {
    const { configs, acceptance } = sample(net, compiled, { sweeps: cfg.sweeps ?? 120, burnIn: 40, seed: (cfg.seed ?? 1) + step, move: cfg.move });
    const { energy, stderr, locals } = sampledEnergy(net, compiled, configs, { signRule });
    const p = parameterCount(net);
    const meanGrad = new Float64Array(p);
    const meanEGrad = new Float64Array(p);
    configs.forEach((s, k) => {
      const g = logPsiGradient(net, s);
      for (let i = 0; i < p; i++) { meanGrad[i] += g[i] / configs.length; meanEGrad[i] += locals[k] * g[i] / configs.length; }
    });
    const x = flatten(net);
    for (let i = 0; i < p; i++) x[i] -= rate * 2 * (meanEGrad[i] - energy * meanGrad[i]);
    net = unflatten(net, x);
    trace.push({ step, energy, stderr, acceptance });
  }
  const finalSample = sample(net, compiled, { sweeps: (cfg.sweeps ?? 120) * 2, burnIn: 60, seed: (cfg.seed ?? 1) + 9999, move: cfg.move });
  const held = sampledEnergy(net, compiled, finalSample.configs, { signRule });
  return {
    net, compiled, trace, heldOut: held, signRule,
    parameters: parameterCount(net), amplitudes: 2 ** n,
    ms: Date.now() - t0,
    reading: `${parameterCount(net)} parameters stand in for ${2 ** n} amplitudes. After ${steps} step(s) the energy on a held-out sample of ${held.samples} configuration(s) is ${held.energy.toFixed(6)} ± ${held.stderr.toFixed(6)} (Metropolis acceptance ${(finalSample.acceptance * 100).toFixed(0)}%).`,
  };
}

/** The trained state against exact diagonalisation: the gap, and the gap in standard errors. */
export function compareWithExact(result, hamiltonian) {
  const exact = exactGroundState(hamiltonian);
  const amps = toStatevector(result.net, { signRule: result.signRule });
  let overlap = 0;
  for (let i = 0; i < amps.length; i += 2) overlap += amps[i] * (exact.state[i] ?? 0) + amps[i + 1] * (exact.state[i + 1] ?? 0);
  const gap = result.heldOut.energy - exact.energy;
  const sigmas = result.heldOut.stderr > 0 ? gap / result.heldOut.stderr : Infinity;
  return {
    exact: exact.energy, sampled: result.heldOut.energy, stderr: result.heldOut.stderr, gap,
    sigmas, overlap: Math.abs(overlap),
    reading: `Exact ground energy ${exact.energy.toFixed(6)}; the network's held-out estimate is ${result.heldOut.energy.toFixed(6)} ± ${result.heldOut.stderr.toFixed(6)}, which is ${gap >= 0 ? '+' : ''}${gap.toFixed(6)} away — ${Math.abs(sigmas).toFixed(1)} standard error(s). The overlap with the exact ground state is ${Math.abs(overlap).toFixed(6)}. The exact solver is the baseline here: at this size it is faster and it is right, and the network's value is that its cost grows with the number of parameters rather than with 2^n.`,
  };
}
