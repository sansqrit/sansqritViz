/**
 * src/core/optimize.js — decision problems: LP (two-phase simplex), MILP
 * (branch and bound), infeasibility explanation, QUBO/Ising modelling, simulated
 * annealing, QAOA, and the industry problem templates. Every template solves a
 * classical baseline first and verifies the answer independently of the solver.
 */
import { rng } from './linalg.js';

const EPS = 1e-9;
const now = () => (globalThis.performance ? performance.now() : Date.now());

// ── linear programming ──────────────────────────────────────────────────────
/**
 * Model: { sense: 'min'|'max', objective: {x: c}, constraints: [{ name, coeffs: {x: a}, op: '<='|'>='|'=', rhs }],
 *          integers: [names], bounds: { x: [lo, hi] } }   (default bounds [0, ∞); lo must be finite)
 */
export function solveLP(model) {
  const names = [...new Set([...Object.keys(model.objective || {}), ...model.constraints.flatMap(c => Object.keys(c.coeffs)), ...Object.keys(model.bounds || {})])];
  const lo = names.map(n => (model.bounds?.[n]?.[0] ?? 0));
  if (lo.some(v => !Number.isFinite(v))) throw new Error('lower bounds must be finite');
  const rows = [];
  for (const c of model.constraints) {
    const a = names.map(n => c.coeffs[n] || 0);
    rows.push({ a, op: c.op, b: c.rhs - a.reduce((s, v, i) => s + v * lo[i], 0) });
  }
  names.forEach((n, i) => { const hi = model.bounds?.[n]?.[1]; if (hi !== undefined && hi !== null && Number.isFinite(hi)) rows.push({ a: names.map((_, j) => (i === j ? 1 : 0)), op: '<=', b: hi - lo[i] }); });
  for (const r of rows) if (r.b < 0) { r.a = r.a.map(v => -v); r.b = -r.b; r.op = r.op === '<=' ? '>=' : r.op === '>=' ? '<=' : '='; }
  const n = names.length, m = rows.length;
  const nSlack = rows.filter(r => r.op !== '=').length, nArt = rows.filter(r => r.op !== '<=').length;
  const total = n + nSlack + nArt;
  const T = [], basis = [];
  let s = n, a = n + nSlack;
  for (const r of rows) {
    const row = new Float64Array(total + 1);
    r.a.forEach((v, i) => { row[i] = v; });
    row[total] = r.b;
    if (r.op === '<=') { row[s] = 1; basis.push(s++); }
    else { if (r.op === '>=') row[s++] = -1; row[a] = 1; basis.push(a++); }
    T.push(row);
  }
  let limit = total;
  const pivot = (pr, pc) => {
    const row = T[pr], p = row[pc];
    for (let j = 0; j <= total; j++) row[j] /= p;
    for (let i = 0; i < m; i++) { if (i === pr) continue; const f = T[i][pc]; if (Math.abs(f) > EPS) for (let j = 0; j <= total; j++) T[i][j] -= f * row[j]; }
    basis[pr] = pc;
  };
  const optimise = (cost) => {          // minimise cost·x with Bland's rule
    for (let it = 0; it < 20000; it++) {
      let pc = -1;
      for (let j = 0; j < limit; j++) {
        let red = cost[j];
        for (let i = 0; i < m; i++) red -= cost[basis[i]] * T[i][j];
        if (red < -1e-8) { pc = j; break; }
      }
      if (pc < 0) return 'optimal';
      let pr = -1, best = Infinity;
      for (let i = 0; i < m; i++) if (T[i][pc] > EPS) { const q = T[i][total] / T[i][pc]; if (q < best - EPS || (Math.abs(q - best) <= EPS && basis[i] < basis[pr])) { best = q; pr = i; } }
      if (pr < 0) return 'unbounded';
      pivot(pr, pc);
    }
    return 'iteration-limit';
  };
  if (nArt) {
    const c1 = new Float64Array(total);
    for (let j = n + nSlack; j < total; j++) c1[j] = 1;
    optimise(c1);
    const infeas = basis.reduce((v, b, i) => v + (b >= n + nSlack ? T[i][total] : 0), 0);
    if (infeas > 1e-7) return { status: 'infeasible' };
    for (let i = 0; i < m; i++) if (basis[i] >= n + nSlack) { const j = T[i].findIndex((v, k) => k < n + nSlack && Math.abs(v) > 1e-7); if (j >= 0) pivot(i, j); }
    limit = n + nSlack;
  }
  const sign = model.sense === 'max' ? -1 : 1;
  const cost = new Float64Array(total);
  names.forEach((nm, i) => { cost[i] = sign * (model.objective?.[nm] || 0); });
  const status = optimise(cost);
  if (status !== 'optimal') return { status };
  const x = lo.slice();
  basis.forEach((b, i) => { if (b < n) x[b] = lo[b] + T[i][total]; });
  const solution = Object.fromEntries(names.map((nm, i) => [nm, Math.abs(x[i]) < 1e-10 ? 0 : x[i]]));
  return { status: 'optimal', objective: names.reduce((v, nm) => v + (model.objective?.[nm] || 0) * solution[nm], 0), solution };
}

