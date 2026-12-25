# P0 Catalog Acceptance Audit

Audited 2026-12-25 on branch `feat/fix-four-audit-gaps` against the actual Rust and JS test bodies (not just pass/fail names).

## Summary of all 79 P0 rows (previously marked `implemented`)

- **Holds**: 46
- **Partial**: 21
- **Wrong / Missing evidence**: 12 (11 code/test gaps + 1 `NEW-016` regression from `sansqrit-v1.zip`)
- **Note**: Steps 2–5 already fixed `DATA-052`, `AR-211`, `REV-019`, and `CMP-094` (verified with passing targeted Rust tests).

---

## Row-by-row verdict

| ID | Acceptance (short) | Cited check(s) | Verdict | One-line reason |
|---|---|---|---|---|
| API-013 | Same result contract across domain functions | `run_circuit__*` | **Partial** | Checks circuit execution only, not a shared result contract across all domain functions |
| API-014 | Invalid input produces remediation without silent fallback | `run_circuit__*` | **Holds** | Refuses oversized/unsupported requests with explicit `"No other method was substituted"` error |
| API-023 | Never mislabel classical execution as quantum | `run_circuit__*` | **Holds** | Reports exact `method` (`sparse`, `stabilizer`, `statevector`, `density`) and refuses substitution |
| API-024 | Abort or request approval before exceeding limits | `run_circuit__*` | **Holds** | Forecasts growth and aborts on `max_memory_bytes` budget guard |
| API-030 | Invalid results flagged, not returned as successful | `verify_result__flags_invalid_results` | **Holds** | Tests bad ground energy, infeasible/wrong optimal solution, skewed distribution, wrong rerun |
| API-031 | Replay deterministic fixtures within tolerance | `evidence_passport__*` | **Holds** | Replays passport, checks `reproduced`, HMAC matches RFC 4231 vector |
| API-038 | Unapproved plugin cannot access secrets or execute | `plugin_host__signed_declarative_and_sandboxed` | **Holds** | Refuses unapproved, bad signature, `command`, forbidden ops (`secrets_vault`, `ledger`), disk tamper |
| API-040 | All required fixtures and invalid-input tests pass | `contract_check__no_function_panics` | **Partial** | Proves no engine op panics, not that every required fixture corpus is tested |
| API-041 | No unsupported quantum advantage claim | `evidence_passport__*` | **Partial** | Records `evidence_level`, but does not verify absence of advantage claims across outputs |
| CMP-001 | DSL and Circuit builder produce equivalent typed IR; malformed operands fail | `circuit_fingerprint__stable` | **Wrong** | Only checks hash stability of one sample twice; never compares DSL vs builder IR |
| CMP-003 | Topological rebuild preserves dependent order; independent may reorder | `analyze_circuit__light_cone_drops_spectator` | **Wrong** | Only checks light-cone spectator removal, not topological DAG rebuild ordering |
| CMP-005 | Serialize/restore symbolic circuits; reject incompatible major schema versions | `circuit_fingerprint__stable` | **Wrong** | Only checks `content_sha256` equality on a static sample; no symbolic round-trip or schema version check |
| CMP-006 | Invalid arity/param diagnostics; register custom gate without core patch | `gate_registry__all_unitary` | **Wrong** | Only checks `unitary_checked == true`; no invalid arity test or custom gate registration test |
| CMP-007 | Invalid fixture corpus fails with source locations and error codes | `validate_circuit__finds_target_violations` | **Holds** | Checks issue codes `T002`, `T003`, `V003` (could expand corpus) |
| CMP-009 | Bell/QFT & asymmetric basis tests detect endian flips & global phase | `statevector__*`, `translate__*` | **Holds** | Now also explicitly verified with Bell, GHZ, and QFT(`|101⟩`) exact phases in `CMP-094` |
| CMP-013 | Native `.sq` parser compiles without arbitrary host code | `run_sq__*` | **Holds** | Tests golden programs, blocks `os`, `open`, `process`, `.constructor`, traversal, infinite loops |
| CMP-014 | Python Circuit builder numeric, symbolic RX, controlled gates | `check:python_circuit_builder` | **Holds** | Thorough Python test of numeric, symbolic `2*t + pi/4`, controlled gates, matrix, Explorer |
| CMP-016 | OpenQASM 2 round-trip; unknown includes/instructions error | `import_circuit__*` | **Partial** | Tests focus on QASM3; QASM2 unknown instruction/include tested, golden round-trip is in `export_circuit` |
| CMP-021 | Negative fixtures yield stable error codes and no partial output | `import_circuit__*` | **Holds** | Verifies error line, `E030`, and `!r.has("circuit")` on unsupported QASM3 constructs |
| CMP-022 | Untrusted include traversal rejected; stdgates resolve | `import_circuit__*` | **Holds** | Tests `include "../../secret"` yields `E030` and `stdgates.inc` resolves |
| CMP-064 | Inverse cancellation & identity removal; no crossing measure/barrier | `compile_optimize__*` | **Partial** | Verifies T-pair removal and equivalence, does not test barrier/measurement crossing guard |
| CMP-065 | `RX(a) RX(b)` becomes `RX(a+b)`; symbolic binding samples agree | `compile_optimize__*` | **Wrong** | Neither test checks `RX` rotation fusion or symbolic binding samples |
| CMP-102 | List formats/versions; capability query forbids unsupported fields | `format_registry__lists_targets` | **Partial** | Only asserts exporter count == 15; does not test capability refusal query |
| CMP-103 | QASM2 export rejects dynamic constructs; no silent loss | `export_circuit__strict_refuses_and_lossy_reports` | **Holds** | Strict mode refuses dynamic cirq & non-Clifford stim; lossy mode reports changes |
| CMP-108 | Lossless `.sqir` schema round-trip | `export_circuit__every_parsable_format_round_trips` | **Holds** | Explicitly asserts `sqir` round-trip `equivalent == true` |
| CMP-109 | `.sq` parse-emitted program yields equivalent IR | `import_circuit__*` | **Partial** | Round-trip actually lives in `export_circuit__every_parsable_format_round_trips`, not `import_circuit` |
| CMP-110 | Golden QASM2 parsed by independent reference; rejects dynamic | `export_circuit__*` | **Partial** | Self-round-trip passes, no independent external QASM2 parser tested |
| CMP-135 | Exact unitary checker detects inverted/misplaced gate; caps width | `translate__*`, `equivalence__*` | **Holds** | Exact unitary check up to global phase (SWAP=3 CX, basis translation verified) |
| CMP-141 | Format-specific fixture manifest (pass/fail/unsupported/skip) | `compiler_fuzz__no_failures` | **Wrong** | Fuzzes random optimize/translate only; emits no format-specific manifest |
| CMP-145 | Python compiler public API handles old builder, symbolic, invalid target | `check:python_compiler_api` | **Holds** | Tests `sqv.compile` on `bell()`, symbolic `rx`, and invalid target exception |
| COM-022 | Reproduce result from versioned manifest and seeds | `ledger__*` | **Partial** | `ledger` verifies tamper-evident log; actual reproduction lives in `evidence_passport` |
| COM-027 | Equal time/budget comparisons and tuned classical baselines | `optimize_model__*` | **Partial** | Solves exact classical baseline first, but does not run equal-time/tuned multi-baseline harness |
| COM-031 | Reject infeasible or out-of-tolerance outputs | `optimize_model__explains_infeasibility` | **Holds** | Identifies exact conflicting constraints (`need two`, `at most one`) |
| COM-032 | Publish regressions and cases where classical wins | `optimize_model__*` | **Partial** | Verdict text exists; test only checks `len() > 10`, not explicit classical-win negative control |
| GL-086 | Evidence passport audit replay & security tests | `evidence_passport__*` | **Holds** | Reproduces result, verifies HMAC signature, rejects wrong key |
| ME-031 | Nonfinite input rejected; dtype tolerances & overflow reported | `numeric_policy__invariants_and_limits` | **Holds** | Tests `NaN`/`-inf` rejection, fp32/fp64 overflow/underflow indices, mixed purity |
| ME-038 | Guard prevents full 500-qubit unitary allocation | `statevector__*`, `sparse_state__*` | **Holds** | Refuses dense beyond 26 qubits; sparse handles wide GHZ without dense matrix |
| ME-062 | Resource refusal / planner picks compatible alternative or fails | `statevector__*`, `sparse_state__*` | **Holds** | Explicit limits & error messages verified |
| ME-065 | Package-wide cross-backend validation | `cross_validate__all_methods_agree` | **Partial** | Cross-validates Rust native methods on 4q random circuits; JS/Python parity needs SciPy |
| NEW-001 | Remove shell injection from git endpoints; origin/token/CORS | `check:git_endpoints_and_origin` | **Holds** | Tests 401, 403 hostile Origin/Host/sec-fetch-site, `execFileSync`, bad branch/remote names |
| NEW-006 | Generate capability counts from code | `check:generated_files_are_current` | **Holds** | Regenerates and diffs against committed `counts.json` / generated files |
| NEW-016 | Remove committed autosave jobs and zip from repo | `check:repository_hygiene` | **Wrong (regressed)** | Currently **FAILING** because `sansqrit-v1.zip` was committed in `501f74e` |
| NEW-017 | Label builder scientific stubs in UI/output | `check:illustrative_labels` | **Holds** | Checks `[illustrative]` markers and absence of `speedup` claims |
| QML-018 | Parameter shift compiler; shared/compound parameter test | `differentiate__all_methods_agree` | **Partial** | Checks shift vs finite-diff/SPSA + Hessian; no compound/shared parameter test |
| REV-023 | Every result identifies actual execution mode | `evidence_passport__*` | **Partial** | Records `evidence_level` & function on passport, not universally across every op result |
| V2-001 | Round-trip legacy Bell & QFT examples; reject unsupported nodes | `circuit_fingerprint__stable` | **Wrong** | Only checks hash stability on one static sample |
| V2-002 | Serialize/restore legacy and symbolic circuits with identical results | `circuit_fingerprint__stable` | **Wrong** | Same — no symbolic serialize/restore equivalence assertion |
| V2-003 | Each backend rejects unsupported operations before run | `run_circuit__*` | **Holds** | Explicitly refuses unsupported methods/widths before running |
| V2-004 | Unified execution result shape across two native backends + adapter | `run_circuit__*` | **Partial** | Checks native Rust methods (`sparse`, `statevector`, `density`), not external adapter |
| V2-005 | Tests validate reversibility, Bell, mixed trace, global phase | `numeric_policy__invariants_and_limits` | **Holds** | Tests invariants, limits, mixed purity, precision |
| V2-009 | OpenQASM3 parameterized and dynamic round-trip | `export_circuit__*` | **Holds** | Verified with `import_circuit__qasm3_dynamic_fixtures` + `export_circuit` round-trip |
| V2-015 | Known Bell ZZ=1, XX=1; reject non-Hermitian observable | `expectation__bell_is_two_body_correlated` | **Wrong** | Only checks ZZ+0.5XX = 1.5; never tests rejecting non-Hermitian observable |
| V2-016 | Symbolic parameter objects bind multiple values; shared identity | `bind_parameters__*`, `symbolic__*` | **Holds** | Checks shared symbols, shape errors, canonical form |
| V2-017 | `2θ+π/4` binds and serializes without arbitrary eval | `symbolic__canonical_partial_and_domain` | **Holds** | Tests `2*theta + pi/4`, rejects `import os`, `__import__(1)`, `a;b`, `foo(1)` |
| V2-019 | Partial bind leaves unresolved symbols; execution refuses them | `parameter_sweep__values_and_cache` | **Wrong** | Binds full numeric values only; partial bind lives in `symbolic`, refusal on exec not tested here |
| V2-021 | Bell sampling & Pauli expectations; honest shot uncertainty | `sample__feed_forward_correlates_bits` | **Partial** | Tests feed-forward correlation; Bell shot uncertainty lives in `check:bell_statistics_with_fixed_seed` |
| V2-022 | Parameter-shift RX derivative matches `-sin(theta)` within 1e-7; tied param | `differentiate__analytic_single_qubit` | **Partial** | Checks `ry` adjoint derivative `-sin(0.6)`, not `rx` parameter-shift with tied parameters |
| V2-029 | Classical optimizers minimize quadratic & quantum obj; record history | `vqe__reaches_ground_energy` | **Holds** | Tests 4 optimizers reaching ground energy within 0.02 |
| V2-030 | Resume variational training and match unbroken seeded run | `vqe__reaches_ground_energy` | **Wrong** | Does not test resuming variational training at all |
| V2-038 | H2 energy matches exact diagonalization within tolerance | `vqe__reaches_ground_energy` | **Partial** | Uses 1-qubit `Z` Hamiltonian in test, not `H2` molecule |
| V2-039 | QAOA Hamiltonian & independent angles; beats baseline | `qaoa_hamiltonian__ring_beats_uniform` | **Holds** | Exact min -4.0, probability > 3x uniform guess |
| V2-046 | Bell and GHZ distributions match exact statevector reference | `statevector__*` | **Holds** | Covered by `statevector__*` and new `CMP-094` fixture test |
| V2-065 | No incompatible extended-stabilizer-to-stabilizer path; refusal verified | `plan_method__refuses_bad_conversions_and_dense_width` | **Holds** | Explicitly asserts refusal even on Clifford circuit when state held in extended stabilizer |
| V2-066 | Memory and precision budgets trigger before allocation | `run_circuit__*` | **Holds** | Tests forecast + budget guard refusal before running |
| V2-072 | Dense reference matches sparse/MPS within dtype tolerance | `statevector__*`, `mps_run__*`, `plan_method__*` | **Holds** | Exact cross-checks across dense, sparse, MPS, stabilizer |
| V2-076 | MPS canonicalization, reversed CNOT, visible truncation error | `mps_run__*` | **Holds** | Explicitly tests canonical orthogonality, reversed CNOT, discarded weight |
| V2-089 | Resource trace links metrics to circuit fingerprint and settings | `profile_circuit__ties_metrics_to_fingerprint_and_settings` | **Holds** | Checks deterministic `report_id`, fingerprint changes, settings version |
| V2-090 | Grover n=2–8 success vs reference; estimates for larger search | `grover__cnf_and_marked` | **Partial** | Tests n=3 marked `101` and default CNF, not full n=2–8 sweep |
| V2-092 | Bernstein-Vazirani unknown-mask oracle via samples | `query_algorithm__recovers_secrets` | **Holds** | Verifies secret `"110101"` and Deutsch-Jozsa balanced/constant |
| V2-139 | Exhaustively verify small QUBO/Ising energies vs original objective | `optimize_model__*` | **Partial** | Penalty/minimum check is actually in `qubo_convert__minimum_matches_optimum` |
| V2-161 | Release version alignment across manifests/source | `check:version_alignment` | **Holds** | Checks `package.json`, `package-lock.json`, `Cargo.toml`, `api_v4.js`, `sqv_engine.py`, `bin/sqv.js` |
| V2-162 | Every public algorithm API & example has accurate truth label | `check:algorithm_truth_labels` | **Holds** | Checks `kind` and `kindMeans` on every algorithm |
| V2-163 | 820 examples individually classified pass/fail/skip | `check:all_examples_report` | **Holds** | Generates versioned report over `SQ_PROGRAMS_REPORT.json` |
| V2-164 | Differential gate verification with deterministic seed | `equivalence__*`, `compiler_fuzz__no_failures` | **Holds** | 40 seeded fuzz cases, 0 failures across optimize & all basis translations |
| V2-166 | Bell shot distribution test avoids flaky exact equality | `check:bell_statistics_with_fixed_seed` | **Holds** | Fixed seeds, 5-sigma confidence bound, deterministic replay |
| V2-167 | Benchmark harness machine-readable, no marketing speed ratios | `benchmark__reports_unit_norm` | **Partial** | Test only asserts `norm == 1.0`, not reproducibility/machine-readable schema |
| V2-170 | CI emits SBOM, integrity, exception report; no secrets/artifacts | `check:supply_chain_report` | **Holds** | Checks file count, empty secrets, empty slipped files |
| V2-176 | Review SBOM and dataset licenses; incompatible excluded | `check:dependency_and_licence_report` | **Holds** | Checks CycloneDX format and allowed licenses |
| V2-183 | Docs snippets tested, version pinned, links resolve | `check:documents_run_and_links_resolve` | **Holds** | Checks markdown links, runs JSON engine & Python snippets, checks `ENGINE_API.md` |

## Highest-value P0 follow-ups (Step 7)
1. **Owner decision on `sansqrit-v1.zip`** (`NEW-016`): remove or move to GitHub Releases so `repository_hygiene` passes.
2. **Owner decision on Python `scipy` / `pyarrow`** (`ME-065` / `release_gate.js`).
3. **Add targeted tests / missing behavior** for the 11 code-level `Wrong` rows:
   - `CMP-001`, `CMP-003`, `CMP-005`, `CMP-006` (IR / DAG / symbolic round-trip / custom gate & arity diagnostics)
   - `CMP-065` (`RX(a) RX(b) -> RX(a+b)` fusion test)
   - `CMP-141` (format-specific fixture manifest)
   - `V2-001`, `V2-002` (Bell + QFT + symbolic serialization round-trip)
   - `V2-015` (non-Hermitian observable refusal test)
   - `V2-019` (partial bind + refuse executing unresolved symbols)
   - `V2-030` (resume variational training)
