/**
 * src/core/matrix_advanced.js — extensions of the Matrix Engine.
 *
 * Gate fusion (ME-040), chain-order planning (ME-022), factorised separable-state
 * backend (ME-041), backend routing with explicit fallback (ME-042/043), noise and
 * dynamic-circuit semantics on the sparse kernel (ME-044), pruning with a reported
 * discarded weight (ME-045), Pauli-sum observables (ME-050), parameter-shift
 * gradients (ME-048), fill-in benchmark (ME-066), exact Z[ω]/√2^k arithmetic
 * (ME-036 / LUT-02), vector decision diagrams and recipe tokens.
 *
 * Isomorphic: no Node or DOM APIs.
 */
import { Circuit } from './circuit.js';
import { gateDef, resolveOp } from './gates.js';
import { rng } from './linalg.js';
import { sha256 } from './sha256.js';
import { MatrixEngine, SparseState, SparseMatrix, compileLocalGate, applyGate, csrMultiply, ResourceLimitExceeded } from './matrix_engine.js';
import * as SV from './statevector.js';
import * as Stab from './sim_stabilizer.js';
import * as MPS from './sim_mps.js';
import { noiseForOp, readoutFor, normalizeNoiseModel } from './noise.js';
import { isCliffordOp } from './circuit.js';

const now = () => (globalThis.performance ? performance.now() : Date.now());
const bind = (circuit, params) => { const c = Circuit.from(circuit); c.validate(); return c.bind(params || {}); };
const isSkip = (g) => g.kind === 'barrier' || g.kind === 'delay';
const isNonUnitary = (g) => g.kind === 'measure' || g.kind === 'reset';

// ── gate fusion ─────────────────────────────────────────────────────────────
/** Matrix of (targets, controls, u) embedded on the wire list W (local bit j ↔ W[j]). */
export function embed(W, targets, controls, u) {
  const D = 1 << W.length, d = 1 << targets.length, out = new Float64Array(2 * D * D);
  const pos = new Map(W.map((q, j) => [q, j]));
  const tb = targets.map(q => 1 << pos.get(q)), cm = controls.reduce((m, q) => m | (1 << pos.get(q)), 0);
  const tmask = tb.reduce((m, b) => m | b, 0);
  for (let col = 0; col < D; col++) {
    if ((col & cm) !== cm) { out[2 * (col * D + col)] = 1; continue; }
    let lc = 0;
    tb.forEach((b, j) => { if (col & b) lc |= 1 << j; });
    for (let r = 0; r < d; r++) {
      let row = col & ~tmask;
      tb.forEach((b, j) => { if (r & (1 << j)) row |= b; });
      out[2 * (row * D + col)] = u[2 * (r * d + lc)];
      out[2 * (row * D + col) + 1] = u[2 * (r * d + lc) + 1];
    }
  }
  return out;
}

function matmul(a, b, D) {
  const out = new Float64Array(2 * D * D);
  for (let i = 0; i < D; i++) for (let k = 0; k < D; k++) {
    const ar = a[2 * (i * D + k)], ai = a[2 * (i * D + k) + 1];
    if (ar === 0 && ai === 0) continue;
    for (let j = 0; j < D; j++) {
      const br = b[2 * (k * D + j)], bi = b[2 * (k * D + j) + 1];
      out[2 * (i * D + j)] += ar * br - ai * bi;
      out[2 * (i * D + j) + 1] += ar * bi + ai * br;
    }
  }
  return out;
}

/**
 * Fuse neighbouring unitary gates into blocks of at most `maxWires` wires.
 * Measurements, resets and conditional gates are fusion boundaries.
 * @returns { circuit, stats: { gatesIn, gatesOut, fusedBlocks, maxWires } }
 */
export function fuseCircuit(circuit, opts = {}) {
  const maxWires = Math.min(8, Math.max(2, opts.maxWires ?? 3));
  const c = bind(circuit, opts.params);
  const blocks = [];
  let floor = 0, gatesIn = 0;
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (g.kind === 'delay') continue;
    if (g.kind === 'barrier' || isNonUnitary(g) || op.cond) { blocks.push({ raw: op }); floor = blocks.length; continue; }
    gatesIn++;
    const { targets, controls, u } = resolveOp(op);
    const wires = [...targets, ...controls];
    let at = -1;
    for (let i = blocks.length - 1; i >= floor; i--) if (wires.some(q => blocks[i].set.has(q))) { at = i; break; }
    if (at < 0 && blocks.length > floor) at = blocks.length - 1;
    if (at >= 0) {
      const union = new Set([...blocks[at].set, ...wires]);
      if (union.size <= maxWires) { blocks[at].set = union; blocks[at].gates.push({ targets, controls, u }); continue; }
    }
    blocks.push({ set: new Set(wires), gates: [{ targets, controls, u }], op });
  }
  const out = new Circuit(c.qubits, c.clbits, `${c.name} (fused)`);
  out.phase = c.phase;
  let fusedBlocks = 0;
  for (const b of blocks) {
    if (b.raw) { out.ops.push(b.raw); continue; }
    if (b.gates.length === 1) { out.ops.push(b.op); continue; }
    const W = [...b.set].sort((x, y) => x - y), D = 1 << W.length;
    let m = embed(W, b.gates[0].targets, b.gates[0].controls, b.gates[0].u);
    for (let i = 1; i < b.gates.length; i++) m = matmul(embed(W, b.gates[i].targets, b.gates[i].controls, b.gates[i].u), m, D);
    out.ops.push({ gate: 'unitary', qubits: W, matrix: Array.from(m) });
    fusedBlocks++;
  }
  const gatesOut = out.ops.filter(o => { const g = gateDef(o.gate); return !isSkip(g) && !isNonUnitary(g); }).length;
  return { circuit: out.toJSON(), stats: { gatesIn, gatesOut, fusedBlocks, maxWires } };
}

