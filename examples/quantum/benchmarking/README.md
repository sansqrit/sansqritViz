# Quantum Benchmarking, Verification & Standards (25 Quantum Workflows)

> Cross-hardware Quantum Volume, Clifford RB, Mirror Circuits, compiler equivalence, resource scaling, and multi-SDK standards certification.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q476` | QV-16 (4-Qubit) Acceptance Suite | 25 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q476_qv-16-4-qubit-acceptance-suite.sq) · [rust](Q476_qv-16-4-qubit-acceptance-suite.rs) |
| `Q477` | Clifford RB Layer-Fidelity Profile | 25 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q477_clifford-rb-layer-fidelity-profile.sq) · [rust](Q477_clifford-rb-layer-fidelity-profile.rs) |
| `Q478` | Mirror-Circuit Volumetric Benchmark | 25 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q478_mirror-circuit-volumetric-benchmark.sq) · [rust](Q478_mirror-circuit-volumetric-benchmark.rs) |
| `Q479` | Bell-Test Hardware Sanity Check | 25 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q479_bell-test-hardware-sanity-check.sq) · [rust](Q479_bell-test-hardware-sanity-check.rs) |
| `Q480` | GHZ-3 Parity Cross-Device Audit | 25 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q480_ghz-3-parity-cross-device-audit.sq) · [rust](Q480_ghz-3-parity-cross-device-audit.rs) |
| `Q481` | CHSH Nonlocality Compliance Test | 25 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q481_chsh-nonlocality-compliance-test.sq) · [rust](Q481_chsh-nonlocality-compliance-test.rs) |
| `Q482` | Cross-SDK Export: QASM 3.0 Reference | 25 | `line-5-directed` | `trapped-ion-like` | `qasm3` | [diagram](Q482_cross-sdk-export-qasm-3-0-reference.sq) · [rust](Q482_cross-sdk-export-qasm-3-0-reference.rs) |
| `Q483` | Cross-SDK Export: QASM 2.0 Legacy | 25 | `grid-9` | `neutral-atom-like` | `qasm2` | [diagram](Q483_cross-sdk-export-qasm-2-0-legacy.sq) · [rust](Q483_cross-sdk-export-qasm-2-0-legacy.rs) |
| `Q484` | Cross-SDK Export: Qiskit Parity | 25 | `line-5` | `light-depolarizing` | `qiskit` | [diagram](Q484_cross-sdk-export-qiskit-parity.sq) · [rust](Q484_cross-sdk-export-qiskit-parity.rs) |
| `Q485` | Cross-SDK Export: Cirq Parity | 25 | `line-5-directed` | `superconducting-like` | `cirq` | [diagram](Q485_cross-sdk-export-cirq-parity.sq) · [rust](Q485_cross-sdk-export-cirq-parity.rs) |
| `Q486` | Cross-SDK Export: Braket Parity | 25 | `grid-9` | `trapped-ion-like` | `braket` | [diagram](Q486_cross-sdk-export-braket-parity.sq) · [rust](Q486_cross-sdk-export-braket-parity.rs) |
| `Q487` | Cross-SDK Export: PennyLane Parity | 25 | `line-5` | `neutral-atom-like` | `pennylane` | [diagram](Q487_cross-sdk-export-pennylane-parity.sq) · [rust](Q487_cross-sdk-export-pennylane-parity.rs) |
| `Q488` | Cross-SDK Export: Q# Resource Audit | 25 | `grid-25` | `light-depolarizing` | `qsharp` | [diagram](Q488_cross-sdk-export-q-resource-audit.sq) · [rust](Q488_cross-sdk-export-q-resource-audit.rs) |
| `Q489` | Cross-SDK Export: Quil Rigetti Check | 25 | `grid-9` | `superconducting-like` | `quil` | [diagram](Q489_cross-sdk-export-quil-rigetti-check.sq) · [rust](Q489_cross-sdk-export-quil-rigetti-check.rs) |
| `Q490` | Adder Benchmark: Cuccaro vs Ideal | 25 | `ring-12` | `trapped-ion-like` | `qasm2` | [diagram](Q490_adder-benchmark-cuccaro-vs-ideal.sq) · [rust](Q490_adder-benchmark-cuccaro-vs-ideal.rs) |
| `Q491` | Adder Benchmark: Draper QFT vs Ideal | 25 | `line-20` | `neutral-atom-like` | `qiskit` | [diagram](Q491_adder-benchmark-draper-qft-vs-ideal.sq) · [rust](Q491_adder-benchmark-draper-qft-vs-ideal.rs) |
| `Q492` | Shor-15 Kernel Hardware Feasibility | 25 | `grid-25` | `light-depolarizing` | `cirq` | [diagram](Q492_shor-15-kernel-hardware-feasibility.sq) · [rust](Q492_shor-15-kernel-hardware-feasibility.rs) |
| `Q493` | Amplitude-Estimation Scaling Suite | 25 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q493_amplitude-estimation-scaling-suite.sq) · [rust](Q493_amplitude-estimation-scaling-suite.rs) |
| `Q494` | Quantum-Counting Oracle Stress Test | 25 | `ring-12` | `trapped-ion-like` | `pennylane` | [diagram](Q494_quantum-counting-oracle-stress-test.sq) · [rust](Q494_quantum-counting-oracle-stress-test.rs) |
| `Q495` | HHL Standard Reference Workload | 25 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q495_hhl-standard-reference-workload.sq) · [rust](Q495_hhl-standard-reference-workload.rs) |
| `Q496` | QSP Standard Polynomial Reference | 25 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q496_qsp-standard-polynomial-reference.sq) · [rust](Q496_qsp-standard-polynomial-reference.rs) |
| `Q497` | UCC-H2 Chemistry Reference Workload | 25 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q497_ucc-h2-chemistry-reference-workload.sq) · [rust](Q497_ucc-h2-chemistry-reference-workload.rs) |
| `Q498` | Deutsch-Jozsa Oracle Sanity Suite | 25 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q498_deutsch-jozsa-oracle-sanity-suite.sq) · [rust](Q498_deutsch-jozsa-oracle-sanity-suite.rs) |
| `Q499` | Bernstein-Vazirani Scaling Benchmark | 25 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q499_bernstein-vazirani-scaling-benchmark.sq) · [rust](Q499_bernstein-vazirani-scaling-benchmark.rs) |
| `Q500` | Simon Hidden-Period Suite | 25 | `grid-25` | `light-depolarizing` | `cirq` | [diagram](Q500_simon-hidden-period-suite.sq) · [rust](Q500_simon-hidden-period-suite.rs) |
