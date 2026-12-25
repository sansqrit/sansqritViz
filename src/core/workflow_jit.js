/**
 * src/core/workflow_jit.js — compile a whole variational workflow once, then run it warm.
 *
 * A variational run evaluates the same circuit on the same observable a few
 * hundred times with different numbers in it. Done eagerly, every evaluation
 * re-parses the circuit, re-binds its expressions, re-groups the observable and
 * allocates a fresh state vector. `compileWorkflow` does all of that once and
 * hands back a plan whose `energy(x)` and `gradient(x)` only do the work that
 * actually depends on x:
 *
 *   • the operation list is resolved once, into (targets, controls, matrix) form;
 *   • every matrix that does not depend on a parameter is resolved once and kept;
 *   • every matrix that does is looked up in a block cache keyed by its numbers,
 *     so a repeated angle — and an optimiser repeats a great many — is a lookup
 *     rather than a trig call and an allocation;
 *   • the observable's commuting groups and Pauli masks are computed once;
 *   • the state vector is one reused buffer, written in place per evaluation.
 *
 * The plan is exact: it is the same arithmetic in a different order, and
 * `compareEager` checks every energy against the eager path rather than trusting
 * that claim. The timings it reports are measured here, on this machine, at this
 * size — they are not a benchmark of anything else.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef, resolveOp } from './gates.js';
import { evalParam, freeSymbols } from './expr.js';
import { applyK, expectation } from './statevector.js';
import { estimator, pauliSumQubits, VariationalError } from './variational.js';

export class JitError extends Error {
  constructor(message) { super(message); this.name = 'JitError'; }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * A cache of resolved gate matrices, keyed by the gate and its numbers.
 *
 * The key is the exact numbers, written out — not rounded — so a hit returns
 * the matrix the same call would have built, never an approximation of it.
 */
export function blockCache(opts = {}) {
  const limit = opts.limit ?? 4096;
  const store = new Map();
  let hits = 0, misses = 0, evicted = 0;
  return {
    /** @param {string} gate @param {number[]} params @param {() => Float64Array} build */
    get(gate, params, build) {
      const key = `${gate}(${params.join(',')})`;
      const found = store.get(key);
      if (found) { hits++; store.delete(key); store.set(key, found); return found; }   // move to the end: least-recently-used first out
      misses++;
      const made = build();
      store.set(key, made);
      if (store.size > limit) { const oldest = store.keys().next().value; store.delete(oldest); evicted++; }
      return made;
    },
    get stats() {
      let bytes = 0;
      for (const m of store.values()) bytes += m.byteLength ?? m.length * 8;
      return { hits, misses, entries: store.size, evicted, bytes, hitRate: hits + misses ? hits / (hits + misses) : 0 };
    },
    clear() { store.clear(); hits = 0; misses = 0; evicted = 0; },
  };
}

/** Resolve one op into the form the inner loop wants: targets, control mask, matrix. */
function plannedOp(op, n, names, cache) {
  const g = gateDef(op.gate);
  if (g.kind === 'barrier' || g.kind === 'delay') return null;
  if (g.kind !== 'unitary' || op.cond) throw new JitError(`compileWorkflow needs a static unitary circuit: "${op.gate}" cannot be compiled into a variational plan.`);
  const symbols = new Set();
  for (const p of op.params || []) if (typeof p !== 'number') for (const s of freeSymbols(p)) symbols.add(s);
  const varying = [...symbols].filter((s) => names.includes(s));
  if (symbols.size && !varying.length) throw new JitError(`op "${op.gate}" uses symbol(s) ${[...symbols].join(', ')} that are not parameters of this workflow`);
  // resolveOp is the authority on which qubits are targets and which are controls: a "cx"
  // carries its control in the gate definition, not in op.controls, and reading the wrong
  // one silently applies the gate to the wrong wire.
  const numeric = { ...op, params: (op.params || []).map((p) => (typeof p === 'number' ? p : 0)) };
  const { targets, controls } = resolveOp(numeric);
  let cmask = 0;
  for (const q of controls) cmask |= 1 << q;
  if (!varying.length) {
    // a constant expression such as "pi/2" is worked out once, here, rather than on every call
    const fixed = (op.params || []).map((p) => (typeof p === 'number' ? p : evalParam(p, {})));
    return { targets, cmask, matrix: resolveOp({ ...op, params: fixed }).u, varying: null, exprs: null, gate: op.gate };
  }
  const shape = { gate: op.gate, qubits: op.qubits, controls: op.controls };
  return {
    targets, cmask, matrix: null, gate: op.gate,
    varying,
    exprs: (op.params || []),
    build(values) {
      const numbers = this.exprs.map((p) => (typeof p === 'number' ? p : evalParam(p, values)));
      return cache.get(this.gate, numbers, () => resolveOp({ ...shape, params: numbers }).u);
    },
  };
}

