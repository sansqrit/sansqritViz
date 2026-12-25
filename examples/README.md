# Sansqrit Visual 4.0.0 — Complete Examples Library

- **500 Pure Quantum Use Cases (`examples/quantum/`)**: 20 domain groups × 25 workflows each. Every workflow saves as **`.sq` JSON** (22–25 blocks, zero BPMN) and compiles to **`.rs` zero-crate Rust** invoking `sqv-engine`.
- **4 Real-Time BPMN 2.0 Workflows (`examples/bpmn/`)**: Pools + embedded Lanes, standard `.bpmn` XML, and Flowable-style Rust.
- **14 Flagship Flow Guides (`examples/flows/`)**: Starter ETL, ML, forecasting, optimization, QEC, and hardware fallback flows.

## 20 Quantum Domain Folders

| Group | Count | Folder | Summary |
|---|---:|---|---|
| Finance & Quantitative Pricing | 25 | [`quantum/finance/`](quantum/finance/README.md) | Amplitude estimation for quadratic speedup in Monte Carlo derivative pricing, QAOA portfolio selection, and risk-correlation sampling. |
| Combinatorial Optimization & Logistics | 25 | [`quantum/logistics/`](quantum/logistics/README.md) | QAOA, Grover search, and native branch-and-bound benchmarks for routing, scheduling, bin-packing, and network-cut problems. |
| Quantum Chemistry & Drug Discovery | 25 | [`quantum/chemistry/`](quantum/chemistry/README.md) | Molecular electronic-structure VQE, bond-dissociation potential energy curves, UCCSD ansätze, and fault-tolerant chemistry resource budgets. |
| Condensed Matter & Materials Science | 25 | [`quantum/materials/`](quantum/materials/README.md) | Digital quantum simulation of Ising/Heisenberg spin lattices, Trotterized quench dynamics, phase transitions, and topological order. |
| Quantum Machine Learning & AI | 25 | [`quantum/qml/`](quantum/qml/README.md) | Pauli ZZ/Z quantum feature maps, quantum kernel vs classical benchmarks, variational classifiers, expressibility, and noise resilience. |
| Cryptography, Security & QKD | 25 | [`quantum/crypto/`](quantum/crypto/README.md) | BB84 quantum key distribution, CHSH Bell-inequality certification, QRNG entropy, Shor/Simon/Grover cryptanalysis, and post-quantum security checks. |
| Quantum Networking & Distributed Computing | 25 | [`quantum/networking/`](quantum/networking/README.md) | Entanglement swapping, teleportation, superdense coding, GHZ/W multipartite distribution, and repeater noise-budget analysis. |
| Quantum Error Correction & Fault Tolerance | 25 | [`quantum/qec/`](quantum/qec/README.md) | Logical error-rate threshold sweeps across repetition, Steane [[7,1,3]], Shor [[9,1,3]], five-qubit, surface, and toric codes with FTQC resource estimation. |
| Quantum Hardware Compilation & Transpilation | 25 | [`quantum/compilation/`](quantum/compilation/README.md) | Topology-aware routing, basis-gate lowering (RZ·√X·X·CX/ECR/CZ/iSWAP), optimization levels 0–3, equivalence verification, and 8-SDK code generation. |
| Noise Modeling & Error Mitigation | 25 | [`quantum/noise/`](quantum/noise/README.md) | Depolarizing, superconducting, trapped-ion, and neutral-atom noise modeling with Zero-Noise Extrapolation (ZNE) and readout confusion inversion. |
| Linear Algebra, PDEs & Scientific Computing | 25 | [`quantum/linalg/`](quantum/linalg/README.md) | HHL linear solvers, QSP, block encoding, QFT/IQFT spectral methods, QPE eigenvalue estimation, and quantum-walk PDE proxies. |
| Energy, Smart Grid & Climate Modeling | 25 | [`quantum/energy/`](quantum/energy/README.md) | Unit commitment, renewable dispatch, microgrid balancing, EV charging schedules, and carbon-aware optimization with QAOA and VQE. |
| Aerospace, Defense & Satellite Systems | 25 | [`quantum/aerospace/`](quantum/aerospace/README.md) | Satellite constellation downlink scheduling, flight-path conflict resolution, radar Grover search, orbital routing, and launch optimization. |
| Manufacturing, Robotics & Industry 4.0 | 25 | [`quantum/manufacturing/`](quantum/manufacturing/README.md) | Job-shop CNC scheduling, AGV fleet routing, robotic task assignment, quality control, and wafer-fab optimization. |
| Healthcare, Genomics & Bioinformatics | 25 | [`quantum/healthcare/`](quantum/healthcare/README.md) | Quantum feature maps for diagnostic telemetry, genomic motif search, clinical scheduling, ICU capacity, and drug-target screening. |
| Telecommunications & Cloud Orchestration | 25 | [`quantum/telecom/`](quantum/telecom/README.md) | 5G network slicing, tower placement, cloud GPU bin-packing, multi-region failover, and traffic-engineering QAOA. |
| Retail, E-Commerce & Supply Planning | 25 | [`quantum/retail/`](quantum/retail/README.md) | Assortment knapsack selection, promo budget allocation, store-to-warehouse routing, markdown optimization, and demand forecasting. |
| Insurance, Banking & Risk Governance | 25 | [`quantum/insurance/`](quantum/insurance/README.md) | Catastrophe tail-risk estimation, actuarial reserve optimization, fraud-ring partitioning, and multi-device compliance audits. |
| Semiconductors, Photonics & Quantum Sensing | 25 | [`quantum/sensing/`](quantum/sensing/README.md) | Heisenberg-limited phase estimation, entangled metrology, swap-test overlap sensors, and photonics/semiconductor characterization. |
| Quantum Benchmarking, Verification & Standards | 25 | [`quantum/benchmarking/`](quantum/benchmarking/README.md) | Cross-hardware Quantum Volume, Clifford RB, Mirror Circuits, compiler equivalence, resource scaling, and multi-SDK standards certification. |

## Real-Time BPMN Workflows

- See [`examples/bpmn/README.md`](bpmn/README.md)
