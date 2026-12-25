# Sansqrit Visual 4 — 10-Phase Completion Summary

Executed 2026-12-25 on local branch `feat/fix-four-audit-gaps` (not pushed).

## Real Bugs Caught & Fixed
1. **`phase_fold` crossed barrier boundaries** (`rust/src/compile.rs`): `"barrier"` was treated as a no-op alongside `"delay"`, allowing `t(0), barrier(0), tdg(0)` to cancel across a barrier. Removed `"barrier"` from the no-op match arm so barred qubits get fresh parity epochs (`CMP-064`).
2. **`workflow` had no resume/checkpointing** (`rust/src/platform.rs`): Added persistent `run_id` checkpoints per tenant and stateless `resume`/`allow_partial` support; skips completed steps only when `function` and canonical filled `arguments` SHA-256 match and invalidates downstream steps on change (`DATA-052`).
3. **`op_defer` dropped cost metrics** (`rust/src/compile.rs`): Now returns `before`, `after`, `delta` (operations, depth, two-/multi-qubit gates, qubits, ancillas), and `compile_ms` (`AR-211`).
4. **`decompose_problem` overwrote pre-repair feasibility** (`rust/src/decompose.rs`, `rust/src/opt.rs`): Now preserves `feasibility_before` and `feasibility_after` inside `stitched`; moved `REV-019` from `rolling_horizon` to `decompose_problem` (`REV-019`).
5. **`Circuit::from_json` accepted any `schema_version`** (`rust/src/circuit.rs`): Now validates and refuses incompatible major `schema_version` values (`CMP-005`, `V2-002`).
6. **`sim::observable` accepted only raw numbers without explicit Hermitian error** (`rust/src/sim.rs`): Now explicitly rejects non-Hermitian complex coefficients (`im != 0`) and non-finite coefficients (`V2-015`).
7. **`vqe` had no checkpoint/resume** (`rust/src/algo.rs`): Added `resume` + returned `checkpoint` so `natural_gradient`/`gradient` runs resume bit-for-bit (`V2-030`).
8. **`findDefinition` column offset bug in editor** (`public/app/editor.js`): Fixed matching `q` inside `qubit[2] q;` so go-to-definition lands on the exact identifier column (`V2-184`).

## Phases Completed

| Phase | Summary | Verification |
|---:|---|---|
| **1** | P0 IR, DAG, schema version, symbolic round-trip, custom gate/arity diagnostics, capability manifest (`CMP-001`, `CMP-003`, `CMP-005`, `CMP-006`, `CMP-102`, `V2-001`, `V2-002`) | 5/5 targeted Rust tests passed |
| **2** | P0 compiler barrier fix, RX fusion + symbolic binding, format fixture manifest, non-Hermitian refusal, partial bind, RX parameter shift + tied params, VQE resume, H₂ exact-diag (`CMP-064`, `CMP-065`, `CMP-141`, `V2-015`, `V2-019`, `V2-022`, `V2-030`, `V2-038`, `QML-018`) | All passed (fixed `phase_fold` bug) |
| **3** | Offline CI workflow (`.github/workflows/ci.yml`), P0 hardening (`V2-090`, `V2-167`, `COM-032`), `docs/handoff/P1_AUDIT.md` (164 rows) | Passed |
| **4** | P3 physics/analog sims: Rabi/Ramsey (`V2-060`), analog Ising spectrum (`V2-062`), Gaussian CV modes + Fock cutoff (`V2-063`), Heisenberg XXX chain (`V2-136`) | All passed |
| **5** | P3 TN 2×2 lattice bond convergence (`V2-079`), Clifford+T magic (`V2-081`), linear system residual/fidelity/LCU (`V2-108`), QML compiled gradient (`QML-029`) | All passed |
| **6** | P3 cold/warm/zero-crossing (`MR-020`), SpGEMM/factorized/dense (`MR-028`, `MS-020`), `smx1:` version & tamper refusal (`MS-005`, `MS-031`), QMDD GHZ vs random weights (`MS-019`) | All passed |
| **7** | P3 2-worker parity & scaling (`V2-086`, `V2-087`), tenant isolation/cancel (`V2-187`), H₂ FCI vs HF (`IND-014`), repeater rate/loss (`IND-080`), PQC scanner (`IND-099`), protocol bounds (`IND-101`), BB84 QBER bound (`IND-102`) | Rust tests + `runtime_enterprise.js` (9/9) passed |
| **8** | Editor diagnostics `diagnoseSource` & `findDefinition` (`V2-184`) + `tests/editor_diagnostics.js` (added to `tests/run_all.js`), `NEW-007` LP optimality/infeasible check | `editor_diagnostics.js` (3/3) + Rust passed |
| **9** | `docs/handoff/P2_P3_AUDIT.md` (748 rows ranked by shared-check risk) + `docs/handoff/UI_CHECKS.md` (all 33 pages) | Written |
| **10** | Release build (`rust/bin/sqv-engine.exe`), `project_files.mjs`, `supply_chain.mjs`, `validate.mjs`, clean local commit | **417/417 Rust tests passed**, `editor_diagnostics.js` (3/3), `runtime_enterprise.js` (9/9), all static/supply-chain checks passed; only pre-existing baseline failures (`scipy`/`SANSQRIT_SDK_SRC` and `sansqrit-v1.zip`) remain |

## Honest Remaining Items (Owner / External Only)
- **`NEW-016` (`sansqrit-v1.zip`)**: Pre-existing archive committed in `501f74e` fails `repository_hygiene`; awaiting owner approval before removing or moving to Releases.
- **Python `scipy` / `pyarrow` / `SANSQRIT_SDK_SRC`**: System `C:\Python314\python.exe` lacks `scipy`/`pyarrow`, so `release_gate.js` flags JS↔Python parity as degraded (no packages downloaded without owner approval).
- **`NEW-003`, `NEW-005`, `V2-169`**: Refer to the external `sansqrit` Python SDK repository (`pyproject.toml`, wheel/twine, Python 3.10–3.13 CI). Added offline Node+Rust CI workflow (`.github/workflows/ci.yml`) for *this* repository.
- **GPU rows (`CG-018`, `V2-075`, `CMP-097`)**: No GPU backend in this build; remain honestly partial.
- **Live IBM Quantum & live AI Assistant**: Never called without owner keys and explicit permission.
- **Live browser click-through**: `docs/handoff/UI_CHECKS.md` lists all 33 pages for manual/browser verification.