/** Best-first branch and bound over solveLP. */
export function solveMILP(model, opts = {}) {
  const t0 = now(), maxNodes = opts.maxNodes ?? 4000, maxMs = opts.maxMs ?? 15000;
  const ints = new Set(model.integers || []), max = model.sense === 'max';
  const better = (a, b) => (max ? a > b + 1e-9 : a < b - 1e-9);
  const root = solveLP(model);
  if (root.status !== 'optimal') return { status: root.status, nodes: 1, elapsedMs: now() - t0 };
  let best = null, nodes = 0;
  const queue = [{ bounds: model.bounds || {}, lp: root }];
  while (queue.length) {
    if (nodes >= maxNodes || now() - t0 > maxMs) break;
    queue.sort((a, b) => (max ? a.lp.objective - b.lp.objective : b.lp.objective - a.lp.objective));
    const node = queue.pop();
    nodes++;
    if (best && !better(node.lp.objective, best.objective)) continue;
    let frac = null, dist = 1e-6;
    for (const v of ints) { const x = node.lp.solution[v] ?? 0, f = Math.abs(x - Math.round(x)); if (f > dist) { dist = f; frac = v; } }
    if (!frac) { best = node.lp; for (const v of ints) if (v in best.solution) best.solution[v] = Math.round(best.solution[v]); continue; }
    const x = node.lp.solution[frac], [lo, hi] = node.bounds[frac] || [0, undefined];
    for (const b of [[lo, Math.floor(x)], [Math.ceil(x), hi]]) {
      if (b[1] !== undefined && b[0] > b[1]) continue;
      const bounds = { ...node.bounds, [frac]: b }, lp = solveLP({ ...model, bounds });
      if (lp.status === 'optimal' && (!best || better(lp.objective, best.objective))) queue.push({ bounds, lp });
    }
  }
  const open = queue.filter(q => !best || better(q.lp.objective, best.objective));
  if (!best) return { status: open.length ? 'node-limit' : 'infeasible', nodes, elapsedMs: now() - t0 };
  const bound = open.length ? (max ? Math.max(...open.map(q => q.lp.objective)) : Math.min(...open.map(q => q.lp.objective))) : best.objective;
  return { status: open.length ? 'feasible' : 'optimal', objective: best.objective, solution: best.solution, bound, gap: Math.abs(bound - best.objective), nodes, elapsedMs: now() - t0 };
}

/** Minimal set of constraints that cannot hold together (deletion filter). */
export function explainInfeasibility(model) {
  if (solveMILP(model).status !== 'infeasible') return { infeasible: false, conflict: [] };
  let keep = model.constraints.slice();
  for (const c of model.constraints) {
    const trial = keep.filter(x => x !== c);
    if (solveMILP({ ...model, constraints: trial }).status === 'infeasible') keep = trial;
  }
  return { infeasible: true, conflict: keep.map(c => ({ name: c.name, text: `${Object.entries(c.coeffs).map(([k, v]) => `${v === 1 ? '' : v + '·'}${k}`).join(' + ')} ${c.op} ${c.rhs}` })) };
}

/** Independent check of a solution against a model. */
export function verify(model, solution, tol = 1e-6) {
  const violations = [];
  for (const c of model.constraints) {
    const v = Object.entries(c.coeffs).reduce((s, [k, a]) => s + a * (solution[k] || 0), 0);
    if ((c.op === '<=' && v > c.rhs + tol) || (c.op === '>=' && v < c.rhs - tol) || (c.op === '=' && Math.abs(v - c.rhs) > tol)) violations.push(`${c.name}: ${v} ${c.op} ${c.rhs} is false`);
  }
  for (const k of model.integers || []) if (Math.abs((solution[k] || 0) - Math.round(solution[k] || 0)) > tol) violations.push(`${k} is not an integer`);
  return { ok: violations.length === 0, violations };
}

