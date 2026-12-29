/**
 * src/core/resource.js — fault-tolerant resource estimator: logical counts → physical qubits and runtime.
 *
 * The model follows the structure of the Azure Quantum Resource Estimator (Beverland et al.,
 * "Assessing requirements to scale to practical quantum advantage", arXiv:2211.07629) with
 * Litinski's data-block layouts ("A Game of Surface Codes", arXiv:1808.02892) and 15-to-1
 * magic-state distillation (Bravyi–Kitaev). It is an ESTIMATE UNDER A STATED MODEL: every number in
 * the output is produced by a formula listed in `formulas`, with the constants listed in
 * `assumptions`. The preset constants are this module's own transcription of those published
 * models; all of them can be overridden through the inputs.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit, isCliffordOp } from './circuit.js';
import { gateDef } from './gates.js';
import { zyz } from './linalg.js';

export class ResourceError extends Error {}

/**
 * Physical qubit presets (times in seconds). `cliffordErrorRate` is the physical error rate p used in
 * the QEC formula; `tStateErrorRate` is the error of a raw (undistilled) T state.
 */
export const QUBIT_MODELS = {
  gate_ns_e3: { id: 'gate_ns_e3', name: 'Superconducting-like, 10⁻³', instructionSet: 'gate', oneQubitGateTime: 50e-9, twoQubitGateTime: 50e-9, measurementTime: 100e-9, cliffordErrorRate: 1e-3, tStateErrorRate: 1e-3 },
  gate_ns_e4: { id: 'gate_ns_e4', name: 'Superconducting-like, 10⁻⁴', instructionSet: 'gate', oneQubitGateTime: 50e-9, twoQubitGateTime: 50e-9, measurementTime: 100e-9, cliffordErrorRate: 1e-4, tStateErrorRate: 1e-4 },
  gate_us_e3: { id: 'gate_us_e3', name: 'Trapped-ion-like, 10⁻³', instructionSet: 'gate', oneQubitGateTime: 100e-6, twoQubitGateTime: 100e-6, measurementTime: 100e-6, cliffordErrorRate: 1e-3, tStateErrorRate: 1e-6 },
  gate_us_e4: { id: 'gate_us_e4', name: 'Trapped-ion-like, 10⁻⁴', instructionSet: 'gate', oneQubitGateTime: 100e-6, twoQubitGateTime: 100e-6, measurementTime: 100e-6, cliffordErrorRate: 1e-4, tStateErrorRate: 1e-6 },
  maj_ns_e4: { id: 'maj_ns_e4', name: 'Majorana-like, 10⁻⁴', instructionSet: 'majorana', oneQubitGateTime: 100e-9, twoQubitGateTime: 100e-9, measurementTime: 100e-9, cliffordErrorRate: 1e-4, tStateErrorRate: 0.05 },
  maj_ns_e6: { id: 'maj_ns_e6', name: 'Majorana-like, 10⁻⁶', instructionSet: 'majorana', oneQubitGateTime: 100e-9, twoQubitGateTime: 100e-9, measurementTime: 100e-9, cliffordErrorRate: 1e-6, tStateErrorRate: 0.01 },
};

/**
 * QEC scheme presets. Logical error per logical qubit per logical cycle: P(d) = a·(p/p*)^((d+1)/2).
 * `cycleTime(model, d)` is the duration of one logical cycle (d syndrome rounds); `physicalPerLogical(d)` the patch size.
 */
export const QEC_SCHEMES = {
  surface_code: {
    id: 'surface_code', name: 'Surface code (gate-based)', instructionSet: 'gate', crossingPrefactor: 0.03, threshold: 0.01,
    cycleTime: (m, d) => (4 * m.twoQubitGateTime + 2 * m.measurementTime) * d, cycleTimeFormula: '(4·t_2q + 2·t_meas)·d',
    physicalPerLogical: (d) => 2 * d * d, physicalPerLogicalFormula: '2·d²',
  },
  surface_code_majorana: {
    id: 'surface_code_majorana', name: 'Surface code (measurement-based, Majorana)', instructionSet: 'majorana', crossingPrefactor: 0.08, threshold: 0.0015,
    cycleTime: (m, d) => 20 * m.measurementTime * d, cycleTimeFormula: '20·t_meas·d',
    physicalPerLogical: (d) => 2 * d * d, physicalPerLogicalFormula: '2·d²',
  },
  floquet_code: {
    id: 'floquet_code', name: 'Hastings–Haah Floquet code (Majorana)', instructionSet: 'majorana', crossingPrefactor: 0.07, threshold: 0.01,
    cycleTime: (m, d) => 3 * m.measurementTime * d, cycleTimeFormula: '3·t_meas·d',
    physicalPerLogical: (d) => 4 * d * d + 8 * (d - 1), physicalPerLogicalFormula: '4·d² + 8·(d − 1)',
  },
  qldpc_bb: {
    id: 'qldpc_bb', name: 'qLDPC Bivariate Bicycle (IBM Gross [[144,12,12]] family)', instructionSet: 'gate', crossingPrefactor: 0.025, threshold: 0.0085,
    cycleTime: (m, d) => (7 * m.twoQubitGateTime + 2 * m.measurementTime) * d, cycleTimeFormula: '(7·t_2q + 2·t_meas)·d',
    physicalPerLogical: (d) => Math.max(12, Math.round(0.22 * 2 * d * d)), physicalPerLogicalFormula: '≈ 0.22 · 2·d² (10× overhead reduction vs surface code)',
  },
  cat_qubit: {
    id: 'cat_qubit', name: 'Biased-Noise Cat Qubit Repetition-Surface', instructionSet: 'gate', crossingPrefactor: 0.04, threshold: 0.025,
    cycleTime: (m, d) => (4 * m.twoQubitGateTime + 2 * m.measurementTime) * d, cycleTimeFormula: '(4·t_2q + 2·t_meas)·d',
    physicalPerLogical: (d) => Math.max(10, Math.round(0.6 * d * d)), physicalPerLogicalFormula: '≈ 0.6·d² (exponential bit-flip suppression)',
  },
};

