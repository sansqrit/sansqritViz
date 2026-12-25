/**
 * src/core/qir.js — an MLIR-style dialect that verifies, and lowers to QIR.
 *
 * Two export targets that are usually claimed and rarely checked:
 *
 *  - a `sqv.quantum` dialect module in MLIR's generic shape, with a real verifier:
 *    every value is defined before it is used, a qubit is used linearly (each SSA
 *    qubit value is consumed once, which is how MLIR dialects model no-cloning),
 *    and every operation's operand count matches its definition;
 *  - a lowering of that module to QIR — LLVM IR in text form, calling the
 *    `__quantum__qis__*` and `__quantum__rt__*` functions of the QIR base profile.
 *
 * What is claimed: the module this emits verifies against the rules written here,
 * parses back into the same operations, and lowers to text that matches the QIR
 * base profile's calling convention and declares every function it calls.
 *
 * What is NOT claimed: that `mlir-opt` or an LLVM toolchain accepts the output.
 * Neither is available offline here, so nothing has been run through them, and
 * `compatibility()` says exactly that rather than implying it was checked.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef } from './gates.js';

export class QirError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'QirError'; Object.assign(this, data); }
}

/** The dialect: what each operation takes and returns. */
export const DIALECT = {
  'sqv.alloc': { operands: [], results: ['!sqv.qubit'], attributes: ['index'], note: 'allocate one qubit' },
  'sqv.h': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__h__body' },
  'sqv.x': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__x__body' },
  'sqv.y': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__y__body' },
  'sqv.z': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__z__body' },
  'sqv.s': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__s__body' },
  'sqv.sdg': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__s__adj' },
  'sqv.t': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__t__body' },
  'sqv.tdg': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__t__adj' },
  // √X has no function of its own in the base profile, so it lowers to rx(π/2).
  // That differs from √X by a global phase of e^{-iπ/4}, which a base-profile
  // program cannot observe — and which is said here rather than left implicit.
  'sqv.sx': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__rx__body', fixedAngle: Math.PI / 2, phaseNote: 'rx(π/2) differs from √X by a global phase of e^{-iπ/4}' },
  'sqv.sxdg': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__rx__body', fixedAngle: -Math.PI / 2, phaseNote: 'rx(-π/2) differs from √X† by a global phase of e^{iπ/4}' },
  'sqv.rx': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], attributes: ['angle'], qir: '__quantum__qis__rx__body' },
  'sqv.ry': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], attributes: ['angle'], qir: '__quantum__qis__ry__body' },
  'sqv.rz': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], attributes: ['angle'], qir: '__quantum__qis__rz__body' },
  'sqv.cnot': { operands: ['!sqv.qubit', '!sqv.qubit'], results: ['!sqv.qubit', '!sqv.qubit'], qir: '__quantum__qis__cnot__body' },
  'sqv.cz': { operands: ['!sqv.qubit', '!sqv.qubit'], results: ['!sqv.qubit', '!sqv.qubit'], qir: '__quantum__qis__cz__body' },
  'sqv.swap': { operands: ['!sqv.qubit', '!sqv.qubit'], results: ['!sqv.qubit', '!sqv.qubit'], qir: '__quantum__qis__swap__body' },
  'sqv.measure': { operands: ['!sqv.qubit'], results: ['!sqv.qubit', 'i1'], attributes: ['result'], qir: '__quantum__qis__mz__body' },
  'sqv.reset': { operands: ['!sqv.qubit'], results: ['!sqv.qubit'], qir: '__quantum__qis__reset__body' },
};

/** Gates this project has that the dialect does not, with what to do about each. */
export const UNSUPPORTED = {
  unitary: 'decompose it first: the dialect has no raw matrix operation, and inventing one would make a module no QIR consumer can read',
  ccx: 'decompose to cnot and t: the base profile has no three-qubit gate',
  barrier: 'dropped, with a note: a barrier constrains scheduling and has no QIR operation',
  delay: 'dropped, with a note: the base profile has no timed delay',
};

const ANGLE_GATES = { rx: 'sqv.rx', ry: 'sqv.ry', rz: 'sqv.rz' };
const PLAIN_GATES = {
  h: 'sqv.h', x: 'sqv.x', y: 'sqv.y', z: 'sqv.z',
  s: 'sqv.s', sdg: 'sqv.sdg', t: 'sqv.t', tdg: 'sqv.tdg',
  sx: 'sqv.sx', sxdg: 'sqv.sxdg',
};
const TWO_GATES = { cx: 'sqv.cnot', cnot: 'sqv.cnot', cz: 'sqv.cz', swap: 'sqv.swap' };