// ── QUBO / Ising ────────────────────────────────────────────────────────────
export class Qubo {
  constructor() { this.names = []; this.index = new Map(); this.offset = 0; this.linear = []; this.quad = new Map(); }
  v(name) { let i = this.index.get(name); if (i === undefined) { i = this.names.length; this.names.push(name); this.index.set(name, i); this.linear.push(0); } return i; }
  add(a, coeff) { this.linear[this.v(a)] += coeff; return this; }
  addQuad(a, b, coeff) {
    const i = this.v(a), j = this.v(b);
    if (i === j) { this.linear[i] += coeff; return this; }
    const k = i < j ? `${i},${j}` : `${j},${i}`;
    this.quad.set(k, (this.quad.get(k) || 0) + coeff); return this;
  }
  /** penalty · (Σ a_i x_i − rhs)² */
  equality(coeffs, rhs, penalty) {
    const e = Object.entries(coeffs);
    this.offset += penalty * rhs * rhs;
    e.forEach(([k, a], i) => {
      this.add(k, penalty * (a * a - 2 * a * rhs));
      for (let j = i + 1; j < e.length; j++) this.addQuad(k, e[j][0], 2 * penalty * a * e[j][1]);
    });
    return this;
  }
  /** Σ a_i x_i ≤ rhs with non-negative integer coefficients, using binary slack variables. */
  atMost(coeffs, rhs, penalty, label = 'slack') {
    if (!Number.isInteger(rhs) || Object.values(coeffs).some(a => !Number.isInteger(a) || a < 0)) throw new Error('atMost needs non-negative integer coefficients and right-hand side');
    const all = { ...coeffs };
    let rest = rhs, k = 0;
    while (rest > 0) { const w = Math.min(1 << k, rest); all[`${label}_${k}`] = w; rest -= w; k++; }
    return this.equality(all, rhs, penalty);
  }
  energy(bits) { let e = this.offset; for (let i = 0; i < this.names.length; i++) if (bits[i]) e += this.linear[i]; for (const [k, c] of this.quad) { const [i, j] = k.split(',').map(Number); if (bits[i] && bits[j]) e += c; } return e; }
  toIsing() {
    const n = this.names.length, hz = new Array(n).fill(0), J = {};
    let offset = this.offset;
    this.linear.forEach((c, i) => { offset += c / 2; hz[i] -= c / 2; });
    for (const [k, c] of this.quad) { const [i, j] = k.split(',').map(Number); offset += c / 4; hz[i] -= c / 4; hz[j] -= c / 4; J[k] = c / 4; }
    return { n, h: hz, J, offset, convention: 'x = (1 − z)/2' };
  }
  /** Energies of all 2^n assignments (n ≤ 20). */
  energies() {
    const n = this.names.length;
    if (n > 20) throw new Error(`exhaustive energies need ≤ 20 variables, model has ${n}`);
    const E = new Float64Array(2 ** n).fill(this.offset);
    const quad = [...this.quad].map(([k, c]) => [...k.split(',').map(Number), c]);
    for (let x = 0; x < E.length; x++) { let e = this.offset; for (let i = 0; i < n; i++) if (x >> i & 1) e += this.linear[i]; for (const [i, j, c] of quad) if ((x >> i) & (x >> j) & 1) e += c; E[x] = e; }
    return E;
  }
  describe() { return { variables: this.names.length, interactions: this.quad.size }; }
}

export function exactQubo(q) {
  const t0 = now(), E = q.energies();
  let best = 0; for (let x = 1; x < E.length; x++) if (E[x] < E[best]) best = x;
  return { solver: 'exhaustive', energy: E[best], bits: q.names.map((_, i) => (best >> i) & 1), proven: true, elapsedMs: now() - t0 };
}

export function anneal(q, opts = {}) {
  const t0 = now(), n = q.names.length, rand = rng(opts.seed ?? 1);
  const adj = Array.from({ length: n }, () => []);
  let scale = Math.max(1e-9, ...q.linear.map(Math.abs));
  for (const [k, c] of q.quad) { const [i, j] = k.split(',').map(Number); adj[i].push([j, c]); adj[j].push([i, c]); scale = Math.max(scale, Math.abs(c)); }
  const sweeps = opts.sweeps ?? 600, restarts = opts.restarts ?? 8;
  let best = null;
  for (let r = 0; r < restarts; r++) {
    const bits = Array.from({ length: n }, () => (rand() < 0.5 ? 1 : 0));
    let e = q.energy(bits);
    for (let s = 0; s < sweeps; s++) {
      const T = scale * 2 * Math.pow(0.001, s / sweeps);
      for (let t = 0; t < n; t++) {
        const i = Math.floor(rand() * n);
        let d = q.linear[i]; for (const [j, c] of adj[i]) if (bits[j]) d += c;
        if (bits[i]) d = -d;
        if (d <= 0 || rand() < Math.exp(-d / T)) { bits[i] ^= 1; e += d; if (!best || e < best.energy - 1e-12) best = { energy: e, bits: bits.slice() }; }
      }
    }
    if (!best || e < best.energy) best = { energy: e, bits: bits.slice() };
  }
  return { solver: 'simulated annealing', energy: q.energy(best.bits), bits: best.bits, proven: false, elapsedMs: now() - t0 };
}