/**
 * Compile a workflow (one circuit, one observable) into a reusable plan.
 *
 * @param {{ansatz: object, observable: object, params?: string[], cache?: object}} cfg
 */
export function compileWorkflow(cfg) {
  const t0 = now();
  const circuit = Circuit.from(cfg.ansatz);
  circuit.validate();
  const terms = cfg.observable, n = pauliSumQubits(cfg.observable);
  if (n !== circuit.qubits) throw new JitError(`The observable acts on ${n} qubits and the ansatz on ${circuit.qubits}.`);
  const names = cfg.params || circuit.parameters();
  if (!names.length) throw new JitError('This workflow has no parameters, so there is nothing for an optimiser to vary and nothing to gain from compiling it.');
  const cache = cfg.cache || blockCache();
  const ops = [];
  for (const op of circuit.ops) {
    const planned = plannedOp(op, n, names, cache);
    if (planned) ops.push(planned);
  }
  const dim = 1 << n;
  const scratch = new Float64Array(2 * dim);
  const phase = circuit.phase || 0;
  const compileMs = now() - t0;
  let evaluations = 0, warmMs = 0;

  const stateAt = (x) => {
    scratch.fill(0);
    scratch[0] = 1;
    for (const op of ops) {
      const m = op.matrix || op.build(x);
      applyK(scratch, n, op.targets, m, op.cmask);
    }
    if (phase) {
      const cr = Math.cos(phase), ci = Math.sin(phase);
      for (let i = 0; i < scratch.length; i += 2) {
        const re = scratch[i], im = scratch[i + 1];
        scratch[i] = re * cr - im * ci; scratch[i + 1] = re * ci + im * cr;
      }
    }
    return scratch;
  };

  const asValues = (x) => {
    if (Array.isArray(x) || ArrayBuffer.isView(x)) {
      if (x.length !== names.length) throw new JitError(`This plan has ${names.length} parameter(s) and was given ${x.length}.`);
      return Object.fromEntries(names.map((name, i) => [name, x[i]]));
    }
    return x;
  };

  return {
    names, qubits: n, operations: ops.length, compileMs, cache,
    /** The energy at x, with everything that does not depend on x already done. */
    energy(x) {
      const t = now();
      const value = expectation(stateAt(asValues(x)), n, terms);
      warmMs += now() - t; evaluations++;
      return value;
    },
    /** The parameter-shift gradient, reusing the same plan for all 2k evaluations. */
    gradient(x) {
      const values = asValues(x);
      const out = new Float64Array(names.length);
      names.forEach((name, i) => {
        const plus = { ...values, [name]: values[name] + Math.PI / 2 };
        const minus = { ...values, [name]: values[name] - Math.PI / 2 };
        out[i] = (this.energy(plus) - this.energy(minus)) / 2;
      });
      return out;
    },
    /** The state itself, copied out so the caller cannot scribble on the scratch buffer. */
    state(x) { return Float64Array.from(stateAt(asValues(x))); },
    get stats() {
      return {
        evaluations, compileMs, warmMs,
        perEvaluationMs: evaluations ? warmMs / evaluations : 0,
        cache: cache.stats,
      };
    },
  };
}

