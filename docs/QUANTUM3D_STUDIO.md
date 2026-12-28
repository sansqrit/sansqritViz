# SansqritViz 3D Quantum Lab

Open the **3D Quantum Lab** in the SansqritViz navigation. The direct route is `/#/quantum3d`. The new **Advanced Studies** tab is also available at `/#/quantum3d?mode=studies`.

## Run locally

The application uses Node.js 22.5 or later (Node 24 LTS recommended) and the native Rust engine (`rust/bin/sqv-engine` on macOS/Linux, `rust/bin/sqv-engine.exe` on Windows). On macOS, double-click `START-Mac.command` (or run `./START-Mac.command`) to build the native macOS binary automatically and launch the app; on Linux/Windows, build the engine with:

```sh
node scripts/build_engine.mjs
npm start
```

With a compatible bundled engine, the build command can be skipped. Open `http://127.0.0.1:3000/#/quantum3d`. Use the URL printed by the server if it selects a different port. The standalone lab workflows need neither a cloud account nor Python. Other SansqritViz pages can require Python and SDK configuration documented in the parent README.

## Research Studio

1. Choose Circuit state snapshots or Lindblad dynamics.
2. Load a template, edit the draft, and run it. For a circuit, use the Gate Bench draft or import OpenQASM 3 as an alternative to authoring gates here.
3. Review the checkpoint timeline. An initial and post-gate checkpoint is captured for each circuit. The live progress line identifies the most recently computed checkpoint.
4. View the reduced qubit, full statevector, ideal global density matrix, Z correlations, and final seeded counts. The lowest qubit is the least-significant bit. The global density matrix is calculated from the ideal statevector. The noisy summary comes from a separate density solve.
5. Inspect, compare, rerun, open or export a run with its input, result and checksums. JSON retains the full-precision data. Circuit CSV is for the selected checkpoint, with counts at the final checkpoint. Dynamics CSV includes the complete returned time series.

The Research Studio circuit runner accepts up to six qubits, 64 unitary operations and 8,192 measurement shots. Dynamic circuits with measurements, resets and classical control belong in Advanced Studies. The main Lindblad workflow is one-qubit and repeats the solve at half the time step. The reported refinement difference applies to the final observable only. The native open-system operation returns checkpoint ⟨Z⟩ and purity, so the dynamics page shows only the observables available to it.

## Advanced Studies

The tab provides 112 curated, editable native Rust workflows across 11 research areas (with live `<search>` filtering across every study and direct selection of all 46 Research Studio circuit templates): Circuit & Compiler (including 5 hardware target bases, 5 routing topologies, ZX-calculus, e-graphs & superoptimization), Verification & Synthesis (certified compilation, SAT-CX, Hoare triples, Litinski Pauli compilation, KAK, Clifford+T, QPE & Grover 3-SAT), Algorithms & Operator Physics (VQE across 6 Hamiltonians/3 ansätze/3 optimizers, QAOA across 5 graphs, QITE, Krylov, LCU/Qubitization & Trotter evolution), State, Tomography & Noise (Classical Shadows, QFI, Compressed Sensing/DFE/GST/Contextuality, ZNE, PEC & correlated crosstalk), Dynamics, Control & Optics (1–2 spin Lindblad presets, HEOM memory noise, GRAPE/CRAB/DRAG, noise spectroscopy, Hong–Ou–Mandel/Boson sampling/squeezing & QSVT), Computing Models (Qudits, Fibonacci/Ising Anyons, MBQC & Adiabatic/Rydberg annealing), Error Correction & Fault Tolerance (9 QEC/qLDPC code families, 4 decoders, Floquet honeycomb, bosonic Cat/GKP/Binomial codes, magic-state cultivation, lattice surgery & resource estimation), Quantum Networks & Cryptography (6 protocols including Decoy-QKD, MDI-QKD & UBQC), Quantum Chemistry & Materials (7 benchmark molecules H₂–H₂O across STO-3G & 6-31G and 3 mappings, ADAPT-VQE, PES & thermochemistry), QML, Optimization & Industry Benchmarks (all 15 matched QML studies, 5 quantum neural architectures, 37 combinatorial industry problems, 5 financial QAE risk tasks, 11 control problems & 13 domain QML tasks), and Representations, Hardware & Assurance (MPS, Stabilizer, QMDD, Pauli Propagation, Magic Monotones, Circuit Cutting, Tensor Networks, 7 real QPU profiles & multi-vendor backend selection). Dynamic OpenQASM 3 is parsed by the engine and subject to explicit size limits. Review raw engine output and provenance alongside numerical tables, density and channel heatmaps, and selected SVG plots (with one-click SVG export). JSON includes the exact arguments, output and engine metadata. Numerical tables can also be exported as CSV or Parquet.

