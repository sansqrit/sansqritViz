/**
 * public/app/q3d/gate_bench.js — Real 3D Quantum Gate Optical Bench, 3D Q-Sphere,
 * and 3D State City (Density Matrix) simulator wired to Sansqrit's exact statevector.js.
 *
 * Features:
 *   - 10 flagship 3D circuit experiments (Grover 2q/3q/Overshoot, Bell, GHZ, Teleportation,
 *     Superdense Coding, Phase Kickback H-Z-H, 3q QFT, Bernstein-Vazirani) + full custom
 *     gate builder & two-way live handoff with Circuit Composer (#/composer).
 *   - Real physical Temperature T (15 mK -> 300 K) + Gate Noise p_noise driving Bose-Einstein
 *     thermal excitation, T1 relaxation, and T2 dephasing directly on the 3D Bloch spheres,
 *     entanglement bridges, State City coherences, and 1,024-shot histograms!
 *   - Plain-English Gate Physics Narrator explaining what every applied gate physically does.
 */

export const CIRCUIT_EXPERIMENTS = [
  {
    id: 'grover2',
    name: 'Grover Search (2 Qubits — Target |11⟩)',
    qubits: 2,
    zones: [
      { label: 'Superposition', from: 0, to: 1, color: '#2563eb' },
      { label: 'Oracle (Mark |11⟩)', from: 2, to: 2, color: '#db2777' },
      { label: 'Diffuser (Amplify)', from: 3, to: 9, color: '#0d9488' },
    ],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
      { gate: 'cz', qubits: [0, 1] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
      { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] },
      { gate: 'cz', qubits: [0, 1] },
      { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
    ],
    summary: 'Marks |11⟩ with a CZ phase flip and reflects amplitudes about the mean, reaching 100% probability in 1 exact iteration.',
  },
  {
    id: 'grover3',
    name: 'Grover Search (3 Qubits — 8 States, Optimal 2 Rounds)',
    qubits: 3,
    zones: [
      { label: 'Superposition', from: 0, to: 2, color: '#2563eb' },
      { label: 'Oracle 1', from: 3, to: 5, color: '#db2777' },
      { label: 'Diffuser 1', from: 6, to: 16, color: '#0d9488' },
      { label: 'Oracle 2', from: 17, to: 19, color: '#db2777' },
      { label: 'Diffuser 2 (Peak 94.5%)', from: 20, to: 30, color: '#16a34a' },
    ],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
      // Oracle 1: mark |111> using H-CCX-H on q[2]
      { gate: 'h', qubits: [2] }, { gate: 'ccx', qubits: [0, 1, 2] }, { gate: 'h', qubits: [2] },
      // Diffuser 1
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
      { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] }, { gate: 'x', qubits: [2] },
      { gate: 'h', qubits: [2] }, { gate: 'ccx', qubits: [0, 1, 2] }, { gate: 'h', qubits: [2] },
      { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] }, { gate: 'x', qubits: [2] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
      // Oracle 2
      { gate: 'h', qubits: [2] }, { gate: 'ccx', qubits: [0, 1, 2] }, { gate: 'h', qubits: [2] },
      // Diffuser 2
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
      { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] }, { gate: 'x', qubits: [2] },
      { gate: 'h', qubits: [2] }, { gate: 'ccx', qubits: [0, 1, 2] }, { gate: 'h', qubits: [2] },
      { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] }, { gate: 'x', qubits: [2] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
    ],
    summary: 'Two Grover iterations on 3 qubits (N = 8) amplify the marked target |111⟩ from 12.5% → 78.1% → 94.5%.',
  },
  {
    id: 'grover_over',
    name: 'Grover Overshoot (Too Many Rounds — Probability Drops!)',
    qubits: 2,
    zones: [
      { label: 'Superposition', from: 0, to: 1, color: '#2563eb' },
      { label: 'Round 1 (100% Peak)', from: 2, to: 11, color: '#16a34a' },
      { label: 'Round 2 (Overshoot → 25%!)', from: 12, to: 21, color: '#dc2626' },
    ],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
      { gate: 'cz', qubits: [0, 1] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] },
      { gate: 'cz', qubits: [0, 1] }, { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] }, { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
      { gate: 'cz', qubits: [0, 1] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] },
      { gate: 'cz', qubits: [0, 1] }, { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] }, { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
    ],
    summary: 'Demonstrates Grover over-rotation: stopping at Round 1 hits 100%, while adding a 2nd round swings past the peak back down to 25%!',
  },
  {
    id: 'bell',
    name: 'Bell Pair & Maximally Entangled Twins (|Φ+⟩)',
    qubits: 2,
    zones: [
      { label: 'Superposition', from: 0, to: 0, color: '#2563eb' },
      { label: 'Entanglement Bridge', from: 1, to: 1, color: '#db2777' },
    ],
    ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }],
    summary: 'Watch both 3D Bloch arrows collapse to the center (purity 0.50) the moment CX fires—information moves into the joint entangled correlation!',
  },
  {
    id: 'ghz3',
    name: '3-Qubit GHZ Entanglement (|000⟩ + |111⟩)/√2',
    qubits: 3,
    zones: [
      { label: 'Superposition', from: 0, to: 0, color: '#2563eb' },
      { label: 'Entangling Cascade', from: 1, to: 2, color: '#db2777' },
    ],
    ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }],
    summary: 'Links three qubits into a macroscopic superposition where all three always measure 000 or 111 together.',
  },
  {
    id: 'teleport',
    name: 'Quantum Teleportation (Prepare |ψ⟩ on q[0] → Transfer to q[2])',
    qubits: 3,
    zones: [
      { label: 'Prepare Secret |ψ⟩', from: 0, to: 1, color: '#7c3aed' },
      { label: 'Share Bell Pair', from: 2, to: 3, color: '#2563eb' },
      { label: 'Bell Uncompute & Decode', from: 4, to: 7, color: '#0d9488' },
    ],
    ops: [
      { gate: 'ry', qubits: [0], params: [1.1] }, { gate: 'rz', qubits: [0], params: [0.7] },
      { gate: 'h', qubits: [1] }, { gate: 'cx', qubits: [1, 2] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'h', qubits: [0] },
      { gate: 'cx', qubits: [1, 2] }, { gate: 'cz', qubits: [0, 2] },
    ],
    summary: 'Deferred-measurement teleportation: watch the exact tilted Bloch vector on q[0] reconstruct on q[2]!',
  },
  {
    id: 'superdense',
    name: 'Superdense Coding (Send 2 Classical Bits "11" via 1 Qubit)',
    qubits: 2,
    zones: [
      { label: 'Entangle', from: 0, to: 1, color: '#2563eb' },
      { label: 'Encode "11" (Z + X)', from: 2, to: 3, color: '#d97706' },
      { label: 'Bell Decode', from: 4, to: 5, color: '#16a34a' },
    ],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'z', qubits: [0] }, { gate: 'x', qubits: [0] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'h', qubits: [0] },
    ],
    summary: 'Alice modifies only q[0] with Z and X; Bob decodes both qubits to read out bitstring |11⟩ with 100% certainty.',
  },
  {
    id: 'interference',
    name: 'Interference & Phase Kickback (H → Z → H)',
    qubits: 2,
    zones: [
      { label: 'Split Paths', from: 0, to: 2, color: '#2563eb' },
      { label: 'Phase Kickback', from: 3, to: 3, color: '#db2777' },
      { label: 'Recombine', from: 4, to: 4, color: '#16a34a' },
    ],
    ops: [
      { gate: 'h', qubits: [0] },
      { gate: 'x', qubits: [1] }, { gate: 'h', qubits: [1] },
      { gate: 'cx', qubits: [0, 1] },
      { gate: 'h', qubits: [0] },
    ],
    summary: 'Target q[1] sits in |−⟩ so CX kicks a negative phase back onto control q[0], flipping it from |+⟩ to |−⟩ and finally |1⟩!',
  },
  {
    id: 'qft3',
    name: '3-Qubit Quantum Fourier Transform (QFT on |101⟩)',
    qubits: 3,
    zones: [
      { label: 'Prepare |101⟩', from: 0, to: 1, color: '#7c3aed' },
      { label: 'QFT Phase Rotations', from: 2, to: 7, color: '#0d9488' },
      { label: 'Bit Reversal', from: 8, to: 8, color: '#d97706' },
    ],
    ops: [
      { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [2] },
      { gate: 'h', qubits: [2] },
      { gate: 'cp', qubits: [1, 2], params: [Math.PI / 2] },
      { gate: 'cp', qubits: [0, 2], params: [Math.PI / 4] },
      { gate: 'h', qubits: [1] },
      { gate: 'cp', qubits: [0, 1], params: [Math.PI / 2] },
      { gate: 'h', qubits: [0] },
      { gate: 'swap', qubits: [0, 2] },
    ],
    summary: 'Encodes computational integer 5 into uniform equatorial superpositions with distinct spinning phase frequencies (switch to 3D Q-Sphere!).',
  },
  {
    id: 'bv3',
    name: 'Bernstein-Vazirani (Reveal Secret s = 101 in 1 Query)',
    qubits: 4,
    zones: [
      { label: 'Prepare |+++−⟩', from: 0, to: 4, color: '#2563eb' },
      { label: 'Oracle (s = 101)', from: 5, to: 6, color: '#db2777' },
      { label: 'Interference Readout', from: 7, to: 9, color: '#16a34a' },
    ],
    ops: [
      { gate: 'x', qubits: [3] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] }, { gate: 'h', qubits: [3] },
      { gate: 'cx', qubits: [0, 3] }, { gate: 'cx', qubits: [2, 3] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
    ],
    summary: 'Recovers the 3-bit hidden string s = 101 in a single parallel oracle query via phase kickback.',
  },
];

