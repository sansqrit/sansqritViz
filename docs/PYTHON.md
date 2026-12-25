# Python client

The files in `python/` use only the standard library and call the Rust engine as a local process.
Build the engine first with `node scripts/build_engine.mjs`. Nothing is simulated in Python, and there
is no fallback when the engine is missing.

| File | Purpose |
|---|---|
| `python/sqv_engine.py` | `run(operation, **arguments)` for every operation |
| `python/sqv_functions.py` | one typed function per operation, generated from the engine |
| `python/sqv_circuit.py` | circuit builder, input checks and notebook explorer |

## Circuits and symbolic angles

```python
from sqv_circuit import Circuit, Parameter

t = Parameter("t")
c = Circuit(2).h(0).rx(1, 2 * t + 0.5).control(0).x(1)
print(c.parameters)
print(c.bind(t=0.3).expectation(ZZ=1))
print(c.bind(t=0.3).measure_all().sample(shots=1000, seed=7))
```

An angle expression is stored as text and parsed by the engine. It is never evaluated as Python code.
Observables are written with the highest qubit first.

## Checked inputs

`adapt(data, schema)` accepts a mapping, JSON text or an object with `to_dict()`, such as a pandas
data frame. It refuses missing fields, wrong types, wrong shapes and numbers that are not finite.
`quantity(5, "us", "time")` converts to the base unit and refuses a unit of another kind.

## Notebooks

`Explorer(circuit, t=0.3)` shows the diagram and a histogram. `explorer.set(t=1.2)` binds the new value
and runs again. Each explorer has a limit on qubits, shots and number of runs. `explorer.interact()`
adds sliders and needs the `ipywidgets` package; the sliders were not tested here because that package
was not installed.

## Lines of code

`examples/python/loc_benchmark.py` solves five small tasks with this client and with plain NumPy, checks
that the answers agree, and counts the lines. The median reduction is 75%. The sample is small, the tasks
were chosen by the author, and a user of another quantum library would see a smaller difference.
