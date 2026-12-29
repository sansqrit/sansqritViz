# Sansqrit Visual

A local quantum workspace: circuit composer, flow canvas, BPMN processes, notebooks, terminal, a sparse Matrix Engine,
simulators, transpiler, error correction, IBM Quantum hand-off and an AI assistant. Node.js server, plain-JavaScript
pages, Rust engine, Python bridge. **No npm packages and no Rust crates.**

> **New here (human or AI model)? Read [GEMINI.md](GEMINI.md) first.** It says what to read, what to do next and how to
> push without breaking things. The work list is `reports/Sansqrit_Gemini_Plan.xlsx`.

## Status, honestly

Not everything is complete. Of 1,393 catalog rows: 1,027 marked implemented, 284 partial, 26 not implemented,
49 need something external, 7 are not code. A row is marked when the check it names passes, which does **not** prove the
check covers the row's acceptance text: 4 of 8 rows opened by hand fell short. Never tested: the Assistant with a real
model key, and real IBM hardware. Details: [HANDOFF.md](HANDOFF.md).

## Quick start

| Need | Version | For |
|---|---|---|
| Node.js | 18 or newer | server, tests (no `npm install` needed) |
| Rust (cargo) | stable, edition 2021 | building the engine |
| Python | 3.10+ | Terminal, notebooks, script tasks; NumPy + SciPy for the full tests |
| Sansqrit Python SDK | 2.0.0a42 | **not in this repository**; set its `src` folder on the Compute page or in `SANSQRIT_SDK_SRC` |

```sh
node scripts/build_engine.mjs     # builds rust/bin/sqv-engine (offline)
npm start                         # http://localhost:3000   (npm run open also opens the browser)
node scripts/validate.mjs         # everything that must pass before a push
```

### One-Click Run on macOS (Apple Silicon & Intel)

- **Finder one-click**: Double-click [`START-Mac.command`](START-Mac.command) — it checks Node.js & Python, compiles the native macOS Rust engine (`rust/bin/sqv-engine`) offline if needed, starts the server, and opens Sansqrit Visual in your browser automatically.
- **Single-command Terminal install & launch**:

```bash
git clone https://github.com/sansqrit/sansqritViz.git && cd sansqritViz && ./START-Mac.command
```

## Architecture

```mermaid
flowchart TB
  subgraph Surfaces
    UI[Browser pages<br/>public/app]
    CLI[CLI bin/sqv.js]
    PYC[Python client python/]
    MCP[MCP src/server/mcp.js]
  end
  subgraph Server[Node server 127.0.0.1 - src/server]
    SRV[server.js<br/>legacy /api] --- V4[api_v4.js /api/v4]
    V4 --> FLOW[flow_api.js]
    V4 --> PY[api_python.js]
    V4 --> IBM[ibm.js + quantum_step.js]
    V4 --> AG[agent_api.js]
    V4 --> PUB[api_public.js /api/public]
    V4 --> ENG[engine.js]
  end
  subgraph Execution
    RUST[[Rust engine rust/<br/>one JSON request per line]]
    CORE[JS core src/core<br/>simulators, transpiler, Matrix Engine]
    FW[Flow worker src/flow]
    BPMN[src/bpmn/engine.js]
    KERNEL[[Python kernel bridge/sansqrit_kernel.py]]
  end
  subgraph Storage[Local files, never committed]
    DATA[(data/ workspace/ jobs/)]
  end
  UI --> SRV
  UI --> CORE
  CLI --> ENG
  PYC --> PUB
  MCP --> PUB
  ENG --> RUST
  FLOW --> FW --> RUST
  FLOW --> BPMN --> FW
  FW -->|Python block / script task| SCRIPT[[python -I]]
  PY --> KERNEL
  IBM -->|only with the user's key| CLOUD((IBM Quantum))
  AG -->|only with the user's key| LLM((Model provider))
  Server --> DATA
```

Some documents about this build are generated from the code: `docs/ENGINE_API.md`, `docs/counts.json`,
`docs/SBOM.cdx.json`, `docs/SUPPLY_CHAIN.*`, `docs/RTM.*`, `docs/COVERAGE*`. Never edit or hand-merge them.
More: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Main flows

### A circuit or tool call
```mermaid
sequenceDiagram
  participant P as Page / CLI
  participant S as Node server
  participant E as engine.js
  participant R as sqv-engine
  P->>S: POST /api/v4/engine or /api/v4/tools (session token)
  S->>E: operation name + JSON args
  E->>R: one line on stdin
  R-->>E: {id, ok, result | error}
  E-->>P: result (no silent fallback: an error stays an error)
```

### A flow or BPMN process
```mermaid
flowchart LR
  A[Canvas saves a graph] --> B[/api/v4/flow or /api/v4/process/]
  B --> C[Worker runs blocks in order]
  C --> D{Block type}
  D -->|data / chart| E[JavaScript]
  D -->|engine| F[Rust]
  D -->|python / script task| G[python -I + SDK path]
  D -->|quantum hardware / emulator| H[quantum_step.js: pre-flight, submit or resume, poll, clean]
  C --> I[Each output feeds the next; conditions on connections choose the path]
```

### IBM Quantum hand-off
Credentials (yours, entered on the page or `IBM_CLOUD_API_KEY` / `IBM_QUANTUM_SERVICE_CRN`) -> token with refresh ->
backend discovery -> pre-flight limits -> idempotent submit -> poll -> **mandatory output cleaning and normalisation**
-> next block. The emulator labels every result as emulated inside the payload. See [docs/IBM_QUANTUM_STEP.md](docs/IBM_QUANTUM_STEP.md).

