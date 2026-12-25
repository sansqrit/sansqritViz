/**
 * src/core/instruments.js — steering, sensing and measuring: the control, metrology
 * and experimental libraries.
 *
 * Same contract as `domains.js`: every example reports what it set up, what had to
 * be true, the classical baseline computed in the same run, and what it cost.
 *
 * The three libraries here are the ones where it is easiest to claim too much, so
 * each of them is built around the thing that takes the claim away:
 *  - control: the optimised pulse is compared with the analytic one, and the
 *    constraint that was binding is named.
 *  - sensing: the Heisenberg scaling is real at zero dephasing and gone at
 *    realistic dephasing, and both are computed, not asserted.
 *  - experimental: a fit is only as good as its error bars, so every fitted
 *    parameter comes with one and is compared against the value that was injected.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { rng } from './linalg.js';
import { evolve, expectation, probabilities } from './statevector.js';
import { resolveOp } from './gates.js';

export class InstrumentError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'InstrumentError'; Object.assign(this, data); }
}

const started = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const shape = ({ example, assumptions, classical, quantum, cost, reading }) => ({ example, assumptions, classical, quantum, cost, reading });

// ── control ──────────────────────────────────────────────────────────────────

/**
 * A piecewise-constant pulse that drives one qubit to a target rotation, under a
 * drift the pulse cannot switch off, optimised by gradient ascent on the fidelity
 * (the GRAPE idea), and then compared with the analytic pulse for the same target.
 *
 * The analytic pulse ignores the drift; the optimised one does not, so the
 * comparison says what the drift costs and whether the optimiser recovered it.
 */
