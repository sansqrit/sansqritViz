# SansqritViz 3D Quantum Lab

Open the **3D Quantum Lab** in the SansqritViz navigation. The direct route is `/#/quantum3d`. The new **Advanced Studies** tab is also available at `/#/quantum3d?mode=studies`.

## Run locally

The application uses Node.js 18 or later and the native Rust engine. Node.js 22 or later is recommended. The source ZIP includes an Apple Silicon engine binary. On another platform, or if the bundled binary is incompatible, install the stable Rust toolchain and build the engine.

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

The tab provides 37 curated, editable workflows through the same local Rust API. Circuit-based studies can use the Bell reference, the saved Research Studio draft or the Gate Bench circuit. Dynamic OpenQASM 3 is parsed by the engine and subject to explicit size limits. Review raw engine output and provenance alongside numerical tables, density and channel heatmaps, and selected plots. JSON includes the exact arguments, output and engine metadata. Numerical tables can also be exported as CSV or Parquet.

Completed runs are saved through the parent Runs API under two lab-specific run kinds. Verify saved records when opening them. Compare study runs with compatible metrics. A request to stop prevents additional lab work from being scheduled and prevents a stopped run from being saved. An engine operation already in flight can still finish.

## Blueprint coverage

| Blueprint module | Delivered or reused in the lab | Remaining verification or implementation |
|---|---|---|
| Circuit Studio | Editable bounded unitary drafts, circuit source selection, OpenQASM 3, undo/redo, native compilation, dynamic circuit sampling and preflight | Full independent drag-and-drop Composer parity, custom gate definition editing and expanded register controls |
| Real-time 3D | Existing orbit, pan, zoom and scientific scenes, plus Bloch inspection, ordered circuit checkpoints and replay | Remote subscriptions, reconnect recovery, saved scene layouts, annotations and reference-device performance |
| Quantum State Laboratory | Statevector, pure density, reduced states, Pauli expectation and variance, Schmidt, tomography, purity and entanglement metrics, channel forms | Broader subsystem editing and measured-hardware tomography validation |
| Quantum Algorithm Laboratory | Bell, GHZ, W, superdense coding and quantum walk, plus the existing teaching circuits in Gate Bench | Additional approved algorithm templates and case-specific acceptance tests |
| Quantum Physics Laboratory | Existing TDSE and pulse experiments, Rabi, relaxation, one- and two-spin Hamiltonians, Fock optics and pulse optimization | External solver adapters, extended spin and oscillator cases, and independent validation beyond the reference cases |
| Noise and Calibration | Six configurable channel models, trajectories, readout mitigation, zero-noise extrapolation, cancellation estimator and calibration import | Full correlated noise, hardware-calibrated validation and uncertainty coverage for all mitigation models |
| Quantum Hardware Laboratory | Offline device capability preflight, calibration parsing and existing hardware profile visualizations | Live device discovery, authorized submissions, queue recovery and independent hardware validation |
| PQC Security Workbench | The parent checkout retains its separate PQC page | No new PQC workbench or provider assurance claims were added in the 3D Lab |
| Quantum Communication | Offline decoy-state link model, entanglement repeater and distributed circuit planning | Broader protocol suite, finite-key validation, and physical network integration |
| Quantum Error Correction | Stabilizer inspection, check incidence matrices, decoding, threshold studies, repeated syndrome simulation and resource estimates | Interactive fault-injection timeline, broader empirical reference sets and hardware experiments |
| Chemistry and Materials | XYZ input, H₂ structure, mappings, VQE, energy curves and reported reference comparisons | Broader molecular/material benchmarks, additional drivers and external chemistry packages |
| Quantum Machine Learning | Several native quantum/classical comparison studies and an adaptive variational study | General dataset pipelines, external ML frameworks and deployment benchmarks |
| Experiment Manager | Draft persistence, saved checkpoints, provenance and hashes, reopen/rerun, compatible comparisons and parameter sweep | Unattended scheduling, remote checkpoint recovery, enterprise retention and cross-user project management |
| Research Analytics | Numerical tables, selected plots, matrix heatmaps, JSON/CSV/Parquet and native Parquet round-trip checks | HDF5/Zarr, publication reports, standalone chart exports, and broader uncertainty views |
| Collaboration and Notebooks | The parent checkout retains its notebook and workspace pages | Shared live scenes, roles, approvals and multi-user collaboration |
| Enterprise and Developer Platform | The parent checkout retains its existing API and local application facilities | Tenant infrastructure, SSO/SCIM rollout, GPU/Slurm execution, restore drills, and production load and security review |

Displayed model results carry their assumptions. Device measurements and production certification require independent evidence.

## Verification

Run `node tests/quantum3d_physics.js` after building the engine. It runs the existing lab checks and the native Research Studio and Advanced Studies suites. The tests verify reference states and dynamics, measurement semantics, QEC, chemistry, Parquet, integrity checks, and the native HTTP handlers and saved-run store in process. For a connected developer workstation, also run `node scripts/validate.mjs` and check the complete lab in a browser before pushing. The packaging environment could not bind the loopback HTTP server needed by the full release gate.
