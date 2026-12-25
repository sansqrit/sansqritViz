/**
 * src/core/mitigation.js — error-mitigation tooling.
 *
 * These functions transform circuits and post-process results; they never simulate noise
 * themselves. Anything that has to execute a circuit takes an injected
 *
 *     runner(circuit) → { counts } | { expectation } | number      (or a Promise of one of those)
 *
 * so the same code drives the noisy simulator, a hardware provider or a test stub. A function
 * that calls the runner returns a Promise exactly when the runner does.
 *
 *   • Zero-noise extrapolation: global / local unitary folding (odd and fractional scale
 *     factors), linear / polynomial / Richardson / exponential extrapolation, fitted curve returned.
 *   • Readout mitigation: per-qubit calibration circuits, tensored assignment-matrix inversion,
 *     constrained least squares, and an M3-style reduced-subspace solve.
 *   • Pauli twirling of two-qubit Clifford gates (cx, cz, ecr, …): instances with the same unitary.
 *   • Dynamical decoupling (X–X, XY4) on idle windows of the layered circuit.
 *   • Symmetry verification by parity post-selection.
 *
 * Every function returns plain structured data suitable for plotting.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit, cloneOp, bitstring } from './circuit.js';
import { gateDef, opMatrix, PAULI } from './gates.js';
import { rng, mul, dagger, kronLow, frobeniusDistance } from './linalg.js';
import { isDynamic } from './statevector.js';

export class MitigationError extends Error {}

const asCircuit = (x) => (x instanceof Circuit ? x : Circuit.from(x));
const isThenable = (x) => x && typeof x.then === 'function';
/** Apply `fn` to an array of values, waiting only when at least one of them is a Promise. */
function whenAll(values, fn) { return values.some(isThenable) ? Promise.all(values).then(fn) : fn(values); }

// ═════════════════════════════════════════════════════════════════════════════
// Counts helpers
// ═════════════════════════════════════════════════════════════════════════════

function totalShots(counts) { let t = 0; for (const v of Object.values(counts)) t += v; return t; }
function cleanKey(key) { return key.replace(/\s+/g, ''); }

/**
 * ⟨Z…Z⟩ on the classical bits selected by `zString` ('Z' = include, 'I' = ignore; bit 0 rightmost).
 * Default: parity over all bits.
 */
export function countsExpectation(counts, zString) {
  const total = totalShots(counts);
  if (!(total > 0)) throw new MitigationError('countsExpectation: counts are empty.');
  let acc = 0;
  for (const [raw, k] of Object.entries(counts)) {
    const key = cleanKey(raw);
    if (zString && zString.length !== key.length) throw new MitigationError(`countsExpectation: observable "${zString}" has ${zString.length} characters but outcomes have ${key.length} bits.`);
    let ones = 0;
    for (let i = 0; i < key.length; i++) if (key[i] === '1' && (!zString || zString[i].toUpperCase() === 'Z')) ones++;
    acc += (ones & 1 ? -1 : 1) * k;
  }
  return acc / total;
}

/** Turn whatever a runner returned into one number. */
function toExpectation(output, observable) {
  if (typeof output === 'number') return output;
  if (output && typeof output.expectation === 'number') return output.expectation;
  if (output && typeof output.value === 'number') return output.value;
  if (output && output.counts) return typeof observable === 'function' ? observable(output.counts) : countsExpectation(output.counts, observable);
  throw new MitigationError('Runner must return a number, { expectation }, { value } or { counts }.');
}