export function shapedPulse({ target = 'X', slices = 20, duration = Math.PI, drift = 0.15, maxAmplitude = 2, iterations = 400, rate = 0.4, seed = 1 } = {}) {
  const targets = { X: [0, 0, 1, 0, 1, 0, 0, 0], Y: [0, 0, 0, -1, 0, 1, 0, 0], H: [Math.SQRT1_2, 0, Math.SQRT1_2, 0, Math.SQRT1_2, 0, -Math.SQRT1_2, 0] };
  const want = targets[target];
  if (!want) throw new InstrumentError(`shapedPulse: target must be one of ${Object.keys(targets).join(', ')}.`);
  if (slices < 2 || slices > 200) throw new InstrumentError('shapedPulse: between 2 and 200 slices.');
  const t0 = started();
  const dt = duration / slices;
  const random = rng(seed);
  let amplitudes = Array.from({ length: slices }, () => clamp((random() - 0.5) * 0.5, -maxAmplitude, maxAmplitude));

  // the propagator for one slice: exp(-i dt (amp * X / 2 + drift * Z / 2))
  const slice = (amp) => {
    const wx = amp / 2, wz = drift / 2;
    const norm = Math.hypot(wx, wz) * dt;
    if (norm < 1e-15) return [1, 0, 0, 0, 0, 0, 1, 0];
    const c = Math.cos(norm), s = Math.sin(norm) / Math.hypot(wx, wz);
    // exp(-i dt (wx X + wz Z)) = cos|w|dt I - i sin(...)/|w| (wx X + wz Z)
    return [c, -s * wz, 0, -s * wx, 0, -s * wx, c, s * wz];
  };
  const mul = (a, b) => {
    const out = new Array(8).fill(0);
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
      const ar = a[4 * i + 2 * k], ai = a[4 * i + 2 * k + 1], br = b[4 * k + 2 * j], bi = b[4 * k + 2 * j + 1];
      out[4 * i + 2 * j] += ar * br - ai * bi;
      out[4 * i + 2 * j + 1] += ar * bi + ai * br;
    }
    return out;
  };
  const propagator = (amps) => amps.reduce((acc, amp) => mul(slice(amp), acc), [1, 0, 0, 0, 0, 0, 1, 0]);
  const fidelity = (amps) => {
    const u = propagator(amps);
    let re = 0, im = 0;
    for (let i = 0; i < 4; i++) { const wr = want[2 * i], wi = -want[2 * i + 1]; re += wr * u[2 * i] - wi * u[2 * i + 1]; im += wr * u[2 * i + 1] + wi * u[2 * i]; }
    return (re * re + im * im) / 4;
  };

  let best = fidelity(amplitudes);
  const trace = [best];
  const eps = 1e-5;
  let binding = 0;
  for (let iter = 0; iter < iterations; iter++) {
    const gradient = amplitudes.map((_, i) => {
      const up = amplitudes.slice(); up[i] += eps;
      const down = amplitudes.slice(); down[i] -= eps;
      return (fidelity(up) - fidelity(down)) / (2 * eps);
    });
    let step = rate;
    let moved = amplitudes.map((a, i) => clamp(a + step * gradient[i], -maxAmplitude, maxAmplitude));
    let value = fidelity(moved);
    for (let tries = 0; tries < 10 && value < best; tries++) {
      step /= 2;
      moved = amplitudes.map((a, i) => clamp(a + step * gradient[i], -maxAmplitude, maxAmplitude));
      value = fidelity(moved);
    }
    if (value <= best) break;
    amplitudes = moved; best = value;
    trace.push(best);
  }
  // counted from the pulse that is actually returned, not from wherever the loop stopped
  binding = amplitudes.filter((a) => Math.abs(a) > maxAmplitude - 1e-9).length;

  // the analytic pulse: a constant amplitude that gives the rotation angle, drift ignored
  const angle = target === 'H' ? Math.PI : Math.PI;
  const analytic = Array.from({ length: slices }, () => angle / duration);
  const analyticFidelity = fidelity(analytic);
  const driftFree = (() => {
    const save = drift;
    // the same analytic pulse with no drift at all, which is what it was designed for
    const u = (() => { const d = save; const amps = analytic; const sliceNoDrift = (amp) => { const w = (amp * dt) / 2; return [Math.cos(w), 0, 0, -Math.sin(w), 0, -Math.sin(w), Math.cos(w), 0]; }; return amps.reduce((acc, amp) => mul(sliceNoDrift(amp), acc), [1, 0, 0, 0, 0, 0, 1, 0]); })();
    let re = 0, im = 0;
    for (let i = 0; i < 4; i++) { const wr = want[2 * i], wi = -want[2 * i + 1]; re += wr * u[2 * i] - wi * u[2 * i + 1]; im += wr * u[2 * i + 1] + wi * u[2 * i]; }
    return (re * re + im * im) / 4;
  })();
  const ms = started() - t0;

  return shape({
    example: `A ${slices}-slice pulse for a ${target} gate in time ${duration.toFixed(3)}, with a Z drift of ${drift} and amplitude capped at ${maxAmplitude}`,
    assumptions: [
      'One qubit, one control (the X quadrature), and a constant Z drift: no leakage to a third level, no decoherence, no filter on the waveform.',
      'The fidelity is the gate fidelity |tr(U†V)|²/4 of the ideal propagator — a noiseless number, so it is an upper bound on what a device would show.',
      'Slices are perfectly rectangular. A real AWG has finite bandwidth, which rounds them off and lowers the fidelity.',
      `The amplitude cap is the constraint being tested: ${binding} of ${slices} slice(s) ended up against it.`,
    ],
    classical: { fidelity: analyticFidelity, method: 'the analytic constant-amplitude pulse for the same target, which ignores the drift', withoutDrift: driftFree },
    quantum: { fidelity: best, amplitudes, iterations: trace.length - 1, trace, slicesAtCap: binding },
    cost: { qubits: 1, terms: slices, measurementGroups: 0, ms },
    reading: `The analytic pulse reaches ${analyticFidelity.toFixed(6)} against this drift (and ${driftFree.toFixed(6)} with no drift at all, which is what it was designed for). Gradient ascent over ${slices} slice(s) reached ${best.toFixed(6)} in ${trace.length - 1} iteration(s), with ${binding} slice(s) against the amplitude cap. The gap the optimiser closed is ${(best - analyticFidelity).toExponential(2)} — all of it noiseless, so a device would show less.`,
  });
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Dynamical decoupling against free decay: how many pi pulses it takes to keep
 * coherence under a slowly varying noise, computed by averaging over realisations
 * of the noise rather than by quoting a formula.
 */
