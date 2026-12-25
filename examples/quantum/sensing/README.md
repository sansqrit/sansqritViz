# Semiconductors, Photonics & Quantum Sensing (25 Quantum Workflows)

> Heisenberg-limited phase estimation, entangled metrology, swap-test overlap sensors, and photonics/semiconductor characterization.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q451` | Atomic-Clock QPE Phase Metrology | 25 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q451_atomic-clock-qpe-phase-metrology.sq) · [rust](Q451_atomic-clock-qpe-phase-metrology.rs) |
| `Q452` | Entangled GHZ Magnetic Gradiometer | 25 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q452_entangled-ghz-magnetic-gradiometer.sq) · [rust](Q452_entangled-ghz-magnetic-gradiometer.rs) |
| `Q453` | CHSH Entanglement-Enhanced Radar | 25 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q453_chsh-entanglement-enhanced-radar.sq) · [rust](Q453_chsh-entanglement-enhanced-radar.rs) |
| `Q454` | Mach-Zehnder Swap-Test Interferometer | 25 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q454_mach-zehnder-swap-test-interferometer.sq) · [rust](Q454_mach-zehnder-swap-test-interferometer.rs) |
| `Q455` | NV-Center Magnetometry Hadamard Probe | 25 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q455_nv-center-magnetometry-hadamard-probe.sq) · [rust](Q455_nv-center-magnetometry-hadamard-probe.rs) |
| `Q456` | Gravimeter Iterative-QPE Field Lock | 25 | `grid-9` | `light-depolarizing` | `qasm3` | [diagram](Q456_gravimeter-iterative-qpe-field-lock.sq) · [rust](Q456_gravimeter-iterative-qpe-field-lock.rs) |
| `Q457` | Photonic Loss-Tolerant W-State Sensor | 25 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q457_photonic-loss-tolerant-w-state-sensor.sq) · [rust](Q457_photonic-loss-tolerant-w-state-sensor.rs) |
| `Q458` | QFT Spectral-Line Precision Resolver | 25 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q458_qft-spectral-line-precision-resolver.sq) · [rust](Q458_qft-spectral-line-precision-resolver.rs) |
| `Q459` | IQFT Fluorescence-Lifetime Decoder | 25 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q459_iqft-fluorescence-lifetime-decoder.sq) · [rust](Q459_iqft-fluorescence-lifetime-decoder.rs) |
| `Q460` | Quantum-Walk Plasmonic Transport | 25 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q460_quantum-walk-plasmonic-transport.sq) · [rust](Q460_quantum-walk-plasmonic-transport.rs) |
| `Q461` | QSP Narrowband Optical Filter | 25 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q461_qsp-narrowband-optical-filter.sq) · [rust](Q461_qsp-narrowband-optical-filter.rs) |
| `Q462` | Superconducting Qubit Spin-Echo Mirror | 25 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q462_superconducting-qubit-spin-echo-mirror.sq) · [rust](Q462_superconducting-qubit-spin-echo-mirror.rs) |
| `Q463` | Cryo-CMOS Gate-Error Clifford RB | 25 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q463_cryo-cmos-gate-error-clifford-rb.sq) · [rust](Q463_cryo-cmos-gate-error-clifford-rb.rs) |
| `Q464` | EUV Lithography Mask Phase Check | 25 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q464_euv-lithography-mask-phase-check.sq) · [rust](Q464_euv-lithography-mask-phase-check.rs) |
| `Q465` | Spin-Qubit Exchange-Coupling Sim | 25 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q465_spin-qubit-exchange-coupling-sim.sq) · [rust](Q465_spin-qubit-exchange-coupling-sim.rs) |
| `Q466` | Ising Dipole-Array Sensing Dynamics | 25 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q466_ising-dipole-array-sensing-dynamics.sq) · [rust](Q466_ising-dipole-array-sensing-dynamics.rs) |
| `Q467` | Bell-Pair Fiber Polarisation Sensor | 25 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q467_bell-pair-fiber-polarisation-sensor.sq) · [rust](Q467_bell-pair-fiber-polarisation-sensor.rs) |
| `Q468` | Quantum Volume Processor Acceptance | 25 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q468_quantum-volume-processor-acceptance.sq) · [rust](Q468_quantum-volume-processor-acceptance.rs) |
| `Q469` | Shot-Noise-Limited Amplitude Sensor | 25 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q469_shot-noise-limited-amplitude-sensor.sq) · [rust](Q469_shot-noise-limited-amplitude-sensor.rs) |
| `Q470` | Superdense Photonic Channel Probe | 25 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q470_superdense-photonic-channel-probe.sq) · [rust](Q470_superdense-photonic-channel-probe.rs) |
| `Q471` | Optical-Delay Block-Encoding Model | 25 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q471_optical-delay-block-encoding-model.sq) · [rust](Q471_optical-delay-block-encoding-model.rs) |
| `Q472` | Readout-Calibrated QRNG Diode Check | 25 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q472_readout-calibrated-qrng-diode-check.sq) · [rust](Q472_readout-calibrated-qrng-diode-check.rs) |
| `Q473` | Spin-Chain Variational Sensor Tuning | 25 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q473_spin-chain-variational-sensor-tuning.sq) · [rust](Q473_spin-chain-variational-sensor-tuning.rs) |
| `Q474` | Hardware-Efficient Metrology Ansatz | 25 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q474_hardware-efficient-metrology-ansatz.sq) · [rust](Q474_hardware-efficient-metrology-ansatz.rs) |
| `Q475` | Entanglement-Swapped Sensing Baseline | 25 | `line-5` | `neutral-atom-like` | `qasm3` | [diagram](Q475_entanglement-swapped-sensing-baseline.sq) · [rust](Q475_entanglement-swapped-sensing-baseline.rs) |
