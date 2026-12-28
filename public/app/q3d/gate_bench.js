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
  {
    id: 'w3',
    name: '3-Qubit W-State (Robust Tripartite Entanglement)',
    qubits: 3,
    zones: [{ label: 'Symmetric Single-Excitation', from: 0, to: 5, color: '#7c3aed' }],
    ops: [
      { gate: 'x', qubits: [0] }, { gate: 'ry', qubits: [1], params: [1.9106] },
      { gate: 'cx', qubits: [1, 0] }, { gate: 'ry', qubits: [2], params: [Math.PI / 2] },
      { gate: 'cx', qubits: [2, 1] }, { gate: 'cx', qubits: [0, 1] },
    ],
    summary: 'Unlike GHZ, tracing out any qubit of a W-state leaves the remaining pair still entangled (Dür et al., PRA 2000).',
  },
  {
    id: 'mermin3',
    name: 'Mermin–Bell 3-Qubit Nonlocality Witness (SupermarQ)',
    qubits: 3,
    zones: [{ label: 'GHZ Prep', from: 0, to: 2, color: '#2563eb' }, { label: 'Y-Y-X Measurement Basis', from: 3, to: 7, color: '#db2777' }],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] },
      { gate: 'sdg', qubits: [0] }, { gate: 'sdg', qubits: [1] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
    ],
    summary: 'SupermarQ hardware benchmark testing deterministic 3-qubit quantum violation of local realism.',
  },
  {
    id: 'dj3',
    name: 'Deutsch–Jozsa Balanced Oracle (3 Qubits)',
    qubits: 3,
    zones: [{ label: 'Prepare |++−⟩', from: 0, to: 3, color: '#2563eb' }, { label: 'Balanced Oracle', from: 4, to: 5, color: '#db2777' }, { label: 'Interference', from: 6, to: 7, color: '#16a34a' }],
    ops: [
      { gate: 'x', qubits: [2] }, { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
      { gate: 'cx', qubits: [0, 2] }, { gate: 'cx', qubits: [1, 2] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
    ],
    summary: 'Distinguishes balanced from constant Boolean functions in 1 quantum query (non-zero output |11⟩ proves balanced).',
  },
  {
    id: 'simon4',
    name: 'Simon Period-Finding Algorithm (4 Qubits, s = 11)',
    qubits: 4,
    zones: [{ label: 'Superposition', from: 0, to: 1, color: '#2563eb' }, { label: '2-to-1 Oracle', from: 2, to: 5, color: '#db2777' }, { label: 'Hadamard Sample', from: 6, to: 7, color: '#16a34a' }],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
      { gate: 'cx', qubits: [0, 2] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [0, 3] }, { gate: 'cx', qubits: [1, 3] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] },
    ],
    summary: 'Exponential query speedup: samples only bitstrings orthogonal to hidden period s = 11 (|00⟩ and |11⟩).',
  },
  {
    id: 'qpe4',
    name: 'Quantum Phase Estimation (4 Qubits — T-Gate Eigenphase 1/8)',
    qubits: 4,
    zones: [{ label: 'Eigenstate |1⟩ + |+++⟩', from: 0, to: 3, color: '#2563eb' }, { label: 'Controlled-U^2k', from: 4, to: 6, color: '#db2777' }, { label: 'Inverse QFT', from: 7, to: 13, color: '#0d9488' }],
    ops: [
      { gate: 'x', qubits: [3] }, { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
      { gate: 'cp', qubits: [0, 3], params: [Math.PI / 4] }, { gate: 'cp', qubits: [1, 3], params: [Math.PI / 2] }, { gate: 'cp', qubits: [2, 3], params: [Math.PI] },
      { gate: 'swap', qubits: [0, 2] }, { gate: 'h', qubits: [0] }, { gate: 'cp', qubits: [0, 1], params: [-Math.PI / 2] },
      { gate: 'h', qubits: [1] }, { gate: 'cp', qubits: [0, 2], params: [-Math.PI / 4] }, { gate: 'cp', qubits: [1, 2], params: [-Math.PI / 2] }, { gate: 'h', qubits: [2] },
    ],
    summary: 'Extracts the T-gate phase φ = 1/8 = 0.001₂ cleanly onto the 3 counting qubits with 100% accuracy.',
  },
  {
    id: 'vqe_h2',
    name: 'VQE H₂ Minimal UCCSD Chemistry Ansatz (2 Qubits)',
    qubits: 2,
    zones: [{ label: 'Hartree–Fock |01⟩', from: 0, to: 0, color: '#2563eb' }, { label: 'Double Excitation exp(iθ Y₀X₁)', from: 1, to: 7, color: '#0d9488' }],
    ops: [
      { gate: 'x', qubits: [0] }, { gate: 'ry', qubits: [0], params: [Math.PI / 2] }, { gate: 'rx', qubits: [1], params: [-Math.PI / 2] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [-0.223] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'ry', qubits: [0], params: [-Math.PI / 2] }, { gate: 'rx', qubits: [1], params: [Math.PI / 2] },
    ],
    summary: 'Prepares the exact Full-CI correlated ground state of molecular Hydrogen (H₂ at 0.74 Å) on 2 tapered qubits.',
  },
  {
    id: 'qaoa_ring4',
    name: 'QAOA MaxCut 4-Node Ring (p=1, Farhi et al.)',
    qubits: 4,
    zones: [{ label: '|++++⟩', from: 0, to: 3, color: '#2563eb' }, { label: 'ZZ Cost Layer', from: 4, to: 15, color: '#db2777' }, { label: 'X Mixer', from: 16, to: 19, color: '#16a34a' }],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] }, { gate: 'h', qubits: [3] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.785] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'cx', qubits: [1, 2] }, { gate: 'rz', qubits: [2], params: [0.785] }, { gate: 'cx', qubits: [1, 2] },
      { gate: 'cx', qubits: [2, 3] }, { gate: 'rz', qubits: [3], params: [0.785] }, { gate: 'cx', qubits: [2, 3] },
      { gate: 'cx', qubits: [3, 0] }, { gate: 'rz', qubits: [0], params: [0.785] }, { gate: 'cx', qubits: [3, 0] },
      { gate: 'rx', qubits: [0], params: [0.785] }, { gate: 'rx', qubits: [1], params: [0.785] },
      { gate: 'rx', qubits: [2], params: [0.785] }, { gate: 'rx', qubits: [3], params: [0.785] },
    ],
    summary: 'Amplifies the alternating MaxCut solutions |0101⟩ and |1010⟩ on a 4-vertex ring graph.',
  },
  {
    id: 'tfim3',
    name: 'Transverse-Field Ising Spin Chain (3q Trotter Dynamics)',
    qubits: 3,
    zones: [{ label: 'Init |+++⟩', from: 0, to: 2, color: '#2563eb' }, { label: 'ZZ Couplings + Transverse X', from: 3, to: 11, color: '#0d9488' }],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.6] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'cx', qubits: [1, 2] }, { gate: 'rz', qubits: [2], params: [0.6] }, { gate: 'cx', qubits: [1, 2] },
      { gate: 'rx', qubits: [0], params: [0.8] }, { gate: 'rx', qubits: [1], params: [0.8] }, { gate: 'rx', qubits: [2], params: [0.8] },
    ],
    summary: 'First-order Trotter–Suzuki evolution of H = J(Z₀Z₁ + Z₁Z₂) + h(X₀ + X₁ + X₂).',
  },
  {
    id: 'cluster4',
    name: '1D Linear Cluster State (4q Measurement-Based QC)',
    qubits: 4,
    zones: [{ label: '|++++⟩', from: 0, to: 3, color: '#2563eb' }, { label: 'CZ Entangling Graph', from: 4, to: 6, color: '#db2777' }],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] }, { gate: 'h', qubits: [3] },
      { gate: 'cz', qubits: [0, 1] }, { gate: 'cz', qubits: [1, 2] }, { gate: 'cz', qubits: [2, 3] },
    ],
    summary: 'Universal resource state for Raussendorf–Briegel one-way measurement-based quantum computing.',
  },
  {
    id: 'ent_swap',
    name: 'Quantum Repeater Entanglement Swapping (4 Qubits)',
    qubits: 4,
    zones: [{ label: 'Two Independent Bell Pairs', from: 0, to: 3, color: '#2563eb' }, { label: 'Bell Swap on Middle Nodes', from: 4, to: 7, color: '#db2777' }],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'h', qubits: [2] }, { gate: 'cx', qubits: [2, 3] },
      { gate: 'cx', qubits: [1, 2] }, { gate: 'h', qubits: [1] }, { gate: 'cx', qubits: [2, 3] }, { gate: 'cz', qubits: [1, 3] },
    ],
    summary: 'Entangles distant outer qubits q[0] and q[3] even though they never interacted directly!',
  },
  {
    id: 'qec_bit3',
    name: '3-Qubit Bit-Flip QEC Code (Encode + Single-Qubit Error)',
    qubits: 3,
    zones: [{ label: 'Prepare Logical |ψ⟩', from: 0, to: 0, color: '#7c3aed' }, { label: 'Redundant Encode', from: 1, to: 2, color: '#2563eb' }, { label: 'Bit-Flip Fault on q[0]', from: 3, to: 3, color: '#dc2626' }],
    ops: [
      { gate: 'ry', qubits: [0], params: [0.95] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [0, 2] },
      { gate: 'x', qubits: [0] },
    ],
    summary: 'Spreads logical state α|0⟩ + β|1⟩ across α|000⟩ + β|111⟩ so a single X error becomes detectable without collapsing |ψ⟩.',
  },
  {
    id: 'qec_phase3',
    name: '3-Qubit Phase-Flip QEC Code (Shor Inner Block)',
    qubits: 3,
    zones: [{ label: 'Logical State', from: 0, to: 0, color: '#7c3aed' }, { label: 'Bit + Hadamard Basis Encode', from: 1, to: 5, color: '#0d9488' }],
    ops: [
      { gate: 'ry', qubits: [0], params: [0.95] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [0, 2] },
      { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'h', qubits: [2] },
    ],
    summary: 'Encodes into α|+++⟩ + β|−−−⟩ so single-qubit Z dephasing errors map to orthogonal syndromes.',
  },
  {
    id: 'hadamard_test',
    name: 'Hadamard Test (Estimate Re⟨ψ|U|ψ⟩ on Ancilla)',
    qubits: 2,
    zones: [{ label: 'Ancilla |+⟩ + Target', from: 0, to: 1, color: '#2563eb' }, { label: 'Controlled Phase', from: 2, to: 2, color: '#db2777' }, { label: 'Readout H', from: 3, to: 3, color: '#16a34a' }],
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 'x', qubits: [1] },
      { gate: 'cp', qubits: [0, 1], params: [1.05] }, { gate: 'h', qubits: [0] },
    ],
    summary: 'Fundamental subroutine of QPE, QSVT and linear-combination-of-unitaries algorithms.',
  },
  {
    id: 'adder4',
    name: 'Quantum Ripple-Carry Full Adder (4 Qubits: 1 + 1 = 10₂)',
    qubits: 4,
    zones: [{ label: 'Load Inputs a=1, b=1', from: 0, to: 1, color: '#7c3aed' }, { label: 'Toffoli Carry + Sum', from: 2, to: 6, color: '#0d9488' }],
    ops: [
      { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] },
      { gate: 'ccx', qubits: [0, 1, 3] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'ccx', qubits: [1, 2, 3] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [0, 1] },
    ],
    summary: 'Reversible quantum arithmetic core used inside Shor’s factoring and modular exponentiation.',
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
 * Draw Mode 3A: Continuous Animated 3D Quantum Optical Bench (SimOli QVL-12 + QuTiP inspired).
 * Supports fractional `stepPos` (0..ops.length) for smooth gliding Bloch spheres, geodesic
 * rotation arcs, QuTiP trajectory trails, laser gate pulses, stage zone carpets, crackling
 * 3D entanglement lightning, live thermal arrow jitter, and 3D probability pillars!
 */