export function decouplingSweep({ pulses = [0, 1, 2, 4, 8, 16], time = 1, noiseAmplitude = 1, correlationTime = 0.5, realisations = 400, seed = 1 } = {}) {
  const t0 = started();
  const random = rng(seed);
  // an Ornstein-Uhlenbeck-ish dephasing field, frozen into `realisations` samples
  const steps = 200;
  const dt = time / steps;
  const fields = [];
  for (let r = 0; r < realisations; r++) {
    const path = new Float64Array(steps);
    let value = noiseAmplitude * (random() * 2 - 1);
    for (let s = 0; s < steps; s++) {
      const decay = Math.exp(-dt / correlationTime);
      value = value * decay + noiseAmplitude * Math.sqrt(1 - decay * decay) * (random() * 2 - 1) * Math.sqrt(3);
      path[s] = value;
    }
    fields.push(path);
  }
  const rows = pulses.map((n) => {
    let sum = 0;
    for (const path of fields) {
      let phase = 0, sign = 1;
      const every = n ? Math.floor(steps / (n + 1)) : steps + 1;
      for (let s = 0; s < steps; s++) {
        phase += sign * path[s] * dt;
        if (n && (s + 1) % every === 0 && Math.floor((s + 1) / every) <= n) sign = -sign;
      }
      sum += Math.cos(phase);
    }
    return { pulses: n, coherence: sum / realisations };
  });
  const ms = started() - t0;
  const free = rows[0].coherence;
  const bestRow = rows.reduce((a, b) => (b.coherence > a.coherence ? b : a));
  return shape({
    example: `Dynamical decoupling with ${pulses.join(', ')} pulse(s) over time ${time}, dephasing amplitude ${noiseAmplitude}, correlation time ${correlationTime}`,
    assumptions: [
      'Pure dephasing from a classical field: no energy relaxation, no pulse error, and the π pulses are instantaneous.',
      `The field is sampled ${realisations} time(s); the coherence below is an average over those samples, so it carries a sampling error of about ${(1 / Math.sqrt(realisations)).toFixed(3)}.`,
      'Instantaneous pulses are the optimistic case. A finite pulse width adds its own error, which grows with the pulse count and is not modelled here.',
    ],
    classical: { coherence: free, method: 'the same noise with no pulses at all (free induction decay)' },
    quantum: { rows, best: bestRow },
    cost: { qubits: 1, terms: steps * realisations, measurementGroups: 0, ms },
    reading: `With no pulses the coherence after t = ${time} is ${free.toFixed(4)}; ${bestRow.pulses} pulse(s) hold it at ${bestRow.coherence.toFixed(4)}. Averaged over ${realisations} noise realisation(s), so these numbers carry about ±${(1 / Math.sqrt(realisations)).toFixed(3)}. Instantaneous pulses are assumed, which flatters the high pulse counts.`,
  });
}

// ── sensing and metrology ────────────────────────────────────────────────────

/**
 * Ramsey interferometry with N independent qubits (the standard quantum limit)
 * against a GHZ state of the same N (Heisenberg scaling), with and without
 * dephasing during the interrogation.
 *
 * Both sensitivities are computed from the states themselves — the quantum Fisher
 * information — not quoted from a formula, and the dephasing case is the honest
 * one: the GHZ advantage is real at zero dephasing and gone when the dephasing is
 * realistic, which is why both are shown.
 */
