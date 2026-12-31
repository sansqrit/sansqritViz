# Sansqrit Visual

A local, offline-first quantum computing, scientific visualization, and data workbench: visual circuit composer,
3D Quantum & Atomic Lab, flow canvas, BPMN 2.0 + DMN 1.3 processes, two-way Jupyter (`.ipynb`) notebooks, terminal,
sparse Matrix Engine, multi-thread Rust & GPU/JS simulators, transpiler with dynamical decoupling, qLDPC/BP+OSD error
correction, SQD research chemistry, 2Q pulses & 2D Rydberg arrays, post-quantum cryptography (ML-KEM/ML-DSA/SLH-DSA),
direct IBM Quantum & Multi-Cloud QPU hand-off, OAuth 2.0 / Offline Swagger UI / 20-tool MCP server, and an AI assistant.
Node.js server, plain-JavaScript ES-module pages, native Rust engine, Python bridge. **No npm packages and no Rust crates.**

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

## Platform Capabilities

| Area | Highlights |
|---|---|
| **Personas, Workspace & Reproducibility** | Top-bar `Scientist / Engineer / Student` mode switcher curating sidebar & Home guidance; live IBM QPU status badge; drag-and-drop uploads (`.qasm`, `.sq`, `.sqnb`, `.ipynb`, `.cube`, `.fcidump`, `.bpmn`); Starter Project Templates; exact LCS Version Diff; local read-only Git status/diff modal; offline PKZIP folder export; Jobs multi-run TVD & Hellinger fidelity comparison + one-click Paper Repro Bundles (`.zip` with `manifest.json`, `circuit.qasm`, `results.json`, `reproduce.py`, `CITATION.bib`). |
| **Circuit Composer & Direct IBM Hardware** | Drag-and-drop canvas with OpenQASM 3 `for`-loop unrolling (`[a:b]`, `[a:step:b]`, `{set}`, `q[i+1]`), Quirk-style inline wire `P(\|1⟩)` meters, Quick Textbook Presets, Live Noisy Density-Matrix Preview (`sim_density`), Dirac ket algebra readout, inline parametric sliders, one-click ZX-calculus simplification, and direct **`Run on IBM`** hardware dispatch (also wired into Flow Canvas, Notebooks `%ibm`, Cloud Comparator, Mitigation Lab, and 3D Lab). |
| **Notebooks & Offline LaTeX Math** | Two-way Jupyter nbformat 4.5 `.ipynb` ↔ `.sqnb` import/export, `%ibm` hardware cell magic, zero-dependency `# @param` interactive slider widgets, reactive downstream `Stale` badges + `Run stale`, and a pure-JS offline LaTeX math renderer (`$...$` / `$$...$$`, matrices, fractions, bra-ket) across Notebooks and Tutorials. |
| **Transpiler, Calibration, DD & Multi-Thread Rust** | Live IBM backend calibration parser (`/api/v4/ibm/backend/:name/properties`) + reference QPU snapshots (`IBM Heron r2`, `IBM Eagle r3`, `Quantinuum H2-1`, `QuEra`); exact-identity `XY4` / `CPMG` / `YY` Dynamical Decoupling; LLVM QIR (`.ll`) download; direct **`Run on Multi-Thread Rust Engine`** using `std::thread::scope` across CPU cores. |
| **Fault-Tolerant QEC & Resource Estimation** | Exact IBM Bivariate Bicycle qLDPC codes (`[[72,12,6]]`, `[[90,8,10]]`, `[[108,8,10]]`, Gross `[[144,12,12]]`) with live CSS & GF(2) verification, Min-Sum BP+OSD-0 decoder, interactive 2D+t Spacetime DEM + Stim `.dem` export; Resource Estimator milestone presets (RSA-2048, FeMoCo, Hubbard, AES-128), `qldpc_bb` & `cat_qubit` schemes, and Magic State Cultivation comparison toggle. |
| **Research Chemistry, Pulses, QML & PQC** | IBM Sample-Based Quantum Diagonalization (SQD) with self-consistent configuration recovery, Molpro/PySCF `FCIDUMP` import/export & $Z_2$ tapering; 9-level 2-transmon `CR`/`CZ` entangling pulses with leakage/ZZ crosstalk & QASM 3 `defcal`; 2D Rb-87 Rydberg blockade array (unitary Strang split-operator) & 2D Rabi Chevron; QML Barren Plateau variance scaling analyzer; NIST Post-Quantum Cryptography (`ML-KEM`, `ML-DSA`, `SLH-DSA`) & CBOM scanning. |
| **3D Quantum & Atomic Lab (`#/quantum3d`)** | 8 WebGL2 + native Rust research tabs: Research Studio (46 circuits, 32 gates, partial trace, 22 Lindblad models), 112 native Rust Advanced Studies, Scientist Campaigns & Sweeps (LaTeX/BibTeX/Python export), Atoms & Orbitals with Gaussian `.cube` DFT volumetric orbital import, Bonding & MD, 3D Gate Bench, Calibration & TDSE (Hahn/CPMG/XY-4/FFT/Wigner + IBM QPU calibration dispatch), and Scale Explorer. |
| **Multi-Cloud QPUs, Synthesis, BPMN/DMN & Flow** | Opt-in Multi-Cloud QPU adapters (`/api/v4/cloud/*`) for IonQ v0.3, AWS Braket, Azure Quantum & QuEra; Functional Synthesizer with Boolean/Arithmetic Oracle DSL & exact Mottonen $R_Y$/$R_Z$ state preparation; BPMN 2.0 canvas + DMN 1.3 FEEL decision tables; Flow Canvas with 1,014 real-world examples, reusable `.sq` Sub-Flows & Batch Variable Sweeps. |
| **REST API v1, OAuth 2.0, Offline Swagger & MCP** | Full-environment REST API v1, 100% offline Swagger UI (`/swagger`, `/api/public/v1/docs`), OAuth 2.0 server (RFC 8414/9728 discovery, Client Credentials, Auth Code + PKCE S256, rotating Refresh Tokens, Introspect & Revoke), and a 20-tool Streamable HTTP MCP endpoint (`/mcp`) with live `Copy curl` tester. See [docs/QUANTUM3D_API_MCP_GUIDE.md](docs/QUANTUM3D_API_MCP_GUIDE.md). |
| **Illustrated Tutorials & Reference Handbook** | **513+ chapters across 22 Parts** (`#/learn`), each 2,000+ words with offline animated SVG diagrams, worked code/math tables, self-check quizzes, and 10 live interactive QASM circuit labs. |