/** QAOA on an exact statevector with the diagonal cost applied directly (≤ 16 variables). */
export function qaoa(q, opts = {}) {
  const t0 = now(), n = q.names.length, p = opts.layers ?? 2, shots = opts.shots ?? 512, rand = rng(opts.seed ?? 1);
  if (n > 16) throw new Error(`QAOA here is limited to 16 variables; the model has ${n}`);
  const E = q.energies(), N = E.length;
  let min = Infinity, max = -Infinity; for (const e of E) { if (e < min) min = e; if (e > max) max = e; }
  const C = E.map(e => (e - min) / (max - min || 1));
  const re = new Float64Array(N), im = new Float64Array(N);
  const run = (params) => {
    re.fill(1 / Math.sqrt(N)); im.fill(0);
    for (let l = 0; l < p; l++) {
      const g = params[2 * l], b = params[2 * l + 1];
      for (let x = 0; x < N; x++) { const c = Math.cos(g * C[x]), s = -Math.sin(g * C[x]), r = re[x]; re[x] = r * c - im[x] * s; im[x] = r * s + im[x] * c; }
      const c = Math.cos(b), s = Math.sin(b);
      for (let q2 = 0; q2 < n; q2++) {
        const bit = 1 << q2;
        for (let x = 0; x < N; x++) if (!(x & bit)) {
          const y = x | bit, ar = re[x], ai = im[x], br = re[y], bi = im[y];
          re[x] = c * ar + s * bi; im[x] = c * ai - s * br; re[y] = c * br + s * ai; im[y] = c * bi - s * ar;
        }
      }
    }
    let exp = 0; for (let x = 0; x < N; x++) exp += (re[x] * re[x] + im[x] * im[x]) * C[x];
    return exp;
  };
  let params = []; for (let l = 0; l < p; l++) params.push(2 * Math.PI * (l + 1) / (p + 1), 0.8 * (1 - l / (p + 1)));
  let value = run(params), evals = 1;
  for (let step = 1.0; step > 0.01; step *= 0.6) {
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < params.length; i++) for (const d of [step, -step]) {
      const trial = params.slice(); trial[i] += d; const v = run(trial); evals++;
      if (v < value - 1e-12) { value = v; params = trial; break; }
    }
  }
  run(params);
  const cdf = new Float64Array(N); let acc = 0; for (let x = 0; x < N; x++) { acc += re[x] * re[x] + im[x] * im[x]; cdf[x] = acc; }
  let best = -1, hits = 0, opt = 0;
  for (let x = 0; x < N; x++) if (E[x] <= min + 1e-9) opt += re[x] * re[x] + im[x] * im[x];
  for (let s = 0; s < shots; s++) {
    const r = rand() * acc; let lo = 0, hi = N - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] > r) hi = mid; else lo = mid + 1; }
    if (best < 0 || E[lo] < E[best]) { best = lo; hits = 1; } else if (lo === best) hits++;
  }
  return { solver: `QAOA p=${p} (simulated)`, energy: E[best], bits: q.names.map((_, i) => (best >> i) & 1), proven: false, probabilityOfOptimum: opt, randomGuessProbability: E.filter(e => e <= min + 1e-9).length / N, expectation: min + value * (max - min), evaluations: evals, bestSeen: hits, params, elapsedMs: now() - t0 };
}

// ── problem templates ───────────────────────────────────────────────────────
const sum = (a) => a.reduce((s, v) => s + v, 0);
const verdict = (classical, others, max) => {
  const rows = others.filter(Boolean).map(o => ({ ...o, gapToBaseline: o.objective === null ? null : (max ? classical - o.objective : o.objective - classical) }));
  const beat = rows.some(r => r.feasible && r.gapToBaseline < -1e-9);
  return { rows, verdict: beat ? 'A heuristic found a better objective than the classical baseline; check that the baseline ran to optimality.' : 'Keep the classical answer: no quantum or heuristic run improved on the baseline.' };
};
/** Run annealing (and QAOA when small) on a QUBO and score the decoded answers. */
function quboRuns(q, decode, opts) {
  const out = [];
  const score = (r) => { const d = decode(Object.fromEntries(q.names.map((n, i) => [n, r.bits[i]]))); return { solver: r.solver, objective: d.objective, feasible: d.feasible, elapsedMs: r.elapsedMs, probabilityOfOptimum: r.probabilityOfOptimum ?? null }; };
  out.push(score(anneal(q, opts)));
  if (opts.qaoa !== false && q.names.length <= 14) out.push(score(qaoa(q, { layers: opts.layers ?? 2, seed: opts.seed })));
  return out;
}

export function knapsack({ values, weights, capacity, names }, opts = {}) {
  if (values.length !== weights.length || !values.length) throw new Error('values and weights must have the same non-zero length');
  if (!Number.isInteger(capacity) || capacity < 0 || capacity > 1e6 || weights.some(w => !Number.isInteger(w) || w < 0)) throw new Error('weights and capacity must be non-negative integers (capacity ≤ 1,000,000)');
  if (values.length * (capacity + 1) > 5e7) throw new Error('instance too large for the exact dynamic programme');
  const t0 = now(), n = values.length, best = Array.from({ length: n + 1 }, () => new Float64Array(capacity + 1));
  for (let i = 1; i <= n; i++) for (let w = 0; w <= capacity; w++) best[i][w] = weights[i - 1] <= w ? Math.max(best[i - 1][w], best[i - 1][w - weights[i - 1]] + values[i - 1]) : best[i - 1][w];
  const chosen = []; for (let i = n, w = capacity; i > 0; i--) if (best[i][w] !== best[i - 1][w]) { chosen.unshift(i - 1); w -= weights[i - 1]; }
  const objective = best[n][capacity], ms = now() - t0;
  const q = new Qubo(), pen = Math.max(...values) + 1;
  values.forEach((v, i) => q.add(`x${i}`, -v));
  q.atMost(Object.fromEntries(weights.map((w, i) => [`x${i}`, w])), capacity, pen);
  const decode = (a) => { const s = values.map((_, i) => a[`x${i}`]); const w = sum(weights.map((x, i) => x * s[i])); return { objective: sum(values.map((x, i) => x * s[i])), feasible: w <= capacity }; };
  const verified = sum(chosen.map(i => weights[i])) <= capacity && Math.abs(sum(chosen.map(i => values[i])) - objective) < 1e-9;
  return { problem: 'knapsack', solver: 'dynamic programming (exact)', objective, sense: 'max', chosen: chosen.map(i => (names ? names[i] : `item ${i + 1}`)), weightUsed: sum(chosen.map(i => weights[i])), capacity, verified, elapsedMs: ms, qubo: q.describe(), ...verdict(objective, q.names.length <= 200 ? quboRuns(q, decode, opts) : [], true) };
}

