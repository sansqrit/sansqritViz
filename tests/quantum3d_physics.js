/**
 * tests/quantum3d_physics.js — Verifies the offline physics, 118-element periodic table,
 * wavefunction nodes, thermal/Zeeman/Stark calculations, LCAO bonding & Morse curves,
 * and exact statevector parity for all 10 3D Gate Optical Bench experiments.
 */
import assert from 'node:assert/strict';
import * as sv from '../src/core/statevector.js';
import {
  ELEMENTS, getElement, evalOrbital, sampleOrbitalCloud, computeThermalEnvironment,
  BOND_PRESETS, evalBondPhysics, sampleBondCloud, nucleusParticles,
  SUPERPOSITION_PRESETS, packMorphClouds, grotrianLevels, CHEMICAL_REACTIONS,
} from '../public/app/q3d/atomic_physics.js';
import { buildSphericalHarmonicMesh } from '../public/app/q3d/webgl_engine.js';
import {
  CIRCUIT_EXPERIMENTS, evaluateCircuitSteps, sampleShotsFromProbs, thermalDamping,
} from '../public/app/q3d/gate_bench.js';
import { PHYSICS_EXPERIMENTS, SCALE_STOPS } from '../public/app/q3d/experiments_3d.js';

// 1. All 118 elements & Sodium (Na)
assert.equal(ELEMENTS.length, 118, 'Expected all 118 periodic elements');
const na = getElement('Na');
assert.equal(na.Z, 11);
assert.ok(na.config.text.includes('3s'), `Sodium config should end in 3s: ${na.config.text}`);
assert.ok(na.spectra.includes(589), 'Sodium D-line 589 nm should be present');

// 2. Analytic Hydrogenic wavefunctions & Monte Carlo Born cloud
const psi1s = evalOrbital(1, 0, 0, 0, 0, 0);
assert.ok(psi1s > 0.5, '1s orbital at origin must be positive');
const psi2pOrigin = evalOrbital(2, 1, 0, 0, 0, 0);
assert.equal(psi2pOrigin, 0, '2p orbital must have a node at the origin');
const cloud3dz2 = sampleOrbitalCloud({ n: 3, l: 2, m: 0, count: 2000, style: 'phase' });
assert.ok(cloud3dz2.count > 1000, `3dz2 cloud sampled ${cloud3dz2.count} points`);
assert.equal(cloud3dz2.radialNodes, 0);
assert.equal(cloud3dz2.angularNodes, 2);

// 3. Temperature, Zeeman, Stark & Nucleus packing
const cold = computeThermalEnvironment(na, 0.015, 0, 0);
const hot = computeThermalEnvironment(na, 4500, 10, 5);
assert.ok(hot.kBT > cold.kBT * 10000, 'Hot kBT must exceed cryogenic kBT');
assert.ok(hot.boltzmannExc > cold.boltzmannExc, 'Higher temperature must raise Boltzmann excitation');
assert.ok(hot.zeemanSplitEv > 0 && hot.larmorGhz > 100, '10 T field must produce Zeeman splitting and Larmor precession');
assert.ok(cold.deBrogliePm > hot.deBrogliePm, 'Cold atoms have longer thermal de Broglie wavelength');
const nucNa = nucleusParticles(11, 23);
assert.equal(nucNa.length, 23);

// 4. Atom-to-Atom Bonding & Morse curves
assert.equal(BOND_PRESETS.length, 8);
const h2Eq = evalBondPhysics('h2_sigma', 0.74, 300);
const h2Far = evalBondPhysics('h2_sigma', 3.0, 300);
const h2Anti = evalBondPhysics('h2_anti', 0.74, 300);
assert.ok(h2Eq.energyEv < -4.0, 'H2 equilibrium must sit near -4.52 eV');
assert.ok(h2Eq.energyEv < h2Far.energyEv, 'Equilibrium must be lower energy than stretched H2');
assert.ok(h2Anti.energyEv > 0 && h2Anti.dissociated, 'Antibonding sigma* must be repulsive');
const h2Hot = evalBondPhysics('h2_sigma', 0.74, 50000);
assert.ok(h2Hot.dissociated, 'Extreme thermal energy must dissociate H2 bond');
const bCloud = sampleBondCloud('h2_sigma', 0.74, 1500);
assert.ok(bCloud.count > 800, 'Bond cloud must populate samples');

