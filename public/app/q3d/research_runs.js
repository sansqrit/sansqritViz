/** Bounded research runs for the 3D Lab. Numerical operations execute in the existing Rust process. */
export const RUN_KIND = 'quantum3d-research';
export const BASIS = 'q0 is the least-significant bit. Basis labels read q[n−1] … q0.';
export const LIMITS = Object.freeze({ qubits: 6, gates: 64, shots: 8192 });
export const UNITARY_GATES = Object.freeze({
  id: [1, 0], x: [1, 0], y: [1, 0], z: [1, 0], h: [1, 0], sx: [1, 0], sxdg: [1, 0],
  s: [1, 0], sdg: [1, 0], t: [1, 0], tdg: [1, 0],
  rx: [1, 1], ry: [1, 1], rz: [1, 1], p: [1, 1], u: [1, 3],
  cx: [2, 0], cy: [2, 0], cz: [2, 0], ch: [2, 0], swap: [2, 0], iswap: [2, 0],
  cp: [2, 1], crx: [2, 1], cry: [2, 1], crz: [2, 1],
  rxx: [2, 1], ryy: [2, 1], rzz: [2, 1], rzx: [2, 1],
  ccx: [3, 0], cswap: [3, 0],
});

const gate = (name, ...qubits) => ({ gate: name, qubits });
const pgate = (name, qubits, ...params) => ({ gate: name, qubits, params });

