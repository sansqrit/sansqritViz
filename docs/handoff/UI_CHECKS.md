# UI Manual Verification Checklist (all 33 pages)

Start the app locally (`npm start` → `http://localhost:3000/?v=47#/home`), open browser DevTools console, and verify **zero console errors** on each page.

## High-priority checks (changed or previously unverified by automation)
- [ ] **Platform** (`#/platform`): click all **6 tabs** — Distributed plan, Reliability, Governance, Metering & metrics, Photonic, Sheet jobs. Verify each renders honest limits and non-empty results.
- [ ] **Transpiler** (`#/transpiler`): run pass-order search, **Export as QIR** (check round-trip exactness + device selector), and **Export as pulses** (check calibrated gate count + device selector).
- [ ] **Matrix Engine** (`#/matrix`): test sparse matrix sizes **> 8** (up to `1e9` shape with 8×8 viewport window) and verify product/nnz limits trigger cleanly instead of OOM.
- [ ] **Terminal** (`#/terminal`): run Python (`exec`) and `.sq` (`run_sq`), test **Stop** (`interrupt({ dropQueued: true })`) leaves Notebooks running independently.
- [ ] **BPMN Process** (`#/process`): run a script task that executes `import sansqrit` (requires `SANSQRIT_SDK_SRC` + Python with NumPy).
- [ ] **Settings** (`#/settings`): verify IBM caps fields display, saved IBM key is **not** returned by `GET /api/v4/settings`, and AI models tab loads without exposing keys.
- [ ] **Assistant** (`Ctrl+J`): verify panel opens in build / from code / fix / explain modes *(real provider call requires owner key)*.

## Complete 33-page smoke checklist (`public/app/pages/*.js`)
| # | Page | Route | Key check |
|---:|---|---|---|
| 1 | `algorithms.js` | `#/algorithms` | Truth labels render on every algorithm |
| 2 | `catalog.js` | `#/catalog` | Search/filter returns entries |
| 3 | `chemistry.js` | `#/chemistry` | H₂ teaching-scale energy matches FCI |
| 4 | `composer.js` | `#/composer` | Add H + CX, view statevector |
| 5 | `compute.js` | `#/compute` | Shows local engine & SDK path setting |
| 6 | `connectors.js` | `#/connectors` | Lists adapters cleanly |
| 7 | `domains.js` | `#/domains` | Six examples run; semantics tab agrees |
| 8 | `dynamics.js` | `#/dynamics` | Rabi/decay curve renders |
| 9 | `engine.js` | `#/engine` | Lists all 276 native operations |
| 10 | `estimator.js` | `#/estimator` | Computes expectation value |
| 11 | `experiments.js` | `#/experiments` | Runs experiment & shows seed |
| 12 | `flow.js` | `#/flow` | Run `quantum-step-with-fallback` example |
| 13 | `functions.js` | `#/functions` | Search functions & run example |
| 14 | `help.js` | `#/help` | Docs links resolve |
| 15 | `home.js` | `#/home` | Dashboard cards load |
| 16 | `jobs.js` | `#/jobs` | Lists local jobs & cancel action |
| 17 | `lab.js` | `#/lab` | Renders interactive lab |
| 18 | `learn.js` | `#/learn` | Lessons load cleanly |
| 19 | `matrix.js` | `#/matrix` | Sparse ops & >8×8 window |
| 20 | `matrixlab.js` | `#/matrixlab` | Matrix lab experiments run |
| 21 | `notebook.js` | `#/notebook` | Independent Python kernel runs |
| 22 | `optimize.js` | `#/optimize` | Classical baseline shown first |
| 23 | `platform.js` | `#/platform` | All 6 tabs render |
| 24 | `process.js` | `#/process` | BPMN graph & script task |
| 25 | `qec.js` | `#/qec` | Surface/repetition code runs |
| 26 | `qinfo.js` | `#/qinfo` | Entanglement / tomography output |
| 27 | `qml.js` | `#/qml` | Training curve + baseline |
| 28 | `recents.js` | `#/recents` | Recent items list loads |
| 29 | `settings.js` | `#/settings` | IBM caps + AI keys safe |
| 30 | `simulators.js` | `#/simulators` | Compares dense/stab/MPS |
| 31 | `terminal.js` | `#/terminal` | Separate kernel session works |
| 32 | `transpiler.js` | `#/transpiler` | Pass search + QIR + pulse export |
| 33 | `workspace.js` | `#/workspace` | File tree reads workspace |

## Automated smoke check status
- Editor diagnostics (`diagnoseSource`, `findDefinition` — `V2-184`): covered by `node tests/editor_diagnostics.js`.
- **Not yet run in a live browser in this session** (manual run required by owner or browser session).
