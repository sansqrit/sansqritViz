/**
 * public/app/q3d/experiments_3d.js — 7 Foundational 3D Quantum Physics Experiments +
 * Continuous Powers-of-10 Scale & Nucleus Explorer (10^-15 m to 10^0 m).
 */

import { nucleusParticles } from './atomic_physics.js';

export const PHYSICS_EXPERIMENTS = [
  { id: 'double_slit', name: '1. Double-Slit Complementarity 3D', desc: 'Single photons pass through both slits as 3D spherical waves and interfere on the detector screen—toggle Which-Path Detector or raise Temperature T to watch fringes collapse!' },
  { id: 'stern_gerlach', name: '2. Stern-Gerlach Spin-1/2 Magnet 3D', desc: 'Neutral silver atoms fly through an inhomogeneous N/S magnet and split into two discrete spin bands (+ℏ/2, −ℏ/2). Tilt the sequential analyzer (0°–180°) to verify cos²(θ/2).' },
  { id: 'mach_zehnder', name: '3. Mach-Zehnder Interferometer & Bomb Tester 3D', desc: 'A single photon splits at BS1, picks up phase φ in the upper arm, and recombines at BS2. Toggle the Elitzur-Vaidman blocker to see interaction-free quantum detection!' },
  { id: 'tunneling', name: '4. Quantum Tunneling Barrier 3D', desc: 'A 3D wave packet strikes an energy barrier higher than its kinetic energy, decaying exponentially inside the wall and leaking out the far side with probability T ≈ e^(−2κL).' },
  { id: 'rabi_bloch', name: '5. Rabi & Ramsey Pulse Dynamics 3D (QuTiP Trajectory)', desc: 'Watch the live 3D Bloch state trajectory spiral under resonant microwave driving Ω, detuning Δ, and thermal T1/T2 decoherence.' },
  { id: 'chsh_bell', name: '6. CHSH Bell Nonlocality Test 3D (S = 2√2)', desc: 'Entangled photon pairs travel to separated Alice (angle a) and Bob (angle b) 3D polarizers, violating the classical hidden-variable bound S ≤ 2 up to Tsirelson’s 2.828!' },
  { id: 'bb84_qkd', name: '7. BB84 Quantum Key Distribution (QKD) 3D', desc: 'Alice transmits single polarized photons (+ and × bases) over a 3D optical channel to Bob. Enable Eve the Eavesdropper to watch QBER spike from 0% to 25%!' },
];

export const SCALE_STOPS = [
  { exp: -15, label: '10⁻¹⁵ m (1 fm)', name: 'Atomic Nucleus & Gluon Field', energy: '~10 MeV (Strong Force)', desc: 'Protons and neutrons packed inside ~1 femtometer bound by quark-gluon strong force exchange.' },
  { exp: -10, label: '10⁻¹⁰ m (1 Å)', name: 'Bohr / Schrödinger Atom', energy: '~13.6 eV (Optical / UV)', desc: 'Electron probability cloud (~100,000× wider than the nucleus) governed by the Schrödinger equation.' },
  { exp: -9, label: '10⁻⁹ m (1 nm)', name: 'Molecular Lattice & Covalent Bonds', energy: '~1–5 eV (Chemical Bonds)', desc: 'Atoms sharing valence orbitals into 3D crystal lattices, proteins, and DNA base pairs.' },
  { exp: -6, label: '10⁻⁶ m (1 µm)', name: 'Optical-Tweezer Neutral Atom / Ion Trap', energy: '~µeV – meV (Lasers)', desc: 'Individual rubidium or ytterbium atoms suspended in vacuum by focused laser traps and RF electrodes.' },
  { exp: -2, label: '10⁻² m (1 cm)', name: 'Superconducting Transmon QPU Chip', energy: '~20 µeV (5 GHz Microwave)', desc: 'Heavy-hex array of lithographic niobium resonators and Josephson junctions cooled to 15 mK.' },
  { exp: 0, label: '10⁰ m (1 m)', name: 'Golden Dilution Refrigerator Cryostat', energy: '15 mK Bottom Stage', desc: 'Multi-stage golden copper chandelier stepping from 300 K room temperature down to 15 millikelvin.' },
];