const GATE_COLORS = {
  h: '#4f46e5', x: '#0d9488', y: '#0891b2', z: '#d97706', s: '#059669', t: '#16a34a',
  sdg: '#059669', tdg: '#16a34a', sx: '#6366f1',
  rx: '#7c3aed', ry: '#8b5cf6', rz: '#a855f7',
  cx: '#db2777', cz: '#e11d48', cp: '#ec4899', swap: '#ea580c', ccx: '#be185d',
};

/** Exact reduced 1-qubit Bloch vector (x, y, z) and purity Tr(rho^2) for qubit q of statevector st. */
export function qubitBlochFromState(st, n, q) {
  const N = 1 << n;
  const bit = 1 << q;
  let rho00 = 0, rho11 = 0, rho01r = 0, rho01i = 0;
  for (let i = 0; i < N; i++) {
    if (i & bit) continue;
    const j = i | bit;
    const ar = st[2 * i], ai = st[2 * i + 1];
    const br = st[2 * j], bi = st[2 * j + 1];
    rho00 += ar * ar + ai * ai;
    rho11 += br * br + bi * bi;
    // rho_01 = sum psi_0 * conj(psi_1)
    rho01r += ar * br + ai * bi;
    rho01i += ai * br - ar * bi;
  }
  const x = 2 * rho01r;
  const y = -2 * rho01i;
  const z = rho00 - rho11;
  const r = Math.hypot(x, y, z);
  const purity = 0.5 * (1 + r * r);
  return { x, y, z, r, purity, p0: rho00, p1: rho11 };
}

