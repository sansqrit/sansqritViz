# Sansqrit Visual 4 — handoff

Written 2026-12-24, updated the same day by the Sonnet stretch. Read this top to
bottom before touching anything; the "Left to do" list at the bottom is the work
queue. **The IBM hardware and emulator blocks are built** (see "IBM Quantum step").

---

## Start here: honest completion check, 2026-12-24

**Not everything is complete.** Read this section first; open the rest only when a task needs it.

Sheet counts (1393 rows): 1027 implemented, 284 partial, 26 not implemented,
49 needs external, 7 not code. All test suites and the release gate passed today.

### The "implemented" figure is overstated

`tests/catalog_checks.mjs` and `docs/RTM.json` mark a row implemented when the
check it names passes. That does not show the check tests the row's acceptance
text. 12 rows were sampled at random; 8 were opened in code or test names, 4 of
those 8 fall short:

| Row | Acceptance | What is really there |
| --- | --- | --- |
| DATA-052 | Resume a failed workflow step without rerunning completed ones | `workflow` (`rust/src/platform.rs:394`) has no resume. A failure loses every finished result. **Not built.** |
| AR-211 | Report gate/depth/resource change and compile cost | `op_defer` (`rust/src/compile.rs:908`) returns only the circuit. **Partial.** |
| REV-019 | Measure repair feasibility before and after | Cites `rolling_horizon`, which repairs nothing. `decompose_problem` does repair; check it and re-cite. **Wrong evidence.** |
| CMP-094 | Bell, GHZ, QFT and reset fixtures run on native engines | Cited state-vector tests cover no QFT or reset. **Not shown.** |

ME-053, DATA-050, QML-044 and AR-180 held up. ME-023, CG-031, COM-025 and V2-122
were not opened. The sample is too small to give a rate. Many rows also share one
check (26 rows rest on `qml_study`).

### To do, in order

1. **Done 2026-12-24: BPMN/flow script tasks can `import sansqrit`.** The step in
   `src/flow/services.js` adds the SDK folder (Compute page setting,
   `SANSQRIT_SDK_SRC`, or the default) and the per-user packages that `-I` hid
   (NumPy lives there on this computer), and runs with `-B` so nothing is written
   into the SDK folder. Tests at the end of `tests/bpmn.js`. A server started
   before this change may hold the old module until restarted.
2. **Audit the 1027 "implemented" rows** against their acceptance text, in batches
   by priority (P0, P1 first). Downgrade what falls short, then build it.
3. Fix the four rows above.
4. The 284 partial and 26 not-implemented rows.

### Never verified

- The Assistant against a real model provider, and the IBM block against real
  hardware. Both need the user's own keys and say-so.
- One bridge-test check reports NOT VERIFIED (stored jobs): this folder's path is
  over the Windows 260-character limit.
- System Python has no SciPy, so some SDK checks degrade unless
  `SANSQRIT_PYTHON` points at a Python that has it.
- Matrix sizes above 8 (added today) were tested by hand in the browser only;
  there is no automated test for that page.

---

## What this project is

`sansqrit-visual` 4.0.0 — a zero-dependency Node v25 ES-module server plus a
vanilla-JS single-page app, with a zero-crate Rust engine. Everything runs offline.

| Piece | Where | Notes |
|---|---|---|
| Server | `src/server.js` and friends | Node v25.6.1, **no npm dependencies, ever** |
| Browser app | `public/app/` | pages in `public/app/pages/`, each `export default { async mount(el, ctx, params) }` |
| JS core | `src/core/` | served to the browser at `/core/<name>.js`; a page loads one with `await ctx.core('<name>')` |
| DSL | `src/dsl/` | |
| Rust engine | `rust/`, binary `rust/bin/sqv-engine.exe` | **no external crates**; a rebuild takes ~7 minutes |
| Python client | stdlib only | |

### The owner's honesty rules (these are not negotiable)

No fake simulator output. No silent fallback. No fabricated speedups or cost
quotes. Never claim arbitrary dense 100+ qubit simulation. Label approximate or
backend work as such. Show the classical baseline first. Keep chemistry, pulses and
optimisation at teaching scale and say so. **Where something has not been checked,
the code says which tool has not checked it.** Every module written in this stretch
has a `compatibility()`, `limits()` or `honesty` field doing exactly that — follow
the pattern.

---

## How to run things

