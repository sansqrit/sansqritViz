# Combinatorial Optimization & Logistics (25 Quantum Workflows)

> QAOA, Grover search, and native branch-and-bound benchmarks for routing, scheduling, bin-packing, and network-cut problems.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q026` | Capacitated Last-Mile Van Routing | 23 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q026_capacitated-last-mile-van-routing.sq) · [rust](Q026_capacitated-last-mile-van-routing.rs) |
| `Q027` | Cold-Chain Vaccine Distribution Split | 23 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q027_cold-chain-vaccine-distribution-split.sq) · [rust](Q027_cold-chain-vaccine-distribution-split.rs) |
| `Q028` | Container Port Quay-Crane Allocation | 23 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q028_container-port-quay-crane-allocation.sq) · [rust](Q028_container-port-quay-crane-allocation.rs) |
| `Q029` | Air Cargo Pallet Weight Balancing | 23 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q029_air-cargo-pallet-weight-balancing.sq) · [rust](Q029_air-cargo-pallet-weight-balancing.rs) |
| `Q030` | Autonomous Drone Battery-Swap Routing | 23 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q030_autonomous-drone-battery-swap-routing.sq) · [rust](Q030_autonomous-drone-battery-swap-routing.rs) |
| `Q031` | Rail Yard Freight-Car Switching | 23 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q031_rail-yard-freight-car-switching.sq) · [rust](Q031_rail-yard-freight-car-switching.rs) |
| `Q032` | Cross-Dock Inbound-Outbound Door Match | 23 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q032_cross-dock-inbound-outbound-door-match.sq) · [rust](Q032_cross-dock-inbound-outbound-door-match.rs) |
| `Q033` | Reverse-Logistics Returns Consolidation | 23 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q033_reverse-logistics-returns-consolidation.sq) · [rust](Q033_reverse-logistics-returns-consolidation.rs) |
| `Q034` | Grocery Perishable Time-Window Drops | 23 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q034_grocery-perishable-time-window-drops.sq) · [rust](Q034_grocery-perishable-time-window-drops.rs) |
| `Q035` | Hazmat Highway Corridor Partitioning | 23 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q035_hazmat-highway-corridor-partitioning.sq) · [rust](Q035_hazmat-highway-corridor-partitioning.rs) |
| `Q036` | Hub-and-Spoke Parcel Network Cut | 23 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q036_hub-and-spoke-parcel-network-cut.sq) · [rust](Q036_hub-and-spoke-parcel-network-cut.rs) |
| `Q037` | Hospital Blood-Bank Courier Dispatch | 23 | `line-5` | `superconducting-like` | `braket` | [diagram](Q037_hospital-blood-bank-courier-dispatch.sq) · [rust](Q037_hospital-blood-bank-courier-dispatch.rs) |
| `Q038` | Intermodal Barge-Rail Container Sync | 23 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q038_intermodal-barge-rail-container-sync.sq) · [rust](Q038_intermodal-barge-rail-container-sync.rs) |
| `Q039` | Airport Gate Assignment Conflict Graph | 23 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q039_airport-gate-assignment-conflict-graph.sq) · [rust](Q039_airport-gate-assignment-conflict-graph.rs) |
| `Q040` | E-Bike Micro-Hub Locker Placement | 23 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q040_e-bike-micro-hub-locker-placement.sq) · [rust](Q040_e-bike-micro-hub-locker-placement.rs) |
| `Q041` | Bulk Grain Silo Truck Sequencing | 23 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q041_bulk-grain-silo-truck-sequencing.sq) · [rust](Q041_bulk-grain-silo-truck-sequencing.rs) |
| `Q042` | Construction Crane & Crew Pairing | 23 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q042_construction-crane-crew-pairing.sq) · [rust](Q042_construction-crane-crew-pairing.rs) |
| `Q043` | Subsea Cable Maintenance Vessel Routing | 23 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q043_subsea-cable-maintenance-vessel-routing.sq) · [rust](Q043_subsea-cable-maintenance-vessel-routing.rs) |
| `Q044` | City Snowplow Priority Arterial Routing | 23 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q044_city-snowplow-priority-arterial-routing.sq) · [rust](Q044_city-snowplow-priority-arterial-routing.rs) |
| `Q045` | Peak-Season Temporary Fleet Sizing | 23 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q045_peak-season-temporary-fleet-sizing.sq) · [rust](Q045_peak-season-temporary-fleet-sizing.rs) |
| `Q046` | Automated Warehouse Bin-Slotting | 23 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q046_automated-warehouse-bin-slotting.sq) · [rust](Q046_automated-warehouse-bin-slotting.rs) |
| `Q047` | Customs Bonded Warehouse Lot Release | 23 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q047_customs-bonded-warehouse-lot-release.sq) · [rust](Q047_customs-bonded-warehouse-lot-release.rs) |
| `Q048` | Regional Milk-Run Supplier Pickup | 23 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q048_regional-milk-run-supplier-pickup.sq) · [rust](Q048_regional-milk-run-supplier-pickup.rs) |
| `Q049` | Offshore Wind Service-Boat Transfers | 23 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q049_offshore-wind-service-boat-transfers.sq) · [rust](Q049_offshore-wind-service-boat-transfers.rs) |
| `Q050` | Emergency Relief Airlift Loadout | 23 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q050_emergency-relief-airlift-loadout.sq) · [rust](Q050_emergency-relief-airlift-loadout.rs) |