/** Run a circuit unfused and fused on the sparse engine and report measured work and time. */
export function compareFusion(circuit, opts = {}) {
  const fused = fuseCircuit(circuit, opts);
  const run = (cj) => { const r = new MatrixEngine({ caps: opts.caps }).runCircuit(cj, { shots: 0, params: opts.params }); return { gates: r.engine.gates, workUnits: r.engine.workUnits, elapsedMs: r.elapsedMs, state: r.state }; };
  const a = run(circuit), b = run(fused.circuit);
  let diff = 0;
  for (const k of new Set([...a.state.amps.keys(), ...b.state.amps.keys()])) {
    const x = a.state.get(k), y = b.state.get(k);
    diff = Math.max(diff, Math.hypot(x[0] - y[0], x[1] - y[1]));
  }
  delete a.state; delete b.state;
  return { original: a, fused: b, stats: fused.stats, maxAmplitudeDifference: diff, note: 'Fewer gates does not imply less work: fused blocks can be denser than the gates they replace. Compare workUnits.' };
}

// ── matrix chain ordering ───────────────────────────────────────────────────
/**
 * Choose an association order for A1·A2·…·An from shapes and non-zero counts
 * (uniform-sparsity estimate), then evaluate it and the left-to-right order.
 */
export function planChain(matrices, opts = {}) {
  const ms = matrices.map(m => (m instanceof SparseMatrix ? m : SparseMatrix.fromDense(m)));
  const n = ms.length;
  if (n < 2 || n > 24) throw new Error('planChain needs 2..24 matrices');
  for (let i = 0; i + 1 < n; i++) if (ms[i].shape[1] !== ms[i + 1].shape[0]) throw new Error(`shape mismatch between matrix ${i + 1} and ${i + 2}`);
  const T = ms.map(() => new Array(n));
  ms.forEach((m, i) => { T[i][i] = { rows: m.shape[0], cols: m.shape[1], density: m.nnz / (m.shape[0] * m.shape[1]), cost: 0, split: -1 }; });
  const combine = (L, R) => {
    const terms = L.rows * L.cols * R.cols * L.density * R.density;
    return { rows: L.rows, cols: R.cols, density: 1 - Math.pow(1 - L.density * R.density, L.cols), cost: L.cost + R.cost + terms };
  };
  for (let len = 2; len <= n; len++) for (let i = 0; i + len <= n; i++) {
    const j = i + len - 1;
    let best = null;
    for (let k = i; k < j; k++) { const c = combine(T[i][k], T[k + 1][j]); if (!best || c.cost < best.cost) best = { ...c, split: k }; }
    T[i][j] = best;
  }
  let left = T[0][0];
  for (let i = 1; i < n; i++) left = combine(left, T[i][i]);
  const csr = ms.map(m => m.toCSR({ maxBytes: opts.maxBytes ?? 2 ** 28 }));
  const order = (i, j) => (i === j ? `A${i + 1}` : `(${order(i, T[i][j].split)}·${order(T[i][j].split + 1, j)})`);
  const evalTree = (i, j) => (i === j ? csr[i] : csrMultiply(evalTree(i, T[i][j].split), evalTree(T[i][j].split + 1, j)));
  let t = now();
  const best = evalTree(0, n - 1);
  const chosenMs = now() - t;
  t = now();
  let acc = csr[0];
  for (let i = 1; i < n; i++) acc = csrMultiply(acc, csr[i]);
  const leftMs = now() - t;
  const A = SparseMatrix.fromCSR(best, { zeros: 'drop' }), B = SparseMatrix.fromCSR(acc, { zeros: 'drop' });
  return {
    order: order(0, n - 1), estimatedTerms: T[0][n - 1].cost, leftToRightTerms: left.cost,
    measuredMs: { chosen: chosenMs, leftToRight: leftMs }, maxAbsError: A.maxAbsDiff(B), nnz: A.nnz, result: A,
    note: 'Term counts are estimates assuming uniformly spread non-zeros; the timings are measured.',
  };
}

/** Random sparse chain with the given dimensions, planned and multiplied (used by the UI). */
export function chainDemo(dims, density = 0.2, seed = 1) {
  const rand = rng(seed);
  const ms = dims.slice(0, -1).map((rows, i) => {
    const cols = dims[i + 1], data = new Float64Array(2 * rows * cols);
    for (let q = 0; q < rows * cols; q++) if (rand() < density) data[2 * q] = rand() * 2 - 1;
    return SparseMatrix.fromDense(data, { rows, cols });
  });
  const { result, ...rest } = planChain(ms);
  return rest;
}

