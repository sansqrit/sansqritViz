/**
 * tests/phase4_calib_mt_sim.js — Verifies Phase 4 Calibration, Dynamical Decoupling & Multi-Thread Rust:
 *   1. IBM /backends/{name}/properties JSON parser -> medians & noise model
 *   2. Exact Dynamical Decoupling (XY4 & CPMG) pass preserves circuit unitary (exact identity ±I!)
 *   3. Multi-threaded native Rust `statevector` op runs and reports thread count & exact Bell/GHZ amplitudes
 */
import assert from 'node:assert/strict';
import { summarizeIbmProperties, calibrationToNoiseModel, applyDynamicalDecoupling, CALIBRATION_SNAPSHOTS } from '../src/core/calibration_dd.js';
import { verifyEquivalence } from '../src/core/transpiler.js';
import { runEngine, stopEngine } from '../src/server/engine.js';

// 1. Live IBM properties parser test with realistic IBM Quantum Runtime JSON shape
const mockIbmProps = {
  backend_name: 'ibm_fez',
  backend_version: '1.2.0',
  last_update_date: '2026-12-28T10:00:00Z',
  qubits: [
    [
      { name: 'T1', unit: 'us', value: 180 },
      { name: 'T2', unit: 'us', value: 140 },
      { name: 'readout_error', unit: '', value: 0.011 },
      { name: 'prob_meas1_prep0', unit: '', value: 0.010 },
      { name: 'prob_meas0_prep1', unit: '', value: 0.012 },
      { name: 'readout_length', unit: 'ns', value: 1200 },
    ],
    [
      { name: 'T1', unit: 'us', value: 220 },
      { name: 'T2', unit: 'us', value: 160 },
      { name: 'readout_error', unit: '', value: 0.015 },
      { name: 'readout_length', unit: 'ns', value: 1300 },
    ],
  ],
  gates: [
    { qubits: [0], gate: 'sx', parameters: [{ name: 'gate_error', value: 0.0003 }, { name: 'gate_length', unit: 'ns', value: 32 }] },
    { qubits: [0, 1], gate: 'cz', parameters: [{ name: 'gate_error', value: 0.0035 }, { name: 'gate_length', unit: 'ns', value: 68 }] },
  ],
};
const sum = summarizeIbmProperties(mockIbmProps);
assert.equal(sum.backend, 'ibm_fez');
assert.equal(sum.qubits, 2);
assert.equal(sum.medianT1Us, 200);
assert.equal(sum.medianT2Us, 150);
assert.ok(Math.abs(sum.median2qError - 0.0035) < 1e-12);
assert.equal(sum.noiseModel.g2, 68);
assert.equal(sum.noiseModel.t1, 200000);
assert.ok(calibrationToNoiseModel(CALIBRATION_SNAPSHOTS.ibm_heron_r2).p2 > 0);

// 2. Dynamical Decoupling (XY4 & CPMG) inserts echo pulses on idle spectator qubits AND preserves exact unitary!
const ghz3 = {
  qubits: 3, clbits: 0,
  ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }],
};
for (const seq of ['XY4', 'CPMG']) {
  const dd = applyDynamicalDecoupling(ghz3, { sequence: seq });
  assert.ok(dd.idleWindowsProtected >= 2, `${seq} should protect idle spectator qubits`);
  assert.equal(dd.insertedPulses, dd.idleWindowsProtected * dd.pulsesPerWindow);
  const eq = verifyEquivalence(ghz3, dd.circuit, { initial: [0, 1, 2], final: [0, 1, 2] });
  assert.ok(eq.equal, `${seq} dynamical decoupling must preserve exact unitary equivalence!`);
}

// 3. Multi-thread native Rust statevector execution
const rustRes = await runEngine('statevector', {
  circuit: { qubits: 4, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }] },
  top: 4,
});
stopEngine();
assert.equal(rustRes.qubits, 4);
assert.ok(String(rustRes.backend).includes('threads'));
assert.equal(rustRes.top.length, 2);
assert.ok(Math.abs(rustRes.top[0].p - 0.5) < 1e-9);

console.log('ok   Phase 4 IBM calibration parser, exact XY4/CPMG dynamical decoupling & multi-thread Rust statevector tests passed');
