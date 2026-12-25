/**
 * src/core/sparse_rewrite.js — structure-aware rewriting and compressed-domain execution.
 *
 * Two jobs, both about keeping a state small rather than making a circuit short:
 *
 *   1. `rewriteForSparsity(circuit)` reads the structure of each operation —
 *      permutation, diagonal, or spreading — and rewrites the circuit so the
 *      sparse and MPS backends have less work: adjacent one-qubit gates on a
 *      wire are fused into a single 2×2 unitary (so a run of k spreading gates
 *      can at worst double the support once instead of k times), runs that
 *      multiply out to the identity are dropped, and diagonal gates are left
 *      where they are because they never grow the support at all.
 *
 *   2. `runCompressed(circuit, …)` runs a circuit entirely in a compressed
 *      representation (the sparse amplitude map, or an MPS) and reports how
 *      that representation grew operation by operation, plus — at sizes where
 *      a dense reference is affordable — the numerical error against it.
 *
 * Both report measurements, not claims: `compareRewrite` prints the peak active
 * amplitudes, the peak bond dimension and the runtime for the circuit as written
 * and as rewritten, and says plainly when the rewrite changed nothing.
 *
 * Nothing here approximates unless you ask for it: the fusion is exact, and the
 * only lossy knob is the MPS `maxBond`/`cutoff` pair, whose discarded weight is
 * reported as `truncationError`.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef, resolveOp, opMatrix } from './gates.js';
import * as Sparse from './sim_sparse.js';
import * as MPS from './sim_mps.js';
import { evolve as denseEvolve } from './statevector.js';

export class RewriteError extends Error {
  constructor(message) { super(message); this.name = 'RewriteError'; }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** The three structures that matter to a sparse state. */
export const STRUCTURES = {
  permutation: 'moves each amplitude to another basis state: the support keeps its size',
  diagonal: 'multiplies each amplitude by a phase: the support does not change at all',
  spreading: 'mixes basis states: the support can grow, by up to 2^(targets) per amplitude',
  other: 'measurement, reset, barrier or a classically conditioned op: left alone',
};

const STRUCTURAL = new Set(['permutation', 'diagonal', 'spreading']);

/** Classify one op by looking at its matrix, not at its name. */
export function classifyOp(op) {
  const g = gateDef(op.gate);
  if (g.kind !== 'unitary' || op.cond) return { structure: 'other', targets: (op.qubits || []).length };
  // A controlled gate is block-diagonal with the identity, so its structure is its target's:
  // resolveOp hands back the target matrix and the controls separately, and that is what to read.
  let u, targets;
  try { ({ u, targets } = resolveOp(op)); } catch { return { structure: 'other', targets: (op.qubits || []).length }; }
  const k = targets.length, d = 1 << k;
  const nz = (r, c) => Math.hypot(u[2 * (r * d + c)], u[2 * (r * d + c) + 1]) > 1e-12;
  let diagonal = true, permutation = true;
  for (let r = 0; r < d; r++) {
    let count = 0;
    for (let c = 0; c < d; c++) if (nz(r, c)) { count++; if (r !== c) diagonal = false; }
    if (count !== 1) permutation = false;
  }
  if (diagonal) return { structure: 'diagonal', targets: k };
  if (permutation) return { structure: 'permutation', targets: k };
  return { structure: 'spreading', targets: k };
}

/** How many times the support can double if the circuit is run as written. */
export function spreadBudget(circuit) {
  const c = Circuit.from(circuit);
  let doublings = 0, perWire = new Map();
  for (const op of c.ops) {
    const { structure, targets } = classifyOp(op);
    if (structure !== 'spreading') continue;
    doublings += targets;
    for (const q of op.qubits) perWire.set(q, (perWire.get(q) || 0) + 1);
  }
  return { doublings, perWire: [...perWire].sort((a, b) => a[0] - b[0]), bound: Math.min(2 ** doublings, 2 ** c.qubits) };
}

