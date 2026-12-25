# Cryptography, Security & QKD (25 Quantum Workflows)

> BB84 quantum key distribution, CHSH Bell-inequality certification, QRNG entropy, Shor/Simon/Grover cryptanalysis, and post-quantum security checks.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q126` | BB84 QKD Eavesdropper Intercept-Resend | 25 | `ring-12` | `trapped-ion-like` | `pennylane` | [diagram](Q126_bb84-qkd-eavesdropper-intercept-resend.sq) · [rust](Q126_bb84-qkd-eavesdropper-intercept-resend.rs) |
| `Q127` | Device-Independent CHSH Bell Test | 25 | `line-20` | `neutral-atom-like` | `qsharp` | [diagram](Q127_device-independent-chsh-bell-test.sq) · [rust](Q127_device-independent-chsh-bell-test.rs) |
| `Q128` | Quantum Random Number Generator (QRNG) | 25 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q128_quantum-random-number-generator-qrng.sq) · [rust](Q128_quantum-random-number-generator-qrng.rs) |
| `Q129` | Shor N=15 Period-Finding Subcircuit | 25 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q129_shor-n-15-period-finding-subcircuit.sq) · [rust](Q129_shor-n-15-period-finding-subcircuit.rs) |
| `Q130` | Modular Exponentiation (mod 15) Audit | 25 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q130_modular-exponentiation-mod-15-audit.sq) · [rust](Q130_modular-exponentiation-mod-15-audit.rs) |
| `Q131` | Simon Period-Finding Hidden XOR Attack | 25 | `line-20` | `neutral-atom-like` | `qiskit` | [diagram](Q131_simon-period-finding-hidden-xor-attack.sq) · [rust](Q131_simon-period-finding-hidden-xor-attack.rs) |
| `Q132` | Grover Symmetric-Key Exhaustive Search | 25 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q132_grover-symmetric-key-exhaustive-search.sq) · [rust](Q132_grover-symmetric-key-exhaustive-search.rs) |
| `Q133` | Bernstein-Vazirani Linear Mask Recovery | 25 | `line-5` | `superconducting-like` | `braket` | [diagram](Q133_bernstein-vazirani-linear-mask-recovery.sq) · [rust](Q133_bernstein-vazirani-linear-mask-recovery.rs) |
| `Q134` | Deutsch-Jozsa Balanced Oracle Test | 25 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q134_deutsch-jozsa-balanced-oracle-test.sq) · [rust](Q134_deutsch-jozsa-balanced-oracle-test.rs) |
| `Q135` | Hidden-Shift Bent-Function Cryptanalysis | 25 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q135_hidden-shift-bent-function-cryptanalysis.sq) · [rust](Q135_hidden-shift-bent-function-cryptanalysis.rs) |
| `Q136` | Quantum Counting Collision Estimator | 25 | `grid-25` | `light-depolarizing` | `quil` | [diagram](Q136_quantum-counting-collision-estimator.sq) · [rust](Q136_quantum-counting-collision-estimator.rs) |
| `Q137` | Amplitude Amplification Weak-Key Boost | 25 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q137_amplitude-amplification-weak-key-boost.sq) · [rust](Q137_amplitude-amplification-weak-key-boost.rs) |
| `Q138` | Cuccaro Ripple-Carry Adder (ARX Cipher) | 25 | `ring-12` | `trapped-ion-like` | `qasm2` | [diagram](Q138_cuccaro-ripple-carry-adder-arx-cipher.sq) · [rust](Q138_cuccaro-ripple-carry-adder-arx-cipher.rs) |
| `Q139` | Draper QFT-Based Reversible Adder | 25 | `line-20` | `neutral-atom-like` | `qiskit` | [diagram](Q139_draper-qft-based-reversible-adder.sq) · [rust](Q139_draper-qft-based-reversible-adder.rs) |
| `Q140` | Bell-Pair Entanglement Witness Key Check | 25 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q140_bell-pair-entanglement-witness-key-check.sq) · [rust](Q140_bell-pair-entanglement-witness-key-check.rs) |
| `Q141` | GHZ Multipartite Conference Keying | 25 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q141_ghz-multipartite-conference-keying.sq) · [rust](Q141_ghz-multipartite-conference-keying.rs) |
| `Q142` | W-State Loss-Tolerant Secret Sharing | 25 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q142_w-state-loss-tolerant-secret-sharing.sq) · [rust](Q142_w-state-loss-tolerant-secret-sharing.rs) |
| `Q143` | Swap-Test Quantum Fingerprint Auth | 25 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q143_swap-test-quantum-fingerprint-auth.sq) · [rust](Q143_swap-test-quantum-fingerprint-auth.rs) |
| `Q144` | Hadamard-Test Phase Commitment Audit | 25 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q144_hadamard-test-phase-commitment-audit.sq) · [rust](Q144_hadamard-test-phase-commitment-audit.rs) |
| `Q145` | Superdense Key-Tag Transmission | 25 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q145_superdense-key-tag-transmission.sq) · [rust](Q145_superdense-key-tag-transmission.rs) |
| `Q146` | QKD Repeater Entanglement Swapping | 25 | `line-5-directed` | `trapped-ion-like` | `qasm3` | [diagram](Q146_qkd-repeater-entanglement-swapping.sq) · [rust](Q146_qkd-repeater-entanglement-swapping.rs) |
| `Q147` | Random Clifford One-Time-Pad Scrambler | 25 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q147_random-clifford-one-time-pad-scrambler.sq) · [rust](Q147_random-clifford-one-time-pad-scrambler.rs) |
| `Q148` | QFT Periodicity Side-Channel Analysis | 25 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q148_qft-periodicity-side-channel-analysis.sq) · [rust](Q148_qft-periodicity-side-channel-analysis.rs) |
| `Q149` | Superposition Nonce Uniformity Test | 25 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q149_superposition-nonce-uniformity-test.sq) · [rust](Q149_superposition-nonce-uniformity-test.rs) |
| `Q150` | Quantum Volume Trust-Anchor Audit | 25 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q150_quantum-volume-trust-anchor-audit.sq) · [rust](Q150_quantum-volume-trust-anchor-audit.rs) |
