/**
 * src/core/planner.js — backend planner and preflight.
 *
 * `analyze` extracts the circuit features that decide which simulator can run
 * it; `plan` turns them into a choice with a stated reason, the alternatives
 * and honest warnings; `runAuto` executes the choice.
 *
 * Routing rules, in order:
 *   with noise     1. ≤ 12 qubits and ρ fits in memory        → density (exact)
 *                  2. ≤ 22 qubits and ψ fits in memory        → trajectory (sampled, not exact)
 *                  3. otherwise                               → infeasible
 *   without noise  1. Clifford circuit (and counts wanted, or too wide for a dense state) → stabilizer (exact)
 *                  2. ≤ 26 qubits and ψ fits in memory        → statevector (exact)
 *                  3. bond-dimension bound ≤ maxBond          → MPS (exact up to cutoff)
 *                  4. bound on non-zero amplitudes ≤ maxAmplitudes → sparse (exact)
 *                  5. mostly nearest-neighbour 1D circuit     → MPS (approximate: truncation is reported)
 *                  6. otherwise                               → infeasible, with the reason
 *
 * There is no backend here that simulates an arbitrary circuit on 100+ qubits,
 * because no such classical method exists; the planner says so instead of
 * pretending. Time estimates are order-of-magnitude guesses for one CPU core.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef, resolveOp } from './gates.js';
import * as statevector from './statevector.js';
import * as density from './sim_density.js';
import * as trajectory from './sim_trajectory.js';
import * as stabilizer from './sim_stabilizer.js';
import * as mps from './sim_mps.js';
import * as sparse from './sim_sparse.js';
import { normalizeNoiseModel } from './noise.js';

export class PlanError extends Error {
  /** @param {string} message @param {object} plan the plan that could not be executed */
  constructor(message, plan) { super(message); this.name = 'PlanError'; this.plan = plan; }
}

const DEFAULT_MEMORY_LIMIT = 2 * 1024 * 1024 * 1024;
const TRAJECTORY_MAX_QUBITS = 22;

/** Descriptors of every simulator backend, for the UI's Compute page. */
export const BACKENDS = [
  { id: 'statevector', name: 'State vector', exact: true, maxQubits: statevector.MAX_QUBITS, supportsNoise: false, supportsDynamic: true,
    memory: '16 · 2^n bytes (20 qubits = 16 MiB, 26 = 1 GiB)',
    description: 'Dense amplitudes of the full state. Exact for any circuit; memory and time double with every qubit.' },
  { id: 'density', name: 'Density matrix', exact: true, maxQubits: density.MAX_DENSITY_QUBITS, supportsNoise: true, supportsDynamic: true,
    memory: '16 · 4^n bytes per classical branch (10 qubits = 16 MiB, 12 = 256 MiB)',
    description: 'Exact mixed-state simulation with Kraus noise channels and readout error. Mid-circuit measurement keeps one ρ per classical outcome.' },
  { id: 'trajectory', name: 'Noisy trajectories', exact: false, maxQubits: statevector.MAX_QUBITS, supportsNoise: true, supportsDynamic: true,
    memory: '16 · 2^n bytes', description: 'Monte-Carlo wavefunction sampling of the same noise models on the dense state vector. Unbiased, with statistical error ~1/√shots; returns counts only.' },
  { id: 'stabilizer', name: 'Stabilizer (Clifford)', exact: true, maxQubits: 10000, supportsNoise: false, supportsDynamic: true,
    memory: '≈ n² / 2 bytes (2000 qubits ≈ 2 MiB)', description: 'Aaronson–Gottesman tableau. Exact and polynomial, thousands of qubits, but Clifford gates only (no T, no arbitrary rotations).' },
  { id: 'mps', name: 'Matrix product state', exact: false, maxQubits: 2000, supportsNoise: false, supportsDynamic: true,
    memory: '≈ 32 · n · χ² bytes for bond dimension χ', description: 'Tensor-network state for circuits with limited entanglement along the qubit line. Exact while the bond dimension stays under maxBond; beyond that it truncates and reports the discarded weight.' },
  { id: 'sparse', name: 'Sparse state vector', exact: true, maxQubits: 4096, supportsNoise: false, supportsDynamic: true,
    memory: '≈ 80 bytes per non-zero amplitude', description: 'Stores only non-zero amplitudes. Exact for wide registers whose state stays a superposition of few basis states (GHZ, arithmetic, oracles).' },
];