/**
 * Compute thermal + gate decoherence damping factor at temperature T (K) and base gate error pNoise.
 * Grounded in 5 GHz transmon Bose-Einstein occupation n_th = 1 / (exp(hf / kBT) - 1) + depth T1/T2 decay.
 */
export function thermalDamping(tempK = 0.015, pNoise = 0, stepDepth = 0) {
  // h * 5 GHz / kB = 0.24 K
  const ratio = 0.24 / Math.max(0.005, tempK);
  const nTh = ratio > 40 ? 0 : 1 / (Math.exp(ratio) - 1);
  // Thermal visibility shrinks smoothly from 1.0 at 15 mK -> ~0.7 at 0.4 K -> ~0.08 at 300 K
  const thermalVis = 1 / (1 + nTh * 0.45);
  const gateVis = Math.pow(Math.max(0.05, 1 - pNoise * 2.2), Math.max(1, stepDepth));
  const vis = Math.max(0.02, Math.min(1, thermalVis * gateVis));
  // T1 pulls z slightly toward thermal equilibrium z_eq = 1 / (1 + 2*nTh)
  const zEq = 1 / (1 + 2 * nTh);
  return { vis, nTh: +nTh.toFixed(4), zEq: +zEq.toFixed(3), thermalVis: +thermalVis.toFixed(3) };
}

