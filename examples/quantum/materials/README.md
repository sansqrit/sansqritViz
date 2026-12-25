# Condensed Matter & Materials Science (25 Quantum Workflows)

> Digital quantum simulation of Ising/Heisenberg spin lattices, Trotterized quench dynamics, phase transitions, and topological order.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q076` | 1D Transverse-Field Ising Quench | 25 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q076_1d-transverse-field-ising-quench.sq) · [rust](Q076_1d-transverse-field-ising-quench.rs) |
| `Q077` | Critical Point TFIM (J=h=1.0) Dynamics | 25 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q077_critical-point-tfim-j-h-1-0-dynamics.sq) · [rust](Q077_critical-point-tfim-j-h-1-0-dynamics.rs) |
| `Q078` | Heisenberg XXZ Néel State Relaxation | 25 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q078_heisenberg-xxz-n-el-state-relaxation.sq) · [rust](Q078_heisenberg-xxz-n-el-state-relaxation.rs) |
| `Q079` | Heisenberg Domain-Wall Melting | 25 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q079_heisenberg-domain-wall-melting.sq) · [rust](Q079_heisenberg-domain-wall-melting.rs) |
| `Q080` | Periodic Ising Ring Entanglement Spread | 25 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q080_periodic-ising-ring-entanglement-spread.sq) · [rust](Q080_periodic-ising-ring-entanglement-spread.rs) |
| `Q081` | Magnon Dispersion Spectral Estimation | 25 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q081_magnon-dispersion-spectral-estimation.sq) · [rust](Q081_magnon-dispersion-spectral-estimation.rs) |
| `Q082` | Inverse QFT Momentum-Space Readout | 25 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q082_inverse-qft-momentum-space-readout.sq) · [rust](Q082_inverse-qft-momentum-space-readout.rs) |
| `Q083` | Spin-Glass Ground-State QAOA Proxy | 25 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q083_spin-glass-ground-state-qaoa-proxy.sq) · [rust](Q083_spin-glass-ground-state-qaoa-proxy.rs) |
| `Q084` | Superconductor Cooper-Pair Entanglement | 25 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q084_superconductor-cooper-pair-entanglement.sq) · [rust](Q084_superconductor-cooper-pair-entanglement.rs) |
| `Q085` | Multipartite GHZ Magnetization Witness | 25 | `line-5` | `superconducting-like` | `braket` | [diagram](Q085_multipartite-ghz-magnetization-witness.sq) · [rust](Q085_multipartite-ghz-magnetization-witness.rs) |
| `Q086` | W-State Single-Excitation Spinon | 25 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q086_w-state-single-excitation-spinon.sq) · [rust](Q086_w-state-single-excitation-spinon.rs) |
| `Q087` | Zeeman Phase-Shift Magnetometry | 25 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q087_zeeman-phase-shift-magnetometry.sq) · [rust](Q087_zeeman-phase-shift-magnetometry.rs) |
| `Q088` | Frustrated Lattice Quantum Walk | 25 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q088_frustrated-lattice-quantum-walk.sq) · [rust](Q088_frustrated-lattice-quantum-walk.rs) |
| `Q089` | Hubbard Impurity Spectral Function | 25 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q089_hubbard-impurity-spectral-function.sq) · [rust](Q089_hubbard-impurity-spectral-function.rs) |
| `Q090` | Fermi-Surface State Overlap Probe | 25 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q090_fermi-surface-state-overlap-probe.sq) · [rust](Q090_fermi-surface-state-overlap-probe.rs) |
| `Q091` | Topological Edge-Mode Parity Witness | 25 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q091_topological-edge-mode-parity-witness.sq) · [rust](Q091_topological-edge-mode-parity-witness.rs) |
| `Q092` | Spin-Chain Thermalization Eigenstate | 25 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q092_spin-chain-thermalization-eigenstate.sq) · [rust](Q092_spin-chain-thermalization-eigenstate.rs) |
| `Q093` | Quantum Annealing Schedule Benchmark | 25 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q093_quantum-annealing-schedule-benchmark.sq) · [rust](Q093_quantum-annealing-schedule-benchmark.rs) |
| `Q094` | Antiferromagnetic Dimer Gap Check | 25 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q094_antiferromagnetic-dimer-gap-check.sq) · [rust](Q094_antiferromagnetic-dimer-gap-check.rs) |
| `Q095` | Kondo Screening Length Proxy | 25 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q095_kondo-screening-length-proxy.sq) · [rust](Q095_kondo-screening-length-proxy.rs) |
| `Q096` | Band-Structure Block-Encoded Matrix | 25 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q096_band-structure-block-encoded-matrix.sq) · [rust](Q096_band-structure-block-encoded-matrix.rs) |
| `Q097` | Polynomial Spectral Filter (QSP) | 25 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q097_polynomial-spectral-filter-qsp.sq) · [rust](Q097_polynomial-spectral-filter-qsp.rs) |
| `Q098` | Lattice Linear-Response Solver (HHL) | 25 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q098_lattice-linear-response-solver-hhl.sq) · [rust](Q098_lattice-linear-response-solver-hhl.rs) |
| `Q099` | 2D Spin-Plaquette Variational State | 25 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q099_2d-spin-plaquette-variational-state.sq) · [rust](Q099_2d-spin-plaquette-variational-state.rs) |
| `Q100` | Solid-State Qubit Phonon Decoherence | 25 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q100_solid-state-qubit-phonon-decoherence.sq) · [rust](Q100_solid-state-qubit-phonon-decoherence.rs) |
