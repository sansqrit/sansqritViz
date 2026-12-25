# Compiler SDK (version 4.0.0)

Three ways to reach the same engine: the command line (`node bin/sqv.js engine <operation>`), HTTP
(`POST /api/v4/engine/<operation>` on the local server) and Python (`python/sqv_engine.py`). Every
block below marked `engine:` is run by `node tests/catalog_checks.mjs`.

## Stable formats

### Circuit JSON

`{qubits, clbits, phase, ops:[{gate, qubits, params, clbits, cond, matrix}], gates:{}}`. Qubit 0 is the
least significant bit; control qubits come first.

Supported: standard gates, custom unitary `matrix` gates, measurement, reset, one classical condition
per operation, symbolic parameters and parameter vectors. A custom `matrix` is a flat row-major list of
real and imaginary parts, for example X is `[0,0, 1,0, 1,0, 0,0]`. Not supported: classical loops, pulse
instructions, mid-circuit classical arithmetic.

```json engine:statevector
{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}
```

### OpenQASM 2 and 3, `.sq`

Imported without executing anything; errors carry a line and column. Supported: register declarations,
standard-library gates, constant `for` ranges, measurement. Not supported: subroutines, pulse blocks,
runtime loops and other constructs that need a classical interpreter; these are reported, not skipped.

```json engine:import_circuit
{"format":"qasm3","source":"OPENQASM 3.0;\ninclude \"stdgates.inc\";\nqubit[2] q;\nh q[0];\ncx q[0], q[1];"}
```

```json engine:export_circuit
{"format":"qasm2","circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}
```

## Compiling

`translate` rewrites to a named basis (`ibm`, `zyz`, `u`, `rigetti`, `ion`, `neutral_atom`); `route` maps to
a coupling graph; `compile_optimize` runs the staged pass manager. An unknown basis is an error.

```json engine:translate
{"basis":"ibm","circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}
```

```json engine:route
{"topology":"line","circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,2]}]}}
```

```json engine:bind_parameters
{"circuit":{"qubits":1,"ops":[{"gate":"rx","qubits":[0],"params":["theta"]}]},"values":[{"theta":0.5}]}
```

## Python

```python
import sqv_engine as sqv
result = sqv.compile(sqv.bell(), target="ibm")
```

## Command line

```powershell
node bin/sqv.js engine translate --args request.json --out compiled.json
```

Exit code 0 means success, 1 means the operation failed (a JSON diagnostic is printed to stderr) and 2
means the command was malformed. `--out` writes a temporary file and renames it into place.
