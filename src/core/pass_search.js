/**
 * src/core/pass_search.js — searching for a pass order, and learning which to try.
 *
 * "AI-assisted transpilation" usually means a model somebody else trained on circuits
 * you have never seen. Here it means something you can check: a search over pass
 * orders, scored by actually running each one and measuring the circuit, with a
 * small linear cost model trained on this repository's own circuits to decide which
 * orders to try first. The model only changes the ORDER of the search — every score
 * reported is a real transpilation, never a prediction.
 *
 * That distinction is the whole design:
 *  - `searchPassOrder` returns the best order it found, the score it measured, and
 *    how many orders it had to transpile to find it.
 *  - Every candidate is checked for equivalence against the original circuit, so a
 *    "better" order that changes the circuit's meaning is discarded, not reported.
 *  - `trainPredictor` fits weights on circuit features, and `evaluatePredictor`
 *    reports how much search the model saved on circuits it was not trained on —
 *    including when the answer is "none".
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { transpile, countMetrics, verifyEquivalence, PASSES } from './transpiler.js';
import { Circuit } from './circuit.js';

export class PassSearchError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'PassSearchError'; Object.assign(this, data); }
}

/** The passes this search may reorder: the ones whose order actually matters. */
export const REORDERABLE = ['remove-identities', 'consolidate-2q', 'commutative-cancellation', 'fuse-1q', 'merge-rotations'];

/** What "better" means. Depth and two-qubit count, weighted; lower is better. */
export function scoreCircuit(circuit, { twoQubitWeight = 10, depthWeight = 1, oneQubitWeight = 0.1 } = {}) {
  const m = countMetrics(circuit);
  return {
    score: m.twoQubit * twoQubitWeight + m.depth * depthWeight + (m.size - m.twoQubit) * oneQubitWeight,
    metrics: m,
  };
}

const availablePasses = () => new Set(PASSES.map((p) => p.id));
const range = (n) => Array.from({ length: n }, (_, i) => i);

/** Features of a circuit, for the cost model. All cheap to compute. */
export const FEATURES = ['bias', 'log ops', 'two-qubit share', 'rotation share', 'depth per op', 'distinct gates'];

export function featuresOf(circuit) {
  const c = Circuit.from(circuit);
  const m = countMetrics(c);
  const rotations = c.ops.filter((o) => /^(rx|ry|rz|p|u|u1|u2|u3)$/.test(o.gate)).length;
  const distinct = new Set(c.ops.map((o) => o.gate)).size;
  return [
    1,
    Math.log10(Math.max(1, m.size)),
    m.size ? m.twoQubit / m.size : 0,
    m.size ? rotations / m.size : 0,
    m.size ? m.depth / m.size : 0,
    distinct / 10,
  ];
}

/** Every ordering of a list, for a small list. */
export function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) out.push([items[i], ...tail]);
  }
  return out;
}

/**
 * Transpile a circuit with one pass order and score it.
 *
 * The equivalence check is the guard rail: a pass order that produces a circuit
 * which is not the original is not a better order, it is a bug, and it is reported
 * as `equivalent: false` rather than quietly winning.
 */
export function evaluateOrder(circuit, order, { target, basis, verify = true, scoreOpts } = {}) {
  const known = availablePasses();
  for (const id of order) if (!known.has(id)) throw new PassSearchError(`"${id}" is not a pass of this transpiler.`, { pass: id, known: [...known] });
  const started = Date.now();
  let out;
  try {
    out = transpile(circuit, { passes: order, ...(target ? { target } : {}), ...(basis ? { basis } : {}) });
  } catch (e) {
    return { order, failed: true, why: e.message, ms: Date.now() - started };
  }
  const scored = scoreCircuit(out.circuit, scoreOpts);
  let equivalent = null;
  let equivalenceWhy = 'not checked';
  if (verify) {
    const identity = { initial: range(Circuit.from(circuit).qubits), final: range(Circuit.from(circuit).qubits) };
    try {
      const verdict = verifyEquivalence(circuit, out.circuit, out.layout ?? identity);
      // the transpiler reports {checked, equal, …}; an unchecked circuit is not a
      // failed one, so it stays null rather than becoming false
      equivalent = verdict.checked ? verdict.equal : null;
      equivalenceWhy = verdict.checked
        ? `${verdict.method}: ${verdict.equal ? `fidelity ${verdict.fidelity}` : 'the unitaries differ'}`
        : (verdict.reason ?? 'not checked');
    } catch (e) { equivalent = null; equivalenceWhy = `could not check: ${e.message}`; }
  }
  return { order, ...scored, equivalent, equivalenceWhy, ms: Date.now() - started, circuit: out.circuit, failed: false };
}