export const CIRCUIT_TEMPLATES = {
  // ── Entanglement, Non-Locality & Graph States ─────────────────────────────
  bell: { group: 'Entanglement & Non-Locality', name: 'Bell pair |Φ+⟩', qubits: 2, ops: [gate('h', 0), gate('cx', 0, 1)] },
  bell_phi_m: { group: 'Entanglement & Non-Locality', name: 'Bell pair |Φ−⟩', qubits: 2, ops: [gate('x', 0), gate('h', 0), gate('cx', 0, 1)] },
  bell_psi_p: { group: 'Entanglement & Non-Locality', name: 'Bell pair |Ψ+⟩', qubits: 2, ops: [gate('h', 0), gate('cx', 0, 1), gate('x', 1)] },
  bell_psi_m: { group: 'Entanglement & Non-Locality', name: 'Bell singlet |Ψ−⟩ (EPR spin-0)', qubits: 2, ops: [gate('x', 0), gate('h', 0), gate('cx', 0, 1), gate('x', 1), gate('z', 1)] },
  phase: { group: 'Entanglement & Non-Locality', name: 'Y-axis eigenstate |+i⟩', qubits: 1, ops: [gate('h', 0), gate('s', 0)] },
  ghz: { group: 'Entanglement & Non-Locality', name: 'GHZ state · 3 qubits', qubits: 3, ops: [gate('h', 0), gate('cx', 0, 1), gate('cx', 1, 2)] },
  ghz4: { group: 'Entanglement & Non-Locality', name: 'GHZ state · 4 qubits (SupermarQ)', qubits: 4, ops: [gate('h', 0), gate('cx', 0, 1), gate('cx', 1, 2), gate('cx', 2, 3)] },
  ghz5: { group: 'Entanglement & Non-Locality', name: 'GHZ state · 5 qubits (Mermin-5)', qubits: 5, ops: [gate('h', 0), gate('cx', 0, 1), gate('cx', 1, 2), gate('cx', 2, 3), gate('cx', 3, 4)] },
  w: { group: 'Entanglement & Non-Locality', name: 'W state · 3 qubits (Dür et al.)', qubits: 3, ops: [gate('x', 0),
    pgate('cry', [0, 1], 2 * Math.acos(1 / Math.sqrt(3))), gate('cx', 1, 0),
    pgate('cry', [1, 2], Math.PI / 2), gate('cx', 2, 1)] },
  w4: { group: 'Entanglement & Non-Locality', name: 'W state · 4 qubits (symmetric)', qubits: 4, ops: [gate('x', 0),
    pgate('cry', [0, 1], 2 * Math.acos(0.5)), gate('cx', 1, 0),
    pgate('cry', [1, 2], 2 * Math.acos(1 / Math.sqrt(3))), gate('cx', 2, 1),
    pgate('cry', [2, 3], Math.PI / 2), gate('cx', 3, 2)] },
  dicke42: { group: 'Entanglement & Non-Locality', name: 'Dicke state |D⁴₂⟩ (2 excitations in 4q)', qubits: 4, ops: [
    gate('x', 0), gate('x', 1),
    pgate('ry', [2], Math.acos(1 / Math.sqrt(3))), gate('cx', 1, 2), pgate('ry', [2], -Math.acos(1 / Math.sqrt(3))), gate('cx', 2, 1),
    gate('cx', 0, 2), pgate('ry', [3], Math.PI / 4), gate('cx', 2, 3), pgate('ry', [3], -Math.PI / 4), gate('cx', 3, 2)] },
  cluster4_1d: { group: 'Entanglement & Non-Locality', name: '1D Linear Cluster State · 4q (MBQC)', qubits: 4, ops: [
    gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3), gate('cz', 0, 1), gate('cz', 1, 2), gate('cz', 2, 3)] },
  graph4_box: { group: 'Entanglement & Non-Locality', name: '2D Box Graph State · 4q (Raussendorf)', qubits: 4, ops: [
    gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3), gate('cz', 0, 1), gate('cz', 1, 2), gate('cz', 2, 3), gate('cz', 3, 0)] },
  mermin3: { group: 'Entanglement & Non-Locality', name: 'Mermin–Bell 3-qubit witness (SupermarQ)', qubits: 3, ops: [
    gate('h', 0), gate('cx', 0, 1), gate('cx', 1, 2), gate('sdg', 0), gate('sdg', 1), gate('h', 0), gate('h', 1), gate('h', 2)] },
  chsh_opt: { group: 'Entanglement & Non-Locality', name: 'CHSH optimal Bell test (S = 2√2)', qubits: 2, ops: [
    gate('h', 0), gate('cx', 0, 1), pgate('ry', [1], -Math.PI / 4)] },
  ame42: { group: 'Entanglement & Non-Locality', name: '4-Qubit Butterfly / Graph-Entangled State', qubits: 4, ops: [
    gate('h', 0), gate('h', 1), gate('cx', 0, 2), gate('cx', 1, 3), gate('cz', 1, 2), gate('cz', 0, 3), gate('h', 2), gate('h', 3)] },

  // ── Canonical Quantum Algorithms (MQT Bench / QASMBench) ──────────────────
  dj3: { group: 'Quantum Algorithms', name: 'Deutsch–Jozsa · 3q balanced oracle', qubits: 3, ops: [
    gate('x', 2), gate('h', 0), gate('h', 1), gate('h', 2), gate('cx', 0, 2), gate('cx', 1, 2), gate('h', 0), gate('h', 1)] },
  bv3: { group: 'Quantum Algorithms', name: 'Bernstein–Vazirani · 4q secret 101', qubits: 4, ops: [
    gate('x', 3), gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3),
    gate('cx', 0, 3), gate('cx', 2, 3), gate('h', 0), gate('h', 1), gate('h', 2)] },
  bv4: { group: 'Quantum Algorithms', name: 'Bernstein–Vazirani · 5q secret 1011', qubits: 5, ops: [
    gate('x', 4), gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3), gate('h', 4),
    gate('cx', 0, 4), gate('cx', 1, 4), gate('cx', 3, 4), gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3)] },
  simon4: { group: 'Quantum Algorithms', name: 'Simon period-finding · 4q (s = 11)', qubits: 4, ops: [
    gate('h', 0), gate('h', 1), gate('cx', 0, 2), gate('cx', 1, 2), gate('cx', 0, 3), gate('cx', 1, 3), gate('h', 0), gate('h', 1)] },
  grover2: { group: 'Quantum Algorithms', name: 'Grover 2-qubit search · |11⟩ (1 round)', qubits: 2, ops: [
    gate('h', 0), gate('h', 1), gate('cz', 0, 1),
    gate('h', 0), gate('h', 1), gate('x', 0), gate('x', 1), gate('cz', 0, 1),
    gate('x', 0), gate('x', 1), gate('h', 0), gate('h', 1)] },
  grover3: { group: 'Quantum Algorithms', name: 'Grover 3-qubit search · |111⟩ (2 rounds)', qubits: 3, ops: [
    gate('h', 0), gate('h', 1), gate('h', 2),
    gate('h', 2), gate('ccx', 0, 1, 2), gate('h', 2),
    gate('h', 0), gate('h', 1), gate('h', 2), gate('x', 0), gate('x', 1), gate('x', 2),
    gate('h', 2), gate('ccx', 0, 1, 2), gate('h', 2),
    gate('x', 0), gate('x', 1), gate('x', 2), gate('h', 0), gate('h', 1), gate('h', 2),
    gate('h', 2), gate('ccx', 0, 1, 2), gate('h', 2),
    gate('h', 0), gate('h', 1), gate('h', 2), gate('x', 0), gate('x', 1), gate('x', 2),
    gate('h', 2), gate('ccx', 0, 1, 2), gate('h', 2),
    gate('x', 0), gate('x', 1), gate('x', 2), gate('h', 0), gate('h', 1), gate('h', 2)] },
  qft3: { group: 'Quantum Algorithms', name: 'Quantum Fourier Transform · 3 qubits', qubits: 3, ops: [
    gate('h', 2), pgate('cp', [1, 2], Math.PI / 2), pgate('cp', [0, 2], Math.PI / 4),
    gate('h', 1), pgate('cp', [0, 1], Math.PI / 2), gate('h', 0), gate('swap', 0, 2)] },
  qft4: { group: 'Quantum Algorithms', name: 'Quantum Fourier Transform · 4q on |1010⟩', qubits: 4, ops: [
    gate('x', 1), gate('x', 3),
    gate('h', 3), pgate('cp', [2, 3], Math.PI / 2), pgate('cp', [1, 3], Math.PI / 4), pgate('cp', [0, 3], Math.PI / 8),
    gate('h', 2), pgate('cp', [1, 2], Math.PI / 2), pgate('cp', [0, 2], Math.PI / 4),
    gate('h', 1), pgate('cp', [0, 1], Math.PI / 2), gate('h', 0), gate('swap', 0, 3), gate('swap', 1, 2)] },
  iqft3: { group: 'Quantum Algorithms', name: 'Inverse QFT · 3q phase decode', qubits: 3, ops: [
    gate('h', 0), gate('h', 1), gate('h', 2), pgate('p', [0], Math.PI / 4), pgate('p', [1], Math.PI / 2), pgate('p', [2], Math.PI),
    gate('swap', 0, 2), gate('h', 0), pgate('cp', [0, 1], -Math.PI / 2), gate('h', 1),
    pgate('cp', [0, 2], -Math.PI / 4), pgate('cp', [1, 2], -Math.PI / 2), gate('h', 2)] },
  qpe3_t: { group: 'Quantum Algorithms', name: 'Quantum Phase Estimation · 3q (T eigenphase 1/8)', qubits: 4, ops: [
    gate('x', 3), gate('h', 0), gate('h', 1), gate('h', 2),
    pgate('cp', [0, 3], Math.PI / 4), pgate('cp', [1, 3], Math.PI / 2), pgate('cp', [2, 3], Math.PI),
    gate('swap', 0, 2), gate('h', 0), pgate('cp', [0, 1], -Math.PI / 2), gate('h', 1),
    pgate('cp', [0, 2], -Math.PI / 4), pgate('cp', [1, 2], -Math.PI / 2), gate('h', 2)] },
  walk: { group: 'Quantum Algorithms', name: 'Coined quantum walk · two steps', qubits: 3, ops: [
    gate('h', 2), gate('ccx', 2, 0, 1), gate('x', 0), gate('x', 2), gate('ccx', 2, 0, 1), gate('x', 2),
    gate('h', 2), gate('ccx', 2, 0, 1), gate('x', 0), gate('x', 2), gate('ccx', 2, 0, 1), gate('x', 2)] },
  swap_test: { group: 'Quantum Algorithms', name: 'SWAP Test · state overlap |⟨ψ|φ⟩|²', qubits: 3, ops: [
    pgate('ry', [1], 0.9), pgate('ry', [2], 0.4), gate('h', 0), gate('cswap', 0, 1, 2), gate('h', 0)] },
  hadamard_test: { group: 'Quantum Algorithms', name: 'Hadamard Test · Re⟨ψ|Rz(0.8)|ψ⟩', qubits: 2, ops: [
    gate('h', 1), gate('h', 0), pgate('crz', [0, 1], 0.8), gate('h', 0)] },

  // ── Communication, Arithmetic & QEC Encoders ──────────────────────────────
  dense: { group: 'Communication, Arithmetic & QEC', name: 'Superdense coding · message 11', qubits: 2, ops: [
    gate('h', 0), gate('cx', 0, 1), gate('x', 0), gate('z', 0), gate('cx', 0, 1), gate('h', 0)] },
  teleport: { group: 'Communication, Arithmetic & QEC', name: 'Unitary teleportation · Ry(π/3)', qubits: 3, ops: [
    pgate('ry', [0], Math.PI / 3), gate('h', 1), gate('cx', 1, 2),
    gate('cx', 0, 1), gate('h', 0), gate('cx', 1, 2), gate('cz', 0, 2)] },
  ent_swap: { group: 'Communication, Arithmetic & QEC', name: 'Entanglement swapping · 4q repeater', qubits: 4, ops: [
    gate('h', 0), gate('cx', 0, 1), gate('h', 2), gate('cx', 2, 3),
    gate('cx', 1, 2), gate('h', 1), gate('cx', 2, 3), gate('cz', 1, 3)] },
  adder4: { group: 'Communication, Arithmetic & QEC', name: 'Quantum Ripple-Carry Full Adder · 4q (1+1)', qubits: 4, ops: [
    gate('x', 0), gate('x', 1), gate('ccx', 0, 1, 3), gate('cx', 0, 1), gate('ccx', 1, 2, 3), gate('cx', 1, 2), gate('cx', 0, 1)] },
  qec_bit3: { group: 'Communication, Arithmetic & QEC', name: '3-Qubit Bit-Flip QEC Encoder + X0 Error', qubits: 3, ops: [
    pgate('ry', [0], 0.85), gate('cx', 0, 1), gate('cx', 0, 2), gate('x', 0)] },
  qec_phase3: { group: 'Communication, Arithmetic & QEC', name: '3-Qubit Phase-Flip QEC Encoder (Shor inner)', qubits: 3, ops: [
    pgate('ry', [0], 0.85), gate('cx', 0, 1), gate('cx', 0, 2), gate('h', 0), gate('h', 1), gate('h', 2)] },
  qec_422: { group: 'Communication, Arithmetic & QEC', name: '[[4,2,2]] Iceberg Error-Detecting Encoder', qubits: 4, ops: [
    pgate('ry', [0], 0.7), pgate('rx', [1], 1.1), gate('h', 3), gate('cx', 3, 2), gate('cx', 3, 1), gate('cx', 3, 0), gate('cx', 0, 2), gate('cx', 1, 2)] },
  qec_513: { group: 'Communication, Arithmetic & QEC', name: '[[5,1,3]] Perfect Laflamme Code Encoder', qubits: 5, ops: [
    pgate('ry', [4], 0.9), gate('z', 4), gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3),
    gate('cz', 0, 4), gate('cz', 1, 4), gate('cz', 2, 4), gate('cz', 3, 4),
    gate('cz', 0, 1), gate('cz', 1, 2), gate('cz', 2, 3), gate('cz', 3, 0),
    gate('h', 4), gate('cz', 0, 4), gate('cz', 2, 4), gate('h', 4)] },

  // ── Variational, Chemistry & Many-Body Physics ────────────────────────────
  vqe_h2: { group: 'Variational, Chemistry & Many-Body', name: 'VQE H₂ Minimal UCCSD Ansatz (2q)', qubits: 2, ops: [
    gate('x', 0), pgate('ry', [0], Math.PI / 2), pgate('rx', [1], -Math.PI / 2),
    gate('cx', 0, 1), pgate('rz', [1], -0.223), gate('cx', 0, 1),
    pgate('ry', [0], -Math.PI / 2), pgate('rx', [1], Math.PI / 2)] },
  vqe_hea4: { group: 'Variational, Chemistry & Many-Body', name: 'VQE Hardware-Efficient Ry–CZ · 4q (2 layers)', qubits: 4, ops: [
    pgate('ry', [0], 0.6), pgate('ry', [1], 1.1), pgate('ry', [2], 0.4), pgate('ry', [3], 0.9),
    gate('cz', 0, 1), gate('cz', 1, 2), gate('cz', 2, 3),
    pgate('ry', [0], -0.5), pgate('ry', [1], 0.7), pgate('ry', [2], 1.2), pgate('ry', [3], -0.3),
    gate('cz', 0, 1), gate('cz', 2, 3)] },
  qaoa_ring4: { group: 'Variational, Chemistry & Many-Body', name: 'QAOA MaxCut · 4-node ring (p=1, Farhi)', qubits: 4, ops: [
    gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3),
    pgate('rzz', [0, 1], 0.785), pgate('rzz', [1, 2], 0.785), pgate('rzz', [2, 3], 0.785), pgate('rzz', [3, 0], 0.785),
    pgate('rx', [0], 0.785), pgate('rx', [1], 0.785), pgate('rx', [2], 0.785), pgate('rx', [3], 0.785)] },
  qaoa_sk4: { group: 'Variational, Chemistry & Many-Body', name: 'QAOA Sherrington–Kirkpatrick · 4q K₄ (SupermarQ)', qubits: 4, ops: [
    gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3),
    pgate('rzz', [0, 1], 0.55), pgate('rzz', [0, 2], -0.55), pgate('rzz', [0, 3], 0.55),
    pgate('rzz', [1, 2], 0.55), pgate('rzz', [1, 3], -0.55), pgate('rzz', [2, 3], 0.55),
    pgate('rx', [0], 0.65), pgate('rx', [1], 0.65), pgate('rx', [2], 0.65), pgate('rx', [3], 0.65)] },
  tfim_trotter4: { group: 'Variational, Chemistry & Many-Body', name: 'Transverse-Field Ising (TFIM) · 4q Trotter', qubits: 4, ops: [
    gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3),
    pgate('rzz', [0, 1], 0.4), pgate('rzz', [1, 2], 0.4), pgate('rzz', [2, 3], 0.4),
    pgate('rx', [0], 0.6), pgate('rx', [1], 0.6), pgate('rx', [2], 0.6), pgate('rx', [3], 0.6),
    pgate('rzz', [0, 1], 0.4), pgate('rzz', [1, 2], 0.4), pgate('rzz', [2, 3], 0.4),
    pgate('rx', [0], 0.6), pgate('rx', [1], 0.6), pgate('rx', [2], 0.6), pgate('rx', [3], 0.6)] },
  heisenberg4: { group: 'Variational, Chemistry & Many-Body', name: 'Heisenberg XXX Spin Chain · 4q Trotter', qubits: 4, ops: [
    gate('x', 0), gate('x', 2),
    pgate('rxx', [0, 1], 0.5), pgate('ryy', [0, 1], 0.5), pgate('rzz', [0, 1], 0.5),
    pgate('rxx', [2, 3], 0.5), pgate('ryy', [2, 3], 0.5), pgate('rzz', [2, 3], 0.5),
    pgate('rxx', [1, 2], 0.5), pgate('ryy', [1, 2], 0.5), pgate('rzz', [1, 2], 0.5)] },
  xy_exchange4: { group: 'Variational, Chemistry & Many-Body', name: 'XY Magnon Spin-Exchange · 4q (iSWAP/Rxx+Ryy)', qubits: 4, ops: [
    gate('x', 0), gate('iswap', 0, 1), pgate('rxx', [1, 2], 0.6), pgate('ryy', [1, 2], 0.6), gate('iswap', 2, 3)] },
  rcs4: { group: 'Variational, Chemistry & Many-Body', name: 'Random Circuit Sampling · 4q √X–CZ (Arute)', qubits: 4, ops: [
    gate('sx', 0), gate('h', 1), gate('t', 2), gate('sx', 3), gate('cz', 0, 1), gate('cz', 2, 3),
    gate('t', 0), gate('sx', 1), gate('sx', 2), gate('h', 3), gate('cz', 1, 2), gate('cz', 0, 3),
    gate('h', 0), gate('t', 1), gate('h', 2), gate('t', 3)] },
  qcnn4: { group: 'Variational, Chemistry & Many-Body', name: 'Quantum CNN (QCNN) · 4q Conv + Pool (Cong)', qubits: 4, ops: [
    pgate('ry', [0], 0.8), pgate('ry', [1], 0.5), pgate('ry', [2], 0.8), pgate('ry', [3], 0.5),
    gate('cx', 0, 1), pgate('rz', [1], 0.4), gate('cx', 2, 3), pgate('rz', [3], 0.4),
    pgate('crz', [0, 1], 0.7), pgate('crz', [2, 3], 0.7), gate('cx', 1, 3), pgate('ry', [3], 0.9)] },
};

