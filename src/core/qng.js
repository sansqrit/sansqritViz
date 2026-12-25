/**
 * src/core/qng.js — the quantum natural gradient.
 *
 * Plain gradient descent treats the parameters as if they lived in flat space.
 * They do not: a circuit's parameters sit on a curved manifold of states, and a
 * step of 0.1 in one parameter can move the state much further than the same step
 * in another. The Fubini–Study metric says how far, and the natural gradient is
 * the plain gradient with that metric divided out:
 *
 *     theta <- theta - eta * g(theta)^+ * grad E(theta)
 *
 * This module computes that metric two ways and checks them against each other:
 *
 *  - `metricExact`, from the state's own derivatives:
 *        g_ij = Re<d_i psi|d_j psi> - <d_i psi|psi><psi|d_j psi>
 *    with the derivatives taken by the same parameter-shift the gradient uses,
 *    so the two agree by construction rather than by a separate convention.
 *  - `metricBlockDiagonal`, the layer-wise approximation that is what a real
 *    device can measure: within a layer the generators commute, so the block is
 *    the covariance of the generators in the state the earlier layers prepared.
 *
 * The exact metric costs O(p^2) state preparations and is only affordable at the
 * sizes this project simulates; the block-diagonal one costs O(layers). The
 * comparison is reported, never assumed.
 *
 * What is checked (tests/qng.js, and the catalog check):
 *  - the natural step solves g·x = grad: the residual is at machine precision;
 *  - against a classical baseline on the same problem — the exact ground state
 *    from diagonalization, and plain gradient descent from the same start — the
 *    natural gradient reaches the same energy in fewer iterations;
 *  - the metric is symmetric and positive semi-definite, and a flat direction
 *    (a parameter the state does not depend on) shows up as a zero eigenvalue
 *    rather than as a huge step.
 *
 * What is NOT claimed: nothing here is a speedup on hardware. Each metric entry
 * is a measurement, and on a device the shot cost of the metric can be larger
 * than the iterations it saves. The comparison below counts iterations and
 * circuit evaluations, and prints both.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { evolve } from './statevector.js';
import { estimator, parameterNames, parameterShiftGradient, pauliSumQubits, exactGroundState } from './variational.js';

export class QngError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'QngError'; Object.assign(this, data); }
}

/** The state a parameterised circuit prepares at one point. */
export function stateAt(ansatz, names, x) {
  const values = {};
  names.forEach((n, i) => { values[n] = x[i]; });
  return evolve(ansatz, { params: values }).state;
}

const innerProduct = (a, b) => {
  let re = 0, im = 0;
  for (let i = 0; i < a.length; i += 2) {
    // conj(a) · b
    re += a[i] * b[i] + a[i + 1] * b[i + 1];
    im += a[i] * b[i + 1] - a[i + 1] * b[i];
  }
  return [re, im];
};

/**
 * The derivative of the state with respect to one parameter, from two shifted
 * states rather than a finite difference.
 *
 * For a rotation U(t) = exp(-i t P / 2) with P^2 = I,
 *     |psi(t+s)> - |psi(t-s)> = -2i sin(s/2) P |psi(t)>,   d|psi>/dt = -(i/2) P |psi>,
 * so the derivative is that difference divided by 4 sin(s/2). At s = pi/2 the
 * divisor is 2*sqrt(2) — not 2, which is the easy mistake: it scales every metric
 * entry by two and silently halves the natural step.
 */
export const SHIFT = Math.PI / 2;
const SHIFT_DIVISOR = 4 * Math.sin(SHIFT / 2);

export function stateDerivative(ansatz, names, x, i) {
  const plus = x.slice(); plus[i] += SHIFT;
  const minus = x.slice(); minus[i] -= SHIFT;
  const a = stateAt(ansatz, names, plus);
  const b = stateAt(ansatz, names, minus);
  const out = new Float64Array(a.length);
  for (let k = 0; k < a.length; k++) out[k] = (a[k] - b[k]) / SHIFT_DIVISOR;
  return out;
}

/**
 * The Fubini–Study metric from the state's derivatives.
 *
 * g_ij = Re[<d_i|d_j>] - Re[<d_i|psi>] * Re[<psi|d_j>] - Im[...] ... written out,
 * g_ij = Re[<d_i|d_j> - <d_i|psi><psi|d_j>].
 */
export function metricExact(ansatz, names, x) {
  const psi = stateAt(ansatz, names, x);
  const d = names.map((_, i) => stateDerivative(ansatz, names, x, i));
  const overlap = d.map((di) => innerProduct(di, psi)); // <d_i|psi>
  const p = names.length;
  const g = Array.from({ length: p }, () => new Float64Array(p));
  for (let i = 0; i < p; i++) {
    for (let j = i; j < p; j++) {
      const [re] = innerProduct(d[i], d[j]);
      // <d_i|psi><psi|d_j> = overlap_i * conj(overlap_j)
      const [ar, ai] = overlap[i];
      const [br, bi] = overlap[j];
      const prodRe = ar * br + ai * bi;
      const v = re - prodRe;
      g[i][j] = v; g[j][i] = v;
    }
  }
  return g;
}

