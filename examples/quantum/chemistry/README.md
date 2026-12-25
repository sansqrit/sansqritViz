# Quantum Chemistry & Drug Discovery (25 Quantum Workflows)

> Molecular electronic-structure VQE, bond-dissociation potential energy curves, UCCSD ansätze, and fault-tolerant chemistry resource budgets.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q051` | H2 Equilibrium Ground-State VQE | 23 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q051_h2-equilibrium-ground-state-vqe.sq) · [rust](Q051_h2-equilibrium-ground-state-vqe.rs) |
| `Q052` | H2 Bond Dissociation Surface Scan | 23 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q052_h2-bond-dissociation-surface-scan.sq) · [rust](Q052_h2-bond-dissociation-surface-scan.rs) |
| `Q053` | HeH+ Ionic Bond Potential Curve | 23 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q053_heh-ionic-bond-potential-curve.sq) · [rust](Q053_heh-ionic-bond-potential-curve.rs) |
| `Q054` | HeH+ Interstellar Formation Pathway | 23 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q054_heh-interstellar-formation-pathway.sq) · [rust](Q054_heh-interstellar-formation-pathway.rs) |
| `Q055` | LiH Covalent-Ionic Crossover VQE | 23 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q055_lih-covalent-ionic-crossover-vqe.sq) · [rust](Q055_lih-covalent-ionic-crossover-vqe.rs) |
| `Q056` | LiH Active-Space Qubit Reduction | 23 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q056_lih-active-space-qubit-reduction.sq) · [rust](Q056_lih-active-space-qubit-reduction.rs) |
| `Q057` | H4 Square-Planar Ring Correlation | 23 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q057_h4-square-planar-ring-correlation.sq) · [rust](Q057_h4-square-planar-ring-correlation.rs) |
| `Q058` | Ammonia (NH3) Inversion Barrier Proxy | 23 | `line-5` | `trapped-ion-like` | `qasm2` | [diagram](Q058_ammonia-nh3-inversion-barrier-proxy.sq) · [rust](Q058_ammonia-nh3-inversion-barrier-proxy.rs) |
| `Q059` | Water (H2O) Dipole Moment Screening | 23 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q059_water-h2o-dipole-moment-screening.sq) · [rust](Q059_water-h2o-dipole-moment-screening.rs) |
| `Q060` | BeH2 Linear Insertion Pathway | 23 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q060_beh2-linear-insertion-pathway.sq) · [rust](Q060_beh2-linear-insertion-pathway.rs) |
| `Q061` | Kinase Inhibitor H-Bond Donor Screen | 23 | `line-5` | `superconducting-like` | `braket` | [diagram](Q061_kinase-inhibitor-h-bond-donor-screen.sq) · [rust](Q061_kinase-inhibitor-h-bond-donor-screen.rs) |
| `Q062` | Beta-Lactam Antibiotic Ring Strain | 23 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q062_beta-lactam-antibiotic-ring-strain.sq) · [rust](Q062_beta-lactam-antibiotic-ring-strain.rs) |
| `Q063` | Cytochrome P450 Oxidation Active Site | 23 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q063_cytochrome-p450-oxidation-active-site.sq) · [rust](Q063_cytochrome-p450-oxidation-active-site.rs) |
| `Q064` | Nitrogenase FeMo-co Exchange Proxy | 23 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q064_nitrogenase-femo-co-exchange-proxy.sq) · [rust](Q064_nitrogenase-femo-co-exchange-proxy.rs) |
| `Q065` | CO2 Electroreduction Catalyst Binding | 23 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q065_co2-electroreduction-catalyst-binding.sq) · [rust](Q065_co2-electroreduction-catalyst-binding.rs) |
| `Q066` | Lithium-Ion Cathode Redox Potential | 23 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q066_lithium-ion-cathode-redox-potential.sq) · [rust](Q066_lithium-ion-cathode-redox-potential.rs) |
| `Q067` | Solid-State Electrolyte Ion Migration | 23 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q067_solid-state-electrolyte-ion-migration.sq) · [rust](Q067_solid-state-electrolyte-ion-migration.rs) |
| `Q068` | OLED Phosphorescent Emitter Gap | 23 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q068_oled-phosphorescent-emitter-gap.sq) · [rust](Q068_oled-phosphorescent-emitter-gap.rs) |
| `Q069` | Perovskite Solar Cell Defect Energy | 23 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q069_perovskite-solar-cell-defect-energy.sq) · [rust](Q069_perovskite-solar-cell-defect-energy.rs) |
| `Q070` | Polymer Degradation Bond Cleavage | 23 | `line-5` | `trapped-ion-like` | `pennylane` | [diagram](Q070_polymer-degradation-bond-cleavage.sq) · [rust](Q070_polymer-degradation-bond-cleavage.rs) |
| `Q071` | Peptide Folding Dihedral Torsion Proxy | 23 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q071_peptide-folding-dihedral-torsion-proxy.sq) · [rust](Q071_peptide-folding-dihedral-torsion-proxy.rs) |
| `Q072` | Enzyme Proton-Relay Transition State | 23 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q072_enzyme-proton-relay-transition-state.sq) · [rust](Q072_enzyme-proton-relay-transition-state.rs) |
| `Q073` | Fluorinated Refrigerant GWP Stability | 23 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q073_fluorinated-refrigerant-gwp-stability.sq) · [rust](Q073_fluorinated-refrigerant-gwp-stability.rs) |
| `Q074` | Photocatalytic Water-Splitting Barrier | 23 | `line-5-directed` | `trapped-ion-like` | `qasm2` | [diagram](Q074_photocatalytic-water-splitting-barrier.sq) · [rust](Q074_photocatalytic-water-splitting-barrier.rs) |
| `Q075` | MOF Carbon-Capture Chemisorption | 23 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q075_mof-carbon-capture-chemisorption.sq) · [rust](Q075_mof-carbon-capture-chemisorption.rs) |