// ── factorised (separable) state ────────────────────────────────────────────
/** Product of independent dense clusters; clusters merge only when a gate entangles them. */
export class FactorisedState {
  constructor(width, maxCluster = 22) {
    this.width = width; this.maxCluster = maxCluster; this.phase = 0;
    this.clusterOf = Array.from({ length: width }, (_, q) => ({ wires: [q], amps: Float64Array.of(1, 0, 0, 0) }));
    this.peakCluster = 1;
  }
  clusters() { return [...new Set(this.clusterOf)]; }
  merge(wires) {
    const parts = [...new Set(wires.map(q => this.clusterOf[q]))];
    if (parts.length === 1) return parts[0];
    const total = parts.reduce((s, p) => s + p.wires.length, 0);
    if (total > this.maxCluster) throw new ResourceLimitExceeded(`entangled cluster of ${total} qubits exceeds the factorised backend limit of ${this.maxCluster}`, { cap: 'maxCluster', limit: this.maxCluster, estimate: { clusterQubits: total }, alternatives: ['sparse backend', 'MPS backend', 'stabilizer backend for Clifford circuits'] });
    let acc = parts[0];
    for (const p of parts.slice(1)) {
      const na = acc.amps.length / 2, nb = p.amps.length / 2, out = new Float64Array(2 * na * nb);
      for (let j = 0; j < nb; j++) for (let i = 0; i < na; i++) {
        const k = 2 * (j * na + i), ar = acc.amps[2 * i], ai = acc.amps[2 * i + 1], br = p.amps[2 * j], bi = p.amps[2 * j + 1];
        out[k] = ar * br - ai * bi; out[k + 1] = ar * bi + ai * br;
      }
      acc = { wires: [...acc.wires, ...p.wires], amps: out };
    }
    for (const q of acc.wires) this.clusterOf[q] = acc;
    this.peakCluster = Math.max(this.peakCluster, total);
    return acc;
  }
  apply(op) {
    const { targets, controls, u } = resolveOp(op);
    const cl = this.merge([...targets, ...controls]);
    const local = (q) => cl.wires.indexOf(q);
    SV.applyK(cl.amps, cl.wires.length, targets.map(local), u, controls.reduce((m, q) => m | (1 << local(q)), 0));
  }
  probabilityOfOne(q) { const cl = this.clusterOf[q]; return SV.probabilityOfOne(cl.amps, cl.wires.length, cl.wires.indexOf(q)); }
  /** Projective measurement; the measured qubit becomes its own cluster again. */
  measure(q, rand) {
    const cl = this.clusterOf[q], j = cl.wires.indexOf(q), out = rand() < this.probabilityOfOne(q) ? 1 : 0;
    SV.collapse(cl.amps, cl.wires.length, j, out);
    if (cl.wires.length > 1) {
      const rest = new Float64Array(cl.amps.length / 2), low = (1 << j) - 1;
      for (let i = 0; i < rest.length / 2; i++) { const full = (i & low) | ((i & ~low) << 1) | (out << j); rest[2 * i] = cl.amps[2 * full]; rest[2 * i + 1] = cl.amps[2 * full + 1]; }
      const r = { wires: cl.wires.filter(w => w !== q), amps: rest };
      for (const w of r.wires) this.clusterOf[w] = r;
      this.clusterOf[q] = { wires: [q], amps: out ? Float64Array.of(0, 0, 1, 0) : Float64Array.of(1, 0, 0, 0) };
    }
    return out;
  }
  /** Amplitude of a basis index (BigInt). */
  amplitude(index) {
    let re = Math.cos(this.phase), im = Math.sin(this.phase);
    for (const cl of this.clusters()) {
      let i = 0;
      cl.wires.forEach((q, j) => { if ((index >> BigInt(q)) & 1n) i |= 1 << j; });
      const ar = cl.amps[2 * i], ai = cl.amps[2 * i + 1];
      [re, im] = [re * ar - im * ai, re * ai + im * ar];
    }
    return [re, im];
  }
  /** Independent sampling of every cluster; returns bit arrays. */
  sample(shots, rand) {
    const out = Array.from({ length: shots }, () => new Uint8Array(this.width));
    for (const cl of this.clusters()) {
      const probs = SV.probabilities(cl.amps);
      const idx = SV.sampleIndices(probs, shots, rand);
      for (let s = 0; s < shots; s++) cl.wires.forEach((q, j) => { out[s][q] = (idx[s] >> j) & 1; });
    }
    return out;
  }
  memoryBytes() { return this.clusters().reduce((s, c) => s + c.amps.byteLength, 0); }
}

const bitsToKey = (clreg) => Array.from(clreg).reverse().join('');
const condOk = (cond, clreg) => !cond || cond.bits.reduce((v, b, i) => v | (clreg[b] << i), 0) === cond.value;

export function runFactorised(circuit, opts = {}) {
  const t0 = now(), c = bind(circuit, opts.params), rand = rng(opts.seed ?? 1);
  const shots = opts.shots ?? 1024, counts = {};
  const dynamic = SV.isDynamic(c);
  const measureMap = [];
  const once = () => {
    const st = new FactorisedState(c.qubits, opts.maxCluster ?? 22), clreg = new Uint8Array(Math.max(1, c.clbits));
    st.phase = c.phase || 0;
    for (const op of c.ops) {
      const g = gateDef(op.gate);
      if (isSkip(g) || !condOk(op.cond, clreg)) continue;
      if (g.kind === 'measure') { if (dynamic) clreg[op.clbits[0]] = st.measure(op.qubits[0], rand); }
      else if (g.kind === 'reset') { if (st.measure(op.qubits[0], rand)) st.apply({ gate: 'x', qubits: [op.qubits[0]] }); }
      else st.apply(op);
    }
    return { st, clreg };
  };
  for (const op of c.ops) if (gateDef(op.gate).kind === 'measure') measureMap.push([op.qubits[0], op.clbits[0]]);
  let st;
  if (dynamic) {
    for (let s = 0; s < shots; s++) { const r = once(); st = r.st; const k = bitsToKey(r.clreg); counts[k] = (counts[k] || 0) + 1; }
  } else {
    st = once().st;
    if (measureMap.length && shots > 0) for (const bits of st.sample(shots, rand)) {
      const clreg = new Uint8Array(c.clbits);
      for (const [q, cl] of measureMap) clreg[cl] = bits[q];
      const k = bitsToKey(clreg); counts[k] = (counts[k] || 0) + 1;
    }
  }
  if (!st) st = once().st;
  return {
    backend: 'factorised', qubits: c.qubits, shots, counts, dynamic, state: st, elapsedMs: now() - t0,
    clusters: st.clusters().map(x => x.wires.length), peakCluster: st.peakCluster, memoryBytes: st.memoryBytes(),
    notes: [`Exact. Largest entangled cluster: ${st.peakCluster} of ${c.qubits} qubits; this works only while clusters stay small.`],
  };
}

