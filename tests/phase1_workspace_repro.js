/**
 * tests/phase1_workspace_repro.js — Verifies Phase 1 core modules:
 *   1. Zero-dependency PKZIP archive builder & CRC-32 round-trip
 *   2. Exact LCS line-by-line diff engine
 *   3. Multi-run TVD / Hellinger comparison
 *   4. Paper Reproducibility Bundle (.zip) generation
 */
import assert from 'node:assert/strict';
import { crc32, buildZip, readZipEntries, lineDiff, distributionDistance, compareRuns, buildPaperReproBundle } from '../src/core/repro_bundle.js';

// 1. CRC-32 IEEE 802.3 test vector ("123456789" === 0xCBF43926)
assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);

// 2. PKZIP build & round-trip parse
const zipBytes = buildZip([
  { name: 'hello.txt', content: 'Hello Sansqrit Quantum!' },
  { name: 'sub/data.json', content: JSON.stringify({ qubits: 3, exact: true }) },
]);
assert.equal(zipBytes[0], 0x50);
assert.equal(zipBytes[1], 0x4B);
const parsed = readZipEntries(zipBytes);
assert.equal(parsed.length, 2);
assert.equal(parsed[0].name, 'hello.txt');
assert.equal(parsed[0].text, 'Hello Sansqrit Quantum!');
assert.equal(parsed[1].name, 'sub/data.json');
assert.equal(JSON.parse(parsed[1].text).qubits, 3);

// 3. LCS line diff
const d = lineDiff('line1\nline2\nline3\nline4', 'line1\nline2_mod\nline3\nline4\nline5');
assert.equal(d.removed, 1);
assert.equal(d.added, 2);
assert.equal(d.unchanged, 3);
assert.ok(d.ops.some((o) => o.kind === 'del' && o.text === 'line2'));
assert.ok(d.ops.some((o) => o.kind === 'add' && o.text === 'line2_mod'));
assert.ok(d.ops.some((o) => o.kind === 'add' && o.text === 'line5'));

// 4. Distribution distance & multi-run comparison
const same = distributionDistance({ '00': 500, '11': 500 }, { '00': 500, '11': 500 });
assert.ok(Math.abs(same.tvd) < 1e-12);
assert.ok(Math.abs(same.hellingerFidelity - 1) < 1e-12);

const disjoint = distributionDistance({ '00': 100 }, { '11': 100 });
assert.ok(Math.abs(disjoint.tvd - 1) < 1e-12);
assert.ok(Math.abs(disjoint.hellingerFidelity) < 1e-12);

const cmp = compareRuns([
  { id: 'r1', name: 'Ideal Bell', backend: 'statevector', exact: true, status: 'succeeded', shots: 1000, result: { counts: { '00': 505, '11': 495 } } },
  { id: 'r2', name: 'Noisy Bell', backend: 'IBM ibm_fez', exact: false, status: 'succeeded', shots: 1000, result: { counts: { '00': 470, '11': 460, '01': 35, '10': 35 } } },
]);
assert.equal(cmp.rows.length, 2);
assert.equal(cmp.pairwise.length, 1);
assert.ok(cmp.pairwise[0].tvd > 0.05 && cmp.pairwise[0].tvd < 0.1);
assert.ok(cmp.pairwise[0].hellingerFidelity > 0.92);

// 5. Paper Reproducibility Bundle (.zip)
const bundle = buildPaperReproBundle({
  id: 'run_bell_42',
  name: 'Bell Hardware Benchmark',
  backend: 'IBM ibm_fez',
  exact: false,
  shots: 1024,
  startedAt: '2026-12-29T00:00:00Z',
  circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] },
  result: { counts: { '00': 500, '11': 500, '01': 12, '10': 12 } },
  passport: { backend: 'IBM ibm_fez', exact: false, shots: 1024, versions: { app: '4.0.0' } },
});
assert.equal(bundle.filename, 'repro-bundle-run_bell_42.zip');
const bundleFiles = readZipEntries(bundle.bytes);
const names = bundleFiles.map((f) => f.name);
for (const expected of ['README.md', 'run_record.json', 'passport.json', 'circuit.qasm', 'counts.csv', 'citation.bib', 'reproduce.py']) {
  assert.ok(names.includes(expected), `Missing ${expected} in reproducibility bundle`);
}
assert.ok(bundleFiles.find((f) => f.name === 'circuit.qasm').text.includes('OPENQASM 3.0'));
assert.ok(bundleFiles.find((f) => f.name === 'counts.csv').text.includes('bitstring,count,probability'));

console.log('ok   Phase 1 workspace/diff/repro-bundle tests passed (ZIP CRC32, LCS diff, TVD/Hellinger, Paper Bundle)');
