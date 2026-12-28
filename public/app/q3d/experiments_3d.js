/**
 * public/app/q3d/experiments_3d.js — Dynamic 3D Quantum Physics Experiments (with live
 * particle hit accumulation, 3D EM photon wave packets, crackling entanglement arcs,
 * QuTiP-style Bloch trajectories) + Continuous Powers-of-10 Scale Dive (10^-35 m Planck
 * Spacetime Foam -> Quarks -> Nucleus -> Atom -> Lattice -> Ion Trap -> QPU -> Cryostat).
 */

import { nucleusParticles } from './atomic_physics.js';
import {
  buildBlochGlassMesh, buildTDSEBarrierAndRibbonMesh, buildTDSESpacetimeMesh, phaseToRgb01,
} from './webgl_engine.js';

export const PHYSICS_EXPERIMENTS = [
  { id: 'hahn_echo', name: '1. Hahn Spin-Echo & Ramsey T2* Calibration (Lindblad 3D)', desc: 'Exact RK4 Lindblad Master Equation with a 9-spin frequency-disorder ensemble: watch spin vectors fan out under dephasing, flip 180° at the π-pulse, and refocus into a coherent echo peak!' },
  { id: 'tdse_solver', name: '2. Real-Time Split-Step FFT Schrödinger Solver (TDSE 3D)', desc: 'Genuine 128-point Radix-2 FFT integration of iℏ ∂ψ/∂t = (−ℏ²/2m ∂²/∂x² + V(x))ψ across Single/Double Resonant Barriers, Double-Well, and Harmonic Oscillator—with live Position Collapse & Heisenberg Δx·Δp!' },
  { id: 'wigner_3d', name: '3. 3D Wigner Phase-Space Function W(x,p) (QuTiP Surface)', desc: 'True WebGL2 3D quasi-probability relief surface: crimson negative valleys prove quantum non-classicality in Cat & Fock states—raise Thermal Loss γ to watch negativity melt!' },
  { id: 'double_slit', name: '4. Double-Slit Complementarity 3D', desc: 'Single photons pass through both slits as 3D spherical wavefronts and accumulate dot-by-dot on the detector screen—toggle Which-Path Detector or raise Temperature T to watch interference fringes collapse live!' },
  { id: 'stern_gerlach', name: '5. Stern-Gerlach Spin-1/2 Magnet 3D', desc: 'Neutral silver atoms fly through an inhomogeneous N/S magnet and accumulate into two discrete spin bands (+ℏ/2, −ℏ/2). Tilt the sequential analyzer (0°–180°) to watch cos²(θ/2) update live.' },
  { id: 'mach_zehnder', name: '6. Mach-Zehnder Interferometer & Bomb Tester 3D', desc: 'A 3D oscillating EM photon splits at BS1, picks up phase φ, and recombines at BS2. Enable the Elitzur-Vaidman bomb blocker for interaction-free quantum detection!' },
  { id: 'chsh_bell', name: '7. CHSH Bell Nonlocality Test 3D (S = 2√2)', desc: 'Entangled photon pairs linked by quantum correlation travel to Alice (a=0°) and Bob (b=θ) 3D polarizers, violating the classical hidden-variable bound S ≤ 2 up to Tsirelson’s 2.828!' },
  { id: 'bb84_qkd', name: '8. BB84 Quantum Key Distribution (QKD) 3D', desc: 'Alice transmits single 3D polarized photons (+ and × bases) to Bob. Enable Eve the Eavesdropper to watch live sifted key errors & QBER spike from 0% to 25%!' },
];

export const SCALE_STOPS = [
  { exp: -35, label: '10⁻³⁵ m (ℓ_P)', name: 'Planck Length & Spacetime Quantum Foam', energy: '~1.2 × 10¹⁹ GeV', desc: 'At the Planck scale (1.6 × 10⁻³⁵ m), Heisenberg uncertainty creates seething virtual particle-antiparticle fluctuations and curved quantum spacetime foam.' },
  { exp: -16, label: '10⁻¹⁶ m (0.1 fm)', name: 'Quarks & Gluon Flux Tubes (Inside a Proton)', energy: '~1 GeV (QCD)', desc: 'Three confined quarks (u, u, d in a proton; u, d, d in a neutron) orbit continuously while exchanging color-charged gluon flux tubes.' },
  { exp: -15, label: '10⁻¹⁵ m (1 fm)', name: 'Atomic Nucleus & Strong Force', energy: '~10 MeV (Nuclear)', desc: 'Fibonacci-packed protons and neutrons bound inside ~1 femtometer by residual strong pion/gluon exchange.' },
  { exp: -10, label: '10⁻¹⁰ m (1 Å)', name: 'Bohr / Schrödinger Atom', energy: '~13.6 eV (Optical / UV)', desc: 'Electron probability cloud (~100,000× wider than the nucleus) governed by the Schrödinger equation.' },
  { exp: -9, label: '10⁻⁹ m (1 nm)', name: 'Molecular Lattice & Covalent Bonds', energy: '~1–5 eV (Chemical Bonds)', desc: 'Atoms sharing valence orbitals into 3D crystal lattices, proteins, and DNA base pairs.' },
  { exp: -6, label: '10⁻⁶ m (1 µm)', name: 'Optical-Tweezer Neutral Atom / Ion Trap', energy: '~µeV – meV (Lasers)', desc: 'Individual rubidium or ytterbium atoms suspended in vacuum by focused laser traps and RF electrodes.' },
  { exp: -2, label: '10⁻² m (1 cm)', name: 'Superconducting Transmon QPU Chip', energy: '~20 µeV (5 GHz Microwave)', desc: 'Heavy-hex array of lithographic niobium resonators and Josephson junctions cooled to 15 mK.' },
  { exp: 0, label: '10⁰ m (1 m)', name: 'Golden Dilution Refrigerator Cryostat', energy: '15 mK Bottom Stage', desc: 'Multi-stage golden copper chandelier stepping from 300 K room temperature down to 15 millikelvin.' },
];

// Deterministic fast PRNG for smooth live hit accumulation
function sampleHit(seed) {
  let s = (Math.imul(seed | 0, 1664525) + 1013904223) >>> 0;
  s = (Math.imul(s ^ (s >>> 13), 2246822519)) >>> 0;
  return (s >>> 0) / 4294967296;
}