```powershell
$env:SQV_ENGINE="$PWD\rust\bin\sqv-engine.exe"; $env:SQV_PYTHON="C:\Python314\python.exe"; $env:SANSQRIT_PYTHON="C:\Python314\python.exe"; $env:CARGO_TARGET_DIR="$env:TEMP\sqvt"
```

- One suite: `node tests\<name>.js`
- Everything: `node tests\run_all.js` — **never at the same time as** `node --no-warnings tests\catalog_checks.mjs`
- One catalog check: `$env:SQV_ONLY='a regex over the check name'; node --no-warnings tests\catalog_checks.mjs`
- Rebuild the sheet: `node scripts\coverage.mjs` (never hand-edit `docs/COVERAGE.csv`)

### Preview server

`.claude/launch.json` has an entry **"sansqrit-visual"**, port 3000. A server was
left running in the Opus session (id `2976411f-1b14-4a6b-a8d3-4d9fc368f6b3`); if it
is gone, start it with `preview_start`. Test tab was `tab-2`. Cache-bust reloads
with `http://localhost:3000/?v=N#/route` — **the last `v` used was 46**, so start at
47. Client/core JS only needs a cache-busted reload; **server-side JS needs a
preview stop and start**. Rebuilding the Rust engine while the preview runs fails
with `EBUSY`.

### Traps that cost time in this session

- PowerShell 5.1 `Get-Content -Raw | ... | Set-Content` mangles UTF-8 and adds a
  BOM. **Use the Edit tool or node for rewrites.** Console display of a UTF-8 file
  shows mojibake even when the file is clean.
- Passing JS with nested quotes through `node --input-type=module -e "…"` in
  PowerShell breaks constantly. Put the code in a test file instead.
- `mcp__Claude_Browser__javascript_tool` times out at 45 s.
- **Don't quote the scratch-workspace path to the user.** Call it "a folder the app
  made for this session" and link files relatively.
- `%USERPROFILE%\OneDrive\Documents\sansqrit` is the research folder: **read-only**.
- Don't touch the linked session "Fix code execution in original sansqritPy".

### API gotchas, learned the hard way

| Thing | The trap |
|---|---|
| `table(cols, rows, opts)` in `public/app/ui.js` | takes column **objects** `{key, label, num?, render?}`. `[key, label]` pairs render an empty table. |
| `tabs(items, active, onChange, tight)` | is **only a tab bar**, not a panel container. Pass `[['id','Label'], …]` and swap panels yourself with `mount(body, panel)`. Passing `{id,label,render}` objects renders `[object Object]`. |
| `countMetrics(circuit)` | the op count is `.size`, **not** `.ops`. |
| `verifyEquivalence(a, b, layout, opts)` | returns `{checked, equal, fidelity, …}` — the field is **`equal`, not `equivalent`** — and `layout` must be an object; `null` throws. |
| `transpile(circuit, {basis})` | **the basis is only applied when a `target` is also given.** With `target: 'ideal-32'` the universal `u` gate survives. |
| `evolve(circuit, opts)` | binding key is **`params`**; it returns `{state, …}`, not the array; it **refuses** measure/reset — use `run(circuit, {shots, seed})`. |
| `estimator(...)` | returns an object: use `.value`. |
| `parameterShiftGradient(...)` | returns `{names, gradient}`, an array — index by `names.indexOf(n)`. |
| `getDevice(id)` vs `validateTarget(dev)` | the first returns the target, the second a verdict. `makeTarget({device:'line-5'})` does not work. |
| `Qubo` in `optimize.js` | name-based: `new Qubo()`, `add(name, c)`, `addQuad(a, b, c)`, `atMost(coeffs, rhs, penalty, label)`. |
| SWAP counting | the transpiler decomposes SWAP into 3 CX, so `op.gate === 'swap'` is always 0. Use `(after.twoQubit - before.twoQubit) / 3`. |

---

## Coverage sheet: how a row gets marked

A catalog row counts as implemented only while one of these passes:

1. a Rust test named `<opname>__…`, or one tagged `/// rows: ID`;
2. a Node check in `tests/catalog_checks.mjs`, registered as
   `await check(name, 'full ids', 'partial ids', async fn)`.

`scripts/coverage.mjs` reads the last printed `CHECKS [...]` line and **fails with
exit 1 if a check claims an ID that is not in the catalog.** It also holds
`const UNPROVEN = /usability|against NumPy|against Qiskit|cost and latency within budget|held-out|user study|hardware calibration/i`,
which caps any matching row at "partial" however good the evidence is.