export function drawPhysicsExperiment3D(stage, expId, params, t) {
  const { pal } = stage.beginFrame();
  stage.clearParticles();
  const {
    detectorOn = false, analyzerDeg = 60, phaseDeg = 0,
    barrierWidth = 1.2, barrierHeight = 1.6,
    detuning = 0.0, tempK = 0.015, eveOn = false,
  } = params;
  const thermalVis = Math.max(0.08, 1 / (1 + (tempK / 450)));

  if (expId === 'double_slit') {
    stage.floorGrid(-1.8, 7, 1.5, pal);
    // Source gun
    stage.box3D([-4.2, 0, 0], 0.9, 0.7, 0.8, 'rgba(37,99,235,0.45)', pal.primary, 'SOURCE', pal.text);
    // Slit wall (3 solid pieces leaving 2 gaps at z=-0.9 and z=+0.9)
    const wallFill = pal.dark ? 'rgba(71,85,105,0.72)' : 'rgba(100,116,139,0.55)';
    stage.box3D([-1.2, 0, -2.2], 0.18, 2.6, 1.8, wallFill, pal.axis);
    stage.box3D([-1.2, 0, 0], 0.18, 2.6, 1.1, wallFill, pal.axis);
    stage.box3D([-1.2, 0, 2.2], 0.18, 2.6, 1.8, wallFill, pal.axis);
    if (detectorOn) {
      stage.sphere3D([-1.2, 0, -0.9], 0.2, pal.danger, { glow: true });
      stage.sphere3D([-1.2, 0, 0.9], 0.2, pal.danger, { glow: true });
      stage.label3D([-1.2, 1.65, 0], 'Which-Path Detector ON', pal.danger, { bold: true });
    }
    // Expanding 3D spherical wavefront rings from both slits
    for (let k = 0; k < 5; k++) {
      const ph = ((t * 0.6 + k * 0.2) % 1);
      const rad = 0.3 + ph * 4.7;
      const op = (1 - ph) * (detectorOn ? 0.25 : 0.72 * thermalVis);
      const cA = `rgba(34,211,238,${op.toFixed(2)})`;
      const cB = `rgba(168,85,247,${op.toFixed(2)})`;
      stage.ring3D([-1.1, 0, -0.9], rad, 'y', cA, 1.6, detectorOn ? [5, 8] : null);
      stage.ring3D([-1.1, 0, 0.9], rad, 'y', cB, 1.6, detectorOn ? [5, 8] : null);
    }
    // Photon beam from source to slits
    const px = -3.7 + ((t * 2.2) % 2.4);
    stage.sphere3D([px, 0, 0], 0.11, pal.primary, { glow: true });
    // Detector screen & 3D interference intensity curtain
    stage.box3D([3.8, 0, 0], 0.16, 2.8, 5.4, pal.dark ? 'rgba(15,23,42,0.8)' : 'rgba(226,232,240,0.9)', pal.primary);
    for (let zi = -2.4; zi <= 2.4; zi += 0.16) {
      const u = zi / 0.95;
      const I = detectorOn
        ? 0.72 * (Math.exp(-2.1 * (u + 0.95) ** 2) + Math.exp(-2.1 * (u - 0.95) ** 2))
        : Math.exp(-0.24 * u * u) * (0.5 * (1 - thermalVis) + thermalVis * Math.cos(2.7 * u) ** 2);
      stage.line3D([3.7, -1.2, zi], [3.7, -1.2 + I * 2.3, zi], detectorOn ? pal.warning : pal.primary, 2.8);
    }
    stage.label3D([3.8, 1.75, 0], detectorOn ? 'Classical 2-Band Clumps' : `Quantum Interference (Vis ${(thermalVis * 100).toFixed(0)}%)`, pal.text, { bold: true });
    return { metric: detectorOn ? 'Collapsed (Which-Path Known)' : `Fringe Visibility = ${(thermalVis * 100).toFixed(1)}%` };
  }

  if (expId === 'stern_gerlach') {
    stage.floorGrid(-1.8, 7, 1.5, pal);
    stage.box3D([-4.0, 0, 0], 1.1, 0.9, 1.0, 'rgba(217,119,6,0.45)', pal.warning, 'Ag OVEN', pal.text);
    // Inhomogeneous N/S magnet poles
    stage.box3D([-1.2, 0.95, 0], 1.8, 0.65, 1.3, 'rgba(220,38,38,0.5)', pal.danger, 'N (Sharp)', '#fff');
    stage.box3D([-1.2, -0.95, 0], 1.8, 0.65, 1.3, 'rgba(37,99,235,0.5)', pal.primary, 'S (Flat)', '#fff');
    // Second tilted analyzer stage
    const rad = (analyzerDeg * Math.PI) / 180;
    const pUp = Math.cos(rad / 2) ** 2;
    const pDn = 1 - pUp;
    stage.box3D([3.6, 0, 0], 0.2, 3.0, 2.2, pal.dark ? 'rgba(15,23,42,0.8)' : 'rgba(226,232,240,0.88)', pal.axis);
    // Discrete Up & Down beams
    stage.line3D([-3.4, 0, 0], [-1.2, 0, 0], pal.warning, 2.5, [6, 5]);
    stage.line3D([-1.2, 0, 0], [3.5, 1.15, 0], pal.success, 2.6, [6, 5]);
    stage.line3D([-1.2, 0, 0], [3.5, -1.15, 0], pal.purple, 2.6, [6, 5]);
    // Animated flying silver atoms
    for (let k = 0; k < 3; k++) {
      const f = (t * 0.75 + k / 3) % 1;
      stage.sphere3D([-3.4 + f * 2.2, 0, 0], 0.11, pal.warning, { glow: true });
      if (pUp > 0.01) stage.sphere3D([-1.2 + f * 4.7, f * 1.15, 0], 0.11, pal.success, { glow: true });
      if (pDn > 0.01) stage.sphere3D([-1.2 + f * 4.7, -f * 1.15, 0], 0.11, pal.purple, { glow: true });
    }
    stage.sphere3D([3.45, 1.15, 0], 0.18 + 0.16 * pUp, pal.success, { glow: true });
    stage.sphere3D([3.45, -1.15, 0], 0.18 + 0.16 * pDn, pal.purple, { glow: true });
    stage.label3D([3.6, 1.65, 0], `|0⟩ Up (+ℏ/2): ${(pUp * 100).toFixed(0)}%`, pal.success, { bold: true });
    stage.label3D([3.6, -1.65, 0], `|1⟩ Down (−ℏ/2): ${(pDn * 100).toFixed(0)}%`, pal.purple, { bold: true });
    return { metric: `Analyzer θ=${analyzerDeg}° → P(↑)=${(pUp * 100).toFixed(1)}% / P(↓)=${(pDn * 100).toFixed(1)}%` };
  }

  if (expId === 'mach_zehnder') {
    stage.floorGrid(-1.6, 7, 1.5, pal);
    const phi = (phaseDeg * Math.PI) / 180;
    const pD1 = detectorOn ? 0.25 : Math.cos(phi / 2) ** 2;
    const pD2 = detectorOn ? 0.25 : Math.sin(phi / 2) ** 2;
    // Optical path diamond: Source (-4,0,-1.6) -> BS1 (-1.8,0,-1.6) -> Upper Mirror (-1.8,0,1.6) & Lower Mirror (1.8,0,-1.6) -> BS2 (1.8,0,1.6)
    stage.box3D([-4.2, 0, -1.6], 0.8, 0.5, 0.6, 'rgba(37,99,235,0.5)', pal.primary, 'PHOTON', '#fff');
    stage.box3D([-1.8, 0, -1.6], 0.55, 0.85, 0.14, 'rgba(34,211,238,0.45)', pal.primary, 'BS1', pal.text);
    stage.box3D([-1.8, 0, 1.6], 0.65, 0.85, 0.12, 'rgba(148,163,184,0.65)', pal.axis, 'M1', pal.text);
    stage.box3D([1.8, 0, -1.6], 0.65, 0.85, 0.12, 'rgba(148,163,184,0.65)', pal.axis, 'M2', pal.text);
    stage.box3D([1.8, 0, 1.6], 0.55, 0.85, 0.14, 'rgba(34,211,238,0.45)', pal.primary, 'BS2', pal.text);
    stage.box3D([0, 0, 1.6], 0.5, 0.6, 0.5, 'rgba(124,58,237,0.5)', pal.purple, `φ=${phaseDeg}°`, '#fff');
    if (detectorOn) {
      stage.sphere3D([0, 0, -1.6], 0.34, pal.danger, { glow: true });
      stage.label3D([0, 0.65, -1.6], 'BOMB BLOCKER (50% Absorbed)', pal.danger, { bold: true });
    }
    // Beams
    stage.line3D([-3.8, 0, -1.6], [-1.8, 0, -1.6], pal.primary, 2.6);
    stage.line3D([-1.8, 0, -1.6], [-1.8, 0, 1.6], pal.primary, 2.4);
    stage.line3D([-1.8, 0, 1.6], [1.8, 0, 1.6], pal.purple, 2.4);
    stage.line3D([-1.8, 0, -1.6], [detectorOn ? 0 : 1.8, 0, -1.6], pal.teal, 2.4);
    if (!detectorOn) stage.line3D([1.8, 0, -1.6], [1.8, 0, 1.6], pal.teal, 2.4);
    // Output detectors D1 (bright) & D2 (dark)
    stage.line3D([1.8, 0, 1.6], [4.0, 0, 1.6], pal.success, 1.5 + pD1 * 3);
    stage.line3D([1.8, 0, 1.6], [1.8, 0, 3.6], pal.danger, 1.5 + pD2 * 3);
    stage.box3D([4.2, 0, 1.6], 0.7, 0.7, 0.7, 'rgba(22,163,74,0.5)', pal.success, `D1 ${(pD1 * 100).toFixed(0)}%`, '#fff');
    stage.box3D([1.8, 0, 3.8], 0.7, 0.7, 0.7, 'rgba(220,38,38,0.45)', pal.danger, `D2 ${(pD2 * 100).toFixed(0)}%`, '#fff');
    // Animated wave packet
    const f = (t * 0.7) % 1;
    stage.sphere3D([-1.8 + f * 3.6, 0, 1.6], 0.12, pal.purple, { glow: true });
    if (!detectorOn) stage.sphere3D([1.8, 0, -1.6 + f * 3.2], 0.12, pal.teal, { glow: true });
    return { metric: detectorOn ? 'Bomb Present! D1=25%, D2=25% (Interaction-Free Detection!), 50% Explodes' : `Phase φ=${phaseDeg}° → D1=${(pD1 * 100).toFixed(1)}% / D2=${(pD2 * 100).toFixed(1)}%` };
  }

  if (expId === 'tunneling') {
    stage.floorGrid(-1.6, 7, 1.5, pal);
    const kappa = 0.45 + barrierHeight * 0.55;
    const T = Math.exp(-2 * kappa * barrierWidth);
    const tAmp = Math.sqrt(T);
    // Translucent 3D Energy Barrier wall
    stage.box3D([0, barrierHeight * 0.55 - 0.8, 0], barrierWidth, barrierHeight * 1.1, 3.0, 'rgba(217,119,6,0.34)', pal.warning, `V₀ = ${barrierHeight.toFixed(1)} eV`, pal.text);
    // 3D wave-sheet slices across z
    for (let z = -1.2; z <= 1.2; z += 0.6) {
      let prev = null;
      for (let x = -4.6; x <= 4.6; x += 0.22) {
        let amp;
        if (x < -barrierWidth / 2) {
          amp = 0.85 * Math.sin(2.4 * x - t * 4.2) + 0.35 * (1 - tAmp) * Math.sin(-2.4 * x - t * 4.2);
        } else if (x <= barrierWidth / 2) {
          const decay = Math.exp(-kappa * (x + barrierWidth / 2));
          amp = 0.85 * decay * Math.sin(-2.4 * (barrierWidth / 2) - t * 4.2);
        } else {
          amp = 0.85 * tAmp * Math.sin(2.4 * x - t * 4.2);
        }
        const pt = [x, amp * 0.85, z];
        if (prev) {
          const col = x < -barrierWidth / 2 ? pal.primary : x <= barrierWidth / 2 ? pal.purple : pal.success;
          stage.line3D(prev, pt, col, z === 0 ? 2.8 : 1.4);
        }
        prev = pt;
      }
    }
    stage.label3D([2.8, 1.55, 0], `Transmitted T = ${(T * 100).toFixed(1)}%`, pal.success, { bold: true });
    stage.label3D([-2.8, 1.55, 0], `Reflected R = ${((1 - T) * 100).toFixed(1)}%`, pal.primary, { bold: true });
    return { metric: `Barrier L=${barrierWidth.toFixed(1)} Å, V₀=${barrierHeight.toFixed(1)} eV → Tunneling T = ${(T * 100).toFixed(2)}%` };
  }

  if (expId === 'rabi_bloch') {
    const R = 2.4;
    stage.axes3D(2.9, pal);
    stage.sphere3D([0, 0, 0], R, pal.dark ? 'rgba(56,189,248,0.18)' : 'rgba(3,105,161,0.12)', { translucent: true, stroke: pal.primary, lineWidth: 1.5 });
    stage.ring3D([0, 0, 0], R, 'y', pal.teal, 1.3);
    // QuTiP-style continuous 3D Bloch trajectory under Rabi drive + detuning + thermal T1/T2 damping
    const omEff = Math.sqrt(1 + detuning * detuning);
    const gamma = Math.max(0.01, (tempK / 220) * 0.35);
    let prev = null;
    let tip = [0, R, 0];
    const maxTau = (t * 1.4) % 12;
    for (let i = 0; i <= 140; i++) {
      const tau = (i / 140) * maxTau;
      const damp = Math.exp(-gamma * tau);
      const ang = omEff * tau;
      const theta = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (1 / (1 + detuning * detuning)) * Math.sin(ang / 2) ** 2)));
      const phi = detuning * tau * 1.8;
      const pt = [
        R * damp * Math.sin(theta) * Math.sin(phi),
        R * (damp * Math.cos(theta) + (1 - damp) * 0.2),
        R * damp * Math.sin(theta) * Math.cos(phi),
      ];
      if (prev) stage.line3D(prev, pt, pal.purple, 2.2);
      prev = pt;
      tip = pt;
    }
    stage.line3D([0, 0, 0], tip, pal.danger, 3.2);
    stage.sphere3D(tip, 0.14, pal.danger, { glow: true });
    const p1 = (1 - tip[1] / R) / 2;
    stage.label3D([0, R + 0.35, 0], `|0⟩ · P(|1⟩) = ${(Math.max(0, Math.min(1, p1)) * 100).toFixed(1)}%`, pal.text, { bold: true });
    return { metric: `Rabi Detuning Δ/Ω=${detuning.toFixed(2)}, T=${tempK.toFixed(2)} K → P(|1⟩)=${(Math.max(0, Math.min(1, p1)) * 100).toFixed(1)}%` };
  }

  if (expId === 'chsh_bell') {
    stage.floorGrid(-1.6, 7, 1.5, pal);
    // Entangled photon pair source in center
    stage.sphere3D([0, 0, 0], 0.36, pal.pink, { glow: true });
    stage.label3D([0, 0.72, 0], 'Bell Pair Source |Φ+⟩', pal.pink, { bold: true });
    // Alice & Bob detector stations
    stage.box3D([-3.8, 0, 0], 0.75, 1.4, 1.2, 'rgba(37,99,235,0.42)', pal.primary, `Alice (a=0°)`, pal.text);
    stage.box3D([3.8, 0, 0], 0.75, 1.4, 1.2, 'rgba(13,148,136,0.42)', pal.teal, `Bob (b=${analyzerDeg}°)`, pal.text);
    stage.line3D([0, 0, 0], [-3.4, 0, 0], pal.primary, 2.5, [6, 5]);
    stage.line3D([0, 0, 0], [3.4, 0, 0], pal.teal, 2.5, [6, 5]);
    const f = (t * 0.9) % 1;
    stage.sphere3D([-f * 3.4, 0, 0], 0.14, pal.primary, { glow: true });
    stage.sphere3D([f * 3.4, 0, 0], 0.14, pal.teal, { glow: true });
    const bRad = (analyzerDeg * Math.PI) / 180;
    const S = Math.abs(Math.cos(bRad) - Math.cos(3 * bRad) + Math.cos(bRad) + Math.cos(bRad)) * thermalVis;
    // 3D score bar above source
    stage.box3D([0, 1.4, 0], 2.4, 0.32, 0.32, S > 2 ? 'rgba(22,163,74,0.65)' : 'rgba(100,116,139,0.55)', S > 2 ? pal.success : pal.axis, `S = ${S.toFixed(3)} ${S > 2 ? '> 2.0 (BELL VIOLATED!)' : '≤ 2.0 (Classical)'}`, '#fff');
    return { metric: `Angle θ=${analyzerDeg}° → CHSH S = ${S.toFixed(3)} (Classical max = 2.000, Quantum max = 2.828)` };
  }

  // BB84 QKD 3D
  stage.floorGrid(-1.6, 7, 1.5, pal);
  stage.box3D([-4.2, 0, 0], 0.9, 1.1, 1.0, 'rgba(37,99,235,0.45)', pal.primary, 'ALICE (+ / ×)', pal.text);
  stage.box3D([4.2, 0, 0], 0.9, 1.1, 1.0, 'rgba(22,163,74,0.45)', pal.success, 'BOB (+ / ×)', pal.text);
  stage.line3D([-3.7, 0, 0], [3.7, 0, 0], pal.axis, 2.4);
  if (eveOn) {
    stage.box3D([0, 0.2, 0], 0.85, 1.2, 0.9, 'rgba(220,38,38,0.55)', pal.danger, 'EVE (SPY!)', '#fff');
  }
  for (let k = 0; k < 5; k++) {
    const f = (t * 0.55 + k * 0.2) % 1;
    const x = -3.6 + f * 7.2;
    const diag = k % 2 === 1;
    const col = eveOn && x > 0 ? pal.danger : diag ? pal.purple : pal.primary;
    stage.sphere3D([x, 0, 0], 0.13, col, { glow: true });
    // Polarization vector bar
    const a = diag ? Math.PI / 4 : 0;
    stage.line3D([x, -0.35 * Math.cos(a), -0.35 * Math.sin(a)], [x, 0.35 * Math.cos(a), 0.35 * Math.sin(a)], col, 2.6);
  }
  const qber = (eveOn ? 25.0 : 0.0) + (1 - thermalVis) * 18.0;
  stage.label3D([0, 1.7, 0], `QBER = ${qber.toFixed(1)}% · ${qber > 11 ? 'EAVESDROPPER DETECTED — ABORT KEY!' : 'Channel Secure (< 11% Shor-Preskill Limit)'}`, qber > 11 ? pal.danger : pal.success, { bold: true });
  return { metric: `BB84 QBER = ${qber.toFixed(1)}% (${eveOn ? 'Eve active — 25% basis disturbance' : 'Secure quantum channel'})` };
}