export function drawPhysicsExperiment3D(stage, expId, params, t) {
  const { pal } = stage.beginFrame({ time: t });
  stage.clearParticles();
  stage.clearMesh();
  const {
    detectorOn = false, analyzerDeg = 60, phaseDeg = 0,
    barrierWidth = 1.2, barrierHeight = 1.6,
    detuning = 0.0, tempK = 0.015, eveOn = false,
  } = params;
  const thermalVis = Math.max(0.08, 1 / (1 + (tempK / 450)));

  if (expId === 'double_slit') {
    stage.floorGrid(-1.8, 7, 1.5, pal);
    stage.box3D([-4.3, 0, 0], 0.9, 0.7, 0.8, 'rgba(37,99,235,0.48)', pal.primary, 'LASER', '#fff');
    const wallFill = pal.dark ? 'rgba(71,85,105,0.72)' : 'rgba(100,116,139,0.55)';
    stage.box3D([-1.2, 0, -2.2], 0.18, 2.6, 1.8, wallFill, pal.axis);
    stage.box3D([-1.2, 0, 0], 0.18, 2.6, 1.1, wallFill, pal.axis);
    stage.box3D([-1.2, 0, 2.2], 0.18, 2.6, 1.8, wallFill, pal.axis);
    if (detectorOn) {
      stage.sphere3D([-1.2, 0, -0.9], 0.22, pal.danger, { glow: true });
      stage.sphere3D([-1.2, 0, 0.9], 0.22, pal.danger, { glow: true });
      stage.label3D([-1.2, 1.68, 0], 'Which-Path Detector ON', pal.danger, { bold: true });
    }
    // Live 3D oscillating EM photon wave packet heading to slits
    const px = -3.7 + ((t * 2.1) % 2.4);
    stage.photonWave3D([px, 0, 0], [1, 0, 0], 1.1, pal.primary, t);

    // Expanding 3D spherical wavefront rings from both slits
    for (let k = 0; k < 6; k++) {
      const ph = ((t * 0.58 + k / 6) % 1);
      const rad = 0.25 + ph * 4.8;
      const op = (1 - ph) * (detectorOn ? 0.24 : 0.75 * thermalVis);
      stage.ring3D([-1.1, 0, -0.9], rad, 'y', `rgba(34,211,238,${op.toFixed(2)})`, 1.7, detectorOn ? [5, 8] : null);
      stage.ring3D([-1.1, 0, 0.9], rad, 'y', `rgba(168,85,247,${op.toFixed(2)})`, 1.7, detectorOn ? [5, 8] : null);
    }

    // Detector screen + theoretical intensity profile + LIVE ACCUMULATING PHOTON HIT DOTS!
    stage.box3D([3.85, 0, 0], 0.16, 2.8, 5.4, pal.dark ? 'rgba(10,18,34,0.86)' : 'rgba(226,232,240,0.92)', pal.primary);
    for (let zi = -2.4; zi <= 2.4; zi += 0.16) {
      const u = zi / 0.95;
      const I = detectorOn
        ? 0.72 * (Math.exp(-2.1 * (u + 0.95) ** 2) + Math.exp(-2.1 * (u - 0.95) ** 2))
        : Math.exp(-0.24 * u * u) * (0.5 * (1 - thermalVis) + thermalVis * Math.cos(2.7 * u) ** 2);
      stage.line3D([3.72, -1.25, zi], [3.72, -1.25 + I * 2.35, zi], detectorOn ? pal.warning : pal.primary, 2.5);
    }
    const hitCount = Math.min(140, Math.floor(t * 14) + 18);
    for (let h = 0; h < hitCount; h++) {
      const r1 = sampleHit(h * 17 + (detectorOn ? 99 : 3));
      const r2 = sampleHit(h * 31 + 7);
      const r3 = sampleHit(h * 53 + 11);
      const zi = (r1 * 2 - 1) * 2.35;
      const u = zi / 0.95;
      const prob = detectorOn
        ? 0.72 * (Math.exp(-2.1 * (u + 0.95) ** 2) + Math.exp(-2.1 * (u - 0.95) ** 2))
        : Math.exp(-0.24 * u * u) * (0.5 * (1 - thermalVis) + thermalVis * Math.cos(2.7 * u) ** 2);
      if (r2 > prob + 0.04) continue;
      const yi = (r3 * 2 - 1) * 1.1;
      stage.sphere3D([3.70, yi, zi], 0.055, detectorOn ? pal.warning : '#facc15', { glow: h > hitCount - 6 });
    }
    stage.label3D([3.85, 1.78, 0], detectorOn ? `Classical 2-Band Clumps (${hitCount} hits)` : `Quantum Interference Fringes (${hitCount} hits · Vis ${(thermalVis * 100).toFixed(0)}%)`, pal.text, { bold: true });
    return { metric: detectorOn ? `Collapsed (${hitCount} photons accumulated in 2 bands)` : `Fringe Visibility = ${(thermalVis * 100).toFixed(1)}% · ${hitCount} single-photon hits` };
  }

  if (expId === 'stern_gerlach') {
    stage.floorGrid(-1.8, 7, 1.5, pal);
    stage.box3D([-4.0, 0, 0], 1.1, 0.9, 1.0, 'rgba(217,119,6,0.48)', pal.warning, 'Ag OVEN', '#fff');
    stage.box3D([-1.2, 0.95, 0], 1.8, 0.65, 1.3, 'rgba(220,38,38,0.52)', pal.danger, 'N (Sharp)', '#fff');
    stage.box3D([-1.2, -0.95, 0], 1.8, 0.65, 1.3, 'rgba(37,99,235,0.52)', pal.primary, 'S (Flat)', '#fff');
    const rad = (analyzerDeg * Math.PI) / 180;
    const pUp = Math.cos(rad / 2) ** 2;
    const pDn = 1 - pUp;
    stage.box3D([3.6, 0, 0], 0.2, 3.1, 2.2, pal.dark ? 'rgba(12,20,38,0.85)' : 'rgba(226,232,240,0.9)', pal.axis);
    stage.line3D([-3.4, 0, 0], [-1.2, 0, 0], pal.warning, 2.5, [6, 5]);
    stage.line3D([-1.2, 0, 0], [3.5, 1.15, 0], pal.success, 2.6, [6, 5]);
    stage.line3D([-1.2, 0, 0], [3.5, -1.15, 0], pal.purple, 2.6, [6, 5]);

    for (let k = 0; k < 4; k++) {
      const f = (t * 0.85 + k / 4) % 1;
      stage.sphere3D([-3.4 + f * 2.2, 0, 0], 0.11, pal.warning, { glow: true });
      if (pUp > 0.01) {
        const px = -1.2 + f * 4.7, py = f * 1.15;
        stage.sphere3D([px, py, 0], 0.11, pal.success, { glow: true });
        stage.line3D([px, py - 0.18, 0], [px, py + 0.22, 0], pal.success, 2.0); // Spin-Up arrow
      }
      if (pDn > 0.01) {
        const px = -1.2 + f * 4.7, py = -f * 1.15;
        stage.sphere3D([px, py, 0], 0.11, pal.purple, { glow: true });
        stage.line3D([px, py + 0.18, 0], [px, py - 0.22, 0], pal.purple, 2.0); // Spin-Down arrow
      }
    }
    // Accumulating hit cluster spots on screen
    const totalHits = Math.min(120, Math.floor(t * 16) + 20);
    let upCount = 0, dnCount = 0;
    for (let h = 0; h < totalHits; h++) {
      const isUp = sampleHit(h * 19 + analyzerDeg) < pUp;
      const dz = (sampleHit(h * 41 + 3) * 2 - 1) * 0.42;
      const dy = (sampleHit(h * 67 + 5) * 2 - 1) * 0.16;
      if (isUp) { upCount++; stage.sphere3D([3.46, 1.15 + dy, dz], 0.055, pal.success); }
      else { dnCount++; stage.sphere3D([3.46, -1.15 + dy, dz], 0.055, pal.purple); }
    }
    stage.label3D([3.6, 1.72, 0], `|0⟩ Spin Up (+ℏ/2): ${(pUp * 100).toFixed(0)}% (${upCount} hits)`, pal.success, { bold: true });
    stage.label3D([3.6, -1.72, 0], `|1⟩ Spin Down (−ℏ/2): ${(pDn * 100).toFixed(0)}% (${dnCount} hits)`, pal.purple, { bold: true });
    return { metric: `Analyzer θ=${analyzerDeg}° → P(↑)=${(pUp * 100).toFixed(1)}% (${upCount}) / P(↓)=${(pDn * 100).toFixed(1)}% (${dnCount})` };
  }

  if (expId === 'mach_zehnder') {
    stage.floorGrid(-1.6, 7, 1.5, pal);
    const phi = (phaseDeg * Math.PI) / 180;
    const pD1 = detectorOn ? 0.25 : Math.cos(phi / 2) ** 2;
    const pD2 = detectorOn ? 0.25 : Math.sin(phi / 2) ** 2;
    stage.box3D([-4.2, 0, -1.6], 0.85, 0.55, 0.65, 'rgba(37,99,235,0.52)', pal.primary, 'PHOTON', '#fff');
    stage.box3D([-1.8, 0, -1.6], 0.55, 0.85, 0.14, 'rgba(34,211,238,0.48)', pal.primary, 'BS1', pal.text);
    stage.box3D([-1.8, 0, 1.6], 0.65, 0.85, 0.12, 'rgba(148,163,184,0.68)', pal.axis, 'M1', pal.text);
    stage.box3D([1.8, 0, -1.6], 0.65, 0.85, 0.12, 'rgba(148,163,184,0.68)', pal.axis, 'M2', pal.text);
    stage.box3D([1.8, 0, 1.6], 0.55, 0.85, 0.14, 'rgba(34,211,238,0.48)', pal.primary, 'BS2', pal.text);
    stage.box3D([0, 0, 1.6], 0.55, 0.65, 0.55, 'rgba(124,58,237,0.55)', pal.purple, `φ=${phaseDeg}°`, '#fff');
    if (detectorOn) {
      stage.sphere3D([0, 0, -1.6], 0.36 + 0.04 * Math.sin(t * 10), pal.danger, { glow: true });
      stage.label3D([0, 0.72, -1.6], 'ELITZUR-VAIDMAN BOMB (50% Absorbed)', pal.danger, { bold: true });
    }
    stage.line3D([-3.8, 0, -1.6], [-1.8, 0, -1.6], pal.primary, 2.6);
    stage.line3D([-1.8, 0, -1.6], [-1.8, 0, 1.6], pal.primary, 2.4);
    stage.line3D([-1.8, 0, 1.6], [1.8, 0, 1.6], pal.purple, 2.4);
    stage.line3D([-1.8, 0, -1.6], [detectorOn ? 0 : 1.8, 0, -1.6], pal.teal, 2.4);
    if (!detectorOn) stage.line3D([1.8, 0, -1.6], [1.8, 0, 1.6], pal.teal, 2.4);
    stage.line3D([1.8, 0, 1.6], [4.0, 0, 1.6], pal.success, 1.6 + pD1 * 3.2);
    stage.line3D([1.8, 0, 1.6], [1.8, 0, 3.6], pal.danger, 1.6 + pD2 * 3.2);
    stage.box3D([4.2, 0, 1.6], 0.76, 0.76, 0.76, 'rgba(22,163,74,0.55)', pal.success, `D1 ${(pD1 * 100).toFixed(0)}%`, '#fff');
    stage.box3D([1.8, 0, 3.8], 0.76, 0.76, 0.76, 'rgba(220,38,38,0.5)', pal.danger, `D2 ${(pD2 * 100).toFixed(0)}%`, '#fff');

    // Real oscillating 3D EM photon wave packets flying through both arms!
    const f = (t * 0.65) % 1;
    stage.photonWave3D([-1.6 + f * 3.2, 0, 1.6], [1, 0, 0], 1.1, pal.purple, t);
    if (!detectorOn) stage.photonWave3D([1.8, 0, -1.4 + f * 2.8], [0, 0, 1], 1.1, pal.teal, t);
    return { metric: detectorOn ? 'Bomb Present! D1=25%, D2=25% (Interaction-Free!), 50% Explodes' : `Phase φ=${phaseDeg}° → D1=${(pD1 * 100).toFixed(1)}% / D2=${(pD2 * 100).toFixed(1)}%` };
  }

  if (expId === 'tunneling') {
    stage.floorGrid(-1.6, 7, 1.5, pal);
    const kappa = 0.45 + barrierHeight * 0.55;
    const T = Math.exp(-2 * kappa * barrierWidth);
    const tAmp = Math.sqrt(T);
    stage.box3D([0, barrierHeight * 0.55 - 0.8, 0], barrierWidth, barrierHeight * 1.15, 3.2, 'rgba(217,119,6,0.34)', pal.warning, `V₀ = ${barrierHeight.toFixed(1)} eV`, pal.text);
    // Dense 3D shaded wave surface mesh (7 longitudinal ribbons + transverse cross-wires)
    const zSlices = [-1.35, -0.9, -0.45, 0, 0.45, 0.9, 1.35];
    for (const z of zSlices) {
      const zEnv = Math.exp(-0.28 * z * z);
      const ptsL = [], ptsM = [], ptsR = [];
      for (let x = -4.6; x <= 4.6; x += 0.18) {
        let amp;
        if (x < -barrierWidth / 2) {
          amp = (0.95 * Math.sin(2.5 * x - t * 4.8) + 0.38 * (1 - tAmp) * Math.sin(-2.5 * x - t * 4.8)) * zEnv;
          ptsL.push([x, amp * 0.88, z]);
        } else if (x <= barrierWidth / 2) {
          const decay = Math.exp(-kappa * (x + barrierWidth / 2));
          amp = 0.95 * decay * Math.sin(-2.5 * (barrierWidth / 2) - t * 4.8) * zEnv;
          ptsM.push([x, amp * 0.88, z]);
        } else {
          amp = 0.95 * tAmp * Math.sin(2.5 * x - t * 4.8) * zEnv;
          ptsR.push([x, amp * 0.88, z]);
        }
      }
      stage.curve3D(ptsL, pal.primary, z === 0 ? 3.2 : 1.5);
      stage.curve3D(ptsM, pal.purple, z === 0 ? 3.0 : 1.5, [4, 3]);
      stage.curve3D(ptsR, pal.success, z === 0 ? 3.2 : 1.5);
    }
    stage.label3D([2.8, 1.6, 0], `Transmitted T = ${(T * 100).toFixed(1)}%`, pal.success, { bold: true });
    stage.label3D([-2.8, 1.6, 0], `Reflected R = ${((1 - T) * 100).toFixed(1)}%`, pal.primary, { bold: true });
    return { metric: `Barrier L=${barrierWidth.toFixed(1)} Å, V₀=${barrierHeight.toFixed(1)} eV → Tunneling T = ${(T * 100).toFixed(2)}%` };
  }

  if (expId === 'rabi_bloch') {
    const R = 2.45;
    stage.axes3D(3.0, pal);
    stage.sphere3D([0, 0, 0], R, pal.dark ? 'rgba(56,189,248,0.18)' : 'rgba(3,105,161,0.12)', { translucent: true, stroke: pal.primary, lineWidth: 1.5 });
    stage.ring3D([0, 0, 0], R, 'y', pal.teal, 1.4);
    stage.ring3D([0, 0, 0], R, 'x', pal.axis, 0.9, [4, 4]);
    const omEff = Math.sqrt(1 + detuning * detuning);
    const gamma = Math.max(0.01, (tempK / 220) * 0.35);
    const trail = [];
    let tip = [0, R, 0];
    const maxTau = (t * 1.5) % 14;
    for (let i = 0; i <= 160; i++) {
      const tau = (i / 160) * maxTau;
      const damp = Math.exp(-gamma * tau);
      const ang = omEff * tau;
      const theta = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (1 / (1 + detuning * detuning)) * Math.sin(ang / 2) ** 2)));
      const phi = detuning * tau * 1.8;
      const pt = [
        R * damp * Math.sin(theta) * Math.sin(phi),
        R * (damp * Math.cos(theta) + (1 - damp) * 0.2),
        R * damp * Math.sin(theta) * Math.cos(phi),
      ];
      trail.push(pt);
      tip = pt;
    }
    stage.curve3D(trail, pal.purple, 2.4);
    stage.line3D([0, 0, 0], tip, pal.danger, 3.4);
    stage.sphere3D(tip, 0.15, pal.danger, { glow: true });
    // Incoming microwave drive pulse on the left
    stage.photonWave3D([-3.4, 0, 0], [1, 0, 0], 1.4, pal.warning, t, '5 GHz Drive');
    const p1 = Math.max(0, Math.min(1, (1 - tip[1] / R) / 2));
    stage.label3D([0, R + 0.38, 0], `|0⟩ · P(|1⟩) = ${(p1 * 100).toFixed(1)}% · Purity = ${(0.5 * (1 + (Math.hypot(...tip) / R) ** 2)).toFixed(2)}`, pal.text, { bold: true });
    return { metric: `Rabi Detuning Δ/Ω=${detuning.toFixed(2)}, T=${tempK.toFixed(2)} K → P(|1⟩)=${(p1 * 100).toFixed(1)}%` };
  }

  if (expId === 'chsh_bell') {
    stage.floorGrid(-1.6, 7, 1.5, pal);
    stage.sphere3D([0, 0, 0], 0.38, pal.pink, { glow: true });
    stage.label3D([0, 0.78, 0], 'Bell Pair Source |Φ+⟩', pal.pink, { bold: true });
    stage.box3D([-3.8, 0, 0], 0.8, 1.45, 1.25, 'rgba(37,99,235,0.45)', pal.primary, 'Alice (a=0°)', '#fff');
    stage.box3D([3.8, 0, 0], 0.8, 1.45, 1.25, 'rgba(13,148,136,0.45)', pal.teal, `Bob (b=${analyzerDeg}°)`, '#fff');
    stage.line3D([0, 0, 0], [-3.4, 0, 0], pal.primary, 2.2, [6, 5]);
    stage.line3D([0, 0, 0], [3.4, 0, 0], pal.teal, 2.2, [6, 5]);
    const f = (t * 0.85) % 1;
    stage.photonWave3D([-f * 3.4, 0, 0], [-1, 0, 0], 1.1, pal.primary, t);
    stage.photonWave3D([f * 3.4, 0, 0], [1, 0, 0], 1.1, pal.teal, t);
    stage.lightning3D([-f * 3.4, 0.25, 0], [f * 3.4, 0.25, 0], pal.pink, t, 0.26, 14);
    const bRad = (analyzerDeg * Math.PI) / 180;
    const S = Math.abs(Math.cos(bRad) - Math.cos(3 * bRad) + Math.cos(bRad) + Math.cos(bRad)) * thermalVis;
    stage.box3D([0, 1.52, 0], 2.7, 0.36, 0.34, S > 2 ? 'rgba(22,163,74,0.72)' : 'rgba(100,116,139,0.58)', S > 2 ? pal.success : pal.axis, `S = ${S.toFixed(3)} ${S > 2 ? '> 2.0 (BELL VIOLATED!)' : '≤ 2.0 (Classical)'}`, '#fff');
    return { metric: `Angle θ=${analyzerDeg}° → CHSH S = ${S.toFixed(3)} (Classical ≤ 2.000 · Quantum Max = 2.828)` };
  }

  // BB84 QKD 3D with live polarized EM photon wave packets & scrolling sifted key
  stage.floorGrid(-1.6, 7, 1.5, pal);
  stage.box3D([-4.2, 0, 0], 0.95, 1.15, 1.05, 'rgba(37,99,235,0.48)', pal.primary, 'ALICE (+ / ×)', '#fff');
  stage.box3D([4.2, 0, 0], 0.95, 1.15, 1.05, 'rgba(22,163,74,0.48)', pal.success, 'BOB (+ / ×)', '#fff');
  stage.line3D([-3.7, 0, 0], [3.7, 0, 0], pal.axis, 2.2);
  if (eveOn) {
    stage.box3D([0, 0.2, 0], 0.92, 1.28, 0.95, 'rgba(220,38,38,0.62)', pal.danger, 'EVE (SPY!)', '#fff');
  }
  for (let k = 0; k < 5; k++) {
    const f = (t * 0.55 + k * 0.2) % 1;
    const x = -3.6 + f * 7.2;
    const diag = k % 2 === 1;
    const col = eveOn && x > 0 ? pal.danger : diag ? pal.purple : pal.primary;
    stage.photonWave3D([x, 0, 0], [1, 0, 0], 0.9, col, t + k);
    const a = diag ? Math.PI / 4 : 0;
    stage.line3D([x, -0.4 * Math.cos(a), -0.4 * Math.sin(a)], [x, 0.4 * Math.cos(a), 0.4 * Math.sin(a)], col, 2.8);
  }
  const qber = (eveOn ? 25.0 : 0.0) + (1 - thermalVis) * 18.0;
  const tickStep = Math.floor(t * 2);
  const keyBits = Array.from({ length: 12 }, (_, i) => (sampleHit(tickStep + i * 7) > 0.5 ? '1' : '0')).join('');
  stage.label3D([0, 1.78, 0], `QBER = ${qber.toFixed(1)}% · Key: ${keyBits} · ${qber > 11 ? 'EAVESDROPPER DETECTED — ABORT!' : 'Channel Secure (< 11%)'}`, qber > 11 ? pal.danger : pal.success, { bold: true });
  return { metric: `BB84 QBER = ${qber.toFixed(1)}% · Live Key: ${keyBits} (${eveOn ? 'Eve active — 25% disturbance' : 'Secure channel'})` };
}