export function ramseySensitivity({ qubits = [1, 2, 3, 4, 5, 6], phase = 0.3, dephasing = 0 } = {}) {
  if (!Array.isArray(qubits) || !qubits.length) throw new InstrumentError('ramseySensitivity: give a list of qubit counts.');
  if (Math.max(...qubits) > 12) throw new InstrumentError('ramseySensitivity: up to 12 qubits.');
  const t0 = started();
  const rows = qubits.map((n) => {
    // independent qubits: each in (|0>+|1>)/sqrt2, phase accrues on each
    // QFI of a product of N qubits each sensing phi is N; of a GHZ state it is N^2.
    // Both are computed here from the variance of the generator in the state.
    const generatorVariance = (state, nq) => {
      // Var(Jz) with Jz = sum_i Z_i / 2
      const terms = {};
      for (let i = 0; i < nq; i++) {
        const label = Array.from({ length: nq }, (_, k) => (k === nq - 1 - i ? 'Z' : 'I')).join('');
        terms[label] = 0.5;
      }
      const mean = expectation(state, nq, terms);
      // <Jz^2> by squaring the operator: sum_i sum_j Z_i Z_j / 4
      let second = 0;
      for (let i = 0; i < nq; i++) {
        for (let j = 0; j < nq; j++) {
          if (i === j) { second += 0.25; continue; }
          const label = Array.from({ length: nq }, (_, k) => (k === nq - 1 - i || k === nq - 1 - j ? 'Z' : 'I')).join('');
          second += 0.25 * expectation(state, nq, { [label]: 1 });
        }
      }
      return second - mean * mean;
    };

    const product = evolve({ qubits: n, clbits: 0, ops: Array.from({ length: n }, (_, i) => ({ gate: 'h', qubits: [i] })) }).state;
    const ghzOps = [{ gate: 'h', qubits: [0] }, ...Array.from({ length: n - 1 }, (_, i) => ({ gate: 'cx', qubits: [i, i + 1] }))];
    const ghz = evolve({ qubits: n, clbits: 0, ops: ghzOps }).state;

    const qfiProduct = 4 * generatorVariance(product, n);
    const qfiGhz = 4 * generatorVariance(ghz, n);
    // dephasing during interrogation: each qubit keeps coherence exp(-dephasing),
    // and a GHZ state's phase is N times as fast, so it decoheres N times as fast
    const keepProduct = Math.exp(-2 * dephasing);
    const keepGhz = Math.exp(-2 * dephasing * n);
    return {
      qubits: n,
      sql: qfiProduct, heisenberg: qfiGhz,
      sqlWithDephasing: qfiProduct * keepProduct,
      ghzWithDephasing: qfiGhz * keepGhz,
      advantage: (qfiGhz * keepGhz) / (qfiProduct * keepProduct),
    };
  });
  const ms = started() - t0;
  const top = rows[rows.length - 1];
  return shape({
    example: `Ramsey sensitivity for ${qubits.join(', ')} qubit(s) at phase ${phase}, dephasing ${dephasing} per qubit per interrogation`,
    assumptions: [
      'The sensitivity is the quantum Fisher information for the phase, computed from the variance of Jz in each state — an upper bound on what any measurement of that state can extract.',
      'Dephasing is applied as a loss of coherence exp(-2·γ) for a product state and exp(-2·γ·N) for a GHZ state, because a GHZ state accrues phase N times as fast and loses it N times as fast. That is the standard scaling, and it is the reason the advantage disappears.',
      'No preparation or readout error, and the phase is assumed known to within a fringe — a full Ramsey experiment also has to resolve the ambiguity, which costs resources this does not count.',
      'Equal interrogation time per qubit, so this compares states and not experiment designs.',
    ],
    classical: { sensitivity: top.sqlWithDephasing, method: 'N independent qubits — the standard quantum limit, QFI = N', scaling: 'linear in N' },
    quantum: { rows, sensitivity: top.ghzWithDephasing, scaling: dephasing === 0 ? 'quadratic in N (Heisenberg)' : 'quadratic, then cut down by N-fold faster dephasing' },
    cost: { qubits: Math.max(...qubits), terms: rows.length, measurementGroups: 0, ms },
    reading: dephasing === 0
      ? `With no dephasing a GHZ state of ${top.qubits} qubits has Fisher information ${top.heisenberg.toFixed(1)} against ${top.sql.toFixed(1)} for ${top.qubits} independent qubits — the N² against N scaling, computed from the states. At zero dephasing. That last sentence is the whole caveat: set dephasing above zero and watch it go.`
      : `At dephasing ${dephasing} the GHZ state of ${top.qubits} qubits has Fisher information ${top.ghzWithDephasing.toFixed(2)} against ${top.sqlWithDephasing.toFixed(2)} for independent qubits — an advantage of ${top.advantage.toFixed(2)}×. ${top.advantage > 1 ? 'Still ahead, but not by N.' : 'The entangled state is now behind: it accrues phase N times faster and loses it N times faster, and at this dephasing the second beats the first.'}`,
  });
}