/** Data-block layouts for lattice surgery (Litinski): logical patches for Q algorithm qubits and logical cycles per consumed T state / logical step. */
export const LAYOUTS = {
  fast: { id: 'fast', name: 'Fast block', patches: (q) => 2 * q + Math.ceil(Math.sqrt(8 * q)) + 1, patchesFormula: '2·Q + ⌈√(8·Q)⌉ + 1', cyclesPerStep: 1 },
  intermediate: { id: 'intermediate', name: 'Intermediate block', patches: (q) => 2 * q + 4, patchesFormula: '2·Q + 4', cyclesPerStep: 5 },
  compact: { id: 'compact', name: 'Compact block', patches: (q) => Math.ceil(1.5 * q) + 3, patchesFormula: '⌈1.5·Q⌉ + 3', cyclesPerStep: 9 },
};

/** Default distillation unit: 15-to-1 on surface-code patches (space-efficient layout). */
export const DEFAULT_FACTORY_UNIT = { name: '15-to-1 (space-efficient)', inputs: 15, outputs: 1, logicalQubits: 20, cycles: 13, outputErrorCubic: 35, outputErrorClifford: 7.1, failureInput: 15, failureClifford: 356 };

const MAX_DISTANCE = 99;
const MAX_FACTORY_LEVELS = 3;

function logicalErrorRate(scheme, p, d) { return scheme.crossingPrefactor * Math.pow(p / scheme.threshold, (d + 1) / 2); }

/** Smallest odd distance whose logical error per cycle is ≤ target. */
function distanceFor(scheme, p, target) {
  if (!(p < scheme.threshold)) throw new ResourceError(`Physical error rate ${p} is not below the ${scheme.name} threshold ${scheme.threshold}: no code distance reaches the target. Choose a better qubit model.`);
  for (let d = 1; d <= MAX_DISTANCE; d += 2) if (logicalErrorRate(scheme, p, d) <= target) return d;
  throw new ResourceError(`Target logical error ${target.toExponential(2)} per cycle needs a code distance above ${MAX_DISTANCE} at p = ${p}. Relax the error budget or choose a better qubit model.`);
}

/**
 * T-count of one synthesised rotation at accuracy ε.
 *   'mixed-fallback' (default): ⌈0.53·log2(1/ε) + 5.3⌉  (Kliuchnikov et al. 2022, the formula used by the Azure estimator)
 *   'ross-selinger':            ⌈3·log2(1/ε)⌉           (Ross–Selinger gridsynth, leading term)
 */
export function tCountPerRotation(epsilon, method = 'mixed-fallback') {
  if (!(epsilon > 0) || !(epsilon < 1)) throw new ResourceError(`Rotation synthesis error must be in (0, 1), got ${epsilon}`);
  const l = Math.log2(1 / epsilon);
  if (method === 'mixed-fallback') return Math.ceil(0.53 * l + 5.3);
  if (method === 'ross-selinger') return Math.ceil(3 * l);
  throw new ResourceError(`Unknown synthesis method "${method}" (mixed-fallback, ross-selinger).`);
}

/**
 * Cheapest (space-time volume) multi-level 15-to-1 factory reaching `target` output error.
 * Level ℓ runs n_ℓ units at code distance d_ℓ; p_ℓ = c₃·p_{ℓ−1}³ + c₁·P(d_ℓ), failure f_ℓ = 15·p_{ℓ−1} + 356·P(d_ℓ),
 * n_L = ⌈1/(1−f_L)⌉, n_ℓ = ⌈15·n_{ℓ+1}/(1−f_ℓ)⌉. Levels run one after another on the same qubits.
 * Returns null when no factory with ≤ 3 levels reaches the target.
 */