/** 2×2 complex multiply, both as flat [re,im,…] of length 8: returns a·b. */
function mul2(a, b) {
  const out = new Float64Array(8);
  for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) {
    let re = 0, im = 0;
    for (let k = 0; k < 2; k++) {
      const ar = a[2 * (r * 2 + k)], ai = a[2 * (r * 2 + k) + 1];
      const br = b[2 * (k * 2 + c)], bi = b[2 * (k * 2 + c) + 1];
      re += ar * br - ai * bi; im += ar * bi + ai * br;
    }
    out[2 * (r * 2 + c)] = re; out[2 * (r * 2 + c) + 1] = im;
  }
  return out;
}

/** Is this 2×2 the identity up to a global phase? Returns the phase, or null. */
function identityPhase(m) {
  const a = Math.hypot(m[0], m[1]), d = Math.hypot(m[6], m[7]);
  const b = Math.hypot(m[2], m[3]), c = Math.hypot(m[4], m[5]);
  if (b > 1e-12 || c > 1e-12) return null;
  if (Math.abs(a - 1) > 1e-12 || Math.abs(d - 1) > 1e-12) return null;
  const pa = Math.atan2(m[1], m[0]), pd = Math.atan2(m[7], m[6]);
  let delta = pa - pd;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  if (Math.abs(delta) > 1e-12) return null;
  return pa;
}

/** Is this 2×2 diagonal (so it cannot grow the support)? */
function isDiagonal2(m) { return Math.hypot(m[2], m[3]) <= 1e-12 && Math.hypot(m[4], m[5]) <= 1e-12; }

/**
 * Fuse runs of one-qubit gates per wire, drop runs that are the identity, and
 * keep everything else exactly where it was.
 *
 * The rewrite is exact: any phase a dropped or fused run carried is added to
 * `circuit.phase`, so the resulting circuit has the same state, not just the
 * same probabilities.
 */
export function rewriteForSparsity(circuit) {
  const c = Circuit.from(circuit);
  c.validate();
  const ops = c.ops;
  const out = new Array(ops.length).fill(null);
  const pending = new Map();           // qubit → { matrix, positions }
  let phase = c.phase || 0, fused = 0, cancelled = 0, keptDiagonal = 0;

  const flush = (q) => {
    const run = pending.get(q);
    pending.delete(q);
    if (!run) return;
    if (run.positions.length === 1 && !run.rewritten) { out[run.positions[0]] = ops[run.positions[0]]; return; }
    const phaseOf = identityPhase(run.matrix);
    if (phaseOf !== null) { phase += phaseOf; cancelled += run.positions.length; return; }
    fused += run.positions.length - 1;
    if (isDiagonal2(run.matrix)) keptDiagonal++;
    out[run.positions[0]] = { gate: 'unitary', qubits: [q], matrix: Array.from(run.matrix) };
  };

  ops.forEach((op, i) => {
    const g = gateDef(op.gate);
    const oneQubit = g.kind === 'unitary' && !op.cond && (op.qubits || []).length === 1 && !(op.controls || []).length;
    if (oneQubit) {
      let m;
      try { m = Float64Array.from(opMatrix(op)); } catch { m = null; }
      if (m && m.length === 8) {
        const q = op.qubits[0], run = pending.get(q);
        if (run) { run.matrix = mul2(m, run.matrix); run.positions.push(i); run.rewritten = true; }
        else pending.set(q, { matrix: m, positions: [i], rewritten: false });
        return;
      }
    }
    for (const q of [...(op.qubits || []), ...(op.controls || []), ...(op.cond && op.cond.bits ? [] : [])]) flush(q);
    if (op.cond || g.kind === 'reset' || g.kind === 'measure') for (const q of pending.keys()) flush(q);
    out[i] = op;
  });
  for (const q of [...pending.keys()]) flush(q);

  const kept = out.filter(Boolean);
  const rewritten = { ...c.toJSON(), ops: kept, phase };
  return {
    circuit: rewritten,
    fused, cancelled, keptDiagonal,
    before: ops.length, after: kept.length,
    spread: { before: spreadBudget(c).doublings, after: spreadBudget(rewritten).doublings },
    reading: fused || cancelled
      ? `Fused ${fused} one-qubit gate${fused === 1 ? '' : 's'} into their neighbours and dropped ${cancelled} that multiplied out to the identity: ${ops.length} → ${kept.length} operations, worst-case doublings ${spreadBudget(c).doublings} → ${spreadBudget(rewritten).doublings}.`
      : `Nothing to fuse: this circuit has no adjacent one-qubit gates on a wire, so it is left exactly as written (${ops.length} operations).`,
  };
}