// ── sparse kernel: dynamic circuits, noise, pruning ─────────────────────────
function sparseStepper(width, caps) {
  const plans = new Map();
  return (state, targets, controls, u) => {
    let key = `${targets}|${controls}|`;
    for (let q = 0; q < u.length; q += 2) key += u[q] !== 0 || u[q + 1] !== 0 ? '1' : '0';
    let p = plans.get(key);
    if (!p) { p = compileLocalGate(width, targets, u, { controls }); plans.set(key, p); }
    return applyGate(state, p, u, caps ? { caps } : {});
  };
}
function probOne(state, q) { const b = 1n << BigInt(q); let p = 0; for (const [k, a] of state.amps) if (k & b) p += a[0] * a[0] + a[1] * a[1]; return p; }
function scaleKeep(state, keep, norm) {
  const out = new Map(), s = 1 / Math.sqrt(norm);
  for (const [k, a] of state.amps) if (keep(k, a)) out.set(k, [a[0] * s, a[1] * s]);
  return new SparseState(state.width, out);
}
function project(state, q, outcome) {
  const b = 1n << BigInt(q), p = outcome ? probOne(state, q) : 1 - probOne(state, q);
  return scaleKeep(state, (k) => (k & b ? 1 : 0) === outcome, p);
}

/**
 * Trajectory simulation of dynamic and/or noisy circuits on the sparse kernel.
 * Noise is sampled per shot from the model's Kraus operators (up to 500 qubits
 * while the support stays small).
 */
export function runSparseTrajectories(circuit, opts = {}) {
  const t0 = now(), c = bind(circuit, opts.params), rand = rng(opts.seed ?? 1);
  const shots = Math.max(1, opts.shots ?? 256), counts = {};
  if (shots * c.ops.length > 5e6) throw new Error(`shots × operations = ${shots * c.ops.length} exceeds 5,000,000; lower the shot count`);
  const model = opts.noise ? normalizeNoiseModel(opts.noise) : null;
  const step = sparseStepper(c.qubits, opts.caps);
  let peak = 1;
  for (let s = 0; s < shots; s++) {
    let st = SparseState.basis(c.qubits, 0n);
    const clreg = new Uint8Array(Math.max(1, c.clbits));
    for (const op of c.ops) {
      const g = gateDef(op.gate);
      if (g.kind === 'barrier' || !condOk(op.cond, clreg)) continue;
      const noisy = () => {
        if (!model) return;
        for (const ch of noiseForOp(model, op)) {
          let r = rand(), chosen = null, last = null;
          for (const k of ch.kraus) {
            const next = step(st, ch.qubits, [], k), p = next.norm2();
            if (p > 1e-15) last = [next, p];
            if ((r -= p) <= 0 && p > 1e-15) { chosen = [next, p]; break; }
          }
          const [next, p] = chosen || last;
          st = scaleKeep(next, () => true, p);
        }
      };
      if (g.kind === 'delay') { noisy(); continue; }
      if (g.kind === 'measure') {
        noisy();
        const q = op.qubits[0], out = rand() < probOne(st, q) ? 1 : 0;
        st = project(st, q, out);
        const ro = model && readoutFor(model, q);
        clreg[op.clbits[0]] = ro && rand() < (out ? ro.p10 : ro.p01) ? 1 - out : out;
        continue;
      }
      if (g.kind === 'reset') {
        const q = op.qubits[0], out = rand() < probOne(st, q) ? 1 : 0;
        st = project(st, q, out);
        if (out) st = step(st, [q], [], gateDef('x').u([]));
        noisy(); continue;
      }
      const { targets, controls, u } = resolveOp(op);
      st = step(st, targets, controls, u);
      noisy();
      if (st.size > peak) peak = st.size;
    }
    const key = bitsToKey(clreg);
    counts[key] = (counts[key] || 0) + 1;
  }
  return { backend: 'sparse-trajectory', qubits: c.qubits, shots, seed: opts.seed ?? 1, counts, noisy: !!model, peakSupport: peak, elapsedMs: now() - t0, notes: ['Sampled trajectories: counts carry statistical error of order 1/√shots.'] };
}

/**
 * Approximate run: amplitudes with |a|² below `threshold` are removed after each
 * gate. Must be asked for explicitly; the discarded weight is always reported.
 */
export function runPruned(circuit, opts = {}) {
  const threshold = opts.threshold;
  if (!(threshold > 0 && threshold < 0.5)) throw new Error('runPruned needs opts.threshold in (0, 0.5): approximation is opt-in');
  const t0 = now(), c = bind(circuit, opts.params), step = sparseStepper(c.qubits, opts.caps);
  let st = SparseState.basis(c.qubits, 0n), discarded = 0, fidelityEstimate = 1, peak = 1;
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (isSkip(g) || g.kind === 'measure') continue;
    if (g.kind === 'reset' || op.cond) throw new Error('runPruned handles static circuits only');
    const { targets, controls, u } = resolveOp(op);
    st = step(st, targets, controls, u);
    let lost = 0;
    for (const a of st.amps.values()) { const p = a[0] * a[0] + a[1] * a[1]; if (p < threshold) lost += p; }
    if (lost > 0) {
      const keepWeight = st.norm2() - lost;
      st = scaleKeep(st, (k, a) => a[0] * a[0] + a[1] * a[1] >= threshold, keepWeight);
      discarded += lost; fidelityEstimate *= 1 - lost;
    }
    peak = Math.max(peak, st.size);
  }
  return {
    backend: 'sparse-pruned', approximate: discarded > 0, qubits: c.qubits, state: st, support: st.size, peakSupport: peak,
    threshold, discardedWeight: discarded, fidelityEstimate, elapsedMs: now() - t0, amplitudes: st.toJSON(64),
    notes: [discarded > 0 ? `APPROXIMATE: total discarded weight ${discarded.toExponential(3)}; fidelityEstimate is the product of kept weights, not a proven bound.` : 'Nothing fell below the threshold; the result is exact.'],
  };
}

