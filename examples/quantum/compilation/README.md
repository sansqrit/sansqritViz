# Quantum Hardware Compilation & Transpilation (25 Quantum Workflows)

> Topology-aware routing, basis-gate lowering (RZ·√X·X·CX/ECR/CZ/iSWAP), optimization levels 0–3, equivalence verification, and 8-SDK code generation.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q201` | Line-5 Basis Lowering (RZ·SX·CX) | 25 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q201_line-5-basis-lowering-rz-sx-cx.sq) · [rust](Q201_line-5-basis-lowering-rz-sx-cx.rs) |
| `Q202` | Directed ECR Coupler Lowering | 25 | `line-5-directed` | `trapped-ion-like` | `qiskit` | [diagram](Q202_directed-ecr-coupler-lowering.sq) · [rust](Q202_directed-ecr-coupler-lowering.rs) |
| `Q203` | Ring-12 Topology SWAP Routing | 25 | `ring-12` | `neutral-atom-like` | `cirq` | [diagram](Q203_ring-12-topology-swap-routing.sq) · [rust](Q203_ring-12-topology-swap-routing.rs) |
| `Q204` | Grid-9 (3×3) CZ Basis Compilation | 25 | `grid-9` | `light-depolarizing` | `qasm2` | [diagram](Q204_grid-9-3-3-cz-basis-compilation.sq) · [rust](Q204_grid-9-3-3-cz-basis-compilation.rs) |
| `Q205` | Grid-25 (5×5) iSWAP Routing Study | 25 | `grid-25` | `superconducting-like` | `braket` | [diagram](Q205_grid-25-5-5-iswap-routing-study.sq) · [rust](Q205_grid-25-5-5-iswap-routing-study.rs) |
| `Q206` | Grid-54 Large-Fabric Lowering | 25 | `grid-54` | `trapped-ion-like` | `pennylane` | [diagram](Q206_grid-54-large-fabric-lowering.sq) · [rust](Q206_grid-54-large-fabric-lowering.rs) |
| `Q207` | Line-20 Heavy-Width Adder Compile | 25 | `line-20` | `neutral-atom-like` | `qsharp` | [diagram](Q207_line-20-heavy-width-adder-compile.sq) · [rust](Q207_line-20-heavy-width-adder-compile.rs) |
| `Q208` | OpenQASM 3.0 Standard Export Gate | 25 | `line-5` | `light-depolarizing` | `qasm3` | [diagram](Q208_openqasm-3-0-standard-export-gate.sq) · [rust](Q208_openqasm-3-0-standard-export-gate.rs) |
| `Q209` | Quil (pyQuil) Native Rigetti Lowering | 25 | `ring-12` | `superconducting-like` | `quil` | [diagram](Q209_quil-pyquil-native-rigetti-lowering.sq) · [rust](Q209_quil-pyquil-native-rigetti-lowering.rs) |
| `Q210` | Qiskit Transpiler Cross-Check | 25 | `grid-9` | `trapped-ion-like` | `qiskit` | [diagram](Q210_qiskit-transpiler-cross-check.sq) · [rust](Q210_qiskit-transpiler-cross-check.rs) |
| `Q211` | Cirq Grid-Qubit Compilation Audit | 25 | `grid-9` | `neutral-atom-like` | `cirq` | [diagram](Q211_cirq-grid-qubit-compilation-audit.sq) · [rust](Q211_cirq-grid-qubit-compilation-audit.rs) |
| `Q212` | PennyLane Differentiable Export | 25 | `line-5` | `light-depolarizing` | `pennylane` | [diagram](Q212_pennylane-differentiable-export.sq) · [rust](Q212_pennylane-differentiable-export.rs) |
| `Q213` | Amazon Braket Cloud Export Gate | 25 | `line-20` | `superconducting-like` | `braket` | [diagram](Q213_amazon-braket-cloud-export-gate.sq) · [rust](Q213_amazon-braket-cloud-export-gate.rs) |
| `Q214` | Q# Fault-Tolerant Resource Export | 25 | `grid-9` | `trapped-ion-like` | `qsharp` | [diagram](Q214_q-fault-tolerant-resource-export.sq) · [rust](Q214_q-fault-tolerant-resource-export.rs) |
| `Q215` | Draper QFT Adder Depth Optimization | 25 | `line-20` | `neutral-atom-like` | `qasm3` | [diagram](Q215_draper-qft-adder-depth-optimization.sq) · [rust](Q215_draper-qft-adder-depth-optimization.rs) |
| `Q216` | ModMul-15 Reversible Gate Synthesis | 25 | `ring-12` | `light-depolarizing` | `qasm3` | [diagram](Q216_modmul-15-reversible-gate-synthesis.sq) · [rust](Q216_modmul-15-reversible-gate-synthesis.rs) |
| `Q217` | Quantum Walk SWAP-Overhead Minimization | 25 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q217_quantum-walk-swap-overhead-minimization.sq) · [rust](Q217_quantum-walk-swap-overhead-minimization.rs) |
| `Q218` | Block-Encoding Gate-Count Lowering | 25 | `line-5` | `trapped-ion-like` | `qasm3` | [diagram](Q218_block-encoding-gate-count-lowering.sq) · [rust](Q218_block-encoding-gate-count-lowering.rs) |
| `Q219` | QSP Single-Qubit Pulse Synthesis | 25 | `line-5` | `neutral-atom-like` | `qasm3` | [diagram](Q219_qsp-single-qubit-pulse-synthesis.sq) · [rust](Q219_qsp-single-qubit-pulse-synthesis.rs) |
| `Q220` | HHL Linear Solver Topology Mapping | 25 | `grid-9` | `light-depolarizing` | `qiskit` | [diagram](Q220_hhl-linear-solver-topology-mapping.sq) · [rust](Q220_hhl-linear-solver-topology-mapping.rs) |
| `Q221` | Swap-Test Multi-Gate Routing Study | 25 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q221_swap-test-multi-gate-routing-study.sq) · [rust](Q221_swap-test-multi-gate-routing-study.rs) |
| `Q222` | Random Clifford Synthesis Compression | 25 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q222_random-clifford-synthesis-compression.sq) · [rust](Q222_random-clifford-synthesis-compression.rs) |
| `Q223` | Mirror-Circuit Compilation Verification | 25 | `ring-12` | `neutral-atom-like` | `qasm3` | [diagram](Q223_mirror-circuit-compilation-verification.sq) · [rust](Q223_mirror-circuit-compilation-verification.rs) |
| `Q224` | Hidden-Shift Oracle Fusion Pass | 25 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q224_hidden-shift-oracle-fusion-pass.sq) · [rust](Q224_hidden-shift-oracle-fusion-pass.rs) |
| `Q225` | Amplitude Amplification Depth Budget | 25 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q225_amplitude-amplification-depth-budget.sq) · [rust](Q225_amplitude-amplification-depth-budget.rs) |
