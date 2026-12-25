/**
 * src/core/gates.js — the Sansqrit Visual gate library.
 *
 * Conventions (identical to Qiskit / OpenQASM so exports are faithful):
 *   • Little-endian: qubit 0 is the least-significant bit of a basis index,
 *     and bit strings are printed with qubit 0 on the right.
 *   • For an operation on qubits [q0, q1, ...] the local matrix index uses
 *     bit j for qubits[j]. For controlled gates the control(s) come first in
 *     the qubit list (cx: [control, target]).
 *
 * Each gate definition:
 *   id      canonical lower-case name (also the OpenQASM 3 stdgates name where one exists)
 *   label   short label drawn on the composer
 *   name    human name
 *   nq      number of qubits (0 = variadic, see `variadic`)
 *   params  parameter names
 *   ctrl    number of leading control qubits
 *   base    id of the gate applied to the remaining qubits when controls are 1
 *   u(p)    matrix of the gate itself when ctrl === 0 (dimension 2^nq)
 *   inv(p)  → [id, params] of the inverse gate
 *   group   palette group
 *   clifford / diagonal / hermitian flags used by planners and optimisers
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { cmat, identity, controlled, kronLow, scale, add } from './linalg.js';

const S2 = Math.SQRT1_2;
const I2 = identity(2);
const X = cmat(2, [0, 1, 1, 0]);
const Y = cmat(2, [0, [0, -1], [0, 1], 0]);
const Z = cmat(2, [1, 0, 0, -1]);
const H = cmat(2, [S2, S2, S2, -S2]);

const e = (t) => [Math.cos(t), Math.sin(t)];
const cis = (t, s = 1) => [s * Math.cos(t), s * Math.sin(t)];

function uMat(theta, phi, lam) {
  const c = Math.cos(theta / 2), s = Math.sin(theta / 2);
  return cmat(2, [c, cis(lam, -s), cis(phi, s), cis(phi + lam, c)]);
}

const neg = (p) => p.map(v => (typeof v === 'number' ? -v : `-(${v})`));

/** @type {Record<string, any>} */
export const GATES = {};
function def(g) {
  g.params = g.params || [];
  g.ctrl = g.ctrl || 0;
  g.kind = g.kind || 'unitary';
  GATES[g.id] = g;
}

// ── single-qubit, fixed ───────────────────────────────────────────────────────
def({ id: 'id', label: 'I', name: 'Identity', nq: 1, group: 'pauli', u: () => I2, inv: (p) => ['id', p], clifford: true, diagonal: true, hermitian: true });
def({ id: 'x', label: 'X', name: 'Pauli-X (NOT)', nq: 1, group: 'pauli', u: () => X, inv: (p) => ['x', p], clifford: true, hermitian: true });
def({ id: 'y', label: 'Y', name: 'Pauli-Y', nq: 1, group: 'pauli', u: () => Y, inv: (p) => ['y', p], clifford: true, hermitian: true });
def({ id: 'z', label: 'Z', name: 'Pauli-Z', nq: 1, group: 'pauli', u: () => Z, inv: (p) => ['z', p], clifford: true, diagonal: true, hermitian: true });
def({ id: 'h', label: 'H', name: 'Hadamard', nq: 1, group: 'clifford', u: () => H, inv: (p) => ['h', p], clifford: true, hermitian: true });
def({ id: 's', label: 'S', name: 'S (√Z)', nq: 1, group: 'clifford', u: () => cmat(2, [1, 0, 0, [0, 1]]), inv: (p) => ['sdg', p], clifford: true, diagonal: true });
def({ id: 'sdg', label: 'S†', name: 'S-dagger', nq: 1, group: 'clifford', u: () => cmat(2, [1, 0, 0, [0, -1]]), inv: (p) => ['s', p], clifford: true, diagonal: true });
def({ id: 't', label: 'T', name: 'T (π/8)', nq: 1, group: 'phase', u: () => cmat(2, [1, 0, 0, e(Math.PI / 4)]), inv: (p) => ['tdg', p], diagonal: true });
def({ id: 'tdg', label: 'T†', name: 'T-dagger', nq: 1, group: 'phase', u: () => cmat(2, [1, 0, 0, e(-Math.PI / 4)]), inv: (p) => ['t', p], diagonal: true });
def({ id: 'sx', label: '√X', name: 'Sqrt-X', nq: 1, group: 'clifford', u: () => cmat(2, [[0.5, 0.5], [0.5, -0.5], [0.5, -0.5], [0.5, 0.5]]), inv: (p) => ['sxdg', p], clifford: true });
def({ id: 'sxdg', label: '√X†', name: 'Sqrt-X dagger', nq: 1, group: 'clifford', u: () => cmat(2, [[0.5, -0.5], [0.5, 0.5], [0.5, 0.5], [0.5, -0.5]]), inv: (p) => ['sx', p], clifford: true });