## REST API v1, OAuth 2.0, Offline Swagger UI & MCP

Sansqrit Visual ships a full-environment **REST API v1**, an offline **OpenAPI 3.1 Swagger UI**, a local RFC-compliant **OAuth 2.0 server**, and a **Model Context Protocol (MCP)** server (`2025-06-18`) so scripts, CI pipelines, and AI agents (Claude Desktop, Cursor, VS Code, Antigravity, or custom clients) can control the engine, sweeps, workspace, saved runs, settings, and BPMN workflows locally with least-privilege scopes.

> In-app control center: open **`#/apidocs`** (`API, OAuth & MCP` in the sidebar) to create keys/OAuth clients, browse Swagger, and run live MCP tool calls with **`Copy curl`**. Note the default server port is `http://localhost:3000` (replace with `:3456` if you override `PORT=3456`).

### 1. Create an API Key or OAuth 2.0 Token

**Option A — Scoped Personal API Key (`sqv_...`)** (shown once, stored as SHA-256 hash in `data/api_keys.json`):

```sh
node scripts/api_key.mjs create "my laptop"     # prints sqv_... once
node scripts/api_key.mjs list                   # list key IDs, names & scopes
node scripts/api_key.mjs revoke <key_id>        # immediately revoke a key
```

You can also create/revoke scoped keys in the UI under **Settings → API keys** or **`#/apidocs`**.

**Option B — OAuth 2.0 HS256 JWT (`eyJ...`)**:

Create an OAuth client in **`#/apidocs`**, then exchange credentials for a scoped Bearer token (supports `client_credentials`, `authorization_code` + PKCE `S256`/`plain`, and rotating `refresh_token`):

```sh
curl -s -X POST http://localhost:3000/oauth/token \
  -H "Content-Type: application/json" \
  -d '{"grant_type":"client_credentials","client_id":"<CLIENT_ID>","client_secret":"<CLIENT_SECRET>","scope":"read run lab workspace:read mcp"}'
```

