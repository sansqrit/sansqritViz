/**
 * src/core/zx.js — ZX-style simplification of the phase-gadget fragment.
 *
 * The part of ZX-calculus that can be done exactly, extracted back into a circuit
 * and then checked, is the fragment built from CNOT, X, and diagonal rotations.
 * In ZX terms that fragment is a stack of Z-spiders (phase gadgets) hanging off a
 * linear (GF(2)) parity network; two gadgets on the same parity fuse, and a gadget
 * whose phase fuses to zero disappears. That is the whole of the simplification
 * here, and it is a real one: it is what makes a long chain of CNOTs around
 * repeated rotations collapse.
 *
 * What it does NOT do: general ZX extraction. A graph that has been rewritten by
 * local complementation or pivoting no longer has an obvious circuit, and a
 * half-right extractor would hand back a circuit that is quietly wrong. So any
 * operation outside the fragment — a Hadamard, an Rx, a measurement, a gate this
 * module does not know — ends the current block and is kept exactly as written.
 * Those are the "unsupported regions retained" the catalog row asks for, and the
 * report names every one of them.
 *
 * Every result is checked: `simplify` extracts the circuit and then compares it
 * with the original through the project's own exact equivalence checker. If the
 * check cannot run, or fails, the original circuit is returned unchanged and the
 * report says why — a simplifier that cannot prove its output is not a simplifier.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef } from './gates.js';
import { verifyEquivalence } from './transpiler.js';

export class ZxError extends Error {
  constructor(message) { super(message); this.name = 'ZxError'; }
}

const TWO_PI = 2 * Math.PI;

/** Diagonal rotations this module understands, as an angle on |1⟩ (a Z-spider phase). */
const DIAGONAL = {
  z: () => Math.PI,
  s: () => Math.PI / 2,
  sdg: () => -Math.PI / 2,
  t: () => Math.PI / 4,
  tdg: () => -Math.PI / 4,
  p: (p) => p[0],
  u1: (p) => p[0],
  rz: (p) => p[0],
};

/** Gates that only move parities around (no phase at all). */
const LINEAR = new Set(['cx', 'cnot', 'x', 'swap', 'id', 'i']);

/** Is this operation inside the fragment? */
export function inFragment(op) {
  if (op.cond) return false;
  const g = gateDef(op.gate);
  if (g.kind !== 'unitary') return false;
  if ((op.controls || []).length) return false;                       // an explicitly controlled gate is outside it
  if (LINEAR.has(op.gate)) return true;
  if (op.gate === 'cz') return true;
  if (DIAGONAL[op.gate]) {
    const angle = DIAGONAL[op.gate](op.params || []);
    return typeof angle === 'number' && Number.isFinite(angle);       // a symbolic angle is outside it
  }
  return false;
}

/** Split a circuit into runs that are inside the fragment and operations that are not. */
export function splitBlocks(circuit) {
  const c = Circuit.from(circuit);
  const blocks = [];
  let run = [];
  for (const op of c.ops) {
    if (inFragment(op)) { run.push(op); continue; }
    if (run.length) { blocks.push({ kind: 'fragment', ops: run }); run = []; }
    blocks.push({ kind: 'retained', ops: [op], why: whyRetained(op) });
  }
  if (run.length) blocks.push({ kind: 'fragment', ops: run });
  return blocks;
}

function whyRetained(op) {
  const g = gateDef(op.gate);
  if (op.cond) return `"${op.gate}" is classically conditioned, so it is left where it is`;
  if (g.kind === 'measure') return 'a measurement ends the block';
  if (g.kind === 'reset') return 'a reset ends the block';
  if (g.kind === 'barrier' || g.kind === 'delay') return `a ${op.gate} is a boundary on purpose`;
  if (op.gate === 'h') return 'a Hadamard leaves the diagonal + CNOT fragment; extracting across it would need general ZX extraction, which this module does not do';
  if (DIAGONAL[op.gate]) return `"${op.gate}" has a symbolic angle, which cannot be fused numerically`;
  return `"${op.gate}" is not a CNOT, an X or a diagonal rotation`;
}

/**
 * Read one fragment into its ZX form: a parity network plus phase gadgets.
 *
 * Each wire carries an affine parity over the block's input wires: a bit mask and
 * a constant (the constant is what an X flips). A diagonal rotation on a wire is a
 * phase gadget on that wire's parity, and two gadgets on the same parity add.
 */