/** Run in the sparse representation, recording the support after every op. */
export function profileSparse(circuit, opts = {}) {
  const c = Circuit.from(circuit).bind(opts.params || {});
  c.validate();
  const state = new Sparse.SparseState(c.qubits);
  const growth = [];
  const t0 = now();
  c.ops.forEach((op, position) => {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay' || g.kind === 'measure') return;
    if (g.kind === 'reset' || op.cond) throw new RewriteError('profileSparse needs a static circuit: no reset, no mid-circuit feed-forward.');
    Sparse.applyOp(state, op, { maxAmplitudes: opts.maxAmplitudes, position });
    growth.push({ op: position, gate: op.gate, active: state.index.size });
  });
  const ms = now() - t0;
  return {
    representation: 'sparse amplitude map',
    qubits: c.qubits,
    peakActive: state.peak,
    finalActive: state.index.size,
    dense: 2 ** c.qubits,
    bytes: state.index.size * (8 + 16),
    prunedWeight: state.prunedWeight,
    ms, growth, state,
  };
}

/** Run as an MPS, recording the bond dimension after every op. */
export function profileMps(circuit, opts = {}) {
  const c = Circuit.from(circuit).bind(opts.params || {});
  c.validate();
  const mps = MPS.zeroMPS(c.qubits, { maxBond: opts.maxBond, cutoff: opts.cutoff });
  const growth = [];
  const t0 = now();
  c.ops.forEach((op, position) => {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay' || g.kind === 'measure') return;
    if (g.kind === 'reset' || op.cond) throw new RewriteError('profileMps needs a static circuit: no reset, no mid-circuit feed-forward.');
    MPS.applyOp(mps, op);
    growth.push({ op: position, gate: op.gate, bond: Math.max(...MPS.bondDimensions(mps), 1) });
  });
  const ms = now() - t0;
  return {
    representation: 'matrix product state',
    qubits: c.qubits,
    peakBond: mps.maxBondReached,
    finalBond: Math.max(...MPS.bondDimensions(mps), 1),
    maxBond: mps.maxBond,
    truncations: mps.truncations,
    truncationError: mps.truncationError,
    bytes: MPS.memoryBytes(mps),
    exact: mps.truncations === 0,
    ms, growth, state: mps,
  };
}

/** Largest difference between two flat interleaved state vectors, up to one global phase. */
function worstDifference(a, b) {
  let pr = 0, pi = 0;
  for (let i = 0; i < a.length; i += 2) { pr += a[i] * b[i] + a[i + 1] * b[i + 1]; pi += a[i] * b[i + 1] - a[i + 1] * b[i]; }
  const mag = Math.hypot(pr, pi);
  const sr = mag > 1e-12 ? pr / mag : 1, si = mag > 1e-12 ? pi / mag : 0;
  let worst = 0;
  for (let i = 0; i < a.length; i += 2) {
    const br = b[i] * sr - b[i + 1] * si, bi = b[i] * si + b[i + 1] * sr;
    worst = Math.max(worst, Math.hypot(a[i] - br, a[i + 1] - bi));
  }
  return worst;
}

/**
 * Compressed-domain execution: run the circuit in one compressed representation
 * from start to finish, report how that representation grew, and — when the
 * register is small enough for a dense reference — how far the answer drifted.
 *
 * The dense vector is only ever built for the comparison, and only up to
 * `referenceUpTo` qubits (default 20); above that the report says so instead of
 * quietly skipping the check.
 */
