# Energy, Smart Grid & Climate Modeling (25 Quantum Workflows)

> Unit commitment, renewable dispatch, microgrid balancing, EV charging schedules, and carbon-aware optimization with QAOA and VQE.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q276` | Microgrid Peak-Shaving Dispatch | 23 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q276_microgrid-peak-shaving-dispatch.sq) · [rust](Q276_microgrid-peak-shaving-dispatch.rs) |
| `Q277` | Day-Ahead Power Unit Commitment | 23 | `line-5` | `superconducting-like` | `braket` | [diagram](Q277_day-ahead-power-unit-commitment.sq) · [rust](Q277_day-ahead-power-unit-commitment.rs) |
| `Q278` | EV Fast-Charger Smart Load Partition | 23 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q278_ev-fast-charger-smart-load-partition.sq) · [rust](Q278_ev-fast-charger-smart-load-partition.rs) |
| `Q279` | Wind Farm Wake-Loss Topology Split | 23 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q279_wind-farm-wake-loss-topology-split.sq) · [rust](Q279_wind-farm-wake-loss-topology-split.rs) |
| `Q280` | Grid Transmission Line Reconfiguration | 23 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q280_grid-transmission-line-reconfiguration.sq) · [rust](Q280_grid-transmission-line-reconfiguration.rs) |
| `Q281` | Battery Maintenance Crew Routing | 23 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q281_battery-maintenance-crew-routing.sq) · [rust](Q281_battery-maintenance-crew-routing.rs) |
| `Q282` | Pumped-Hydro Reservoir Arbitrage | 23 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q282_pumped-hydro-reservoir-arbitrage.sq) · [rust](Q282_pumped-hydro-reservoir-arbitrage.rs) |
| `Q283` | Demand-Response Residential Selection | 23 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q283_demand-response-residential-selection.sq) · [rust](Q283_demand-response-residential-selection.rs) |
| `Q284` | Green Hydrogen Electrolyzer Sizing | 23 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q284_green-hydrogen-electrolyzer-sizing.sq) · [rust](Q284_green-hydrogen-electrolyzer-sizing.rs) |
| `Q285` | V2G Bidirectional Fleet Scheduling | 23 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q285_v2g-bidirectional-fleet-scheduling.sq) · [rust](Q285_v2g-bidirectional-fleet-scheduling.rs) |
| `Q286` | Substation Fault Isolation Search | 23 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q286_substation-fault-isolation-search.sq) · [rust](Q286_substation-fault-isolation-search.rs) |
| `Q287` | Grid Inertia Frequency Stabilization | 23 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q287_grid-inertia-frequency-stabilization.sq) · [rust](Q287_grid-inertia-frequency-stabilization.rs) |
| `Q288` | Carbon-Offset Portfolio Allocation | 23 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q288_carbon-offset-portfolio-allocation.sq) · [rust](Q288_carbon-offset-portfolio-allocation.rs) |
| `Q289` | Wildfire Power-Line Shutoff Routing | 23 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q289_wildfire-power-line-shutoff-routing.sq) · [rust](Q289_wildfire-power-line-shutoff-routing.rs) |
| `Q290` | District Heating Thermal Loop Balance | 23 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q290_district-heating-thermal-loop-balance.sq) · [rust](Q290_district-heating-thermal-loop-balance.rs) |
| `Q291` | Solar Inverter Reactive-Power Support | 23 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q291_solar-inverter-reactive-power-support.sq) · [rust](Q291_solar-inverter-reactive-power-support.rs) |
| `Q292` | LNG Tanker Carbon-Optimal Routing | 23 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q292_lng-tanker-carbon-optimal-routing.sq) · [rust](Q292_lng-tanker-carbon-optimal-routing.rs) |
| `Q293` | Cap-and-Trade Emissions Auction Bid | 23 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q293_cap-and-trade-emissions-auction-bid.sq) · [rust](Q293_cap-and-trade-emissions-auction-bid.rs) |
| `Q294` | Flood-Control Spillway Dispatch | 23 | `ring-12` | `trapped-ion-like` | `pennylane` | [diagram](Q294_flood-control-spillway-dispatch.sq) · [rust](Q294_flood-control-spillway-dispatch.rs) |
| `Q295` | Data Center Renewable-Matching Jobs | 23 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q295_data-center-renewable-matching-jobs.sq) · [rust](Q295_data-center-renewable-matching-jobs.rs) |
| `Q296` | Solar Farm Inspection Drone Routing | 23 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q296_solar-farm-inspection-drone-routing.sq) · [rust](Q296_solar-farm-inspection-drone-routing.rs) |
| `Q297` | Tidal Turbine Array Phase Sync | 23 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q297_tidal-turbine-array-phase-sync.sq) · [rust](Q297_tidal-turbine-array-phase-sync.rs) |
| `Q298` | Methane Leak Sensor Placement Cut | 23 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q298_methane-leak-sensor-placement-cut.sq) · [rust](Q298_methane-leak-sensor-placement-cut.rs) |
| `Q299` | Grid Black-Start Restoration Sequence | 23 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q299_grid-black-start-restoration-sequence.sq) · [rust](Q299_grid-black-start-restoration-sequence.rs) |
| `Q300` | Industrial Furnace Load-Shedding Plan | 23 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q300_industrial-furnace-load-shedding-plan.sq) · [rust](Q300_industrial-furnace-load-shedding-plan.rs) |