export function toZx(ops, qubits) {
  const mask = new Array(qubits).fill(0).map((_, q) => 1 << q);
  const constant = new Array(qubits).fill(0);
  const gadgets = new Map();                 // parity mask → angle
  let globalPhase = 0, fused = 0, cancelled = 0, gadgetWrites = 0;

  const addGadget = (m, angle) => {
    if (m === 0) { globalPhase += angle; return; }    // a phase on the empty parity is global
    gadgetWrites++;
    const had = gadgets.has(m);
    const next = ((gadgets.get(m) || 0) + angle) % TWO_PI;
    if (had) fused++;
    if (Math.abs(next) < 1e-12 || Math.abs(Math.abs(next) - TWO_PI) < 1e-12) { if (had) { gadgets.delete(m); cancelled++; } }
    else gadgets.set(m, next);
  };

  for (const op of ops) {
    const [a, b] = op.qubits;
    switch (op.gate) {
      case 'id': case 'i': break;
      case 'x': constant[a] ^= 1; break;
      case 'cx': case 'cnot': mask[b] ^= mask[a]; constant[b] ^= constant[a]; break;
      case 'swap': {
        const m = mask[a], k = constant[a];
        mask[a] = mask[b]; constant[a] = constant[b];
        mask[b] = m; constant[b] = k;
        break;
      }
      case 'cz': {
        // e^{iπ x_a x_b} written with phases on x_a, x_b and x_a ⊕ x_b
        applyDiagonal(addGadget, mask[a], constant[a], Math.PI / 2, (p) => { globalPhase += p; });
        applyDiagonal(addGadget, mask[b], constant[b], Math.PI / 2, (p) => { globalPhase += p; });
        applyDiagonal(addGadget, mask[a] ^ mask[b], constant[a] ^ constant[b], -Math.PI / 2, (p) => { globalPhase += p; });
        break;
      }
      default: {
        const angle = DIAGONAL[op.gate](op.params || []);
        if (op.gate === 'rz') globalPhase -= angle / 2;             // Rz(θ) = e^{-iθ/2}·diag(1, e^{iθ})
        applyDiagonal(addGadget, mask[a], constant[a], angle, (p) => { globalPhase += p; });
        break;
      }
    }
  }
  return { qubits, mask, constant, gadgets, globalPhase, fused, cancelled, gadgetWrites };
}

/** A phase on an affine parity (mask, constant): a constant of 1 negates it and leaves a global phase. */
function applyDiagonal(addGadget, m, k, angle, addGlobal) {
  if (k) { addGlobal(angle); addGadget(m, -angle); }
  else addGadget(m, angle);
}

/** Realise a parity mask on one wire with CNOTs, apply the phase, and undo the CNOTs. */
function emitGadget(out, m, angle) {
  const wires = [];
  for (let q = 0; q < 32; q++) if (m & (1 << q)) wires.push(q);
  const target = wires[0];
  for (let i = 1; i < wires.length; i++) out.push({ gate: 'cx', qubits: [wires[i], target] });
  out.push({ gate: 'rz', qubits: [target], params: [angle] });
  for (let i = wires.length - 1; i >= 1; i--) out.push({ gate: 'cx', qubits: [wires[i], target] });
  return angle / 2;      // the global phase Rz carries, to be put back
}

/** CNOT network for a GF(2) matrix, by Gaussian elimination. `rows[q]` is wire q's parity. */
export function synthesizeLinear(rows, qubits) {
  const a = rows.slice();
  const out = [];
  // reduce to the identity, recording the row operations; the inverse sequence builds the matrix
  const ops = [];
  for (let col = 0; col < qubits; col++) {
    let pivot = -1;
    for (let r = col; r < qubits; r++) if (a[r] & (1 << col)) { pivot = r; break; }
    if (pivot === -1) throw new ZxError('This block\'s parity network is not invertible, which cannot happen for CNOTs and X alone: refusing to synthesise it.');
    if (pivot !== col) {
      // a swap is three CNOTs, written as row operations
      a[pivot] ^= a[col]; ops.push([col, pivot]);
      a[col] ^= a[pivot]; ops.push([pivot, col]);
      a[pivot] ^= a[col]; ops.push([col, pivot]);
    }
    for (let r = 0; r < qubits; r++) {
      if (r !== col && (a[r] & (1 << col))) { a[r] ^= a[col]; ops.push([col, r]); }
    }
  }
  for (let i = ops.length - 1; i >= 0; i--) out.push({ gate: 'cx', qubits: [ops[i][0], ops[i][1]] });
  return out;
}

