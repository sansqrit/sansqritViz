# Matrix Engine: integration guide

All modules are dependency-free ES modules in `src/core/` and run in Node and in the browser.
Conventions: little-endian qubits (as Qiskit), controls listed first, amplitudes as interleaved `Float64Array`.

## Choose an entry point

| Need | Call |
|---|---|
| Run a circuit on whichever exact backend fits | `routeRun(circuit, {shots, seed, allowApproximate})` in `matrix_advanced.js` |
| Sparse matrix runtime | `new MatrixEngine().runCircuit(circuit, opts)` in `matrix_engine.js` |
| Fusion, factorised state, noise trajectories, pruning, gradients, exact arithmetic, decision diagrams | `matrix_advanced.js` |
| Cut a register in two, or propagate an observable backwards | `cutting.js` |
| Density matrices, entanglement, channels, tomography, shadows | `qinfo.js` |

```js
import { routeRun } from './src/core/matrix_advanced.js';
const r = routeRun({ qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] }, { shots: 1000, seed: 1 });
```

## From outside the app

```
node bin/sqv.js tools                                   # list the tools
node bin/sqv.js run_circuit --circuit bell.qasm         # command line
node bin/sqv.js mcp                                     # MCP server on stdio
GET  http://localhost:3000/api/v4/tools                 # REST (server running)
POST http://localhost:3000/api/v4/tools/<name>          # body = the tool's arguments
```

MCP client entry: command `node`, arguments `<project>/bin/sqv.js mcp`.
The tools are pure computations; none reads or writes files or uses the network.
REST calls run in a worker thread with a 120 second limit and are for local use only.

## Rules an integration must keep

- Show the backend that ran and whether the result is exact.
- Approximate methods (MPS, pruning, truncated propagation, finite shots) are opt-in and labelled with their error or bound.
- A refused job is an error with the reason, never a silent substitute.
- Sparse and structured methods do not make arbitrary dense 100-qubit states tractable.

## What the engine gives back

| Call | Comes back as |
|---|---|
| `routeRun(circuit, opts)` | `{ backend, reason, approximate, attempts, result, elapsedMs }`; the counts and amplitudes sit in `result` |
| `new MatrixEngine().runCircuit(circuit)` | `{ backend, probabilities, amplitudes: [{ index, bitstring, amplitude: [re, im], probability }], counts, notes, engine, norm, support, memoryBytes, elapsedMs }` |
| `runCircuitPlain(circuit, opts)` | `{ ok, result, stats }` — the same result, plus the caps and plan counters that run used |
| `new MatrixEngine().multiply(a, b)` | a `SparseMatrix`; `.toDense()` is interleaved real/imaginary |
| `compileProduct(a, b)` | a plan: `.evaluate(a, b)`, `.formulas()`, `.terms()`, `.fingerprint()` |
| `plan(expr)` / `explainEntry(p, i, j, values)` | a `StructuralPlan`, and one entry written out as `A[0,0]*B[0,1] + …` |
| `engine.numericSession(opts)` | `.evaluate(expr, bindings)` → `{ handle, value, work, hits, misses, ms }`; `work: 0` means it was already done |
| `compileLocalGate(width, wires, matrix)` + `applyGate(state, plan, matrix)` | a new `SparseState`; `.entries()` yields `[index, [re, im]]` with a BigInt index |
| `encodeSQR1` / `decodeSQR1`, `encodeSQCSR1` / `decodeSQCSR1` | bytes for one row, and a content-addressed bundle for a whole matrix |
| `benchmark(cfg)` | the timings of the run it just did, with the configuration beside them |

Anything the engine refuses raises `ValidationError`, `PatternMismatchError` or `ResourceLimitExceeded`,
all of them `MatrixEngineError`, and the message says what was refused and why.

## Verifying

```
node tests/matrix_engine_standalone.js    # the sixteen checks below: no server, no Python, no network
node tests/release_gate.js                # everything, with SANSQRIT_PYTHON set
```

`tests/matrix_engine_standalone.js` is the suite to run after wiring the engine into something of your
own: each check is one promise this guide makes, and it uses only the names listed above.

1. `routeRun` picks a backend, says which, and says the answer is exact.
2. A hard circuit is refused or run exactly, never quietly approximated.
3. `MatrixEngine` multiplies two sparse matrices.
4. A compiled product gives the same answer and reads like algebra.
5. The same shape with different numbers has the same fingerprint.
6. A plan refuses a matrix of a different shape.
7. A single entry can be explained in terms of its operands.
8. The expression cache reports a hit on the second plan.
9. A local gate on a sparse state matches the gate itself.
10. Going past a cap raises `ResourceLimitExceeded` rather than grinding on.
11. SQR1 encodes a row and decodes to the same row.
12. SQCSR1 bundles a matrix and reads it back entry for entry.
13. A numeric session hands back the same result for the same work.
14. `runCircuitPlain` gives the same probabilities as the dense simulator.
15. `MatrixEngine.runCircuit` agrees with the dense simulator and reports its work.
16. The benchmark reports measured times for the run it just did.

`node tests/release_gate.js` needs `SANSQRIT_PYTHON` pointing at an interpreter with numpy and scipy.
It checks syntax, all suites, JavaScript/Python amplitude parity and a server smoke test.

Publishing this engine as a package of its own, and folding it into another project's build, are
separate pieces of work: nothing here installs or publishes anything.