export function runCompressed(circuit, opts = {}) {
  const representation = opts.representation || 'sparse';
  if (representation !== 'sparse' && representation !== 'mps') throw new RewriteError(`runCompressed knows "sparse" and "mps", not "${representation}"`);
  const c = Circuit.from(circuit).bind(opts.params || {});
  const profile = representation === 'sparse' ? profileSparse(c, opts) : profileMps(c, opts);
  const referenceUpTo = opts.referenceUpTo ?? 20;
  let comparison = { checked: false, reason: `the dense reference is only built up to ${referenceUpTo} qubits, and this circuit has ${c.qubits}` };
  if (c.qubits <= referenceUpTo) {
    const dense = denseEvolve(c).state;
    const compressed = representation === 'sparse' ? Sparse.toStatevector(profile.state) : MPS.toStatevector(profile.state);
    const worst = worstDifference(dense, compressed);
    comparison = {
      checked: true, worst,
      exact: worst < 1e-9,
      reason: worst < 1e-9
        ? `matches the dense state to ${worst.toExponential(1)} (one global phase allowed)`
        : `differs from the dense state by ${worst.toExponential(2)}: ${representation === 'mps' ? `the bond limit of ${profile.maxBond} truncated ${profile.truncations} time(s)` : 'this is a bug, because the sparse backend is exact'}`,
    };
  }
  const denseBytes = 2 ** c.qubits * 16;
  return {
    ...profile,
    comparison,
    growthFactor: representation === 'sparse'
      ? profile.peakActive / Math.max(1, 2 ** c.qubits)
      : profile.peakBond / Math.max(1, profile.maxBond),
    denseBytes,
    saving: denseBytes > 0 ? 1 - profile.bytes / denseBytes : 0,
    reading: representation === 'sparse'
      ? `Ran in the sparse map: at most ${profile.peakActive} of ${2 ** c.qubits} amplitudes were ever active (${(profile.bytes / 1024).toFixed(1)} KiB against ${(denseBytes / 1024).toFixed(1)} KiB dense), ${comparison.checked ? comparison.reason : comparison.reason}.`
      : `Ran as an MPS: the bond dimension reached ${profile.peakBond} of a permitted ${profile.maxBond}, ${profile.truncations ? `truncating ${profile.truncations} time(s) for a discarded weight of ${profile.truncationError.toExponential(2)}` : 'with no truncation at all'}; ${comparison.checked ? comparison.reason : comparison.reason}.`,
  };
}

/**
 * The measured comparison a structured workload deserves: the circuit as written
 * and as rewritten, each run in both compressed representations.
 */
export function compareRewrite(circuit, opts = {}) {
  const rewrite = rewriteForSparsity(circuit);
  const pick = (c) => ({
    sparse: profileSparse(c, opts),
    mps: profileMps(c, { maxBond: opts.maxBond ?? 64, cutoff: opts.cutoff ?? 1e-12 }),
  });
  const before = pick(circuit), after = pick(rewrite.circuit);
  const dense = denseEvolve(Circuit.from(circuit).bind(opts.params || {})).state;
  const same = Math.max(
    worstDifference(dense, Sparse.toStatevector(after.sparse.state)),
    worstDifference(dense, MPS.toStatevector(after.mps.state)),
  );
  const helped = after.sparse.peakActive < before.sparse.peakActive || after.mps.peakBond < before.mps.peakBond || after.sparse.ms < before.sparse.ms;
  return {
    rewrite,
    before: { peakActive: before.sparse.peakActive, peakBond: before.mps.peakBond, sparseMs: before.sparse.ms, mpsMs: before.mps.ms, ops: rewrite.before },
    after: { peakActive: after.sparse.peakActive, peakBond: after.mps.peakBond, sparseMs: after.sparse.ms, mpsMs: after.mps.ms, ops: rewrite.after },
    equivalent: same < 1e-9,
    worstDifference: same,
    helped,
    reading: `${rewrite.reading} Peak active amplitudes ${before.sparse.peakActive} → ${after.sparse.peakActive}, peak bond ${before.mps.peakBond} → ${after.mps.peakBond}, sparse run ${before.sparse.ms.toFixed(2)} ms → ${after.sparse.ms.toFixed(2)} ms. ${helped ? 'The rewrite helped on this workload.' : 'The rewrite did not make this workload cheaper; it is kept only because it is exact and never larger.'} The rewritten circuit matches the dense state to ${same.toExponential(1)}.`,
  };
}