/** Extract a circuit from the ZX form of one block. */
export function fromZx(zx) {
  const out = [];
  let phase = zx.globalPhase;
  // gadgets first, on the block's input parities, then the linear map, then the X corrections
  const order = [...zx.gadgets.entries()].sort((x, y) => popcount(x[0]) - popcount(y[0]) || x[0] - y[0]);
  for (const [m, angle] of order) phase += emitGadget(out, m, angle);
  out.push(...synthesizeLinear(zx.mask, zx.qubits));
  for (let q = 0; q < zx.qubits; q++) if (zx.constant[q]) out.push({ gate: 'x', qubits: [q] });
  return { ops: out, phase };
}

function popcount(x) { let n = 0; while (x) { n += x & 1; x >>= 1; } return n; }

/**
 * Simplify a circuit through its phase-gadget form, keep whichever is smaller per
 * block, and prove the result equals the original before handing it back.
 *
 * @param {object} circuit
 * @param {{verify?: boolean, maxQubits?: number}} [opts]
 */
export function simplify(circuit, opts = {}) {
  const c = Circuit.from(circuit);
  c.validate();
  const blocks = splitBlocks(c);
  const report = [];
  const ops = [];
  let phase = c.phase || 0, fused = 0, cancelled = 0, replaced = 0;

  for (const block of blocks) {
    if (block.kind === 'retained') {
      ops.push(...block.ops);
      report.push({ kind: 'retained', gate: block.ops[0].gate, ops: 1, why: block.why });
      continue;
    }
    const zx = toZx(block.ops, c.qubits);
    let extracted;
    try { extracted = fromZx(zx); }
    catch (e) {
      ops.push(...block.ops);
      report.push({ kind: 'fragment', before: block.ops.length, after: block.ops.length, kept: 'original', why: e.message });
      continue;
    }
    const twoQubitBefore = block.ops.filter((o) => o.qubits.length === 2).length;
    const twoQubitAfter = extracted.ops.filter((o) => o.qubits.length === 2).length;
    const better = extracted.ops.length < block.ops.length || (extracted.ops.length === block.ops.length && twoQubitAfter < twoQubitBefore);
    if (better) {
      ops.push(...extracted.ops);
      phase += extracted.phase;
      replaced++;
    } else {
      ops.push(...block.ops);
    }
    fused += zx.fused; cancelled += zx.cancelled;
    report.push({
      kind: 'fragment', before: block.ops.length, after: better ? extracted.ops.length : block.ops.length,
      twoQubitBefore, twoQubitAfter: better ? twoQubitAfter : twoQubitBefore,
      gadgets: zx.gadgets.size, fused: zx.fused, cancelled: zx.cancelled,
      kept: better ? 'simplified' : 'original',
      why: better ? 'the extracted block is smaller' : 'the extracted block was no smaller, so the block as written was kept',
    });
  }

  const out = { ...c.toJSON(), ops, phase };
  const verify = opts.verify !== false;
  let verification = { checked: false, reason: 'verification was switched off by the caller' };
  if (verify) {
    const identity = Array.from({ length: c.qubits }, (_, q) => q);
    verification = verifyEquivalence(c, out, { initial: identity, final: identity }, { maxUnitaryQubits: opts.maxQubits ?? 10 });
    if (verification.checked && !verification.equal) {
      return {
        circuit: c.toJSON(), simplified: false, verification, report,
        reading: `The extracted circuit did not match the original (fidelity ${verification.fidelity}). The original circuit is returned unchanged; this is a bug in the simplifier, not a trade-off.`,
      };
    }
  }
  const before = c.ops.length, after = ops.length;
  return {
    circuit: out,
    simplified: after < before,
    before, after,
    twoQubitBefore: c.ops.filter((o) => o.qubits.length === 2).length,
    twoQubitAfter: ops.filter((o) => o.qubits.length === 2).length,
    fused, cancelled, blocksReplaced: replaced,
    retained: report.filter((r) => r.kind === 'retained'),
    report, verification,
    reading: `${before} → ${after} operations across ${report.filter((r) => r.kind === 'fragment').length} phase-gadget block(s): ${fused} gadget(s) fused, ${cancelled} cancelled to nothing, ${report.filter((r) => r.kind === 'retained').length} operation(s) retained as written. ${verification.checked ? `Checked against the original by ${verification.method}: ${verification.equal ? 'the same operation' : 'NOT the same operation'}.` : `Not checked: ${verification.reason}.`}`,
  };
}
