# Sansqrit Visual 4 — core module contract

Everything under `src/core/` is the shared quantum core. It is loaded **both by the browser**
(served at `/core/*.js`, used live by the composer) **and by Node** (server API, tests).

## Hard rules for every file in `src/core/`

1. Pure ES modules, zero dependencies, **no Node built-ins** (`fs`, `path`, `process`, `Buffer`, …) and no DOM access. Use `performance.now()` guarded by `typeof performance`.
2. Import only from sibling files in `src/core/`.
3. Conventions come from `gates.js` / `circuit.js` and match Qiskit: little-endian, qubit 0 is the least-significant bit, bit strings are printed with bit 0 on the right, controls come first in a controlled gate's qubit list.
4. Complex data is interleaved `Float64Array` (re, im). Matrices are row-major `Float64Array(2·d·d)` (see `linalg.js`).
5. Honest limits. Never fabricate a result and never fall back silently. When an input is outside what a backend can do, throw an `Error` subclass with a message that says what the limit is and what to use instead. Approximate methods must report their error/truncation.
6. Deterministic given `seed` (use `rng(seed)` from `linalg.js`).
7. Accept either a `Circuit` instance or its plain JSON (`Circuit.from(x)`), call `.validate()`, then `.bind(params)` (this also inlines custom gates and makes all params numeric).
8. JSDoc on every export. Keep code readable; no minification-style one-letter soup.

## Files you can rely on (read them, do not edit them)

| File | What it gives you |
|---|---|
| `expr.js` | `evalParam`, `parseExpr`, `freeSymbols`, `formatAngle` |
| `linalg.js` | `cmat`, `identity`, `zeros`, `mul`, `dagger`, `scale`, `add`, `kronLow`, `controlled`, `equalUpToPhase`, `processFidelity`, `zyz`, `isUnitary`, `fmtComplex`, `rng` |
| `gates.js` | `GATES`, `GATE_GROUPS`, `GATE_ALIASES`, `gateDef`, `hasGate`, `resolveOp(op) → {targets, controls, u}`, `opMatrix(op)` |
| `circuit.js` | `Circuit` (`from`, `toJSON`, `add`, `measure`, `measureAll`, `validate`, `parameters`, `bind`, `expand`, `inverse`, `layers`, `depth`, `countOps`, `stats`), `toColumns`, `fromColumns`, `isCliffordOp`, `bitstring`, `range` |
| `statevector.js` | `run`, `evolve`, `trajectory`, `unitary`, `probabilities`, `expectation`, `expectationPauli`, `blochVector`, `reducedDensity`, `sampleIndices`, `isDynamic`, `applyOp`, `applyK`, `apply1`, `fmtBytes`, `MAX_QUBITS` |

Gate ids: `id x y z h s sdg t tdg sx sxdg rx ry rz p u u2 r swap iswap iswapdg ecr dcx dcxdg rxx ryy rzz rzx
cx cy cz ch cs csdg csx csxdg cp crx cry crz cu ccx ccz cswap mcx mcz mcp measure reset barrier delay unitary`.
`cu` has three parameters (θ, φ, λ), i.e. it is Qiskit's `cu3`. An op may carry `controls: [...]` (extra positive controls),
`cond: {bits:[...], value}` (classical condition, bits[0] is the least-significant bit of `value`), `clbits: [c]` (measure).

## Result shape for anything that "runs a circuit"

```js
{
  backend: 'statevector' | 'density' | 'stabilizer' | 'mps' | 'sparse' | ...,
  qubits, clbits, shots, dynamic,
  counts: { '<clbit string, clbit 0 rightmost>': n },   // {} when there are no measurements
  measured: boolean,
  probabilities: Float64Array | null,   // over qubit basis states when the backend can afford it
  state: ... | null,                    // backend-specific
  elapsedMs,
  // backend-specific extras: truncationError, maxBond, purity, memoryBytes, notes: [strings]
}
```

## Tests

`tests/core/<name>.test.js`, using `tests/harness.js` (`suite`, `test`, `ok`, `eq`, `deepEq`, `close`, `throws`, `done`).
Run with `node tests/core/<name>.test.js`; the process must exit 0. Tests must check real outcomes against an
independent reference (the dense state vector, a closed form, or a brute-force computation), including negative and
boundary cases. Do not weaken an assertion to make it pass.