export function drawOpticalBench3D(stage, sim, stepPos, animT, collapsedBits = null, zones = [], uiState = {}) {
  const { selectedOpIdx = -1, hoveredOpIdx = -1, targetQ = 0 } = uiState || {};
  const gateHits = [];
  const railHits = [];
  const { pal } = stage.beginFrame({ time: animT });
  stage.clearParticles();
  stage.clearMesh();
  const n = sim.n;
  const ops = sim.ops;
  const maxS = sim.steps.length - 1;
  const clampedPos = Math.max(0, Math.min(maxS, stepPos));
  const k0 = Math.floor(clampedPos);
  const k1 = Math.min(maxS, k0 + 1);
  const frac = clampedPos - k0;
  // Smooth ease-in-out for geodesic rotation
  const ease = frac * frac * (3 - 2 * frac);
  const s0 = sim.steps[k0];
  const s1 = sim.steps[k1];
  const cur = frac > 0.5 ? s1 : s0;

  const cols = Math.max(4, Math.min(20, ops.length + 1));
  const benchLen = Math.max(7.6, cols * 0.88);
  const railSpan = (n - 1) * 1.48;
  const xStart = -benchLen / 2 + 0.65;
  const xStep = (benchLen - 1.6) / Math.max(1, ops.length);

  // Subtle floor grid & sleek angled optical bench slab
  stage.floorGrid(-1.62, 9, 1.5, pal);
  const slabFill = pal.dark ? 'rgba(15,32,58,0.74)' : 'rgba(222,237,249,0.88)';
  const slabStroke = pal.dark ? 'rgba(56,189,248,0.38)' : 'rgba(3,105,161,0.34)';
  stage.poly3D([
    [-benchLen / 2 - 0.6, -0.82, -railSpan / 2 - 1.05],
    [benchLen / 2 + 1.1, -0.82, -railSpan / 2 - 1.05],
    [benchLen / 2 + 1.1, -0.82, railSpan / 2 + 1.05],
    [-benchLen / 2 - 0.6, -0.82, railSpan / 2 + 1.05],
  ], slabFill, slabStroke, 1.6);

  // Color-coded shaded Stage Zone Carpets (Superposition / Oracle / Diffuser)
  for (const z of (zones || [])) {
    if (z.from >= ops.length) continue;
    const zx1 = xStart + Math.max(0, z.from) * xStep + 0.04;
    const zx2 = xStart + (Math.min(ops.length - 1, z.to) + 1) * xStep - 0.04;
    stage.poly3D([
      [zx1, -0.80, -railSpan / 2 - 0.72],
      [zx2, -0.80, -railSpan / 2 - 0.72],
      [zx2, -0.80, railSpan / 2 + 0.72],
      [zx1, -0.80, railSpan / 2 + 0.72],
    ], hexToRgba(z.color || pal.primary, pal.dark ? 0.16 : 0.12), hexToRgba(z.color || pal.primary, 0.45), 1.1);
    stage.label3D([(zx1 + zx2) / 2, -0.78, -railSpan / 2 - 0.92], z.label, z.color || pal.primary, { bold: true, size: 10 });
  }

  // Smoothly gliding active X coordinate along the bench!
  const activeX = clampedPos <= 0.001
    ? xStart - 0.35
    : xStart + (clampedPos - 0.5) * xStep;

  // Draw glowing qubit rails & animated traveling wave pulses
  for (let q = 0; q < n; q++) {
    const rz = -railSpan / 2 + q * 1.48;
    const isTgt = q === targetQ;
    stage.line3D([-benchLen / 2 - 0.25, -0.78, rz], [benchLen / 2 + 0.25, -0.78, rz], isTgt ? pal.warning : pal.axis, isTgt ? 3.2 : 2.2);
    stage.line3D([-benchLen / 2 - 0.25, -0.78, rz], [activeX, -0.78, rz], pal.primary, 3.0);
    stage.label3D([-benchLen / 2 - 0.88, -0.72, rz], isTgt ? `▶ q[${q}]` : `q[${q}]`, isTgt ? pal.warning : pal.text, { bold: true, size: 12 });
    const pStart = stage.project(-benchLen / 2 - 0.25, -0.78, rz);
    const pEnd = stage.project(benchLen / 2 + 0.25, -0.78, rz);
    if (pStart && pEnd) railHits.push({ qubit: q, x1: pStart.x, y1: pStart.y, x2: pEnd.x, y2: pEnd.y });
    // Multiple animated photon pulses streaming along the active wire
    for (let k = 0; k < 2; k++) {
      const span = Math.max(0.5, activeX + benchLen / 2 + 0.25);
      const px = -benchLen / 2 - 0.25 + ((animT * 2.6 + q * 0.55 + k * span * 0.5) % span);
      if (px <= activeX) stage.sphere3D([px, -0.78, rz], 0.075, pal.primary, { glow: true });
    }
  }

  // Draw 3D Gate Cubes, Entanglement Bridges, & Active Laser Pulse Beam (clickable & editable!)
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const gx = xStart + (i + 0.5) * xStep;
    const distToReg = Math.abs(activeX - gx);
    const isFiring = distToReg < xStep * 0.55 && clampedPos > 0.05;
    const isSel = i === selectedOpIdx;
    const isHov = i === hoveredOpIdx;
    const isPast = i + 0.5 < clampedPos;
    const g = String(op.gate || '').toLowerCase();
    const col = GATE_COLORS[g] || pal.primary;
    const alpha = isSel ? 0.98 : isHov ? 0.94 : isFiring ? 0.94 : isPast ? 0.72 : 0.34;
    const fillHex = hexToRgba(col, alpha);
    const strokeCol = isSel ? '#facc15' : isHov ? '#ffffff' : col;
    const qs = op.qubits || [0];
    const pulseLift = isSel ? 0.14 : isFiring ? 0.07 * Math.sin(animT * 18) : 0;
    const lblText = op.params && op.params.length ? `${g.toUpperCase()}` : g.toUpperCase();

    if (qs.length >= 2) {
      const zMin = -railSpan / 2 + Math.min(...qs) * 1.48;
      const zMax = -railSpan / 2 + Math.max(...qs) * 1.48;
      stage.line3D([gx, -0.52 + pulseLift, zMin], [gx, -0.52 + pulseLift, zMax], strokeCol, isSel || isFiring ? 4.4 : 2.6);
      if (isFiring) {
        stage.lightning3D([gx, -0.35, zMin], [gx, -0.35, zMax], pal.pink, animT, 0.16, 10);
      }
      for (let qi = 0; qi < qs.length; qi++) {
        const qz = -railSpan / 2 + qs[qi] * 1.48;
        const proj = stage.project(gx, -0.52 + pulseLift, qz);
        if (proj) gateHits.push({ opIndex: i, x: proj.x, y: proj.y, r: Math.max(16, Math.min(34, 0.34 * proj.scale)), z: proj.z });
        if (qi < qs.length - 1 && (g === 'cx' || g === 'cz' || g === 'ccx' || g === 'cp')) {
          stage.sphere3D([gx, -0.52 + pulseLift, qz], isSel || isFiring ? 0.18 : 0.12, strokeCol, { glow: isSel || isFiring });
        } else {
          stage.box3D([gx, -0.52 + pulseLift, qz], 0.46, 0.46, 0.46, fillHex, strokeCol, lblText, '#ffffff');
        }
        if (isSel) stage.ring3D([gx, -0.76, qz], 0.38, 'y', '#facc15', 2.4);
        if (isFiring) stage.line3D([gx, -0.30, qz], [activeX, 0.88, qz], col, 2.4, [4, 4]);
      }
    } else {
      const qz = -railSpan / 2 + qs[0] * 1.48;
      const proj = stage.project(gx, -0.52 + pulseLift, qz);
      if (proj) gateHits.push({ opIndex: i, x: proj.x, y: proj.y, r: Math.max(16, Math.min(34, 0.36 * proj.scale)), z: proj.z });
      stage.box3D([gx, -0.52 + pulseLift, qz], 0.48, 0.48, 0.48, fillHex, strokeCol, lblText, '#ffffff');
      if (isSel) stage.ring3D([gx, -0.76, qz], 0.38, 'y', '#facc15', 2.4);
      if (isFiring) stage.line3D([gx, -0.28, qz], [activeX, 0.88, qz], col, 2.8, [4, 3]);
    }
    if (isSel || isHov) {
      const qzTop = -railSpan / 2 + qs[0] * 1.48;
      const tagTxt = isSel ? `Selected #${i + 1}: ${g.toUpperCase()} (Right-click or Del to remove)` : `Click #${i + 1} ${g.toUpperCase()} to edit · Right-click to delete`;
      stage.label3D([gx, -0.02 + pulseLift, qzTop], tagTxt, isSel ? '#facc15' : pal.text, { bold: true, size: 10, pill: pal.dark ? 'rgba(6,15,29,0.86)' : 'rgba(255,255,255,0.92)' });
    }
  }

  // Draw live 3D Translucent Gliding Bloch Spheres with QuTiP Geodesic Trails + Thermal Jitter!
  const blochX = Math.max(-benchLen / 2 + 0.45, Math.min(benchLen / 2 - 0.35, activeX));
  const noiseAmp = Math.max(0, 1 - cur.damp.vis) * 0.22;
  for (let q = 0; q < n; q++) {
    const rz = -railSpan / 2 + q * 1.48;
    const center = [blochX, 0.92, rz];
    const R = 0.60;
    const b0 = s0.bloch[q], b1 = s1.bloch[q];

    // Glowing rail pad + vertical beam stem
    stage.ring3D([blochX, -0.77, rz], 0.28, 'y', pal.primary, 1.8);
    stage.line3D([blochX, -0.77, rz], [blochX, 0.30, rz], pal.primary, 1.5, [3, 3]);

    // Outer translucent Bloch sphere + rainbow/teal equator & polar axis
    stage.sphere3D(center, R, pal.dark ? 'rgba(56,189,248,0.28)' : 'rgba(3,105,161,0.20)', {
      translucent: true, stroke: pal.primary, lineWidth: 1.5,
    });
    stage.ring3D(center, R, 'y', pal.teal, 1.4);
    stage.ring3D(center, R, 'z', pal.axis, 0.9, [3, 3]);
    stage.line3D([center[0], center[1] - R, center[2]], [center[0], center[1] + R, center[2]], pal.axis, 1.0);

    // QuTiP-style glowing 3D historical geodesic trajectory trail across steps 0..k0!
    if (k0 >= 1 && !collapsedBits) {
      const trailPts = [];
      for (let s = 0; s <= k0; s++) {
        const bs = sim.steps[s].bloch[q];
        trailPts.push([center[0] + bs.x * R, center[1] + bs.z * R, center[2] + bs.y * R]);
      }
      stage.curve3D(trailPts, pal.purple, 2.0);
    }

    // Smooth curved Bloch interpolation + live thermal noise jitter
    let vx = b0.x + (b1.x - b0.x) * ease;
    let vy = b0.z + (b1.z - b0.z) * ease; // quantum Z -> visual Y-up
    let vz = b0.y + (b1.y - b0.y) * ease;
    // Preserve unit-arc curvature when rotating between two pure states!
    const rTarget = b0.r + (b1.r - b0.r) * ease;
    const vLen = Math.hypot(vx, vy, vz);
    if (vLen > 0.05 && rTarget > 0.15) {
      const scaleFix = rTarget / vLen;
      vx *= scaleFix; vy *= scaleFix; vz *= scaleFix;
    }
    if (noiseAmp > 0.008 && !collapsedBits) {
      vx += Math.sin(animT * 17 + q * 3.1) * noiseAmp;
      vy += Math.cos(animT * 14 + q * 2.3) * noiseAmp;
      vz += Math.sin(animT * 19 + q * 1.7) * noiseAmp;
    }
    if (collapsedBits) {
      vx = 0; vz = 0; vy = collapsedBits[n - 1 - q] === '1' ? -1 : 1;
    }
    const tip = [center[0] + vx * R, center[1] + vy * R, center[2] + vz * R];
    stage.line3D(center, tip, pal.danger, 3.4);
    stage.sphere3D(tip, 0.09, pal.danger, { glow: true });
    stage.label3D([center[0], center[1] + R + 0.24, center[2]], `q[${q}] · |r|=${rTarget.toFixed(2)}`, pal.text, { size: 10.5, bold: true });
    if (rTarget < 0.72 && !collapsedBits) {
      stage.label3D([center[0], center[1] - R - 0.18, center[2]], b1.idealR < 0.72 ? 'Entangled' : 'Thermal Mix', pal.pink, { size: 10, bold: true });
    }
  }

  // Animated crackling 3D Entanglement Lightning linking entangled Bloch spheres!
  const entangledQs = cur.bloch.map((b, q) => (b.idealR < 0.85 ? q : -1)).filter((q) => q >= 0);
  if (entangledQs.length >= 2 && !collapsedBits) {
    for (let i = 0; i < entangledQs.length - 1; i++) {
      const z1 = -railSpan / 2 + entangledQs[i] * 1.48;
      const z2 = -railSpan / 2 + entangledQs[i + 1] * 1.48;
      stage.lightning3D([blochX, 1.05, z1], [blochX, 1.05, z2], pal.pink, animT + i, 0.24, 14);
    }
  }

  // Live 3D Rising Probability / Amplitude Pillars at the far end of the Optical Bench!
  const numBars = Math.min(8, 1 << n);
  const barX = benchLen / 2 + 0.65;
  const barStepZ = (railSpan + 1.4) / Math.max(1, numBars - 1);
  for (let i = 0; i < numBars; i++) {
    const pInterp = s0.probs[i] + (s1.probs[i] - s0.probs[i]) * ease;
    const bh = Math.max(0.06, pInterp * 2.2);
    const bz = -(railSpan + 1.4) / 2 + i * barStepZ;
    const isPeak = pInterp > 0.45;
    const col = isPeak ? pal.success : pal.primary;
    stage.box3D([barX, -0.80 + bh / 2, bz], 0.34, bh, 0.34, hexToRgba(col, isPeak ? 0.86 : 0.62), col);
    if (pInterp > 0.12) {
      const bs = i.toString(2).padStart(n, '0');
      stage.label3D([barX, -0.72 + bh + 0.18, bz], `|${bs}⟩ ${(pInterp * 100).toFixed(0)}%`, col, { bold: isPeak, size: 9.5 });
    }
  }
  return { gateHits, railHits };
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
 * Draw Mode 3C: Qiskit-style Dual 3D State City — Side-by-Side Real Re(rho) & Imaginary Im(rho)
 * density matrix cityscapes driven directly by true noisy density matrix metrics!
 */
