# Quantum Networking & Distributed Computing (25 Quantum Workflows)

> Entanglement swapping, teleportation, superdense coding, GHZ/W multipartite distribution, and repeater noise-budget analysis.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q151` | Quantum Teleportation Feed-Forward | 25 | `line-5` | `neutral-atom-like` | `qasm3` | [diagram](Q151_quantum-teleportation-feed-forward.sq) · [rust](Q151_quantum-teleportation-feed-forward.rs) |
| `Q152` | Superdense Coding 2-Bit/Qubit Link | 25 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q152_superdense-coding-2-bit-qubit-link.sq) · [rust](Q152_superdense-coding-2-bit-qubit-link.rs) |
| `Q153` | Two-Hop Entanglement Swapping Repeater | 25 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q153_two-hop-entanglement-swapping-repeater.sq) · [rust](Q153_two-hop-entanglement-swapping-repeater.rs) |
| `Q154` | 3-Node GHZ Star Network Distribution | 25 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q154_3-node-ghz-star-network-distribution.sq) · [rust](Q154_3-node-ghz-star-network-distribution.rs) |
| `Q155` | Loss-Resilient W-State Mesh Link | 25 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q155_loss-resilient-w-state-mesh-link.sq) · [rust](Q155_loss-resilient-w-state-mesh-link.rs) |
| `Q156` | Metro Dark-Fiber Bell Fidelity Check | 25 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q156_metro-dark-fiber-bell-fidelity-check.sq) · [rust](Q156_metro-dark-fiber-bell-fidelity-check.rs) |
| `Q157` | Quantum Link Swap-Test Tomography | 25 | `line-5` | `superconducting-like` | `braket` | [diagram](Q157_quantum-link-swap-test-tomography.sq) · [rust](Q157_quantum-link-swap-test-tomography.rs) |
| `Q158` | Distributed Phase Sync via QPE | 25 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q158_distributed-phase-sync-via-qpe.sq) · [rust](Q158_distributed-phase-sync-via-qpe.rs) |
| `Q159` | Iterative QPE Low-Qubit Node Sync | 25 | `grid-9` | `neutral-atom-like` | `qasm3` | [diagram](Q159_iterative-qpe-low-qubit-node-sync.sq) · [rust](Q159_iterative-qpe-low-qubit-node-sync.rs) |
| `Q160` | Cross-Node CHSH Link Certification | 25 | `grid-25` | `light-depolarizing` | `quil` | [diagram](Q160_cross-node-chsh-link-certification.sq) · [rust](Q160_cross-node-chsh-link-certification.rs) |
| `Q161` | Multipartite BB84 Backbone Routing | 25 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q161_multipartite-bb84-backbone-routing.sq) · [rust](Q161_multipartite-bb84-backbone-routing.rs) |
| `Q162` | Quantum Walk Network Flooding | 25 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q162_quantum-walk-network-flooding.sq) · [rust](Q162_quantum-walk-network-flooding.rs) |
| `Q163` | Distributed Grover Directory Lookup | 25 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q163_distributed-grover-directory-lookup.sq) · [rust](Q163_distributed-grover-directory-lookup.rs) |
| `Q164` | Cross-Rack Superposition Broadcast | 25 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q164_cross-rack-superposition-broadcast.sq) · [rust](Q164_cross-rack-superposition-broadcast.rs) |
| `Q165` | Inter-QPU Circuit Mirror Ping | 25 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q165_inter-qpu-circuit-mirror-ping.sq) · [rust](Q165_inter-qpu-circuit-mirror-ping.rs) |
| `Q166` | Distributed Clifford Twirling Link | 25 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q166_distributed-clifford-twirling-link.sq) · [rust](Q166_distributed-clifford-twirling-link.rs) |
| `Q167` | Hybrid Quantum-Classical Hadamard Ping | 25 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q167_hybrid-quantum-classical-hadamard-ping.sq) · [rust](Q167_hybrid-quantum-classical-hadamard-ping.rs) |
| `Q168` | Entangled Sensor Baseline Fusion | 25 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q168_entangled-sensor-baseline-fusion.sq) · [rust](Q168_entangled-sensor-baseline-fusion.rs) |
| `Q169` | Quantum Datacenter QFT Barrier Sync | 25 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q169_quantum-datacenter-qft-barrier-sync.sq) · [rust](Q169_quantum-datacenter-qft-barrier-sync.rs) |
| `Q170` | Distributed IQFT Phase Decoding | 25 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q170_distributed-iqft-phase-decoding.sq) · [rust](Q170_distributed-iqft-phase-decoding.rs) |
| `Q171` | Repeater Purification Yield Proxy | 25 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q171_repeater-purification-yield-proxy.sq) · [rust](Q171_repeater-purification-yield-proxy.rs) |
| `Q172` | Networked QAOA Partition Coordination | 25 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q172_networked-qaoa-partition-coordination.sq) · [rust](Q172_networked-qaoa-partition-coordination.rs) |
| `Q173` | Optical Switch Ising Routing Model | 25 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q173_optical-switch-ising-routing-model.sq) · [rust](Q173_optical-switch-ising-routing-model.rs) |
| `Q174` | Modular Quantum Volume Interconnect | 25 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q174_modular-quantum-volume-interconnect.sq) · [rust](Q174_modular-quantum-volume-interconnect.rs) |
| `Q175` | Fault-Tolerant Network Bridge Sizing | 25 | `line-5` | `neutral-atom-like` | `qasm3` | [diagram](Q175_fault-tolerant-network-bridge-sizing.sq) · [rust](Q175_fault-tolerant-network-bridge-sizing.rs) |