export const NOISE_CHANNELS = Object.freeze({
  depolarizing: 'Depolarizing', bit_flip: 'Bit flip', phase_flip: 'Phase flip',
  bit_phase_flip: 'Bit-phase flip', amplitude_damping: 'Amplitude damping', phase_damping: 'Phase damping',
});

export const DYNAMICS_TEMPLATES = {
  // ── Canonical Open-Quantum-System Regimes ─────────────────────────────────
  rabi: { group: 'Canonical Open-System Regimes', name: 'Resonant Rabi oscillation (ideal)', omega: 1, detuning: 0, frequency: 0, time: 12.5663706144, steps: 200, t1: 0, t2: 0, initial: 0 },
  ramsey_detuned: { group: 'Canonical Open-System Regimes', name: 'Detuned damped Rabi (Δ=1.5)', omega: 2, detuning: 1.5, frequency: 0, time: 12, steps: 300, t1: 12, t2: 8, initial: 0 },
  rabi_strong: { group: 'Canonical Open-System Regimes', name: 'Strong-drive dressed Rabi (Ω=12)', omega: 12, detuning: 0, frequency: 0, time: 4, steps: 400, t1: 20, t2: 12, initial: 0 },
  rabi_overdamped: { group: 'Canonical Open-System Regimes', name: 'Overdamped weak-drive Rabi (Ω < 1/T2)', omega: 0.5, detuning: 0, frequency: 0, time: 12, steps: 300, t1: 2, t2: 1, initial: 0 },
  relaxation: { group: 'Canonical Open-System Regimes', name: 'Excited-state T1 relaxation (|1⟩→|0⟩)', omega: 0, detuning: 0, frequency: 0, time: 10, steps: 200, t1: 4, t2: 6, initial: 1 },
  ramsey_fid: { group: 'Canonical Open-System Regimes', name: 'Ramsey detuned coherence decay (T2*=3.5µs)', omega: 2, detuning: 3, frequency: 0, time: 10, steps: 400, t1: 40, t2: 3.5, initial: 0 },
  dephasing: { group: 'Canonical Open-System Regimes', name: 'Pure T2 dephasing (no T1)', omega: 1.2, detuning: 0.4, frequency: 0, time: 10, steps: 240, t1: 0, t2: 3, initial: 0 },
  zeno_freeze: { group: 'Canonical Open-System Regimes', name: 'Quantum Zeno strong-dephasing freeze (T2=0.25µs)', omega: 2, detuning: 0, frequency: 0, time: 6, steps: 300, t1: 0, t2: 0.25, initial: 0 },

  // ── Driven & Floquet Quantum Dynamics ─────────────────────────────────────
  floquet_ac: { group: 'Driven & Floquet Dynamics', name: 'AC-modulated Floquet drive (ω=2.5)', omega: 3, detuning: 0.5, frequency: 2.5, time: 12, steps: 400, t1: 30, t2: 20, initial: 0 },
  floquet_subharmonic: { group: 'Driven & Floquet Dynamics', name: 'Subharmonic parametric Floquet (ω=1.0)', omega: 4, detuning: 2, frequency: 1.0, time: 12, steps: 500, t1: 0, t2: 0, initial: 0 },
  bloch_siegert: { group: 'Driven & Floquet Dynamics', name: 'Ultrastrong Bloch–Siegert modulated drive', omega: 6, detuning: 1, frequency: 3, time: 8, steps: 400, t1: 50, t2: 30, initial: 0 },
  detuned_fast: { group: 'Driven & Floquet Dynamics', name: 'Fast off-resonant Rabi beating (Ω=5, Δ=3)', omega: 5, detuning: 3, frequency: 0, time: 8, steps: 450, t1: 40, t2: 25, initial: 0 },

  // ── Calibrated Hardware Qubit Modalities (2024–2026) ──────────────────────
  ibm_heron: { group: 'Calibrated Hardware Qubits', name: 'IBM Heron r2 Transmon (T1=250µs, T2=150µs)', omega: 1.5, detuning: 0.2, frequency: 0, time: 20, steps: 300, t1: 250, t2: 150, initial: 0 },
  google_willow: { group: 'Calibrated Hardware Qubits', name: 'Google Willow Transmon (T1=70µs, T2=90µs)', omega: 2.0, detuning: 0.15, frequency: 0, time: 16, steps: 300, t1: 70, t2: 90, initial: 0 },
  rigetti_ankaa: { group: 'Calibrated Hardware Qubits', name: 'Rigetti Ankaa-3 Coupler (T1=35µs, T2=25µs)', omega: 1.8, detuning: 0.3, frequency: 0, time: 16, steps: 300, t1: 35, t2: 25, initial: 0 },
  fluxonium: { group: 'Calibrated Hardware Qubits', name: 'Heavy Fluxonium Qubit (T1=800µs, T2=400µs)', omega: 1.2, detuning: 0.1, frequency: 0, time: 25, steps: 300, t1: 800, t2: 400, initial: 0 },
  purcell_cavity: { group: 'Calibrated Hardware Qubits', name: 'Purcell-limited lossy cQED cavity (T1=2.5µs)', omega: 1.5, detuning: 0.5, frequency: 0, time: 10, steps: 250, t1: 2.5, t2: 4, initial: 1 },
  quantinuum_h2: { group: 'Calibrated Hardware Qubits', name: 'Quantinuum H2 Trapped-Ion (T1=5ms, T2=2ms)', omega: 1.0, detuning: 0.05, frequency: 0, time: 25, steps: 300, t1: 5000, t2: 2000, initial: 0 },
  quera_rydberg: { group: 'Calibrated Hardware Qubits', name: 'QuEra Rydberg Tweezer Drive (Ω=8, T2=12µs)', omega: 8.0, detuning: 0.5, frequency: 0, time: 6, steps: 400, t1: 80, t2: 12, initial: 0 },
  silicon_spin: { group: 'Calibrated Hardware Qubits', name: 'Si/SiGe Electron Spin Qubit (T1=1ms, T2=20µs)', omega: 2.5, detuning: 0.4, frequency: 0, time: 14, steps: 350, t1: 1000, t2: 20, initial: 0 },
  diamond_nv: { group: 'Calibrated Hardware Qubits', name: 'Diamond NV⁻ Center 300 K (T1=5ms, T2=100µs)', omega: 1.5, detuning: 0.2, frequency: 0, time: 20, steps: 300, t1: 5000, t2: 100, initial: 0 },
  thermal_300k: { group: 'Calibrated Hardware Qubits', name: 'Unshielded 300 K Thermal Collapse (T2=0.15µs)', omega: 1.0, detuning: 0.5, frequency: 0, time: 3, steps: 250, t1: 0.4, t2: 0.15, initial: 1 },
};