export function maxcut({ edges, nodes }, opts = {}) {
  const n = nodes ?? Math.max(...edges.flat().filter((_, i) => true).map((x, i) => x)) + 1;
  const list = edges.map(e => [e[0], e[1], e[2] ?? 1]);
  const count = Math.max(n || 0, ...list.map(e => Math.max(e[0], e[1]) + 1));
  if (count > 200) throw new Error('at most 200 nodes');
  const q = new Qubo(); for (let i = 0; i < count; i++) q.v(`n${i}`);
  for (const [a, b, w] of list) { q.add(`n${a}`, -w); q.add(`n${b}`, -w); q.addQuad(`n${a}`, `n${b}`, 2 * w); }
  const base = count <= 20 ? exactQubo(q) : anneal(q, { ...opts, restarts: 30, sweeps: 2000 });
  const side = base.bits, objective = -base.energy;
  const check = sum(list.map(([a, b, w]) => (side[a] !== side[b] ? w : 0)));
  const others = count <= 20 ? quboRuns(q, (a) => ({ objective: sum(list.map(([x, y, w]) => (a[`n${x}`] !== a[`n${y}`] ? w : 0))), feasible: true }), opts) : [];
  return { problem: 'maxcut', solver: base.proven ? 'exhaustive search (exact)' : 'simulated annealing (not proven optimal)', sense: 'max', objective, partition: { left: side.map((b, i) => (b ? null : i)).filter(x => x !== null), right: side.map((b, i) => (b ? i : null)).filter(x => x !== null) }, verified: Math.abs(check - objective) < 1e-9, elapsedMs: base.elapsedMs, qubo: q.describe(), ...verdict(objective, others, true) };
}

/** Choose `select` assets maximising return − risk·(covariance), equal weights. */
export function portfolio({ assets, returns, covariance, select, risk = 0.5 }, opts = {}) {
  const n = returns.length;
  if (covariance.length !== n || covariance.some(r => r.length !== n)) throw new Error('covariance must be n×n');
  if (!(select >= 1 && select <= n)) throw new Error('select must be between 1 and the number of assets');
  const value = (s) => { const idx = s.map((x, i) => (x ? i : -1)).filter(i => i >= 0); return sum(idx.map(i => returns[i])) / select - risk * sum(idx.map(i => sum(idx.map(j => covariance[i][j])))) / (select * select); };
  const t0 = now();
  let combos = 1; for (let i = 0; i < select; i++) combos = (combos * (n - i)) / (i + 1);
  let best = null, proven = combos <= 2e6;
  if (proven) {
    const s = new Array(n).fill(0);
    const rec = (start, left) => { if (!left) { const v = value(s); if (!best || v > best.v) best = { v, s: s.slice() }; return; } for (let i = start; i <= n - left; i++) { s[i] = 1; rec(i + 1, left - 1); s[i] = 0; } };
    rec(0, select);
  }
  const ms = now() - t0;
  const q = new Qubo();
  for (let i = 0; i < n; i++) q.add(`a${i}`, -returns[i] / select + risk * covariance[i][i] / (select * select));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) q.addQuad(`a${i}`, `a${j}`, risk * (covariance[i][j] + covariance[j][i]) / (select * select));
  const pen = sum(returns.map(Math.abs)) / select + risk * Math.max(...covariance.flat().map(Math.abs)) + 1;
  q.equality(Object.fromEntries(returns.map((_, i) => [`a${i}`, 1])), select, pen);
  const decode = (a) => { const s = returns.map((_, i) => a[`a${i}`]); const feasible = sum(s) === select; return { objective: feasible ? value(s) : null, feasible }; };
  if (!proven) { const r = anneal(q, { ...opts, restarts: 30 }); const s = returns.map((_, i) => r.bits[i]); best = { v: value(s), s }; }
  return { problem: 'portfolio', solver: proven ? 'exhaustive search (exact)' : 'simulated annealing (not proven optimal)', sense: 'max', objective: best.v, chosen: best.s.map((x, i) => (x ? (assets ? assets[i] : `asset ${i + 1}`) : null)).filter(Boolean), verified: sum(best.s) === select && Math.abs(value(best.s) - best.v) < 1e-12, elapsedMs: ms, qubo: q.describe(), ...verdict(best.v, quboRuns(q, decode, opts), true), note: 'Research example on the data supplied; not investment advice.' };
}

/** Assign staff to shifts: cover demand, respect availability and max shifts, minimise cost. */
export function rostering({ staff, shifts }, opts = {}) {
  // staff: [{ name, cost, maxShifts, unavailable: [shiftName] }], shifts: [{ name, need }]
  const model = { sense: 'min', objective: {}, constraints: [], integers: [], bounds: {} };
  const key = (p, s) => `${p.name}@${s.name}`;
  for (const p of staff) for (const s of shifts) { const k = key(p, s); model.objective[k] = p.cost ?? 1; model.integers.push(k); model.bounds[k] = [0, (p.unavailable || []).includes(s.name) ? 0 : 1]; }
  for (const s of shifts) model.constraints.push({ name: `cover ${s.name}`, coeffs: Object.fromEntries(staff.map(p => [key(p, s), (p.unavailable || []).includes(s.name) ? 0 : 1])), op: '>=', rhs: s.need });
  for (const p of staff) model.constraints.push({ name: `max shifts of ${p.name}`, coeffs: Object.fromEntries(shifts.map(s => [key(p, s), 1])), op: '<=', rhs: p.maxShifts ?? shifts.length });
  const r = solveMILP(model, opts);
  if (!r.solution) return { problem: 'rostering', status: r.status, feasible: false, explanation: explainInfeasibility(model) };
  return { problem: 'rostering', solver: 'branch and bound over simplex', status: r.status, sense: 'min', objective: r.objective, gap: r.gap, assignments: shifts.map(s => ({ shift: s.name, need: s.need, staff: staff.filter(p => r.solution[key(p, s)] > 0.5).map(p => p.name) })), verified: verify(model, r.solution).ok, elapsedMs: r.elapsedMs, nodes: r.nodes };
}