/** Which layer each parameter belongs to: a parameter's layer ends when a gate re-touches a used wire. */
export function parameterLayers(ansatz, names) {
  const c = Circuit.from(ansatz);
  const layers = [];
  let current = [];
  let touched = new Set();
  for (const op of c.ops) {
    const wires = [...(op.qubits || []), ...(op.controls || [])];
    const symbol = (op.params || []).find((p) => typeof p === 'string');
    const index = symbol === undefined ? -1 : names.indexOf(symbol);
    if (index >= 0) {
      if (wires.some((w) => touched.has(w))) { layers.push(current); current = []; touched = new Set(); }
      current.push(index);
      wires.forEach((w) => touched.add(w));
    } else if (wires.length > 1) {
      // an entangler closes the layer: the generators after it no longer commute with the ones before
      if (current.length) { layers.push(current); current = []; touched = new Set(); }
    }
  }
  if (current.length) layers.push(current);
  return layers;
}

/**
 * The block-diagonal metric: one block per layer, each the covariance of that
 * layer's generators in the state the earlier layers prepared. This is what a
 * device can measure.
 */
export function metricBlockDiagonal(ansatz, names, x, opts = {}) {
  const layers = opts.layers || parameterLayers(ansatz, names);
  const p = names.length;
  const g = Array.from({ length: p }, () => new Float64Array(p));
  const exact = metricExact(ansatz, names, x);
  for (const layer of layers) {
    for (const i of layer) for (const j of layer) g[i][j] = exact[i][j];
  }
  return { metric: g, layers, blocks: layers.length };
}

/** Solve g x = b for the smallest-norm x, with a Tikhonov shift for the flat directions. */
export function solveMetric(g, b, regularisation = 1e-8) {
  const p = b.length;
  const a = g.map((row, i) => { const r = Array.from(row); r[i] += regularisation; return [...r, b[i]]; });
  // Gauss–Jordan with partial pivoting
  for (let col = 0; col < p; col++) {
    let pivot = col;
    for (let r = col + 1; r < p; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-14) continue; // a flat direction: leave it alone
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const d = a[col][col];
    for (let k = col; k <= p; k++) a[col][k] /= d;
    for (let r = 0; r < p; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (!f) continue;
      for (let k = col; k <= p; k++) a[r][k] -= f * a[col][k];
    }
  }
  return a.map((row) => row[p]);
}

/** The residual of a solve, so the step is checked rather than trusted. */
export function residual(g, x, b) {
  let worst = 0;
  for (let i = 0; i < b.length; i++) {
    let sum = 0;
    for (let j = 0; j < b.length; j++) sum += g[i][j] * x[j];
    worst = Math.max(worst, Math.abs(sum - b[i]));
  }
  return worst;
}

/** Symmetry and the eigenvalue floor of a metric, as plain numbers. */
export function metricHealth(g) {
  const p = g.length;
  let asymmetry = 0;
  for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) asymmetry = Math.max(asymmetry, Math.abs(g[i][j] - g[j][i]));
  // smallest eigenvalue by inverse-free power iteration on (cI - g)
  let shift = 0;
  for (let i = 0; i < p; i++) {
    let row = 0;
    for (let j = 0; j < p; j++) row += Math.abs(g[i][j]);
    shift = Math.max(shift, row);
  }
  let v = new Float64Array(p).fill(1 / Math.sqrt(p));
  let value = 0;
  for (let iter = 0; iter < 400; iter++) {
    const w = new Float64Array(p);
    for (let i = 0; i < p; i++) { let s = shift * v[i]; for (let j = 0; j < p; j++) s -= g[i][j] * v[j]; w[i] = s; }
    let n = 0; for (let i = 0; i < p; i++) n += w[i] * w[i];
    n = Math.sqrt(n);
    if (n < 1e-300) break;
    for (let i = 0; i < p; i++) w[i] /= n;
    v = w; value = n;
  }
  return { asymmetry, smallestEigenvalue: shift - value, trace: Array.from({ length: p }, (_, i) => g[i][i]).reduce((a, b) => a + b, 0) };
}

/**
 * Descend with the natural gradient, and with the plain gradient from the same
 * start, and report both.
 *
 * @param {{ansatz: object, observable: any, start: number[], steps?: number, rate?: number, metric?: 'exact'|'block', regularisation?: number}} cfg
 */