/** The eager path, for comparison: a fresh estimator call per evaluation. */
export function eagerEnergy(cfg) {
  const names = cfg.params || Circuit.from(cfg.ansatz).parameters();
  let evaluations = 0, ms = 0;
  return {
    names,
    energy(x) {
      const values = Array.isArray(x) || ArrayBuffer.isView(x) ? Object.fromEntries(names.map((nm, i) => [nm, x[i]])) : x;
      const t = now();
      const value = estimator(cfg.ansatz, cfg.observable, values).value;
      ms += now() - t; evaluations++;
      return value;
    },
    get stats() { return { evaluations, ms, perEvaluationMs: evaluations ? ms / evaluations : 0 }; },
  };
}

/**
 * Run the same sweep both ways and report the difference — in the answers (which
 * should be none) and in the time (which is the point).
 *
 * @param {{ansatz, observable, points?: number[][], evaluations?: number, seed?: number}} cfg
 */
export function compareEager(cfg) {
  const plan = compileWorkflow(cfg);
  const eager = eagerEnergy({ ...cfg, params: plan.names });
  const k = plan.names.length;
  const points = cfg.points || Array.from({ length: cfg.evaluations ?? 120 }, (_, i) =>
    Array.from({ length: k }, (_, j) => 0.37 * ((i + 1) * (j + 2) % 17) - 1.1));
  let worst = 0;
  for (const x of points) {
    const a = plan.energy(x), b = eager.energy(x);
    worst = Math.max(worst, Math.abs(a - b));
  }
  const compiled = plan.stats, plain = eager.stats;
  const perCallSaving = plain.perEvaluationMs - compiled.perEvaluationMs;
  const breakEven = perCallSaving > 0 ? compiled.compileMs / perCallSaving : Infinity;
  return {
    agree: worst < 1e-9,
    worstDifference: worst,
    evaluations: points.length,
    compiled, eager: plain,
    coldMs: compiled.compileMs,
    warmPerCallMs: compiled.perEvaluationMs,
    eagerPerCallMs: plain.perEvaluationMs,
    speedup: compiled.perEvaluationMs > 0 ? plain.perEvaluationMs / compiled.perEvaluationMs : null,
    breakEvenEvaluations: Number.isFinite(breakEven) ? Math.ceil(breakEven) : null,
    reading: worst < 1e-9
      ? `Same energies to ${worst.toExponential(1)} over ${points.length} evaluations. Compiling cost ${compiled.compileMs.toFixed(2)} ms once; after that an evaluation took ${compiled.perEvaluationMs.toFixed(3)} ms against ${plain.perEvaluationMs.toFixed(3)} ms eager (×${(plain.perEvaluationMs / Math.max(compiled.perEvaluationMs, 1e-9)).toFixed(2)}), so it pays for itself after ${Number.isFinite(breakEven) ? Math.ceil(breakEven) : 'never: the compiled path is not faster here'}${Number.isFinite(breakEven) ? ' evaluation(s)' : ''}. Matrix-block cache: ${(100 * compiled.cache.hitRate).toFixed(1)}% of ${compiled.cache.hits + compiled.cache.misses} lookups were hits.`
      : `The compiled plan disagreed with the eager path by ${worst.toExponential(2)} — that is a bug, not a trade-off.`,
  };
}

/** Minimise with the compiled plan, reporting what the compilation bought. */
export function optimizeCompiled(cfg) {
  const plan = compileWorkflow(cfg);
  const x = Float64Array.from(cfg.initial || new Array(plan.names.length).fill(0.1));
  const maxIterations = cfg.maxIterations ?? 200, step = cfg.step ?? 0.3, tolerance = cfg.tolerance ?? 1e-10;
  const history = [];
  let energy = plan.energy(x), rate = step;
  for (let iter = 0; iter < maxIterations; iter++) {
    const g = plan.gradient(x);
    const trial = Float64Array.from(x);
    for (let i = 0; i < x.length; i++) trial[i] -= rate * g[i];
    const next = plan.energy(trial);
    if (next < energy) { x.set(trial); const improvement = energy - next; energy = next; history.push({ iter, energy }); rate = Math.min(rate * 1.2, 2); if (improvement < tolerance) break; }
    else { rate /= 2; if (rate < 1e-12) break; }
  }
  return { energy, x: Array.from(x), parameters: Object.fromEntries(plan.names.map((nm, i) => [nm, x[i]])), history, stats: plan.stats, plan };
}

export { VariationalError };