/** Capacitated vehicle routing. Exact set-partition DP up to 12 customers, savings + 2-opt beyond. */
export function vehicleRouting({ depot, customers, capacity, vehicles }, opts = {}) {
  const t0 = now(), n = customers.length, pts = [depot, ...customers];
  const dist = pts.map(a => pts.map(b => Math.hypot(a.x - b.x, a.y - b.y)));
  const demand = customers.map(c => c.demand ?? 1), K = vehicles ?? n;
  if (demand.some(d => d > capacity)) throw new Error('a customer demand exceeds the vehicle capacity');
  const length = (r) => (r.length ? dist[0][r[0] + 1] + sum(r.slice(1).map((c, i) => dist[r[i] + 1][c + 1])) + dist[r[r.length - 1] + 1][0] : 0);
  // heuristic: Clarke–Wright savings then 2-opt
  let routes = customers.map((_, i) => [i]);
  const savings = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) savings.push([dist[i + 1][0] + dist[0][j + 1] - dist[i + 1][j + 1], i, j]);
  savings.sort((a, b) => b[0] - a[0]);
  for (const [, i, j] of savings) {
    const a = routes.find(r => r[r.length - 1] === i), b = routes.find(r => r[0] === j);
    if (a && b && a !== b && sum([...a, ...b].map(c => demand[c])) <= capacity) { a.push(...b); routes.splice(routes.indexOf(b), 1); }
  }
  routes = routes.map(r => {
    let best = r.slice(), improved = true;
    while (improved) { improved = false; for (let i = 0; i < best.length - 1; i++) for (let j = i + 1; j < best.length; j++) { const t = [...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)]; if (length(t) < length(best) - 1e-9) { best = t; improved = true; } } }
    return best;
  });
  const heuristic = { routes, distance: sum(routes.map(length)) };
  let exact = null;
  if (n <= 12) {
    const N = 1 << n, tsp = Array.from({ length: N }, () => new Float64Array(n).fill(Infinity)), par = Array.from({ length: N }, () => new Int8Array(n).fill(-1));
    const cost = new Float64Array(N).fill(Infinity), end = new Int8Array(N), load = new Float64Array(N);
    for (let i = 0; i < n; i++) tsp[1 << i][i] = dist[0][i + 1];
    for (let m = 1; m < N; m++) {
      for (let i = 0; i < n; i++) if (m >> i & 1) load[m] += demand[i];
      for (let i = 0; i < n; i++) {
        const v = tsp[m][i]; if (!Number.isFinite(v)) continue;
        if (load[m] <= capacity && v + dist[i + 1][0] < cost[m]) { cost[m] = v + dist[i + 1][0]; end[m] = i; }
        for (let j = 0; j < n; j++) if (!(m >> j & 1)) { const t = m | 1 << j, w = v + dist[i + 1][j + 1]; if (w < tsp[t][j]) { tsp[t][j] = w; par[t][j] = i; } }
      }
    }
    const layers = Math.min(K, n), part = [cost], choice = [null];
    for (let k = 1; k < layers; k++) {
      const prev = part[k - 1], cur = Float64Array.from(prev), ch = new Int32Array(N);
      for (let m = 1; m < N; m++) { const low = m & -m; for (let s = m; s > 0; s = (s - 1) & m) if ((s & low) && s !== m && cost[s] + prev[m ^ s] < cur[m]) { cur[m] = cost[s] + prev[m ^ s]; ch[m] = s; } }
      part.push(cur); choice.push(ch);
    }
    if (Number.isFinite(part[layers - 1][N - 1])) {
      const out = [];
      let m = N - 1, k = layers - 1;
      while (m) {
        const s = k > 0 && choice[k][m] ? choice[k][m] : (k > 0 ? 0 : m);
        if (!s) { k--; continue; }
        const r = []; let mm = s, i = end[s];
        while (i >= 0) { r.unshift(i); const p = par[mm][i]; mm ^= 1 << i; i = p; }
        out.push(r); m ^= s; k = Math.max(0, k - 1);
      }
      exact = { routes: out, distance: sum(out.map(length)) };
    } else return { problem: 'vehicleRouting', status: 'infeasible', feasible: false, explanation: { infeasible: true, conflict: [{ name: 'fleet', text: `total demand ${sum(demand)} cannot be packed into ${K} vehicle(s) of capacity ${capacity}` }] } };
  }
  const chosen = exact || heuristic;
  const visited = chosen.routes.flat().sort((a, b) => a - b);
  const verified = visited.length === n && visited.every((v, i) => v === i) && chosen.routes.every(r => sum(r.map(c => demand[c])) <= capacity) && chosen.routes.length <= K;
  return { problem: 'vehicleRouting', solver: exact ? 'set-partition dynamic programming (exact)' : 'savings + 2-opt heuristic (not proven optimal)', sense: 'min', objective: chosen.distance, routes: chosen.routes.map((r, i) => ({ vehicle: i + 1, stops: r.map(c => customers[c].name ?? `c${c + 1}`), load: sum(r.map(c => demand[c])), distance: length(r), path: r })), heuristicDistance: heuristic.distance, verified, elapsedMs: now() - t0, rows: [{ solver: 'savings + 2-opt', objective: heuristic.distance, feasible: heuristic.routes.length <= K, gapToBaseline: heuristic.distance - chosen.distance }] };
}