| OAuth 2.0 Endpoint | Purpose |
|---|---|
| `GET /.well-known/oauth-authorization-server` | RFC 8414 Authorization Server metadata |
| `GET /.well-known/oauth-protected-resource` | RFC 9728 Protected Resource metadata (for MCP clients) |
| `GET` / `POST /oauth/authorize` | Authorization Code + PKCE (`S256` / `plain`) consent screen |
| `POST /oauth/token` | Issue tokens (`client_credentials`, `authorization_code`, `refresh_token`) |
| `POST /oauth/introspect` | RFC 7662 token inspection |
| `POST /oauth/revoke` | RFC 7009 token & refresh-token revocation |

**Available scopes (13):** `read`, `run`, `jobs`, `workspace:read`, `workspace:write`, `runs:read`, `runs:write`, `lab`, `workflows`, `settings:read`, `settings:write`, `mcp`, `admin` (grants all).

### 2. Using the REST API v1 & Offline Swagger UI

- **Swagger UI (100% offline, zero CDN):** `http://localhost:3000/swagger` (aliases: `/api-docs`, `/api/public/v1/docs`, `/api/public/v1/swagger`)
- **OpenAPI 3.1 Spec:** `GET http://localhost:3000/api/public/v1/openapi.json`
- **Auth Header:** `Authorization: Bearer <sqv_key_or_oauth_jwt>` (or `X-API-Key: <key>`)

| Method & Path | Scope | Description |
|---|---|---|
| `GET /api/public/v1/health` | Public | Server/engine health, op count, discovery links |
| `GET /api/public/v1/auth/me` | Authenticated | Active API key or OAuth JWT identity, scopes & expiry |
| `GET /api/public/v1/env/status` | `settings:read` / `read` | CPU, RAM, versions, op count, workspace & runs summary |
| `GET` / `PATCH /api/public/v1/env/settings` | `settings:read` / `settings:write` | Read or update non-secret lab defaults (`theme`, `defaultShots`, `defaultSeed`, `labNote`) |
| `GET /api/public/v1/operations?q=` | `read` | List/search native Rust engine operations with examples |
| `POST /api/public/v1/run` | `run` | Run one native Rust engine operation synchronously |
| `GET` / `POST /api/public/v1/jobs` | `jobs` / `run` | List or start async background jobs (max 4 concurrent) |
| `GET /api/public/v1/jobs/{id}` | `jobs` / `run` / `read` | Check job status (`queued`, `running`, `succeeded`, `failed`, `cancelled`) |
| `POST /api/public/v1/jobs/{id}/cancel` | `jobs` / `run` | Cancel a queued or running job |
| `GET /api/public/v1/jobs/{id}/artifact?version=` | `jobs` / `run` / `read` | Retrieve finished result stamped with engine version |
| `GET /api/public/v1/workspace?path=` | `workspace:read` / `read` | List files in the workspace |
| `GET` / `POST` / `DELETE /api/public/v1/workspace/file` | `workspace:read` / `workspace:write` | Read, write (auto-`.history` snapshot), or trash a workspace file |
| `GET` / `POST /api/public/v1/runs` | `runs:read` / `runs:write` | List or save scientific run records with provenance |
| `GET` / `DELETE /api/public/v1/runs/{id}` | `runs:read` / `runs:write` | Fetch or delete a saved run |
| `POST /api/public/v1/lab/sweep` | `lab` / `run` | Multi-point Rust parameter sweep (up to 64 pts) with mean, std, 95% CI, slope, $R^2$ & SHA-256 provenance |
| `POST /api/public/v1/workflows/validate` | `workflows` / `run` | Validate a BPMN / quantum workflow graph |
| `POST /api/public/v1/workflows/run` | `workflows` / `run` | Execute a BPMN / quantum workflow and return trace & variables |
| `GET` / `POST /api/public/v1/mcp` | `mcp` (per-tool scope) | Streamable HTTP MCP alias (same as `/mcp`) |

**Quick REST examples:**