/** Sum several counts dictionaries (e.g. over twirled instances). */
export function mergeCounts(list) {
  const out = {};
  for (const counts of list) for (const [key, k] of Object.entries(counts)) out[cleanKey(key)] = (out[cleanKey(key)] || 0) + k;
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════
// Zero-noise extrapolation
// ═════════════════════════════════════════════════════════════════════════════

/** Split a static circuit into its gate sequence and its terminal measurements. */
function splitStatic(circuit, what) {
  const c = asCircuit(circuit);
  c.validate();
  const flat = c.expand();
  if (isDynamic(flat)) throw new MitigationError(`${what} needs a static circuit: mid-circuit measurement, reset and feed-forward cannot be folded or twirled.`);
  const body = [], measures = [];
  for (const op of flat.ops) (gateDef(op.gate).kind === 'measure' ? measures : body).push(op);
  return { flat, body, measures };
}
const isGate = (op) => gateDef(op.gate).kind === 'unitary';

/** Inverse of a list of unitary ops (reversed order). */
function inverseOps(ops, qubits) {
  const tmp = new Circuit(qubits, 0);
  tmp.ops = ops.filter(isGate).map(cloneOp);
  return tmp.inverse().ops;
}

function rebuild(flat, ops, measures, name) {
  const out = new Circuit(flat.qubits, flat.clbits, name);
  out.phase = flat.phase;
  out.meta = JSON.parse(JSON.stringify(flat.meta || {}));
  out.ops = [...ops, ...measures].map(cloneOp);
  return out;
}

/**
 * Global unitary folding: U → U (U†U)^k, plus a partial fold of the last s gates for fractional
 * scale factors, so the gate count grows by `scale` while the unitary is unchanged.
 * @param {Circuit|object} circuit static circuit (terminal measurements are kept at the end)
 * @param {number} scale ≥ 1 (1, 3, 5, … are exact; other values are rounded to the nearest reachable one)
 * @returns {{circuit: Circuit, scale: number, actualScale: number, gates: number, baseGates: number}}
 */
export function foldGlobal(circuit, scale) {
  if (!(scale >= 1)) throw new MitigationError(`Folding scale factor must be ≥ 1 (got ${scale}).`);
  const { flat, body, measures } = splitStatic(circuit, 'Unitary folding');
  const gates = body.filter(isGate);
  const d = gates.length;
  if (d === 0) return { circuit: rebuild(flat, body, measures, flat.name), scale, actualScale: 1, gates: 0, baseGates: 0 };
  const whole = Math.floor((scale - 1) / 2 + 1e-12);
  const partial = Math.min(d, Math.round(((scale - 1 - 2 * whole) * d) / 2));
  const ops = body.slice();
  const inv = inverseOps(gates, flat.qubits);
  for (let k = 0; k < whole; k++) ops.push(...inv, ...gates);
  if (partial > 0) {
    const tail = gates.slice(d - partial);
    ops.push(...inverseOps(tail, flat.qubits), ...tail);
  }
  const total = d * (1 + 2 * whole) + 2 * partial;
  return { circuit: rebuild(flat, ops, measures, `${flat.name}_fold${scale}`), scale, actualScale: total / d, gates: total, baseGates: d };
}

/**
 * Local (gate-level) folding: every selected gate G → G (G†G)^k, and a subset of them is folded once
 * more to reach fractional scale factors.
 * @param {Circuit|object} circuit static circuit
 * @param {number} scale ≥ 1
 * @param {{only?: 'all'|'two-qubit'|string[], method?: 'left'|'right'|'random', seed?: number}} [opts]
 *   `only` restricts folding to multi-qubit gates or to the listed gate ids (the scale factor then
 *   refers to those gates); `method` picks which gates take the extra fractional fold.
 * @returns {{circuit: Circuit, scale: number, actualScale: number, gates: number, baseGates: number,
 *   foldable: number, totalScale: number}} `actualScale` is the realised factor for the folded gate
 *   set, `totalScale` the growth of the whole gate count.
 */
export function foldLocal(circuit, scale, opts = {}) {
  if (!(scale >= 1)) throw new MitigationError(`Folding scale factor must be ≥ 1 (got ${scale}).`);
  const { flat, body, measures } = splitStatic(circuit, 'Unitary folding');
  const only = opts.only || 'all';
  const selected = (op) => {
    if (!isGate(op)) return false;
    if (only === 'all') return true;
    if (only === 'two-qubit') return op.qubits.length + (op.controls ? op.controls.length : 0) >= 2;
    if (Array.isArray(only)) return only.includes(gateDef(op.gate).id);
    throw new MitigationError(`foldLocal: bad "only" option ${JSON.stringify(only)} (use "all", "two-qubit" or an array of gate ids).`);
  };
  const foldableIdx = body.map((op, i) => (selected(op) ? i : -1)).filter(i => i >= 0);
  const d = foldableIdx.length;
  const baseGates = body.filter(isGate).length;
  if (d === 0) return { circuit: rebuild(flat, body, measures, flat.name), scale, actualScale: 1, gates: baseGates, baseGates, foldable: 0, totalScale: 1 };
  const whole = Math.floor((scale - 1) / 2 + 1e-12);
  const extra = Math.min(d, Math.round(((scale - 1 - 2 * whole) * d) / 2));
  let order = foldableIdx.slice();
  const method = opts.method || 'left';
  if (method === 'right') order.reverse();
  else if (method === 'random') {
    const rand = rng(opts.seed ?? 1);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  } else if (method !== 'left') throw new MitigationError(`foldLocal: unknown method "${method}" (use "left", "right" or "random").`);
  const extraSet = new Set(order.slice(0, extra));
  const foldSet = new Set(foldableIdx);
  const ops = [];
  body.forEach((op, i) => {
    ops.push(op);
    if (!foldSet.has(i)) return;
    const reps = whole + (extraSet.has(i) ? 1 : 0);
    if (!reps) return;
    const inv = inverseOps([op], flat.qubits);
    for (let k = 0; k < reps; k++) ops.push(...inv, op);
  });
  const foldedCount = d * (1 + 2 * whole) + 2 * extra;
  const gates = baseGates - d + foldedCount;
  return { circuit: rebuild(flat, ops, measures, `${flat.name}_lfold${scale}`), scale, actualScale: foldedCount / d, gates, baseGates, foldable: d, totalScale: gates / baseGates };
}

/** Solve a small dense linear system by Gaussian elimination with partial pivoting. */
function solveLinear(a, b) {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    if (Math.abs(m[piv][col]) < 1e-14) throw new MitigationError('Linear system is singular (are two scale factors equal, or is a calibration matrix not invertible?).');
    [m[col], m[piv]] = [m[piv], m[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col] / m[col][col];
      if (f === 0) continue;
      for (let k = col; k <= n; k++) m[r][k] -= f * m[col][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/** Least-squares polynomial fit; returns coefficients c[0] + c[1] x + … */
function polyFit(xs, ys, order) {
  const k = order + 1;
  const ata = Array.from({ length: k }, () => new Array(k).fill(0)), aty = new Array(k).fill(0);
  xs.forEach((x, i) => {
    const pw = [1];
    for (let p = 1; p < k; p++) pw.push(pw[p - 1] * x);
    for (let r = 0; r < k; r++) { aty[r] += pw[r] * ys[i]; for (let c = 0; c < k; c++) ata[r][c] += pw[r] * pw[c]; }
  });
  return solveLinear(ata, aty);
}

/**
 * Extrapolate measured values to zero noise.
 * @param {number[]} scales noise scale factors  @param {number[]} values measured expectation values
 * @param {{method?: 'linear'|'polynomial'|'richardson'|'exponential', order?: number, asymptote?: number, points?: number}} [opts]
 *   linear      least-squares straight line
 *   polynomial  least-squares polynomial of degree `order` (default 2)
 *   richardson  the interpolating polynomial through all points (degree = points − 1)
 *   exponential y = a + b·exp(−c·x); `asymptote` fixes a (needed with 2 points; with ≥ 3 points and
 *               no asymptote all three parameters are fitted)
 * @returns {{value: number, method: string, model: string, coefficients: Record<string, number>|number[],
 *   residual: number, curve: {scale: number, value: number}[]}} `value` is the model at scale 0,
 *   `residual` the root-mean-square misfit at the data points, `curve` the fitted model from 0 to the
 *   largest scale (default 41 points).
 */
export function extrapolate(scales, values, opts = {}) {
  if (!Array.isArray(scales) || !Array.isArray(values) || scales.length !== values.length || scales.length < 2) throw new MitigationError('extrapolate needs at least two (scale, value) pairs.');
  if (new Set(scales).size !== scales.length) throw new MitigationError('extrapolate: scale factors must be distinct.');
  const method = opts.method || 'linear';
  let model, coefficients, predict;
  if (method === 'linear' || method === 'polynomial' || method === 'richardson') {
    const order = method === 'linear' ? 1 : method === 'richardson' ? scales.length - 1 : (opts.order ?? 2);
    if (order > scales.length - 1) throw new MitigationError(`A degree-${order} polynomial needs at least ${order + 1} scale factors (got ${scales.length}).`);
    coefficients = polyFit(scales, values, order);
    predict = (x) => coefficients.reduceRight((acc, c) => acc * x + c, 0);
    model = `polynomial of degree ${order}`;
  } else if (method === 'exponential') {
    const fitWithRate = (rate, asymptote) => {
      // linear least squares for y = a + b·exp(−rate·x), with `a` fixed when given
      const e = scales.map(x => Math.exp(-rate * x));
      let a, b;
      if (asymptote !== undefined) {
        a = asymptote;
        let num = 0, den = 0;
        e.forEach((ev, i) => { num += ev * (values[i] - a); den += ev * ev; });
        b = num / den;
      } else {
        const n = scales.length;
        let se = 0, see = 0, sy = 0, sey = 0;
        e.forEach((ev, i) => { se += ev; see += ev * ev; sy += values[i]; sey += ev * values[i]; });
        const det = n * see - se * se;
        if (Math.abs(det) < 1e-300) return { a: sy / n, b: 0, sse: Infinity };
        b = (n * sey - se * sy) / det; a = (sy - b * se) / n;
      }
      let sse = 0;
      e.forEach((ev, i) => { const r = a + b * ev - values[i]; sse += r * r; });
      return { a, b, sse };
    };
    if (opts.asymptote === undefined && scales.length < 3) throw new MitigationError('Exponential extrapolation with a free asymptote needs at least 3 scale factors; pass { asymptote } (usually 0) to fit with 2.');
    // 1-D search over the decay rate: coarse logarithmic grid, then golden-section refinement.
    const span = Math.max(...scales);
    const cost = (logRate) => fitWithRate(Math.exp(logRate), opts.asymptote).sse;
    let bestLog = 0, bestCost = Infinity;
    const loLog = Math.log(1e-4 / span), hiLog = Math.log(50 / span), steps = 240;
    for (let i = 0; i <= steps; i++) { const l = loLog + ((hiLog - loLog) * i) / steps; const cst = cost(l); if (cst < bestCost) { bestCost = cst; bestLog = l; } }
    let lo = bestLog - (hiLog - loLog) / steps, hi = bestLog + (hiLog - loLog) / steps;
    const phi = (Math.sqrt(5) - 1) / 2;
    let x1 = hi - phi * (hi - lo), x2 = lo + phi * (hi - lo), f1 = cost(x1), f2 = cost(x2);
    for (let it = 0; it < 200 && hi - lo > 1e-14; it++) {
      if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - phi * (hi - lo); f1 = cost(x1); }
      else { lo = x1; x1 = x2; f1 = f2; x2 = lo + phi * (hi - lo); f2 = cost(x2); }
    }
    const rate = Math.exp(0.5 * (lo + hi));
    const fit = fitWithRate(rate, opts.asymptote);
    coefficients = { a: fit.a, b: fit.b, c: rate };
    predict = (x) => fit.a + fit.b * Math.exp(-rate * x);
    model = 'a + b·exp(−c·scale)';
  } else throw new MitigationError(`Unknown extrapolation method "${method}" (use linear, polynomial, richardson or exponential).`);
  let sse = 0;
  scales.forEach((x, i) => { const r = predict(x) - values[i]; sse += r * r; });
  const points = opts.points ?? 41, top = Math.max(...scales);
  const curve = Array.from({ length: points }, (_, i) => { const scale = (top * i) / (points - 1); return { scale, value: predict(scale) }; });
  return { value: predict(0), method, model, coefficients, residual: Math.sqrt(sse / scales.length), curve };
}

/**
 * Zero-noise extrapolation: fold the circuit at each scale factor, run every folded circuit through
 * `runner`, and extrapolate the measured expectation value to scale 0.
 *
 * @param {Circuit|object} circuit static circuit
 * @param {(circuit: Circuit) => any} runner see the file header
 * @param {{scales?: number[], fold?: 'global'|'local', extrapolation?: string, order?: number,
 *   asymptote?: number, observable?: string|((counts: object) => number), only?: any, method?: string, seed?: number}} [opts]
 *   `observable` turns counts into a number: a Z/I string over the classical bits or a function
 *   (default: parity of all measured bits). Folding options are passed to foldLocal.
 * @returns {{value: number, unmitigated: number, scales: number[], requestedScales: number[],
 *   values: number[], points: {scale: number, value: number, gates: number}[], fit: object,
 *   fold: string, circuits: Circuit[]}} (a Promise of it when the runner is asynchronous).
 *   `scales` are the realised scale factors (fractional requests are rounded to whole gates).
 */
export function zne(circuit, runner, opts = {}) {
  if (typeof runner !== 'function') throw new MitigationError('zne needs a runner(circuit) function.');
  const requested = opts.scales || [1, 3, 5];
  const fold = opts.fold || 'global';
  if (fold !== 'global' && fold !== 'local') throw new MitigationError(`Unknown folding "${fold}" (use "global" or "local").`);
  const folded = requested.map(s => (fold === 'local' ? foldLocal(circuit, s, { only: opts.only, method: opts.method, seed: opts.seed }) : foldGlobal(circuit, s)));
  const scales = folded.map(f => f.actualScale);
  if (new Set(scales).size !== scales.length) throw new MitigationError(`Two requested scale factors fold to the same circuit (realised scales: ${scales.join(', ')}); the circuit has too few gates for that resolution.`);
  return whenAll(folded.map(f => runner(f.circuit)), (outputs) => {
    const values = outputs.map(out => toExpectation(out, opts.observable));
    const fit = extrapolate(scales, values, { method: opts.extrapolation || 'linear', order: opts.order, asymptote: opts.asymptote });
    let base = 0;
    scales.forEach((s, i) => { if (s < scales[base]) base = i; });
    return {
      value: fit.value, unmitigated: values[base], scales, requestedScales: requested.slice(), values,
      points: scales.map((scale, i) => ({ scale, value: values[i], gates: folded[i].gates })),
      fit, fold, circuits: folded.map(f => f.circuit),
    };
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// Readout (measurement) mitigation
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Calibration circuits for tensored readout mitigation: prepare |0…0⟩ and |1…1⟩ and measure every
 * qubit (qubit q → classical bit q). Two circuits calibrate all qubits at once, assuming
 * uncorrelated readout errors.
 * @returns {{label: string, prepared: string, circuit: Circuit}[]}
 */
export function readoutCalibrationCircuits(n) {
  if (!Number.isInteger(n) || n < 1) throw new MitigationError('readoutCalibrationCircuits: n must be a positive integer.');
  const zero = new Circuit(n, n, 'readout_cal_0').measureAll();
  const one = new Circuit(n, n, 'readout_cal_1');
  for (let q = 0; q < n; q++) one.add('x', q);
  one.measureAll();
  return [{ label: '0', prepared: '0'.repeat(n), circuit: zero }, { label: '1', prepared: '1'.repeat(n), circuit: one }];
}

/**
 * Per-qubit assignment matrices from the two calibration results.
 * @param {Record<string, number>} countsZero counts of the |0…0⟩ circuit
 * @param {Record<string, number>} countsOne counts of the |1…1⟩ circuit
 * @returns {number[][]} matrices[q] = [P(0|0), P(0|1), P(1|0), P(1|1)] (row = measured, column = prepared)
 */
export function assignmentMatrices(countsZero, countsOne, n) {
  const pOne = (counts) => {
    const total = totalShots(counts);
    if (!(total > 0)) throw new MitigationError('Calibration counts are empty.');
    const p = new Array(n).fill(0);
    for (const [raw, k] of Object.entries(counts)) {
      const key = cleanKey(raw);
      if (key.length !== n) throw new MitigationError(`Calibration outcome "${raw}" has ${key.length} bits, expected ${n}.`);
      for (let q = 0; q < n; q++) if (key[n - 1 - q] === '1') p[q] += k / total;
    }
    return p;
  };
  const p10 = pOne(countsZero), p11 = pOne(countsOne);
  return p10.map((e0, q) => [1 - e0, 1 - p11[q], e0, p11[q]]);
}

/**
 * Run the calibration circuits through `runner` and build the calibration object.
 * @returns {{qubits: number, matrices: number[][], readoutFidelity: number[], circuits: object[]}}
 *   (a Promise of it when the runner is asynchronous). readoutFidelity[q] = (P(0|0) + P(1|1)) / 2.
 */
export function calibrateReadout(n, runner) {
  if (typeof runner !== 'function') throw new MitigationError('calibrateReadout needs a runner(circuit) function.');
  const circuits = readoutCalibrationCircuits(n);
  return whenAll(circuits.map(c => runner(c.circuit)), (outs) => {
    for (const out of outs) if (!out || !out.counts) throw new MitigationError('Readout calibration needs the runner to return { counts }.');
    const matrices = assignmentMatrices(outs[0].counts, outs[1].counts, n);
    return { qubits: n, matrices, readoutFidelity: matrices.map(m => (m[0] + m[3]) / 2), circuits };
  });
}

function countsToVector(counts, n) {
  const total = totalShots(counts);
  if (!(total > 0)) throw new MitigationError('Counts are empty.');
  const v = new Float64Array(1 << n);
  for (const [raw, k] of Object.entries(counts)) {
    const key = cleanKey(raw);
    if (key.length !== n) throw new MitigationError(`Outcome "${raw}" has ${key.length} bits but the calibration covers ${n} qubits.`);
    v[parseInt(key, 2)] += k / total;
  }
  return { vector: v, total };
}

/** Apply one 2×2 matrix per qubit (tensor product) to a vector over 2^n outcomes, in place. */
function applyTensor(v, matrices) {
  const n = matrices.length, N = 1 << n;
  for (let q = 0; q < n; q++) {
    const [a, b, c, d] = matrices[q];
    const bit = 1 << q;
    for (let i = 0; i < N; i++) {
      if (i & bit) continue;
      const x0 = v[i], x1 = v[i | bit];
      v[i] = a * x0 + b * x1; v[i | bit] = c * x0 + d * x1;
    }
  }
  return v;
}

/**
 * Forward readout-noise model: the distribution a device with these assignment matrices would
 * report for an ideal distribution. `probabilities` is an array over outcomes (index bit q = qubit q).
 */
export function applyAssignment(probabilities, matrices) {
  if (probabilities.length !== 1 << matrices.length) throw new MitigationError(`applyAssignment: expected ${1 << matrices.length} probabilities for ${matrices.length} qubits.`);
  return applyTensor(Float64Array.from(probabilities), matrices);
}

/** Euclidean projection onto the probability simplex. */
function projectSimplex(v) {
  const sorted = Float64Array.from(v).sort().reverse();
  let cumulative = 0, theta = 0;
  for (let i = 0; i < sorted.length; i++) {
    cumulative += sorted[i];
    const t = (cumulative - 1) / (i + 1);
    if (sorted[i] - t > 0) theta = t;
  }
  return v.map(x => Math.max(0, x - theta));
}

/**
 * Closest probability distribution (in Euclidean distance) to a quasi-distribution that sums to 1
 * (Smolin, Gambetta & Smith, PRL 108, 070502): negative entries are removed, smallest first, and
 * their weight is spread over the rest.
 */
export function nearestProbabilityDistribution(quasi) {
  const out = Float64Array.from(quasi);
  const order = Array.from(out.keys()).sort((i, j) => out[i] - out[j]);
  let deficit = 0, remaining = out.length, start = 0;
  for (; start < order.length; start++) {
    const i = order[start];
    if (out[i] + deficit / remaining < 0) { deficit += out[i]; out[i] = 0; remaining--; } else break;
  }
  for (let k = start; k < order.length; k++) out[order[k]] += deficit / remaining;
  return out;
}

function vectorToDict(v, n, eps = 1e-12) {
  const out = {};
  for (let i = 0; i < v.length; i++) if (Math.abs(v[i]) > eps) out[bitstring(i, n)] = v[i];
  return out;
}

/**
 * Correct measured counts for readout errors.
 * @param {Record<string, number>} counts measured counts (keys: bit q = qubit q of the calibration, bit 0 rightmost)
 * @param {{matrices: number[][]}|number[][]} calibration from calibrateReadout / assignmentMatrices
 * @param {{method?: 'inverse'|'least-squares'|'subspace', maxIter?: number}} [opts]
 *   inverse        apply the inverse of every qubit's matrix (exact, O(n·2^n), ≤ 20 qubits); the
 *                  result is a quasi-distribution that may have small negative entries
 *   least-squares  minimise ‖A·p − measured‖² over genuine probability distributions (projected
 *                  gradient descent started from the clipped inverse solution; ≤ 20 qubits)
 *   subspace       M3-style: solve the system restricted to the observed bit strings only
 *                  (any number of qubits, ≤ 2000 distinct outcomes)
 * @returns {{quasi: Record<string, number>, probabilities: Record<string, number>, negativity: number,
 *   method: string, shots: number, iterations: number|null, residual: number|null, notes: string[]}}
 *   `quasi` is the raw solution, `probabilities` the nearest valid distribution to it,
 *   `negativity` the total negative mass of `quasi` (0 when it is already a distribution).
 */
export function mitigateReadout(counts, calibration, opts = {}) {
  const matrices = Array.isArray(calibration) ? calibration : calibration && calibration.matrices;
  if (!Array.isArray(matrices) || !matrices.length) throw new MitigationError('mitigateReadout needs assignment matrices (from calibrateReadout or assignmentMatrices).');
  const n = matrices.length;
  const method = opts.method || 'inverse';
  const notes = [];
  const inverses = matrices.map((m, q) => {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-9) throw new MitigationError(`Assignment matrix of qubit ${q} is singular (readout carries no information); it cannot be inverted.`);
    return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det];
  });
  const negativityOf = (v) => { let s = 0; for (const x of v) if (x < 0) s -= x; return s; };
  if (method === 'subspace') {
    const keys = Object.keys(counts).map(cleanKey);
    const total = totalShots(counts);
    if (!(total > 0)) throw new MitigationError('Counts are empty.');
    if (keys.some(k => k.length !== n)) throw new MitigationError(`Outcomes must have ${n} bits to match the calibration.`);
    if (keys.length > 2000) throw new MitigationError(`The reduced-subspace solve is limited to 2000 distinct outcomes (got ${keys.length}).`);
    const element = (rowKey, colKey) => { let p = 1; for (let q = 0; q < n; q++) p *= matrices[q][2 * (rowKey[n - 1 - q] === '1' ? 1 : 0) + (colKey[n - 1 - q] === '1' ? 1 : 0)]; return p; };
    const a = keys.map(r => keys.map(c => element(r, c)));
    // M3 renormalises every column so that probability stays inside the subspace.
    for (let c = 0; c < keys.length; c++) { let s = 0; for (let r = 0; r < keys.length; r++) s += a[r][c]; for (let r = 0; r < keys.length; r++) a[r][c] /= s; }
    const rawCounts = Object.values(counts);
    const x = solveLinear(a, rawCounts.map(k => k / total));
    const nearest = nearestProbabilityDistribution(x);
    const quasi = {}, probabilities = {};
    keys.forEach((k, i) => { quasi[k] = x[i]; if (nearest[i] > 1e-12) probabilities[k] = nearest[i]; });
    notes.push(`solved in the subspace of the ${keys.length} observed outcomes; probability that leaked to unobserved strings is renormalised away`);
    return { quasi, probabilities, negativity: negativityOf(x), method, shots: total, iterations: null, residual: null, notes };
  }
  if (n > 20) throw new MitigationError(`Dense readout mitigation is limited to 20 qubits (requested ${n}); use { method: "subspace" }.`);
  const { vector: measured, total } = countsToVector(counts, n);
  const raw = applyTensor(Float64Array.from(measured), inverses);
  if (method === 'inverse') {
    return { quasi: vectorToDict(raw, n), probabilities: vectorToDict(nearestProbabilityDistribution(raw), n), negativity: negativityOf(raw), method, shots: total, iterations: null, residual: 0, notes };
  }
  if (method !== 'least-squares') throw new MitigationError(`Unknown readout-mitigation method "${method}" (use inverse, least-squares or subspace).`);
  // minimise ½‖A p − m‖² on the simplex; gradient = Aᵀ(A p − m); step 1/L with L = Π σ_max(A_q)²
  const transposes = matrices.map(m => [m[0], m[2], m[1], m[3]]);
  let lipschitz = 1;
  for (const m of matrices) {
    const t = m[0] * m[0] + m[1] * m[1] + m[2] * m[2] + m[3] * m[3], det = m[0] * m[3] - m[1] * m[2];
    lipschitz *= 0.5 * (t + Math.sqrt(Math.max(0, t * t - 4 * det * det)));
  }
  let p = nearestProbabilityDistribution(raw);
  const maxIter = opts.maxIter ?? 2000;
  let iterations = 0, residual = 0;
  for (; iterations < maxIter; iterations++) {
    const r = applyTensor(Float64Array.from(p), matrices);
    for (let i = 0; i < r.length; i++) r[i] -= measured[i];
    residual = Math.sqrt(r.reduce((s, x) => s + x * x, 0));
    const grad = applyTensor(r, transposes);
    const next = projectSimplex(p.map((x, i) => x - grad[i] / lipschitz));
    let change = 0;
    for (let i = 0; i < p.length; i++) change = Math.max(change, Math.abs(next[i] - p[i]));
    p = next;
    if (change < 1e-13) break;
  }
  if (iterations >= maxIter) notes.push(`projected gradient stopped at the iteration limit (${maxIter}); residual ${residual.toExponential(2)}`);
  return { quasi: vectorToDict(raw, n), probabilities: vectorToDict(p, n), negativity: negativityOf(raw), method, shots: total, iterations, residual, notes };
}

// ═════════════════════════════════════════════════════════════════════════════
// Pauli twirling
// ═════════════════════════════════════════════════════════════════════════════

const PAULI_NAMES = ['I', 'X', 'Y', 'Z'];
const twirlTables = new Map();

/**
 * For a two-qubit Clifford G: table[a + 4b] = { c, d, sign } with
 * (P_c ⊗ P_d)·sign · G · (P_a ⊗ P_b) = G, where the first factor acts on the gate's first qubit.
 * Computed from the gate matrix, so it is right by construction for every Clifford in gates.js.
 */
function twirlTable(gateId) {
  if (twirlTables.has(gateId)) return twirlTables.get(gateId);
  const def = gateDef(gateId);
  if (def.kind !== 'unitary' || def.nq !== 2 || def.params.length) throw new MitigationError(`Pauli twirling supports parameter-free two-qubit Clifford gates; "${gateId}" is not one.`);
  const g = opMatrix({ gate: def.id, qubits: [0, 1] }), gd = dagger(g);
  const paulis = [];
  for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) paulis[a + 4 * b] = kronLow(PAULI[PAULI_NAMES[a]], PAULI[PAULI_NAMES[b]]);
  const table = [];
  for (let k = 0; k < 16; k++) {
    const conj = mul(mul(g, paulis[k]), gd);          // G P G† = ± Q for a Clifford
    let found = null;
    for (let j = 0; j < 16 && !found; j++) for (const sign of [1, -1]) {
      const target = sign === 1 ? paulis[j] : paulis[j].map(x => -x);
      if (frobeniusDistance(conj, target) < 1e-9) { found = { c: j % 4, d: j >> 2, sign }; break; }
    }
    if (!found) throw new MitigationError(`Gate "${gateId}" does not map Paulis to Paulis: it is not a Clifford gate and cannot be Pauli-twirled.`);
    table[k] = found;
  }
  twirlTables.set(gateId, table);
  return table;
}

/**
 * Pauli-twirl the two-qubit Clifford gates of a circuit: each selected gate G is replaced by
 * (P_c ⊗ P_d) · G · (P_a ⊗ P_b) with a random Pauli pair (a, b) and the pair (c, d) that undoes it,
 * so every instance implements exactly the same unitary (the ±1 is tracked in the global phase)
 * while coherent errors of G are randomised into stochastic Pauli errors.
 *
 * @param {Circuit|object} circuit static circuit
 * @param {{instances?: number, seed?: number, gates?: string[]}} [opts] default gates: cx, cz, ecr.
 *   Gates with extra controls or classical conditions are left untouched.
 * @returns {{circuit: Circuit, twirls: {index: number, gate: string, qubits: number[], before: string,
 *   after: string, sign: number}[]}[]} one entry per instance; `before`/`after` are two-letter Pauli
 *   labels (first letter = the gate's first qubit); `index` is the position of the gate in the
 *   expanded input circuit.
 */
export function pauliTwirl(circuit, opts = {}) {
  const { flat, body, measures } = splitStatic(circuit, 'Pauli twirling');
  const gates = (opts.gates || ['cx', 'cz', 'ecr']).map(id => gateDef(id).id);
  const instances = opts.instances ?? 1;
  if (!Number.isInteger(instances) || instances < 1) throw new MitigationError('pauliTwirl: instances must be a positive integer.');
  const rand = rng(opts.seed ?? 1);
  const out = [];
  for (let inst = 0; inst < instances; inst++) {
    const ops = [], twirls = [];
    let flips = 0;
    body.forEach((op, index) => {
      const id = gateDef(op.gate).id;
      if (!gates.includes(id) || (op.controls && op.controls.length) || op.cond) { ops.push(op); return; }
      const table = twirlTable(id);
      const a = Math.floor(rand() * 4), b = Math.floor(rand() * 4);
      const { c, d, sign } = table[a + 4 * b];
      const [q0, q1] = op.qubits;
      const put = (pauli, q) => { if (pauli) ops.push({ gate: PAULI_NAMES[pauli].toLowerCase(), qubits: [q] }); };
      put(a, q0); put(b, q1);
      ops.push(op);
      put(c, q0); put(d, q1);
      if (sign < 0) flips++;
      twirls.push({ index, gate: id, qubits: [q0, q1], before: PAULI_NAMES[a] + PAULI_NAMES[b], after: PAULI_NAMES[c] + PAULI_NAMES[d], sign });
    });
    const twirled = rebuild(flat, ops, measures, `${flat.name}_twirl${inst}`);
    if (flips % 2) twirled.phase = typeof flat.phase === 'number' ? flat.phase + Math.PI : `(${flat.phase})+pi`;
    out.push({ circuit: twirled, twirls });
  }
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════
// Dynamical decoupling
// ═════════════════════════════════════════════════════════════════════════════

const DD_SEQUENCES = { XX: ['x', 'x'], XY4: ['x', 'y', 'x', 'y'] };

/**
 * Insert dynamical-decoupling pulses into the idle windows of a circuit.
 *
 * The circuit is scheduled as-soon-as-possible with one time step per operation. A qubit is idle
 * in a step when no operation touches it; a `delay` counts as idle time. Idle windows between a
 * qubit's first and last operation that are at least as long as the sequence (and `minIdle`) get
 * the pulses spread evenly across the window. X–X is the identity; XY4 = (XY)² = −1, which is
 * compensated in the global phase, so the circuit's unitary is exactly preserved.
 *
 * @param {Circuit|object} circuit (custom gates are inlined)
 * @param {{sequence?: 'XX'|'XY4', minIdle?: number, qubits?: number[], barriers?: boolean}} [opts]
 *   `qubits` restricts insertion; `barriers: true` separates the time steps with barriers so that a
 *   later re-layout keeps the pulse timing.
 * @returns {{circuit: Circuit, sequence: string, steps: number, pulses: number,
 *   windows: {qubit: number, start: number, length: number, filled: boolean, steps: number[]}[],
 *   schedule: {step: number, ops: number[], pulses: {qubit: number, gate: string}[]}[]}}
 *   `windows` lists every idle window found (filled or too short); `schedule[step].ops` are indices
 *   into the expanded input circuit.
 */
export function insertDD(circuit, opts = {}) {
  const c = asCircuit(circuit);
  c.validate();
  const flat = c.expand();
  const name = (opts.sequence || 'XX').toUpperCase();
  const sequence = DD_SEQUENCES[name];
  if (!sequence) throw new MitigationError(`Unknown decoupling sequence "${opts.sequence}" (use "XX" or "XY4").`);
  const minIdle = Math.max(sequence.length, opts.minIdle ?? sequence.length);
  const n = flat.qubits;
  const allowed = opts.qubits ? new Set(opts.qubits) : null;
  // as-soon-as-possible schedule that follows real dependencies (qubits and classical bits)
  const qLevel = new Array(n).fill(0), cLevel = new Array(Math.max(1, flat.clbits)).fill(0);
  const steps = [];        // steps[t] = op indices
  const barriersBefore = []; // barriersBefore[t] = barrier op indices emitted before step t
  flat.ops.forEach((op, i) => {
    const kind = gateDef(op.gate).kind;
    const qs = [...op.qubits, ...(op.controls || [])];
    const bits = [...(op.clbits || []), ...((op.cond && op.cond.bits) || [])];
    let level = 0;
    for (const q of qs) level = Math.max(level, qLevel[q]);
    for (const b of bits) level = Math.max(level, cLevel[b]);
    if (kind === 'barrier') { for (const q of qs) qLevel[q] = level; (barriersBefore[level] = barriersBefore[level] || []).push(i); return; }
    (steps[level] = steps[level] || []).push(i);
    for (const q of qs) qLevel[q] = level + 1;
    for (const b of bits) cLevel[b] = level + 1;
  });
  const total = steps.length;
  const busy = Array.from({ length: n }, () => new Array(total).fill(false));
  for (let t = 0; t < total; t++) for (const i of steps[t] || []) {
    const op = flat.ops[i];
    if (gateDef(op.gate).kind === 'delay') continue;
    for (const q of [...op.qubits, ...(op.controls || [])]) busy[q][t] = true;
  }
  const pulseAt = Array.from({ length: total }, () => []);
  const windows = [];
  let pulses = 0, sequencesInserted = 0;
  for (let q = 0; q < n; q++) {
    if (allowed && !allowed.has(q)) continue;
    const first = busy[q].indexOf(true), last = busy[q].lastIndexOf(true);
    if (first < 0) continue;
    let t = first + 1;
    while (t < last) {
      if (busy[q][t]) { t++; continue; }
      let end = t;
      while (end < last && !busy[q][end]) end++;
      const length = end - t;
      const window = { qubit: q, start: t, length, filled: false, steps: [] };
      if (length >= minIdle) {
        sequence.forEach((gate, k) => {
          const step = t + Math.floor(((k + 0.5) * length) / sequence.length);
          pulseAt[step].push({ qubit: q, gate });
          window.steps.push(step);
          pulses++;
        });
        window.filled = true;
        sequencesInserted++;
      }
      windows.push(window);
      t = end;
    }
  }
  const out = new Circuit(n, flat.clbits, `${flat.name}_dd`);
  out.meta = JSON.parse(JSON.stringify(flat.meta || {}));
  const schedule = [];
  for (let t = 0; t <= total; t++) {
    for (const i of barriersBefore[t] || []) out.ops.push(cloneOp(flat.ops[i]));
    if (t === total) break;
    if (opts.barriers && t > 0) out.barrier();
    for (const i of steps[t] || []) out.ops.push(cloneOp(flat.ops[i]));
    for (const p of pulseAt[t]) out.add(p.gate, p.qubit);
    schedule.push({ step: t, ops: (steps[t] || []).slice(), pulses: pulseAt[t].slice() });
  }
  // XY4 multiplies the state by −1 per sequence: keep the unitary identical.
  const signFlips = name === 'XY4' ? sequencesInserted : 0;
  out.phase = signFlips % 2 ? (typeof flat.phase === 'number' ? flat.phase + Math.PI : `(${flat.phase})+pi`) : flat.phase;
  return { circuit: out, sequence: name, steps: total, pulses, windows, schedule };
}

// ═════════════════════════════════════════════════════════════════════════════
// Symmetry verification (post-selection)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Keep only the outcomes that satisfy a predicate.
 * @param {Record<string, number>} counts  @param {(key: string) => boolean} predicate
 * @returns {{counts: Record<string, number>, kept: number, discarded: number, total: number, keptFraction: number}}
 */
export function postSelect(counts, predicate) {
  const out = {};
  let kept = 0, total = 0;
  for (const [raw, k] of Object.entries(counts)) {
    const key = cleanKey(raw);
    total += k;
    if (predicate(key)) { out[key] = (out[key] || 0) + k; kept += k; }
  }
  return { counts: out, kept, discarded: total - kept, total, keptFraction: total > 0 ? kept / total : 0 };
}

/**
 * Symmetry verification for circuits that conserve a parity: discard shots whose parity over the
 * chosen classical bits differs from the expected one.
 * @param {{bits?: number[], parity?: 0|1}} [opts] default: all bits, even parity
 * @returns {{counts: Record<string, number>, kept: number, discarded: number, total: number,
 *   keptFraction: number, parity: number, bits: number[]|null}}
 */
export function postSelectParity(counts, opts = {}) {
  const want = opts.parity ?? 0;
  if (want !== 0 && want !== 1) throw new MitigationError('postSelectParity: parity must be 0 or 1.');
  const bits = opts.bits || null;
  const result = postSelect(counts, (key) => {
    let ones = 0;
    if (bits) { for (const b of bits) { if (b < 0 || b >= key.length) throw new MitigationError(`postSelectParity: bit ${b} is outside the ${key.length}-bit outcomes.`); if (key[key.length - 1 - b] === '1') ones++; } }
    else for (const ch of key) if (ch === '1') ones++;
    return (ones & 1) === want;
  });
  return { ...result, parity: want, bits };
}