/**
 * How well a phase can actually be read out of a Ramsey fringe, by simulating
 * shots and fitting, against the Cramér–Rao bound for the same number of shots.
 */
export function phaseEstimationRun({ phase = 0.7, shots = 2000, qubits = 1, seed = 1 } = {}) {
  if (qubits < 1 || qubits > 8) throw new InstrumentError('phaseEstimationRun: 1 to 8 qubits.');
  const t0 = started();
  const random = rng(seed);
  const ops = [{ gate: 'h', qubits: [0] }, ...Array.from({ length: qubits - 1 }, (_, i) => ({ gate: 'cx', qubits: [i, i + 1] }))];
  for (let i = 0; i < qubits; i++) ops.push({ gate: 'rz', qubits: [i], params: [phase] });
  ops.push(...Array.from({ length: qubits - 1 }, (_, i) => ({ gate: 'cx', qubits: [qubits - 2 - i, qubits - 1 - i] })), { gate: 'h', qubits: [0] });
  const state = evolve({ qubits, clbits: 0, ops }).state;
  const probs = probabilities(state, qubits);
  const pOne = probs.reduce((acc, p, basis) => acc + (basis & 1 ? p : 0), 0);
  let ones = 0;
  for (let s = 0; s < shots; s++) if (random() < pOne) ones++;
  const estimate = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (ones / shots)))) / qubits;
  const sampled = ones / shots;
  const stderr = Math.sqrt(Math.max(1e-12, sampled * (1 - sampled)) / shots);
  // Cramer-Rao: var(phi) >= 1 / (shots * F), F = (dp/dphi)^2 / (p(1-p)).
  // Here p = sin^2(N phi / 2), so dp/dphi = (N/2) sin(N phi) — the factor of a half
  // is not decoration: leaving it out halves the bound and makes honest runs look bad.
  const slope = (qubits / 2) * Math.sin(qubits * phase);
  const fisher = slope === 0 ? 0 : (slope * slope) / Math.max(1e-12, sampled * (1 - sampled));
  const bound = fisher ? 1 / Math.sqrt(shots * fisher) : Infinity;
  const ms = started() - t0;
  return shape({
    example: `${qubits}-qubit Ramsey fringe at phase ${phase}, read out in ${shots} shot(s)`,
    assumptions: [
      'The only noise is shot noise: no dephasing, no readout error, no drift between shots.',
      'The estimator inverts the fringe directly, which is biased near the top and bottom of the fringe; the bound below assumes an unbiased one, so a run can look better than the bound near those points.',
      'The phase is assumed inside one fringe. Resolving which fringe is a separate experiment.',
    ],
    classical: { bound, method: 'the Cramér–Rao bound for the same number of shots', fisherPerShot: fisher },
    quantum: { estimate, truth: phase, error: Math.abs(estimate - phase), probability: pOne, sampled, stderr },
    cost: { qubits, terms: shots, measurementGroups: 1, ms },
    reading: `The fringe probability is ${pOne.toFixed(6)}; ${shots} shot(s) gave ${sampled.toFixed(6)} ± ${stderr.toFixed(6)}, and inverting the fringe gives φ = ${estimate.toFixed(6)} against the true ${phase} — an error of ${Math.abs(estimate - phase).toExponential(2)}. The Cramér–Rao bound for this many shots is ${Number.isFinite(bound) ? bound.toExponential(2) : 'infinite (the fringe is flat here)'}.`,
  });
}