/** Job shop: jobs = [[{machine, duration}]]; branch and bound on the next operation to schedule. */
export function jobShop({ jobs, maxNodes = 400000 }) {
  const t0 = now();
  const total = sum(jobs.map(j => j.length));
  if (total > 60) throw new Error('at most 60 operations');
  let best = { makespan: Infinity, schedule: null }, nodes = 0, complete = true;
  const next = jobs.map(() => 0), jobFree = jobs.map(() => 0), mFree = {}, sched = [];
  const tail = jobs.map(j => { const t = new Array(j.length + 1).fill(0); for (let i = j.length - 1; i >= 0; i--) t[i] = t[i + 1] + j[i].duration; return t; });
  const rec = (span) => {
    if (++nodes > maxNodes) { complete = false; return; }
    if (sched.length === total) { if (span < best.makespan) best = { makespan: span, schedule: sched.slice() }; return; }
    let lb = span; const machineLoad = {};
    jobs.forEach((j, i) => { lb = Math.max(lb, jobFree[i] + tail[i][next[i]]); for (let k = next[i]; k < j.length; k++) machineLoad[j[k].machine] = (machineLoad[j[k].machine] || 0) + j[k].duration; });
    for (const m in machineLoad) lb = Math.max(lb, (mFree[m] || 0) + machineLoad[m]);
    if (lb >= best.makespan) return;
    const cand = [];
    jobs.forEach((j, i) => { if (next[i] < j.length) { const op = j[next[i]], start = Math.max(jobFree[i], mFree[op.machine] || 0); cand.push({ i, op, start, end: start + op.duration }); } });
    const first = cand.reduce((a, b) => (b.end < a.end ? b : a));
    for (const c of cand.filter(x => x.op.machine === first.op.machine && x.start < first.end).sort((a, b) => tail[b.i][next[b.i]] - tail[a.i][next[a.i]])) {
      const oj = jobFree[c.i], om = mFree[c.op.machine];
      next[c.i]++; jobFree[c.i] = c.end; mFree[c.op.machine] = c.end; sched.push({ job: c.i, step: next[c.i] - 1, machine: c.op.machine, start: c.start, end: c.end });
      rec(Math.max(span, c.end));
      sched.pop(); next[c.i]--; jobFree[c.i] = oj; mFree[c.op.machine] = om;
    }
  };
  rec(0);
  const s = best.schedule;
  const clash = (key) => s.some(a => s.some(b => a !== b && a[key] === b[key] && a.start < b.end && b.start < a.end));
  const order = s.every(o => o.step === 0 || s.find(p => p.job === o.job && p.step === o.step - 1).end <= o.start);
  return { problem: 'jobShop', solver: complete ? 'branch and bound (exact)' : 'branch and bound (node limit reached; not proven optimal)', sense: 'min', objective: best.makespan, schedule: s, verified: !clash('machine') && !clash('job') && order, nodes, elapsedMs: now() - t0 };
}

/** DC optimal power flow as an LP: generator costs, bus demands, line susceptances and limits. */
export function powerFlow({ buses, generators, lines }) {
  const model = { sense: 'min', objective: {}, constraints: [], bounds: {} };
  generators.forEach((g, i) => { model.objective[`g${i}`] = g.cost; model.bounds[`g${i}`] = [g.min ?? 0, g.max]; });
  // Voltage angles shifted by +π to keep variables non-negative; bus 0 is the reference.
  buses.forEach((_, b) => { model.bounds[`th${b}`] = b === 0 ? [Math.PI, Math.PI] : [0, 2 * Math.PI]; });
  buses.forEach((bus, b) => {
    const coeffs = {};
    generators.forEach((g, i) => { if (g.bus === b) coeffs[`g${i}`] = 1; });
    for (const l of lines) if (l.from === b || l.to === b) { const o = l.from === b ? l.to : l.from; coeffs[`th${b}`] = (coeffs[`th${b}`] || 0) - l.susceptance; coeffs[`th${o}`] = (coeffs[`th${o}`] || 0) + l.susceptance; }
    model.constraints.push({ name: `balance at bus ${bus.name ?? b}`, coeffs, op: '=', rhs: bus.demand || 0 });
  });
  lines.forEach((l, i) => {
    if (l.limit === undefined) return;
    model.constraints.push({ name: `limit ${i} +`, coeffs: { [`th${l.from}`]: l.susceptance, [`th${l.to}`]: -l.susceptance }, op: '<=', rhs: l.limit });
    model.constraints.push({ name: `limit ${i} −`, coeffs: { [`th${l.from}`]: l.susceptance, [`th${l.to}`]: -l.susceptance }, op: '>=', rhs: -l.limit });
  });
  const t0 = now(), r = solveLP(model);
  if (r.status !== 'optimal') return { problem: 'powerFlow', status: r.status, feasible: false, explanation: explainInfeasibility(model) };
  return { problem: 'powerFlow', solver: 'simplex (exact LP, DC approximation)', sense: 'min', objective: r.objective, generation: generators.map((g, i) => ({ generator: g.name ?? `g${i}`, output: r.solution[`g${i}`], max: g.max })), flows: lines.map(l => ({ line: `${l.from}→${l.to}`, flow: l.susceptance * (r.solution[`th${l.from}`] - r.solution[`th${l.to}`]), limit: l.limit ?? null })), verified: verify(model, r.solution, 1e-5).ok, elapsedMs: now() - t0 };
}