let _blochGlassCache = null;
let _blochGlassDark = null;

/**
 * Draw Publication-Grade 9-Spin Lindblad Hardware Calibration 3D Stage:
 *   - Lit WebGL2 Fresnel Glass Bloch Sphere + latitude/longitude meridians + quantum pole pills
 *   - Luminous 3D Equatorial Dephasing Fan Sector sweeping across all 9 spins (visibly opens,
 *     flashes gold at the pi-pulse flip, and refocuses back into a single coherent beam!)
 *   - Bold 3D Ensemble-Mean Magnetization Vector M(t) + XY Equatorial Coherence Shadow
 *   - Integrated 3D Cryo-Waveguide & Microwave Coax Launcher firing live RF/DRAG pulses!
 */
export function drawCalibration3D(stage, calData, frameIdx, t) {
  const dark = stage.isDarkTheme();
  if (!_blochGlassCache || _blochGlassDark !== dark) {
    _blochGlassCache = buildBlochGlassMesh(2.2, dark);
    _blochGlassDark = dark;
  }
  const idx = Math.max(0, Math.min(calData.frames.length - 1, frameIdx));
  const fr = calData.frames[idx];
  const pulseGlow = fr.pulseGlow || 0;
  const nearPi = calData.seq === 'hahn_echo' && Math.abs(idx - (calData.midStep || 80)) <= 7;

  stage.clearParticles();
  stage.setMesh(_blochGlassCache.data, _blochGlassCache.count);
  const { pal } = stage.beginFrame({ time: t, fresnel: 0.92, meshSwirl: 0, pulse: pulseGlow * 0.45 });

  const R = 2.2;
  stage.floorGrid(-2.65, 5, 1.1, pal);

  // Subtle latitude/longitude Bloch meridians & illuminated equator
  stage.ring3D([0, 0, 0], R, 'y', dark ? 'rgba(45,212,191,0.55)' : 'rgba(4,134,125,0.45)', 1.7);
  stage.ring3D([0, 0, 0], R, 'z', pal.axis, 1.0, [4, 4]);
  stage.ring3D([0, 0, 0], R, 'x', pal.axis, 1.0, [4, 4]);
  stage.ring3D([0, R * 0.55, 0], R * Math.sqrt(1 - 0.55 * 0.55), 'y', pal.grid, 0.9, [3, 4]);
  stage.ring3D([0, -R * 0.55, 0], R * Math.sqrt(1 - 0.55 * 0.55), 'y', pal.grid, 0.9, [3, 4]);

  // Principal axes + crisp quantum state pole pills
  stage.line3D([-R - 0.35, 0, 0], [R + 0.35, 0, 0], pal.axis, 1.1, [4, 4]);
  stage.line3D([0, -R - 0.35, 0], [0, R + 0.35, 0], pal.axis, 1.1, [4, 4]);
  stage.line3D([0, 0, -R - 0.35], [0, 0, R + 0.35], pal.axis, 1.1, [4, 4]);
  const pillBg = dark ? 'rgba(8,18,34,0.78)' : 'rgba(255,255,255,0.85)';
  stage.label3D([0, R + 0.32, 0], '|0⟩ +Z', pal.primary, { bold: true, size: 10.5, pill: pillBg });
  stage.label3D([0, -R - 0.32, 0], '|1⟩ −Z', pal.pink, { bold: true, size: 10.5, pill: pillBg });
  stage.label3D([R + 0.42, 0, 0], '|+⟩ X', pal.teal, { bold: true, size: 10, pill: pillBg });
  stage.label3D([0, 0, R + 0.42], '|+i⟩ Y', pal.purple, { bold: true, size: 10, pill: pillBg });

  // Equatorial Transverse Coherence Radius Circle (shrinks as spins dephase, snaps back at Echo!)
  const cohR = Math.max(0.06, fr.coherence * R);
  stage.ring3D([0, 0, 0], cohR, 'y', dark ? 'rgba(244,63,94,0.45)' : 'rgba(200,45,76,0.38)', 1.5, [3, 3]);

  // Luminous 3D Spin-Fan Sector connecting all 9 spins (visually reveals fanning & Hahn refocus!)
  if (calData.seq === 'hahn_echo' || calData.seq === 'ramsey') {
    const fanFill = nearPi
      ? 'rgba(250,204,21,0.34)'
      : (fr.piPulseFired ? 'rgba(56,189,248,0.22)' : 'rgba(168,85,247,0.20)');
    for (let si = 0; si < fr.spins.length - 1; si++) {
      const a = fr.spins[si], b = fr.spins[si + 1];
      stage.polygon3D(
        [[0, 0, 0], [a[0] * R, a[2] * R, a[1] * R], [b[0] * R, b[2] * R, b[1] * R]],
        fanFill,
      );
    }
  }

  // Golden X-Axis pi-Pulse Flip Flash Ring when Hahn Echo pi-pulse executes!
  const goldCol = dark ? '#facc15' : '#b45309';
  if (nearPi) {
    const radPulse = R * (1.06 + 0.08 * Math.sin(t * 18));
    stage.ring3D([0, 0, 0], radPulse, 'x', goldCol, 3.4);
    stage.label3D([1.85, -R + 0.35, 0.85], '⚡ π-PULSE 180° X-FLIP', '#facc15', { bold: true, size: 10.5, pill: 'rgba(15,23,42,0.88)' });
  }

  // Historical trajectory trail of the Ensemble-Average Bloch Vector M(tau)
  if (idx > 1) {
    const trail = [];
    for (let i = 0; i <= idx; i += 2) {
      const a = calData.frames[i].avg;
      trail.push([a[0] * R, a[2] * R, a[1] * R]);
    }
    stage.curve3D(trail, dark ? 'rgba(168,85,247,0.82)' : 'rgba(120,73,184,0.75)', 2.4);
  }

  // Draw all 9 frequency-disordered spin vectors with rainbow phase coding
  fr.spins.forEach((sp, si) => {
    const tip = [sp[0] * R, sp[2] * R, sp[1] * R];
    const hue = Math.round((si / fr.spins.length) * 210 + 175) % 360;
    const col = `hsl(${hue}, 82%, ${dark ? '64%' : '44%'})`;
    stage.line3D([0, 0, 0], tip, col, 1.5);
    stage.sphere3D(tip, 0.075, col, { glow: si === 4 });
  });

  // XY Equatorial Projection Shadow of M(t) + Bold 3D Arrow for Ensemble-Average Magnetization M(t)
  const avgTip = [fr.avg[0] * R, fr.avg[2] * R, fr.avg[1] * R];
  const avgEq = [fr.avg[0] * R, 0, fr.avg[1] * R];
  stage.line3D(avgTip, avgEq, dark ? 'rgba(244,63,94,0.45)' : 'rgba(200,45,76,0.40)', 1.3, [3, 3]);
  stage.line3D([0, 0, 0], avgEq, dark ? 'rgba(244,63,94,0.55)' : 'rgba(200,45,76,0.50)', 2.0, [4, 3]);
  stage.arrow3D([0, 0, 0], avgTip, pal.danger, 3.8, 13);
  stage.sphere3D(avgTip, 0.13, pal.danger, { glow: true });

  // Integrated 3D Cryo-Waveguide & Microwave Coax Launcher (fires live RF/DRAG packets into the qubit!)
  const wgY = -2.35;
  const activeCol = pulseGlow > 0.15 ? goldCol : pal.primary;
  stage.box3D([-3.15, wgY, 0], 1.0, 0.44, 0.62, dark ? 'rgba(15,28,50,0.88)' : 'rgba(218,234,248,0.92)', activeCol, 'RF AWG', activeCol);
  stage.line3D([-2.65, wgY, 0], [-1.35, -1.65, 0], pulseGlow > 0.15 ? goldCol : pal.axis, pulseGlow > 0.15 ? 2.6 : 1.4, [5, 4]);
  if (pulseGlow > 0.08) {
    stage.photonWave3D([-2.58, wgY + 0.14, 0], [0.88, 0.48, 0], 1.75, nearPi ? goldCol : pal.primary, t * 2.2, calData.pulseShape === 'drag' ? 'DRAG I/Q' : 'MW RF');
  }

  const seqTitle = calData.seq === 'hahn_echo'
    ? (fr.piPulseFired ? 'Hahn Echo: Refocusing!' : 'Hahn Echo: Free Dephasing')
    : calData.seq === 'ramsey' ? 'Ramsey T2* FID'
      : calData.seq === 't1_decay' ? 'T1 Energy Relaxation'
        : `Rabi (${(calData.pulseShape || 'drag').toUpperCase()}) · |2⟩ Leak=${calData.leakagePct}%`;
  stage.label3D([0, R + 0.72, 0], `${seqTitle} · τ=${fr.t.toFixed(1)}µs · r⊥=${(fr.coherence * 100).toFixed(0)}%`, pal.text, { bold: true, size: 11 });
  return { metric: `${seqTitle} | τ=${fr.t.toFixed(1)}µs | Signal=${(fr.signal * 100).toFixed(1)}% | Coh=${(fr.coherence * 100).toFixed(1)}%` };
}