```sh
# 1. Health check (no auth required)
curl http://localhost:3000/api/public/v1/health

# 2. Run a Bell-state statevector on the native Rust engine
curl -X POST http://localhost:3000/api/public/v1/run \
  -H "Authorization: Bearer $SQV_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"operation":"statevector","arguments":{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}}'

# 3. Run a depolarizing-noise parameter sweep with statistics & provenance
curl -X POST http://localhost:3000/api/public/v1/lab/sweep \
  -H "Authorization: Bearer $SQV_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"operation":"density","parameter":"noise.depolarizing","values":[0,0.02,0.05,0.1],"baseArguments":{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}}'
```

Limits enforced before execution: body `4 MiB`, `30` qubits, `1,000,000` shots, `120 s` per call, `4` concurrent jobs, `64` sweep points.

### 3. Connecting LLMs & Agents via MCP (`src/server/mcp.js`)

Sansqrit Visual exposes **MCP over two transports** (JSON-RPC 2.0, protocol `2025-06-18`), backed 1-to-1 by the exact REST routes and scope checks above:

- **Streamable HTTP** (`GET` discovery, `POST` JSON-RPC 2.0): `http://localhost:3000/mcp` (always exposes the full **20 tools, 5 resources, 4 prompts**)
- **Stdio** (newline-delimited JSON-RPC 2.0): `node scripts/mcp_server.mjs --full` (20 tools, 5 resources, 4 prompts) or omit `--full` for the **7 core engine tools** only.

**Stdio MCP client config** (Claude Desktop, Cursor, VS Code, Antigravity):

```json
{
  "mcpServers": {
    "sansqrit": {
      "command": "node",
      "args": ["/path/to/sansqritViz/scripts/mcp_server.mjs", "--full"],
      "env": { "SQV_API_KEY": "sqv_<your_key>" }
    }
  }
}
```

**Streamable HTTP MCP client config:**

```json
{
  "mcpServers": {
    "sansqrit_http": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer <sqv_key_or_oauth_jwt>" }
    }
  }
}
```

**Quick `curl` test against HTTP MCP:**

```sh
# List all 20 MCP tools
curl -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer $SQV_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# Call a tool (e.g. run a Rust engine operation)
curl -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer $SQV_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_operations","arguments":{"q":"qec"}}}'
```

| MCP Capability | Available Entries |
|---|---|
| **7 Core Engine Tools** | `list_operations`, `run_operation`, `start_job`, `job_status`, `job_artifact`, `cancel_job`, `health` |
| **13 Full-Env Tools** (`--full` / HTTP) | `auth_whoami`, `system_status`, `settings_get`, `settings_update`, `workspace_list`, `workspace_read`, `workspace_write`, `workspace_delete`, `runs_list`, `runs_get`, `runs_save`, `lab_sweep`, `workflow_run` |
| **5 Live Resources** | `sansqrit://openapi`, `sansqrit://operations`, `sansqrit://env/status`, `sansqrit://workspace`, `sansqrit://runs` |
| **4 Scientist Prompts** | `benchmark_molecule`, `qec_threshold_campaign`, `noise_mitigation_study`, `hardware_preflight_audit` |

> In stdio mode, `workflow_run` returns `unsupported_in_stdio_use_http_mcp` — use HTTP `/mcp` to execute live BPMN workflows. Full reference: [docs/QUANTUM3D_API_MCP_GUIDE.md](docs/QUANTUM3D_API_MCP_GUIDE.md).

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
`/api/v4/`: session, system, settings, engine, tools, flow, blocks, process, py/, ibm (run, backends, properties),
cloud/ (IonQ, Braket, Azure, QuEra), git/ (read-only status, diff), agent, apikeys, oauth/clients, connectors,
data/sqlite, datasets, runs, store, ws/ (workspace files).
Public & Standards: `/api/public/v1/*`, `/api/public/v1/openapi.json`, `/swagger`, `/api/public/v1/docs`,
`/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource`, `/oauth/{authorize,token,introspect,revoke}`, `/mcp` (Streamable HTTP MCP).
Legacy `/api/`: run, compile, export, examples, blocks, etl, upload, jobs/*, github/*, settings, health, metrics.

### Pages
home, workspace, recents, catalog, compute, composer, quantum3d, synthesize, flow, process, notebook, terminal,
algorithms, experiments, transpiler, simulators, qec, estimator, compare, matrix, matrixlab, qinfo, optimize, qml,
chemistry, dynamics, domains, pqc, lab, arcade, learn, packages, functions, engine, platform, connectors, jobs,
apidocs, settings, help.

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
