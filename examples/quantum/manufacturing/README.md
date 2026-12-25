# Manufacturing, Robotics & Industry 4.0 (25 Quantum Workflows)

> Job-shop CNC scheduling, AGV fleet routing, robotic task assignment, quality control, and wafer-fab optimization.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q326` | 3-Machine CNC Job-Shop Makespan | 23 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q326_3-machine-cnc-job-shop-makespan.sq) · [rust](Q326_3-machine-cnc-job-shop-makespan.rs) |
| `Q327` | Semiconductor Wafer-Fab Lot Dispatch | 23 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q327_semiconductor-wafer-fab-lot-dispatch.sq) · [rust](Q327_semiconductor-wafer-fab-lot-dispatch.rs) |
| `Q328` | Factory AGV Parts-Kitting Loop | 23 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q328_factory-agv-parts-kitting-loop.sq) · [rust](Q328_factory-agv-parts-kitting-loop.rs) |
| `Q329` | Robotic Welding Arm Task Assignment | 23 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q329_robotic-welding-arm-task-assignment.sq) · [rust](Q329_robotic-welding-arm-task-assignment.rs) |
| `Q330` | SMT Pick-and-Place Feeder Allocation | 23 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q330_smt-pick-and-place-feeder-allocation.sq) · [rust](Q330_smt-pick-and-place-feeder-allocation.rs) |
| `Q331` | Automotive Paint-Shop Color Sequencing | 23 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q331_automotive-paint-shop-color-sequencing.sq) · [rust](Q331_automotive-paint-shop-color-sequencing.rs) |
| `Q332` | Battery Cell Formation Rack Schedule | 23 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q332_battery-cell-formation-rack-schedule.sq) · [rust](Q332_battery-cell-formation-rack-schedule.rs) |
| `Q333` | 3D-Printing Build-Plate Nesting | 23 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q333_3d-printing-build-plate-nesting.sq) · [rust](Q333_3d-printing-build-plate-nesting.rs) |
| `Q334` | Injection-Molding Press Assignment | 23 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q334_injection-molding-press-assignment.sq) · [rust](Q334_injection-molding-press-assignment.rs) |
| `Q335` | Steel-Mill Continuous Caster Sequencing | 23 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q335_steel-mill-continuous-caster-sequencing.sq) · [rust](Q335_steel-mill-continuous-caster-sequencing.rs) |
| `Q336` | Pharma Cleanroom Fill-Finish Schedule | 23 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q336_pharma-cleanroom-fill-finish-schedule.sq) · [rust](Q336_pharma-cleanroom-fill-finish-schedule.rs) |
| `Q337` | Cobot Palletizing Pattern Selection | 23 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q337_cobot-palletizing-pattern-selection.sq) · [rust](Q337_cobot-palletizing-pattern-selection.rs) |
| `Q338` | Textile Loom Warp-Beam Scheduling | 23 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q338_textile-loom-warp-beam-scheduling.sq) · [rust](Q338_textile-loom-warp-beam-scheduling.rs) |
| `Q339` | Glass-Container Annealing Lehr Load | 23 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q339_glass-container-annealing-lehr-load.sq) · [rust](Q339_glass-container-annealing-lehr-load.rs) |
| `Q340` | Industrial Boiler Fuel-Blend Mix | 23 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q340_industrial-boiler-fuel-blend-mix.sq) · [rust](Q340_industrial-boiler-fuel-blend-mix.rs) |
| `Q341` | Automated Optical Inspection Grover Scan | 23 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q341_automated-optical-inspection-grover-scan.sq) · [rust](Q341_automated-optical-inspection-grover-scan.rs) |
| `Q342` | Turbine-Blade Machining Fixture Sync | 23 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q342_turbine-blade-machining-fixture-sync.sq) · [rust](Q342_turbine-blade-machining-fixture-sync.rs) |
| `Q343` | Foundry Sand-Mold Pour Dispatch | 23 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q343_foundry-sand-mold-pour-dispatch.sq) · [rust](Q343_foundry-sand-mold-pour-dispatch.rs) |
| `Q344` | Warehouse Tote-Picker Fleet Routing | 23 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q344_warehouse-tote-picker-fleet-routing.sq) · [rust](Q344_warehouse-tote-picker-fleet-routing.rs) |
| `Q345` | Packaging Line Shift-Crew Balancing | 23 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q345_packaging-line-shift-crew-balancing.sq) · [rust](Q345_packaging-line-shift-crew-balancing.rs) |
| `Q346` | Supplier Raw-Material MOQ Selection | 23 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q346_supplier-raw-material-moq-selection.sq) · [rust](Q346_supplier-raw-material-moq-selection.rs) |
| `Q347` | Laser-Cutter Sheet Metal Yield Plan | 23 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q347_laser-cutter-sheet-metal-yield-plan.sq) · [rust](Q347_laser-cutter-sheet-metal-yield-plan.rs) |
| `Q348` | Robotics Preventive Maintenance Window | 23 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q348_robotics-preventive-maintenance-window.sq) · [rust](Q348_robotics-preventive-maintenance-window.rs) |
| `Q349` | Cleanroom HVAC Energy Optimization | 23 | `line-5` | `superconducting-like` | `braket` | [diagram](Q349_cleanroom-hvac-energy-optimization.sq) · [rust](Q349_cleanroom-hvac-energy-optimization.rs) |
| `Q350` | Assembly Line Mixed-Model Balancing | 23 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q350_assembly-line-mixed-model-balancing.sq) · [rust](Q350_assembly-line-mixed-model-balancing.rs) |