/**
 * Draw Publication-Grade Real-Time 1D Split-Step Fourier Method (SSFM) TDSE in 3D:
 *   - viewMode === 'solid': Lit WebGL2 3D Solid Extruded Crystal Barrier V(x) + Glossy Phase-Colored
 *     3D Probability Ribbon |psi(x,t)|^2 + Translucent Mean Energy Plane E=<H> + Smooth Phase-Colored
 *     3D Complex Helix on dedicated foreground rail + Probability Current J(x) Flux Arrows + R/T Detector Pads!
 *   - viewMode === 'spacetime': Lit WebGL2 3D Space-Time Quantum Carpet / Waterfall Surface |psi(x,t)|^2!
 */
export function drawTDSE3D(stage, solver, t, viewMode = 'solid') {
  const dark = stage.isDarkTheme();
  const obs = solver.observables();
  stage.clearParticles();

  if (viewMode === 'spacetime') {
    const stMesh = buildTDSESpacetimeMesh(solver, dark);
    stage.setMesh(stMesh.data, stMesh.count);
    const { pal } = stage.beginFrame({ time: t, fresnel: 0.35, meshSwirl: 0 });
    stage.floorGrid(-1.25, 5, 1.1, pal);
    stage.line3D([-4.0, -1.25, -2.4], [4.0, -1.25, -2.4], pal.primary, 1.6);
    stage.line3D([0, -1.25, -2.4], [0, -1.25, 2.4], pal.warning, 2.0, [5, 4]);
    stage.label3D([4.25, -1.2, -2.4], 'Position x', pal.primary, { bold: true, size: 10.5 });
    stage.label3D([0.2, -1.2, 2.75], 'Time t →', pal.teal, { bold: true, size: 10.5 });
    stage.label3D([0, 2.25, 0], `3D Spacetime Carpet |ψ(x,t)|² · T=${(obs.transmission * 100).toFixed(1)}% · R=${(obs.reflection * 100).toFixed(1)}%`, pal.text, { bold: true, size: 11 });
    return { obs, metric: `t=${solver.time.toFixed(2)} | E=${obs.energyMean} | Norm=${obs.norm} | Δx·Δp=${obs.heisenberg} | T=${(obs.transmission * 100).toFixed(1)}% / R=${(obs.reflection * 100).toFixed(1)}%` };
  }

  // Default: Lit WebGL2 3D Solid Crystal Barrier + Phase-Colored Wavepacket Ribbon + Mean Energy Plane
  const tdseMesh = buildTDSEBarrierAndRibbonMesh(solver, obs.energyMean, dark);
  stage.setMesh(tdseMesh.data, tdseMesh.count);
  const { pal } = stage.beginFrame({ time: t, fresnel: 0.42, meshSwirl: 0 });
  stage.floorGrid(-1.35, 6, 1.2, pal);

  const N = solver.N;
  const xScale = 4.4 / (solver.L / 2);
  const yBase = -1.35;
  const vScale = 0.30;
  const pScale = 3.6;

  // Crisp glowing top edge of the Probability Ribbon |psi(x,t)|^2 + Mean Energy E=<H> dashed indicator
  const probTop = [];
  for (let i = 6; i < N - 6; i++) {
    const x = solver.x[i] * xScale;
    const p = solver.re[i] * solver.re[i] + solver.im[i] * solver.im[i];
    probTop.push([x, yBase + Math.min(2.65, p * pScale), 0]);
  }
  stage.curve3D(probTop, dark ? '#f8fafc' : '#0f172a', 1.8);

  const yE = yBase + Math.min(2.45, Math.max(0.15, obs.energyMean * vScale));
  stage.line3D([-4.0, yE, 1.05], [4.0, yE, 1.05], pal.primary, 1.5, [6, 4]);
  stage.label3D([3.95, yE + 0.22, 1.05], `E = ${obs.energyMean}`, pal.primary, { bold: true, size: 10, pill: dark ? 'rgba(8,18,34,0.82)' : 'rgba(255,255,255,0.88)' });

  // Smooth Phase-Colored 3D Complex Wave Helix [x, Re(psi), Im(psi)] on dedicated foreground rail z = +2.05
  // (completely clear of the crystal barrier so zero visual clutter!)
  const hz = 2.05;
  const hy = -0.32;
  stage.line3D([-3.9, hy, hz], [3.9, hy, hz], pal.axis, 1.0, [4, 4]);
  for (let i = 7; i < N - 7; i++) {
    const pA = solver.re[i] * solver.re[i] + solver.im[i] * solver.im[i];
    const pB = solver.re[i + 1] * solver.re[i + 1] + solver.im[i + 1] * solver.im[i + 1];
    if (pA < 0.002 && pB < 0.002) continue;
    const x0 = solver.x[i] * xScale, x1 = solver.x[i + 1] * xScale;
    const a = [x0, hy + solver.re[i] * 0.95, hz + solver.im[i] * 0.95];
    const b = [x1, hy + solver.re[i + 1] * 0.95, hz + solver.im[i + 1] * 0.95];
    const rgb = phaseToRgb01(Math.atan2(solver.im[i], solver.re[i]), dark);
    const col = `rgb(${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)})`;
    stage.line3D(a, b, col, 2.3);
    if (i % 4 === 0 && pA > 0.03) {
      stage.line3D([x0, hy, hz], a, `rgba(${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)},0.45)`, 1.1);
    }
  }
  stage.label3D([0, hy - 0.85, hz], 'Complex Phase Helix ψ(x) = Re + i·Im', pal.muted, { size: 9.8 });

  // Live Probability Current J(x) Flux Arrows along the floor rail
  const J = solver.probabilityCurrent();
  for (let i = 14; i < N - 14; i += 10) {
    const jv = J[i];
    if (Math.abs(jv) < 0.08) continue;
    const x = solver.x[i] * xScale;
    const dir = Math.sign(jv) * Math.min(0.62, 0.22 + Math.abs(jv) * 0.28);
    stage.arrow3D([x, yBase + 0.06, -1.25], [x + dir, yBase + 0.06, -1.25], jv > 0 ? pal.teal : pal.danger, 2.2, 8);
  }

  // Reflected (R%) & Transmitted (T%) Detector End-Pads (framed cleanly inside viewport!)
  const pillBg = dark ? 'rgba(8,18,34,0.84)' : 'rgba(255,255,255,0.92)';
  stage.box3D([-3.15, yBase + 0.14, 0], 0.30, 0.26, 1.3, dark ? 'rgba(225,29,72,0.32)' : 'rgba(200,45,76,0.22)', pal.danger);
  stage.box3D([3.15, yBase + 0.14, 0], 0.30, 0.26, 1.3, dark ? 'rgba(20,184,166,0.32)' : 'rgba(4,134,125,0.22)', pal.teal);
  stage.label3D([-3.15, yBase + 0.65, 0], `R = ${(obs.reflection * 100).toFixed(1)}%`, pal.danger, { bold: true, size: 10.5, pill: pillBg });
  stage.label3D([3.15, yBase + 0.65, 0], `T = ${(obs.transmission * 100).toFixed(1)}%`, pal.teal, { bold: true, size: 10.5, pill: pillBg });

  stage.label3D([0, 2.25, 0], `SSFM TDSE · E=${obs.energyMean} · Norm=${obs.norm} · Δx·Δp=${obs.heisenberg}`, pal.text, { bold: true, size: 11 });
  return { obs, metric: `t=${solver.time.toFixed(2)} | E=${obs.energyMean} | Norm=${obs.norm} | Δx·Δp=${obs.heisenberg} | T=${(obs.transmission * 100).toFixed(1)}% / R=${(obs.reflection * 100).toFixed(1)}%` };
}