/**
 * Build a dialect module from a circuit.
 *
 * Qubits are SSA values threaded through the operations, which is what makes the
 * linearity check meaningful: a gate consumes its qubit value and produces a new
 * one, so using a stale value is a verifier error rather than a silent clone.
 */
export function toDialect(circuit, { name = 'main' } = {}) {
  const c = Circuit.from(circuit);
  c.validate();
  const ops = [];
  const dropped = [];
  let ssa = 0;
  const live = new Array(c.qubits);
  for (let q = 0; q < c.qubits; q++) {
    const value = `%${ssa++}`;
    ops.push({ op: 'sqv.alloc', operands: [], results: [value], attributes: { index: q } });
    live[q] = value;
  }
  let results = 0;
  for (const op of c.ops) {
    const qubits = [...(op.controls || []), ...(op.qubits || [])];
    const kind = gateDef(op.gate)?.kind;
    if (op.gate === 'barrier' || op.gate === 'delay') { dropped.push({ gate: op.gate, why: UNSUPPORTED[op.gate] }); continue; }
    if (UNSUPPORTED[op.gate]) throw new QirError(`"${op.gate}" has no operation in this dialect: ${UNSUPPORTED[op.gate]}.`, { gate: op.gate, advice: UNSUPPORTED[op.gate] });
    const name2 = PLAIN_GATES[op.gate] || ANGLE_GATES[op.gate] || TWO_GATES[op.gate] || (kind === 'measure' ? 'sqv.measure' : op.gate === 'reset' ? 'sqv.reset' : null);
    if (!name2) throw new QirError(`"${op.gate}" has no operation in this dialect. Transpile to h, x, y, z, s, t, rx, ry, rz, cnot, cz, swap, measure and reset first.`, { gate: op.gate });
    const def = DIALECT[name2];
    const operands = qubits.map((q) => live[q]);
    if (operands.length !== def.operands.length) throw new QirError(`"${name2}" takes ${def.operands.length} qubit(s) but got ${operands.length}.`, { op: name2 });
    const produced = qubits.map(() => `%${ssa++}`);
    const attributes = {};
    if (ANGLE_GATES[op.gate]) attributes.angle = numericAngle(op);
    if (name2 === 'sqv.measure') attributes.result = op.clbits && op.clbits.length ? op.clbits[0] : results++;
    const entry = { op: name2, operands, results: name2 === 'sqv.measure' ? [...produced, `%${ssa++}`] : produced, attributes };
    ops.push(entry);
    qubits.forEach((q, i) => { live[q] = produced[i]; });
  }
  return { name, qubits: c.qubits, results: Math.max(results, countMeasurements(c)), ops, dropped, dialect: 'sqv.quantum' };
}

function countMeasurements(c) { return c.ops.filter((o) => gateDef(o.gate)?.kind === 'measure').length; }

function numericAngle(op) {
  const value = (op.params || [])[0];
  if (typeof value === 'number') return value;
  throw new QirError(`"${op.gate}" has the symbolic angle "${value}": bind the parameters before exporting, because neither MLIR nor QIR carries an unbound symbol here.`, { gate: op.gate, angle: value });
}

/** The module as text, in MLIR's generic form. */
export function printDialect(module) {
  const lines = [`module attributes {sqv.dialect = "${module.dialect}"} {`];
  lines.push(`  func.func @${module.name}() attributes {qubits = ${module.qubits} : i64, results = ${module.results} : i64} {`);
  for (const op of module.ops) {
    const attributes = Object.entries(op.attributes || {}).map(([k, v]) => `${k} = ${typeof v === 'number' && !Number.isInteger(v) ? `${v} : f64` : `${v} : i64`}`);
    const results = op.results.length ? `${op.results.join(', ')} = ` : '';
    const operands = op.operands.length ? ` ${op.operands.join(', ')}` : '';
    const types = op.results.map((r) => (r.endsWith('i1') ? 'i1' : '!sqv.qubit'));
    lines.push(`    ${results}"${op.op}"(${operands.trim()})${attributes.length ? ` {${attributes.join(', ')}}` : ''} : (${op.operands.map(() => '!sqv.qubit').join(', ')}) -> (${(DIALECT[op.op].results || types).join(', ')})`);
  }
  lines.push('    return');
  lines.push('  }');
  lines.push('}');
  return lines.join('\n');
}