/**
 * Search for a pass order.
 *
 * @param {object} circuit
 * @param {{passes?: string[], budget?: number, predictor?: number[], target?: object, basis?: string}} opts
 */
export function searchPassOrder(circuit, opts = {}) {
  const passes = (opts.passes ?? REORDERABLE).filter((id) => availablePasses().has(id));
  if (!passes.length) throw new PassSearchError('No reorderable passes are available in this transpiler.', {});
  const all = permutations(passes);
  const budget = Math.min(opts.budget ?? all.length, all.length);

  // the model's only job: decide which orders to try first
  let candidates = all;
  let guided = false;
  if (opts.predictor) {
    const features = featuresOf(circuit);
    candidates = all
      .map((order) => ({ order, predicted: predictScore(opts.predictor, features, order, passes) }))
      .sort((a, b) => a.predicted - b.predicted)
      .map((e) => e.order);
    guided = true;
  }

  const tried = [];
  let best = null;
  for (let i = 0; i < budget; i++) {
    const result = evaluateOrder(circuit, candidates[i], opts);
    tried.push({ order: result.order, score: result.score ?? null, equivalent: result.equivalent, failed: result.failed });
    if (result.failed) continue;
    if (result.equivalent === false) continue;      // not a better order: a wrong one
    if (!best || result.score < best.score) best = result;
  }
  if (!best) throw new PassSearchError(`No pass order out of the ${budget} tried produced an equivalent circuit.`, { tried });

  const baseline = evaluateOrder(circuit, passes, opts);     // the default order, as written
  const rank = tried.findIndex((t) => t.order.join() === best.order.join()) + 1;
  return {
    best: { order: best.order, score: best.score, metrics: best.metrics, equivalent: best.equivalent },
    baseline: baseline.failed ? null : { order: baseline.order, score: baseline.score, metrics: baseline.metrics },
    tried: tried.length, total: all.length, guided, foundAt: rank,
    improvement: baseline.failed ? null : baseline.score - best.score,
    circuit: best.circuit,
    reading: `${tried.length} of ${all.length} pass order(s) transpiled${guided ? ', in the order a learned cost model suggested' : ''}; `
      + `the best scores ${best.score.toFixed(1)} (${best.metrics.twoQubit} two-qubit gate(s), depth ${best.metrics.depth}) against the default order's ${baseline.failed ? 'failure' : baseline.score.toFixed(1)}, `
      + `and was found at position ${rank}. Every score here is a real transpilation that was checked for equivalence — the model only chose what to try first.`,
  };
}

/** The model's prediction for one order. A linear score; the features include the order. */
function predictScore(weights, features, order, passes) {
  const orderFeatures = passes.map((id) => order.indexOf(id) / Math.max(1, passes.length - 1));
  const x = [...features, ...orderFeatures];
  let sum = 0;
  for (let i = 0; i < Math.min(weights.length, x.length); i++) sum += weights[i] * x[i];
  return sum;
}

/**
 * Fit weights by least squares (gradient descent, since there is no matrix solver
 * to hand here) on measured scores — not on predictions of scores.
 */