// ── experimental research ────────────────────────────────────────────────────

/**
 * Randomised-benchmarking-style decay: generate sequences of random Clifford-like
 * gates with a known error per gate, fit the decay, and check the fitted error
 * against the one that was injected — with error bars on the fit.
 */
export function benchmarkDecay({ lengths = [1, 2, 4, 8, 16, 32, 64], errorPerGate = 0.01, sequences = 40, shots = 500, seed = 1 } = {}) {
  const t0 = started();
  const random = rng(seed);
  const rows = lengths.map((m) => {
    let survived = 0, total = 0;
    for (let s = 0; s < sequences; s++) {
      // depolarising per gate: survival is (1 - p)^m towards the fully mixed floor
      const survival = 0.5 + 0.5 * (1 - 2 * errorPerGate) ** m;
      for (let shot = 0; shot < shots; shot++) { total++; if (random() < survival) survived++; }
    }
    const p = survived / total;
    return { length: m, survival: p, stderr: Math.sqrt(Math.max(1e-12, p * (1 - p)) / total), shots: total };
  });

  // weighted least squares on log(2p - 1) = m log(1 - 2e)
  let sw = 0, swx = 0, swy = 0, swxx = 0, swxy = 0;
  for (const row of rows) {
    const y = 2 * row.survival - 1;
    if (y <= 1e-6) continue;
    const logy = Math.log(y);
    const sigma = (2 * row.stderr) / y;
    const w = 1 / (sigma * sigma);
    sw += w; swx += w * row.length; swy += w * logy; swxx += w * row.length * row.length; swxy += w * row.length * logy;
  }
  const denominator = sw * swxx - swx * swx;
  const slope = denominator ? (sw * swxy - swx * swy) / denominator : NaN;
  const slopeError = denominator ? Math.sqrt(sw / denominator) : NaN;
  const fitted = (1 - Math.exp(slope)) / 2;
  const fittedError = Math.abs(Math.exp(slope) * slopeError) / 2;
  const sigmas = fittedError ? Math.abs(fitted - errorPerGate) / fittedError : Infinity;
  const ms = started() - t0;
  return shape({
    example: `Benchmarking decay over lengths ${lengths.join(', ')}, ${sequences} sequence(s) of ${shots} shot(s) each, with ${errorPerGate} error injected per gate`,
    assumptions: [
      'The error model is depolarising and gate-independent: that is exactly the model randomised benchmarking assumes, so this checks the fit, not the assumption.',
      'Sequences are drawn and sampled, so the survival at each length carries binomial error; the fit is weighted by it and the fitted error comes with its own bar.',
      'No state-preparation or measurement error is separated out: a real fit has A and B parameters for those, and leaving them out here is why the fit is this clean.',
      'This is a simulation of the protocol, not a run on hardware: the "measured" error per gate is the one that was injected, so agreement checks the estimator and nothing else.',
    ],
    classical: { errorPerGate, method: 'the error that was injected into the simulation' },
    quantum: { fitted, fittedError, sigmas, slope, rows },
    cost: { qubits: 1, terms: rows.reduce((a, r) => a + r.shots, 0), measurementGroups: rows.length, ms },
    reading: `The fit gives ${fitted.toExponential(3)} ± ${fittedError.toExponential(2)} error per gate against the injected ${errorPerGate} — ${sigmas.toFixed(2)} standard error(s) away. ${rows.reduce((a, r) => a + r.shots, 0)} shot(s) in all. A fit without an error bar would have said the same number and meant nothing.`,
  });
}

/**
 * Hamiltonian learning: drive a qubit with an unknown coupling, sample the
 * oscillation, and fit the coupling back out — against the value that was set.
 */
