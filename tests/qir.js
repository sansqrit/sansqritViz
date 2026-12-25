/** tests/qir.js - the MLIR-style dialect, its verifier, and the QIR lowering. */
import assert from 'node:assert/strict';
import { toDialect, printDialect, parseDialect, verifyDialect, toQir, checkQir, exportCircuit, compatibility, DIALECT, UNSUPPORTED, QirError } from '../src/core/qir.js';

let passed = 0, failed = 0;
const check = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

const CIRCUIT = {
  qubits: 3, clbits: 3,
  ops: [
    { gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.7] },
    { gate: 'barrier', qubits: [0, 1, 2] }, { gate: 't', qubits: [2] }, { gate: 'cz', qubits: [1, 2] },
    { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] },
  ],
};

check('a circuit becomes a module that verifies, round-trips and lowers', () => {
  const out = exportCircuit(CIRCUIT);
  assert.equal(out.roundTrip.same, true, out.roundTrip.differences.join('; '));
  assert.equal(out.qirVerdict.valid, true, out.qirVerdict.problems.join('; '));
  assert.equal(verifyDialect(out.module).valid, true);
  assert.equal(out.module.qubits, 3);
  assert.equal(out.module.results, 2);
  assert.equal(out.module.dropped.length, 1, 'the barrier was dropped, and said so');
  assert.equal(out.module.dropped[0].gate, 'barrier');
  // the QIR body really contains the gates, with the angle as a double
  assert.match(out.qir.text, /__quantum__qis__h__body\(%Qubit\* inttoptr \(i64 0 to %Qubit\*\)\)/);
  assert.match(out.qir.text, /__quantum__qis__rz__body\(double 0\.7, %Qubit\* inttoptr \(i64 1 to %Qubit\*\)\)/);
  assert.match(out.qir.text, /__quantum__qis__mz__body\(%Qubit\* inttoptr \(i64 0 to %Qubit\*\), %Result\* inttoptr \(i64 0 to %Result\*\)\)/);
  assert.match(out.qir.text, /"required_num_qubits"="3"/);
  console.log(`     ${out.reading.slice(0, 200)}`);
});

check('the verifier catches a clone, a use before definition and a wrong arity', () => {
  // a second operation consuming a value the first already consumed is a clone
  const clone = toDialect({ qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'x', qubits: [0] }] });
  clone.ops[3].operands = ['%0'];
  const cloneVerdict = verifyDialect(clone);
  assert.equal(cloneVerdict.valid, false);
  assert.ok(cloneVerdict.problems.some((p) => /a second time|clone/.test(p)), cloneVerdict.problems.join('; '));

  const early = toDialect({ qubits: 1, clbits: 0, ops: [{ gate: 'h', qubits: [0] }] });
  early.ops[1].operands = ['%99'];
  assert.ok(verifyDialect(early).problems.some((p) => /before it is defined/.test(p)));

  const arity = toDialect({ qubits: 2, clbits: 0, ops: [{ gate: 'cx', qubits: [0, 1] }] });
  arity.ops[2].operands = [arity.ops[2].operands[0]];
  assert.ok(verifyDialect(arity).problems.some((p) => /operand/.test(p)));

  const miscount = toDialect(CIRCUIT);
  miscount.qubits = 9;
  assert.ok(verifyDialect(miscount).problems.some((p) => /9 qubit\(s\) but 3 are allocated/.test(p)));

  // and a module that does not verify is not lowered
  assert.throws(() => toQir(clone), (e) => e instanceof QirError && /does not verify/.test(e.message));
});

check('what the dialect cannot carry is refused by name, with advice', () => {
  for (const [gate, advice] of Object.entries(UNSUPPORTED)) {
    if (gate === 'barrier' || gate === 'delay') continue;   // those are dropped, not refused
    assert.throws(
      () => toDialect({ qubits: 3, clbits: 0, ops: [{ gate, qubits: gate === 'ccx' ? [0, 1, 2] : [0, 1], matrix: gate === 'unitary' ? new Array(32).fill(0) : undefined }] }),
      (e) => e instanceof QirError && e.message.includes(advice.slice(0, 20)),
      `${gate} is refused with its advice`,
    );
  }
  assert.throws(() => toDialect({ qubits: 1, clbits: 0, ops: [{ gate: 'rz', qubits: [0], params: ['theta'] }] }), /bind the parameters/);
  assert.throws(() => toDialect({ qubits: 2, clbits: 0, ops: [{ gate: 'iswap', qubits: [0, 1] }] }), /no operation in this dialect/);
});

check('a gate with no QIR function of its own lowers to its rotation, and says so', () => {
  // √X is in the IBM basis but not in the QIR base profile: it lowers to rx(π/2),
  // and the global phase that differs is stated rather than left implicit
  const out = exportCircuit({ qubits: 1, clbits: 1, ops: [{ gate: 'sx', qubits: [0] }, { gate: 'rz', qubits: [0], params: [0.3] }, { gate: 'sx', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }] });
  assert.equal(out.qirVerdict.valid, true, out.qirVerdict.problems.join('; '));
  assert.equal(out.roundTrip.same, true);
  assert.match(out.qir.text, /__quantum__qis__rx__body\(double 1\.5707963267948966, %Qubit\* inttoptr \(i64 0 to %Qubit\*\)\)/);
  assert.ok(out.qir.phaseNotes.length === 1, 'one phase note, not one a gate');
  assert.match(out.qir.phaseNotes[0], /global phase/);
  assert.match(out.reading, /Global phase/);
  // and the declaration carries the double argument
  assert.match(out.qir.text, /declare void @__quantum__qis__rx__body\(double, %Qubit\*\)/);
  // the adjoints land on the QIR adjoint names
  const adjoints = exportCircuit({ qubits: 1, clbits: 0, ops: [{ gate: 'sdg', qubits: [0] }, { gate: 'tdg', qubits: [0] }] });
  assert.match(adjoints.qir.text, /__quantum__qis__s__adj/);
  assert.match(adjoints.qir.text, /__quantum__qis__t__adj/);
  assert.equal(adjoints.qirVerdict.valid, true, adjoints.qirVerdict.problems.join('; '));
});