function designFactory(model, scheme, unit, target) {
  const p = model.cliffordErrorRate;
  let best = null;
  const distances = [];
  for (let d = 3; d <= MAX_DISTANCE; d += 2) distances.push(d);
  const evaluate = (ds) => {
    let input = model.tStateErrorRate;
    const levels = [];
    for (const d of ds) {
      const clifford = logicalErrorRate(scheme, p, d);
      const output = unit.outputErrorCubic * input ** 3 + unit.outputErrorClifford * clifford;
      const failure = unit.failureInput * input + unit.failureClifford * clifford;
      if (!(failure < 0.5) || !(output < input)) return null;
      levels.push({ distance: d, inputError: input, cliffordError: clifford, outputError: output, failureProbability: failure });
      input = output;
    }
    if (input > target) return null;
    let next = 0;
    for (let i = levels.length - 1; i >= 0; i--) {
      const l = levels[i];
      l.units = Math.ceil((i === levels.length - 1 ? 1 : unit.inputs * next / unit.outputs) / (1 - l.failureProbability));
      l.physicalQubits = l.units * unit.logicalQubits * scheme.physicalPerLogical(l.distance);
      l.duration = unit.cycles * scheme.cycleTime(model, l.distance);
      next = l.units;
    }
    const qubits = Math.max(...levels.map(l => l.physicalQubits)), duration = levels.reduce((s, l) => s + l.duration, 0);
    return { levels, physicalQubits: qubits, duration, outputError: input, volume: qubits * duration };
  };
  const search = (prefix) => {
    if (prefix.length) {
      const f = evaluate(prefix);
      if (f && (!best || f.volume < best.volume)) best = f;
    }
    if (prefix.length === MAX_FACTORY_LEVELS) return;
    for (const d of distances) {
      if (prefix.length && d < prefix[prefix.length - 1]) continue;
      // a level whose Clifford noise alone misses the target can never be the last one; prune far-too-large prefixes
      if (best && unit.logicalQubits * scheme.physicalPerLogical(d) * unit.cycles * scheme.cycleTime(model, d) > best.volume) break;
      search([...prefix, d]);
    }
  };
  search([]);
  return best;
}

/** Human-readable duration. */
export function formatDuration(seconds) {
  if (!(seconds >= 0)) return String(seconds);
  const units = [[31557600, 'years'], [86400, 'days'], [3600, 'hours'], [60, 'min'], [1, 's'], [1e-3, 'ms'], [1e-6, 'µs'], [1e-9, 'ns']];
  for (const [size, name] of units) if (seconds >= size) return `${Number((seconds / size).toPrecision(3))} ${name}`;
  return `${seconds} s`;
}

function resolvePreset(value, table, what) {
  if (value && typeof value === 'object') return value;
  const v = table[value];
  if (!v) throw new ResourceError(`Unknown ${what} "${value}". Available: ${Object.keys(table).join(', ')}.`);
  return v;
}

/**
 * Estimate physical resources for a fault-tolerant computation.
 *
 * @param {{
 *   logicalQubits:number, tCount?:number, toffoliCount?:number (CCZ / CCX), rotationCount?:number, rotationDepth?:number,
 *   measurementCount?:number, depth?:number (logical time steps; overrides the count-based formula),
 *   errorBudget?:number | {logical:number, tStates:number, rotations:number}   (default 1e-3),
 *   rotationSynthesisError?:number (overrides the rotations share of the budget), synthesis?:'mixed-fallback'|'ross-selinger',
 *   qubitModel?:string|object (default 'gate_ns_e3'; object fields override a preset named by .id or stand alone),
 *   qecScheme?:string|object (default: surface_code for gate models, floquet_code for Majorana models),
 *   layout?:'fast'|'intermediate'|'compact', factoryUnit?:object, maxFactories?:number, frontier?:boolean
 * }} input
 * @returns {{
 *   label:string, codeDistance:number, physicalQubits:number, physicalQubitsAlgorithm:number, physicalQubitsFactories:number,
 *   runtime:number (seconds), runtimeText:string, logicalErrorPerCycle:number, requiredLogicalErrorPerCycle:number,
 *   logicalCycleTime:number, logicalQubitsLayout:number, logicalDepth:number, logicalCycles:number, tStates:number, tPerRotation:number,
 *   rqops:number, errorBudget:{total,logical,tStates,rotations}, achievedError:{logical,tStates,rotations,total},
 *   factories:{count:number, levels:Array<{distance,units,physicalQubits,duration,inputError,cliffordError,outputError,failureProbability}>,
 *              qubits:number, duration:number, outputError:number|null, requiredOutputError:number|null, runsPerFactory:number, note:string},
 *   breakdown:Array<{item:string, value:number|string, unit:string, formula:string}>,
 *   assumptions:string[], formulas:string[], notes:string[], inputs:object, qubitModel:object, qecScheme:{id,name,crossingPrefactor,threshold},
 *   frontier?:Array<{factories:number, physicalQubits:number, runtime:number, codeDistance:number}>
 * }}
 */