// ── observables and gradients ───────────────────────────────────────────────
function sparsePauli(state, pauli) {
  const n = state.width;
  if (pauli.length !== n) throw new Error(`Pauli string needs ${n} characters`);
  let x = 0n, z = 0n, ny = 0;
  for (let q = 0; q < n; q++) {
    const ch = pauli[n - 1 - q].toUpperCase(), b = 1n << BigInt(q);
    if (ch === 'X') x |= b; else if (ch === 'Z') z |= b; else if (ch === 'Y') { x |= b; z |= b; ny++; } else if (ch !== 'I') throw new Error(`Bad Pauli character "${ch}"`);
  }
  let re = 0, im = 0;
  for (const [i, a] of state.amps) {
    const b = state.amps.get(i ^ x);
    if (!b) continue;
    let par = 0, m = i & z;
    while (m) { m &= m - 1n; par ^= 1; }
    const s = par ? -1 : 1;
    re += s * (b[0] * a[0] + b[1] * a[1]); im += s * (b[0] * a[1] - b[1] * a[0]);
  }
  return [re, -im, -re, im][ny % 4];
}

/** ⟨H⟩ on the sparse kernel for H = { "ZZ": 0.5, "XI": -1 }. */
export function sparseExpectation(circuit, observable, opts = {}) {
  const r = new MatrixEngine({ caps: opts.caps }).runCircuit(circuit, { shots: 0, params: opts.params });
  const terms = Object.entries(observable).map(([pauli, coeff]) => ({ pauli, coeff, value: sparsePauli(r.state, pauli) }));
  return { value: terms.reduce((s, t) => s + t.coeff * t.value, 0), terms, support: r.support, backend: 'matrix-engine' };
}

const TWO_TERM = new Set(['rx', 'ry', 'rz', 'p', 'u1', 'rzz', 'rxx', 'ryy']);
const FOUR_TERM = new Set(['crx', 'cry', 'crz']);

/** Parameter-shift gradient of ⟨H⟩ with respect to the circuit's symbolic parameters. */
export function gradient(circuit, observable, params, opts = {}) {
  const c = Circuit.from(circuit).expand();
  const names = c.parameters();
  const engine = new MatrixEngine({ caps: opts.caps });
  const evaluate = (cj) => {
    const r = engine.runCircuit(cj, { shots: 0 });
    return Object.entries(observable).reduce((s, [p, k]) => s + k * sparsePauli(r.state, p), 0);
  };
  const bound = c.bind(params);
  const grad = Object.fromEntries(names.map(n => [n, 0]));
  let evaluations = 0;
  c.ops.forEach((op, i) => {
    (op.params || []).forEach((expr, j) => {
      if (typeof expr !== 'string') return;
      const d = names.map(n => {
        const at = (v) => { const probe = Circuit.from(c.toJSON()); probe.ops = [{ ...c.ops[i] }]; return probe.bind({ ...params, [n]: v }).ops[0].params[j]; };
        return (at(params[n] + 1e-6) - at(params[n] - 1e-6)) / 2e-6;
      });
      if (!d.some(x => Math.abs(x) > 1e-12)) return;
      const shifted = (delta) => {
        evaluations++;
        const j2 = bound.toJSON();
        j2.ops[i] = { ...j2.ops[i], params: j2.ops[i].params.map((v, k) => (k === j ? v + delta : v)) };
        return evaluate(j2);
      };
      let dTheta;
      if (TWO_TERM.has(op.gate)) dTheta = (shifted(Math.PI / 2) - shifted(-Math.PI / 2)) / 2;
      else if (FOUR_TERM.has(op.gate)) {
        const a = (Math.SQRT2 + 1) / (4 * Math.SQRT2), b = (Math.SQRT2 - 1) / (4 * Math.SQRT2);
        dTheta = a * (shifted(Math.PI / 2) - shifted(-Math.PI / 2)) - b * (shifted(3 * Math.PI / 2) - shifted(-3 * Math.PI / 2));
      } else throw new Error(`parameter-shift is not defined here for gate "${op.gate}"`);
      names.forEach((n, k) => { grad[n] += d[k] * dTheta; });
    });
  });
  return { value: evaluate(bound.toJSON()), gradient: grad, evaluations, method: 'parameter-shift', plansReused: engine.stats().plans.reused };
}

// ── routing with explicit fallback ──────────────────────────────────────────
/**
 * Try exact backends in order and report which one ran and why the others did not.
 * Approximate backends run only with opts.allowApproximate.
 */
