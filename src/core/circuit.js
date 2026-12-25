/**
 * src/core/circuit.js — the circuit model shared by the composer, the
 * simulators, the transpiler, the exporters and the notebook.
 *
 * Plain-JSON shape (this is what is saved in workspace files and sent over the API):
 *
 *   {
 *     name: "bell",
 *     qubits: 2,                // number of qubits
 *     clbits: 2,                // number of classical bits
 *     phase: 0,                 // global phase (radians)
 *     ops: [
 *       { gate: "h",  qubits: [0] },
 *       { gate: "cx", qubits: [0, 1] },
 *       { gate: "rz", qubits: [1], params: ["theta/2"] },      // numbers or expression strings
 *       { gate: "x",  qubits: [2], controls: [0, 1] },          // extra positive controls
 *       { gate: "measure", qubits: [0], clbits: [0] },
 *       { gate: "x",  qubits: [1], cond: { bits: [0], value: 1 } }, // classical feed-forward
 *       { gate: "my_block", qubits: [0, 1], params: [0.3] },    // call of a custom gate
 *     ],
 *     gates: {                  // custom gate definitions (hierarchical blocks)
 *       my_block: { qubits: 2, params: ["a"], ops: [ ...ops on local qubits 0..1... ] }
 *     },
 *     meta: {}                  // free-form (column layout hints, descriptions, provenance)
 *   }
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { GATES, GATE_ALIASES, gateDef, hasGate } from './gates.js';
import { evalParam, freeSymbols } from './expr.js';

export class CircuitError extends Error {}

export class Circuit {
  constructor(qubits = 1, clbits = 0, name = 'circuit') {
    this.name = name;
    this.qubits = qubits;
    this.clbits = clbits;
    this.phase = 0;
    this.ops = [];
    this.gates = {};
    this.meta = {};
  }

  // ── construction ────────────────────────────────────────────────────────────
  static from(json) {
    if (json instanceof Circuit) return json.clone();
    const c = new Circuit(json.qubits | 0, json.clbits | 0, json.name || 'circuit');
    c.phase = json.phase || 0;
    c.ops = (json.ops || []).map(cloneOp);
    c.gates = JSON.parse(JSON.stringify(json.gates || {}));
    c.meta = JSON.parse(JSON.stringify(json.meta || {}));
    return c;
  }

  toJSON() {
    return {
      name: this.name, qubits: this.qubits, clbits: this.clbits, phase: this.phase,
      ops: this.ops.map(opToJSON), gates: this.gates, meta: this.meta,
    };
  }

  clone() { return Circuit.from(this.toJSON()); }

  /** Append an operation. `qubits` may be a number or an array. */
  add(gate, qubits, params = [], extra = {}) {
    const id = GATES[gate] ? gate : (GATE_ALIASES[gate] || gate);
    const op = { gate: id, qubits: Array.isArray(qubits) ? qubits.slice() : [qubits] };
    if (params && params.length) op.params = params.slice();
    Object.assign(op, extra);
    this.ops.push(op);
    return this;
  }

  measure(qubit, clbit = qubit) {
    if (clbit >= this.clbits) this.clbits = clbit + 1;
    return this.add('measure', [qubit], [], { clbits: [clbit] });
  }
  measureAll() {
    if (this.clbits < this.qubits) this.clbits = this.qubits;
    for (let q = 0; q < this.qubits; q++) this.measure(q, q);
    return this;
  }
  barrier(qubits) { return this.add('barrier', qubits || range(this.qubits)); }
  reset(q) { return this.add('reset', [q]); }

  // ── inspection ──────────────────────────────────────────────────────────────
  /** Throws CircuitError describing the first structural problem found. */
  validate() {
    const check = (ops, nq, ncl, defs, where) => {
      ops.forEach((op, i) => {
        const at = `${where} op ${i} (${op.gate})`;
        const custom = defs[op.gate];
        if (!custom && !hasGate(op.gate)) throw new CircuitError(`${at}: unknown gate`);
        const qs = [...(op.qubits || []), ...(op.controls || [])];
        if (!qs.length) throw new CircuitError(`${at}: no qubits`);
        if (new Set(qs).size !== qs.length) throw new CircuitError(`${at}: repeated qubit`);
        for (const q of qs) if (!Number.isInteger(q) || q < 0 || q >= nq) throw new CircuitError(`${at}: qubit ${q} out of range (0..${nq - 1})`);
        if (custom) {
          if (op.qubits.length !== custom.qubits) throw new CircuitError(`${at}: expects ${custom.qubits} qubits`);
          if ((op.params || []).length !== (custom.params || []).length) throw new CircuitError(`${at}: expects ${(custom.params || []).length} parameters`);
          return;
        }
        const g = gateDef(op.gate);
        if (g.nq && op.qubits.length !== g.nq) throw new CircuitError(`${at}: expects ${g.nq} qubit(s), got ${op.qubits.length}`);
        if (g.variadic === 'controls' && op.qubits.length < 2) throw new CircuitError(`${at}: needs at least one control and a target`);
        if (g.id === 'unitary') {
          const d = 1 << op.qubits.length;
          if (!op.matrix || op.matrix.length !== 2 * d * d) throw new CircuitError(`${at}: matrix must be ${d}×${d}`);
        } else if ((op.params || []).length !== g.params.length) {
          throw new CircuitError(`${at}: expects ${g.params.length} parameter(s), got ${(op.params || []).length}`);
        }
        if (g.kind === 'measure') {
          const cb = op.clbits || [];
          if (cb.length !== 1 || cb[0] < 0 || cb[0] >= ncl) throw new CircuitError(`${at}: classical bit out of range`);
        }
        if (op.cond) for (const b of op.cond.bits || []) if (b < 0 || b >= ncl) throw new CircuitError(`${at}: condition bit ${b} out of range`);
      });
    };
    check(this.ops, this.qubits, this.clbits, this.gates, 'circuit');
    for (const [name, d] of Object.entries(this.gates)) check(d.ops || [], d.qubits, 0, this.gates, `gate ${name}`);
    return true;
  }

  /** Free symbolic parameters, sorted. */
  parameters() {
    const acc = new Set();
    const walk = (ops, bound) => {
      for (const op of ops) for (const p of op.params || []) {
        for (const s of freeSymbols(p)) if (!bound.has(s)) acc.add(s);
      }
    };
    walk(this.ops, new Set());
    return [...acc].sort();
  }

  /** Bind symbolic parameters to numbers. Returns a new circuit with numeric params; throws if any stay unbound. */
  bind(values = {}) {
    const flat = this.expand();
    flat.ops = flat.ops.map(op => (op.params ? { ...op, params: op.params.map(p => evalParam(p, values)) } : op));
    flat.phase = evalParam(flat.phase || 0, values);
    return flat;
  }

  /** Inline custom gate calls (recursively). Parameters stay symbolic. */
  expand(maxDepth = 32) {
    const out = new Circuit(this.qubits, this.clbits, this.name);
    out.phase = this.phase; out.meta = JSON.parse(JSON.stringify(this.meta));
    const emit = (ops, qmap, env, depth, extraControls, cond) => {
      if (depth > maxDepth) throw new CircuitError('Custom gate recursion too deep');
      for (const op of ops) {
        const d = this.gates[op.gate];
        const qubits = op.qubits.map(q => qmap[q]);
        const controls = [...(op.controls || []).map(q => qmap[q]), ...extraControls];
        const params = (op.params || []).map(p => substitute(p, env));
        const c = op.cond || cond;
        if (d && !GATES[op.gate]) {
          const env2 = {};
          (d.params || []).forEach((n, i) => { env2[n] = params[i]; });
          emit(d.ops || [], qubits, env2, depth + 1, controls, c);
        } else {
          const o = { gate: GATES[op.gate] ? op.gate : GATE_ALIASES[op.gate] || op.gate, qubits };
          if (params.length) o.params = params;
          if (controls.length) o.controls = controls;
          if (op.clbits) o.clbits = op.clbits.slice();
          if (c) o.cond = { bits: c.bits.slice(), value: c.value };
          if (op.matrix) o.matrix = Array.from(op.matrix);
          if (op.label) o.label = op.label;
          out.ops.push(o);
        }
      }
    };
    emit(this.ops, range(this.qubits), {}, 0, [], null);
    return out;
  }

  /** Circuit that undoes this one (unitary ops only; throws on measure/reset). */
  inverse() {
    const flat = this.expand();
    const out = new Circuit(this.qubits, this.clbits, this.name + '_dg');
    out.phase = typeof flat.phase === 'number' ? -flat.phase : `-(${flat.phase})`;
    for (let i = flat.ops.length - 1; i >= 0; i--) {
      const op = flat.ops[i];
      const g = gateDef(op.gate);
      if (g.kind === 'barrier') { out.ops.push(cloneOp(op)); continue; }
      if (g.kind === 'delay') { out.ops.push(cloneOp(op)); continue; }
      if (g.kind !== 'unitary') throw new CircuitError(`Cannot invert non-unitary operation "${op.gate}"`);
      if (op.cond) throw new CircuitError('Cannot invert a classically conditioned operation');
      if (g.id === 'unitary') {
        const d = 1 << op.qubits.length, m = op.matrix, inv = new Array(m.length);
        for (let r = 0; r < d; r++) for (let c = 0; c < d; c++) { inv[2 * (c * d + r)] = m[2 * (r * d + c)]; inv[2 * (c * d + r) + 1] = -m[2 * (r * d + c) + 1]; }
        out.ops.push({ ...cloneOp(op), matrix: inv });
        continue;
      }
      const [id, params] = g.inv(op.params || []);
      const o = { gate: id, qubits: op.qubits.slice() };
      if (params && params.length) o.params = params;
      if (op.controls) o.controls = op.controls.slice();
      out.ops.push(o);
    }
    return out;
  }

  /** ASAP layering: returns an array of layers, each an array of op indices. Barriers align everything they touch. */
  layers() {
    const level = new Array(this.qubits).fill(0);
    const clevel = new Array(Math.max(1, this.clbits)).fill(0);
    const layers = [];
    this.ops.forEach((op, i) => {
      const qs = touched(op, this.qubits);
      let l = 0;
      for (const q of qs) l = Math.max(l, level[q]);
      const cbs = [...(op.clbits || []), ...((op.cond && op.cond.bits) || [])];
      for (const b of cbs) l = Math.max(l, clevel[b] || 0);
      // a measurement or conditional draws a line down to the classical register: block everything below
      const span = (cbs.length ? range(this.qubits).filter(q => q >= Math.min(...qs)) : rangeIncl(Math.min(...qs), Math.max(...qs)));
      for (const q of span) l = Math.max(l, level[q]);
      (layers[l] = layers[l] || []).push(i);
      for (const q of span) level[q] = l + 1;
      for (const b of cbs) clevel[b] = l + 1;
    });
    return layers.filter(Boolean);
  }

  /** Depth counting only real operations (no barriers), ASAP on the qubits each op touches. */
  depth() {
    const level = new Array(this.qubits).fill(0);
    let d = 0;
    for (const op of this.ops) {
      const g = GATES[op.gate];
      if (g && g.kind === 'barrier') continue;
      const qs = touched(op, this.qubits);
      let l = 0;
      for (const q of qs) l = Math.max(l, level[q]);
      for (const q of qs) level[q] = l + 1;
      d = Math.max(d, l + 1);
    }
    return d;
  }

  countOps() {
    const counts = {};
    for (const op of this.ops) counts[op.gate] = (counts[op.gate] || 0) + 1;
    return counts;
  }

  /** Summary statistics used throughout the UI and by the planner. */
  stats() {
    const flat = this.expand();
    let twoQ = 0, multiQ = 0, t = 0, nonClifford = 0, measures = 0, resets = 0, conds = 0, gates = 0, diagonal = 0;
    let lastMeasureSeen = false, midCircuit = false;
    const measured = new Set();
    for (const op of flat.ops) {
      const g = gateDef(op.gate);
      if (g.kind === 'barrier' || g.kind === 'delay') continue;
      if (g.kind === 'measure') { measures++; lastMeasureSeen = true; measured.add(op.qubits[0]); continue; }
      if (g.kind === 'reset') { resets++; midCircuit = true; continue; }
      gates++;
      if (op.cond) { conds++; midCircuit = true; }
      const nq = op.qubits.length + (op.controls ? op.controls.length : 0);
      if (nq === 2) twoQ++; else if (nq > 2) multiQ++;
      if (op.gate === 't' || op.gate === 'tdg') t++;
      if (g.diagonal) diagonal++;
      if (!isCliffordOp(op)) nonClifford++;
      if (lastMeasureSeen && op.qubits.concat(op.controls || []).some(q => measured.has(q))) midCircuit = true;
    }
    return {
      qubits: this.qubits, clbits: this.clbits, size: gates, depth: flat.depth(), twoQubit: twoQ, multiQubit: multiQ,
      tCount: t, nonClifford, measurements: measures, resets, conditionals: conds, diagonal,
      clifford: nonClifford === 0, dynamic: midCircuit, parameters: this.parameters(), counts: flat.countOps(),
    };
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────
export function range(n) { return Array.from({ length: n }, (_, i) => i); }
function rangeIncl(a, b) { const out = []; for (let i = a; i <= b; i++) out.push(i); return out; }

function touched(op, nq) {
  const g = GATES[op.gate];
  if (g && g.kind === 'barrier' && !(op.qubits && op.qubits.length)) return range(nq);
  return [...(op.qubits || []), ...(op.controls || [])];
}

export function cloneOp(op) {
  const o = { gate: op.gate, qubits: (op.qubits || []).slice() };
  if (op.params && op.params.length) o.params = op.params.slice();
  if (op.controls && op.controls.length) o.controls = op.controls.slice();
  if (op.clbits) o.clbits = op.clbits.slice();
  if (op.cond) o.cond = { bits: op.cond.bits.slice(), value: op.cond.value };
  if (op.matrix) o.matrix = Array.from(op.matrix);
  if (op.label) o.label = op.label;
  return o;
}
function opToJSON(op) { return cloneOp(op); }

/** Substitute symbols in a parameter expression with other expressions (textually, parenthesised). */
function substitute(p, env) {
  if (typeof p === 'number') return p;
  const keys = Object.keys(env);
  if (!keys.length) return p;
  let s = String(p);
  let changed = false;
  s = s.replace(/[A-Za-z_πτθφλγαβ$][A-Za-z0-9_πτθφλγαβ$]*/g, (m) => {
    if (Object.prototype.hasOwnProperty.call(env, m)) { changed = true; const v = env[m]; return typeof v === 'number' ? `(${v})` : `(${v})`; }
    return m;
  });
  if (!changed) return p;
  // collapse to a number when nothing symbolic is left
  try { if (freeSymbols(s).size === 0) return evalParam(s); } catch { /* keep as expression */ }
  return s;
}

const PI2 = Math.PI / 2;
function isMultipleOf(x, unit) { if (typeof x !== 'number') return false; const r = x / unit; return Math.abs(r - Math.round(r)) < 1e-9; }

/** True when an op (numeric params) is a Clifford operation. */
export function isCliffordOp(op) {
  const g = gateDef(op.gate);
  if (g.kind !== 'unitary') return true;
  const p = op.params || [];
  const extra = op.controls ? op.controls.length : 0;
  if (extra) {
    // one added control on a Pauli is CX / CY / CZ; anything else is treated as non-Clifford
    return extra === 1 && (g.id === 'x' || g.id === 'y' || g.id === 'z');
  }
  if (g.clifford) return true;
  if ((g.id === 'mcx' || g.id === 'mcz') && op.qubits.length === 2) return true;
  if (g.id === 'mcp' && op.qubits.length === 2) return isMultipleOf(p[0], Math.PI);
  // A controlled rotation by a multiple of π is a controlled Pauli up to a phase gate on the control.
  if (g.id === 'crz' || g.id === 'crx' || g.id === 'cry') return isMultipleOf(p[0], Math.PI);
  switch (g.id) {
    case 'rx': case 'ry': case 'rz': case 'p': return isMultipleOf(p[0], PI2);
    case 'rzz': case 'rxx': case 'ryy': case 'rzx': return isMultipleOf(p[0], PI2);
    case 'cp': case 'crz': case 'crx': case 'cry': return isMultipleOf(p[0], 2 * Math.PI) || (g.id === 'cp' && isMultipleOf(p[0], Math.PI));
    case 'u': return isMultipleOf(p[0], PI2) && isMultipleOf(p[1], PI2) && isMultipleOf(p[2], PI2);
    case 'u2': return isMultipleOf(p[0], PI2) && isMultipleOf(p[1], PI2);
    case 'r': return isMultipleOf(p[0], PI2) && isMultipleOf(p[1], PI2);
    default: return false;
  }
}

/**
 * Convert between the flat op list and the composer's column grid.
 * A grid is an array of columns; each column is an array of ops whose
 * vertical spans do not overlap.
 */
export function toColumns(circuit) {
  const c = Circuit.from(circuit);
  return c.layers().map(layer => layer.map(i => cloneOp(c.ops[i])));
}
export function fromColumns(columns, base) {
  const c = new Circuit(base.qubits, base.clbits, base.name);
  c.phase = base.phase || 0; c.gates = base.gates || {}; c.meta = base.meta || {};
  for (const col of columns) for (const op of col) c.ops.push(cloneOp(op));
  return c;
}

/** Bit string of an integer, qubit 0 rightmost. */
export function bitstring(i, n) { return i.toString(2).padStart(n, '0'); }