function prepare(circuit, params) {
  const c = Circuit.from(circuit);
  c.validate();
  return c.bind(params || {});
}

// Operator-Schmidt rank 2 across any cut: controlled gates (any number of controls) and two-qubit Pauli rotations.
const RANK2_GATES = new Set(['rxx', 'ryy', 'rzz', 'rzx', 'ecr']);

/** Upper bound on log2 of the operator-Schmidt rank of `op` across a cut with a / b of its qubits on either side. */
function cutBits(op, g, a, b) {
  const base = g.base ? gateDef(g.base) : null;
  const controlledOneQubit = (g.ctrl > 0 || g.variadic === 'controls') && base && base.nq === 1;
  const plainWithControls = g.kind === 'unitary' && !g.ctrl && g.variadic !== 'controls' && op.qubits.length === 1 && (op.controls || []).length > 0;
  if ((controlledOneQubit || RANK2_GATES.has(g.id) || plainWithControls)) return 1;
  return 2 * Math.min(a, b);
}

/**
 * Structural analysis of a circuit used for routing.
 *
 * @param {Circuit|object} circuit
 * @param {object} [params] values for symbolic parameters
 * @returns {{
 *   qubits: number, clbits: number, operations: number, twoQubitGates: number, multiQubitGates: number,
 *   measurements: number, dynamic: boolean,
 *   clifford: boolean, cliffordReason: string, firstNonClifford: object|null,
 *   maxSpan: number,                      // largest distance between qubits of one gate
 *   interactions: { a: number, b: number, count: number }[],   // 2-qubit interaction graph
 *   maxDegree: number,
 *   nearestNeighbourFraction: number,     // share of multi-qubit gates acting on adjacent qubits (1 when there are none)
 *   oneDimensional: boolean,              // ≥ 90 % of multi-qubit gates span ≤ 2 sites
 *   bondBoundLog2: number,                // rigorous upper bound on log2(Schmidt rank) over all cuts of the qubit line
 *   cutBoundsLog2: number[],              // the same per cut
 *   sparseBoundLog2: number,              // rigorous upper bound on log2(number of non-zero amplitudes)
 *   maxGateQubits: number
 * }}
 */
