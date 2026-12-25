/**
 * src/core/exporters.js — code generators (circuit → SDK source / interchange text)
 * and importers (text → circuit JSON).
 *
 * How every generator works
 *   1. validate, bind `opts.params`, inline custom gates (hierarchy is only kept by the QASM formats);
 *   2. rewrite the ops into the target's native gate set with `lowerOps` (qasm.js): every rule is an exact,
 *      numerically verified decomposition, and extra controls are either mapped to the target's own
 *      control modifier or decomposed exactly;
 *   3. print one line per native op.
 * Anything the target cannot express (feed-forward on Braket/IonQ, non-Clifford gates in Stim, unbound
 * symbols in JSON formats, …) throws `ExportError`; nothing is silently dropped except `delay`/`barrier`,
 * which are identities and are emitted as comments where the target has no equivalent.
 *
 * Qubit-order notes (our convention = Qiskit: qubit 0 is the least-significant bit, bit strings print
 * qubit/clbit 0 on the right):
 *   qiskit, ionq, quirk, sansqrit_*  little-endian like us.
 *   cirq, braket, pennylane, cudaq, qsharp, quil  print results with qubit 0 on the LEFT. Gate calls are
 *   unaffected (they name qubits explicitly); explicit matrices are passed with the qubit list reversed,
 *   which converts our little-endian matrix into their big-endian one.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { GATES, GATE_ALIASES, opMatrix } from './gates.js';
import { Circuit, isCliffordOp, range } from './circuit.js';
import { isDynamic } from './statevector.js';
import { isUnitary } from './linalg.js';
import {
  ExportError, QasmError, toQasm2, toQasm3, fromQasm, lowerOps, bindParams, formatParam, fmtNumber, unfoldOp, foldOp, DIALECTS,
} from './qasm.js';

export { ExportError };

/** Error raised by `importCircuit` for text that is not valid in the given format. */
export class ImportError extends Error {
  constructor(message, info = {}) { super(message); this.name = 'ImportError'; this.format = info.format || null; this.line = info.line || null; }
}

const PI = Math.PI;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isNum = (p) => typeof p === 'number';
const isZero = (p) => isNum(p) && Math.abs(p) < 1e-14;
const kindOf = (op) => GATES[op.gate].kind;

/** Formats understood by `exportCircuit`. */
export const EXPORT_FORMATS = [
  { id: 'qasm2', name: 'OpenQASM 2.0', language: 'qasm', extension: 'qasm', description: 'OpenQASM 2.0 with qelib1.inc; non-standard gates become gate definitions.' },
  { id: 'qasm3', name: 'OpenQASM 3.0', language: 'qasm', extension: 'qasm', description: 'OpenQASM 3.0 with stdgates.inc, input parameters, ctrl @ modifiers and if blocks.' },
  { id: 'qiskit', name: 'Qiskit', language: 'python', extension: 'py', description: 'IBM Qiskit QuantumCircuit with Parameters, if_test feed-forward and an Aer run snippet.' },
  { id: 'cirq', name: 'Cirq', language: 'python', extension: 'py', description: 'Google Cirq circuit on LineQubits with sympy symbols and classical controls.' },
  { id: 'braket', name: 'Amazon Braket', language: 'python', extension: 'py', description: 'Amazon Braket SDK Circuit with FreeParameters and a LocalSimulator run snippet.' },
  { id: 'pennylane', name: 'PennyLane', language: 'python', extension: 'py', description: 'PennyLane QNode on default.qubit with mid-circuit measurements.' },
  { id: 'qsharp', name: 'Q#', language: 'qsharp', extension: 'qs', description: 'Q# operation using Microsoft.Quantum.Intrinsic gates and Controlled functors.' },
  { id: 'quil', name: 'Quil (pyQuil)', language: 'quil', extension: 'quil', description: 'Rigetti Quil program text; load with pyquil.Program(text).' },
  { id: 'cudaq', name: 'CUDA-Q', language: 'python', extension: 'py', description: 'NVIDIA CUDA-Q Python kernel with cudaq.sample.' },
  { id: 'ionq', name: 'IonQ JSON', language: 'json', extension: 'json', description: 'IonQ native API circuit (ionq.circuit.v0, QIS gate set).' },
  { id: 'quirk', name: 'Quirk', language: 'json', extension: 'json', description: 'Quirk circuit JSON (use opts.url or quirkUrl() for a shareable link).' },
  { id: 'stim', name: 'Stim', language: 'stim', extension: 'stim', description: 'Stim circuit; Clifford circuits only.' },
  { id: 'latex', name: 'LaTeX (quantikz)', language: 'latex', extension: 'tex', description: 'Standalone LaTeX document drawing the circuit with quantikz.' },
  { id: 'json', name: 'Sansqrit Visual JSON', language: 'json', extension: 'json', description: 'The native circuit JSON (lossless).' },
  { id: 'sansqrit_py', name: 'Sansqrit Python SDK', language: 'python', extension: 'py', description: 'Sansqrit V2 CircuitIR builder code with an Emulator run snippet.' },
  { id: 'sansqrit_dsl', name: 'Sansqrit DSL (.sq)', language: 'sansqrit', extension: 'sq', description: 'Sansqrit .sq program using simulate { } and the DSL gate functions.' },
];

// ── shared helpers ───────────────────────────────────────────────────────────
function prepare(circuit, opts, format, numeric) {
  let c = Circuit.from(circuit);
  c.validate();
  c = bindParams(c, opts.params || {});
  const flat = c.expand();
  flat.phase = c.phase;
  const free = flat.parameters();
  if (numeric && free.length) {
    throw new ExportError(`${format} needs numeric parameters: bind ${free.map((s) => `"${s}"`).join(', ')} with opts.params.`, { format });
  }
  return { c: flat, free, name: c.name };
}
function basisOf(format, ids, ctrlIds) {
  const set = new Set(ids), cs = ctrlIds ? new Set(ctrlIds) : null;
  return { name: format, has: (o) => set.has(o.gate), ctrl: cs ? (o) => cs.has(o.gate) : null };
}
function lower(c, basis, format) {
  try { return lowerOps(c.ops, basis); } catch (e) {
    if (e instanceof ExportError) { e.format = format; }
    throw e;
  }
}
const GREEK = { θ: 'theta', φ: 'phi', λ: 'lam', γ: 'gamma', α: 'alpha', β: 'beta', π: 'pi_', τ: 'tau_' };
const PY_KEYWORDS = new Set(['lambda', 'in', 'is', 'if', 'else', 'for', 'while', 'def', 'class', 'import', 'from', 'as', 'not', 'and', 'or', 'pass', 'del', 'global',
  'with', 'yield', 'return', 'try', 'None', 'True', 'False', 'q', 'c', 'qc', 'np', 'circuit', 'cirq', 'qml', 'dev', 'math', 'sympy', 'cudaq', 'result', 'print']);
/** A safe identifier for Python-like targets. */
function ident(name) {
  let s = String(name).replace(/[θφλγαβπτ]/g, (m) => GREEK[m]).replace(/[^A-Za-z0-9_]/g, '_');
  if (/^[0-9]/.test(s)) s = `p_${s}`;
  if (PY_KEYWORDS.has(s)) s += '_';
  return s;
}
const fnMap = (table, where) => (f, args) => {
  const n = table[f] || table[f.toLowerCase()];
  if (!n) throw new ExportError(`Function "${f}" has no equivalent in ${where}; bind the parameter to a number first.`);
  return `${n}(${args.join(', ')})`;
};
const pyDialect = (pi, fns, where) => ({ num: (x) => fmtNumber(x, { pi }), pi, pow: (a, b) => `${a}**${b}`, fn: fnMap(fns, where), sym: ident });
const NP_FNS = { sin: 'np.sin', cos: 'np.cos', tan: 'np.tan', exp: 'np.exp', ln: 'np.log', log: 'np.log', sqrt: 'np.sqrt', asin: 'np.arcsin', acos: 'np.arccos',
  atan: 'np.arctan', arcsin: 'np.arcsin', arccos: 'np.arccos', arctan: 'np.arctan', abs: 'np.abs' };

function pyComplex(re, im) {
  const z = (x) => (Math.abs(x) < 1e-15 ? 0 : x);
  re = z(re); im = z(im);
  if (im === 0) return String(re);
  if (re === 0) return `${im}j`;
  return `${re}${im < 0 ? '-' : '+'}${Math.abs(im)}j`;
}
function pyMatrix(m) {
  const d = Math.round(Math.sqrt(m.length / 2));
  const rows = [];
  for (let r = 0; r < d; r++) rows.push(`[${range(d).map((c) => pyComplex(m[2 * (r * d + c)], m[2 * (r * d + c) + 1])).join(', ')}]`);
  return `np.array([${rows.join(', ')}])`;
}
const condBits = (cond) => cond.bits.map((b, j) => [b, Math.floor(cond.value / 2 ** j) % 2]);
/** Measurements that are followed by nothing on their qubit and are never used for feed-forward. */
function terminalMeasures(c, format, what) {
  const map = [];
  const measured = new Set();
  for (const op of c.ops) {
    const k = kindOf(op);
    if (op.cond) throw new ExportError(`${what} cannot express classically conditioned operations (feed-forward).`, { format, gate: op.gate });
    if (k === 'reset') throw new ExportError(`${what} cannot express a mid-circuit reset.`, { format, gate: 'reset' });
    if (k === 'barrier' || k === 'delay') continue;
    const qs = [...op.qubits, ...(op.controls || [])];
    if (qs.some((q) => measured.has(q))) throw new ExportError(`${what} cannot express operations after a measurement (mid-circuit measurement on qubit ${qs.find((q) => measured.has(q))}).`, { format, gate: op.gate });
    if (k === 'measure') { measured.add(op.qubits[0]); map.push([op.qubits[0], op.clbits[0]]); }
  }
  return map;
}
const header = (lines, c, tag) => lines.push(`${tag} ${c.name || 'circuit'} — generated by Sansqrit Visual`);