/** Explain in plain technical English what applying `op` does physically & geometrically. */
export function explainGateAction(op, blochBefore, blochAfter) {
  if (!op) return 'Initial state |0…0⟩: every qubit sits cleanly at the North Pole (Z = +1, purity = 1.00).';
  const g = String(op.gate || '').toLowerCase();
  const qs = (op.qubits || []).map((q) => `q[${q}]`).join(', ');
  const q0 = op.qubits?.[0] ?? 0;
  const bAfter = blochAfter?.[q0];
  const map = {
    h: `Hadamard (H) on ${qs}: Rotates 180° around the (X+Z)/√2 axis, mapping |0⟩ → |+⟩ (equator) or |1⟩ → |−⟩. Creates equal 50/50 superposition.`,
    x: `Pauli-X (NOT) on ${qs}: Calibrated π microwave pulse rotating 180° around the X-axis, flipping North |0⟩ ↔ South |1⟩.`,
    y: `Pauli-Y on ${qs}: 180° rotation around the Y-axis, flipping |0⟩ ↔ |1⟩ while introducing a ±i phase shift.`,
    z: `Pauli-Z on ${qs}: 180° phase twist around the Z-axis (virtual-Z pulse). Leaves |0⟩/|1⟩ probabilities unchanged while flipping |+⟩ ↔ |−⟩.`,
    s: `S (Phase) on ${qs}: 90° (π/2) quarter-turn phase rotation around the Z-axis.`,
    t: `T Gate on ${qs}: 45° (π/4) non-Clifford phase rotation required for universal fault-tolerant quantum computing.`,
    rx: `RX(${(op.params?.[0] ?? Math.PI / 2).toFixed(2)}) on ${qs}: Continuous Bloch rotation around the X-axis by θ rad.`,
    ry: `RY(${(op.params?.[0] ?? Math.PI / 2).toFixed(2)}) on ${qs}: Continuous Bloch tilt around the Y-axis, tuning P(|0⟩)=cos²(θ/2) and P(|1⟩)=sin²(θ/2).`,
    rz: `RZ(${(op.params?.[0] ?? Math.PI / 2).toFixed(2)}) on ${qs}: Continuous azimuthal phase rotation around the Z-axis.`,
    cx: `CNOT (CX) on ${qs}: Flips target ${op.qubits?.[1] !== undefined ? `q[${op.qubits[1]}]` : ''} conditioned on control q[${q0}]=|1⟩. When control is in superposition, creates entanglement (individual Bloch vectors shrink inward as joint correlation grows!).`,
    cz: `Controlled-Z (CZ) on ${qs}: Applies a −1 phase flip ONLY to the |11⟩ component — core oracle & entangling primitive.`,
    cp: `Controlled-Phase (CP) on ${qs}: Shifts the relative phase of |11⟩ by ${(op.params?.[0] ?? Math.PI / 2).toFixed(2)} rad (key QFT building block).`,
    swap: `SWAP on ${qs}: Exchanges the complete quantum states of both qubit rails.`,
    ccx: `Toffoli (CCX) on ${qs}: Doubly-controlled NOT flipping target only when both controls equal |11⟩ (used in Grover oracles & quantum adders).`,
  };
  let base = map[g] || `Applied ${op.gate.toUpperCase()} on ${qs}.`;
  if (bAfter && bAfter.r < 0.85 && (g === 'cx' || g === 'cz' || g === 'ccx' || g === 'cp')) {
    base += ` Reduced Bloch radius on q[${q0}] dropped to |r| = ${bAfter.r.toFixed(2)} (entangled!).`;
  }
  return base;
}