export function estimate(input) {
  const result = estimateOnce(input, input.maxFactories ?? Infinity);
  if (input.frontier) {
    const top = result.factories.count;
    const candidates = new Set([top]);
    if (top <= 48) for (let f = 1; f < top; f++) candidates.add(f);
    else for (let f = 1; f < top; f = Math.max(f + 1, Math.round(f * 1.25))) candidates.add(f);
    const points = [...candidates].sort((a, b) => b - a).map((f) => {
      const r = f === top ? result : estimateOnce(input, f);
      return { factories: r.factories.count, physicalQubits: r.physicalQubits, runtime: r.runtime, codeDistance: r.codeDistance };
    });
    // keep the Pareto-optimal points (fewer qubits or less time than every other point)
    result.frontier = points.filter((a, i) => !points.some((b, j) => j !== i && b.physicalQubits <= a.physicalQubits && b.runtime <= a.runtime && (b.physicalQubits < a.physicalQubits || b.runtime < a.runtime)))
      .filter((a, i, arr) => arr.findIndex(b => b.physicalQubits === a.physicalQubits && b.runtime === a.runtime) === i)
      .sort((a, b) => a.runtime - b.runtime);
  }
  return result;
}

function estimateOnce(input, maxFactories) {
  const count = (v, name) => { const x = v ?? 0; if (typeof x !== 'number' || !(x >= 0) || !Number.isFinite(x)) throw new ResourceError(`${name} must be a non-negative number, got ${v}`); return Math.ceil(x); };
  const Q = count(input.logicalQubits, 'logicalQubits');
  if (Q < 1) throw new ResourceError('logicalQubits must be at least 1.');
  const MT = count(input.tCount, 'tCount'), MTof = count(input.toffoliCount ?? input.cczCount, 'toffoliCount');
  const MR = count(input.rotationCount, 'rotationCount'), Mmeas = count(input.measurementCount, 'measurementCount');
  const DR = input.rotationDepth === undefined ? MR : Math.min(MR, count(input.rotationDepth, 'rotationDepth'));
  if (!(maxFactories >= 1)) throw new ResourceError(`maxFactories must be at least 1, got ${maxFactories}`);

  let presetModel = typeof input.qubitModel === 'object' && input.qubitModel ? (QUBIT_MODELS[input.qubitModel.id] || {}) : null;
  const model = presetModel ? { ...presetModel, ...input.qubitModel } : resolvePreset(input.qubitModel || 'gate_ns_e3', QUBIT_MODELS, 'qubit model');
  for (const f of ['twoQubitGateTime', 'measurementTime', 'cliffordErrorRate', 'tStateErrorRate']) if (typeof model[f] !== 'number' || !(model[f] > 0)) throw new ResourceError(`qubitModel.${f} must be a positive number.`);
  const set = model.instructionSet || 'gate';
  const scheme = resolvePreset(input.qecScheme || (set === 'majorana' ? 'floquet_code' : 'surface_code'), QEC_SCHEMES, 'QEC scheme');
  if (scheme.instructionSet && scheme.instructionSet !== set) throw new ResourceError(`QEC scheme "${scheme.id}" needs a ${scheme.instructionSet} qubit model, but "${model.id || 'custom'}" is ${set}.`);
  const layout = resolvePreset(input.layout || 'fast', LAYOUTS, 'layout');
  const unit = { ...DEFAULT_FACTORY_UNIT, ...(input.factoryUnit || {}) };
  const synthesis = input.synthesis || 'mixed-fallback';

  // error budget
  const needsT = MT + MTof + MR > 0;
  let budget;
  if (input.errorBudget && typeof input.errorBudget === 'object') budget = { logical: input.errorBudget.logical, tStates: input.errorBudget.tStates ?? 0, rotations: input.errorBudget.rotations ?? 0 };
  else {
    const total = input.errorBudget ?? 1e-3;
    if (typeof total !== 'number' || !(total > 0) || !(total < 1)) throw new ResourceError(`errorBudget must be in (0, 1), got ${total}`);
    budget = !needsT ? { logical: total, tStates: 0, rotations: 0 } : MR > 0 ? { logical: total / 3, tStates: total / 3, rotations: total / 3 } : { logical: total / 2, tStates: total / 2, rotations: 0 };
  }
  if (input.rotationSynthesisError !== undefined) budget.rotations = input.rotationSynthesisError;
  if (!(budget.logical > 0)) throw new ResourceError('The logical part of the error budget must be positive.');
  if (needsT && !(budget.tStates > 0)) throw new ResourceError('The circuit uses T states, so the T-state part of the error budget must be positive.');
  if (MR > 0 && !(budget.rotations > 0)) throw new ResourceError('The circuit has rotations, so the rotation-synthesis part of the error budget must be positive.');
  budget.total = budget.logical + budget.tStates + budget.rotations;

  // logical counts
  const tPerRotation = MR > 0 ? tCountPerRotation(budget.rotations / MR, synthesis) : 0;
  const tStates = MT + 4 * MTof + tPerRotation * MR;
  const QL = layout.patches(Q);
  const formulaDepth = Mmeas + MR + MT + 3 * MTof + tPerRotation * DR;
  const depth = Math.max(1, input.depth !== undefined ? count(input.depth, 'depth') : formulaDepth);
  const baseCycles = depth * layout.cyclesPerStep;
  const p = model.cliffordErrorRate;
  const notes = [];
  distanceFor(scheme, p, 1);                         // fails early, with a clear message, when p is not below threshold

  // T factory
  let factory = null, requiredT = null, factoryNote = 'The computation uses no T states: no factories.';
  if (tStates > 0) {
    requiredT = budget.tStates / tStates;
    if (model.tStateErrorRate <= requiredT) factoryNote = `Raw T states (error ${model.tStateErrorRate}) already meet the required ${requiredT.toExponential(2)}: no distillation.`;
    else {
      factory = designFactory(model, scheme, unit, requiredT);
      if (!factory) throw new ResourceError(`No ${unit.name} pipeline with up to ${MAX_FACTORY_LEVELS} levels reaches a T-state error of ${requiredT.toExponential(2)} from a raw error of ${model.tStateErrorRate} at p = ${p}. Relax the error budget or choose a better qubit model.`);
      factoryNote = `${factory.levels.length}-level ${unit.name} factory, chosen to minimise qubits × time among distances d₁ ≤ d₂ ≤ d₃.`;
    }
  }

  // code distance, runtime and factory count (iterate: fewer factories → longer runtime → maybe larger distance)
  let cycles = baseCycles, d = 0, tau = 0, runtime = 0, factoryCount = 0, runs = 0, required = 0;
  for (let iteration = 0; ; iteration++) {
    if (iteration > 50) throw new ResourceError('internal: distance / runtime iteration did not settle');
    required = budget.logical / (QL * cycles);
    d = distanceFor(scheme, p, required);
    tau = scheme.cycleTime(model, d);
    runtime = cycles * tau;
    if (!factory) break;
    runs = Math.floor(runtime / factory.duration);
    factoryCount = runs >= 1 ? Math.min(maxFactories, Math.ceil(tStates / runs)) : Math.min(maxFactories, tStates);
    const neededRuns = Math.ceil(tStates / factoryCount);
    const neededCycles = Math.ceil((neededRuns * factory.duration) / tau);
    if (neededCycles <= cycles) { runs = neededRuns; break; }
    cycles = neededCycles;
  }
  if (cycles > baseCycles) notes.push(`T-state production is the bottleneck: the algorithm is stretched from ${baseCycles} to ${cycles} logical cycles so that ${factoryCount} factor${factoryCount === 1 ? 'y' : 'ies'} can deliver ${tStates} T states.`);
  const achievedCycleError = logicalErrorRate(scheme, p, d);
  const perPatch = scheme.physicalPerLogical(d);
  const qubitsAlgorithm = QL * perPatch;
  const qubitsFactories = factory ? factoryCount * factory.physicalQubits : 0;
  const physicalQubits = qubitsAlgorithm + qubitsFactories;
  const achieved = { logical: achievedCycleError * QL * cycles, tStates: factory ? tStates * factory.outputError : tStates * (tStates ? model.tStateErrorRate : 0), rotations: budget.rotations };
  achieved.total = achieved.logical + achieved.tStates + achieved.rotations;

  const assumptions = [
    'This is an estimate under the stated model, not a guarantee for any hardware.',
    `Qubit model "${model.name || model.id || 'custom'}": two-qubit gate ${formatDuration(model.twoQubitGateTime)}, measurement ${formatDuration(model.measurementTime)}, physical (Clifford) error rate p = ${p}, raw T-state error ${model.tStateErrorRate}.`,
    `QEC scheme "${scheme.name}": logical error per logical qubit per logical cycle P(d) = ${scheme.crossingPrefactor}·(p/${scheme.threshold})^((d+1)/2); ${scheme.physicalPerLogicalFormula} physical qubits per logical patch; one logical cycle (d syndrome rounds) lasts ${scheme.cycleTimeFormula}.`,
    `Layout "${layout.name}" (Litinski, lattice surgery): ${layout.patchesFormula} patches for Q algorithm qubits, ${layout.cyclesPerStep} logical cycle(s) per logical time step.`,
    `Logical time steps: one per measurement, T gate and rotation, three per Toffoli/CCZ, plus the T gates of synthesised rotations along the rotation depth${input.depth !== undefined ? ' (overridden by the supplied depth)' : ''}.`,
    `Each Toffoli/CCZ consumes 4 T states; each arbitrary rotation is synthesised into ${synthesis === 'mixed-fallback' ? '⌈0.53·log2(M_R/ε_syn) + 5.3⌉' : '⌈3·log2(M_R/ε_syn)⌉'} T gates (${synthesis}).`,
    `Error budget ${budget.total.toExponential(3)} split as logical ${budget.logical.toExponential(3)}, T states ${budget.tStates.toExponential(3)}, rotation synthesis ${budget.rotations.toExponential(3)}${input.errorBudget && typeof input.errorBudget === 'object' ? ' (as supplied)' : MR > 0 ? ' (equal thirds)' : needsT ? ' (equal halves; no rotations)' : ' (all logical; no T states)'}.`,
    `Distillation unit "${unit.name}": ${unit.inputs} T states in, ${unit.outputs} out, ${unit.logicalQubits} logical patches for ${unit.cycles} logical cycles at the unit's own code distance (≥ 3); output error ${unit.outputErrorCubic}·p_in³ + ${unit.outputErrorClifford}·P(d), failure probability ${unit.failureInput}·p_in + ${unit.failureClifford}·P(d).`,
    'Factory levels run one after another on the same qubits (factory footprint = largest level); failed units are covered by over-provisioning units in expectation, not by a tail bound.',
    'Not modelled: routing between factories and data block beyond the layout formula, decoder latency, qubit connectivity constraints, Clifford gate time (Cliffords are tracked in the Pauli frame / absorbed into lattice surgery).',
  ];
  const formulas = [
    `Q_layout = ${layout.patchesFormula} = ${QL}`,
    MR > 0 ? `T per rotation = ${synthesis === 'mixed-fallback' ? '⌈0.53·log2(M_R/ε_syn) + 5.3⌉' : '⌈3·log2(M_R/ε_syn)⌉'} = ${tPerRotation}` : 'T per rotation: not needed (no rotations)',
    `T states M = M_T + 4·M_Tof + T_rot·M_R = ${MT} + 4·${MTof} + ${tPerRotation}·${MR} = ${tStates}`,
    `Logical depth C = M_meas + M_R + M_T + 3·M_Tof + T_rot·D_R = ${formulaDepth}${input.depth !== undefined ? ` (overridden: ${depth})` : ''}; logical cycles = C × ${layout.cyclesPerStep}${cycles > baseCycles ? `, stretched to ${cycles}` : ` = ${cycles}`}`,
    `Required P_L = ε_log / (Q_layout · cycles) = ${required.toExponential(3)}`,
    `Code distance = smallest odd d with ${scheme.crossingPrefactor}·(p/${scheme.threshold})^((d+1)/2) ≤ P_L → d = ${d}, P(d) = ${achievedCycleError.toExponential(3)}`,
    `Logical cycle time τ = ${scheme.cycleTimeFormula} = ${formatDuration(tau)}`,
    `Runtime = cycles · τ = ${formatDuration(runtime)}`,
    `Algorithm qubits = Q_layout · (${scheme.physicalPerLogicalFormula}) = ${QL} · ${perPatch} = ${qubitsAlgorithm}`,
    tStates ? `Required T-state error = ε_dis / M = ${requiredT.toExponential(3)}` : 'Required T-state error: not needed',
    factory ? `Factory: p_ℓ = ${unit.outputErrorCubic}·p_{ℓ−1}³ + ${unit.outputErrorClifford}·P(d_ℓ); units n_L = ⌈1/(1−f_L)⌉, n_ℓ = ⌈${unit.inputs}·n_{ℓ+1}/(1−f_ℓ)⌉; qubits = max_ℓ n_ℓ·${unit.logicalQubits}·(${scheme.physicalPerLogicalFormula}); duration = Σ_ℓ ${unit.cycles}·τ(d_ℓ)` : 'Factory: none',
    factory ? `Factories = ⌈M / ⌊runtime / factory duration⌋⌉${Number.isFinite(maxFactories) ? `, capped at ${maxFactories}` : ''} = ${factoryCount}; factory qubits = ${factoryCount} · ${factory.physicalQubits} = ${qubitsFactories}` : 'Factories = 0',
    `Physical qubits = algorithm + factories = ${physicalQubits}`,
    `rQOPS = Q_layout / τ = ${(QL / tau).toExponential(3)}`,
  ];
  const breakdown = [
    { item: 'Algorithm logical qubits', value: Q, unit: 'qubits', formula: 'input' },
    { item: 'Logical qubits after layout', value: QL, unit: 'patches', formula: layout.patchesFormula },
    { item: 'T states', value: tStates, unit: 'states', formula: 'M_T + 4·M_Tof + T_rot·M_R' },
    { item: 'Logical cycles', value: cycles, unit: 'cycles', formula: 'depth × cycles per step (stretched if T-limited)' },
    { item: 'Code distance', value: d, unit: '', formula: 'smallest odd d with P(d) ≤ ε_log/(Q_layout·cycles)' },
    { item: 'Logical error per qubit-cycle', value: achievedCycleError, unit: '', formula: `${scheme.crossingPrefactor}·(p/${scheme.threshold})^((d+1)/2)` },
    { item: 'Logical cycle time', value: tau, unit: 's', formula: scheme.cycleTimeFormula },
    { item: 'Physical qubits per logical patch', value: perPatch, unit: 'qubits', formula: scheme.physicalPerLogicalFormula },
    { item: 'Physical qubits (algorithm)', value: qubitsAlgorithm, unit: 'qubits', formula: 'Q_layout × per patch' },
    { item: 'T factories', value: factoryCount, unit: 'copies', formula: '⌈M / runs per factory⌉' },
    { item: 'Physical qubits per factory', value: factory ? factory.physicalQubits : 0, unit: 'qubits', formula: 'max over levels of units × unit patches × per patch' },
    { item: 'Physical qubits (factories)', value: qubitsFactories, unit: 'qubits', formula: 'factories × per factory' },
    { item: 'Physical qubits (total)', value: physicalQubits, unit: 'qubits', formula: 'algorithm + factories' },
    { item: 'Runtime', value: runtime, unit: 's', formula: 'cycles × logical cycle time' },
    { item: 'rQOPS', value: QL / tau, unit: 'ops/s', formula: 'Q_layout / logical cycle time' },
  ];
  return {
    label: `Estimate under the "${model.name || model.id || 'custom'}" qubit model with ${scheme.name}, ${layout.name.toLowerCase()} layout and ${unit.name} distillation`,
    codeDistance: d, physicalQubits, physicalQubitsAlgorithm: qubitsAlgorithm, physicalQubitsFactories: qubitsFactories,
    runtime, runtimeText: formatDuration(runtime), logicalErrorPerCycle: achievedCycleError, requiredLogicalErrorPerCycle: required,
    logicalCycleTime: tau, logicalQubitsLayout: QL, logicalDepth: depth, logicalCycles: cycles, tStates, tPerRotation, rqops: QL / tau,
    errorBudget: budget, achievedError: achieved,
    factories: {
      count: factoryCount, levels: factory ? factory.levels.map(l => ({ ...l })) : [], qubits: factory ? factory.physicalQubits : 0, duration: factory ? factory.duration : 0,
      outputError: factory ? factory.outputError : (tStates ? model.tStateErrorRate : null), requiredOutputError: requiredT, runsPerFactory: factory ? runs : 0, note: factoryNote,
    },
    breakdown, assumptions, formulas, notes,
    inputs: { logicalQubits: Q, tCount: MT, toffoliCount: MTof, rotationCount: MR, rotationDepth: DR, measurementCount: Mmeas, depth: input.depth ?? null, layout: layout.id, synthesis, maxFactories: Number.isFinite(maxFactories) ? maxFactories : null },
    qubitModel: { ...model }, qecScheme: { id: scheme.id, name: scheme.name, crossingPrefactor: scheme.crossingPrefactor, threshold: scheme.threshold },
  };
}