/**
 * Draw Mode 5: Powers-of-10 Scale & Nucleus Explorer (10^-15 m to 10^0 m).
 */
export function drawScaleExplorer3D(stage, logExp, t) {
  const { pal } = stage.beginFrame();
  stage.clearParticles();
  stage.floorGrid(-2.2, 6, 1.2, pal);

  // Reference 3D glowing wireframe scale cube (Quanta-inspired)
  const cs = 2.4;
  const h = cs / 2;
  const corners = [
    [-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h],
    [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h],
  ];
  const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  for (const [a, b] of edges) stage.line3D(corners[a], corners[b], pal.axis, 1.1, [4, 4]);
  stage.label3D([h + 0.55, 0, h], `10^(${logExp.toFixed(1)}) m`, pal.primary, { bold: true, size: 12 });

  if (logExp <= -12.5) {
    // 10^-15 m: Atomic Nucleus (Fibonacci protons + neutrons + gluon filaments)
    const nuc = nucleusParticles(11, 23);
    const rot = t * 0.5;
    const pts = nuc.map((p) => {
      const rx = p.pos[0] * Math.cos(rot) - p.pos[2] * Math.sin(rot);
      const rz = p.pos[0] * Math.sin(rot) + p.pos[2] * Math.cos(rot);
      return { pos: [rx * 3.8, p.pos[1] * 3.8, rz * 3.8], isProton: p.isProton };
    });
    for (let i = 0; i < pts.length - 1; i += 2) {
      stage.line3D(pts[i].pos, pts[i + 1].pos, pal.warning, 1.4, [3, 3]);
    }
    pts.sort((a, b) => (stage.project(...b.pos)?.z ?? 0) - (stage.project(...a.pos)?.z ?? 0));
    for (const p of pts) stage.sphere3D(p.pos, 0.34, p.isProton ? pal.danger : pal.primary, { glow: false });
    stage.label3D([0, 2.05, 0], 'Sodium-23 Nucleus (11 Protons · 12 Neutrons · Gluon Exchange)', pal.text, { bold: true });
  } else if (logExp <= -9.5) {
    // 10^-10 m: Bohr / Schrödinger Atom
    stage.sphere3D([0, 0, 0], 0.24, pal.danger, { glow: true });
    for (let s = 1; s <= 3; s++) {
      const rad = s * 0.68;
      stage.ring3D([0, 0, 0], rad, 'y', pal.primary, 1.3);
      stage.ring3D([0, 0, 0], rad, 'x', pal.teal, 1.0, [4, 4]);
      const a = t * (2.2 / s) + s * 2;
      stage.sphere3D([Math.cos(a) * rad, 0, Math.sin(a) * rad], 0.11, pal.primary, { glow: true });
    }
    stage.label3D([0, 2.35, 0], 'Atomic Electron Cloud (~1–2 Å = 10⁻¹⁰ m)', pal.text, { bold: true });
  } else if (logExp <= -7.5) {
    // 10^-9 m: 3D Molecular Cubic Lattice (Quanta 4x4x4 crystal)
    const step = 0.85;
    for (let ix = -1; ix <= 1; ix++) {
      for (let iy = -1; iy <= 1; iy++) {
        for (let iz = -1; iz <= 1; iz++) {
          const p = [ix * step, iy * step, iz * step];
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
    // 10^-6 m: Linear Ion Trap / Optical Tweezer Qubit Chain
    stage.line3D([-2.6, 0.7, 0.7], [2.6, 0.7, 0.7], pal.axis, 2.4);
    stage.line3D([-2.6, -0.7, -0.7], [2.6, -0.7, -0.7], pal.axis, 2.4);
    stage.line3D([-2.6, 0.7, -0.7], [2.6, 0.7, -0.7], pal.axis, 2.4);
    stage.line3D([-2.6, -0.7, 0.7], [2.6, -0.7, 0.7], pal.axis, 2.4);
    for (let i = -3; i <= 3; i++) {
      const y = 0.06 * Math.sin(t * 4 + i);
      stage.line3D([i * 0.72, -1.6, 0], [i * 0.72, 1.6, 0], 'rgba(34,211,238,0.28)', 1.2);
      stage.sphere3D([i * 0.72, y, 0], 0.14, pal.primary, { glow: true });
    }
    stage.label3D([0, 2.05, 0], 'Trapped-Ion / Optical Tweezer Qubit Chain (~5 µm spacing)', pal.text, { bold: true });
  } else if (logExp <= -1.0) {
    // 10^-2 m: Superconducting Heavy-Hex Transmon QPU Chip
    stage.box3D([0, -0.15, 0], 3.8, 0.24, 3.8, pal.dark ? 'rgba(15,28,50,0.88)' : 'rgba(218,234,248,0.92)', pal.primary);
    for (let ix = -1; ix <= 1; ix++) {
      for (let iz = -1; iz <= 1; iz++) {
        const cx = ix * 1.15, cz = iz * 1.15;
        stage.box3D([cx, 0.05, cz], 0.45, 0.12, 0.45, 'rgba(34,211,238,0.65)', pal.primary);
        if (ix < 1) stage.line3D([cx + 0.22, 0.08, cz], [cx + 0.93, 0.08, cz], pal.warning, 2.2);
        if (iz < 1) stage.line3D([cx, 0.08, cz + 0.22], [cx, 0.08, cz + 0.93], pal.warning, 2.2);
      }
    }
    stage.label3D([0, 1.85, 0], 'Superconducting Transmon QPU Silicon Die (~1 cm = 10⁻² m)', pal.text, { bold: true });
  } else {
    // 10^0 m: Golden Dilution Refrigerator Cryostat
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
    stage.sphere3D([0, -1.78, 0], 0.24, pal.primary, { glow: true });
    stage.label3D([0, 2.15, 0], 'Dilution Refrigerator Cryostat (~1 m = 10⁰ m · 15 mK Core)', pal.text, { bold: true });
  }
}