// ── single-qubit, parameterised ───────────────────────────────────────────────
def({ id: 'rx', label: 'RX', name: 'X rotation', nq: 1, params: ['theta'], group: 'rotation',
  u: ([t]) => { const c = Math.cos(t / 2), s = Math.sin(t / 2); return cmat(2, [c, [0, -s], [0, -s], c]); }, inv: (p) => ['rx', neg(p)] });
def({ id: 'ry', label: 'RY', name: 'Y rotation', nq: 1, params: ['theta'], group: 'rotation',
  u: ([t]) => { const c = Math.cos(t / 2), s = Math.sin(t / 2); return cmat(2, [c, -s, s, c]); }, inv: (p) => ['ry', neg(p)] });
def({ id: 'rz', label: 'RZ', name: 'Z rotation', nq: 1, params: ['theta'], group: 'rotation',
  u: ([t]) => cmat(2, [e(-t / 2), 0, 0, e(t / 2)]), inv: (p) => ['rz', neg(p)], diagonal: true });
def({ id: 'p', label: 'P', name: 'Phase', nq: 1, params: ['lambda'], group: 'phase',
  u: ([l]) => cmat(2, [1, 0, 0, e(l)]), inv: (p) => ['p', neg(p)], diagonal: true });
def({ id: 'u', label: 'U', name: 'General U(θ,φ,λ)', nq: 1, params: ['theta', 'phi', 'lambda'], group: 'rotation',
  u: ([t, ph, l]) => uMat(t, ph, l), inv: ([t, ph, l]) => ['u', [neg([t])[0], neg([l])[0], neg([ph])[0]]] });
def({ id: 'u2', label: 'U2', name: 'U2(φ,λ)', nq: 1, params: ['phi', 'lambda'], group: 'rotation',
  u: ([ph, l]) => uMat(Math.PI / 2, ph, l), inv: ([ph, l]) => ['u', [-Math.PI / 2, neg([l])[0], neg([ph])[0]]] });
def({ id: 'r', label: 'R', name: 'R(θ,φ) axis rotation', nq: 1, params: ['theta', 'phi'], group: 'rotation',
  u: ([t, ph]) => { const c = Math.cos(t / 2), s = Math.sin(t / 2); return cmat(2, [c, [-s * Math.sin(ph), -s * Math.cos(ph)], [s * Math.sin(ph), -s * Math.cos(ph)], c]); },
  inv: ([t, ph]) => ['r', [neg([t])[0], ph]] });

// ── two-qubit, non-controlled ─────────────────────────────────────────────────
const P2 = (a, b) => kronLow(a, b); // a on qubits[0], b on qubits[1]
def({ id: 'swap', label: 'SWAP', name: 'Swap', nq: 2, group: 'multi', symmetric: true,
  u: () => cmat(4, [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1]), inv: (p) => ['swap', p], clifford: true, hermitian: true });
def({ id: 'iswap', label: 'iSWAP', name: 'iSwap', nq: 2, group: 'multi', symmetric: true,
  u: () => cmat(4, [1, 0, 0, 0, 0, 0, [0, 1], 0, 0, [0, 1], 0, 0, 0, 0, 0, 1]), inv: (p) => ['iswapdg', p], clifford: true });
def({ id: 'iswapdg', label: 'iSWAP†', name: 'iSwap dagger', nq: 2, group: 'multi', symmetric: true, hidden: true,
  u: () => cmat(4, [1, 0, 0, 0, 0, 0, [0, -1], 0, 0, [0, -1], 0, 0, 0, 0, 0, 1]), inv: (p) => ['iswap', p], clifford: true });
def({ id: 'ecr', label: 'ECR', name: 'Echoed cross-resonance', nq: 2, group: 'multi',
  u: () => scale(add(P2(X, I2), P2(Y, X), -1), S2), inv: (p) => ['ecr', p], clifford: true, hermitian: true });
def({ id: 'dcx', label: 'DCX', name: 'Double CNOT', nq: 2, group: 'multi',
  u: () => cmat(4, [1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0]), inv: (p) => ['dcxdg', p], clifford: true });
def({ id: 'dcxdg', label: 'DCX†', name: 'Double CNOT dagger', nq: 2, group: 'multi', hidden: true,
  u: () => cmat(4, [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0]), inv: (p) => ['dcx', p], clifford: true });
def({ id: 'rxx', label: 'RXX', name: 'XX rotation (Mølmer–Sørensen)', nq: 2, params: ['theta'], group: 'entangling', symmetric: true,
  u: ([t]) => { const c = Math.cos(t / 2), s = Math.sin(t / 2); const m = [0, -s]; return cmat(4, [c, 0, 0, m, 0, c, m, 0, 0, m, c, 0, m, 0, 0, c]); }, inv: (p) => ['rxx', neg(p)] });