export function analyze(circuit, params) {
  const c = prepare(circuit, params);
  const n = c.qubits;
  const cuts = new Float64Array(Math.max(0, n - 1));
  const edges = new Map();
  let ops = 0, twoQ = 0, multiQ = 0, measurements = 0, maxSpan = 0, adjacent = 0, short = 0, sparseBits = 0, maxGateQubits = 1;
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') continue;
    if (g.kind === 'measure') { measurements++; continue; }
    if (g.kind === 'reset') continue;
    ops++;
    const qs = [...op.qubits, ...(op.controls || [])];
    maxGateQubits = Math.max(maxGateQubits, qs.length);
    // sparse support: a gate can multiply the number of non-zero amplitudes by at most the largest column count of its target matrix
    const { targets, u } = resolveOp(op);
    const d = 1 << targets.length;
    let branching = 1;
    for (let col = 0; col < d; col++) {
      let nz = 0;
      for (let row = 0; row < d; row++) if (Math.abs(u[2 * (row * d + col)]) > 1e-14 || Math.abs(u[2 * (row * d + col) + 1]) > 1e-14) nz++;
      branching = Math.max(branching, nz);
    }
    sparseBits += Math.log2(branching);
    if (qs.length < 2) continue;
    if (qs.length === 2) twoQ++; else multiQ++;
    const lo = Math.min(...qs), hi = Math.max(...qs), span = hi - lo;
    maxSpan = Math.max(maxSpan, span);
    if (span === qs.length - 1) adjacent++;
    if (span <= Math.max(2, qs.length)) short++;
    for (let i = 0; i < qs.length; i++) for (let j = i + 1; j < qs.length; j++) {
      const key = Math.min(qs[i], qs[j]) + ',' + Math.max(qs[i], qs[j]);
      edges.set(key, (edges.get(key) || 0) + 1);
    }
    for (let cut = lo; cut < hi; cut++) {
      const left = qs.filter(q => q <= cut).length;
      cuts[cut] += cutBits(op, g, left, qs.length - left);
    }
  }
  const cutBoundsLog2 = Array.from(cuts, (bits, cut) => Math.min(bits, cut + 1, n - 1 - cut));
  const interactions = [...edges].map(([key, count]) => { const [a, b] = key.split(',').map(Number); return { a, b, count }; });
  const degree = new Map();
  for (const e of interactions) { degree.set(e.a, (degree.get(e.a) || 0) + 1); degree.set(e.b, (degree.get(e.b) || 0) + 1); }
  const entangling = twoQ + multiQ;
  const check = stabilizer.canSimulate(c);
  return {
    qubits: n, clbits: c.clbits, operations: ops, twoQubitGates: twoQ, multiQubitGates: multiQ, measurements,
    dynamic: statevector.isDynamic(c),
    clifford: check.ok, cliffordReason: check.reason, firstNonClifford: check.firstNonClifford, stabilizerSampling: check.sampling,
    maxSpan, interactions, maxDegree: Math.max(0, ...degree.values()),
    nearestNeighbourFraction: entangling ? adjacent / entangling : 1,
    oneDimensional: entangling ? short / entangling >= 0.9 : true,
    bondBoundLog2: Math.max(0, ...cutBoundsLog2), cutBoundsLog2,
    sparseBoundLog2: Math.min(n, sparseBits), maxGateQubits,
  };
}

const pow2 = (x) => Math.pow(2, x);

/**
 * Choose a backend for a circuit.
 *
 * @param {Circuit|object} circuit
 * @param {{ noise?: object|string|null, shots?: number, memoryLimitBytes?: number, want?: 'counts'|'state'|'expectation',
 *           params?: object, maxBond?: number, maxAmplitudes?: number, backend?: string }} [opts]
 *   `backend` forces a specific backend (the plan still reports whether that is feasible).
 * @returns {{
 *   backend: string|null,       // null when nothing can run it
 *   reason: string, exact: boolean, memoryBytes: number, estTimeMs: number, forced: boolean,
 *   alternatives: { backend: string, feasible: boolean, exact: boolean, reason: string, memoryBytes: number, estTimeMs: number }[],
 *   warnings: string[], analysis: object
 * }}
 */