export function linearProgram(model) {
  const r = (model.integers || []).length ? solveMILP(model) : solveLP(model);
  if (!r.solution) return { problem: 'linearProgram', status: r.status, feasible: false, explanation: r.status === 'infeasible' ? explainInfeasibility(model) : null };
  return { problem: 'linearProgram', solver: (model.integers || []).length ? 'branch and bound over simplex' : 'two-phase simplex', sense: model.sense, status: r.status, objective: r.objective, solution: r.solution, verified: verify(model, r.solution).ok, elapsedMs: r.elapsedMs };
}

export const SOLVERS = { knapsack, maxcut, portfolio, rostering, vehicleRouting, jobShop, powerFlow, linearProgram };
export const SAMPLES = {
  knapsack: { names: ['pump', 'valve', 'sensor', 'motor'], values: [6, 5, 4, 7], weights: [3, 2, 2, 4], capacity: 6 },
  maxcut: { edges: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [3, 4], [4, 1]] },
  portfolio: { assets: ['A', 'B', 'C', 'D', 'E', 'F'], returns: [0.12, 0.10, 0.07, 0.15, 0.09, 0.11], covariance: [[0.10, 0.02, 0.01, 0.04, 0.01, 0.02], [0.02, 0.08, 0.02, 0.02, 0.01, 0.01], [0.01, 0.02, 0.05, 0.01, 0.01, 0.01], [0.04, 0.02, 0.01, 0.16, 0.02, 0.03], [0.01, 0.01, 0.01, 0.02, 0.06, 0.01], [0.02, 0.01, 0.01, 0.03, 0.01, 0.09]], select: 3, risk: 0.5 },
  rostering: { staff: [{ name: 'Asha', cost: 10, maxShifts: 3, unavailable: ['Wed'] }, { name: 'Ben', cost: 12, maxShifts: 4 }, { name: 'Chen', cost: 9, maxShifts: 2 }, { name: 'Dee', cost: 15, maxShifts: 5 }], shifts: [{ name: 'Mon', need: 2 }, { name: 'Tue', need: 2 }, { name: 'Wed', need: 2 }, { name: 'Thu', need: 1 }, { name: 'Fri', need: 2 }] },
  vehicleRouting: { depot: { x: 0, y: 0 }, capacity: 10, vehicles: 3, customers: [{ name: 'c1', x: 2, y: 4, demand: 3 }, { name: 'c2', x: 5, y: 2, demand: 4 }, { name: 'c3', x: -3, y: 3, demand: 2 }, { name: 'c4', x: -4, y: -1, demand: 5 }, { name: 'c5', x: 1, y: -5, demand: 3 }, { name: 'c6', x: 6, y: -2, demand: 4 }, { name: 'c7', x: -1, y: 6, demand: 2 }] },
  jobShop: { jobs: [[{ machine: 'A', duration: 3 }, { machine: 'B', duration: 2 }, { machine: 'C', duration: 2 }], [{ machine: 'A', duration: 2 }, { machine: 'C', duration: 1 }, { machine: 'B', duration: 4 }], [{ machine: 'B', duration: 4 }, { machine: 'C', duration: 3 }]] },
  powerFlow: { buses: [{ name: '1' }, { name: '2', demand: 60 }, { name: '3', demand: 90 }], generators: [{ name: 'hydro', bus: 0, cost: 20, max: 120 }, { name: 'gas', bus: 1, cost: 50, max: 100 }], lines: [{ from: 0, to: 1, susceptance: 100, limit: 80 }, { from: 0, to: 2, susceptance: 100, limit: 60 }, { from: 1, to: 2, susceptance: 100, limit: 50 }] },
  linearProgram: { sense: 'max', objective: { x: 3, y: 5 }, constraints: [{ name: 'plant1', coeffs: { x: 1 }, op: '<=', rhs: 4 }, { name: 'plant2', coeffs: { y: 2 }, op: '<=', rhs: 12 }, { name: 'plant3', coeffs: { x: 3, y: 2 }, op: '<=', rhs: 18 }], integers: [] },
};
export function solve(kind, input, opts = {}) {
  if (!SOLVERS[kind]) throw new Error(`unknown problem "${kind}"`);
  return SOLVERS[kind](input, opts);
}