function numberIn(value, min, max, label, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${label} must be ${integer ? 'an integer ' : ''}between ${min} and ${max}.`);
  }
  return value;
}

export function validateCircuit(circuit) {
  if (!circuit || !Array.isArray(circuit.ops)) throw new Error('A circuit with an operations array is required.');
  const qubits = numberIn(circuit.qubits, 1, LIMITS.qubits, 'Qubits', true);
  if (circuit.ops.length > LIMITS.gates) throw new Error(`The snapshot runner accepts at most ${LIMITS.gates} gates.`);
  if (circuit.phase !== undefined && circuit.phase !== 0) {
    throw new Error('The snapshot model currently requires zero circuit-level global phase.');
  }
  const ops = circuit.ops.map((op, i) => {
    const name = String(op?.gate || '').toLowerCase();
    const arity = Object.hasOwn(UNITARY_GATES, name) ? UNITARY_GATES[name] : null;
    const label = `Gate ${i + 1} (${name || 'unnamed'})`;
    if (!arity || op.cond || op.condition || op.clbits?.length) {
      throw new Error(`${label} is outside the unitary snapshot model. Use the Circuit Composer for measurements, reset or classical control.`);
    }
    if (!Array.isArray(op.qubits) || op.qubits.length !== arity[0] || new Set(op.qubits).size !== arity[0]) {
      throw new Error(`${label} needs ${arity[0]} distinct wire(s).`);
    }
    const wires = op.qubits.map(q => numberIn(q, 0, qubits - 1, label + ' wire', true));
    const params = op.params ?? [];
    if (!Array.isArray(params) || params.length !== arity[1] || !params.every(Number.isFinite)) {
      throw new Error(`${label} needs ${arity[1]} finite parameter(s) in radians.`);
    }
    return { gate: name, qubits: wires, ...(params.length ? { params: [...params] } : {}) };
  });
  return { name: String(circuit.name || 'Untitled circuit').slice(0, 100), qubits, clbits: qubits, ops };
}

export function dynamicsArgs(input) {
  const t1 = numberIn(input.t1, 0, 10000, 'T1');
  const t2 = numberIn(input.t2, 0, 10000, 'T2');
  if (t1 && t2 > 2 * t1) throw new Error('T2 cannot exceed twice T1 for this Lindblad model.');
  const omega = numberIn(input.omega, -100, 100, 'Drive Ω');
  const detuning = numberIn(input.detuning, -100, 100, 'Detuning Δ');
  const frequency = numberIn(input.frequency, 0, 100, 'Drive modulation');
  const time = numberIn(input.time, 0.001, 1000, 'Duration');
  const steps = numberIn(input.steps, 100, 2000, 'RK4 steps', true);
  const rate = Math.max(Math.abs(omega) + Math.abs(detuning), frequency, t1 ? 1 / t1 : 0, t2 ? 1 / t2 : 0);
  if ((time / steps) * rate > 0.2) throw new Error('The time step is too large for the fastest model rate. Increase RK4 steps or shorten the duration.');
  return {
    qubits: 1, method: 'lindblad', hamiltonian: { Z: detuning / 2 }, drive: { X: omega / 2 },
    drive_frequency: frequency, initial_state: numberIn(input.initial, 0, 1, 'Initial basis state', true),
    time, steps, t1, t2,
  };
}

export function amplitudeRows(amplitudes, qubits) {
  if (!Array.isArray(amplitudes) || amplitudes.length !== 2 * 2 ** qubits || !amplitudes.every(Number.isFinite)) {
    throw new Error('The native statevector has the wrong dimensions or contains non-finite values.');
  }
  return Array.from({ length: 2 ** qubits }, (_, i) => {
    const [re, im] = amplitudes.slice(2 * i, 2 * i + 2);
    const probability = re * re + im * im;
    return { basis: i.toString(2).padStart(qubits, '0'), re, im, probability, phase: probability > 0 ? Math.atan2(im, re) : null };
  });
}

export function reducedQubit(amplitudes, qubits, selection) {
  numberIn(selection, 0, qubits - 1, 'Selected wire', true);
  const rows = amplitudeRows(amplitudes, qubits);
  const mask = 1 << selection;
  let p0 = 0, p1 = 0, re = 0, im = 0;
  for (let i = 0; i < rows.length; i++) {
    if (i & mask) continue;
    const a = rows[i], b = rows[i | mask];
    p0 += a.probability;
    p1 += b.probability;
    re += a.re * b.re + a.im * b.im;
    im += a.im * b.re - a.re * b.im;
  }
  const bloch = [2 * re, -2 * im, p0 - p1];
  const radius = Math.hypot(...bloch);
  const eigenvalues = [(p0 + p1 + radius) / 2, Math.max(0, (p0 + p1 - radius) / 2)];
  return {
    bloch, radius, eigenvalues, trace: p0 + p1,
    rho: [[[p0, 0], [re, im]], [[re, -im], [p1, 0]]],
    purity: p0 * p0 + p1 * p1 + 2 * (re * re + im * im),
    entropy: -eigenvalues.reduce((sum, p) => p > 0 ? sum + p * Math.log2(p) : sum, 0),
  };
}

/** Exact 2-qubit partial trace ρ_ab for any distinct pair (qa, qb) in a 2–6 qubit statevector. */
export function reducedTwoQubit(amplitudes, qubits, qa, qb) {
  if (qubits < 2) throw new Error('Two-qubit subsystem reduction requires at least two qubits.');
  numberIn(qa, 0, qubits - 1, 'First subsystem wire', true);
  numberIn(qb, 0, qubits - 1, 'Second subsystem wire', true);
  if (qa === qb) throw new Error('Select two distinct subsystem wires.');
  amplitudeRows(amplitudes, qubits);
  const re = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const im = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const nStates = 1 << qubits;
  const maskA = 1 << qa, maskB = 1 << qb;
  for (let i = 0; i < nStates; i++) {
    const ba = (i & maskA) ? 1 : 0, bb = (i & maskB) ? 1 : 0;
    const rowIdx = (ba << 1) | bb;
    const env = i & ~(maskA | maskB);
    const ar = amplitudes[2 * i], ai = amplitudes[2 * i + 1];
    for (let colIdx = 0; colIdx < 4; colIdx++) {
      const j = env | ((colIdx & 2) ? maskA : 0) | ((colIdx & 1) ? maskB : 0);
      const br = amplitudes[2 * j], bi = amplitudes[2 * j + 1];
      re[rowIdx][colIdx] += ar * br + ai * bi;
      im[rowIdx][colIdx] += ai * br - ar * bi;
    }
  }
  const trace = re[0][0] + re[1][1] + re[2][2] + re[3][3];
  let purity = 0;
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) purity += re[r][c] * re[r][c] + im[r][c] * im[r][c];
  return { qa, qb, re, im, trace, purity };
}

/** Generate a standalone, formula-safe, offline HTML publication report for a verified Research Studio run. */
export function buildResearchHtmlReport(run, checkpointIdx = null) {
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const { manifest, snapshots, artifacts } = run.result;
  const idx = checkpointIdx === null ? snapshots.length - 1 : Math.max(0, Math.min(snapshots.length - 1, checkpointIdx));
  const isCircuit = manifest.input.kind === 'circuit';
  let bodyTable = '';
  if (isCircuit) {
    const rows = amplitudeRows(snapshots[idx].amplitudes, manifest.input.circuit.qubits);
    bodyTable = `<h2>Statevector Checkpoint ${idx} / ${snapshots.length - 1}</h2>
      <table><thead><tr><th>Basis</th><th>Real</th><th>Imaginary</th><th>Probability</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>|${esc(r.basis)}⟩</td><td>${r.re.toPrecision(6)}</td><td>${r.im.toPrecision(6)}</td><td>${r.probability.toPrecision(6)}</td></tr>`).join('')}
      </tbody></table>
      <h2>OpenQASM 3.0</h2><pre>${esc(artifacts.qasm)}</pre>`;
  } else {
    bodyTable = `<h2>Lindblad Dynamics Time Series (${snapshots.length} checkpoints)</h2>
      <p>Final trace: ${artifacts.refined.trace.toPrecision(6)} · Final step-refinement Δ⟨Z⟩: ${artifacts.finalZDifference.toExponential(3)}</p>
      <table><thead><tr><th>Checkpoint</th><th>Time (µs)</th><th>⟨Z⟩</th><th>P(|1⟩)</th><th>Purity</th></tr></thead><tbody>
      ${snapshots.filter((_, i) => i % Math.max(1, Math.floor(snapshots.length / 40)) === 0 || i === snapshots.length - 1)
        .map(r => `<tr><td>${r.sequence}</td><td>${r.time.value.toPrecision(5)}</td><td>${r.z.toPrecision(6)}</td><td>${((1 - r.z) / 2).toPrecision(6)}</td><td>${r.purity.toPrecision(6)}</td></tr>`).join('')}
      </tbody></table>`;
  }
  const noteBlock = manifest.note ? `<h2>Researcher Note</h2><p>${esc(manifest.note)}</p>` : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(run.name)} — Sansqrit Visual Report</title>