export function plan(circuit, opts = {}) {
  const a = analyze(circuit, opts.params);
  const model = normalizeNoiseModel(opts.noise);
  const noisy = !model.ideal;
  const shots = opts.shots ?? 1024;
  const limit = opts.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT;
  const want = opts.want || 'counts';
  const maxBond = opts.maxBond ?? mps.DEFAULT_MAX_BOND;
  const maxAmplitudes = opts.maxAmplitudes ?? sparse.DEFAULT_MAX_AMPLITUDES;
  const n = a.qubits, gates = Math.max(1, a.operations), entangling = a.twoQubitGates + a.multiQubitGates;
  const perShot = a.dynamic ? Math.max(1, shots) : 1;
  const fmt = statevector.fmtBytes;
  const warnings = [];
  const options = {};
  const option = (backend, feasible, exact, reason, memoryBytes, estTimeMs) => { options[backend] = { backend, feasible, exact, reason, memoryBytes, estTimeMs: Math.max(1, Math.round(estTimeMs)) }; };

  // statevector
  {
    const mem = 16 * pow2(n), time = gates * pow2(n) * 6e-6 * perShot;
    if (noisy) option('statevector', false, true, 'Cannot model noise; it would silently return the ideal result.', mem, time);
    else if (n > statevector.MAX_QUBITS) option('statevector', false, true, `${n} qubits need ${fmt(mem)} of amplitudes; the hard limit is ${statevector.MAX_QUBITS} qubits.`, mem, time);
    else if (mem > limit) option('statevector', false, true, `Needs ${fmt(mem)}, above the memory limit of ${fmt(limit)}.`, mem, time);
    else option('statevector', true, true, `Exact dense simulation, ${fmt(mem)}.`, mem, time);
  }
  // density
  {
    const mem = 16 * pow2(2 * n), time = gates * pow2(2 * n) * (noisy ? 1e-4 : 4e-5);
    if (n > density.MAX_DENSITY_QUBITS) option('density', false, true, `ρ for ${n} qubits needs ${fmt(mem)}; the hard limit is ${density.MAX_DENSITY_QUBITS} qubits.`, mem, time);
    else if (mem > limit) option('density', false, true, `Needs ${fmt(mem)}, above the memory limit of ${fmt(limit)}.`, mem, time);
    else option('density', true, true, `Exact density matrix${noisy ? ' with noise' : ''}, ${fmt(mem)}${a.dynamic ? ' per classical branch' : ''}.`, mem, time);
  }
  // trajectory
  {
    const mem = 16 * pow2(n), time = gates * pow2(n) * 1.2e-5 * Math.max(1, shots);
    if (n > statevector.MAX_QUBITS || mem > limit) option('trajectory', false, false, `Needs a dense state vector of ${fmt(mem)} (limit ${statevector.MAX_QUBITS} qubits / ${fmt(limit)}).`, mem, time);
    else if (want !== 'counts') option('trajectory', false, false, 'Returns sampled counts only, not a state or exact expectation values.', mem, time);
    else if (n > TRAJECTORY_MAX_QUBITS) option('trajectory', false, false, `Possible in principle but impractically slow above ${TRAJECTORY_MAX_QUBITS} qubits (every shot evolves ${fmt(mem)}).`, mem, time);
    else option('trajectory', true, false, `Monte-Carlo sampling of the noisy circuit: unbiased, statistical error ~1/√shots (worst case one ${fmt(mem)} evolution per shot).`, mem, time);
  }
  // stabilizer
  {
    const mem = (2 * n + 1) * (2 * Math.ceil(n / 32) + 2) * 4;
    const time = (gates * 2 * n * 8e-6 + a.measurements * n * Math.ceil(n / 32) * 2e-5) * (a.stabilizerSampling === 'per-shot' ? Math.max(1, shots) : 1);
    if (noisy) option('stabilizer', false, true, 'Cannot model noise; it would silently return the ideal result.', mem, time);
    else if (!a.clifford) option('stabilizer', false, true, a.cliffordReason, mem, time);
    else option('stabilizer', true, true, `Clifford circuit: exact tableau simulation in polynomial time${want !== 'counts' ? ' (gives counts and stabilizer generators, not amplitudes)' : ''}.`, mem, time);
  }
  // mps
  const bond = Math.min(maxBond, pow2(a.bondBoundLog2));
  const mpsExact = pow2(a.bondBoundLog2) <= maxBond;
  {
    const mem = 32 * n * bond * bond;
    const swapFactor = 1 + 2 * Math.max(0, a.maxSpan - 1) * (1 - a.nearestNeighbourFraction);
    const time = (entangling * swapFactor * Math.pow(2 * bond, 3) * 8e-5 + (a.measurements ? Math.max(1, shots) * n * bond * bond * 2e-5 : 0)) * perShot + 1;
    if (noisy) option('mps', false, false, 'Cannot model noise; it would silently return the ideal result.', mem, time);
    else if (a.maxGateQubits > mps.MAX_GATE_QUBITS) option('mps', false, false, `Contains a gate on ${a.maxGateQubits} qubits; this backend handles at most ${mps.MAX_GATE_QUBITS} per gate (decompose first).`, mem, time);
    else if (mpsExact) option('mps', true, true, `The entanglement across every cut is bounded by bond dimension ${pow2(a.bondBoundLog2)} ≤ maxBond ${maxBond}: exact up to the cutoff.`, mem, time);
    else option('mps', a.oneDimensional, false, a.oneDimensional
      ? `Approximate: the bond dimension could need up to 2^${a.bondBoundLog2} but is capped at ${maxBond}. The discarded weight is reported as truncationError; check it.`
      : `Approximate and unsuitable here: gates couple distant qubits and the bond dimension could need up to 2^${a.bondBoundLog2} (cap ${maxBond}), so heavy truncation is likely.`, mem, time);
  }
  // sparse
  {
    const support = pow2(Math.min(a.sparseBoundLog2, 60));
    const mem = Math.min(support, maxAmplitudes) * 80, time = gates * Math.min(support, maxAmplitudes) * 1.5e-3 * perShot + 1;
    if (noisy) option('sparse', false, true, 'Cannot model noise; it would silently return the ideal result.', mem, time);
    else if (support <= maxAmplitudes) option('sparse', true, true, `At most ${support} non-zero amplitudes can arise: exact sparse simulation.`, mem, time);
    else option('sparse', false, true, `Up to 2^${Math.round(a.sparseBoundLog2)} non-zero amplitudes may arise (limit ${maxAmplitudes}); it may still succeed if interference keeps the state sparse, and stops with an error otherwise.`, mem, time);
  }

  let choice = null, reason = '';
  if (opts.backend && opts.backend !== 'auto') {
    if (!options[opts.backend]) throw new PlanError(`Unknown backend "${opts.backend}" (known: ${BACKENDS.map(b => b.id).join(', ')})`, null);
    choice = opts.backend;
    reason = `Backend forced by the caller. ${options[choice].reason}`;
    if (!options[choice].feasible) warnings.push(`The requested backend "${choice}" is not expected to work for this circuit: ${options[choice].reason}`);
  } else if (noisy) {
    if (options.density.feasible) { choice = 'density'; reason = `Noise model "${model.name}" on ${n} qubits: the density matrix is exact and fits (${fmt(options.density.memoryBytes)}).`; }
    else if (options.trajectory.feasible) {
      choice = 'trajectory';
      reason = `Noise model "${model.name}" on ${n} qubits: too large for an exact density matrix (${options.density.reason}), so the noise is sampled with Monte-Carlo trajectories.`;
      warnings.push('Trajectory results are statistical estimates (error ~1/√shots), not exact probabilities.');
    } else {
      reason = `No backend can simulate noise on ${n} qubits${want !== 'counts' ? ` and return a ${want}` : ''}: the density matrix stops at ${density.MAX_DENSITY_QUBITS} qubits and trajectories at about ${TRAJECTORY_MAX_QUBITS}. Reduce the circuit, or run it without noise.`;
    }
  } else {
    const denseOk = options.statevector.feasible;
    if (a.clifford && (want === 'counts' || !denseOk)) { choice = 'stabilizer'; reason = options.stabilizer.reason; }
    else if (denseOk) { choice = 'statevector'; reason = `${n} qubits fit in a dense state vector (${fmt(options.statevector.memoryBytes)}): exact.`; }
    else if (options.mps.feasible && options.mps.exact) { choice = 'mps'; reason = options.mps.reason; }
    else if (options.sparse.feasible) { choice = 'sparse'; reason = options.sparse.reason; }
    else if (options.mps.feasible) {
      choice = 'mps'; reason = options.mps.reason;
      warnings.push('MPS will truncate: the result is an approximation. Inspect truncationError and repeat with a larger maxBond to check convergence.');
    } else {
      reason = `No available method can simulate this ${n}-qubit circuit. It is too wide for a dense state vector (${fmt(16 * pow2(n))}), it is not Clifford (${a.firstNonClifford ? `first non-Clifford operation: ${a.firstNonClifford.gate} at op ${a.firstNonClifford.index}` : a.cliffordReason}), its entanglement is not bounded enough for a matrix product state (bond dimension up to 2^${a.bondBoundLog2}), and its state is not provably sparse (up to 2^${Math.round(a.sparseBoundLog2)} amplitudes). General circuits of this size are beyond classical simulation.`;
    }
  }
  if (noisy && model.illustrative) warnings.push(`Noise preset "${model.name}" is a generic illustration, not calibration data of a real device.`);
  if (choice === 'stabilizer' && want !== 'counts') warnings.push('The stabilizer backend returns counts and stabilizer generators, not amplitudes or general expectation values.');
  if (a.dynamic && choice && choice !== 'stabilizer' && choice !== 'density' && shots > 1) warnings.push('Dynamic circuit (mid-circuit measurement, reset or feed-forward): the state is re-simulated for every shot.');
  if (a.dynamic && choice === 'stabilizer' && a.stabilizerSampling === 'per-shot') warnings.push('Classical control beyond single-bit Pauli corrections: the tableau is re-run for every shot.');
  const chosen = choice ? options[choice] : null;
  return {
    backend: choice, reason, exact: chosen ? chosen.exact : false, memoryBytes: chosen ? chosen.memoryBytes : 0, estTimeMs: chosen ? chosen.estTimeMs : 0,
    forced: !!(opts.backend && opts.backend !== 'auto'),
    alternatives: BACKENDS.map(b => options[b.id]).filter(o => o.backend !== choice),
    warnings, analysis: a,
  };
}