def({ id: 'ryy', label: 'RYY', name: 'YY rotation', nq: 2, params: ['theta'], group: 'entangling', symmetric: true,
  u: ([t]) => { const c = Math.cos(t / 2), s = Math.sin(t / 2); const a = [0, s], m = [0, -s]; return cmat(4, [c, 0, 0, a, 0, c, m, 0, 0, m, c, 0, a, 0, 0, c]); }, inv: (p) => ['ryy', neg(p)] });
def({ id: 'rzz', label: 'RZZ', name: 'ZZ rotation', nq: 2, params: ['theta'], group: 'entangling', symmetric: true, diagonal: true,
  u: ([t]) => cmat(4, [e(-t / 2), 0, 0, 0, 0, e(t / 2), 0, 0, 0, 0, e(t / 2), 0, 0, 0, 0, e(-t / 2)]), inv: (p) => ['rzz', neg(p)] });
def({ id: 'rzx', label: 'RZX', name: 'ZX rotation', nq: 2, params: ['theta'], group: 'entangling',
  u: ([t]) => { const c = Math.cos(t / 2), s = Math.sin(t / 2); const m = [0, -s], a = [0, s]; return cmat(4, [c, 0, m, 0, 0, c, 0, a, m, 0, c, 0, 0, a, 0, c]); }, inv: (p) => ['rzx', neg(p)] });

// ── controlled gates (controls first) ─────────────────────────────────────────
const C = (id, label, name, base, extra = {}) => def({
  id, label, name, nq: (extra.nc || 1) + GATES[base].nq, ctrl: extra.nc || 1, base, params: GATES[base].params, group: extra.group || 'controlled',
  inv: (p) => { const [bid, bp] = GATES[base].inv(p); const map = extra.invMap || {}; return [map[bid] || ('c'.repeat(extra.nc || 1) + bid), bp]; },
  clifford: !!extra.clifford, diagonal: !!GATES[base].diagonal, hermitian: !!GATES[base].hermitian, symmetric: !!extra.symmetric,
});
C('cx', 'CX', 'Controlled-X (CNOT)', 'x', { clifford: true });
C('cy', 'CY', 'Controlled-Y', 'y', { clifford: true });
C('cz', 'CZ', 'Controlled-Z', 'z', { clifford: true, symmetric: true });
C('ch', 'CH', 'Controlled-H', 'h');
C('cs', 'CS', 'Controlled-S', 's', { symmetric: true, invMap: { sdg: 'csdg' } });
C('csdg', 'CS†', 'Controlled-S dagger', 'sdg', { symmetric: true, invMap: { s: 'cs' } });
C('csx', 'C√X', 'Controlled-√X', 'sx', { invMap: { sxdg: 'csxdg' } });
C('csxdg', 'C√X†', 'Controlled-√X dagger', 'sxdg', { invMap: { sx: 'csx' } });
GATES.csxdg.hidden = true;
C('cp', 'CP', 'Controlled-phase', 'p', { symmetric: true });
C('crx', 'CRX', 'Controlled-RX', 'rx');
C('cry', 'CRY', 'Controlled-RY', 'ry');
C('crz', 'CRZ', 'Controlled-RZ', 'rz');
C('cu', 'CU', 'Controlled-U(θ,φ,λ)', 'u');
C('ccx', 'CCX', 'Toffoli', 'x', { nc: 2, group: 'multi' });
C('ccz', 'CCZ', 'Doubly-controlled Z', 'z', { nc: 2, group: 'multi', symmetric: true });
C('cswap', 'CSWAP', 'Fredkin', 'swap', { group: 'multi' });

// ── variadic multi-controlled gates: qubits = [...controls, target] ───────────
def({ id: 'mcx', label: 'MCX', name: 'Multi-controlled X', nq: 0, variadic: 'controls', base: 'x', group: 'multi', inv: (p) => ['mcx', p], hermitian: true });
def({ id: 'mcz', label: 'MCZ', name: 'Multi-controlled Z', nq: 0, variadic: 'controls', base: 'z', group: 'multi', inv: (p) => ['mcz', p], hermitian: true, diagonal: true, symmetric: true });
def({ id: 'mcp', label: 'MCP', name: 'Multi-controlled phase', nq: 0, variadic: 'controls', base: 'p', params: ['lambda'], group: 'multi', inv: (p) => ['mcp', neg(p)], diagonal: true, symmetric: true });