const QUARTER = Math.PI / 4;
/** 0 = Clifford angle (multiple of π/2), 1 = odd multiple of π/4 (one T gate), 2 = generic angle (synthesised rotation). */
function angleClass(theta) {
  const r = theta / QUARTER;
  if (Math.abs(r - Math.round(r)) > 1e-9) return 2;
  return Math.abs(Math.round(r)) % 2;
}

/**
 * Logical resource counts of a circuit, ready for estimate().
 *
 * Counting rules (also returned in `assumptions`): t/tdg and rotations by odd multiples of π/4 → 1 T;
 * other non-Clifford angles → 1 synthesised rotation each (u = up to 3 Euler rotations; controlled
 * rotations crx/cry/crz → 2, cp → 3, cu → 5); ch → 2 T; cs/csdg/csx/csxdg → 3 T; ccx/ccz → 1 Toffoli;
 * cswap → 1 Toffoli; mcx/mcz with k controls → 2k−3 Toffolis and k−2 clean ancillas; mcp with k
 * controls → 2k Toffolis, 1 rotation and k ancillas; single-qubit `unitary` → its ZYZ rotations.
 * Rotation depth is the largest number of rotations on any dependency path. Resets count as measurements.
 *
 * @param circuit Circuit instance or JSON
 * @param {object} params parameter bindings
 * @returns {{logicalQubits:number, circuitQubits:number, ancillaQubits:number, tCount:number, toffoliCount:number, rotationCount:number,
 *            rotationDepth:number, measurementCount:number, cliffordCount:number, assumptions:string[]}}
 */