const RUNNERS = {
  statevector: (c, o) => statevector.run(c, { shots: o.shots, seed: o.seed, params: o.params }),
  density: (c, o) => density.run(c, { shots: o.shots, seed: o.seed, params: o.params, noise: o.noise, maxBranches: o.maxBranches, memoryLimitBytes: o.memoryLimitBytes }),
  trajectory: (c, o) => trajectory.runTrajectories(c, { shots: o.shots, seed: o.seed, params: o.params, noise: o.noise }),
  stabilizer: (c, o) => stabilizer.run(c, { shots: o.shots, seed: o.seed, params: o.params }),
  mps: (c, o) => mps.run(c, { shots: o.shots, seed: o.seed, params: o.params, maxBond: o.maxBond, cutoff: o.cutoff }),
  sparse: (c, o) => sparse.run(c, { shots: o.shots, seed: o.seed, params: o.params, maxAmplitudes: o.maxAmplitudes }),
};

/**
 * Plan, then run on the chosen backend. The returned result is the backend's
 * own result object with the plan attached as `result.plan`.
 *
 * @param {Circuit|object} circuit
 * @param {object} [opts] everything `plan` accepts, plus seed, cutoff, maxBranches
 * @returns {object} backend result + { plan }
 * @throws {PlanError} when no backend can run the circuit (`error.plan` holds the explanation);
 *   a forced backend that cannot run the circuit throws that backend's own error.
 */
export function runAuto(circuit, opts = {}) {
  const p = plan(circuit, opts);
  if (!p.backend) throw new PlanError(p.reason, p);
  if (!p.forced && !normalizeNoiseModel(opts.noise).ideal && p.backend !== 'density' && p.backend !== 'trajectory') {
    throw new PlanError('Internal planner error: a noisy circuit was routed to a noiseless backend.', p);
  }
  if (p.forced && !normalizeNoiseModel(opts.noise).ideal && p.backend !== 'density' && p.backend !== 'trajectory') {
    throw new PlanError(`Backend "${p.backend}" cannot model noise; refusing to return an ideal result for a noisy request. Use "density" or "trajectory", or remove the noise model.`, p);
  }
  const result = RUNNERS[p.backend](circuit, opts);
  result.plan = p;
  return result;
}