/** Read a printed module back, so the round trip can be checked rather than assumed. */
export function parseDialect(text) {
  const ops = [];
  let name = 'main', qubits = 0, results = 0, dialect = null;
  const dialectMatch = /sqv\.dialect = "([^"]+)"/.exec(text);
  if (dialectMatch) dialect = dialectMatch[1];
  const header = /func\.func @(\w+)\(\)\s*attributes \{qubits = (\d+) : i64, results = (\d+) : i64\}/.exec(text);
  if (!header) throw new QirError('This text has no sqv.quantum function header.', { parse: 'header' });
  [, name] = header;
  qubits = Number(header[2]); results = Number(header[3]);
  const line = /^\s*(?:(%[\w, %]+?) = )?"([\w.]+)"\(([^)]*)\)(?: \{([^}]*)\})? :/;
  for (const raw of text.split('\n')) {
    const m = line.exec(raw);
    if (!m) continue;
    const [, resultList, op, operandList, attributeList] = m;
    if (!DIALECT[op]) throw new QirError(`"${op}" is not an operation of this dialect.`, { op });
    const attributes = {};
    if (attributeList) {
      for (const piece of attributeList.split(',')) {
        const a = /(\w+) = ([-\d.eE+]+)/.exec(piece.trim());
        if (a) attributes[a[1]] = Number(a[2]);
      }
    }
    ops.push({
      op,
      operands: operandList.trim() ? operandList.split(',').map((s) => s.trim()) : [],
      results: resultList ? resultList.split(',').map((s) => s.trim()) : [],
      attributes,
    });
  }
  return { name, qubits, results, ops, dropped: [], dialect: dialect || 'sqv.quantum' };
}

/**
 * The verifier. Three rules, each one a real MLIR invariant rather than a
 * spell-check: definition before use, linear qubit use, and operand arity.
 */
export function verifyDialect(module) {
  const problems = [];
  const defined = new Set();
  const consumed = new Set();
  module.ops.forEach((op, at) => {
    const def = DIALECT[op.op];
    if (!def) { problems.push(`operation ${at}: "${op.op}" is not in the dialect`); return; }
    if (op.operands.length !== def.operands.length) problems.push(`operation ${at} ("${op.op}"): takes ${def.operands.length} operand(s), got ${op.operands.length}`);
    for (const operand of op.operands) {
      if (!defined.has(operand)) problems.push(`operation ${at} ("${op.op}"): uses ${operand} before it is defined`);
      else if (consumed.has(operand)) problems.push(`operation ${at} ("${op.op}"): uses ${operand} a second time — a qubit value is linear, so this is a clone`);
      else consumed.add(operand);
    }
    const expected = def.results.length;
    if (op.results.length !== expected) problems.push(`operation ${at} ("${op.op}"): produces ${expected} result(s), got ${op.results.length}`);
    for (const value of op.results) {
      if (defined.has(value)) problems.push(`operation ${at} ("${op.op}"): redefines ${value}`);
      defined.add(value);
    }
    for (const attribute of def.attributes || []) {
      if (!(attribute in (op.attributes || {}))) problems.push(`operation ${at} ("${op.op}"): is missing its "${attribute}" attribute`);
    }
  });
  const allocated = module.ops.filter((o) => o.op === 'sqv.alloc').length;
  if (allocated !== module.qubits) problems.push(`the header says ${module.qubits} qubit(s) but ${allocated} are allocated`);
  return { valid: problems.length === 0, problems };
}

/**
 * Lower a verified module to QIR: LLVM IR in text form, base profile.
 *
 * Qubits and results become constant pointers, which is what the base profile
 * requires — no dynamic allocation, no branching on a measurement.
 */