/**
 * Evaluate full step-by-step trajectory of a circuit using Sansqrit's exact `statevector.js`.
 */
export function evaluateCircuitSteps(svMod, circuit, tempK = 0.015, pNoise = 0) {
  const n = Math.max(1, Math.min(6, circuit.qubits || 2));
  const rawOps = (circuit.ops || []).filter((o) => {
    const g = String(o.gate || '').toLowerCase();
    return g !== 'barrier' && g !== 'measure' && g !== 'delay';
  });
  const steps = [];
  for (let s = 0; s <= rawOps.length; s++) {
    const subCirc = { qubits: n, clbits: n, ops: rawOps.slice(0, s) };
    const res = svMod.run(subCirc, { shots: 0 });
    const damp = thermalDamping(tempK, pNoise, s);
    const bloch = [];
    for (let q = 0; q < n; q++) {
      const b = qubitBlochFromState(res.state, n, q);
      // Apply realistic thermal T1/T2 damping to Bloch vector
      const bx = b.x * damp.vis;
      const by = b.y * damp.vis;
      const bz = b.z * damp.vis + (1 - damp.vis) * damp.zEq * 0.25;
      const br = Math.min(1, Math.hypot(bx, by, bz));
      bloch.push({ x: bx, y: by, z: bz, r: br, purity: 0.5 * (1 + br * br), idealR: b.r });
    }
    const N = 1 << n;
    const probs = new Float64Array(N);
    const unif = 1 / N;
    for (let i = 0; i < N; i++) {
      probs[i] = res.probabilities[i] * damp.vis + unif * (1 - damp.vis);
    }
    steps.push({
      step: s,
      op: s > 0 ? rawOps[s - 1] : null,
      state: res.state,
      probs,
      bloch,
      damp,
      narration: explainGateAction(s > 0 ? rawOps[s - 1] : null, s > 0 ? steps[s - 1].bloch : null, bloch),
    });
  }
  return { n, ops: rawOps, steps };
}

/** Deterministic seeded shot sampling from probabilities for "Read Once" and "1,024 Shots". */
export function sampleShotsFromProbs(probs, n, shots = 1024, seed = 7) {
  let s = (seed >>> 0) || 1;
  const rand = () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296; };
  const counts = {};
  const cdf = new Float64Array(probs.length);
  let acc = 0;
  for (let i = 0; i < probs.length; i++) { acc += probs[i]; cdf[i] = acc; }
  for (let k = 0; k < shots; k++) {
    const u = rand() * acc;
    let idx = probs.length - 1;
    for (let i = 0; i < probs.length; i++) { if (u <= cdf[i]) { idx = i; break; } }
    const bs = idx.toString(2).padStart(n, '0');
    counts[bs] = (counts[bs] || 0) + 1;
  }
  return counts;
}

/**
 * Draw Mode 3A: 3D Quantum Optical Bench (SimOli-inspired, native Sansqrit palette).
 */
