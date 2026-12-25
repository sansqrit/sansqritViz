# Aerospace, Defense & Satellite Systems (25 Quantum Workflows)

> Satellite constellation downlink scheduling, flight-path conflict resolution, radar Grover search, orbital routing, and launch optimization.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q301` | LEO Satellite Downlink Window Assign | 23 | `line-5` | `superconducting-like` | `braket` | [diagram](Q301_leo-satellite-downlink-window-assign.sq) · [rust](Q301_leo-satellite-downlink-window-assign.rs) |
| `Q302` | Constellation Cross-Link Routing Cut | 23 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q302_constellation-cross-link-routing-cut.sq) · [rust](Q302_constellation-cross-link-routing-cut.rs) |
| `Q303` | Earth-Observation Imaging Knapsack | 23 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q303_earth-observation-imaging-knapsack.sq) · [rust](Q303_earth-observation-imaging-knapsack.rs) |
| `Q304` | Flight Crew Pairing & Duty Compliance | 23 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q304_flight-crew-pairing-duty-compliance.sq) · [rust](Q304_flight-crew-pairing-duty-compliance.rs) |
| `Q305` | Airspace Conflict-Resolution Graph | 23 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q305_airspace-conflict-resolution-graph.sq) · [rust](Q305_airspace-conflict-resolution-graph.rs) |
| `Q306` | Radar Target Clutter Grover Search | 23 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q306_radar-target-clutter-grover-search.sq) · [rust](Q306_radar-target-clutter-grover-search.rs) |
| `Q307` | Launch-Pad Manifest Knapsack Packing | 23 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q307_launch-pad-manifest-knapsack-packing.sq) · [rust](Q307_launch-pad-manifest-knapsack-packing.rs) |
| `Q308` | Debris-Avoidance Maneuver Risk Bound | 23 | `grid-25` | `light-depolarizing` | `cirq` | [diagram](Q308_debris-avoidance-maneuver-risk-bound.sq) · [rust](Q308_debris-avoidance-maneuver-risk-bound.rs) |
| `Q309` | UAV Reconnaissance Multi-Site VRP | 23 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q309_uav-reconnaissance-multi-site-vrp.sq) · [rust](Q309_uav-reconnaissance-multi-site-vrp.rs) |
| `Q310` | Jet-Engine MRO Hangar Scheduling | 23 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q310_jet-engine-mro-hangar-scheduling.sq) · [rust](Q310_jet-engine-mro-hangar-scheduling.rs) |
| `Q311` | Runway Arrival-Departure Slot Sync | 23 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q311_runway-arrival-departure-slot-sync.sq) · [rust](Q311_runway-arrival-departure-slot-sync.rs) |
| `Q312` | Deep-Space Optical Link Entanglement | 23 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q312_deep-space-optical-link-entanglement.sq) · [rust](Q312_deep-space-optical-link-entanglement.rs) |
| `Q313` | Attitude Control Linear Solver (HHL) | 23 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q313_attitude-control-linear-solver-hhl.sq) · [rust](Q313_attitude-control-linear-solver-hhl.rs) |
| `Q314` | Hypersonic Thermal Protection Screening | 23 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q314_hypersonic-thermal-protection-screening.sq) · [rust](Q314_hypersonic-thermal-protection-screening.rs) |
| `Q315` | Airport De-Icing Pad Queue Dispatch | 23 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q315_airport-de-icing-pad-queue-dispatch.sq) · [rust](Q315_airport-de-icing-pad-queue-dispatch.rs) |
| `Q316` | Cargo Aircraft CG & Fuel Trim Plan | 23 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q316_cargo-aircraft-cg-fuel-trim-plan.sq) · [rust](Q316_cargo-aircraft-cg-fuel-trim-plan.rs) |
| `Q317` | GPS-Denied Quantum Gyro Phase Readout | 23 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q317_gps-denied-quantum-gyro-phase-readout.sq) · [rust](Q317_gps-denied-quantum-gyro-phase-readout.rs) |
| `Q318` | Satellite Battery Eclipse Load Shed | 23 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q318_satellite-battery-eclipse-load-shed.sq) · [rust](Q318_satellite-battery-eclipse-load-shed.rs) |
| `Q319` | Military Airlift Hub-Route Partition | 23 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q319_military-airlift-hub-route-partition.sq) · [rust](Q319_military-airlift-hub-route-partition.rs) |
| `Q320` | Avionics Radiation Fault Margin Check | 23 | `grid-25` | `light-depolarizing` | `quil` | [diagram](Q320_avionics-radiation-fault-margin-check.sq) · [rust](Q320_avionics-radiation-fault-margin-check.rs) |
| `Q321` | Supersonic Boom Corridor Optimization | 23 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q321_supersonic-boom-corridor-optimization.sq) · [rust](Q321_supersonic-boom-corridor-optimization.rs) |
| `Q322` | Spare-Parts Global AOG Prepositioning | 23 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q322_spare-parts-global-aog-prepositioning.sq) · [rust](Q322_spare-parts-global-aog-prepositioning.rs) |
| `Q323` | Airline Tail-Assignment Maintenance | 23 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q323_airline-tail-assignment-maintenance.sq) · [rust](Q323_airline-tail-assignment-maintenance.rs) |
| `Q324` | Rocket Propellant Boil-Off Scheduling | 23 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q324_rocket-propellant-boil-off-scheduling.sq) · [rust](Q324_rocket-propellant-boil-off-scheduling.rs) |
| `Q325` | Drone Swarm Formation Entanglement Sync | 23 | `line-5` | `superconducting-like` | `braket` | [diagram](Q325_drone-swarm-formation-entanglement-sync.sq) · [rust](Q325_drone-swarm-formation-entanglement-sync.rs) |