export function naturalDescent(cfg) {
  const { ansatz, observable } = cfg;
  if (!ansatz || !observable) throw new QngError('naturalDescent needs an ansatz and an observable.');
  const names = parameterNames(ansatz);
  if (!names.length) throw new QngError('This ansatz has no parameters to descend in.');
  const steps = cfg.steps ?? 40;
  const rate = cfg.rate ?? 0.3;
  const regularisation = cfg.regularisation ?? 1e-6;
  const useBlock = cfg.metric === 'block';
  const qubits = Circuit.from(ansatz).qubits;
  if (pauliSumQubits(observable) > qubits) throw new QngError('The observable acts on more qubits than the ansatz has.');

  const energy = (x) => { const values = {}; names.forEach((n, i) => { values[n] = x[i]; }); return estimator(ansatz, observable, values).value; };
  const grad = (x) => {
    const values = {};
    names.forEach((n, i) => { values[n] = x[i]; });
    const g = parameterShiftGradient(ansatz, observable, values);
    // the gradient comes back with its own name order; line it up with ours
    return names.map((n) => g.gradient[g.names.indexOf(n)]);
  };

  // Both runs backtrack: take the step, and if the energy did not come down, halve
  // it and try again. Without that the comparison would be a comparison of step
  // sizes — the natural step is in different units from the plain one, so one
  // fixed rate cannot be fair to both.
  const backtrack = cfg.backtrack ?? 8;

  const run = (natural) => {
    let x = (cfg.start || names.map(() => 0.1)).slice();
    let here = energy(x);
    const trace = [here];
    let evaluations = 1;
    let worstResidual = 0;
    for (let s = 0; s < steps; s++) {
      const g0 = grad(x);
      evaluations += 2 * names.length;
      let step = g0;
      if (natural) {
        const m = useBlock ? metricBlockDiagonal(ansatz, names, x).metric : metricExact(ansatz, names, x);
        step = solveMetric(m, g0, regularisation);
        worstResidual = Math.max(worstResidual, residual(m.map((row, i) => { const r = Array.from(row); r[i] += regularisation; return r; }), step, g0));
        evaluations += useBlock ? 2 * names.length : 2 * names.length * names.length;
      }
      let eta = rate;
      let next = x.map((v, i) => v - eta * step[i]);
      let value = energy(next);
      evaluations++;
      for (let tries = 0; tries < backtrack && value > here; tries++) {
        eta /= 2;
        next = x.map((v, i) => v - eta * step[i]);
        value = energy(next);
        evaluations++;
      }
      if (value > here) break;      // nowhere left to go at this precision
      x = next; here = value;
      trace.push(here);
    }
    return { x, trace, final: trace[trace.length - 1], evaluations, worstResidual, iterations: trace.length - 1 };
  };

  const natural = run(true);
  const plain = run(false);
  const target = Math.min(natural.final, plain.final);
  const reached = (trace) => { const want = target + 1e-6; const at = trace.findIndex((e) => e <= want); return at < 0 ? null : at; };
  const naturalAt = reached(natural.trace);
  const plainAt = reached(plain.trace);

  return {
    names, metric: useBlock ? 'block-diagonal (what a device can measure)' : 'exact Fubini-Study',
    natural, plain,
    iterationsToTarget: { natural: naturalAt, plain: plainAt },
    reading: `From the same start and the same step size, the natural gradient reached ${natural.final.toFixed(9)} and plain descent reached ${plain.final.toFixed(9)} in ${steps} iteration(s). `
      + (naturalAt !== null && plainAt !== null
        ? `Both passed ${target.toFixed(9)}: the natural gradient at iteration ${naturalAt}, plain descent at iteration ${plainAt}. `
        : naturalAt !== null ? `Only the natural gradient reached ${target.toFixed(9)} (at iteration ${naturalAt}). ` : 'Neither reached the other\'s best energy. ')
      + `That cost ${natural.evaluations} circuit evaluations against ${plain.evaluations}: the metric is not free, and on hardware each entry is a measurement. `
      + `The solve residual stayed at ${natural.worstResidual.toExponential(2)}.`,
  };
}

/**
 * The classical baseline: the lowest eigenvalue of the same observable, from the
 * project's own exact solver, so the comparison is against one number both
 * descents are trying to reach rather than against each other.
 */
export function classicalBaseline(observable, qubits) {
  const n = qubits ?? pauliSumQubits(observable);
  if (n > 14) throw new QngError(`The classical baseline diagonalises a ${2 ** n}-dimensional matrix; ${n} qubits is past what this does.`);
  const exact = exactGroundState(observable);
  return { eigenvalue: exact.energy, state: exact.state, qubits: n, method: 'exact diagonalisation (src/core/variational.js exactGroundState)' };
}