export function drawOpticalBench3D(stage, sim, stepIdx, animT, collapsedBits = null) {
  const { pal } = stage.beginFrame();
  stage.clearParticles();
  const n = sim.n;
  const ops = sim.ops;
  const cur = sim.steps[Math.min(stepIdx, sim.steps.length - 1)];
  const cols = Math.max(4, Math.min(18, ops.length + 1));
  const benchLen = Math.max(7.2, cols * 0.92);
  const railSpan = (n - 1) * 1.45;
  const xStart = -benchLen / 2 + 0.6;
  const xStep = (benchLen - 1.4) / Math.max(1, ops.length);

  // Subtle floor grid & sleek optical bench slab
  stage.floorGrid(-1.6, 8, 1.5, pal);
  const slabFill = pal.dark ? 'rgba(18,36,64,0.68)' : 'rgba(220,235,248,0.85)';
  const slabStroke = pal.dark ? 'rgba(56,189,248,0.34)' : 'rgba(3,105,161,0.32)';
  stage.poly3D([
    [-benchLen / 2 - 0.5, -0.82, -railSpan / 2 - 1.0],
    [benchLen / 2 + 0.5, -0.82, -railSpan / 2 - 1.0],
    [benchLen / 2 + 0.5, -0.82, railSpan / 2 + 1.0],
    [-benchLen / 2 - 0.5, -0.82, railSpan / 2 + 1.0],
  ], slabFill, slabStroke, 1.5);

  // Draw glowing qubit rails & animated pulse packets
  const activeX = stepIdx === 0 ? xStart - 0.35 : xStart + (stepIdx - 0.5) * xStep;
  for (let q = 0; q < n; q++) {
    const rz = -railSpan / 2 + q * 1.45;
    stage.line3D([-benchLen / 2 - 0.2, -0.78, rz], [benchLen / 2 + 0.2, -0.78, rz], pal.axis, 2.2);
    stage.line3D([-benchLen / 2 - 0.2, -0.78, rz], [activeX, -0.78, rz], pal.primary, 2.8);
    stage.label3D([-benchLen / 2 - 0.72, -0.72, rz], `q[${q}]`, pal.text, { bold: true, size: 12 });
    // Moving photon/microwave pulse bead traveling along active rail
    const pulseX = -benchLen / 2 + ((animT * 2.4 + q * 0.4) % Math.max(0.5, activeX + benchLen / 2));
    if (pulseX <= activeX) {
      stage.sphere3D([pulseX, -0.78, rz], 0.08, pal.primary, { glow: true });
    }
  }

  // Draw 3D Gate Blocks & Entanglement Bridges along the bench
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const gx = xStart + (i + 0.5) * xStep;
    const isPast = i < stepIdx;
    const isCurrent = i === stepIdx - 1;
    const g = String(op.gate || '').toLowerCase();
    const col = GATE_COLORS[g] || pal.primary;
    const alpha = isCurrent ? '0.92' : isPast ? '0.68' : '0.28';
    const fillHex = hexToRgba(col, Number(alpha));
    const qs = op.qubits || [0];

    if (qs.length >= 2) {
      const zMin = -railSpan / 2 + Math.min(...qs) * 1.45;
      const zMax = -railSpan / 2 + Math.max(...qs) * 1.45;
      // Glowing vertical + transverse entanglement bridge
      stage.line3D([gx, -0.52, zMin], [gx, -0.52, zMax], col, isCurrent ? 4.2 : 2.6);
      if (isCurrent) {
        stage.line3D([gx, 0.35, zMin], [gx, 0.35, zMax], pal.pink, 3.0, [6, 4]);
      }
      for (let qi = 0; qi < qs.length; qi++) {
        const qz = -railSpan / 2 + qs[qi] * 1.45;
        if (qi < qs.length - 1 && (g === 'cx' || g === 'cz' || g === 'ccx' || g === 'cp')) {
          stage.sphere3D([gx, -0.52, qz], isCurrent ? 0.16 : 0.12, col, { glow: isCurrent });
        } else {
          stage.box3D([gx, -0.52, qz], 0.44, 0.44, 0.44, fillHex, col, g.toUpperCase(), '#ffffff');
        }
      }
    } else {
      const qz = -railSpan / 2 + qs[0] * 1.45;
      stage.box3D([gx, -0.52, qz], 0.46, 0.46, 0.46, fillHex, col, g.toUpperCase(), '#ffffff');
    }
  }

  // Draw live 3D Translucent Bloch Spheres hovering above the current step position!
  const blochX = Math.max(-benchLen / 2 + 0.5, Math.min(benchLen / 2 - 0.5, activeX));
  for (let q = 0; q < n; q++) {
    const rz = -railSpan / 2 + q * 1.45;
    const center = [blochX, 0.88, rz];
    const R = 0.58;
    const b = cur.bloch[q];
    // Support stem
    stage.line3D([blochX, -0.78, rz], [blochX, 0.28, rz], pal.primary, 1.5, [3, 3]);
    // Outer translucent Bloch sphere + equator & meridian rings
    stage.sphere3D(center, R, pal.dark ? 'rgba(56,189,248,0.28)' : 'rgba(3,105,161,0.22)', {
      translucent: true, stroke: pal.primary, lineWidth: 1.5,
    });
    stage.ring3D(center, R, 'y', pal.teal, 1.3);
    stage.ring3D(center, R, 'z', pal.axis, 0.9, [3, 3]);

    // State vector arrow (or collapsed classical pole if Read Once was pressed!)
    let vx = b.x, vy = b.z, vz = b.y; // map quantum Z -> visual Y-up
    if (collapsedBits) {
      vx = 0; vz = 0; vy = collapsedBits[n - 1 - q] === '1' ? -1 : 1;
    }
    const tip = [center[0] + vx * R, center[1] + vy * R, center[2] + vz * R];
    stage.line3D(center, tip, pal.danger, 3.2);
    stage.sphere3D(tip, 0.085, pal.danger, { glow: true });
    stage.label3D([center[0], center[1] + R + 0.22, center[2]], `q[${q}] · |r|=${b.r.toFixed(2)}`, pal.text, { size: 10.5, bold: true });
    if (b.r < 0.72 && !collapsedBits) {
      stage.label3D([center[0], center[1] - R - 0.18, center[2]], b.idealR < 0.72 ? 'Entangled' : 'Thermal Mix', pal.pink, { size: 10, bold: true });
    }
  }

  // Entanglement energy arc linking entangled qubits above the Bloch spheres
  const entangledQs = cur.bloch.map((b, q) => (b.idealR < 0.85 ? q : -1)).filter((q) => q >= 0);
  if (entangledQs.length >= 2 && !collapsedBits) {
    for (let i = 0; i < entangledQs.length - 1; i++) {
      const z1 = -railSpan / 2 + entangledQs[i] * 1.45;
      const z2 = -railSpan / 2 + entangledQs[i + 1] * 1.45;
      const midZ = (z1 + z2) / 2;
      const arcY = 1.65 + 0.14 * Math.sin(animT * 4 + i);
      stage.line3D([blochX, 0.88, z1], [blochX, arcY, midZ], pal.pink, 2.2, [5, 4]);
      stage.line3D([blochX, arcY, midZ], [blochX, 0.88, z2], pal.pink, 2.2, [5, 4]);
    }
  }
}

