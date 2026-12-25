/** tests/qpy.js - reading QPY headers, and refusing what cannot be done honestly. */
import assert from 'node:assert/strict';
import { readQpy, dumpQpy, describeQpy, qpyHeaderBytes, QpyError, KNOWN, MAGIC } from '../src/core/qpy.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

await check('a QPY header round-trips through this reader', () => {
  const bytes = qpyHeaderBytes({
    version: 13, writtenBy: [1, 2, 4],
    programs: [{ name: 'ansatz', qubits: 27, clbits: 27, instructions: 412, registers: 2, phase: 0.25, metadata: { note: 'from a test' } }],
  });
  const read = readQpy(bytes);
  assert.equal(read.version, 13);
  assert.equal(read.writtenBy, '1.2.4');
  assert.equal(read.programCount, 1);
  assert.equal(read.programs[0].name, 'ansatz');
  assert.equal(read.programs[0].qubits, 27);
  assert.equal(read.programs[0].clbits, 27);
  assert.equal(read.programs[0].instructions, 412);
  assert.equal(read.programs[0].registers, 2);
  assert.equal(read.programs[0].phase, 0.25);
  assert.deepEqual(read.programs[0].metadata, { note: 'from a test' });
  assert.equal(read.bodyRead, false, 'and it is honest that the instructions were not decoded');
  assert.match(read.provenance, /never been checked against a file Qiskit itself wrote/);
  console.log(`     ${read.reading}`);
});

await check('version errors are surfaced by number, not guessed at', () => {
  const tooNew = qpyHeaderBytes({ version: KNOWN.max + 1, programs: [] });
  assert.throws(() => readQpy(tooNew), (e) => e instanceof QpyError && e.tooNew && /version 14/.test(e.message) && /QASM 3/.test(e.message));

  const v1 = qpyHeaderBytes({ version: 1 });
  v1[6] = 0;
  assert.throws(() => readQpy(v1), /not a version this reader knows/);

  const described = describeQpy(tooNew);
  assert.equal(described.ok, false);
  assert.equal(described.tooNew, true);
  assert.match(described.advice, /OPENQASM 3/);
});

await check('a file that is not QPY is named as such, and a truncated one as truncated', () => {
  const notQpy = new TextEncoder().encode('OPENQASM 3.0;\ninclude "stdgates.inc";\n');
  assert.throws(() => readQpy(notQpy), (e) => e instanceof QpyError && /not a QPY file/.test(e.message) && e.magic === 'OPENQA');

  const full = qpyHeaderBytes({ version: 13, programs: [{ name: 'c', qubits: 2, instructions: 3 }] });
  for (const cut of [3, 7, 12, full.length - 2]) {
    assert.throws(() => readQpy(full.subarray(0, cut)), (e) => e instanceof QpyError && e.truncated, `cut at ${cut} should read as truncated`);
  }

  // a plausible magic with an implausible program count is called out rather than trusted
  const silly = qpyHeaderBytes({ version: 13 });
  new DataView(silly.buffer).setBigUint64(10, 99999n, false);
  assert.throws(() => readQpy(silly), /not a number a QPY file plausibly holds/);
  assert.equal(MAGIC, 'QISKIT');
});

await check('writing QPY is refused, with the reason and the alternative', () => {
  assert.throws(() => dumpQpy(), (e) => e instanceof QpyError && e.refused && e.instead === 'qasm3' && /guess dressed as an export/.test(e.message));
});

await check('the older header layout reads too', () => {
  const v2 = qpyHeaderBytes({ version: 2, writtenBy: [0, 19, 2], programs: [{ name: 'bell', qubits: 2, clbits: 2, instructions: 3 }] });
  const read = readQpy(v2);
  assert.equal(read.version, 2);
  assert.equal(read.writtenBy, '0.19.2');
  assert.equal(read.programs[0].name, 'bell');
  assert.equal(read.programs[0].instructions, 3);
});

console.log(failed ? `${failed} QPY checks failed` : `all ${passed} QPY checks passed`);
process.exit(failed ? 1 : 0);
