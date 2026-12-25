# Quantum Error Correction & Fault Tolerance (25 Quantum Workflows)

> Logical error-rate threshold sweeps across repetition, Steane [[7,1,3]], Shor [[9,1,3]], five-qubit, surface, and toric codes with FTQC resource estimation.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q176` | Bit-Flip Repetition Code d=3,5,7 | 22 | `line-5-directed` | `light-depolarizing` | `qasm3` | [diagram](Q176_bit-flip-repetition-code-d-3-5-7.sq) · [rust](Q176_bit-flip-repetition-code-d-3-5-7.rs) |
| `Q177` | Phase-Flip Repetition Code Threshold | 22 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q177_phase-flip-repetition-code-threshold.sq) · [rust](Q177_phase-flip-repetition-code-threshold.rs) |
| `Q178` | Steane [[7,1,3]] Logical |0⟩ Encoding | 22 | `ring-12` | `trapped-ion-like` | `qasm2` | [diagram](Q178_steane-7-1-3-logical-0-encoding.sq) · [rust](Q178_steane-7-1-3-logical-0-encoding.rs) |
| `Q179` | Steane [[7,1,3]] Y-Fault Tolerance | 22 | `line-20` | `neutral-atom-like` | `qiskit` | [diagram](Q179_steane-7-1-3-y-fault-tolerance.sq) · [rust](Q179_steane-7-1-3-y-fault-tolerance.rs) |
| `Q180` | Shor [[9,1,3]] Arbitrary Error Code | 22 | `grid-9` | `light-depolarizing` | `qasm3` | [diagram](Q180_shor-9-1-3-arbitrary-error-code.sq) · [rust](Q180_shor-9-1-3-arbitrary-error-code.rs) |
| `Q181` | Five-Qubit [[5,1,3]] Perfect Code | 22 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q181_five-qubit-5-1-3-perfect-code.sq) · [rust](Q181_five-qubit-5-1-3-perfect-code.rs) |
| `Q182` | Rotated Surface Code d=3,5 Scaling | 22 | `ring-12` | `trapped-ion-like` | `pennylane` | [diagram](Q182_rotated-surface-code-d-3-5-scaling.sq) · [rust](Q182_rotated-surface-code-d-3-5-scaling.rs) |
| `Q183` | Unrotated Surface Code Footprint | 22 | `line-20` | `neutral-atom-like` | `qsharp` | [diagram](Q183_unrotated-surface-code-footprint.sq) · [rust](Q183_unrotated-surface-code-footprint.rs) |
| `Q184` | Toric Code Periodic Boundary Sweep | 22 | `grid-25` | `light-depolarizing` | `quil` | [diagram](Q184_toric-code-periodic-boundary-sweep.sq) · [rust](Q184_toric-code-periodic-boundary-sweep.rs) |
| `Q185` | Superconducting 10⁻³ Threshold Audit | 22 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q185_superconducting-10-threshold-audit.sq) · [rust](Q185_superconducting-10-threshold-audit.rs) |
| `Q186` | Superconducting 10⁻⁴ Ultra-Low Error | 22 | `ring-12` | `trapped-ion-like` | `qasm2` | [diagram](Q186_superconducting-10-ultra-low-error.sq) · [rust](Q186_superconducting-10-ultra-low-error.rs) |
| `Q187` | Trapped-Ion Long-Coherence FTQC Budget | 22 | `line-20` | `neutral-atom-like` | `qiskit` | [diagram](Q187_trapped-ion-long-coherence-ftqc-budget.sq) · [rust](Q187_trapped-ion-long-coherence-ftqc-budget.rs) |
| `Q188` | Neutral-Atom Reconfigurable CSS Sizing | 22 | `grid-25` | `light-depolarizing` | `cirq` | [diagram](Q188_neutral-atom-reconfigurable-css-sizing.sq) · [rust](Q188_neutral-atom-reconfigurable-css-sizing.rs) |
| `Q189` | Repetition Code High-Noise Stress Test | 22 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q189_repetition-code-high-noise-stress-test.sq) · [rust](Q189_repetition-code-high-noise-stress-test.rs) |
| `Q190` | Syndrome Readout-Error Mitigation | 22 | `line-5` | `trapped-ion-like` | `qasm3` | [diagram](Q190_syndrome-readout-error-mitigation.sq) · [rust](Q190_syndrome-readout-error-mitigation.rs) |
| `Q191` | Steane Logical |+⟩ Phase Protection | 22 | `line-20` | `neutral-atom-like` | `qsharp` | [diagram](Q191_steane-logical-phase-protection.sq) · [rust](Q191_steane-logical-phase-protection.rs) |
| `Q192` | Sub-Threshold Error Suppression Ratio | 22 | `grid-25` | `light-depolarizing` | `quil` | [diagram](Q192_sub-threshold-error-suppression-ratio.sq) · [rust](Q192_sub-threshold-error-suppression-ratio.rs) |
| `Q193` | Memory-Channel Idling QEC Audit | 22 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q193_memory-channel-idling-qec-audit.sq) · [rust](Q193_memory-channel-idling-qec-audit.rs) |
| `Q194` | Ancilla Overhead Tradeoff: Steane vs Shor | 22 | `ring-12` | `trapped-ion-like` | `qasm2` | [diagram](Q194_ancilla-overhead-tradeoff-steane-vs-shor.sq) · [rust](Q194_ancilla-overhead-tradeoff-steane-vs-shor.rs) |
| `Q195` | Fault-Tolerant Cryogenic Power Budget | 22 | `line-20` | `neutral-atom-like` | `qiskit` | [diagram](Q195_fault-tolerant-cryogenic-power-budget.sq) · [rust](Q195_fault-tolerant-cryogenic-power-budget.rs) |
| `Q196` | Early-FTQC MegaQuOp Feasibility Study | 22 | `grid-25` | `light-depolarizing` | `cirq` | [diagram](Q196_early-ftqc-megaquop-feasibility-study.sq) · [rust](Q196_early-ftqc-megaquop-feasibility-study.rs) |
| `Q197` | Transversal Hadamard & CNOT Costing | 22 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q197_transversal-hadamard-cnot-costing.sq) · [rust](Q197_transversal-hadamard-cnot-costing.rs) |
| `Q198` | Cosmic-Ray Burst Fault Margin | 22 | `grid-9` | `trapped-ion-like` | `qasm3` | [diagram](Q198_cosmic-ray-burst-fault-margin.sq) · [rust](Q198_cosmic-ray-burst-fault-margin.rs) |
| `Q199` | Five-Qubit Code Transpilation Study | 22 | `line-5` | `neutral-atom-like` | `qasm3` | [diagram](Q199_five-qubit-code-transpilation-study.sq) · [rust](Q199_five-qubit-code-transpilation-study.rs) |
| `Q200` | QEC Standard Interop Export Audit | 22 | `grid-25` | `light-depolarizing` | `quil` | [diagram](Q200_qec-standard-interop-export-audit.sq) · [rust](Q200_qec-standard-interop-export-audit.rs) |
