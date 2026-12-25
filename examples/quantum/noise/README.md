# Noise Modeling & Error Mitigation (25 Quantum Workflows)

> Depolarizing, superconducting, trapped-ion, and neutral-atom noise modeling with Zero-Noise Extrapolation (ZNE) and readout confusion inversion.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q226` | Superconducting Bell-State ZNE | 25 | `line-5` | `superconducting-like` | `qasm2` | [diagram](Q226_superconducting-bell-state-zne.sq) · [rust](Q226_superconducting-bell-state-zne.rs) |
| `Q227` | Trapped-Ion GHZ Coherence Benchmark | 25 | `line-5-directed` | `trapped-ion-like` | `qiskit` | [diagram](Q227_trapped-ion-ghz-coherence-benchmark.sq) · [rust](Q227_trapped-ion-ghz-coherence-benchmark.rs) |
| `Q228` | Neutral-Atom Ising Quench Noise | 25 | `grid-9` | `neutral-atom-like` | `cirq` | [diagram](Q228_neutral-atom-ising-quench-noise.sq) · [rust](Q228_neutral-atom-ising-quench-noise.rs) |
| `Q229` | Depolarizing Grover Amplification Decay | 25 | `line-5` | `light-depolarizing` | `braket` | [diagram](Q229_depolarizing-grover-amplification-decay.sq) · [rust](Q229_depolarizing-grover-amplification-decay.rs) |
| `Q230` | Readout Confusion Matrix Inversion | 25 | `line-5-directed` | `superconducting-like` | `pennylane` | [diagram](Q230_readout-confusion-matrix-inversion.sq) · [rust](Q230_readout-confusion-matrix-inversion.rs) |
| `Q231` | ZNE Folding Bias on QAOA MaxCut | 25 | `grid-9` | `superconducting-like` | `qsharp` | [diagram](Q231_zne-folding-bias-on-qaoa-maxcut.sq) · [rust](Q231_zne-folding-bias-on-qaoa-maxcut.rs) |
| `Q232` | Trapped-Ion QFT Phase Resilience | 25 | `line-5` | `trapped-ion-like` | `quil` | [diagram](Q232_trapped-ion-qft-phase-resilience.sq) · [rust](Q232_trapped-ion-qft-phase-resilience.rs) |
| `Q233` | Neutral-Atom Heisenberg XXZ Stability | 25 | `line-5-directed` | `neutral-atom-like` | `qasm3` | [diagram](Q233_neutral-atom-heisenberg-xxz-stability.sq) · [rust](Q233_neutral-atom-heisenberg-xxz-stability.rs) |
| `Q234` | Noisy UCC-H2 Molecular Energy Drift | 25 | `grid-9` | `superconducting-like` | `qasm2` | [diagram](Q234_noisy-ucc-h2-molecular-energy-drift.sq) · [rust](Q234_noisy-ucc-h2-molecular-energy-drift.rs) |
| `Q235` | Hardware-Efficient Ansatz Noise Floor | 25 | `line-5` | `superconducting-like` | `qiskit` | [diagram](Q235_hardware-efficient-ansatz-noise-floor.sq) · [rust](Q235_hardware-efficient-ansatz-noise-floor.rs) |
| `Q236` | RealAmplitudes Readout Bias Audit | 25 | `line-5-directed` | `trapped-ion-like` | `cirq` | [diagram](Q236_realamplitudes-readout-bias-audit.sq) · [rust](Q236_realamplitudes-readout-bias-audit.rs) |
| `Q237` | CHSH Violation Threshold Under Noise | 25 | `grid-9` | `light-depolarizing` | `braket` | [diagram](Q237_chsh-violation-threshold-under-noise.sq) · [rust](Q237_chsh-violation-threshold-under-noise.rs) |
| `Q238` | W-State Damping Resilience Test | 25 | `line-5` | `neutral-atom-like` | `pennylane` | [diagram](Q238_w-state-damping-resilience-test.sq) · [rust](Q238_w-state-damping-resilience-test.rs) |
| `Q239` | Noisy Quantum Volume Pass/Fail | 25 | `line-5-directed` | `superconducting-like` | `qsharp` | [diagram](Q239_noisy-quantum-volume-pass-fail.sq) · [rust](Q239_noisy-quantum-volume-pass-fail.rs) |
| `Q240` | Mirror-Circuit Fidelity Calibration | 25 | `grid-9` | `trapped-ion-like` | `quil` | [diagram](Q240_mirror-circuit-fidelity-calibration.sq) · [rust](Q240_mirror-circuit-fidelity-calibration.rs) |
| `Q241` | Random Clifford Noise Channel Profile | 25 | `line-5` | `neutral-atom-like` | `qasm3` | [diagram](Q241_random-clifford-noise-channel-profile.sq) · [rust](Q241_random-clifford-noise-channel-profile.rs) |
| `Q242` | Noisy HHL Solution Vector Drift | 25 | `line-5-directed` | `superconducting-like` | `qasm2` | [diagram](Q242_noisy-hhl-solution-vector-drift.sq) · [rust](Q242_noisy-hhl-solution-vector-drift.rs) |
| `Q243` | QSP Filter Passband Under Depolarizing | 25 | `grid-9` | `light-depolarizing` | `qiskit` | [diagram](Q243_qsp-filter-passband-under-depolarizing.sq) · [rust](Q243_qsp-filter-passband-under-depolarizing.rs) |
| `Q244` | Noisy Block-Encoding Normalization | 25 | `line-5` | `superconducting-like` | `cirq` | [diagram](Q244_noisy-block-encoding-normalization.sq) · [rust](Q244_noisy-block-encoding-normalization.rs) |
| `Q245` | Swap-Test Overlap Noise Correction | 25 | `line-5-directed` | `trapped-ion-like` | `braket` | [diagram](Q245_swap-test-overlap-noise-correction.sq) · [rust](Q245_swap-test-overlap-noise-correction.rs) |
| `Q246` | Hadamard-Test Expectation ZNE | 25 | `grid-9` | `superconducting-like` | `pennylane` | [diagram](Q246_hadamard-test-expectation-zne.sq) · [rust](Q246_hadamard-test-expectation-zne.rs) |
| `Q247` | Quantum Walk Coherence Localization | 25 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q247_quantum-walk-coherence-localization.sq) · [rust](Q247_quantum-walk-coherence-localization.rs) |
| `Q248` | Superdense Channel Error Rate Audit | 25 | `line-5-directed` | `superconducting-like` | `quil` | [diagram](Q248_superdense-channel-error-rate-audit.sq) · [rust](Q248_superdense-channel-error-rate-audit.rs) |
| `Q249` | Entanglement Swapping Noise Cascade | 25 | `grid-9` | `light-depolarizing` | `qasm3` | [diagram](Q249_entanglement-swapping-noise-cascade.sq) · [rust](Q249_entanglement-swapping-noise-cascade.rs) |
| `Q250` | QPE Phase-Precision Decoherence Bound | 25 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q250_qpe-phase-precision-decoherence-bound.sq) · [rust](Q250_qpe-phase-precision-decoherence-bound.rs) |
