/** tests/editor_diagnostics.js — V2-184: invalid wires, unbound params, and go-to-definition. */
import assert from 'node:assert/strict';
import { diagnoseSource, findDefinition } from '../public/app/editor.js';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, e.message); }
}

await test('QASM flags out-of-range wires, undeclared registers, duplicate wires, and unbound params', () => {
  const src = [
    'OPENQASM 3.0;',
    'qubit[2] q;',
    'input float alpha;',
    'rx(alpha) q[0];',
    'ry(beta) q[1];',
    'h q[3];',
    'cx q[0], q[0];',
    'x z[0];',
  ].join('\n');
  const m = diagnoseSource(src, 'qasm');
  assert.ok(m.some((d) => d.line === 5 && d.code === 'UNBOUND_PARAM' && d.message.includes('beta')), JSON.stringify(m));
  assert.ok(!m.some((d) => d.message.includes('alpha')), 'declared alpha must not warn');
  assert.ok(m.some((d) => d.line === 6 && d.code === 'WIRE_RANGE'), JSON.stringify(m));
  assert.ok(m.some((d) => d.line === 7 && d.code === 'DUPLICATE_WIRE'), JSON.stringify(m));
  assert.ok(m.some((d) => d.line === 8 && d.code === 'UNDECLARED_REG'), JSON.stringify(m));
});

await test('DSL flags out-of-range qubits, duplicate wires, and unbound symbols', () => {
  const src = [
    'simulate(2) {',
    '  let theta = 0.5',
    '  RX(theta, 0)',
    '  RY(missing, 1)',
    '  H(5)',
    '  CNOT(1, 1)',
    '}',
  ].join('\n');
  const m = diagnoseSource(src, 'dsl');
  assert.ok(m.some((d) => d.line === 4 && d.code === 'UNBOUND_PARAM' && d.message.includes('missing')), JSON.stringify(m));
  assert.ok(m.some((d) => d.line === 5 && d.code === 'WIRE_RANGE'), JSON.stringify(m));
  assert.ok(m.some((d) => d.line === 6 && d.code === 'DUPLICATE_WIRE'), JSON.stringify(m));
});

await test('findDefinition navigates QASM gates/registers/params and DSL functions/variables', () => {
  const qasm = 'OPENQASM 3.0;\nqubit[2] q;\ninput float theta;\ngate mybell a, b {\n  h a;\n}\n';
  assert.deepEqual(findDefinition(qasm, 'q', 'qasm'), { line: 2, column: 10, kind: 'register' });
  assert.deepEqual(findDefinition(qasm, 'theta', 'qasm'), { line: 3, column: 13, kind: 'param' });
  assert.deepEqual(findDefinition(qasm, 'mybell', 'qasm'), { line: 4, column: 6, kind: 'gate' });
  assert.equal(findDefinition(qasm, 'nope', 'qasm'), null);

  const dsl = 'let angle = 0.4\nfn energy(x) {\n  return x\n}\n';
  assert.deepEqual(findDefinition(dsl, 'angle', 'dsl'), { line: 1, column: 5, kind: 'variable' });
  assert.deepEqual(findDefinition(dsl, 'energy', 'dsl'), { line: 2, column: 4, kind: 'function' });
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