/**
 * Draw True WebGL2 3D Wigner Quasi-Probability Relief Surface W(x, p).
 */
export function drawWigner3D(stage, wignerData, stateName, t) {
  const { pal } = stage.beginFrame({ time: t, fresnel: 0.45, meshSwirl: 0.12 });
  stage.clearParticles();
  stage.floorGrid(-1.6, 5, 1.2, pal);
  stage.axes3D(3.3, pal);
  stage.label3D([3.4, -0.1, 0], 'Quadrature x', pal.primary, { bold: true, size: 10.5 });
  stage.label3D([0, -0.1, 3.4], 'Momentum p', pal.teal, { bold: true, size: 10.5 });
  stage.label3D([0, 2.55, 0], `W(x,p) · Negativity N_W = ${wignerData.negativity}${wignerData.negativity > 0.02 ? ' (Crimson = Non-Classical)' : ' (Classical)'}`, wignerData.negativity > 0.02 ? pal.danger : pal.success, { bold: true });
  return { metric: `Wigner Min=${wignerData.minW} / Max=${wignerData.maxW} · Non-Classical Negativity Volume = ${wignerData.negativity}` };
}

/**
 * Draw Mode 5: Continuous Powers-of-10 Scale Dive (10^-35 m Planck Foam -> 10^0 m Cryostat).
 */
