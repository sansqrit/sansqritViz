# What this is actually built out of

The picture in the original specification described a system that does not exist: twelve layers, a
gateway that is always there, a "Matrix Intelligence Core" sitting between the compiler and the
orchestrator, an enterprise-operations column that repeated the platform column beside it, and a
builder written in Rust and WebAssembly. This page is the corrected one. Every claim below is
checked by `plugins_are_signed_and_fenced_in`'s neighbour, `architecture_document_matches_the_code`
in `tests/catalog_checks.mjs`, which reads the code rather than this prose.

## The pieces, as they are

```
  surfaces        .sq DSL · visual canvas · notebooks · BPMN processes · terminal · CLI · Python client · MCP
                            every one of them a client of the same API
  ────────────────────────────────────────────────────────────────────────────────────────────
  control plane   contracts (nine of them) · one runtime, two modes · planner · quotas · the log
  ────────────────────────────────────────────────────────────────────────────────────────────
  execution       the Rust engine: 276 operations, dense state vector, MPS, decision diagrams,
                  density matrices, stabilisers — and the matrix cache, which lives in here
  ────────────────────────────────────────────────────────────────────────────────────────────
  foundations     storage (SMX) · connectors · supply chain · recovery · plugin host · audit
                  (one column: operations and platform management are the same work)
```

## The five corrections

### The builder is Node.js and plain JavaScript. The engine is Rust, and it is a native binary.

Rows AS-052 to AS-054 of the baseline said the builder is Rust compiled to WebAssembly. It is not,
and never was. The server is Node with no third-party packages; the pages are plain modules in
`public/app`; there is no WebAssembly anywhere in this repository — the only mentions of `.wasm` are
two lines of MIME-type table that would serve one if a file were ever added.

What *is* Rust is the engine in `rust/`: a native executable with no external crates, spoken to over
stdin and stdout, and called by the server, the CLI, the Python client and the MCP adapter alike.
"Rust" in these documents means that binary. It does not mean the user interface.

### There is no gateway in local mode.

The original picture drew a load balancer and an API gateway as permanent fixtures. In this build
the runtime has two modes (`src/contracts/runtime.js`): in local mode there is no boundary, no
queue, no quota, and `submit()` throws — the engine is called in-process. In service mode the
boundary, the queue, the quota and the key-decides-the-tenant rule all appear. The same `Result`
shape comes out of both; the difference is what stands in front of it.

### The matrix cache is part of execution, not a layer of its own.

"Matrix Intelligence Core" was drawn as a layer between the compiler and the orchestrator, which
made a cache sound like an architecture. It is a cache and a storage format, it lives inside the
execution layer with the simulators, and it is gated on measurement: `matrix_plan` reports a
break-even point it has measured, or `null` when a plan does not pay off. A cache that cannot show
the measurement does not get used.

### Operations and platform management are one column, not two.

The twelfth layer, "Enterprise Operations", repeated the platform-management column beside it:
audit, keys, quotas, backup, supply chain. They are the same work and they are listed once, in the
foundations row above. Nothing is lost by merging them; the duplication only ever made the picture
look larger than the system.

### The surfaces people actually use are on the picture, with their real status.

| Surface | Where it is | Status |
|---|---|---|
| Visual canvas | `public/app/pages/flow.js`, `src/flow/` | The main surface. Blocks run in a worker; a run can be stopped. |
| `.sq` DSL | `src/dsl/interpreter.js` | Interpreted, sandboxed (no `eval`, no constructor escape), 820 documented programs compile. |
| Notebooks | `public/app/pages/notebook.js`, `src/server/pybridge.js` | Python cells go to an interpreter the user chooses. Cells are **not** sandboxed. |
| BPMN processes | `src/bpmn/engine.js`, `public/app/pages/process.js` | Sequence flows with conditions, script tasks in Sansqrit Python. |
| Terminal | `public/app/pages/terminal.js` | Runs Python and Sansqrit (.sq) lines in a Python process of its own (`/api/v4/py/…?session=terminal`), so Stop there leaves notebooks alone. Real code with your own rights: session token and same origin are required. |
| CLI | `bin/sqv.js` | Engine, flows, processes, bundles, MCP. |
| Python client | `python/` | Standard library only; calls the same engine. |
| MCP | `src/server/mcp.js` | The public API's own routes and schemas, with its key check. |

## Where method choice happens today

Honestly: in two places, not one. The control-plane planner (`plan()` in
`src/contracts/runtime.js`) decides whether a request can be met at all and says why not when it
cannot. The engine separately chooses a simulator for a circuit and refuses when none fits
(`run_circuit`, tested by `run_circuit__chooses_and_refuses`). The specification asks for one
planner with one rule set; that is not yet true, and this page will say so until it is.

## What a reader should not take from this page

It describes the build in this repository on the date of the last commit to it. It is not a claim
about performance, about hardware, or about what any provider's machine will do. Those numbers live
in `docs/PERF.json`, `docs/COMPATIBILITY.md` and the model cards, each generated by something that
ran.
