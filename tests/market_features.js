/**
 * tests/market_features.js — Comprehensive unit & integration verification for the
 * 2026 Market-Gap Product Suite:
 *   1. PQC CBOM Scanner + CycloneDX 1.6 export + ML-KEM (FIPS 203) clean & tamper FO tests
 *   2. Functional Circuit Synthesizer (all 7 models + Pareto frontier + QASM 2.0 export)
 *   3. Multi-Cloud Hardware Cost & Fidelity Comparator + HTML Lab Report
 *   4. Public Optimization Benchmark Importer (DIMACS, QOBLIB QUBO JSON, TSPLIB, QUBO CSV)
 *   5. All 4 new Flow Canvas blocks (pqc_cbom_scan, ml_kem_roundtrip, functional_synthesize, cloud_hardware_compare)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAMPLE_SCAN_CORPUS, scanCryptoInventory, toCycloneDxCbom, runMlKemLab } from '../src/core/pqc_cbom.js';
import { SYNTH_MODELS, synthesizeFunctionalModel } from '../src/core/functional_synth.js';
import { compareHardwareBackends, buildComparisonHtmlReport } from '../src/core/cloud_compare.js';
import { CANONICAL_BENCHMARKS, parseBenchmark, solveAndBuildQaoa } from '../src/core/bench_import.js';
import { catalog } from '../src/flow/catalog.js';
import { toObjects } from '../src/flow/table.js';
import { check, run } from '../src/flow/engine.js';
import { createServices } from '../src/flow/services.js';
import { stopEngine } from '../src/server/engine.js';

// 1. PQC CBOM Scanner + ML-KEM Reference Lab
const audit = scanCryptoInventory([{ path: 'enterprise.yaml', content: SAMPLE_SCAN_CORPUS }]);
assert.ok(audit.totalFindings >= 8, `Expected >= 8 CBOM findings, got ${audit.totalFindings}`);
assert.ok(audit.counts.Critical >= 4, 'Expected critical RSA/ECDSA/SHA-1 findings');
assert.ok(audit.counts['Quantum-Safe'] >= 2, 'Expected AES-256 & ML-KEM quantum-safe findings');
const cdx = toCycloneDxCbom(audit);
assert.equal(cdx.bomFormat, 'CycloneDX');
assert.equal(cdx.specVersion, '1.6');
assert.ok(cdx.components.length >= 6);

const kemOk = runMlKemLab({ k: 3, n: 32, seed: 2026, tamperBit: false });
assert.equal(kemOk.profile, 'ML-KEM-768');
assert.equal(kemOk.secretsMatch, true, 'Intact ML-KEM Alice & Bob secrets must match');
assert.equal(kemOk.recoveredBitErrors, 0);
assert.equal(kemOk.foReEncryptionMatched, true);
assert.equal(kemOk.implicitRejectionTriggered, false);

const kemFull = runMlKemLab({ k: 4, n: 256, seed: 77, tamperBit: false });
assert.equal(kemFull.profile, 'ML-KEM-1024');
assert.equal(kemFull.secretsMatch, true, 'Full N=256 ML-KEM-1024 round-trip must succeed');

const kemTamper = runMlKemLab({ k: 3, n: 32, seed: 2026, tamperBit: true });
assert.equal(kemTamper.tampered, true);
assert.equal(kemTamper.foReEncryptionMatched, false, 'Tampered ciphertext must fail FO re-encryption check');
assert.equal(kemTamper.implicitRejectionTriggered, true);
assert.equal(kemTamper.secretsMatch, false, 'Implicit rejection must produce uncorrelated shared secret');
console.log('ok   PQC CBOM scanner, CycloneDX 1.6, and ML-KEM-768/1024 + FO tamper rejection');

// 2. Functional Circuit Synthesizer (all 7 models)
for (const m of SYNTH_MODELS) {
  const res = synthesizeFunctionalModel({ model: m.id, size: 4, maxQubits: 16, maxDepth: 400 });
  assert.ok(res.candidates.length >= 2, `${m.id} should synthesize >= 2 candidates`);
  assert.ok(res.paretoCount >= 1, `${m.id} must have >= 1 Pareto-optimal candidate`);
  for (const c of res.candidates) {
    assert.ok(c.circuit.qubits >= 2 && c.circuit.ops.length > 0);
    assert.ok(c.qasm2.startsWith('OPENQASM 2.0;'));
  }
}
console.log(`ok   Functional Synthesizer verified across all ${SYNTH_MODELS.length} models + Pareto frontier`);

// 3. Multi-Cloud Hardware Cost & Fidelity Comparator + HTML Report
const synthSample = synthesizeFunctionalModel({ model: 'qaoa_graph', size: 4 }).candidates[0];
const comp = compareHardwareBackends(synthSample.circuit, { shots: 2048, tasks: 2 });
assert.equal(comp.rows.length, 7, 'Expected 7 backend profiles');
assert.equal(comp.rows[0].costUsd, 0, 'Local exact simulator must be $0');
assert.equal(comp.rows[0].estFidelity, 1, 'Local exact simulator must report 1.0 fidelity');
assert.ok(comp.verdict.includes('Sansqrit Local Exact Statevector'));
const html = buildComparisonHtmlReport('QAOA 4q Benchmark', comp, synthSample.qasm2);
assert.ok(html.includes('Multi-Cloud Hardware Comparison Report') && html.includes('OPENQASM 2.0;'));
console.log('ok   Multi-Cloud Hardware Comparator (7 backends) + HTML Lab Report');

// 4. Public Optimization Benchmark Importer (DIMACS, QOBLIB JSON, TSPLIB, CSV)
for (const b of CANONICAL_BENCHMARKS) {
  const parsed = parseBenchmark(b.text, 'auto');
  assert.equal(parsed.format, b.format, `Auto-detect mismatch for ${b.id}`);
  const solved = solveAndBuildQaoa(parsed, { layers: 2 });
  assert.ok(Number.isFinite(solved.objective), `${b.id} objective must be finite`);
  assert.ok(solved.qaoaCircuit.qubits >= 3 && solved.qaoaCircuit.ops.length >= 10, `${b.id} QAOA circuit invalid`);
}
console.log(`ok   Public Benchmark Importer verified across all ${CANONICAL_BENCHMARKS.length} canonical DIMACS/QOBLIB/TSPLIB/CSV benchmarks`);

// 5. Flow Canvas Market Blocks integration test
const blocks = await catalog();
for (const id of ['pqc_cbom_scan', 'ml_kem_roundtrip', 'functional_synthesize', 'cloud_hardware_compare']) {
  assert.ok(blocks.has(id), `Missing Flow Canvas block: ${id}`);
}
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-mkt-'));
const services = createServices({ workspace: ws, samples: path.resolve('public/sample-data') });
const flow = {
  version: 5,
  name: '2026 Market Suite Pipeline',
  nodes: [
    { id: 'n1', type: 'pqc_cbom_scan', x: 40, y: 40, params: {} },
    { id: 'n2', type: 'ml_kem_roundtrip', x: 40, y: 180, params: { k: 3, n: 32, tamper: true } },
    { id: 'n3', type: 'functional_synthesize', x: 40, y: 320, params: { model: 'mcx', size: 4 } },
    { id: 'n4', type: 'cloud_hardware_compare', x: 320, y: 320, params: { shots: 1024, tasks: 1 } },
    { id: 'n5', type: 'end', x: 600, y: 180, params: {} },
  ],
  links: [
    { id: 'l1', from: 'n3', out: 'circuit', to: 'n4', in: 'circuit' },
    { id: 'l2', from: 'n1', out: 'out', to: 'n5', in: 'in' },
    { id: 'l3', from: 'n2', out: 'out', to: 'n5', in: 'in' },
    { id: 'l4', from: 'n3', out: 'out', to: 'n5', in: 'in' },
    { id: 'l5', from: 'n4', out: 'out', to: 'n5', in: 'in' },
  ],
};
const probs = check(flow, blocks);
assert.equal(probs.length, 0, `Market Flow validation failed: ${JSON.stringify(probs)}`);
const res = await run(flow, { catalog: blocks, services, vars: {} });
assert.equal(res.status, 'done', `Market Flow run failed: ${JSON.stringify(res.nodes)}`);
assert.ok(res.results.get('n1').out.rows.length >= 6);
assert.equal(toObjects(res.results.get('n2').out)[0].implicit_rejection, true);
assert.equal(res.results.get('n4').out.rows.length, 7);
stopEngine();
try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* ignore */ }
console.log('ok   All 4 new Flow Canvas Market blocks validated & executed end-to-end');