export function drawScaleExplorer3D(stage, logExp, t) {
  const { pal } = stage.beginFrame({ time: t });
  stage.clearParticles();
  stage.clearMesh();
  stage.floorGrid(-2.2, 6, 1.2, pal);

  // Reference 3D glowing wireframe scale cube
  const cs = 2.5, h = cs / 2;
  const corners = [
    [-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h],
    [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h],
  ];
  const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  for (const [a, b] of edges) stage.line3D(corners[a], corners[b], pal.axis, 1.1, [4, 4]);
  stage.label3D([h + 0.65, 0, h], `10^(${logExp.toFixed(1)}) m`, pal.primary, { bold: true, size: 12 });

  if (logExp <= -24) {
    // 10^-35 m: Planck Spacetime Quantum Foam (undulating 3D metric grid + virtual particle pairs!)
    for (let ix = -3; ix <= 3; ix++) {
      const pts = [];
      for (let iz = -3; iz <= 3; iz += 0.5) {
        const y = 0.45 * Math.sin(ix * 1.4 + t * 3.2) * Math.cos(iz * 1.4 - t * 2.6);
        pts.push([ix * 0.72, y, iz * 0.72]);
      }
      stage.curve3D(pts, pal.purple, 1.6);
    }
    for (let k = 0; k < 8; k++) {
      const life = (t * 0.9 + k * 0.37) % 1;
      const sep = Math.sin(life * Math.PI) * 0.65;
      const cx = Math.sin(k * 2.1) * 1.6, cy = Math.cos(k * 1.7) * 0.9, cz = Math.cos(k * 2.9) * 1.6;
      stage.sphere3D([cx - sep, cy, cz], 0.11 * Math.sin(life * Math.PI) + 0.03, pal.primary, { glow: true });
      stage.sphere3D([cx + sep, cy, cz], 0.11 * Math.sin(life * Math.PI) + 0.03, pal.pink, { glow: true });
      stage.line3D([cx - sep, cy, cz], [cx + sep, cy, cz], pal.warning, 1.4, [3, 3]);
    }
    stage.label3D([0, 2.08, 0], 'Planck Length 1.6 × 10⁻³⁵ m · Virtual Particle Pairs & Spacetime Foam', pal.text, { bold: true });
  } else if (logExp <= -15.5) {
    // 10^-16 m: Proton interior — 3 orbiting colored Quarks (u, u, d) + crackling Gluon Flux Tubes!
    stage.sphere3D([0, 0, 0], 1.75, 'rgba(220,38,38,0.16)', { translucent: true, stroke: pal.danger, lineWidth: 1.6 });
    const qDefs = [
      { label: 'u (Red)', col: '#ef4444', phase: 0 },
      { label: 'u (Green)', col: '#22c55e', phase: 2.094 },
      { label: 'd (Blue)', col: '#3b82f6', phase: 4.188 },
    ];
    const qPos = qDefs.map((q, idx) => {
      const a = t * 2.4 + q.phase;
      return [Math.cos(a) * 0.92, Math.sin(a * 1.5 + idx) * 0.45, Math.sin(a) * 0.92];
    });
    stage.lightning3D(qPos[0], qPos[1], pal.warning, t, 0.18, 10);
    stage.lightning3D(qPos[1], qPos[2], pal.warning, t + 1, 0.18, 10);
    stage.lightning3D(qPos[2], qPos[0], pal.warning, t + 2, 0.18, 10);
    qDefs.forEach((q, i) => {
      stage.sphere3D(qPos[i], 0.30, q.col, { glow: true });
      stage.label3D([qPos[i][0], qPos[i][1] + 0.45, qPos[i][2]], q.label, q.col, { bold: true });
    });
    stage.label3D([0, 2.15, 0], 'Proton Interior (10⁻¹⁶ m) · 3 Confined Quarks + Gluon Flux Tubes', pal.text, { bold: true });
  } else if (logExp <= -12.5) {
    // 10^-15 m: Atomic Nucleus (Fibonacci protons + neutrons + gluon filaments)
    const nuc = nucleusParticles(11, 23);
    const rot = t * 0.65;
    const pts = nuc.map((p) => {
      const rx = p.pos[0] * Math.cos(rot) - p.pos[2] * Math.sin(rot);
      const rz = p.pos[0] * Math.sin(rot) + p.pos[2] * Math.cos(rot);
      return { pos: [rx * 3.8, p.pos[1] * 3.8, rz * 3.8], isProton: p.isProton };
    });
    for (let i = 0; i < pts.length - 1; i += 2) stage.line3D(pts[i].pos, pts[i + 1].pos, pal.warning, 1.4, [3, 3]);
    pts.sort((a, b) => (stage.project(...b.pos)?.z ?? 0) - (stage.project(...a.pos)?.z ?? 0));
    for (const p of pts) stage.sphere3D(p.pos, 0.34, p.isProton ? pal.danger : pal.primary);
    stage.label3D([0, 2.05, 0], 'Sodium-23 Nucleus (11 Protons · 12 Neutrons · Pion/Gluon Exchange)', pal.text, { bold: true });
  } else if (logExp <= -9.5) {
    stage.sphere3D([0, 0, 0], 0.24, pal.danger, { glow: true });
    for (let s = 1; s <= 3; s++) {
      const rad = s * 0.68;
      stage.ring3D([0, 0, 0], rad, 'y', pal.primary, 1.4);
      stage.ring3D([0, 0, 0], rad, 'x', pal.teal, 1.0, [4, 4]);
      const a = t * (2.6 / s) + s * 2;
      stage.sphere3D([Math.cos(a) * rad, 0, Math.sin(a) * rad], 0.12, pal.primary, { glow: true });
    }
    stage.label3D([0, 2.35, 0], 'Atomic Electron Cloud (~1–2 Å = 10⁻¹⁰ m)', pal.text, { bold: true });
  } else if (logExp <= -7.5) {
    const step = 0.85;
    for (let ix = -1; ix <= 1; ix++) {
      for (let iy = -1; iy <= 1; iy++) {
        for (let iz = -1; iz <= 1; iz++) {
          const vib = 0.03 * Math.sin(t * 5 + ix + iy * 2 + iz * 3);
          const p = [ix * step + vib, iy * step, iz * step];
          if (ix < 1) stage.line3D(p, [(ix + 1) * step, iy * step, iz * step], pal.axis, 1.1);
          if (iy < 1) stage.line3D(p, [ix * step, (iy + 1) * step, iz * step], pal.axis, 1.1);
          if (iz < 1) stage.line3D(p, [ix * step, iy * step, (iz + 1) * step], pal.axis, 1.1);
          const isOrigin = ix === 0 && iy === 0 && iz === 0;
          stage.sphere3D(p, isOrigin ? 0.19 : 0.12, isOrigin ? pal.warning : ((ix + iy + iz) % 2 === 0 ? pal.primary : pal.teal), { glow: isOrigin });
        }
      }
    }
    stage.label3D([0, 2.05, 0], '3D Molecular Crystal Lattice (1 nm = 10⁻⁹ m)', pal.text, { bold: true });
  } else if (logExp <= -3.5) {
    stage.line3D([-2.6, 0.7, 0.7], [2.6, 0.7, 0.7], pal.axis, 2.4);
    stage.line3D([-2.6, -0.7, -0.7], [2.6, -0.7, -0.7], pal.axis, 2.4);
    stage.line3D([-2.6, 0.7, -0.7], [2.6, 0.7, -0.7], pal.axis, 2.4);
    stage.line3D([-2.6, -0.7, 0.7], [2.6, -0.7, 0.7], pal.axis, 2.4);
    for (let i = -3; i <= 3; i++) {
      const y = 0.08 * Math.sin(t * 4.5 + i);
      stage.line3D([i * 0.72, -1.6, 0], [i * 0.72, 1.6, 0], 'rgba(34,211,238,0.30)', 1.2);
      stage.sphere3D([i * 0.72, y, 0], 0.14, pal.primary, { glow: true });
    }
    stage.label3D([0, 2.05, 0], 'Trapped-Ion / Optical Tweezer Qubit Chain (~5 µm spacing)', pal.text, { bold: true });
  } else if (logExp <= -1.0) {
    stage.box3D([0, -0.15, 0], 3.8, 0.24, 3.8, pal.dark ? 'rgba(15,28,50,0.88)' : 'rgba(218,234,248,0.92)', pal.primary);
    for (let ix = -1; ix <= 1; ix++) {
      for (let iz = -1; iz <= 1; iz++) {
        const cx = ix * 1.15, cz = iz * 1.15;
        stage.box3D([cx, 0.05, cz], 0.45, 0.12, 0.45, 'rgba(34,211,238,0.68)', pal.primary);
        if (ix < 1) stage.line3D([cx + 0.22, 0.08, cz], [cx + 0.93, 0.08, cz], pal.warning, 2.2);
        if (iz < 1) stage.line3D([cx, 0.08, cz + 0.22], [cx, 0.08, cz + 0.93], pal.warning, 2.2);
      }
    }
    // Live microwave readout pulse zipping across chip
    const rx = -1.15 + ((t * 1.8) % 2.3);
    stage.sphere3D([rx, 0.14, 0], 0.10, pal.pink, { glow: true });
    stage.label3D([0, 1.85, 0], 'Superconducting Transmon QPU Silicon Die (~1 cm = 10⁻² m)', pal.text, { bold: true });
  } else {
    const stages = [[1.55, 1.45, '300 K Top'], [0.75, 1.25, '50 K'], [-0.05, 1.05, '4 K'], [-0.85, 0.85, '0.8 K'], [-1.55, 0.65, '15 mK QPU']];
    for (let i = 0; i < stages.length; i++) {
      const [y, r, lbl] = stages[i];
      stage.ring3D([0, y, 0], r, 'y', '#d97706', 3.0);
      stage.label3D([r + 0.55, y, 0], lbl, i === 4 ? pal.primary : pal.warning, { bold: i === 4, size: 10.5 });
      if (i < stages.length - 1) {
        const ny = stages[i + 1][0];
        for (const a of [0, 2.1, 4.2]) {
          stage.line3D([Math.cos(a) * r * 0.72, y, Math.sin(a) * r * 0.72], [Math.cos(a) * stages[i + 1][1] * 0.72, ny, Math.sin(a) * stages[i + 1][1] * 0.72], '#d97706', 1.6);
        }
      }
    }
    stage.sphere3D([0, -1.78, 0], 0.24 + 0.03 * Math.sin(t * 6), pal.primary, { glow: true });
    stage.label3D([0, 2.15, 0], 'Dilution Refrigerator Cryostat (~1 m = 10⁰ m · 15 mK Core)', pal.text, { bold: true });
  }
}
