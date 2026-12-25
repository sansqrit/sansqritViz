# Linear Algebra, PDEs & Scientific Computing (25 Quantum Workflows)

> HHL linear solvers, QSP, block encoding, QFT/IQFT spectral methods, QPE eigenvalue estimation, and quantum-walk PDE proxies.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q251` | HHL 2×2 Linear-System Solver | 25 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q251_hhl-2-2-linear-system-solver.sq) · [rust](Q251_hhl-2-2-linear-system-solver.rs) |
| `Q252` | QSP Chebyshev Matrix Polynomial | 25 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q252_qsp-chebyshev-matrix-polynomial.sq) · [rust](Q252_qsp-chebyshev-matrix-polynomial.rs) |
| `Q253` | Unitary Block Encoding of Sparse Op | 25 | `line-5` | `superconducting-like` | `braket` | [diagram](Q253_unitary-block-encoding-of-sparse-op.sq) · [rust](Q253_unitary-block-encoding-of-sparse-op.rs) |
| `Q254` | QFT 4-Qubit Discrete Spectral Solver | 25 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q254_qft-4-qubit-discrete-spectral-solver.sq) · [rust](Q254_qft-4-qubit-discrete-spectral-solver.rs) |
| `Q255` | Inverse QFT PDE Reconstruction | 25 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q255_inverse-qft-pde-reconstruction.sq) · [rust](Q255_inverse-qft-pde-reconstruction.rs) |
| `Q256` | QPE Dominant Eigenvalue Extraction | 25 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q256_qpe-dominant-eigenvalue-extraction.sq) · [rust](Q256_qpe-dominant-eigenvalue-extraction.rs) |
| `Q257` | Iterative QPE Memory-Efficient Solve | 25 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q257_iterative-qpe-memory-efficient-solve.sq) · [rust](Q257_iterative-qpe-memory-efficient-solve.rs) |
| `Q258` | Hadamard-Test Inner Product Estimate | 25 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q258_hadamard-test-inner-product-estimate.sq) · [rust](Q258_hadamard-test-inner-product-estimate.rs) |
| `Q259` | Swap-Test Gram Matrix Entry | 25 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q259_swap-test-gram-matrix-entry.sq) · [rust](Q259_swap-test-gram-matrix-entry.rs) |
| `Q260` | Quantum Walk Diffusion Equation Proxy | 25 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q260_quantum-walk-diffusion-equation-proxy.sq) · [rust](Q260_quantum-walk-diffusion-equation-proxy.rs) |
| `Q261` | Amplitude Estimation Numerical Integral | 25 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q261_amplitude-estimation-numerical-integral.sq) · [rust](Q261_amplitude-estimation-numerical-integral.rs) |
| `Q262` | Cuccaro Quantum Fixed-Point Adder | 25 | `ring-12` | `trapped-ion-like` | `pennylane` | [diagram](Q262_cuccaro-quantum-fixed-point-adder.sq) · [rust](Q262_cuccaro-quantum-fixed-point-adder.rs) |
| `Q263` | Draper QFT Fourier-Domain Adder | 25 | `line-20` | `neutral-atom-like` | `qsharp` | [diagram](Q263_draper-qft-fourier-domain-adder.sq) · [rust](Q263_draper-qft-fourier-domain-adder.rs) |
| `Q264` | Quantum Counting Solution Multiplicity | 25 | `grid-25` | `light-depolarizing` | `quil` | [diagram](Q264_quantum-counting-solution-multiplicity.sq) · [rust](Q264_quantum-counting-solution-multiplicity.rs) |
| `Q265` | Ising Trotter Heat/Wave Proxy | 25 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q265_ising-trotter-heat-wave-proxy.sq) · [rust](Q265_ising-trotter-heat-wave-proxy.rs) |
| `Q266` | Heisenberg Advection-Coupling Sim | 25 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q266_heisenberg-advection-coupling-sim.sq) · [rust](Q266_heisenberg-advection-coupling-sim.rs) |
| `Q267` | Grover Sparse-Basis Peak Search | 25 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q267_grover-sparse-basis-peak-search.sq) · [rust](Q267_grover-sparse-basis-peak-search.rs) |
| `Q268` | Amplitude Amplification Residual Boost | 25 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q268_amplitude-amplification-residual-boost.sq) · [rust](Q268_amplitude-amplification-residual-boost.rs) |
| `Q269` | Bernstein-Vazirani Parity Transform | 25 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q269_bernstein-vazirani-parity-transform.sq) · [rust](Q269_bernstein-vazirani-parity-transform.rs) |
| `Q270` | Deutsch-Jozsa Functional Constant Check | 25 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q270_deutsch-jozsa-functional-constant-check.sq) · [rust](Q270_deutsch-jozsa-functional-constant-check.rs) |
| `Q271` | Simon Subspace Periodicity Finder | 25 | `line-20` | `neutral-atom-like` | `qsharp` | [diagram](Q271_simon-subspace-periodicity-finder.sq) · [rust](Q271_simon-subspace-periodicity-finder.rs) |
| `Q272` | Hidden-Shift Spectral Autocorrelation | 25 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q272_hidden-shift-spectral-autocorrelation.sq) · [rust](Q272_hidden-shift-spectral-autocorrelation.rs) |
| `Q273` | Uniform Superposition Monte-Carlo Seed | 25 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q273_uniform-superposition-monte-carlo-seed.sq) · [rust](Q273_uniform-superposition-monte-carlo-seed.rs) |
| `Q274` | RealAmplitudes Variational Linear Solve | 25 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q274_realamplitudes-variational-linear-solve.sq) · [rust](Q274_realamplitudes-variational-linear-solve.rs) |
| `Q275` | Hardware-Efficient Krylov Subspace Basis | 25 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q275_hardware-efficient-krylov-subspace-basis.sq) · [rust](Q275_hardware-efficient-krylov-subspace-basis.rs) |