// ── non-unitary / directive operations ────────────────────────────────────────
def({ id: 'measure', label: 'M', name: 'Measure (Z basis)', nq: 1, kind: 'measure', group: 'nonunitary' });
def({ id: 'reset', label: '|0⟩', name: 'Reset to |0⟩', nq: 1, kind: 'reset', group: 'nonunitary' });
def({ id: 'barrier', label: '┆', name: 'Barrier', nq: 0, variadic: 'all', kind: 'barrier', group: 'nonunitary' });
def({ id: 'delay', label: 'Delay', name: 'Delay (idle)', nq: 1, params: ['duration'], kind: 'delay', group: 'nonunitary' });
// explicit matrix gate: op.matrix holds a Float64Array / number[] (2^k × 2^k, interleaved)
def({ id: 'unitary', label: 'U★', name: 'Custom unitary', nq: 0, variadic: 'targets', kind: 'unitary', group: 'custom' });

export const GATE_GROUPS = [
  { id: 'pauli', name: 'Pauli' },
  { id: 'clifford', name: 'Clifford' },
  { id: 'phase', name: 'Phase' },
  { id: 'rotation', name: 'Rotations' },
  { id: 'controlled', name: 'Controlled' },
  { id: 'entangling', name: 'Two-qubit rotations' },
  { id: 'multi', name: 'Multi-qubit' },
  { id: 'nonunitary', name: 'Measure & control' },
];

/** Aliases accepted on import (OpenQASM 2 qelib1, Qiskit, Cirq-ish, legacy Sanskrit DSL). */
export const GATE_ALIASES = {
  i: 'id', cnot: 'cx', cnot_gate: 'cx', toffoli: 'ccx', ccnot: 'ccx', fredkin: 'cswap', phase: 'p', u1: 'p', u3: 'u',
  cphase: 'cp', cu1: 'cp', cu3: 'cu', sqrtx: 'sx', v: 'sx', vdg: 'sxdg', ms: 'rxx', xx: 'rxx', yy: 'ryy', zz: 'rzz', zx: 'rzx',
  mct: 'mcx', c3x: 'mcx', c4x: 'mcx', mcphase: 'mcp', hadamard: 'h', not: 'x',
};

export function gateDef(id) {
  const g = GATES[id] || GATES[GATE_ALIASES[id]];
  if (!g) throw new Error(`Unknown gate "${id}"`);
  return g;
}
export function hasGate(id) { return !!(GATES[id] || GATES[GATE_ALIASES[id]]); }

/**
 * Describe how to apply an op: { targets, controls, u } where `u` is the
 * matrix on the target qubits (dimension 2^targets.length) and `controls`
 * are qubits that must all be 1. Numeric params only (bind first).
 */
export function resolveOp(op) {
  const g = gateDef(op.gate);
  const extra = op.controls || [];
  const p = op.params || [];
  if (g.kind === 'unitary' && g.id === 'unitary') {
    const m = op.matrix instanceof Float64Array ? op.matrix : Float64Array.from(op.matrix || []);
    return { targets: op.qubits, controls: extra, u: m };
  }
  if (g.variadic === 'controls') {
    const t = op.qubits[op.qubits.length - 1];
    return { targets: [t], controls: [...op.qubits.slice(0, -1), ...extra], u: GATES[g.base].u(p) };
  }
  if (g.ctrl > 0) {
    return { targets: op.qubits.slice(g.ctrl), controls: [...op.qubits.slice(0, g.ctrl), ...extra], u: GATES[g.base].u(p) };
  }
  return { targets: op.qubits, controls: extra, u: g.u(p) };
}

/** Full matrix of an op on its own qubits (controls low, as listed). Numeric params only. */
export function opMatrix(op) {
  const g = gateDef(op.gate);
  const { targets, controls, u } = resolveOp(op);
  if (!controls.length) return u;
  // qubit order of the returned matrix: op.qubits order, then extra controls.
  // For named controlled gates the controls are already the leading (low) qubits.
  if (!(op.controls && op.controls.length)) return controlled(u, controls.length);
  // extra controls appended after the gate's own qubits: build by permutation.
  const own = g.variadic === 'controls' ? op.qubits.length - 1 : g.ctrl;
  const inner = own ? controlled(u, own) : u;            // on op.qubits
  const k = op.qubits.length, ne = op.controls.length, d = 1 << (k + ne);
  const out = identity(d);
  const di = 1 << k, mask = ((1 << ne) - 1) << k;
  for (let i = 0; i < di; i++) for (let j = 0; j < di; j++) {
    const r = i | mask, c = j | mask;
    out[2 * (r * d + c)] = inner[2 * (i * di + j)];
    out[2 * (r * d + c) + 1] = inner[2 * (i * di + j) + 1];
  }
  void targets;
  return out;
}

/** Number of qubits a gate id needs, or null when variadic. */
export function gateArity(id) { const g = gateDef(id); return g.nq || null; }

export const PAULI = { I: I2, X, Y, Z };
export { I2, X as PX, Y as PY, Z as PZ, H as HAD, uMat };