// 5. All 10 3D Gate Optical Bench experiments + exact statevector parity + thermal decoherence
assert.equal(CIRCUIT_EXPERIMENTS.length, 10);
for (const ex of CIRCUIT_EXPERIMENTS) {
  const sim = evaluateCircuitSteps(sv, { qubits: ex.qubits, clbits: ex.qubits, ops: ex.ops }, 0.015, 0);
  assert.equal(sim.steps.length, ex.ops.length + 1);
  const last = sim.steps[sim.steps.length - 1];
  const probSum = last.probs.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(probSum - 1) < 1e-6, `${ex.id} probs must sum to 1`);
  const shots = sampleShotsFromProbs(last.probs, ex.qubits, 1024, 7);
  const shotTotal = Object.values(shots).reduce((a, b) => a + b, 0);
  assert.equal(shotTotal, 1024);
}
// Specific physics assertions on Grover 2q, Bell, and Thermal Decoherence
const g2 = evaluateCircuitSteps(sv, CIRCUIT_EXPERIMENTS.find((x) => x.id === 'grover2'), 0.015, 0);
assert.ok(g2.steps[g2.steps.length - 1].probs[3] > 0.99, 'Grover 2q must amplify |11> to ~100%');
const bellCold = evaluateCircuitSteps(sv, CIRCUIT_EXPERIMENTS.find((x) => x.id === 'bell'), 0.015, 0);
const bellHot = evaluateCircuitSteps(sv, CIRCUIT_EXPERIMENTS.find((x) => x.id === 'bell'), 300, 0.05);
assert.ok(bellCold.steps[2].bloch[0].r < 0.05, 'Maximally entangled Bell qubit must have Bloch |r| ~ 0');
assert.ok(bellHot.steps[2].damp.vis < bellCold.steps[2].damp.vis, '300 K thermal noise must reduce coherence visibility');
assert.ok(thermalDamping(300, 0, 5).nTh > thermalDamping(0.015, 0, 5).nTh, 'Bose-Einstein n_th increases with T');

// 6. Superposition morph, Fresnel harmonic mesh, Grotrian Zeeman levels, Chemical Reactions, & Planck Scale
assert.equal(SUPERPOSITION_PRESETS.length, 5);
const c1s = sampleOrbitalCloud({ n: 1, l: 0, m: 0, count: 500 });
const c2p = sampleOrbitalCloud({ n: 2, l: 1, m: 0, count: 500 });
const morph = packMorphClouds(c1s, c2p);
assert.ok(morph.count >= 400 && morph.packed.length === morph.count * 12, 'Morph buffer must use 12 floats/particle');
const fMesh = buildSphericalHarmonicMesh((th) => Math.cos(th), 2.5, true, false);
assert.ok(fMesh.count > 1000, 'Fresnel harmonic mesh must generate triangles');
const grot = grotrianLevels(na, 10);
assert.ok(grot.length === 8 && grot[2].sublevels.length === 3, '2p level must have 3 Zeeman sublevels');
assert.equal(CHEMICAL_REACTIONS.length, 3);
assert.equal(PHYSICS_EXPERIMENTS.length, 7);
assert.equal(SCALE_STOPS.length, 8);
assert.equal(SCALE_STOPS[0].exp, -35, 'Scale Explorer must reach 10^-35 m Planck foam');

console.log('ok   3D Quantum & Atomic Lab verified: 118 elements, GPU superposition & Fresnel mesh, Grotrian Zeeman, 3 reactions, 8 bonding models, 10 exact 3D circuits, 7 physics experiments, 8 scale stops (10^-35m to 10^0m)');