### Counts

Engine operations: **276**. Sheet rebuilt 2026-12-24: implemented **1025**, partial **280**,
not implemented **32** (P0 3, P3 29), needs external **49**, not code **7**, of 1393.
That coverage run: 473 tests and checks passed, 0 failed.

---

## What was built in this stretch (all code, tests and catalog checks passing)

Every module below is new, has its own test suite, and has a catalog check with an
`ok:true` CHECKS line verified by a targeted `SQV_ONLY` run.

| Module | Rows claimed | Suite |
|---|---|---|
| `src/core/qir.js` — MLIR-style dialect with a real verifier (SSA definition-before-use, **linear qubit use**, arity), printed/parsed round trip, lowering to QIR base profile | **CMP-127** full | `tests/qir.js` (8) |
| `src/core/openpulse.js` — defcal subset with its own parser, device profiles, waveform building, rotation by integration, refusal of uncalibrated gates | **CMP-133, CMP-093** full | `tests/openpulse.js` (8) |
| `src/core/distributed.js` — statevector split across ranks with inter-rank bytes and peak memory, executed and compared with the single node; durable runner with checkpoints and deliberate worker loss; targets that refuse when not built | **CMP-100, CG-017, V2-085** full; CG-018, V2-075, CMP-097 partial | `tests/runtime_enterprise.js` (8) |
| `src/core/governance.js` — residency policy + audit replay, metering ledger with quotas and reconciliation, recovery drills measured against objectives, job metric streaming with bounded buffers | **GL-082, GL-088, CG-024** full; GL-094 partial | same suite |
| `src/core/pass_search.js` — pass-order search where every candidate is transpiled, measured and equivalence-checked; a linear cost model that only chooses the try-order | **CG-002** full | `tests/pass_photonic_sheet.js` (10) |
| `src/core/photonic.js` — linear-optical circuits, permanents by Ryser, cross-checked against an exact Fock walk, round trip, profile conformance | **GL-106** full | same suite |
| `src/core/sheet_jobs.js` — `=SQV.SUBMIT/STATUS/RESULT/WHY/ELAPSED`, stable handles, `#PENDING!`/`#ERROR!` | **GL-007** (capped partial by UNPROVEN) | same suite |

Measured results worth keeping: the distributed plan reproduces a 5-qubit GHZ
exactly (worst amplitude difference 0.00e+0) with 2 of 5 steps crossing 4 ranks and
1.0 KiB moved; the permanent route and the Fock walk agree to 1.1e-16 on every
pattern, with the Hong–Ou–Mandel dip coming out of the arithmetic; the pass-order
search improves 2 of 4 seeded circuits (by 1.1 and 1.2) and **honestly reports "the
model made no difference"** on the held-out set.

### UI added and verified live

- **Transpiler page** — three new cards, all run in the browser: "Which order should
  the passes run in?" (24 of 120 orders, equivalence checked), "Export as QIR"
  (round trip exact, 4 runtime functions, global-phase note for √X), "Export as
  pulses" (16 of 16 calibrations pass, 2560.0 ns scheduled, plus a "Write
  calibrations for this circuit" button). Both export cards have their own **device
  selector**, because the basis only applies with a target.
- **Domain Libraries page** (`pages/domains.js`) — fixed and verified: six examples
  run, and the semantics tab shows 8 of 8 reference examples agreeing.