export function drawStateCity3D(stage, sim, stepIdx, metrics = null) {
  const { pal } = stage.beginFrame();
  stage.clearParticles();
  stage.clearMesh();
  const n = Math.min(3, sim.n);
  const cur = sim.steps[Math.min(stepIdx, sim.steps.length - 1)];
  const d = 1 << n;
  const vis = metrics ? metrics.cohVis : cur.damp.vis;
  const cell = d <= 4 ? 0.64 : 0.42;
  const span = d * cell;
  const xGap = span * 0.68 + 0.85;
  stage.floorGrid(-1.1, 6, 1.2, pal);

  const drawPanel = (offsetX, isImag, title) => {
    stage.poly3D([
      [offsetX - span / 2 - 0.3, -1.0, -span / 2 - 0.3],
      [offsetX + span / 2 + 0.3, -1.0, -span / 2 - 0.3],
      [offsetX + span / 2 + 0.3, -1.0, span / 2 + 0.3],
      [offsetX - span / 2 - 0.3, -1.0, span / 2 + 0.3],
    ], pal.dark ? 'rgba(15,32,58,0.74)' : 'rgba(224,238,249,0.88)', pal.axis, 1.2);

    const cols = [];
    for (let i = 0; i < d; i++) {
      for (let j = 0; j < d; j++) {
        let val;
        if (metrics && metrics.d >= d) {
          val = isImag ? metrics.rhoIm[i * metrics.d + j] : metrics.rhoRe[i * metrics.d + j];
        } else {
          const ar = cur.state[2 * i], ai = cur.state[2 * i + 1];
          const br = cur.state[2 * j], bi = cur.state[2 * j + 1];
          if (isImag) val = (i === j ? 0 : (ai * br - ar * bi) * vis);
          else val = i === j ? ((ar * br + ai * bi) * vis + (1 / d) * (1 - vis)) : (ar * br + ai * bi) * vis;
        }
        const x = offsetX - span / 2 + (i + 0.5) * cell;
        const z = -span / 2 + (j + 0.5) * cell;
        const pr = stage.project(x, -1.0, z);
        cols.push({ i, j, x, z, val, depth: pr ? pr.z : 99 });
      }
    }
    cols.sort((a, b) => b.depth - a.depth);
    for (const c of cols) {
      const h = Math.max(0.04, Math.abs(c.val) * 3.0);
      const isDiag = c.i === c.j && !isImag;
      const col = isDiag ? pal.primary : isImag ? (c.val >= 0 ? pal.purple : pal.warning) : (c.val >= 0 ? pal.teal : pal.pink);
      stage.box3D([c.x, -1.0 + h / 2, c.z], cell * 0.72, h, cell * 0.72, hexToRgba(col, isDiag ? 0.88 : 0.74), col);
    }
    for (let i = 0; i < d; i++) {
      const pos = offsetX - span / 2 + (i + 0.5) * cell;
      stage.label3D([pos, -1.02, span / 2 + 0.45], `|${i.toString(2).padStart(n, '0')}⟩`, pal.muted, { size: 8.5 });
    }
    stage.label3D([offsetX, 2.35, 0], title, pal.text, { bold: true, size: 11 });
  };

  drawPanel(-xGap, false, `Re(ρ) · Fidelity = ${metrics ? (metrics.fidelity * 100).toFixed(1) : (vis * 100).toFixed(0)}%`);
  drawPanel(xGap, true, `Im(ρ) · Coherence = ${(vis * 100).toFixed(1)}%`);
}

function hexToRgba(color, alpha) {
  if (!color || !color.startsWith('#') || color.length < 7) return `rgba(34,211,238,${alpha})`;
  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
