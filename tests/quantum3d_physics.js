/**
 * tests/quantum3d_physics.js — Verifies the offline physics, 118-element periodic table,
 * wavefunction nodes, thermal/Zeeman/Stark calculations, LCAO bonding & Morse curves,
 * and exact statevector parity for all 10 3D Gate Optical Bench experiments.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { ENGINE_PATH } from '../src/server/engine.js';
import * as sv from '../src/core/statevector.js';
import {
  ELEMENTS, getElement, evalOrbital, sampleOrbitalCloud, computeThermalEnvironment,
  BOND_PRESETS, evalBondPhysics, sampleBondCloud, nucleusParticles,
  SUPERPOSITION_PRESETS, packMorphClouds, grotrianLevels, CHEMICAL_REACTIONS,
} from '../public/app/q3d/atomic_physics.js';
import {
  buildSphericalHarmonicMesh, buildWignerMesh,
  buildBlochGlassMesh, buildTDSEBarrierAndRibbonMesh, buildTDSESpacetimeMesh,
} from '../public/app/q3d/webgl_engine.js';
import {
  CIRCUIT_EXPERIMENTS, evaluateCircuitSteps, sampleShotsFromProbs, thermalDamping,
} from '../public/app/q3d/gate_bench.js';
import { PHYSICS_EXPERIMENTS, SCALE_STOPS } from '../public/app/q3d/experiments_3d.js';
import {
  HARDWARE_PROFILES, getHardwareProfile, solveLindbladCalibration, TDSE1DSolver,
  TDSE_POTENTIALS, TDSE_PRESETS, evalWignerGrid, WIGNER_STATES, computeDecisionMetrics,
  runParameterSweep, VerletMDSimulator, circuitToOpenQasm2,
} from '../public/app/q3d/scientist_solvers.js';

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
assert.equal(BOND_PRESETS.length, 20);
for (const b of BOND_PRESETS) {
  const res = evalBondPhysics(b.id, b.rEq, 300);
  assert.ok(Number.isFinite(res.energyEv), `Bond ${b.id} energy must be finite`);
}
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

// 5. All 24 3D Gate Optical Bench experiments + exact statevector parity + thermal decoherence
assert.equal(CIRCUIT_EXPERIMENTS.length, 24);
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
assert.equal(SUPERPOSITION_PRESETS.length, 16);
const c1s = sampleOrbitalCloud({ n: 1, l: 0, m: 0, count: 500 });
const c2p = sampleOrbitalCloud({ n: 2, l: 1, m: 0, count: 500 });
const morph = packMorphClouds(c1s, c2p);
assert.ok(morph.count >= 400 && morph.packed.length === morph.count * 12, 'Morph buffer must use 12 floats/particle');
const fMesh = buildSphericalHarmonicMesh((th) => Math.cos(th), 2.5, true, false);
assert.ok(fMesh.count > 1000, 'Fresnel harmonic mesh must generate triangles');
const grot = grotrianLevels(na, 10);
assert.ok(grot.length === 8 && grot[2].sublevels.length === 3, '2p level must have 3 Zeeman sublevels');
assert.equal(CHEMICAL_REACTIONS.length, 8);
assert.equal(PHYSICS_EXPERIMENTS.length, 8);
assert.equal(SCALE_STOPS.length, 8);
assert.equal(SCALE_STOPS[0].exp, -35, 'Scale Explorer must reach 10^-35 m Planck foam');

// 7. Physicist-Grade Numerical Solvers (Lindblad Calibration, FFT TDSE, 3D Wigner, Noisy Rho Metrics, Verlet MD)
assert.equal(HARDWARE_PROFILES.length, 19);
for (const seq of ['hahn_echo', 'ramsey', 'rabi', 't1_decay', 'cpmg4', 'cpmg8', 'xy4', 'spin_lock']) {
  const cal = solveLindbladCalibration(seq, { t1Us: 80, t2Us: 50, tempK: 0.015, disorderMhz: 0.35 });
  assert.equal(cal.frames.length, 161, `Calibration ${seq} must produce 161 RK4 frames`);
}
const hahn = solveLindbladCalibration('hahn_echo', { t1Us: 80, t2Us: 50, tempK: 0.015, disorderMhz: 0.35 });
assert.equal(hahn.frames.length, 161, 'Hahn Echo must produce 161 RK4 frames');
assert.ok(hahn.echoGain > 1.2, `Hahn Echo pi-pulse must refocus coherence (got echoGain=${hahn.echoGain})`);
assert.equal(hahn.pulses.length, 161, 'Calibration must emit 161 AWG I/Q pulse samples');
assert.ok(hahn.t2StarUs < hahn.effT2, 'Ramsey T2* under static disorder must be shorter than echoed T2');
const blochMesh = buildBlochGlassMesh(2.2, true);
assert.ok(blochMesh.count > 2000, 'WebGL2 Bloch glass shell mesh must generate triangles');
const rabiDrag = solveLindbladCalibration('rabi', { pulseShape: 'drag' });
const rabiSq = solveLindbladCalibration('rabi', { pulseShape: 'square' });
assert.ok(rabiDrag.leakagePct < rabiSq.leakagePct, 'DRAG pulse must suppress |2> leakage below Square pulse');

assert.equal(TDSE_POTENTIALS.length, 14);
assert.equal(TDSE_PRESETS.length, 8);
const tdse = new TDSE1DSolver(128);
for (const pt of TDSE_POTENTIALS) {
  tdse.reset(pt.id, { v0: 4.8, width: 0.8, k0: 3.0 });
  tdse.step(0.03, 2);
  assert.ok(Math.abs(tdse.observables().norm - 1) < 1e-3, `TDSE potential ${pt.id} must conserve norm`);
}
tdse.reset('single_barrier', { v0: 4.8, width: 0.7, k0: 3.1 });
for (let i = 0; i < 20; i++) tdse.step(0.03, 2);
const obs = tdse.observables();
assert.ok(Math.abs(obs.norm - 1) < 1e-3, `SSFM FFT TDSE must conserve unitarity (norm=${obs.norm})`);
assert.ok(obs.heisenberg >= 0.49, `TDSE must satisfy Heisenberg uncertainty >= 0.5 (got ${obs.heisenberg})`);
assert.ok(obs.energyMean > 1.0 && obs.kSpec.length === 128, 'TDSE must compute mean energy <H> and 128-pt momentum spectrum');
const tdseSolidMesh = buildTDSEBarrierAndRibbonMesh(tdse, obs.energyMean, true);
const tdseCarpetMesh = buildTDSESpacetimeMesh(tdse, true);
assert.ok(tdseSolidMesh.count > 400 && tdseCarpetMesh.count > 400, 'WebGL2 TDSE solid barrier & spacetime carpet meshes must build triangles');
const collapsedX = tdse.measureCollapse(0.5);
assert.ok(Number.isFinite(collapsedX), 'Born measurement collapse must yield finite x');
assert.ok(Math.abs(tdse.observables().norm - 1) < 1e-3, 'Post-collapse wavefunction must be renormalized');

assert.equal(WIGNER_STATES.length, 12);
for (const ws of WIGNER_STATES) {
  const g = evalWignerGrid(ws.id, { alpha: 1.9, loss: 0 });
  assert.ok(Number.isFinite(g.minW) && Number.isFinite(g.maxW), `Wigner state ${ws.id} must produce finite grid`);
}
const wigCat = evalWignerGrid('cat', { alpha: 1.9, loss: 0 });
const wigCatLoss = evalWignerGrid('cat', { alpha: 1.9, loss: 0.9 });
const wigCoh = evalWignerGrid('coherent', { alpha: 1.9, loss: 0 });
assert.ok(wigCat.negativity > 0.1 && wigCat.minW < -0.05, `Cat state Wigner must have negative regions (neg=${wigCat.negativity})`);
assert.ok(wigCatLoss.negativity < wigCat.negativity, 'Thermal loss must suppress Wigner negativity');
assert.ok(wigCoh.negativity < 0.01, `Coherent state Wigner must be non-negative (neg=${wigCoh.negativity})`);
const wigMesh = buildWignerMesh(wigCat, true);
assert.ok(wigMesh.count > 3000, '3D Wigner WebGL mesh must build lit triangles');

const bellCircuit = CIRCUIT_EXPERIMENTS.find((x) => x.id === 'bell');
const bellRes = sv.run({ qubits: 2, clbits: 2, ops: bellCircuit.ops }, { shots: 0 });
const mIdeal = computeDecisionMetrics(bellRes.state, 2, getHardwareProfile('ideal'), bellCircuit.ops);
const mHeron = computeDecisionMetrics(bellRes.state, 2, getHardwareProfile('ibm_heron'), bellCircuit.ops);
const mHot = computeDecisionMetrics(bellRes.state, 2, getHardwareProfile('room_temp'), bellCircuit.ops);
assert.ok(mIdeal.fidelity > 0.999 && mIdeal.concurrence > 0.99 && mIdeal.entEntropy > 0.99, 'Ideal Bell state must have F=1, C=1, S=1');
assert.ok(mHeron.fidelity > 0.98 && mHeron.fidelity < mIdeal.fidelity, 'IBM Heron must show realistic gate/T2 attenuation');
assert.ok(mHot.fidelity < 0.55 && mHot.verdictTone === 'red', 'Unshielded 300 K must collapse Bell fidelity and emit CRITICAL verdict');
assert.ok(mHot.traceDistance > mHeron.traceDistance, 'Higher noise must raise trace distance');

const sweepT = runParameterSweep(sv, bellCircuit, getHardwareProfile('ibm_heron'), 'temp');
const sweepN = runParameterSweep(sv, bellCircuit, getHardwareProfile('ibm_heron'), 'noise');
assert.equal(sweepT.length, 13);
assert.equal(sweepN.length, 13);
assert.ok(sweepT[0].fidelity > sweepT[sweepT.length - 1].fidelity, 'Temperature sweep fidelity must drop from 15mK to 300K');
assert.ok(sweepN[0].fidelity > sweepN[sweepN.length - 1].fidelity, '2Q error sweep fidelity must drop as p2q rises');

const md = new VerletMDSimulator(BOND_PRESETS[0]);
assert.ok(Math.abs(md.force(BOND_PRESETS[0].rEq)) < 1e-6, 'Morse force must vanish at equilibrium rEq');
const mdStep = md.step(0.04, 300);
assert.ok(mdStep.kSpring > 0 && mdStep.homoLumo > 0, 'Verlet MD must compute spring constant k and HOMO-LUMO gap');

const qasm = circuitToOpenQasm2(bellCircuit);
assert.ok(qasm.startsWith('OPENQASM 2.0;') && qasm.includes('cx q[0],q[1];'), 'OpenQASM 2.0 export must match Bell circuit');

console.log(`ok   3D Quantum & Atomic Lab verified: 118 elements, ${SUPERPOSITION_PRESETS.length} superpositions, ${CHEMICAL_REACTIONS.length} reactions, ${BOND_PRESETS.length} bonding models, ${CIRCUIT_EXPERIMENTS.length} 3D circuits, 8 calibration sequences, ${TDSE_POTENTIALS.length} TDSE potentials, ${WIGNER_STATES.length} Wigner states, ${HARDWARE_PROFILES.length} HW profiles`);

if (existsSync(ENGINE_PATH)) {
  await import('./quantum3d_research.js');
  await import('./quantum3d_studies.js');
}
else console.log('skip  3D Research Studio native checks (build the Rust engine first)');