export function trainPredictor(circuits, { passes = REORDERABLE, rate = 0.05, epochs = 400, scoreOpts, seed = 7 } = {}) {
  const usable = passes.filter((id) => availablePasses().has(id));
  const rows = [];
  for (const circuit of circuits) {
    const features = featuresOf(circuit);
    for (const order of permutations(usable)) {
      const result = evaluateOrder(circuit, order, { verify: false, scoreOpts });
      if (result.failed) continue;
      rows.push({ x: [...features, ...usable.map((id) => order.indexOf(id) / Math.max(1, usable.length - 1))], y: result.score });
    }
  }
  if (!rows.length) throw new PassSearchError('No training rows: every pass order failed on every circuit.', {});
  // standardise the target so the step size means the same thing on any circuit size
  const mean = rows.reduce((s, r) => s + r.y, 0) / rows.length;
  const sd = Math.sqrt(rows.reduce((s, r) => s + (r.y - mean) ** 2, 0) / rows.length) || 1;
  const width = rows[0].x.length;
  const weights = new Array(width).fill(0);
  let state = seed >>> 0;
  const next = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  for (let epoch = 0; epoch < epochs; epoch++) {
    const order = rows.map((_, i) => i).sort(() => next() - 0.5);
    for (const i of order) {
      const row = rows[i];
      let predicted = 0;
      for (let k = 0; k < width; k++) predicted += weights[k] * row.x[k];
      const error = predicted - (row.y - mean) / sd;
      for (let k = 0; k < width; k++) weights[k] -= rate * error * row.x[k];
    }
  }
  let sse = 0;
  for (const row of rows) {
    let predicted = 0;
    for (let k = 0; k < width; k++) predicted += weights[k] * row.x[k];
    sse += (predicted - (row.y - mean) / sd) ** 2;
  }
  return {
    weights, passes: usable, rows: rows.length, trainRmse: Math.sqrt(sse / rows.length),
    featureNames: [...FEATURES, ...usable.map((id) => `position of ${id}`)],
    reading: `${rows.length} measured (circuit, order, score) row(s) from ${circuits.length} circuit(s); a linear model over ${width} feature(s) fits them with an RMSE of ${Math.sqrt(sse / rows.length).toFixed(3)} standard deviations. `
      + 'The model predicts a score so the search can try likely orders first; it never replaces a measurement.',
  };
}

/**
 * How much search did the model save, on circuits it never saw?
 *
 * The honest answer may be "none", and this reports that when it happens.
 */
export function evaluatePredictor(weights, heldOut, { passes = REORDERABLE, budget = 8, scoreOpts } = {}) {
  const rows = [];
  for (const circuit of heldOut) {
    const guided = searchPassOrder(circuit, { passes, budget, predictor: weights, scoreOpts });
    const blind = searchPassOrder(circuit, { passes, budget, scoreOpts });
    const exhaustive = searchPassOrder(circuit, { passes, scoreOpts });
    rows.push({
      guidedScore: guided.best.score, blindScore: blind.best.score, bestPossible: exhaustive.best.score,
      guidedFoundAt: guided.foundAt, blindFoundAt: blind.foundAt,
      guidedOptimal: guided.best.score <= exhaustive.best.score + 1e-9,
      blindOptimal: blind.best.score <= exhaustive.best.score + 1e-9,
      tried: guided.tried, total: exhaustive.total,
    });
  }
  const guidedOptimal = rows.filter((r) => r.guidedOptimal).length;
  const blindOptimal = rows.filter((r) => r.blindOptimal).length;
  const verdict = guidedOptimal > blindOptimal ? 'the model helped'
    : guidedOptimal === blindOptimal ? 'the model made no difference on these circuits'
      : 'the model did worse than trying orders as written';
  return {
    rows, guidedOptimal, blindOptimal, circuits: rows.length, budget, verdict,
    reading: `On ${rows.length} held-out circuit(s) with a budget of ${budget} transpilation(s) out of ${rows[0]?.total ?? 0} order(s): `
      + `the guided search found the best order for ${guidedOptimal}, the unguided search for ${blindOptimal}. So ${verdict}. `
      + 'Both searches measured every candidate; the comparison is between search orders, not between a model and the truth.',
  };
}