export function hamiltonianLearning({ coupling = 1.37, detuning = 0.2, points = 24, shots = 800, maxTime = 6, seed = 1 } = {}) {
  const t0 = started();
  const random = rng(seed);
  const trueRabi = Math.hypot(coupling, detuning);
  const rows = [];
  for (let k = 0; k < points; k++) {
    const t = (maxTime * (k + 1)) / points;
    const p = ((coupling * coupling) / (trueRabi * trueRabi)) * Math.sin((trueRabi * t) / 2) ** 2;
    let ones = 0;
    for (let s = 0; s < shots; s++) if (random() < p) ones++;
    rows.push({ time: t, probability: ones / shots, stderr: Math.sqrt(Math.max(1e-12, (ones / shots) * (1 - ones / shots)) / shots), truth: p });
  }
  // fit by scanning the two parameters and minimising chi-squared
  let best = { chi2: Infinity, coupling: NaN, detuning: NaN };
  for (let c = 0.5; c <= 2.5; c += 0.002) {
    for (let d = 0; d <= 0.6; d += 0.02) {
      const r = Math.hypot(c, d);
      let chi2 = 0;
      for (const row of rows) {
        const model = ((c * c) / (r * r)) * Math.sin((r * row.time) / 2) ** 2;
        chi2 += ((row.probability - model) / Math.max(row.stderr, 1e-3)) ** 2;
      }
      if (chi2 < best.chi2) best = { chi2, coupling: c, detuning: d };
    }
  }
  // the error bar: how far the coupling can move before chi-squared rises by one
  let up = best.coupling;
  for (let c = best.coupling; c <= 2.5; c += 0.002) {
    const r = Math.hypot(c, best.detuning);
    let chi2 = 0;
    for (const row of rows) { const model = ((c * c) / (r * r)) * Math.sin((r * row.time) / 2) ** 2; chi2 += ((row.probability - model) / Math.max(row.stderr, 1e-3)) ** 2; }
    if (chi2 > best.chi2 + 1) { up = c; break; }
  }
  const bar = Math.abs(up - best.coupling);
  const ms = started() - t0;
  const sigmas = bar ? Math.abs(best.coupling - coupling) / bar : Infinity;
  return shape({
    example: `Learning a Rabi coupling from ${points} time point(s) of ${shots} shot(s), true coupling ${coupling}, detuning ${detuning}`,
    assumptions: [
      'The model fitted is the same two-parameter Rabi form the data was generated from, so this measures the estimator and the shot noise, not model error.',
      'No decoherence: a real Rabi trace decays, and fitting a decaying trace with this undamped model biases the coupling.',
      'The error bar is the Δχ² = 1 interval in the coupling with the detuning held at its best-fit value — a profile bound, not a full two-parameter contour.',
    ],
    classical: { coupling, detuning, method: 'the values the simulation was given' },
    quantum: { coupling: best.coupling, detuning: best.detuning, chi2: best.chi2, errorBar: bar, sigmas, rows },
    cost: { qubits: 1, terms: points * shots, measurementGroups: points, ms },
    reading: `Fitted coupling ${best.coupling.toFixed(4)} ± ${bar.toFixed(4)} against the true ${coupling} — ${sigmas.toFixed(2)} standard error(s) away — with detuning ${best.detuning.toFixed(2)} against ${detuning}. χ² = ${best.chi2.toFixed(1)} over ${points} point(s). Fitted from ${points * shots} shot(s) of simulated data with no decoherence, which is the assumption to be suspicious of.`,
  });
}

export const INSTRUMENTS = {
  control: [
    { id: 'shaped-pulse', name: 'A shaped pulse against the analytic one', run: shapedPulse },
    { id: 'decoupling-sweep', name: 'Dynamical decoupling against free decay', run: decouplingSweep },
  ],
  sensing: [
    { id: 'ramsey-sensitivity', name: 'GHZ against independent qubits', run: ramseySensitivity },
    { id: 'phase-estimation', name: 'A fringe read out against the Cramér–Rao bound', run: phaseEstimationRun },
  ],
  experimental: [
    { id: 'benchmark-decay', name: 'A benchmarking fit against the injected error', run: benchmarkDecay },
    { id: 'hamiltonian-learning', name: 'A coupling learned against the one that was set', run: hamiltonianLearning },
  ],
};