### Terminal and notebooks
Page -> `/api/v4/py/...` -> `pybridge.js` -> long-running Python kernel. The Terminal has its own kernel
(`?session=terminal`). This runs real code with your rights; it is not a sandbox.

### Assistant
Page panel (Ctrl+J) -> `/api/v4/agent` -> `src/agent` -> your chosen provider -> answer is checked before use.
See [docs/AI_AGENT_PLAN.md](docs/AI_AGENT_PLAN.md).

## Where everything is

| Path | Contents |
|---|---|
| `src/server/` | `server.js` (start, legacy routes), `api_v4.js` (router), `engine.js` (Rust client), `flow_api.js`, `api_python.js` + `pybridge.js`, `ibm.js`, `quantum_step.js`, `agent_api.js`, `api_public.js`, `mcp.js`, `tool_worker.js` |
| `src/core/` | circuit, gates, statevector, density, stabilizer, MPS, sparse and trajectory simulators, planner, transpiler, mapping, exporters (QASM, QIR, QPY, OpenPulse), ZX, noise, QEC, QML, optimise, chemistry, `matrix_engine.js`, Parquet and data I/O, SHA-256 |
| `src/flow/` | `catalog.js` (block list), `engine.js`, `worker.js`, `services.js` (files, HTTP, SQLite, Python, quantum step), `table.js`, `blocks/{data,learn,quantum,output,native}.js`, `legacy.js` |
| `src/bpmn/`, `src/dsl/` | process engine; `.sq` language interpreter and standard library |
| `src/{agent,contracts,plugins,jobs,store,ml,data,ops,execute,export,blocks}` | assistant, API contracts and runtime, signed plugins, job store, storage, models, data adapters, operations, legacy blocks |
| `rust/src/` | one file per operation group (list below) |
| `public/app/` | `main.js` (shell, sidebar, hash router), `ui.js`, `charts.js`, `editor.js`, `circuit_canvas.js`, `pages/<id>.js` (one per route `#/<id>`) |
| `public/` (other) | original canvas and static assets |
| `bridge/`, `python/` | Python kernel; standard-library client |
| `tests/` | `run_all.js`, `release_gate.js`, `catalog_checks.mjs`, one file per area |
| `scripts/` | build, validate and report generators |
| `docs/`, `examples/`, `notebooks/`, `precomputed/`, `benchmarks/` | documentation and samples |

### Rust engine
Entry points: `sqv-engine list`, `sqv-engine run <op> [json]`, `sqv-engine serve`. Each module exports
`pub const OPS: &[Op]`; `rust/src/lib.rs` `registry()` lists the modules. Shared: `json.rs` (own JSON), `num.rs`, `circuit.rs`.

| Area | Modules |
|---|---|
| Simulation | sim, stab, ops_sim, tn, repr, linalg, symbolic, dynamics |
| Compiler and interop | compile, compiler, passes, routing, qir, interop, formats, script, calib |
| Algorithms, learning, optimisation | algo, library, learning, mlbench, grad, stats, opt, decompose, industry, chem |
| Matrix and caching | matrix, cachebench, study, columnar |
| Error correction, network | qec, ft, network |
| Data, platform, assurance | data, platform, workbench, assurance, claims, report, exactness, engineering, qinfo |

Every operation with its arguments: [docs/ENGINE_API.md](docs/ENGINE_API.md).

### HTTP routes
`/api/v4/`: session, system, settings, engine, tools, flow, blocks, process, py/, ibm, agent, apikeys, connectors,
data/sqlite, datasets, runs, store, ws/ (workspace files). `/api/public/v1/openapi.json`: keyed public API.
Legacy `/api/`: run, compile, export, examples, blocks, etl, upload, jobs/*, github/*, settings, health, metrics.

### Pages
home, workspace, recents, catalog, compute, composer, flow, process, notebook, terminal, algorithms, experiments,
transpiler, simulators, qec, estimator, matrix, matrixlab, qinfo, optimize, qml, chemistry, dynamics, domains, lab,
learn, functions, engine, platform, connectors, jobs, settings, help.

### Matrix Engine
Sparse: only non-zero entries are stored, so size is cheap (up to 1e9 rows or columns in the page, 8x8 window).
Limits are on non-zeros (100,000 per operand) and products (250,000). See [docs/MATRIX_ENGINE.md](docs/MATRIX_ENGINE.md).

## Security rules
Server listens on 127.0.0.1; write, Python and git endpoints need a per-session token and same origin. Keys live in
`data/` (ignored by git). Never log a token. Python cells and the Terminal are not sandboxed.

## Counts

<!-- counts:begin -->
276 native engine operations in 32 groups, 424 Rust tests, 78 JavaScript core modules and 40 app pages. Which catalog rows these cover is listed in [docs/COVERAGE_SUMMARY.md](docs/COVERAGE_SUMMARY.md); the API is in [docs/ENGINE_API.md](docs/ENGINE_API.md) and [docs/COMPILER_SDK.md](docs/COMPILER_SDK.md).
<!-- counts:end -->

## Licence
Apache-2.0: see `LICENSE`. Parts of the code first arrived under the MIT licence; that notice is kept in `LICENSE-MIT`, as MIT requires.
The original visual builder's own manual is in [docs/LEGACY_README.md](docs/LEGACY_README.md).