export function routeRun(circuit, opts = {}) {
  const c = bind(circuit, opts.params);
  const n = c.qubits, dynamic = SV.isDynamic(c), attempts = [];
  const clifford = c.ops.every(op => { const g = gateDef(op.gate); return isSkip(g) || isNonUnitary(g) || isCliffordOp(op); });
  const candidates = [];
  if (opts.noise) candidates.push(['sparse-trajectory', () => runSparseTrajectories(c, opts), 'noise requested: sampled trajectories on the sparse kernel']);
  else {
    if (clifford && n > 12) candidates.push(['stabilizer', () => Stab.run(c, opts), 'every gate is Clifford']);
    candidates.push(['factorised', () => runFactorised(c, opts), 'entangled clusters may stay small']);
    if (dynamic) candidates.push(['sparse-trajectory', () => runSparseTrajectories(c, opts), 'dynamic circuit']);
    else candidates.push(['matrix-engine', () => new MatrixEngine({ caps: opts.caps }).runCircuit(c, opts), 'reachable support may stay sparse']);
    if (n <= SV.MAX_QUBITS) candidates.push(['statevector', () => SV.run(c, opts), 'fits in a dense state vector']);
    if (opts.allowApproximate && !dynamic) candidates.push(['mps', () => MPS.run(c, opts), 'approximate run explicitly allowed']);
  }
  for (const [name, run, reason] of candidates) {
    try {
      const result = run();
      attempts.push({ backend: name, ok: true });
      return { backend: name, reason, attempts, approximate: name === 'mps', result: { ...result, state: undefined }, elapsedMs: result.elapsedMs };
    } catch (e) {
      attempts.push({ backend: name, ok: false, error: e.message });
    }
  }
  const err = new ResourceLimitExceeded(`no permitted backend could run this ${n}-qubit circuit`, { cap: 'routing', limit: 0, estimate: { attempts }, alternatives: opts.allowApproximate ? ['reduce the circuit'] : ['allow approximate (MPS) execution explicitly', 'reduce the circuit'] });
  err.attempts = attempts;
  throw err;
}

// ── fill-in benchmark ───────────────────────────────────────────────────────
export function fillInFamilies(n, seed = 1) {
  const rand = rng(seed), angle = () => rand() * Math.PI;
  const make = (name, adversarial, build) => { const c = new Circuit(n, 0, name); build(c); return { name, adversarial, circuit: c.toJSON() }; };
  return [
    make('phase-only (stays 1 amplitude)', false, c => { for (let q = 0; q < n; q++) c.add('x', q).add('rz', q, [angle()]); for (let q = 0; q + 1 < n; q++) c.add('cz', [q, q + 1]); }),
    make('GHZ chain (stays 2 amplitudes)', false, c => { c.add('h', 0); for (let q = 0; q + 1 < n; q++) c.add('cx', [q, q + 1]); }),
    make('Hadamard wall (2^n fill-in)', true, c => { for (let q = 0; q < n; q++) c.add('h', q); }),
    make('random rotations + CX (2^n fill-in)', true, c => { for (let q = 0; q < n; q++) c.add('ry', q, [angle()]); for (let q = 0; q + 1 < n; q++) c.add('cx', [q, q + 1]); for (let q = 0; q < n; q++) c.add('rx', q, [angle()]); }),
  ];
}

/** Negative controls: how the sparse engine compares with the dense backend when fill-in happens. */
export function fillInBenchmark(opts = {}) {
  const widths = opts.widths || [4, 8, 12, 16], rows = [];
  for (const n of widths) for (const fam of fillInFamilies(n, opts.seed ?? 1)) {
    const row = { family: fam.name, adversarial: fam.adversarial, qubits: n };
    try {
      const r = new MatrixEngine({ caps: opts.caps }).runCircuit(fam.circuit, { shots: 0 });
      Object.assign(row, { support: r.support, sparseMs: r.elapsedMs, refused: null });
    } catch (e) {
      if (!(e instanceof ResourceLimitExceeded)) throw e;
      Object.assign(row, { support: null, sparseMs: null, refused: e.cap || e.message });
    }
    if (n <= 22) { const t = now(); SV.evolve(fam.circuit); row.denseMs = now() - t; } else row.denseMs = null;
    row.winner = row.sparseMs === null ? (row.denseMs === null ? 'neither' : 'dense') : row.denseMs === null ? 'sparse' : row.sparseMs < row.denseMs ? 'sparse' : 'dense';
    rows.push(row);
  }
  return { rows, note: 'Single measured run each; small sizes are dominated by timer noise. Dense winning on adversarial rows is the expected, honest outcome.' };
}

// ── exact Clifford+T arithmetic in Z[ω]/√2^k ────────────────────────────────
const W = Array.from({ length: 8 }, (_, m) => [Math.cos(m * Math.PI / 4), Math.sin(m * Math.PI / 4)]);
const rotW = (a, m) => { let [p, q, r, s] = a; for (let i = 0; i < m; i++) [p, q, r, s] = [-s, p, q, r]; return [p, q, r, s]; };
const addW = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];
const isZeroW = (a) => !a[0] && !a[1] && !a[2] && !a[3];
function omegaEntry(re, im, scale) {
  for (let m = 0; m < 8; m++) if (Math.abs(re - W[m][0] * scale) < 1e-12 && Math.abs(im - W[m][1] * scale) < 1e-12) return m;
  return -1;
}
/** Classify a matrix as ω-monomial (scale 1) or 1/√2 two-per-column, else throw. */
function exactKernel(u, d, gate) {
  const cols = [];
  for (let c = 0; c < d; c++) {
    const col = [];
    for (let r = 0; r < d; r++) if (Math.abs(u[2 * (r * d + c)]) > 1e-12 || Math.abs(u[2 * (r * d + c) + 1]) > 1e-12) col.push(r);
    cols.push(col);
  }
  const n = cols[0].length;
  if (!cols.every(c => c.length === n) || (n !== 1 && n !== 2)) throw new Error(`gate "${gate}" is not representable exactly in Clifford+T arithmetic`);
  const scale = n === 1 ? 1 : Math.SQRT1_2;
  return {
    half: n === 2,
    cols: cols.map((rows, c) => rows.map(r => {
      const m = omegaEntry(u[2 * (r * d + c)], u[2 * (r * d + c) + 1], scale);
      if (m < 0) throw new Error(`gate "${gate}" has a matrix entry outside Z[ω]`);
      return [r, m];
    })),
  };
}