export function toQir(module, { profile = 'base' } = {}) {
  const verdict = verifyDialect(module);
  if (!verdict.valid) throw new QirError(`This module does not verify, so it is not lowered: ${verdict.problems.join('; ')}`, { problems: verdict.problems });
  if (profile !== 'base' && profile !== 'adaptive') throw new QirError(`Unknown QIR profile "${profile}": this lowers to "base" or "adaptive".`, { profile });

  const qubitOf = new Map();
  module.ops.filter((o) => o.op === 'sqv.alloc').forEach((o) => qubitOf.set(o.results[0], o.attributes.index));
  // follow each SSA value back to the physical qubit it threads
  const physical = (value) => {
    if (qubitOf.has(value)) return qubitOf.get(value);
    for (const op of module.ops) {
      const at = op.results.indexOf(value);
      if (at >= 0 && op.operands[at] !== undefined) return physical(op.operands[at]);
      if (at >= 0 && op.operands.length) return physical(op.operands[Math.min(at, op.operands.length - 1)]);
    }
    throw new QirError(`${value} does not come from an allocated qubit.`, { value });
  };

  const body = [];
  const used = new Set();
  const phaseNotes = new Set();
  for (const op of module.ops) {
    if (op.op === 'sqv.alloc') continue;
    const def = DIALECT[op.op];
    const call = def.qir;
    used.add(call);
    const args = op.operands.map((v) => `%Qubit* ${qubitPointer(physical(v))}`);
    if (op.op === 'sqv.measure') {
      body.push(`  call void @${call}(${args.join(', ')}, %Result* ${resultPointer(op.attributes.result ?? 0)})`);
      used.add('__quantum__rt__result_record_output');
    } else if (def.attributes && def.attributes.includes('angle')) {
      body.push(`  call void @${call}(double ${formatDouble(op.attributes.angle)}, ${args.join(', ')})`);
    } else if (def.fixedAngle !== undefined) {
      // a gate with no function of its own: lowered to its rotation, phase note and all
      phaseNotes.add(def.phaseNote);
      body.push(`  call void @${call}(double ${formatDouble(def.fixedAngle)}, ${args.join(', ')})   ; ${def.phaseNote}`);
    } else {
      body.push(`  call void @${call}(${args.join(', ')})`);
    }
  }
  for (let r = 0; r < module.results; r++) {
    body.push(`  call void @__quantum__rt__result_record_output(%Result* ${resultPointer(r)}, i8* null)`);
  }

  const declarations = [...used].sort().map((f) => {
    if (f === '__quantum__rt__result_record_output') return `declare void @${f}(%Result*, i8*)`;
    const def = Object.values(DIALECT).find((d) => d.qir === f);
    const angle = def && ((def.attributes && def.attributes.includes('angle')) || def.fixedAngle !== undefined) ? 'double, ' : '';
    const qubits = def ? def.operands.map(() => '%Qubit*').join(', ') : '%Qubit*';
    return f === '__quantum__qis__mz__body' ? `declare void @${f}(%Qubit*, %Result*)` : `declare void @${f}(${angle}${qubits})`;
  });

  const text = [
    `; QIR ${profile} profile, lowered from the ${module.dialect} dialect`,
    '%Qubit = type opaque',
    '%Result = type opaque',
    '',
    `define void @${module.name}() #0 {`,
    'entry:',
    ...body,
    '  ret void',
    '}',
    '',
    ...declarations,
    '',
    `attributes #0 = { "entry_point" "output_labeling_schema" "qir_profiles"="${profile}" "required_num_qubits"="${module.qubits}" "required_num_results"="${module.results}" }`,
    '',
    '!llvm.module.flags = !{!0, !1, !2, !3}',
    '!0 = !{i32 1, !"qir_major_version", i32 1}',
    '!1 = !{i32 7, !"qir_minor_version", i32 0}',
    '!2 = !{i32 1, !"dynamic_qubit_management", i1 false}',
    '!3 = !{i32 1, !"dynamic_result_management", i1 false}',
  ].join('\n');

  return {
    text, profile, functions: [...used].sort(), qubits: module.qubits, results: module.results,
    lines: text.split('\n').length, phaseNotes: [...phaseNotes],
  };
}

const qubitPointer = (index) => `inttoptr (i64 ${index} to %Qubit*)`;
const resultPointer = (index) => `inttoptr (i64 ${index} to %Result*)`;
const formatDouble = (value) => (Number.isInteger(value) ? `${value}.0` : String(value));

/**
 * Check a QIR text against the base profile's rules: declared before called, no
 * dynamic allocation, the entry point attributes present, and the qubit and
 * result counts matching what the body uses.
 */