Completed runs are saved through the parent Runs API under two lab-specific run kinds. Verify saved records when opening them. Compare study runs with compatible metrics. A request to stop prevents additional lab work from being scheduled and prevents a stopped run from being saved. An engine operation already in flight can still finish.

## Blueprint coverage

| Blueprint module | Delivered or reused in the lab | Remaining verification or implementation |
|---|---|---|
| Circuit Studio | Editable bounded unitary drafts, circuit source selection, OpenQASM 3, undo/redo, native compilation, dynamic circuit sampling and preflight | Full independent drag-and-drop Composer parity, custom gate definition editing and expanded register controls |
| Real-time 3D | Existing orbit, pan, zoom and scientific scenes, plus Bloch inspection with axis presets (`+X`, `+Y`, `+Z`, `Reset`), run annotations, ordered circuit checkpoints and replay | Remote subscriptions, reconnect recovery and reference-device performance |
| Quantum State Laboratory | Statevector, pure density, 1-qubit and arbitrary 2-qubit subsystem partial trace (`Subsystem (2q)`), Pauli expectation/variance, Schmidt, tomography, Classical Shadows, QFI, purity/entanglement metrics, channel forms | Measured-hardware tomography validation |
| Quantum Algorithm Laboratory | Bell, GHZ, W, superdense coding, quantum walk, Grover 2q, QFT 3q, Bernstein–Vazirani, unitary teleportation, QPE, QSVT, plus Gate Bench circuits | Broader multi-register algorithm benchmarks |
| Quantum Physics Laboratory | Existing TDSE and pulse experiments, Rabi, relaxation, detuned damped Rabi, pure T2 dephasing, one- and two-spin Hamiltonians, non-Markovian memory noise, Fock optics and GRAPE pulse optimization | External solver adapters and independent validation beyond the reference cases |
| Noise and Calibration | Six configurable channel models, correlated crosstalk & over-rotation fault injection, non-Markovian memory noise, trajectories, readout mitigation, ZNE, PEC and calibration import | Hardware-calibrated empirical validation across physical devices |
| Quantum Hardware Laboratory | Offline device capability preflight, shot & spend-cap cost preflight, calibration parsing and hardware profile visualizations | Live device discovery, authorized submissions and queue recovery |
| PQC Security Workbench | The parent checkout retains its separate PQC page | No new PQC workbench or provider assurance claims were added in the 3D Lab |
| Quantum Communication | Offline decoy-state link model, entanglement repeater and distributed circuit planning | Broader protocol suite, finite-key validation, and physical network integration |
| Quantum Error Correction | Stabilizer inspection, check incidence matrices, decoding, threshold studies, repeated syndrome rounds, flag-qubit fault propagation, logical lattice surgery and resource estimates | Broader empirical reference sets and physical hardware experiments |
| Chemistry and Materials | XYZ input, H₂ structure, mappings, VQE, energy curves, geometry optimization and chemical reaction energy | Broader molecular/material benchmarks and external chemistry drivers |
| Quantum Machine Learning | Several native quantum/classical comparison studies and an adaptive variational study | General dataset pipelines, external ML frameworks and deployment benchmarks |
| Experiment Manager | Draft persistence, researcher annotations, saved checkpoints, provenance and hashes, reopen/rerun, compatible comparisons and parameter sweep | Unattended scheduling, remote checkpoint recovery, enterprise retention and cross-user project management |
| Research Analytics | Numerical tables, SVG plots with standalone SVG export, publication HTML report export, matrix heatmaps, JSON/CSV/Parquet and native Parquet round-trip checks | HDF5/Zarr and broader uncertainty views |
| Collaboration and Notebooks | The parent checkout retains its notebook and workspace pages | Shared live scenes, roles, approvals and multi-user collaboration |
| Enterprise and Developer Platform | The parent checkout retains its existing API and local application facilities | Tenant infrastructure, SSO/SCIM rollout, GPU/Slurm execution, restore drills, and production load and security review |

Displayed model results carry their assumptions. Device measurements and production certification require independent evidence.

## Verification

Run `node tests/quantum3d_physics.js` after building the engine. It runs the existing lab checks and the native Research Studio and Advanced Studies suites. The tests verify reference states and dynamics, measurement semantics, QEC, chemistry, Parquet, integrity checks, and the native HTTP handlers and saved-run store in process. For a connected developer workstation, also run `node scripts/validate.mjs` and check the complete lab in a browser before pushing. The packaging environment could not bind the loopback HTTP server needed by the full release gate.