/** Exact amplitudes for Clifford+T circuits: no floating point during evolution. */
export function runExact(circuit, opts = {}) {
  const t0 = now(), c = bind(circuit, opts.params);
  const maxSupport = opts.maxSupport ?? 65536;
  let st = new Map([[0n, [1n, 0n, 0n, 0n]]]), k = 0;
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (isSkip(g) || g.kind === 'measure') continue;
    if (g.kind === 'reset' || op.cond) throw new Error('runExact handles static circuits only');
    const { targets, controls, u } = resolveOp(op);
    const d = 1 << targets.length, ker = exactKernel(u, d, op.gate);
    if (ker.half && controls.length) throw new Error(`controlled "${op.gate}" needs a non-uniform 1/√2 factor; not supported exactly`);
    const bits = targets.map(q => 1n << BigInt(q)), cm = controls.reduce((m, q) => m | (1n << BigInt(q)), 0n);
    const out = new Map();
    for (const [basis, a] of st) {
      if ((basis & cm) !== cm) { out.set(basis, a); continue; }
      let col = 0, rest = basis;
      bits.forEach((b, j) => { if (basis & b) { col |= 1 << j; rest ^= b; } });
      for (const [r, m] of ker.cols[col]) {
        let dest = rest;
        bits.forEach((b, j) => { if (r & (1 << j)) dest |= b; });
        const v = rotW(a, m), cur = out.get(dest);
        out.set(dest, cur ? addW(cur, v) : v);
      }
    }
    for (const [key, a] of out) if (isZeroW(a)) out.delete(key);
    st = out;
    if (ker.half) k++;
    // Cancel common factors of √2 = ω − ω³ so that numerators stay small.
    while (k > 0) {
      let ok = true;
      for (const a of st.values()) if (((a[0] - a[2]) & 1n) || ((a[1] - a[3]) & 1n)) { ok = false; break; }
      if (!ok) break;
      for (const [key, a] of st) st.set(key, addW(rotW(a, 1), rotW(a, 3).map(x => -x)).map(x => x / 2n));
      k--;
    }
    if (st.size > maxSupport) throw new ResourceLimitExceeded(`exact support exceeds ${maxSupport}`, { cap: 'maxSupport', limit: maxSupport, estimate: { support: st.size }, alternatives: ['floating-point backends'] });
  }
  const amplitudes = [...st].sort((x, y) => (x[0] < y[0] ? -1 : 1)).slice(0, opts.limit ?? 256).map(([index, [a, b, cc, d]]) => {
    const p = a * a + b * b + cc * cc + d * d, q = a * b + b * cc + cc * d - a * d;
    const s = Math.pow(Math.SQRT1_2, k);
    return {
      index: index.toString(), bitstring: index.toString(2).padStart(c.qubits, '0'),
      exact: `(${a} + ${b}ω + ${cc}ω² + ${d}ω³)/√2^${k}`,
      probabilityExact: `(${p} + ${q}·√2)/2^${k}`,
      amplitude: [(Number(a) + (Number(b) - Number(d)) * Math.SQRT1_2) * s, (Number(cc) + (Number(b) + Number(d)) * Math.SQRT1_2) * s],
      probability: (Number(p) + Number(q) * Math.SQRT2) / Math.pow(2, k),
    };
  });
  // Σ|amp|² must be exactly 1: rational part 2^k, √2 part 0.
  let P = 0n, Q = 0n;
  for (const [a, b, cc, d] of st.values()) { P += a * a + b * b + cc * cc + d * d; Q += a * b + b * cc + cc * d - a * d; }
  return { backend: 'exact-clifford-t', qubits: c.qubits, support: st.size, k, amplitudes, normExactlyOne: P === 1n << BigInt(k) && Q === 0n, globalPhaseIgnored: !!c.phase, elapsedMs: now() - t0 };
}