check('the QIR check catches an undeclared call, a branch and an out-of-range qubit', () => {
  const header = ['%Qubit = type opaque', 'define void @m() #0 {', 'entry:'];
  const attributes = (profile, qubits) => `attributes #0 = { "entry_point" "qir_profiles"="${profile}" "required_num_qubits"="${qubits}" "required_num_results"="0" }`;

  const undeclared = [...header, '  call void @__quantum__qis__h__body(%Qubit* inttoptr (i64 0 to %Qubit*))', '  ret void', '}', attributes('base', 1)].join('\n');
  assert.ok(checkQir(undeclared).problems.some((p) => /never declared/.test(p)));

  const branching = [...header, '  br label %other', '}', 'declare void @__quantum__qis__h__body(%Qubit*)', attributes('base', 1)].join('\n');
  assert.ok(checkQir(branching).problems.some((p) => /forbids branching/.test(p)));

  const outOfRange = [...header, '  call void @__quantum__qis__h__body(%Qubit* inttoptr (i64 5 to %Qubit*))', '  ret void', '}', 'declare void @__quantum__qis__h__body(%Qubit*)', attributes('base', 2)].join('\n');
  assert.ok(checkQir(outOfRange).problems.some((p) => /qubit 5 is used but only 2/.test(p)));

  const dynamic = [...header, '  call void @__quantum__rt__qubit_allocate()', '  ret void', '}', 'declare void @__quantum__rt__qubit_allocate()', attributes('base', 1)].join('\n');
  assert.ok(checkQir(dynamic).problems.some((p) => /dynamic qubit allocation/.test(p)));

  const noEntry = [...header, '  ret void', '}'].join('\n');
  assert.ok(checkQir(noEntry).problems.some((p) => /entry_point/.test(p)));
});

check('the printed module is MLIR-shaped and parses back exactly', () => {
  const module = toDialect(CIRCUIT);
  const text = printDialect(module);
  assert.match(text, /module attributes \{sqv\.dialect = "sqv\.quantum"\}/);
  assert.match(text, /func\.func @main\(\) attributes \{qubits = 3 : i64, results = 2 : i64\}/);
  assert.match(text, /"sqv\.alloc"\(\) \{index = 0 : i64\} : \(\) -> \(!sqv\.qubit\)/);
  const back = parseDialect(text);
  assert.equal(back.ops.length, module.ops.length);
  assert.equal(back.qubits, module.qubits);
  for (let i = 0; i < module.ops.length; i++) {
    assert.equal(back.ops[i].op, module.ops[i].op, `operation ${i}`);
    assert.deepEqual(back.ops[i].operands, module.ops[i].operands, `operation ${i} operands`);
  }
  assert.throws(() => parseDialect('not a module at all'), /no sqv.quantum function header/);
  assert.throws(() => parseDialect(text.replace('"sqv.h"', '"sqv.nonsense"')), /not an operation of this dialect/);
});

check('every dialect operation has a QIR function, and every one is declared when used', () => {
  for (const [name, def] of Object.entries(DIALECT)) {
    if (name === 'sqv.alloc') continue;
    assert.ok(def.qir && def.qir.startsWith('__quantum__'), `${name} names its QIR function`);
  }
  // a circuit using every one of them lowers with all declarations present
  const every = {
    qubits: 2, clbits: 1,
    ops: [{ gate: 'h', qubits: [0] }, { gate: 'x', qubits: [0] }, { gate: 'y', qubits: [0] }, { gate: 'z', qubits: [0] },
      { gate: 's', qubits: [0] }, { gate: 't', qubits: [0] }, { gate: 'rx', qubits: [0], params: [0.1] },
      { gate: 'ry', qubits: [0], params: [0.2] }, { gate: 'rz', qubits: [0], params: [0.3] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'cz', qubits: [0, 1] }, { gate: 'swap', qubits: [0, 1] },
      { gate: 'measure', qubits: [0], clbits: [0] }],
  };
  const out = exportCircuit(every);
  assert.equal(out.qirVerdict.valid, true, out.qirVerdict.problems.join('; '));
  assert.ok(out.qir.functions.length >= 13, `${out.qir.functions.length} runtime functions declared`);
  assert.equal(out.roundTrip.same, true);
});

check('what has not been checked is said plainly', () => {
  const c = compatibility();
  assert.ok(c.checkedHere.length >= 3 && c.notChecked.length >= 3);
  assert.ok(c.notChecked.some((n) => /mlir-opt/.test(n)), 'it says mlir-opt has not seen the output');
  assert.ok(c.notChecked.some((n) => /LLVM/.test(n)), 'and that no LLVM tool has parsed it');
  assert.match(c.reading, /experimental/);
});

console.log(failed ? `${failed} QIR checks failed` : `all ${passed} QIR checks passed`);
process.exit(failed ? 1 : 0);