export function checkQir(qir) {
  const problems = [];
  const text = typeof qir === 'string' ? qir : qir.text;
  const called = [...text.matchAll(/call void @([\w$.]+)\(/g)].map((m) => m[1]);
  const declared = new Set([...text.matchAll(/declare void @([\w$.]+)\(/g)].map((m) => m[1]));
  for (const f of new Set(called)) if (!declared.has(f)) problems.push(`@${f} is called but never declared`);
  if (!/"entry_point"/.test(text)) problems.push('no entry_point attribute: a QIR module needs one');
  if (!/"required_num_qubits"="(\d+)"/.test(text)) problems.push('no required_num_qubits attribute');
  if (/__quantum__rt__qubit_allocate/.test(text)) problems.push('the base profile forbids dynamic qubit allocation');
  if (/\bbr\b/.test(text) && /"qir_profiles"="base"/.test(text)) problems.push('the base profile forbids branching');
  const declaredQubits = Number((/"required_num_qubits"="(\d+)"/.exec(text) || [])[1] ?? 0);
  const highest = Math.max(-1, ...[...text.matchAll(/inttoptr \(i64 (\d+) to %Qubit\*\)/g)].map((m) => Number(m[1])));
  if (highest >= declaredQubits) problems.push(`qubit ${highest} is used but only ${declaredQubits} are declared`);
  return { valid: problems.length === 0, problems, calls: called.length, declared: declared.size };
}

/** Circuit → dialect → text → dialect → QIR, with every step checked. */
export function exportCircuit(circuit, opts = {}) {
  const module = toDialect(circuit, opts);
  const verdict = verifyDialect(module);
  if (!verdict.valid) throw new QirError(`The module built from this circuit does not verify: ${verdict.problems.join('; ')}`, { problems: verdict.problems });
  const text = printDialect(module);
  const reparsed = parseDialect(text);
  const roundTrip = sameOps(module, reparsed);
  const qir = toQir(reparsed, opts);
  const qirVerdict = checkQir(qir);
  return {
    module, text, reparsed, roundTrip, qir, qirVerdict,
    reading: `${module.ops.length} dialect operation(s) from ${module.qubits} qubit(s); the printed module parses back to ${roundTrip.same ? 'the same operations' : `different operations (${roundTrip.differences.join('; ')})`}. `
      + `Lowered to ${qir.lines} line(s) of QIR ${qir.profile} profile calling ${qir.functions.length} runtime function(s), ${qirVerdict.valid ? 'all of them declared' : `with problems: ${qirVerdict.problems.join('; ')}`}`
      + `${module.dropped.length ? `. ${module.dropped.length} operation(s) were dropped: ${module.dropped.map((d) => `${d.gate} (${d.why})`).join('; ')}` : ''}`
      + `${qir.phaseNotes.length ? `. Global phase: ${qir.phaseNotes.join('; ')}` : ''}.`,
  };
}

function sameOps(a, b) {
  const differences = [];
  if (a.ops.length !== b.ops.length) differences.push(`${a.ops.length} operations against ${b.ops.length}`);
  const n = Math.min(a.ops.length, b.ops.length);
  for (let i = 0; i < n; i++) {
    if (a.ops[i].op !== b.ops[i].op) differences.push(`operation ${i}: ${a.ops[i].op} against ${b.ops[i].op}`);
    if (a.ops[i].operands.join() !== b.ops[i].operands.join()) differences.push(`operation ${i} operands: ${a.ops[i].operands} against ${b.ops[i].operands}`);
    if (a.ops[i].results.join() !== b.ops[i].results.join()) differences.push(`operation ${i} results: ${a.ops[i].results} against ${b.ops[i].results}`);
  }
  if (a.qubits !== b.qubits) differences.push(`${a.qubits} qubits against ${b.qubits}`);
  return { same: differences.length === 0, differences };
}

/** What has and has not been checked, said plainly. */
export function compatibility() {
  return {
    checkedHere: [
      'The dialect module verifies against the rules in this file: definition before use, linear qubit values, operand arity, required attributes, and the allocation count matching the header.',
      'The printed module parses back into the same operations (a round trip, not a eyeball).',
      'The QIR text declares every function it calls, carries the entry-point attributes, allocates no qubits dynamically, and uses no qubit index past the declared count.',
    ],
    notChecked: [
      'mlir-opt has never seen this output: no MLIR toolchain is available offline here, so "MLIR-style" means the generic syntax and the verifier rules, not a module a given MLIR version will accept.',
      'No LLVM tool has parsed the QIR text either, and no QIR runtime has executed it.',
      'The dialect is this project\'s own, not an upstream one: a consumer expecting Quantum dialect or QIR Adaptive Profile features will need a translation.',
    ],
    reading: 'The checks here are real and the gaps are named: nothing in this module has been through mlir-opt or an LLVM toolchain, because neither is available offline, and that is why this is an experimental backend rather than a supported one.',
  };
}