// ═════════════════════════════════════════════════════════════════════════════
//  Qiskit
// ═════════════════════════════════════════════════════════════════════════════
const QISKIT_NATIVE = ['id', 'x', 'y', 'z', 'h', 's', 'sdg', 't', 'tdg', 'sx', 'sxdg', 'rx', 'ry', 'rz', 'p', 'u', 'r', 'swap', 'iswap', 'ecr', 'dcx', 'rxx', 'ryy', 'rzz', 'rzx',
  'cx', 'cy', 'cz', 'ch', 'cs', 'csdg', 'csx', 'cp', 'crx', 'cry', 'crz', 'cu', 'ccx', 'ccz', 'cswap', 'mcx', 'mcp', 'unitary'];
function exportQiskit(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'qiskit', false);
  const d = pyDialect('np.pi', NP_FNS, 'Qiskit parameter expressions');
  const f = (p) => formatParam(p, d);
  const low = lower(c, basisOf('qiskit', QISKIT_NATIVE), 'qiskit');
  const L = ['import numpy as np', 'from qiskit import QuantumCircuit'];
  if (free.length) L.push('from qiskit.circuit import Parameter');
  L.push('');
  header(L, c, '#');
  for (const s of free) L.push(`${ident(s)} = Parameter("${s}")`);
  const phase = pAddSafe(low.phase, c.phase);
  L.push(`qc = QuantumCircuit(${c.qubits}${c.clbits ? `, ${c.clbits}` : ''}${isZero(phase) ? '' : `, global_phase=${f(phase)}`})`);
  for (const op of low.ops) {
    const q = op.qubits, p = (op.params || []).map(f);
    let line;
    switch (op.gate) {
      case 'measure': line = `qc.measure(${q[0]}, ${op.clbits[0]})`; break;
      case 'reset': line = `qc.reset(${q[0]})`; break;
      case 'barrier': line = `qc.barrier(${q.join(', ')})`; break;
      case 'delay': line = `qc.delay(${p[0]}, ${q[0]})`; break;
      case 'mcx': line = `qc.mcx([${q.slice(0, -1).join(', ')}], ${q[q.length - 1]})`; break;
      case 'mcp': line = `qc.mcp(${p[0]}, [${q.slice(0, -1).join(', ')}], ${q[q.length - 1]})`; break;
      case 'cu': line = `qc.cu(${p.join(', ')}, 0, ${q.join(', ')})`; break;
      // Qiskit's unitary() uses the same little-endian convention as our matrices
      case 'unitary': line = `qc.unitary(${pyMatrix(op.matrix)}, [${q.join(', ')}])`; break;
      default: line = `qc.${op.gate}(${[...p, ...q].join(', ')})`;
    }
    if (op.cond && op.gate !== 'barrier') {
      const bits = condBits(op.cond);
      bits.forEach(([b, v], k) => L.push(`${'    '.repeat(k)}with qc.if_test((qc.clbits[${b}], ${v})):`));
      L.push('    '.repeat(bits.length) + line);
    } else L.push(line);
  }
  if (opts.run !== false) {
    L.push('', '# Run on the local Aer simulator (pip install qiskit qiskit-aer)', 'from qiskit import transpile', 'from qiskit_aer import AerSimulator', '',
      'backend = AerSimulator()');
    if (free.length) L.push(`bound = qc.assign_parameters({${free.map((s) => `${ident(s)}: 0.0`).join(', ')}})  # choose parameter values`);
    const target = free.length ? 'bound' : 'qc';
    if (c.ops.some((op) => op.gate === 'measure')) {
      L.push(`counts = backend.run(transpile(${target}, backend), shots=${opts.shots || 1024}).result().get_counts()`, 'print(counts)');
    } else {
      L.push('from qiskit.quantum_info import Statevector', `print(Statevector(${target}))`);
    }
  }
  return `${L.join('\n')}\n`;
}
function pAddSafe(a, b) {
  if (isNum(a) && isNum(b)) return a + b;
  if (isZero(a)) return b;
  if (isZero(b)) return a;
  return `(${a})+(${b})`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Cirq
// ═════════════════════════════════════════════════════════════════════════════
const CIRQ_BASE = ['id', 'x', 'y', 'z', 'h', 's', 'sdg', 't', 'tdg', 'sx', 'sxdg', 'rx', 'ry', 'rz', 'p', 'swap', 'iswap', 'iswapdg', 'rxx', 'ryy', 'rzz', 'unitary'];
function exportCirq(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'cirq', false);
  const d = pyDialect('np.pi', { sin: 'sympy.sin', cos: 'sympy.cos', tan: 'sympy.tan', exp: 'sympy.exp', ln: 'sympy.log', log: 'sympy.log', sqrt: 'sympy.sqrt' }, 'Cirq (sympy)');
  const f = (p) => formatParam(p, d);
  const turns = (p) => (isNum(p) ? fmtNumber(p / PI) : `(${f(p)})/np.pi`); // exponent of a *PowGate
  const low = lower(c, basisOf('cirq', [...CIRQ_BASE, 'cx', 'cz', 'ccx', 'ccz', 'cswap'], CIRQ_BASE), 'cirq');
  const Q = (i) => `q[${i}]`;
  const FIXED = { id: 'cirq.I', x: 'cirq.X', y: 'cirq.Y', z: 'cirq.Z', h: 'cirq.H', s: 'cirq.S', sdg: '(cirq.S**-1)', t: 'cirq.T', tdg: '(cirq.T**-1)', sx: '(cirq.X**0.5)',
    sxdg: '(cirq.X**-0.5)', swap: 'cirq.SWAP', iswap: 'cirq.ISWAP', iswapdg: '(cirq.ISWAP**-1)', cx: 'cirq.CNOT', cz: 'cirq.CZ', ccx: 'cirq.CCX', ccz: 'cirq.CCZ', cswap: 'cirq.CSWAP' };
  const L = ['import numpy as np', 'import cirq'];
  if (free.length || c.ops.some((op) => op.cond)) L.push('import sympy');
  L.push('');
  header(L, c, '#');
  L.push('# Cirq prints basis states with q[0] on the left (big-endian); Sansqrit and Qiskit print it on the right.');
  for (const s of free) L.push(`${ident(s)} = sympy.Symbol("${s}")`);
  L.push(`q = cirq.LineQubit.range(${c.qubits})`, 'circuit = cirq.Circuit()');
  for (const op of low.ops) {
    const q = op.qubits.map(Q), p = op.params || [];
    let e;
    switch (op.gate) {
      case 'measure': e = `cirq.measure(${q[0]}, key="c${op.clbits[0]}")`; break;
      case 'reset': e = `cirq.reset(${q[0]})`; break;
      case 'barrier': L.push(`# barrier on ${op.qubits.join(', ')}`); continue;
      case 'delay': L.push(`# delay(${p[0]}) on qubit ${op.qubits[0]} (identity)`); continue;
      case 'rx': case 'ry': case 'rz': e = `cirq.${op.gate}(${f(p[0])}).on(${q[0]})`; break;
      case 'p': e = `cirq.ZPowGate(exponent=${turns(p[0])}).on(${q[0]})`; break;
      // exp(-i·θ/2·P⊗P): a PowGate with global_shift=-0.5, exactly like cirq.rx is defined from XPowGate
      case 'rxx': case 'ryy': case 'rzz': e = `cirq.${op.gate.slice(1).toUpperCase()}PowGate(exponent=${turns(p[0])}, global_shift=-0.5).on(${q.join(', ')})`; break;
      // MatrixGate is big-endian in its qubit list: reversing the list converts our little-endian matrix
      case 'unitary': e = `cirq.MatrixGate(${pyMatrix(op.matrix)}).on(${q.slice().reverse().join(', ')})`; break;
      default: e = `${FIXED[op.gate]}(${q.join(', ')})`;
    }
    if (op.controls && op.controls.length) e += `.controlled_by(${op.controls.map(Q).join(', ')})`;
    if (op.cond) {
      const conds = condBits(op.cond).map(([b, v]) => (v ? `"c${b}"` : `cirq.SympyCondition(sympy.Eq(sympy.Symbol("c${b}"), 0))`));
      e += `.with_classical_controls(${conds.join(', ')})`;
    }
    L.push(`circuit.append(${e})`);
  }
  if (!isZero(pAddSafe(low.phase, c.phase)) && isNum(c.phase) && !isZero(c.phase)) L.push(`# global phase ${f(c.phase)} omitted (unobservable)`);
  if (opts.run !== false) {
    L.push('', 'print(circuit)', 'simulator = cirq.Simulator()');
    const res = free.length ? `, param_resolver=cirq.ParamResolver({${free.map((s) => `"${s}": 0.0`).join(', ')}})` : '';
    if (c.ops.some((op) => op.gate === 'measure')) L.push(`result = simulator.run(circuit${res}, repetitions=${opts.shots || 1024})`, 'print(result)');
    else L.push(`print(simulator.simulate(circuit${res}))`);
  }
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Amazon Braket
// ═════════════════════════════════════════════════════════════════════════════
const BRAKET = { id: 'i', x: 'x', y: 'y', z: 'z', h: 'h', s: 's', sdg: 'si', t: 't', tdg: 'ti', sx: 'v', sxdg: 'vi', rx: 'rx', ry: 'ry', rz: 'rz', p: 'phaseshift', swap: 'swap',
  iswap: 'iswap', ecr: 'ecr', rxx: 'xx', ryy: 'yy', rzz: 'zz', cx: 'cnot', cy: 'cy', cz: 'cz', cp: 'cphaseshift', ccx: 'ccnot', cswap: 'cswap', unitary: 'unitary' };
function exportBraket(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'braket', false);
  const mmap = terminalMeasures(c, 'braket', 'The Amazon Braket circuit model');
  const d = pyDialect('np.pi', {}, 'Braket FreeParameter expressions');
  const f = (p) => formatParam(p, d);
  const low = lower(c, basisOf('braket', Object.keys(BRAKET)), 'braket');
  const L = ['import numpy as np', 'from braket.circuits import Circuit'];
  if (free.length) L.push('from braket.circuits import FreeParameter');
  L.push('from braket.devices import LocalSimulator', '');
  header(L, c, '#');
  L.push('# Braket prints measured bit strings with qubit 0 on the left (big-endian).');
  for (const s of free) L.push(`${ident(s)} = FreeParameter("${s}")`);
  L.push('circ = Circuit()');
  for (const op of low.ops) {
    const q = op.qubits, p = (op.params || []).map(f);
    if (op.gate === 'measure') continue;
    if (op.gate === 'barrier' || op.gate === 'delay') { L.push(`# ${op.gate} on ${q.join(', ')} (no Braket equivalent; identity)`); continue; }
    // Braket matrices are big-endian in the target list: reverse it for our little-endian matrix
    if (op.gate === 'unitary') L.push(`circ.unitary(matrix=${pyMatrix(op.matrix)}, targets=[${q.slice().reverse().join(', ')}])`);
    else L.push(`circ.${BRAKET[op.gate]}(${[...q, ...p].join(', ')})`);
  }
  if (mmap.length) {
    L.push(`circ.measure([${mmap.map(([q]) => q).join(', ')}])  # classical bits: ${mmap.map(([q, b]) => `c[${b}] <- q[${q}]`).join(', ')}`);
  }
  if (opts.run !== false) {
    L.push('', 'device = LocalSimulator()');
    const inputs = free.length ? `, inputs={${free.map((s) => `"${s}": 0.0`).join(', ')}}` : '';
    L.push(`result = device.run(circ, shots=${opts.shots || 1024}${inputs}).result()`, 'print(result.measurement_counts)');
  }
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  PennyLane
// ═════════════════════════════════════════════════════════════════════════════
const PL_FIXED = { id: 'Identity', x: 'PauliX', y: 'PauliY', z: 'PauliZ', h: 'Hadamard', s: 'S', t: 'T', sx: 'SX', swap: 'SWAP', iswap: 'ISWAP', ecr: 'ECR', cx: 'CNOT', cy: 'CY',
  cz: 'CZ', ch: 'CH', ccx: 'Toffoli', ccz: 'CCZ', cswap: 'CSWAP', mcx: 'MultiControlledX' };
const PL_PARAM = { rx: 'RX', ry: 'RY', rz: 'RZ', p: 'PhaseShift', u: 'U3', u2: 'U2', rxx: 'IsingXX', ryy: 'IsingYY', rzz: 'IsingZZ', crx: 'CRX', cry: 'CRY', crz: 'CRZ', cp: 'ControlledPhaseShift' };
const PL_BASE = ['id', 'x', 'y', 'z', 'h', 's', 'sdg', 't', 'tdg', 'sx', 'sxdg', 'rx', 'ry', 'rz', 'p', 'u', 'u2', 'swap', 'iswap', 'ecr', 'rxx', 'ryy', 'rzz', 'unitary'];
function exportPennylane(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'pennylane', false);
  const d = pyDialect('np.pi', NP_FNS, 'PennyLane');
  const f = (p) => formatParam(p, d);
  const low = lower(c, basisOf('pennylane', [...PL_BASE, ...Object.keys(PL_FIXED), ...Object.keys(PL_PARAM)], PL_BASE), 'pennylane');
  const dynamic = isDynamic(c);
  const hasMeasure = c.ops.some((op) => op.gate === 'measure');
  const W = (q) => (q.length === 1 ? `wires=${q[0]}` : `wires=[${q.join(', ')}]`);
  const body = [];
  const mvar = new Map(); // clbit → python variable of the latest mid-circuit measurement
  const finalMap = new Map(); // clbit → qubit (static circuits)
  for (const op of low.ops) {
    const q = op.qubits, p = (op.params || []).map(f);
    let e;
    switch (op.gate) {
      case 'measure':
        if (dynamic) { mvar.set(op.clbits[0], `m${op.clbits[0]}`); body.push(`m${op.clbits[0]} = qml.measure(${q[0]})`); } else finalMap.set(op.clbits[0], q[0]);
        continue;
      case 'reset': body.push(`qml.measure(${q[0]}, reset=True)`); continue;
      case 'barrier': body.push(`qml.Barrier(${W(q)})`); continue;
      case 'delay': body.push(`# delay(${p[0]}) on wire ${q[0]} (identity)`); continue;
      case 'sdg': case 'tdg': case 'sxdg': e = `qml.adjoint(qml.${{ sdg: 'S', tdg: 'T', sxdg: 'SX' }[op.gate]}(${W(q)}))`; break;
      // QubitUnitary is big-endian in its wire list: reverse it for our little-endian matrix
      case 'unitary': e = `qml.QubitUnitary(${pyMatrix(op.matrix)}, wires=[${q.slice().reverse().join(', ')}])`; break;
      default: e = own(PL_FIXED, op.gate) ? `qml.${PL_FIXED[op.gate]}(${W(q)})` : `qml.${PL_PARAM[op.gate]}(${p.join(', ')}, ${W(q)})`;
    }
    if (op.controls && op.controls.length) e = `qml.ctrl(${e}, control=[${op.controls.join(', ')}])`;
    if (op.cond) {
      const terms = condBits(op.cond).map(([b, v]) => {
        if (!mvar.has(b)) throw new ExportError(`Condition uses classical bit ${b} before any measurement writes it.`, { format: 'pennylane', gate: op.gate });
        return `(${mvar.get(b)} == ${v})`;
      });
      e = `qml.cond(${terms.join(' & ')}, lambda: ${e})()`;
    }
    body.push(e);
  }
  let ret;
  const shots = opts.shots || 1024;
  if (dynamic && mvar.size) {
    // listed from the highest classical bit down, so the printed strings read like ours (bit 0 on the right)
    ret = `return qml.counts(op=[${[...mvar.keys()].sort((a, b) => b - a).map((b) => mvar.get(b)).join(', ')}])`;
  } else if (hasMeasure) {
    ret = `return qml.counts(wires=[${[...finalMap.keys()].sort((a, b) => b - a).map((b) => finalMap.get(b)).join(', ')}])`;
  } else ret = `return qml.state()`;
  const L = ['import numpy as np', 'import pennylane as qml', ''];
  header(L, c, '#');
  L.push('# PennyLane orders basis states with wire 0 as the most-significant bit (big-endian).',
    `dev = qml.device("default.qubit", wires=${c.qubits}${hasMeasure ? `, shots=${shots}` : ''})`, '', '', '@qml.qnode(dev)',
    `def circuit(${free.map(ident).join(', ')}):`, ...(body.length ? body : ['pass']).map((l) => `    ${l}`), `    ${ret}`);
  if (opts.run !== false) L.push('', '', `print(circuit(${free.map(() => '0.0').join(', ')}))`);
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Q#
// ═════════════════════════════════════════════════════════════════════════════
const QS = { id: 'I', x: 'X', y: 'Y', z: 'Z', h: 'H', s: 'S', sdg: 'Adjoint S', t: 'T', tdg: 'Adjoint T', rx: 'Rx', ry: 'Ry', rz: 'Rz', p: 'R1', swap: 'SWAP', rxx: 'Rxx', ryy: 'Ryy',
  rzz: 'Rzz', cx: 'CNOT', cy: 'CY', cz: 'CZ', ccx: 'CCNOT' };
const QS_BASE = ['id', 'x', 'y', 'z', 'h', 's', 'sdg', 't', 'tdg', 'rx', 'ry', 'rz', 'p', 'swap', 'rxx', 'ryy', 'rzz'];
function exportQsharp(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'qsharp', false);
  const d = { num: (x) => fmtNumber(x, { pi: 'PI()', forceDecimal: true }), pi: 'PI()', pow: (a, b) => `${a}^${b}`, sym: ident,
    fn: fnMap({ sin: 'Sin', cos: 'Cos', tan: 'Tan', sqrt: 'Sqrt', ln: 'Log', log: 'Log', asin: 'ArcSin', acos: 'ArcCos', atan: 'ArcTan', arcsin: 'ArcSin', arccos: 'ArcCos', arctan: 'ArcTan' }, 'Q#') };
  const f = (p) => formatParam(p, d);
  const low = lower(c, basisOf('qsharp', Object.keys(QS), QS_BASE), 'qsharp');
  const Q = (i) => `q[${i}]`;
  const body = [];
  for (const op of low.ops) {
    const q = op.qubits.map(Q), p = (op.params || []).map(f);
    let line;
    if (op.gate === 'measure') line = `set c w/= ${op.clbits[0]} <- M(${q[0]});`;
    else if (op.gate === 'reset') line = `Reset(${q[0]});`;
    else if (op.gate === 'barrier' || op.gate === 'delay') { body.push(`// ${op.gate} on ${op.qubits.join(', ')} (identity)`); continue; } else {
      const args = [...p, ...q];
      if (op.controls && op.controls.length) line = `Controlled ${QS[op.gate]}([${op.controls.map(Q).join(', ')}], ${args.length === 1 ? args[0] : `(${args.join(', ')})`});`;
      else line = `${QS[op.gate]}(${args.join(', ')});`;
    }
    if (op.cond) {
      body.push(`if ${condBits(op.cond).map(([b, v]) => `c[${b}] == ${v ? 'One' : 'Zero'}`).join(' and ')} {`, `    ${line}`, '}');
    } else body.push(line);
  }
  const name = ident(c.name || 'Circuit').replace(/^[a-z]/, (m) => m.toUpperCase());
  const L = [`// ${c.name || 'circuit'} — generated by Sansqrit Visual`, '// Result arrays are indexed by classical bit: c[0] is our right-most bit.', 'namespace SansqritExport {',
    '    open Microsoft.Quantum.Intrinsic;', '    open Microsoft.Quantum.Math;', '',
    `    operation ${name}(${free.map((s) => `${ident(s)} : Double`).join(', ')}) : ${c.clbits ? 'Result[]' : 'Unit'} {`, `        use q = Qubit[${c.qubits}];`];
  if (c.clbits) L.push(`        mutable c = [Zero, size = ${c.clbits}];`);
  L.push(...body.map((l) => `        ${l}`), '        ResetAll(q);');
  if (c.clbits) L.push('        return c;');
  L.push('    }', '}');
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Quil
// ═════════════════════════════════════════════════════════════════════════════
const QUIL = { id: 'I', x: 'X', y: 'Y', z: 'Z', h: 'H', s: 'S', sdg: 'DAGGER S', t: 'T', tdg: 'DAGGER T', rx: 'RX', ry: 'RY', rz: 'RZ', p: 'PHASE', swap: 'SWAP', iswap: 'ISWAP', cx: 'CNOT',
  cz: 'CZ', cp: 'CPHASE', ccx: 'CCNOT', cswap: 'CSWAP' };
const QUIL_BASE = ['id', 'x', 'y', 'z', 'h', 's', 'sdg', 't', 'tdg', 'rx', 'ry', 'rz', 'p', 'swap', 'iswap', 'unitary'];
function exportQuil(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'quil', false);
  const d = { num: (x) => fmtNumber(x), pi: 'pi', pow: (a, b) => `${a}^${b}`, sym: ident, fn: fnMap({ sin: 'SIN', cos: 'COS', sqrt: 'SQRT', exp: 'EXP' }, 'Quil') };
  const f = (p) => formatParam(p, d);
  const low = lower(c, basisOf('quil', [...QUIL_BASE, ...Object.keys(QUIL)], QUIL_BASE), 'quil');
  const defs = [], body = [], names = new Map();
  let label = 0;
  const cnum = (re, im) => `${re}${im < 0 ? '-' : '+'}${Math.abs(im)}i`;
  for (const op of low.ops) {
    const q = op.qubits, p = (op.params || []).map(f);
    const lines = [];
    if (op.gate === 'measure') lines.push(`MEASURE ${q[0]} ro[${op.clbits[0]}]`);
    else if (op.gate === 'reset') lines.push(`RESET ${q[0]}`);
    else if (op.gate === 'barrier' || op.gate === 'delay') { body.push(`# ${op.gate} on ${q.join(', ')} (identity)`); continue; } else {
      let g, targets = q;
      if (op.gate === 'unitary') {
        const key = Array.from(op.matrix).join(',');
        if (!names.has(key)) {
          const nm = `U${names.size}`, dim = 1 << q.length;
          names.set(key, nm);
          defs.push(`DEFGATE ${nm}:`, ...range(dim).map((r) => `    ${range(dim).map((col) => cnum(op.matrix[2 * (r * dim + col)], op.matrix[2 * (r * dim + col) + 1])).join(', ')}`), '');
        }
        g = names.get(key);
        targets = q.slice().reverse(); // DEFGATE matrices are big-endian in the qubit list
      } else g = QUIL[op.gate] + (p.length ? `(${p.join(', ')})` : '');
      const ctl = op.controls || [];
      lines.push(`${'CONTROLLED '.repeat(ctl.length)}${g} ${[...ctl, ...targets].join(' ')}`);
    }
    if (op.cond) {
      const lab = `@SKIP${label++}`;
      for (const [b, v] of condBits(op.cond)) body.push(`${v ? 'JUMP-UNLESS' : 'JUMP-WHEN'} ${lab} ro[${b}]`);
      body.push(...lines, `LABEL ${lab}`);
    } else body.push(...lines);
  }
  const L = [`# ${c.name || 'circuit'} — generated by Sansqrit Visual`, '# pyQuil:  from pyquil import Program;  program = Program(open("circuit.quil").read())',
    '# Quil matrices and wavefunction labels are big-endian (first listed qubit is the most significant).'];
  if (c.clbits) L.push(`DECLARE ro BIT[${c.clbits}]`);
  for (const s of free) L.push(`DECLARE ${ident(s)} REAL[1]`);
  L.push(...defs, ...body);
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  CUDA-Q
// ═════════════════════════════════════════════════════════════════════════════
const CQ = { x: 'x', y: 'y', z: 'z', h: 'h', s: 's', t: 't', sdg: 's.adj', tdg: 't.adj', rx: 'rx', ry: 'ry', rz: 'rz', p: 'r1', swap: 'swap' };
const CQ_CTRL = ['x', 'y', 'z', 'h', 's', 't', 'rx', 'ry', 'rz', 'p', 'swap'];
function exportCudaq(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'cudaq', false);
  const d = pyDialect('np.pi', { sin: 'np.sin', cos: 'np.cos', sqrt: 'np.sqrt', exp: 'np.exp' }, 'CUDA-Q kernels');
  const f = (p) => formatParam(p, d);
  const low = lower(c, basisOf('cudaq', Object.keys(CQ), CQ_CTRL), 'cudaq');
  const Q = (i) => `q[${i}]`;
  const body = [];
  for (const op of low.ops) {
    const q = op.qubits.map(Q), p = (op.params || []).map(f);
    let line;
    if (op.gate === 'measure') line = `c${op.clbits[0]} = mz(${q[0]})`;
    else if (op.gate === 'reset') line = `reset(${q[0]})`;
    else if (op.gate === 'barrier' || op.gate === 'delay') { body.push(`# ${op.gate} on ${op.qubits.join(', ')} (identity)`); continue; } else {
      const ctl = (op.controls || []).map(Q);
      line = `${CQ[op.gate]}${ctl.length ? '.ctrl' : ''}(${[...p, ...ctl, ...q].join(', ')})`;
    }
    if (op.cond) body.push(`if ${condBits(op.cond).map(([b, v]) => (v ? `c${b}` : `not c${b}`)).join(' and ')}:`, `    ${line}`);
    else body.push(line);
  }
  const L = ['import numpy as np', 'import cudaq', ''];
  header(L, c, '#');
  L.push('# CUDA-Q prints bit strings with q[0] on the left (big-endian).', '', '@cudaq.kernel', `def circuit(${free.map((s) => `${ident(s)}: float`).join(', ')}):`,
    `    q = cudaq.qvector(${c.qubits})`, ...body.map((l) => `    ${l}`));
  if (opts.run !== false) L.push('', '', `counts = cudaq.sample(circuit${free.map(() => ', 0.0').join('')}, shots_count=${opts.shots || 1024})`, 'print(counts)');
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  IonQ JSON
// ═════════════════════════════════════════════════════════════════════════════
const IONQ = { x: 'x', y: 'y', z: 'z', h: 'h', s: 's', sdg: 'si', t: 't', tdg: 'ti', sx: 'v', sxdg: 'vi', rx: 'rx', ry: 'ry', rz: 'rz', swap: 'swap', rxx: 'xx', ryy: 'yy', rzz: 'zz',
  cx: 'cnot', ccx: 'cnot', mcx: 'cnot' };
function ionqObject(circuit, opts) {
  const { c } = prepare(circuit, opts, 'ionq', true);
  terminalMeasures(c, 'ionq', 'The IonQ circuit format');
  const low = lower(c, basisOf('ionq', Object.keys(IONQ)), 'ionq');
  const out = [];
  for (const op of low.ops) {
    if (op.gate === 'measure' || op.gate === 'barrier' || op.gate === 'delay') continue; // IonQ measures every qubit at the end
    const q = op.qubits, g = { gate: IONQ[op.gate] };
    if (g.gate === 'cnot') { if (q.length === 2) g.control = q[0]; else g.controls = q.slice(0, -1); g.target = q[q.length - 1]; } else if (q.length === 2) g.targets = q.slice();
    else g.target = q[0];
    if (op.params && op.params.length) g.rotation = op.params[0];
    out.push(g);
  }
  return { format: 'ionq.circuit.v0', gateset: 'qis', qubits: c.qubits, circuit: out };
}

// ═════════════════════════════════════════════════════════════════════════════
//  Quirk
// ═════════════════════════════════════════════════════════════════════════════
const QUIRK = { h: 'H', x: 'X', y: 'Y', z: 'Z', s: 'Z^½', sdg: 'Z^-½', t: 'Z^¼', tdg: 'Z^-¼', sx: 'X^½', sxdg: 'X^-½' };
function quirkObject(circuit, opts) {
  const { c } = prepare(circuit, opts, 'quirk', true);
  if (c.qubits > 16) throw new ExportError('Quirk supports at most 16 qubits.', { format: 'quirk' });
  const basis = { name: 'quirk', has: (o) => o.gate === 'swap' || (o.qubits.length === 1 && GATES[o.gate].kind === 'unitary'), ctrl: () => true };
  const low = lower(c, basis, 'quirk');
  const cols = [], frontier = new Array(c.qubits).fill(0), custom = [], customIds = new Map();
  const clbitWire = new Map();
  const num = (re, im) => {
    const z = (x) => (Math.abs(x) < 1e-15 ? 0 : x);
    re = z(re); im = z(im);
    if (im === 0) return String(re);
    return `${re === 0 ? '' : re}${im < 0 ? '-' : re === 0 ? '' : '+'}${Math.abs(im)}i`;
  };
  const cell = (op) => {
    if (own(QUIRK, op.gate)) return QUIRK[op.gate];
    const m = op.gate === 'unitary' ? op.matrix : opMatrix({ gate: op.gate, qubits: [0], params: op.params });
    const text = `{{${num(m[0], m[1])},${num(m[2], m[3])}},{${num(m[4], m[5])},${num(m[6], m[7])}}}`;
    if (!customIds.has(text)) {
      const id = `~g${customIds.size}`;
      customIds.set(text, id);
      custom.push({ id, name: op.gate === 'unitary' ? (op.label || 'U') : `${GATES[op.gate].label}${op.params ? `(${op.params.map((p) => fmtNumber(Number(p.toFixed(4)))).join(',')})` : ''}`, matrix: text });
    }
    return customIds.get(text);
  };
  const touch = (q) => { for (const [b, w] of clbitWire) if (w === q) clbitWire.delete(b); };
  for (const op of low.ops) {
    const k = kindOf(op);
    if (k === 'barrier' || k === 'delay' || op.gate === 'id') continue;
    if (k === 'reset') throw new ExportError('Quirk has no reset operation.', { format: 'quirk', gate: 'reset' });
    const entries = new Map();
    if (k === 'measure') entries.set(op.qubits[0], 'Measure');
    else if (op.gate === 'swap') op.qubits.forEach((q) => entries.set(q, 'Swap'));
    else entries.set(op.qubits[0], cell(op));
    for (const q of op.controls || []) entries.set(q, '•');
    if (op.cond) {
      for (const [b, v] of condBits(op.cond)) {
        const w = clbitWire.get(b);
        if (w === undefined || entries.has(w)) {
          throw new ExportError(`Quirk can only condition on a qubit that was just measured: classical bit ${b} is not available as a measured wire here.`, { format: 'quirk', gate: op.gate });
        }
        entries.set(w, v ? '•' : '◦');
      }
    }
    const plain = entries.size === 1 && op.gate !== 'swap';
    const wires = [...entries.keys()];
    let idx;
    if (plain) {
      idx = frontier[wires[0]];
      while (idx < cols.length && (cols[idx].exclusive || cols[idx].cells.has(wires[0]))) idx++;
    } else idx = cols.length;
    if (idx >= cols.length) { cols.push({ exclusive: !plain, cells: new Map() }); idx = cols.length - 1; }
    for (const [w, e] of entries) cols[idx].cells.set(w, e);
    for (const w of wires) frontier[w] = idx + 1;
    if (k === 'measure') { touch(op.qubits[0]); clbitWire.set(op.clbits[0], op.qubits[0]); } else op.qubits.forEach(touch);
  }
  const obj = { cols: cols.map((col) => { const n = Math.max(...col.cells.keys()) + 1; return range(n).map((w) => (col.cells.has(w) ? col.cells.get(w) : 1)); }) };
  if (custom.length) obj.gates = custom;
  return obj;
}
/** Shareable Quirk link for a circuit (numeric parameters only). */
export function quirkUrl(circuit, opts = {}) {
  return `https://algassert.com/quirk#circuit=${encodeURIComponent(JSON.stringify(quirkObject(circuit, opts)))}`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Stim (Clifford only)
// ═════════════════════════════════════════════════════════════════════════════
const STIM = { id: 'I', x: 'X', y: 'Y', z: 'Z', h: 'H', s: 'S', sdg: 'S_DAG', sx: 'SQRT_X', sxdg: 'SQRT_X_DAG', cx: 'CX', cy: 'CY', cz: 'CZ', swap: 'SWAP', iswap: 'ISWAP', iswapdg: 'ISWAP_DAG' };
const STIM_ROT = { rz: ['S', 'Z', 'S_DAG'], p: ['S', 'Z', 'S_DAG'], rx: ['SQRT_X', 'X', 'SQRT_X_DAG'], ry: ['SQRT_Y', 'Y', 'SQRT_Y_DAG'] };
const quarterTurns = (x) => { const r = x / (PI / 2); return Math.abs(r - Math.round(r)) < 1e-9 ? ((Math.round(r) % 4) + 4) % 4 : null; };
function exportStim(circuit, opts) {
  const { c } = prepare(circuit, opts, 'stim', true);
  for (const op of c.ops) {
    if (!isCliffordOp(op)) {
      throw new ExportError(`Stim only simulates Clifford circuits: "${op.gate}"${op.params ? `(${op.params.map((p) => fmtNumber(p)).join(', ')})` : ''}${op.controls ? ' with extra controls' : ''} is not a Clifford operation.`, { format: 'stim', gate: op.gate });
    }
  }
  const basis = { name: 'stim', has: (o) => own(STIM, o.gate) || (own(STIM_ROT, o.gate) && quarterTurns(o.params[0]) !== null) || GATES[o.gate].kind !== 'unitary' };
  const low = lower(c, basis, 'stim');
  const L = [`# ${c.name || 'circuit'} — generated by Sansqrit Visual (Clifford circuit)`, '# Measurement record k (in program order) is listed next to each M with the classical bit it feeds.'];
  let rec = 0;
  const lastRec = new Map();
  for (const op of low.ops) {
    const q = op.qubits;
    if (op.cond) {
      const bits = condBits(op.cond);
      if (bits.length !== 1 || bits[0][1] !== 1 || !['x', 'y', 'z'].includes(op.gate) || !lastRec.has(bits[0][0])) {
        throw new ExportError('Stim feed-forward is limited to a Pauli X, Y or Z controlled by one measured bit being 1.', { format: 'stim', gate: op.gate });
      }
      L.push(`C${op.gate.toUpperCase()} rec[${lastRec.get(bits[0][0]) - rec}] ${q[0]}`);
      continue;
    }
    if (op.gate === 'measure') { L.push(`M ${q[0]}  # rec ${rec} -> c[${op.clbits[0]}]`); lastRec.set(op.clbits[0], rec); rec++; }
    else if (op.gate === 'reset') L.push(`R ${q[0]}`);
    else if (op.gate === 'barrier') L.push('TICK');
    else if (op.gate === 'delay') L.push(`# delay on ${q[0]}`);
    else if (own(STIM_ROT, op.gate)) { const k = quarterTurns(op.params[0]); if (k) L.push(`${STIM_ROT[op.gate][k - 1]} ${q[0]}`); }
    else L.push(`${STIM[op.gate]} ${q.join(' ')}`);
  }
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  LaTeX (quantikz)
// ═════════════════════════════════════════════════════════════════════════════
function texParam(p) {
  return formatParam(p, DIALECTS.generic).replace(/\bpi\b/g, '\\pi ').replace(/\*/g, '').replace(/_/g, '\\_');
}
function exportLatex(circuit, opts) {
  let c = Circuit.from(circuit);
  c.validate();
  c = bindParams(c, opts.params || {});
  const layers = c.layers();
  const rows = range(c.qubits).map(() => []);
  const label = (name, op) => `\\mathrm{${String(name).replace(/_/g, '\\_')}}${op.params && op.params.length ? `(${op.params.map(texParam).join(',')})` : ''}`
    + (op.cond ? `^{c[${op.cond.bits.join(',')}]=${op.cond.value}}` : '');
  layers.forEach((layer, col) => {
    for (const r of rows) r[col] = '\\qw';
    for (const i of layer) {
      const op = c.ops[i];
      const lib = own(GATES, op.gate) && !c.gates[op.gate] ? GATES[op.gate] : null;
      if (lib && lib.kind === 'barrier') { rows[Math.min(...op.qubits)][col] = '\\qw\\slice{}'; continue; }
      if (lib && lib.kind === 'measure') { rows[op.qubits[0]][col] = `\\meter{$c_{${op.clbits[0]}}$}`; continue; }
      if (lib && lib.kind === 'reset') { rows[op.qubits[0]][col] = '\\gate{\\ket{0}}'; continue; }
      if (lib && lib.kind === 'delay') { rows[op.qubits[0]][col] = `\\gate{${label('Delay', op)}}`; continue; }
      const u = lib ? unfoldOp(op) : { base: op.gate, ctrls: op.controls || [], targets: op.qubits };
      const top = Math.min(...u.targets), bottom = Math.max(...u.targets);
      for (const q of u.ctrls) rows[q][col] = `\\ctrl{${top - q}}`;
      if (u.base === 'x' && u.ctrls.length) rows[top][col] = '\\targ{}';
      else if (u.base === 'z' && u.ctrls.length) rows[top][col] = '\\control{}';
      else if (u.base === 'swap') { rows[top][col] = `\\swap{${bottom - top}}`; rows[bottom][col] = '\\targX{}'; } else {
        const text = label(lib ? (GATES[u.base].label === 'U★' ? (op.label || 'U') : u.base.toUpperCase()) : op.gate, op);
        if (u.targets.length === 1) rows[top][col] = `\\gate{${text}}`;
        else { for (let r = top; r <= bottom; r++) rows[r][col] = ''; rows[top][col] = `\\gate[${bottom - top + 1}]{${text}}`; }
      }
    }
  });
  const L = ['\\documentclass[border=4pt]{standalone}', '\\usepackage{tikz}', '\\usetikzlibrary{quantikz}', '\\begin{document}', '\\begin{quantikz}'];
  rows.forEach((r, q) => L.push(`\\lstick{$q_{${q}}$} & ${r.join(' & ')} & \\qw${q < rows.length - 1 ? ' \\\\' : ''}`));
  L.push('\\end{quantikz}', '\\end{document}');
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Sansqrit V2 Python SDK (sansqrit.quantum.CircuitIR)
//  Method names / argument order follow src/sansqrit/quantum/circuit_ir.py:
//  angle first, then qubits; mcx(controls, target); unitary(matrix, qubits) takes the
//  FIRST listed qubit as the most-significant matrix bit, so the qubit list is reversed.
//  ECR is decomposed: Sansqrit's ECR matrix is not the Qiskit one used here.
// ═════════════════════════════════════════════════════════════════════════════
const SQ_NAME = { id: 'I', x: 'X', y: 'Y', z: 'Z', h: 'H', s: 'S', sdg: 'Sdg', t: 'T', tdg: 'Tdg', sx: 'SX', sxdg: 'SXdg', rx: 'Rx', ry: 'Ry', rz: 'Rz', p: 'Phase', u: 'U3', u2: 'U2',
  swap: 'SWAP', iswap: 'iSWAP', dcx: 'DCX', rxx: 'RXX', ryy: 'RYY', rzz: 'RZZ', rzx: 'RZX', cx: 'CNOT', cy: 'CY', cz: 'CZ', ch: 'CH', csx: 'CSX', cp: 'CP', crx: 'CRx', cry: 'CRy',
  crz: 'CRz', cu: 'CU', ccx: 'Toffoli', ccz: 'CCZ', cswap: 'Fredkin', mcx: 'MCX', mcz: 'MCZ' };
const SQ_METHOD = { id: 'i', x: 'x', y: 'y', z: 'z', h: 'h', s: 's', sdg: 'sdg', t: 't', tdg: 'tdg', sx: 'sx', rx: 'rx', ry: 'ry', rz: 'rz', p: 'p', u: 'u', swap: 'swap', rxx: 'rxx',
  ryy: 'ryy', rzz: 'rzz', cx: 'cx', cy: 'cy', cz: 'cz', ch: 'ch', cp: 'cp', crx: 'crx', cry: 'cry', crz: 'crz', ccx: 'ccx', ccz: 'ccz', cswap: 'cswap' };
function exportSansqritPy(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'sansqrit_py', false);
  const d = pyDialect('math.pi', {}, 'Sansqrit parameter expressions');
  const f = (p) => formatParam(p, d);
  const low = lower(c, basisOf('sansqrit_py', [...Object.keys(SQ_NAME), 'unitary']), 'sansqrit_py');
  const needNp = low.ops.some((op) => op.gate === 'unitary');
  const L = ['import math'];
  if (needNp) L.push('import numpy as np');
  L.push('from sansqrit import Emulator', `from sansqrit.quantum import CircuitIR${free.length ? ', Parameter' : ''}`, '');
  header(L, c, '#');
  for (const s of free) L.push(`${ident(s)} = Parameter("${s}")`);
  L.push(`c = CircuitIR(${c.qubits}, ${c.clbits}, name="${String(c.name || 'circuit').replace(/[^\w -]/g, '_')}")`);
  const phase = pAddSafe(low.phase, c.phase);
  if (isNum(phase) && !isZero(phase)) L.push(`c.global_phase = ${f(phase)}`);
  for (const op of low.ops) {
    const q = op.qubits, p = (op.params || []).map(f);
    let cond = '';
    if (op.cond) {
      const bits = condBits(op.cond);
      if (bits.length !== 1) throw new ExportError('Sansqrit CircuitIR conditions test a single classical bit; this operation is conditioned on several.', { format: 'sansqrit_py', gate: op.gate });
      cond = `, condition=(${bits[0][0]}, ${bits[0][1]})`;
    }
    if (op.gate === 'barrier') L.push(`c.barrier(${q.join(', ')})`);
    else if (op.gate === 'delay') L.push(`# delay(${p[0]}) on qubit ${q[0]} (identity)`);
    else if (op.gate === 'measure') L.push(cond ? `c.append("measure", [${q[0]}], clbits=[${op.clbits[0]}]${cond})` : `c.measure(${q[0]}, ${op.clbits[0]})`);
    else if (op.gate === 'reset') L.push(cond ? `c.append("reset", [${q[0]}]${cond})` : `c.reset(${q[0]})`);
    else if (op.gate === 'unitary') {
      const rev = q.slice().reverse();
      L.push(cond ? `c.append("unitary", [${rev.join(', ')}], matrix=${pyMatrix(op.matrix)}${cond})` : `c.unitary(${pyMatrix(op.matrix)}, [${rev.join(', ')}])`);
    } else if (cond || !own(SQ_METHOD, op.gate)) {
      if (op.gate === 'mcx' && !cond) L.push(`c.mcx([${q.slice(0, -1).join(', ')}], ${q[q.length - 1]})`);
      else if (op.gate === 'mcz' && !cond) L.push(`c.mcz([${q.join(', ')}])`);
      else L.push(`c.append("${SQ_NAME[op.gate]}", [${q.join(', ')}]${p.length ? `, [${p.join(', ')}]` : ''}${cond})`);
    } else L.push(`c.${SQ_METHOD[op.gate]}(${[...p, ...q].join(', ')})`);
  }
  if (opts.run !== false) {
    L.push('');
    const target = free.length ? `c.bind({${free.map((s) => `"${s}": 0.0`).join(', ')}})` : 'c';
    if (c.ops.some((op) => op.gate === 'measure')) L.push(`result = Emulator().run(${target}, shots=${opts.shots || 1024}, seed=7)`, 'print(result.counts)');
    else L.push(`print(${target}.probabilities())`);
  }
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Sansqrit DSL (.sq): gate functions take qubits first, then angles (DSL_REFERENCE.md).
//  measure(q[i]) collapses and returns 0/1, so feed-forward is an ordinary `if`.
//  ECR and DCX are decomposed: the DSL runtime's matrices for them (src/sansqrit/gates.py)
//  are not the Qiskit ones used here (its DCX matrix is a single CNOT).
// ═════════════════════════════════════════════════════════════════════════════
const DSL = { id: 'I', x: 'X', y: 'Y', z: 'Z', h: 'H', s: 'S', sdg: 'Sdg', t: 'T', tdg: 'Tdg', sx: 'SX', sxdg: 'SXdg', rx: 'Rx', ry: 'Ry', rz: 'Rz', p: 'Phase', u: 'U3', u2: 'U2',
  swap: 'SWAP', iswap: 'iSWAP', rxx: 'RXX', ryy: 'RYY', rzz: 'RZZ', rzx: 'RZX', cx: 'CNOT', cy: 'CY', cz: 'CZ', ch: 'CH', csx: 'CSX', cp: 'CP', crx: 'CRx', cry: 'CRy',
  crz: 'CRz', cu: 'CU', ccx: 'Toffoli', ccz: 'CCZ', cswap: 'Fredkin', mcx: 'MCX', mcz: 'MCZ' };
function exportSansqritDsl(circuit, opts) {
  const { c, free } = prepare(circuit, opts, 'sansqrit_dsl', false);
  const d = { num: (x) => fmtNumber(x, { pi: 'PI' }), pi: 'PI', sym: ident,
    pow: () => { throw new ExportError('Powers in symbolic parameters are not available in the Sansqrit DSL export; bind the parameter first.', { format: 'sansqrit_dsl' }); },
    fn: fnMap({}, 'the Sansqrit DSL export') };
  const f = (p) => formatParam(p, d).replace(/\*/g, ' * ').replace(/\//g, ' / ');
  const low = lower(c, basisOf('sansqrit_dsl', Object.keys(DSL)), 'sansqrit_dsl');
  const dynamic = isDynamic(c);
  const Q = (i) => `q[${i}]`;
  const body = [];
  const mmap = [];
  for (const op of low.ops) {
    const q = op.qubits.map(Q), p = (op.params || []).map(f);
    const lines = [];
    if (op.gate === 'measure') { if (dynamic) lines.push(`c${op.clbits[0]} = measure(${q[0]})`); else { mmap.push([op.qubits[0], op.clbits[0]]); continue; } }
    else if (op.gate === 'reset') lines.push(`if measure(${q[0]}) == 1 {`, `    X(${q[0]})`, '}');
    else if (op.gate === 'barrier' || op.gate === 'delay') { body.push(`# ${op.gate} on ${op.qubits.join(', ')} (identity)`); continue; }
    else lines.push(`${DSL[op.gate]}(${[...q, ...p].join(', ')})`);
    if (op.cond) {
      const bits = condBits(op.cond);
      bits.forEach(([b, v], k) => body.push(`${'    '.repeat(k)}if c${b} == ${v} {`));
      body.push(...lines.map((l) => '    '.repeat(bits.length) + l));
      for (let k = bits.length - 1; k >= 0; k--) body.push(`${'    '.repeat(k)}}`);
    } else body.push(...lines);
  }
  const L = [`# ${c.name || 'circuit'} — generated by Sansqrit Visual`];
  for (const s of free) L.push(`let ${ident(s)} = 0.0  # free parameter "${s}": set its value here`);
  L.push(`simulate(${c.qubits}) {`, `    let q = quantum_register(${c.qubits})`);
  if (dynamic) for (let b = 0; b < c.clbits; b++) L.push(`    let c${b} = 0`);
  L.push(...body.map((l) => `    ${l}`));
  if (dynamic) {
    L.push(`    # one run of this block is one shot; classical bits printed from c${Math.max(0, c.clbits - 1)} down to c0`);
    L.push(`    print(${range(c.clbits).reverse().map((b) => `c${b}`).join(', ')})`);
  } else if (mmap.length) {
    const identity = mmap.length === c.qubits && mmap.every(([q, b]) => q === b);
    if (!identity) L.push(`    # measure_all reports every qubit (q[${c.qubits - 1}] … q[0]); the circuit reads ${mmap.map(([q, b]) => `c[${b}] <- q[${q}]`).join(', ')}`);
    L.push(`    print(measure_all(q, shots=${opts.shots || 1024}))`);
  } else L.push('    print(probabilities(q))');
  L.push('}');
  return `${L.join('\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════
//  exportCircuit
// ═════════════════════════════════════════════════════════════════════════════
const EXPORTERS = {
  qasm2: (c, o) => toQasm2(c, o),
  qasm3: (c, o) => toQasm3(c, o),
  qiskit: exportQiskit, cirq: exportCirq, braket: exportBraket, pennylane: exportPennylane, qsharp: exportQsharp, quil: exportQuil, cudaq: exportCudaq,
  ionq: (c, o) => `${JSON.stringify(ionqObject(c, o), null, 2)}\n`,
  quirk: (c, o) => (o.url ? quirkUrl(c, o) : `${JSON.stringify(quirkObject(c, o), null, 2)}\n`),
  stim: exportStim, latex: exportLatex,
  json: (c) => { const x = Circuit.from(c); x.validate(); return `${JSON.stringify(x.toJSON(), null, 2)}\n`; },
  sansqrit_py: exportSansqritPy, sansqrit_dsl: exportSansqritDsl,
};

/**
 * Generate source / interchange text for a circuit.
 * @param circuit Circuit instance or its JSON
 * @param {string} format one of EXPORT_FORMATS[].id
 * @param opts { params: {symbol: number} (bind symbols first), shots, run: false (omit the run snippet),
 *               url: true (quirk: return the link instead of JSON), plus the toQasm2/toQasm3 options }
 * @returns {string}
 * @throws {ExportError} when the target cannot express something in the circuit
 */
export function exportCircuit(circuit, format, opts = {}) {
  if (!own(EXPORTERS, format)) throw new ExportError(`Unknown export format "${format}". Available: ${Object.keys(EXPORTERS).join(', ')}.`, { format });
  try { return EXPORTERS[format](circuit, opts || {}); } catch (e) {
    if (e instanceof ExportError && !e.format) e.format = format;
    throw e;
  }
}

/**
 * The native-gate op list a format is generated from (after binding, inlining and lowering).
 * Useful for previews and used by the tests to verify every exporter numerically.
 * @returns {{ops: object[], phase: number|string, qubits: number, clbits: number}}
 */
export function loweredFor(circuit, format, opts = {}) {
  const bases = {
    qiskit: basisOf('qiskit', QISKIT_NATIVE),
    cirq: basisOf('cirq', [...CIRQ_BASE, 'cx', 'cz', 'ccx', 'ccz', 'cswap'], CIRQ_BASE),
    braket: basisOf('braket', Object.keys(BRAKET)),
    pennylane: basisOf('pennylane', [...PL_BASE, ...Object.keys(PL_FIXED), ...Object.keys(PL_PARAM)], PL_BASE),
    qsharp: basisOf('qsharp', Object.keys(QS), QS_BASE),
    quil: basisOf('quil', [...QUIL_BASE, ...Object.keys(QUIL)], QUIL_BASE),
    cudaq: basisOf('cudaq', Object.keys(CQ), CQ_CTRL),
    ionq: basisOf('ionq', Object.keys(IONQ)),
    quirk: { name: 'quirk', has: (o) => o.gate === 'swap' || (o.qubits.length === 1 && GATES[o.gate].kind === 'unitary'), ctrl: () => true },
    stim: { name: 'stim', has: (o) => own(STIM, o.gate) || (own(STIM_ROT, o.gate) && isNum(o.params[0]) && quarterTurns(o.params[0]) !== null) || GATES[o.gate].kind !== 'unitary' },
    sansqrit_py: basisOf('sansqrit_py', [...Object.keys(SQ_NAME), 'unitary']),
    sansqrit_dsl: basisOf('sansqrit_dsl', Object.keys(DSL)),
  };
  if (!own(bases, format)) throw new ExportError(`Format "${format}" is not generated by gate lowering.`, { format });
  const { c } = prepare(circuit, opts, format, false);
  const low = lower(c, bases[format], format);
  return { ops: low.ops, phase: low.phase, qubits: c.qubits, clbits: c.clbits };
}

// ═════════════════════════════════════════════════════════════════════════════
//  Importers
// ═════════════════════════════════════════════════════════════════════════════
function parseComplex(text, format) {
  let s = String(text).replace(/\s+/g, '').replace(/√½/g, String(Math.SQRT1_2)).replace(/½/g, '0.5').replace(/¼/g, '0.25').replace(/¾/g, '0.75').replace(/√2/g, String(Math.SQRT2));
  if (!s) throw new ImportError('Empty matrix entry', { format });
  let re = 0, im = 0;
  const term = /([+-]?)(\d*\.?\d+(?:e[+-]?\d+)?)?(i)?/gy;
  let pos = 0;
  while (pos < s.length) {
    term.lastIndex = pos;
    const m = term.exec(s);
    if (!m || m[0].length === 0 || (m[2] === undefined && !m[3])) throw new ImportError(`Cannot read the complex number "${text}"`, { format });
    const v = (m[1] === '-' ? -1 : 1) * (m[2] === undefined ? 1 : parseFloat(m[2]));
    if (m[3]) im += v; else re += v;
    pos += m[0].length;
  }
  return [re, im];
}

const QUIRK_IN = Object.fromEntries(Object.entries(QUIRK).map(([k, v]) => [v, k]));
function importQuirk(text) {
  let src = String(text).trim();
  const hash = src.indexOf('circuit=');
  if (!src.startsWith('{') && hash >= 0) { src = src.slice(hash + 8); try { src = decodeURIComponent(src); } catch { /* keep as is */ } }
  let obj;
  try { obj = JSON.parse(src); } catch (e) { throw new ImportError(`Not valid Quirk JSON: ${e.message}`, { format: 'quirk' }); }
  if (!obj || !Array.isArray(obj.cols)) throw new ImportError('Quirk JSON needs a "cols" array.', { format: 'quirk' });
  const customs = new Map();
  for (const g of obj.gates || []) {
    if (!g.matrix) throw new ImportError(`Quirk custom gate "${g.id}" is defined by a circuit; only matrix gates are supported.`, { format: 'quirk' });
    const cells = String(g.matrix).replace(/[{}]/g, ' ').split(',').map((x) => x.trim()).filter(Boolean);
    if (cells.length !== 4) throw new ImportError(`Quirk custom gate "${g.id}": only single-qubit (2×2) matrices are supported.`, { format: 'quirk' });
    const m = cells.flatMap((x) => parseComplex(x, 'quirk'));
    if (!isUnitary(Float64Array.from(m), 1e-6)) throw new ImportError(`Quirk custom gate "${g.id}" is not unitary.`, { format: 'quirk' });
    customs.set(g.id, { matrix: m, label: g.name || g.id });
  }
  const n = Math.max(1, ...obj.cols.map((col) => col.length));
  const c = new Circuit(n, 0, 'quirk');
  const yPow = (t) => { const a = (PI * t) / 2, cs = Math.cos(a), sn = Math.sin(a); const e = [Math.cos(a), Math.sin(a)]; // e^{ia}(cos a·I − i sin a·Y)
    const mul = (x) => [e[0] * x[0] - e[1] * x[1], e[0] * x[1] + e[1] * x[0]];
    return [...mul([cs, 0]), ...mul([-sn, 0]), ...mul([sn, 0]), ...mul([cs, 0])]; };
  obj.cols.forEach((col, ci) => {
    const controls = [], anti = [], swaps = [], gates = [];
    col.forEach((e, w) => {
      if (e === 1 || e === '…') return;
      if (e === '•') controls.push(w);
      else if (e === '◦') anti.push(w);
      else if (e === 'Swap') swaps.push(w);
      else if (typeof e === 'string') gates.push([w, e]);
      else throw new ImportError(`Quirk column ${ci + 1}: parameterised gate ${JSON.stringify(e)} is not supported.`, { format: 'quirk' });
    });
    if (swaps.length && swaps.length !== 2) throw new ImportError(`Quirk column ${ci + 1}: a swap needs exactly two "Swap" cells.`, { format: 'quirk' });
    const all = [...controls, ...anti];
    const extra = all.length ? { controls: all } : {};
    for (const w of anti) c.add('x', w);
    if (swaps.length) c.ops.push(foldOp({ gate: 'swap', qubits: swaps, ...extra }));
    for (const [w, e] of gates) {
      if (e === 'Measure') { if (all.length) throw new ImportError(`Quirk column ${ci + 1}: controlled measurement is not supported.`, { format: 'quirk' }); c.measure(w, w); continue; }
      if (own(QUIRK_IN, e)) c.ops.push(foldOp({ gate: QUIRK_IN[e], qubits: [w], ...extra }));
      else if (e === 'Y^½' || e === 'Y^-½') c.ops.push({ gate: 'unitary', qubits: [w], matrix: yPow(e === 'Y^½' ? 0.5 : -0.5), label: e, ...extra });
      else if (customs.has(e)) c.ops.push({ gate: 'unitary', qubits: [w], matrix: customs.get(e).matrix.slice(), label: customs.get(e).label, ...extra });
      else throw new ImportError(`Quirk gate "${e}" (column ${ci + 1}) is not supported by the importer.`, { format: 'quirk' });
    }
    for (const w of anti) c.add('x', w);
  });
  c.meta = { source: 'quirk' };
  c.validate();
  return c.toJSON();
}

const STIM_IN = { I: 'id', X: 'x', Y: 'y', Z: 'z', H: 'h', H_XZ: 'h', S: 's', SQRT_Z: 's', S_DAG: 'sdg', SQRT_Z_DAG: 'sdg', SQRT_X: 'sx', SQRT_X_DAG: 'sxdg',
  CX: 'cx', CNOT: 'cx', ZCX: 'cx', CY: 'cy', ZCY: 'cy', CZ: 'cz', ZCZ: 'cz', SWAP: 'swap', ISWAP: 'iswap', ISWAP_DAG: 'iswapdg' };
const STIM_ANNOT = new Set(['QUBIT_COORDS', 'DETECTOR', 'OBSERVABLE_INCLUDE', 'SHIFT_COORDS']);
function importStim(text) {
  const ops = [];
  let nq = 0, rec = 0;
  const lines = String(text).split(/\r?\n/);
  const run = (from, to) => {
    for (let li = from; li < to; li++) {
      const line = lines[li].replace(/#.*/, '').trim();
      const fail = (msg) => { throw new ImportError(`Stim line ${li + 1}: ${msg}`, { format: 'stim', line: li + 1 }); };
      if (!line) continue;
      const rep = /^REPEAT\s+(\d+)\s*\{$/.exec(line);
      if (rep) {
        let depth = 1, end = li + 1;
        for (; end < to; end++) { const t = lines[end].replace(/#.*/, '').trim(); if (/\{$/.test(t)) depth++; else if (t === '}') { depth--; if (!depth) break; } }
        if (depth) fail('REPEAT block is not closed');
        for (let k = 0; k < Number(rep[1]); k++) run(li + 1, end);
        li = end;
        continue;
      }
      const m = /^([A-Z_0-9]+)(\([^)]*\))?\s*(.*)$/.exec(line);
      if (!m) fail(`cannot parse "${line}"`);
      const [, name, arg, rest] = m;
      if (STIM_ANNOT.has(name)) continue;
      const targets = rest.split(/\s+/).filter(Boolean);
      const qubit = (t) => { if (!/^\d+$/.test(t)) fail(`unsupported target "${t}"`); const q = Number(t); nq = Math.max(nq, q + 1); return q; };
      if (name === 'TICK') { ops.push({ gate: 'barrier', qubits: null }); continue; }
      if (name === 'M' || name === 'MZ' || name === 'R' || name === 'RZ' || name === 'MR' || name === 'MRZ') {
        if (arg) fail('noisy measurements are not supported');
        for (const t of targets) {
          const q = qubit(t);
          if (name[0] === 'M') ops.push({ gate: 'measure', qubits: [q], clbits: [rec++] });
          if (name.includes('R')) ops.push({ gate: 'reset', qubits: [q] });
        }
        continue;
      }
      if (name === 'SQRT_Y' || name === 'SQRT_Y_DAG') { for (const t of targets) ops.push({ gate: 'ry', qubits: [qubit(t)], params: [name === 'SQRT_Y' ? PI / 2 : -PI / 2] }); continue; }
      if (!own(STIM_IN, name)) fail(`instruction "${name}" is not supported (only noiseless Clifford gates, M, R, MR and TICK are)`);
      if (arg) fail(`"${name}" does not take arguments`);
      const id = STIM_IN[name], g = GATES[id];
      if (g.nq === 1) { for (const t of targets) ops.push({ gate: id, qubits: [qubit(t)] }); continue; }
      if (targets.length % 2) fail(`"${name}" needs pairs of targets`);
      for (let k = 0; k < targets.length; k += 2) {
        const r = /^rec\[-(\d+)\]$/.exec(targets[k]);
        if (r) {
          if (!['cx', 'cy', 'cz'].includes(id)) fail('only CX / CY / CZ can be controlled by a measurement record');
          const idx = rec - Number(r[1]);
          if (idx < 0) fail(`rec[-${r[1]}] refers to a measurement that has not happened`);
          ops.push({ gate: id[1], qubits: [qubit(targets[k + 1])], cond: { bits: [idx], value: 1 } });
        } else ops.push({ gate: id, qubits: [qubit(targets[k]), qubit(targets[k + 1])] });
      }
    }
  };
  run(0, lines.length);
  if (!nq) throw new ImportError('The Stim program does not act on any qubit.', { format: 'stim' });
  const c = new Circuit(nq, rec, 'stim');
  c.ops = ops.map((op) => (op.gate === 'barrier' ? { gate: 'barrier', qubits: range(nq) } : op));
  c.meta = { source: 'stim' };
  try { c.validate(); } catch (e) { throw new ImportError(e.message, { format: 'stim' }); }
  return c.toJSON();
}

const IONQ_IN = { x: 'x', not: 'x', y: 'y', z: 'z', h: 'h', s: 's', si: 'sdg', t: 't', ti: 'tdg', v: 'sx', vi: 'sxdg', rx: 'rx', ry: 'ry', rz: 'rz', swap: 'swap', xx: 'rxx', yy: 'ryy',
  zz: 'rzz', cnot: 'x' };
function importIonq(text) {
  let obj;
  try { obj = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { throw new ImportError(`Not valid JSON: ${e.message}`, { format: 'ionq' }); }
  const body = obj && obj.input && Array.isArray(obj.input.circuit) ? obj.input : obj;
  if (!body || !Array.isArray(body.circuit)) throw new ImportError('IonQ JSON needs a "circuit" array.', { format: 'ionq' });
  if (body.gateset && body.gateset !== 'qis') throw new ImportError(`IonQ gateset "${body.gateset}" is not supported (only "qis").`, { format: 'ionq' });
  const ops = [];
  let nq = Number(body.qubits) || 0;
  body.circuit.forEach((g, k) => {
    if (!own(IONQ_IN, g.gate)) throw new ImportError(`IonQ gate "${g.gate}" (entry ${k}) is not supported.`, { format: 'ionq' });
    const id = IONQ_IN[g.gate];
    const targets = g.targets !== undefined ? g.targets : [g.target];
    const controls = g.controls !== undefined ? g.controls : g.control !== undefined ? [g.control] : [];
    if (targets.some((t) => !Number.isInteger(t)) || controls.some((t) => !Number.isInteger(t))) throw new ImportError(`IonQ entry ${k}: missing target/control.`, { format: 'ionq' });
    if (g.gate === 'cnot' && !controls.length) throw new ImportError(`IonQ entry ${k}: cnot needs a control.`, { format: 'ionq' });
    const op = { gate: id, qubits: targets.slice() };
    if (GATES[id].params.length) { if (typeof g.rotation !== 'number') throw new ImportError(`IonQ entry ${k}: "${g.gate}" needs a numeric rotation.`, { format: 'ionq' }); op.params = [g.rotation]; }
    if (controls.length) op.controls = controls.slice();
    ops.push(foldOp(op));
    nq = Math.max(nq, ...targets.map((t) => t + 1), ...controls.map((t) => t + 1));
  });
  const c = new Circuit(Math.max(1, nq), 0, 'ionq');
  c.ops = ops;
  c.meta = { source: 'ionq' };
  try { c.validate(); } catch (e) { throw new ImportError(e.message, { format: 'ionq' }); }
  return c.toJSON();
}

/**
 * Guess the format of circuit text.
 * @returns {'qasm'|'json'|'quirk'|'ionq'|'stim'|null}
 */
export function detectFormat(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (/algassert\.com\/quirk/.test(s) || /^[^{]*#circuit=/.test(s)) return 'quirk';
  if (s[0] === '{' || s[0] === '[') {
    let o;
    try { o = JSON.parse(s); } catch { return null; }
    if (o && Array.isArray(o.cols)) return 'quirk';
    if (o && (Array.isArray(o.circuit) || (o.input && Array.isArray(o.input.circuit)))) return 'ionq';
    if (o && Array.isArray(o.ops) && typeof o.qubits === 'number') return 'json';
    return null;
  }
  if (/\bOPENQASM\b|\bqreg\b|\bqubit\s*(\[|\w)|include\s+"/.test(s)) return 'qasm';
  const lines = s.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
  if (lines.length && lines.every((l) => /^([A-Z][A-Z_0-9]*(\([^)]*\))?(\s+(!?\d+|rec\[-\d+\]))*|REPEAT\s+\d+\s*\{|\})$/.test(l))) return 'stim';
  return null;
}

/**
 * Import circuit text. format: 'qasm' | 'qasm2' | 'qasm3' (version is auto-detected), 'json', 'quirk' (JSON or URL),
 * 'stim' (noiseless Clifford subset), 'ionq', or 'auto' / omitted (uses detectFormat).
 * @returns circuit JSON ({ name, qubits, clbits, phase, ops, gates, meta })
 * @throws {QasmError|ImportError}
 */
export function importCircuit(text, format = 'auto', opts = {}) {
  let f = format;
  if (!f || f === 'auto') {
    f = detectFormat(text);
    if (!f) throw new ImportError('Could not recognise the format (expected OpenQASM, Sansqrit JSON, Quirk, Stim or IonQ JSON).');
  }
  switch (f) {
    case 'qasm': case 'qasm2': case 'qasm3': return fromQasm(text, opts);
    case 'json': {
      let o;
      try { o = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { throw new ImportError(`Not valid JSON: ${e.message}`, { format: 'json' }); }
      if (!o || !Array.isArray(o.ops) || typeof o.qubits !== 'number') throw new ImportError('Sansqrit circuit JSON needs "qubits" and "ops".', { format: 'json' });
      const c = Circuit.from(o);
      try { c.validate(); } catch (e) { throw new ImportError(e.message, { format: 'json' }); }
      return c.toJSON();
    }
    case 'quirk': return importQuirk(text);
    case 'stim': return importStim(text);
    case 'ionq': return importIonq(text);
    default: throw new ImportError(`Unknown import format "${format}".`, { format });
  }
}

void GATE_ALIASES; void QasmError;