/**
 * Draw Mode 3B: Qiskit-style 3D Q-Sphere (Hamming-weight latitudes, amplitude size, phase color).
 */
export function drawQSphere3D(stage, sim, stepIdx) {
  const { pal } = stage.beginFrame();
  stage.clearParticles();
  const n = sim.n;
  const cur = sim.steps[Math.min(stepIdx, sim.steps.length - 1)];
  const R = 2.6;
  stage.axes3D(3.1, pal);
  stage.sphere3D([0, 0, 0], R, pal.dark ? 'rgba(56,189,248,0.16)' : 'rgba(3,105,161,0.12)', {
    translucent: true, stroke: pal.axis, lineWidth: 1.4,
  });

  // Draw Hamming-weight latitude rings
  for (let w = 1; w < n; w++) {
    const theta = (w / n) * Math.PI;
    const y = R * Math.cos(theta);
    const rad = R * Math.sin(theta);
    stage.ring3D([0, y, 0], rad, 'y', pal.grid, 1.1, [4, 4]);
  }

  // Group basis states by Hamming weight
  const N = 1 << n;
  const buckets = Array.from({ length: n + 1 }, () => []);
  for (let i = 0; i < N; i++) {
    let w = 0, tmp = i;
    while (tmp) { w += tmp & 1; tmp >>= 1; }
    buckets[w].push(i);
  }

  for (let w = 0; w <= n; w++) {
    const list = buckets[w];
    const theta = (w / n) * Math.PI;
    const y = R * Math.cos(theta);
    const ringR = R * Math.sin(theta);
    list.forEach((idx, k) => {
      const phi = (k / Math.max(1, list.length)) * Math.PI * 2;
      const pos = [ringR * Math.cos(phi), y, ringR * Math.sin(phi)];
      const re = cur.state[2 * idx], im = cur.state[2 * idx + 1];
      const prob = cur.probs[idx];
      if (prob < 0.008) return;
      const phase = Math.atan2(im, re); // -pi..pi
      const hue = Math.round((((phase / (Math.PI * 2)) + 1) % 1) * 360);
      const col = `hsl(${hue}, 82%, ${pal.dark ? '60%' : '45%'})`;
      stage.line3D([0, 0, 0], pos, col, 1.6 + prob * 3.5);
      stage.sphere3D(pos, 0.14 + Math.sqrt(prob) * 0.34, col, { glow: prob > 0.2 });
      const bs = idx.toString(2).padStart(n, '0');
      stage.label3D([pos[0] * 1.15, pos[1] * 1.15, pos[2] * 1.15], `|${bs}⟩ ${(prob * 100).toFixed(0)}%`, pal.text, { size: 10.5, bold: prob > 0.15 });
    });
  }
}