<style>body{font-family:system-ui,sans-serif;max-width:920px;margin:28px auto;padding:0 18px;color:#0f172a;line-height:1.5}
h1,h2{margin-top:22px}table{border-collapse:collapse;width:100%;font-size:13px;font-family:ui-monospace,monospace}
th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}th{background:#f1f5f9}
pre{background:#f8fafc;border:1px solid #cbd5e1;padding:10px;border-radius:6px;overflow:auto;font-size:12px}
.meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 16px;background:#f8fafc;border:1px solid #cbd5e1;padding:12px;border-radius:8px;font-size:13px}</style></head>
<body><h1>${esc(run.name)}</h1>
<div class="meta">
  <div><strong>Run ID:</strong> ${esc(run.id)}</div><div><strong>Backend:</strong> ${esc(manifest.backend)}</div>
  <div><strong>Engine:</strong> ${esc(manifest.engineVersion || 'Rust')}</div><div><strong>Completed:</strong> ${esc(manifest.completedAt)}</div>
  <div><strong>Experiment Hash:</strong> ${esc(manifest.experimentVersion)}</div><div><strong>Payload Checksum:</strong> ${esc(manifest.payloadChecksum)}</div>
</div>${noteBlock}
<h2>Model Assumptions &amp; Warnings</h2><ul>${(manifest.warnings || []).map(w => `<li>${esc(w)}</li>`).join('')}</ul>
${bodyTable}</body></html>`;
}

export function zzCorrelations(amplitudes, qubits) {
  const rows = amplitudeRows(amplitudes, qubits);
  const values = rows.map((row, i) => ({
    p: row.probability, z: Array.from({ length: qubits }, (_, q) => i & (1 << q) ? -1 : 1),
  }));
  const means = Array.from({ length: qubits }, (_, q) => values.reduce((sum, row) => sum + row.p * row.z[q], 0));
  const correlations = [];
  for (let a = 0; a < qubits; a++) {
    for (let b = a + 1; b < qubits; b++) {
      const zz = values.reduce((sum, row) => sum + row.p * row.z[a] * row.z[b], 0);
      correlations.push({ a, b, zz, connected: zz - means[a] * means[b] });
    }
  }
  return correlations;
}

export async function callNative(api, operation, args) {
  const response = await api.post('/api/v4/engine/' + operation, args);
  if (!response?.result) throw new Error('The native engine did not return a result.');
  return response.result;
}

export async function sha256(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

export async function verifyResearchRun(run) {
  const { manifest, snapshots, artifacts } = run?.result || {};
  if (run?.kind !== RUN_KIND || manifest?.schemaVersion !== 1 || manifest.runId !== run.id ||
      !Array.isArray(snapshots) || !snapshots.length || snapshots.some((s, i) => s.sequence !== i)) {
    throw new Error('The saved run is incomplete or its checkpoint sequence is invalid.');
  }
  if (manifest.experimentVersion !== await sha256(manifest.input) ||
      manifest.payloadChecksum !== await sha256({ manifest: { ...manifest, payloadChecksum: undefined }, snapshots, artifacts })) {
    throw new Error('The saved run checksum does not match. Its scientific data cannot be loaded.');
  }
  return run;
}

export async function executeResearchRun(api, draft, appVersion, progress, signal, onCheckpoint) {
  const checkActive = () => { signal?.throwIfAborted(); };
  const runId = 'q3d_' + globalThis.crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  let input, snapshots, artifacts, backend, engineVersion, seed, shots, exact, warnings, experimentVersion;
  if (draft.kind === 'circuit') {
    const circuit = validateCircuit(draft.circuit);
    shots = numberIn(draft.shots, 1, LIMITS.shots, 'Shots', true);
    seed = numberIn(draft.seed, 0, 4294967295, 'Seed', true);
    const noise = numberIn(draft.noise, 0, 0.2, 'Noise probability');
    const noiseChannel = draft.noiseChannel ?? 'depolarizing';
    if (!Object.hasOwn(NOISE_CHANNELS, noiseChannel)) throw new Error('Select a supported noise channel.');
    input = { kind: 'circuit', circuit, shots, seed, noise, noiseChannel };
    experimentVersion = await sha256(input);
    checkActive();
    progress('Validating and exporting OpenQASM 3');
    const qasm = await callNative(api, 'export_circuit', { format: 'qasm3', circuit });
    engineVersion = qasm.manifest?.engine;
    snapshots = [];
    for (let step = 0; step <= circuit.ops.length; step++) {
      checkActive();
      progress(`Computing state checkpoint ${step + 1} of ${circuit.ops.length + 1}`);
      const state = await callNative(api, 'statevector', { circuit: { ...circuit, ops: circuit.ops.slice(0, step) } });
      const norm = amplitudeRows(state.amplitudes, circuit.qubits).reduce((sum, row) => sum + row.probability, 0);
      if (Math.abs(norm - 1) > 1e-9) throw new Error(`Checkpoint ${step} failed normalization (sum ${norm}).`);
      snapshots.push({ sequence: step, time: { value: step, unit: 'gate index' }, recordedAt: new Date().toISOString(),
        operation: circuit.ops[step - 1]?.gate ?? null, amplitudes: state.amplitudes, norm, engineMs: state.ms });
      checkActive();
      onCheckpoint?.({ schemaVersion: 1, runId, experimentVersion, sequence: step, total: circuit.ops.length + 1,
        recordedAt: snapshots[step].recordedAt, time: snapshots[step].time, operation: snapshots[step].operation, norm });
      backend = state.backend;
    }
    checkActive();
    progress('Sampling the final state');
    const sampled = await callNative(api, 'sample', { circuit, seed, shots });
    let noisy = null;
    if (noise) {
      checkActive();
      progress('Computing the noisy final density summary');
      noisy = await callNative(api, 'density', { circuit, noise: { [noiseChannel]: noise } });
      if (!Number.isFinite(noisy.trace) || Math.abs(noisy.trace - 1) > 1e-9) throw new Error('The noisy density run failed its trace check.');
    }
    artifacts = { qasm: qasm.text, sampling: sampled, noisy };
    exact = true;
    warnings = ['Circuit checkpoints are ideal floating-point states. Counts are sampled at the final checkpoint.', 'A reduced one-qubit state omits global correlations.', ...(noise ? [NOISE_CHANNELS[noiseChannel] + ' is applied after each gate to its participating qubits. The engine returns up to 32 noisy outcomes.'] : [])];
  } else if (draft.kind === 'dynamics') {
    const args = dynamicsArgs(draft.dynamics);
    input = { kind: 'dynamics', name: draft.dynamics.name, args };
    experimentVersion = await sha256(input);
    checkActive();
    progress('Integrating the Lindblad model with fixed-step RK4');
    const native = await callNative(api, 'function_catalog', { get: 'open_system' });
    engineVersion = native.version;
    checkActive();
    const coarse = await callNative(api, 'open_system', args);
    checkActive();
    progress('Repeating the solve at half the integration step');
    const refinedArgs = { ...args, steps: args.steps * 2 };
    const refined = await callNative(api, 'open_system', refinedArgs);
    if (!Array.isArray(coarse.series) || !Number.isFinite(coarse.series.at(-1)?.z?.[0]) ||
      !Number.isFinite(refined.trace) || Math.abs(refined.trace - 1) > 1e-8 ||
      !Array.isArray(refined.series) || !refined.series.length ||
      !refined.series.every(row => Number.isFinite(row.t) && Number.isFinite(row.z?.[0]) &&
        Math.abs(row.z[0]) <= 1 + 1e-8 && Number.isFinite(row.purity) && row.purity >= 0.5 - 1e-8 && row.purity <= 1 + 1e-8)) {
      throw new Error('The refined solver output failed trace or one-qubit observable bounds.');
    }
    snapshots = refined.series.map((row, sequence) => ({ sequence, time: { value: row.t, unit: 'µs' },
      recordedAt: new Date().toISOString(), z: row.z[0], purity: row.purity }));
    const finalZDifference = Math.abs(coarse.series.at(-1).z[0] - snapshots.at(-1).z);
    artifacts = { coarse, refined, refinedArgs, finalZDifference };
    backend = 'Rust open_system · Lindblad RK4';
    exact = false;
    warnings = ['Numerical integration with ℏ = 1. Frequencies are angular rates in rad/µs.', 'The refinement difference is for final ⟨Z⟩. It is not a global error bound.', 'This engine returns ⟨Z⟩ and purity at each checkpoint, with no transverse components or full density matrix.'];
  } else {
    throw new Error('Select a supported research workflow.');
  }
  checkActive();
  const note = String(draft.note || '').trim().slice(0, 600);
  const manifest = {
    schemaVersion: 1, runId, experimentVersion, input, backend, engineVersion: engineVersion ?? null, appVersion,
    precision: 'float64', runtime: { platform: globalThis.navigator?.platform || null }, representation: input.kind === 'circuit' ? 'complex128 statevector' : 'Lindblad observables',
    basisOrder: BASIS, startedAt, completedAt: new Date().toISOString(), durationMs: performance.now() - started,
    seed: seed ?? null, shots: shots ?? null, exact, warnings, ...(note ? { note } : {}),
  };
  manifest.payloadChecksum = await sha256({ manifest, snapshots, artifacts });
  checkActive();
  const name = input.kind === 'circuit' ? input.circuit.name : input.name;
  return { id: runId, kind: RUN_KIND, name, status: 'completed', backend, engine: 'rust', exact,
    startedAt, durationMs: manifest.durationMs, seed, shots, summary: `${snapshots.length} checkpoints`,
    source: { path: '#/quantum3d' }, result: { manifest, snapshots, artifacts } };
}
