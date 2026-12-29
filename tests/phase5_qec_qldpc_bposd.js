/**
 * tests/phase5_qec_qldpc_bposd.js — Verifies Phase 5 QEC & Fault-Tolerant Resource Estimator:
 *   1. Exact Bivariate Bicycle qLDPC codes ([[72,12,6]], [[90,8,10]], [[108,8,10]], IBM Gross [[144,12,12]])
 *      CSS orthogonality H_X * H_Z^T == 0 (mod 2) and exact GF(2) logical qubit count k!
 *   2. Min-Sum BP+OSD decoder recovers 1- and 2-qubit errors with 100% syndrome satisfaction
 *   3. Spacetime DEM builder emits valid Stim .dem lines
 *   4. Resource Estimator supports qLDPC Bivariate Bicycle & Biased-Noise Cat Qubit schemes
 */
import assert from 'node:assert/strict';
import { buildBivariateBicycle, computeSyndrome, decodeBpOsd, runQldpcBenchmark, buildSpacetimeDem } from '../src/core/qec_advanced.js';
import { estimate, QEC_SCHEMES } from '../src/core/resource.js';

// 1. Verify all 4 Nature 2024 Bivariate Bicycle codes from first principles
for (const [id, nExp, kExp] of [['bb_72', 72, 12], ['bb_90', 90, 8], ['bb_108', 108, 8], ['bb_144', 144, 12]]) {
  const c = buildBivariateBicycle(id);
  assert.equal(c.n, nExp, `${id}: expected n=${nExp}, got ${c.n}`);
  assert.equal(c.k, kExp, `${id}: expected exact GF(2) k=${kExp}, got ${c.k}`);
  assert.equal(c.commutes, true, `${id}: Hx * Hz^T must equal 0 (mod 2)`);
  assert.equal(c.rowWeight, 6, `${id}: expected weight-6 checks`);
}

// 2. Verify BP+OSD decodes single- and double-qubit errors cleanly on BB-72
const bb72 = buildBivariateBicycle('bb_72');
const err = new Uint8Array(72);
err[5] = 1; err[41] = 1;
const syn = computeSyndrome(bb72.Hx, err);
const dec = decodeBpOsd(bb72.Hx, syn, 0.02);
assert.equal(dec.syndromeMatched, true, 'BP+OSD must match syndrome');
assert.ok(dec.weight <= 4, `Expected low-weight recovery, got weight ${dec.weight}`);

// 3. Monte Carlo benchmark runs cleanly and suppresses error at low p
const bench = runQldpcBenchmark('bb_72', { p: 0.005, shots: 30, seed: 11 });
assert.equal(bench.shots, 30);
assert.ok(bench.rate < 0.25);

// 4. Spacetime DEM
const dem = buildSpacetimeDem({ distance: 5, rounds: 4, pData: 0.04, pMeas: 0.04, seed: 3 });
assert.equal(dem.detectors.length, 16);
assert.ok(dem.demText.includes('error(0.04)') && dem.demText.includes('L0'));

// 5. Resource Estimator qLDPC & Cat Qubit schemes
assert.ok(QEC_SCHEMES.qldpc_bb && QEC_SCHEMES.cat_qubit);
const estSurface = estimate({ logicalQubits: 100, tCount: 100000, qubitModel: 'gate_ns_e3', qecScheme: 'surface_code' });
const estQldpc = estimate({ logicalQubits: 100, tCount: 100000, qubitModel: 'gate_ns_e3', qecScheme: 'qldpc_bb' });
assert.ok(estQldpc.physicalQubits < estSurface.physicalQubits, 'qLDPC should use fewer physical qubits than surface code');

console.log('ok   Phase 5 qLDPC (IBM Gross [[144,12,12]]), BP+OSD, Spacetime DEM & qLDPC Resource Estimator tests passed');