export function logicalCountsFromCircuit(circuit, params = {}) {
  const c0 = Circuit.from(circuit);
  c0.validate();
  const c = c0.bind(params);
  let t = 0, toffoli = 0, rotations = 0, measurements = 0, clifford = 0, ancilla = 0;
  const level = new Array(c.qubits).fill(0);
  const fail = (op, why) => { throw new ResourceError(`Cannot count "${op.gate}" ${why}. Transpile the circuit to one- and two-qubit gates plus ccx first.`); };
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') continue;
    const qubits = [...op.qubits, ...(op.controls || [])];
    if (g.kind === 'measure' || g.kind === 'reset') { measurements++; continue; }
    let rot = 0;
    const angle = (theta) => { const k = angleClass(theta); if (k === 1) t++; else if (k === 2) rot++; };
    const pr = op.params || [];
    const extra = (op.controls || []).length;
    if (extra) {
      if (!['x', 'z', 'cx', 'cz', 'ccx', 'ccz', 'mcx', 'mcz'].includes(g.id)) fail(op, 'with extra controls');
      const k = extra + (g.id === 'x' || g.id === 'z' ? 0 : g.variadic ? op.qubits.length - 1 : g.ctrl);
      if (k === 1) clifford++; else { toffoli += 2 * k - 3; ancilla = Math.max(ancilla, k - 2); }
    } else if (g.id === 'unitary') {
      if (op.qubits.length !== 1) fail(op, `on ${op.qubits.length} qubits`);
      const e = zyz(Float64Array.from(op.matrix));
      [e.theta, e.phi, e.lam].forEach(angle);
      if (!rot && angleClass(e.theta) === 0 && angleClass(e.phi) === 0 && angleClass(e.lam) === 0) clifford++;
    } else if (isCliffordOp(op)) clifford++;
    else {
      switch (g.id) {
        case 't': case 'tdg': t++; break;
        case 'rx': case 'ry': case 'rz': case 'p': case 'rxx': case 'ryy': case 'rzz': case 'rzx': angle(pr[0]); break;
        case 'u': case 'u2': case 'r': pr.forEach(angle); if (g.id === 'r') angle(-pr[1]); break;
        case 'crx': case 'cry': case 'crz': angle(pr[0] / 2); angle(-pr[0] / 2); break;
        case 'cp': angle(pr[0] / 2); angle(pr[0] / 2); angle(-pr[0] / 2); break;
        case 'cu': angle(pr[0] / 2); angle(-pr[0] / 2); angle((pr[1] + pr[2]) / 2); angle((pr[2] - pr[1]) / 2); angle(-(pr[1] + pr[2]) / 2); break;
        case 'ch': t += 2; break;
        case 'cs': case 'csdg': case 'csx': case 'csxdg': t += 3; break;
        case 'ccx': case 'ccz': case 'cswap': toffoli++; break;
        case 'mcx': case 'mcz': { const k = op.qubits.length - 1; if (k === 1) clifford++; else { toffoli += Math.max(1, 2 * k - 3); ancilla = Math.max(ancilla, k - 2); } break; }
        case 'mcp': { const k = op.qubits.length - 1; toffoli += 2 * k; ancilla = Math.max(ancilla, k); angle(pr[0]); break; }
        default: fail(op, '(no counting rule)');
      }
    }
    rotations += rot;
    let l = 0;
    for (const q of qubits) l = Math.max(l, level[q]);
    for (const q of qubits) level[q] = l + rot;
  }
  return {
    logicalQubits: c.qubits + ancilla, circuitQubits: c.qubits, ancillaQubits: ancilla, tCount: t, toffoliCount: toffoli,
    rotationCount: rotations, rotationDepth: Math.max(0, ...level), measurementCount: measurements, cliffordCount: clifford,
    assumptions: [
      'T and T† and rotations by odd multiples of π/4 cost one T state each; Clifford gates are free.',
      'Every other rotation angle counts as one arbitrary rotation, synthesised later into T gates (⌈0.53·log2(M_R/ε)+5.3⌉ by default, or ⌈3·log2(M_R/ε)⌉ with synthesis "ross-selinger").',
      'u/u2/r = their Euler rotations; crx/cry/crz = 2 rotations; cp = 3; cu = 5; ch = 2 T; cs, csx (and daggers) = 3 T.',
      'ccx, ccz and cswap = 1 Toffoli (4 T states); mcx/mcz with k ≥ 3 controls = 2k−3 Toffolis with k−2 clean ancillas; mcp with k controls = 2k Toffolis + 1 rotation with k ancillas.',
      'Rotation depth = largest number of arbitrary rotations along any dependency path of the circuit.',
      'Resets are counted as measurements.',
    ],
  };
}

/** estimate() applied to the logical counts of a circuit; extra fields of `options` are passed to estimate(). */
export function estimateFromCircuit(circuit, options = {}, params = {}) {
  const counts = logicalCountsFromCircuit(circuit, params);
  const out = estimate({ ...counts, ...options });
  out.logicalCounts = counts;
  return out;
}