- **Platform page** (`pages/platform.js`, NAV id `platform`, under "Hybrid &
  Decisions") — six tabs: Distributed plan, Reliability, Governance, Metering &
  metrics, Photonic, Sheet jobs. **The page mounts and the Distributed tab runs
  correctly (verified). The other five tabs have NOT been clicked yet — verify them
  first thing.**

---

## IBM Quantum step (built, tested against a recorded transport)

| File | What |
|---|---|
| `src/server/quantum_step.js` | `run_quantum_step`, `submit_job`, `get_job_status`, `fetch_job_result`, `emulate_job` |
| `src/core/quantum_preflight.js` | `validate_preflight`: caps, plan and mode rules, local check, no network |
| `src/core/quantum_result.js` | `clean_quantum_result`, the only way results leave |
| `src/server/ibm.js` | 5-minute proactive refresh, one retry on 401, estimator, checkpoint before submit, tag lookup |
| blocks `ibm_quantum_step`, `ibm_emulator_step` | `out` and `fallback` ports, only one runs |
| BPMN `ibmTask` | same step; hardware or emulator; raises `QUANTUM_FALLBACK` |
| Settings | caps: qubits, two-qubit depth, shots, plan |
| docs, examples | `docs/IBM_QUANTUM_STEP.md`, `examples/run_quantum_step.mjs`, flow `quantum-step-with-fallback` |
| tests | `tests/quantum_step.js`, plus one group in `tests/flow_blocks.js` |

Verified live: the example flow runs and takes the results branch; the Settings fields
show; all six Platform tabs run.

---

## The Assistant (built 2026-12-24)

Your own model key, set in Settings → AI models; the panel opens from the top bar or
Ctrl+J. Modes: build, from code, fix, explain. Plan, safety rules and provider sources:
`docs/AI_AGENT_PLAN.md`. Code: `src/agent/`, `src/server/agent_api.js`,
`public/app/agent_panel.js`. Tests: `tests/agent.js` (20, all with stand-in models).

Keys are in `data/ai_keys.json`, apart from the settings a page can read. The same work
fixed a leak: `GET /api/v4/settings` returned the saved IBM key. It no longer does.

**Not verified:** no real provider has been called. Mistral, OpenRouter, Groq and Ollama
addresses were not checked against their documents.

---

## The Terminal (runs code since 2026-12-24)

`public/app/pages/terminal.js` runs Python (`exec`) and `.sq` (`run_sq`) through the
kernel bridge with `?session=terminal`, a second Python process, so its Stop and
Restart leave notebooks alone. `interrupt({ dropQueued: true })` also drops waiting
runs. Rich output is drawn by `public/app/py_output.js`, shared with Notebooks.
`tests/terminal.js` runs every example on the page: change them together.

The system Python (`C:\Python314`) has no SciPy, so circuits' QASM export, typed
circuits and the function list fail until it is installed or another interpreter is set.

---

## Left to do

### 0. First real model run (the user's key)

Add a key, press List models, pick one, ask for a small flow. Watch for a provider
rejecting a request field (`max_completion_tokens` / `max_tokens`, tool schema).

### 1. First real hardware run (the user's, not ours)

Nothing here has been sent to IBM. On the first real run confirm: the estimator result
shape (`data.evs`, `data.stds`), the job-list lookup by tag (`GET /jobs?tags=`),
and that `IBM-API-Version: 2026-04-15` is accepted. Sessions and batches take an id the
user already opened; this app does not open one.

### 2. GPU rows: leave them honest

**CG-018, V2-075, CMP-097** are GPU rows with no GPU backend in this build. Partial only,
through `src/core/distributed.js` `TARGETS`, where `gpu` says "NOT available".

### 3. Release gate: passes

On 2026-12-24 `tests/release_gate.js` passed every step, including JavaScript and
Python parity and the pyarrow check of Parquet files. The bridge suite still
reports DEGRADED for what needs the Sansqrit Python SDK.

The gate needs a Python with numpy, scipy and pyarrow. It is in a temporary folder
that a cleanup can remove; to make it again:

```powershell
C:\Python314\python.exe -m venv $env:TEMP\sqvpy
```

```powershell
$env:TEMP\sqvpy\Scripts\python.exe -m pip install --only-binary=:all: numpy scipy pyarrow
```

Then set `SANSQRIT_PYTHON` to that `python.exe`. Do not use `..\pyenv`: its path is
so long that installs fail on Windows.

Closing sequence, in order: `scripts\project_files.mjs`, `scripts\supply_chain.mjs`,
`scripts\compatibility.mjs`, `scripts\coverage.mjs`, `scripts\rtm.mjs`,
`tests\engine_server.js`, `tests\release_gate.js`.

---

## Sources to cite for any IBM REST work

- [Sampler with the REST API](https://quantum.cloud.ibm.com/docs/en/ibm-quantum-compute/sampler-rest-api)
- [Set up to use IBM Quantum Platform with REST API](https://quantum.cloud.ibm.com/docs/en/ibm-quantum-platform/cloud-setup-rest-api)
- [Backends — Qiskit Runtime REST API](https://quantum.cloud.ibm.com/docs/en/api/qiskit-runtime-rest/tags/backends)