// ── vector decision diagram ─────────────────────────────────────────────────
const EPS = 1e-12;
class DD {
  constructor(maxNodes) { this.unique = new Map(); this.adds = new Map(); this.nextId = 1; this.maxNodes = maxNodes; this.zero = { r: 0, i: 0, n: null }; }
  edge(r, i, n) { return Math.abs(r) < EPS && Math.abs(i) < EPS ? this.zero : { r, i, n }; }
  node(v, e0, e1) {
    if (e0 === this.zero && e1 === this.zero) return this.zero;
    const lead = Math.hypot(e0.r, e0.i) >= Math.hypot(e1.r, e1.i) - EPS ? e0 : e1;
    const wr = lead.r, wi = lead.i, m = wr * wr + wi * wi;
    const norm = (e) => (e === this.zero ? e : this.edge((e.r * wr + e.i * wi) / m, (e.i * wr - e.r * wi) / m, e.n));
    const a = norm(e0), b = norm(e1);
    const key = `${v}|${a.r.toFixed(10)},${a.i.toFixed(10)},${a.n ? a.n.id : 0}|${b.r.toFixed(10)},${b.i.toFixed(10)},${b.n ? b.n.id : 0}`;
    let n = this.unique.get(key);
    if (!n) {
      if (this.unique.size >= this.maxNodes) throw new ResourceLimitExceeded(`decision diagram exceeds ${this.maxNodes} nodes`, { cap: 'maxNodes', limit: this.maxNodes, estimate: {}, alternatives: ['dense or MPS backends'] });
      n = { id: this.nextId++, v, e: [a, b] }; this.unique.set(key, n);
    }
    return { r: wr, i: wi, n };
  }
  scale(e, r, i) { return e === this.zero ? e : this.edge(e.r * r - e.i * i, e.r * i + e.i * r, e.n); }
  child(e, bit) { return e === this.zero ? e : this.scale(e.n.e[bit], e.r, e.i); }
  add(a, b, v) {
    if (a === this.zero) return b;
    if (b === this.zero) return a;
    if (v < 0) return this.edge(a.r + b.r, a.i + b.i, null);
    if (a.n === b.n) return this.edge(a.r + b.r, a.i + b.i, a.n);
    const key = `${a.n.id},${a.r},${a.i}|${b.n.id},${b.r},${b.i}`;
    let out = this.adds.get(key);
    if (!out) { out = this.node(v, this.add(this.child(a, 0), this.child(b, 0), v - 1), this.add(this.child(a, 1), this.child(b, 1), v - 1)); this.adds.set(key, out); }
    return out;
  }
  /** |r⟩⟨c| on the target levels, identity elsewhere, restricted to control levels = 1. */
  project(e, v, select, controls, memo) {
    if (e === this.zero || v < 0) return e;
    let res = memo.get(e.n);
    if (!res) {
      const unit = { r: 1, i: 0, n: e.n };
      const go = (bit) => this.project(this.child(unit, bit), v - 1, select, controls, memo);
      if (select.has(v)) { const [rb, cb] = select.get(v), x = go(cb); res = rb ? this.node(v, this.zero, x) : this.node(v, x, this.zero); }
      else if (controls.has(v)) res = this.node(v, this.zero, go(1));
      else res = this.node(v, go(0), go(1));
      memo.set(e.n, res);
    }
    return this.scale(res, e.r, e.i);
  }
  apply(state, n, targets, controls, u) {
    const d = 1 << targets.length, ctl = new Set(controls);
    let out = state;
    this.adds.clear();
    for (let r = 0; r < d; r++) for (let c = 0; c < d; c++) {
      const re = u[2 * (r * d + c)] - (r === c ? 1 : 0), im = u[2 * (r * d + c) + 1];
      if (Math.abs(re) < EPS && Math.abs(im) < EPS) continue;
      const select = new Map(targets.map((q, j) => [q, [(r >> j) & 1, (c >> j) & 1]]));
      out = this.add(out, this.scale(this.project(state, n - 1, select, ctl, new Map()), re, im), n - 1);
    }
    return out;
  }
}

/** Simulate a static circuit as a vector decision diagram (compact for structured states). */
export function runDecisionDiagram(circuit, opts = {}) {
  const t0 = now(), c = bind(circuit, opts.params), n = c.qubits;
  const dd = new DD(opts.maxNodes ?? 500000);
  let root = { r: 1, i: 0, n: null };
  for (let v = 0; v < n; v++) root = dd.node(v, root, dd.zero);
  for (const op of c.ops) {
    const g = gateDef(op.gate);
    if (isSkip(g) || g.kind === 'measure') continue;
    if (g.kind === 'reset' || op.cond) throw new Error('runDecisionDiagram handles static circuits only');
    const { targets, controls, u } = resolveOp(op);
    root = dd.apply(root, n, targets, controls, u);
  }
  if (c.phase) root = dd.scale(root, Math.cos(c.phase), Math.sin(c.phase));
  const seen = new Set(), walk = (nd) => { if (nd && !seen.has(nd)) { seen.add(nd); nd.e.forEach(e => walk(e.n)); } };
  walk(root.n);
  const amplitude = (index) => {
    let r = root.r, i = root.i, nd = root.n;
    for (let v = n - 1; v >= 0; v--) {
      if (!nd) return [0, 0];
      const e = nd.e[Number((BigInt(index) >> BigInt(v)) & 1n)];
      [r, i] = [r * e.r - i * e.i, r * e.i + i * e.r];
      nd = e.n;
    }
    return [r, i];
  };
  // Squared norm below each node, used for exact sampling.
  const mass = new Map();
  const weight = (nd) => {
    if (!nd) return 1;
    let m = mass.get(nd);
    if (m === undefined) { m = nd.e.reduce((s, e) => s + (e === dd.zero ? 0 : (e.r * e.r + e.i * e.i) * weight(e.n)), 0); mass.set(nd, m); }
    return m;
  };
  const counts = {}, rand = rng(opts.seed ?? 1);
  for (let s = 0; s < (opts.shots ?? 0); s++) {
    let nd = root.n, bits = '';
    while (nd) {
      const w = nd.e.map(e => (e === dd.zero ? 0 : (e.r * e.r + e.i * e.i) * weight(e.n)));
      const b = rand() * (w[0] + w[1]) < w[0] ? 0 : 1;
      bits += b; nd = nd.e[b].n;
    }
    counts[bits] = (counts[bits] || 0) + 1;
  }
  return { backend: 'decision-diagram', qubits: n, nodes: seen.size, counts, amplitude, norm: (root.r * root.r + root.i * root.i) * weight(root.n), denseAmplitudes: (1n << BigInt(n)).toString(), elapsedMs: now() - t0 };
}

// ── recipe tokens ───────────────────────────────────────────────────────────
const b64 = (s) => (typeof Buffer !== 'undefined' ? Buffer.from(s, 'utf8').toString('base64url') : btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
const unb64 = (s) => (typeof Buffer !== 'undefined' ? Buffer.from(s, 'base64url').toString('utf8') : decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))));
/** A portable, integrity-checked description that regenerates a computation. It is a reference, not compression. */
export function recipeToken(circuit) {
  const body = b64(JSON.stringify(Circuit.from(circuit).toJSON()));
  return `SQR.${sha256(body).slice(0, 16)}.${body}`;
}
export function openRecipe(token) {
  const [tag, digest, body] = String(token).trim().split('.');
  if (tag !== 'SQR' || !body) throw new Error('not a Sansqrit recipe token');
  if (sha256(body).slice(0, 16) !== digest) throw new Error('recipe token failed its integrity check');
  const c = Circuit.from(JSON.parse(unb64(body)));
  c.validate();
  return c.toJSON();
}