/**
 * Draw Mode 3C: Qiskit-style 3D State City (Density Matrix Re(rho) columns showing coherence decay).
 */
export function drawStateCity3D(stage, sim, stepIdx) {
  const { pal } = stage.beginFrame();
  stage.clearParticles();
  const n = Math.min(3, sim.n); // Clean 2x2, 4x4, or 8x8 cityscape
  const cur = sim.steps[Math.min(stepIdx, sim.steps.length - 1)];
  const d = 1 << n;
  const vis = cur.damp.vis;
  const span = d * 0.72;
  stage.floorGrid(-1.1, 5, 1, pal);

  // Base platform
  stage.poly3D([
    [-span / 2 - 0.4, -1.0, -span / 2 - 0.4],
    [span / 2 + 0.4, -1.0, -span / 2 - 0.4],
    [span / 2 + 0.4, -1.0, span / 2 + 0.4],
    [-span / 2 - 0.4, -1.0, span / 2 + 0.4],
  ], pal.dark ? 'rgba(18,36,64,0.7)' : 'rgba(224,238,249,0.85)', pal.axis, 1.3);

  const cols = [];
  for (let i = 0; i < d; i++) {
    for (let j = 0; j < d; j++) {
      // Re(rho_ij) = Re(psi_i * conj(psi_j)) damped by vis on off-diagonals
      const ar = cur.state[2 * i], ai = cur.state[2 * i + 1];
      const br = cur.state[2 * j], bi = cur.state[2 * j + 1];
      let val = ar * br + ai * bi;
      if (i === j) val = val * vis + (1 / d) * (1 - vis);
      else val = val * vis;
      const x = -span / 2 + (i + 0.5) * 0.72;
      const z = -span / 2 + (j + 0.5) * 0.72;
      const pr = stage.project(x, -1.0, z);
      cols.push({ i, j, x, z, val, depth: pr ? pr.z : 99 });
    }
  }
  cols.sort((a, b) => b.depth - a.depth);
  for (const c of cols) {
    const h = Math.max(0.05, Math.abs(c.val) * 3.2);
    const isDiag = c.i === c.j;
    const col = isDiag ? pal.primary : (c.val >= 0 ? pal.teal : pal.pink);
    stage.box3D([c.x, -1.0 + h / 2, c.z], 0.46, h, 0.46, hexToRgba(col, isDiag ? 0.85 : 0.72), col);
  }
  for (let i = 0; i < d; i++) {
    const pos = -span / 2 + (i + 0.5) * 0.72;
    const lbl = i.toString(2).padStart(n, '0');
    stage.label3D([pos, -1.02, span / 2 + 0.65], `|${lbl}⟩`, pal.muted, { size: 9.5 });
  }
  stage.label3D([0, 2.55, 0], `Density Matrix Re(ρ) · Off-Diagonal Coherence Visibility = ${(vis * 100).toFixed(0)}%`, pal.text, { bold: true, size: 11.5 });
}

function hexToRgba(color, alpha) {
  if (!color || !color.startsWith('#') || color.length < 7) return `rgba(34,211,238,${alpha})`;
  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
