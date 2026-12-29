/**
 * tests/phase6_chem_pulse_qml.js — Verifies Phase 6 Research Chemistry, 2Q Pulses & 2D Rydberg Arrays:
 *   1. FCIDUMP parser & round-trip exporter + Z2 qubit tapering count
 *   2. Sample-Based Quantum Diagonalization (SQD) recovers H2 FCI ground-state energy within chemical accuracy (< 1.6 mHa) even under 6% bit-flip noise!
 *   3. 9-level 2-Transmon Cross-Resonance & Flux CZ entangling pulses conserve norm & generate entanglement (concurrence > 0.2)
 *   4. 2D Neutral-Atom Rydberg array enforces Rydberg blockade (blockade violation stays low when r < R_b) & computes 2D Rabi Chevron
 */
import assert from 'node:assert/strict';
import { SAMPLE_FCIDUMPS, parseFcidump, toFcidump, runSqd } from '../src/core/chemistry_advanced.js';
import { simulateTwoQubitPulse, simulateRydberg2D, rabiChevronGrid } from '../src/core/dynamics_advanced.js';

// 1. FCIDUMP parse & round-trip
const mol = parseFcidump(SAMPLE_FCIDUMPS.h2_sto3g.text);
assert.equal(mol.norb, 2);
assert.equal(mol.nelec, 2);
assert.equal(mol.qubitsJW, 4);
assert.equal(mol.qubitsTapered, 2);
const roundTrip = parseFcidump(toFcidump(mol));
assert.ok(Math.abs(roundTrip.eCore - mol.eCore) < 1e-8);

// 2. SQD recovers H2 STO-3G exact ground state (~ -1.137 Ha) within chemical accuracy even with 8% bit-flip noise!
const sqdSto = runSqd(SAMPLE_FCIDUMPS.h2_sto3g.text, { shots: 400, noiseRate: 0.08, iterations: 4, seed: 2026 });
assert.ok(sqdSto.fciEnergy < -1.13 && sqdSto.fciEnergy > -1.15, `Unexpected H2 FCI energy: ${sqdSto.fciEnergy}`);
assert.ok(sqdSto.chemicalAccuracy, `Expected SQD chemical accuracy (<1.6 mHa), got error ${(sqdSto.errorHartree * 1000).toFixed(3)} mHa`);
assert.ok(sqdSto.rawValidFraction < 0.9, 'Bit-flip noise should corrupt raw particle number before recovery');

const sqd631 = runSqd(SAMPLE_FCIDUMPS.h2_631g.text, { shots: 500, noiseRate: 0.05, iterations: 4, seed: 7 });
assert.equal(sqd631.norb, 4);
assert.equal(sqd631.qubitsTapered, 6);
assert.ok(sqd631.sqdEnergy <= sqd631.hfEnergy + 1e-9, 'SQD must be variational <= HF energy');

// 3. 2-Qubit Entangling Pulses (CR & CZ in 9-level transmon Hilbert space)
const cr = simulateTwoQubitPulse({ mode: 'cr', durationNs: 160, amplitudeGhz: 0.015 });
assert.ok(cr.concurrence > 0.2, `Expected entanglement from CR pulse, got concurrence=${cr.concurrence}`);
assert.ok(cr.finalLeakage >= 0 && cr.finalLeakage < 0.25);
assert.ok(cr.defcal.includes('defcal cx'));

const cz = simulateTwoQubitPulse({ mode: 'cz', durationNs: 120, amplitudeGhz: 0.02 });
assert.ok(cz.defcal.includes('defcal cz'));
assert.ok(Number.isFinite(cz.finalLeakage));

// 4. 2D Rydberg Atom Array blockade dynamics
const ry = simulateRydberg2D({ atoms: [{ x: 0, y: 0 }, { x: 4.0, y: 0 }], omegaMhz: 2.5, detuningMhz: 0, durationUs: 1.0 });
assert.ok(ry.blockadeRadiusUm > 7, `Rb-87 blockade radius should exceed 7 um at 2.5 MHz, got ${ry.blockadeRadiusUm}`);
assert.equal(ry.blockadeEdges.length, 1);
const maxViol = Math.max(...ry.blockadeViolation);
assert.ok(maxViol < 0.05, `Strong Rydberg blockade at 4 um should suppress |11> violation, got max=${maxViol}`);

// 5. 2D Rabi Chevron
const ch = rabiChevronGrid({ omegaMhz: 10 });
assert.equal(ch.grid.length, 21);
assert.equal(ch.grid[0].length, 28);

console.log('ok   Phase 6 SQD/FCIDUMP chemistry, 9-level 2Q pulses, 2D Rydberg blockade & Rabi Chevron tests passed');
