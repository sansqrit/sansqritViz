"""Lines of code for the same task: Sansqrit Visual's Python client against plain NumPy.

Run with a Python that has NumPy: ``python examples/python/loc_benchmark.py``.
Both versions run, and their answers must agree, before the lines are counted.
Blank lines, comments and the ``def`` line are not counted; imports are shared by all tasks.
This measures typing only. NumPy code of this kind is a fair baseline for small circuits, not
for a user who already works with another quantum library.
"""
import inspect
import json
import statistics
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
import sqv_engine as sqv  # noqa: E402
from sqv_circuit import Circuit  # noqa: E402


def bell_sqv():
    return Circuit(2).h(0).cx(0, 1).expectation(ZZ=1, XX=1)


def bell_numpy():
    h = np.array([[1, 1], [1, -1]]) / np.sqrt(2)
    cx = np.array([[1, 0, 0, 0], [0, 0, 0, 1], [0, 0, 1, 0], [0, 1, 0, 0]])
    state = cx @ np.kron(np.eye(2), h) @ np.array([1, 0, 0, 0])
    x, z = np.array([[0, 1], [1, 0]]), np.diag([1, -1])
    return float(state @ (np.kron(z, z) + np.kron(x, x)) @ state)


def ghz_sqv():
    c = Circuit(5).h(0)
    for q in range(4):
        c.cx(q, q + 1)
    return c.expectation(XXXXX=1)


def ghz_numpy():
    n = 5
    state = np.zeros(2 ** n)
    state[0] = 1
    index = np.arange(2 ** n)
    state = (state[index & ~1] + np.where(index & 1, -1, 1) * state[index | 1]) / np.sqrt(2)
    for q in range(n - 1):
        state = state[index ^ ((index >> q & 1) << (q + 1))]
    return float(state @ state[index ^ (2 ** n - 1)])


def rotation_sqv():
    return Circuit(2).ry(0, 0.7).cx(0, 1).rx(1, 0.4).expectation(ZI=1)


def rotation_numpy():
    def rx(t):
        return np.array([[np.cos(t / 2), -1j * np.sin(t / 2)], [-1j * np.sin(t / 2), np.cos(t / 2)]])
    def ry(t):
        return np.array([[np.cos(t / 2), -np.sin(t / 2)], [np.sin(t / 2), np.cos(t / 2)]])
    cx = np.array([[1, 0, 0, 0], [0, 0, 0, 1], [0, 0, 1, 0], [0, 1, 0, 0]])
    state = np.kron(rx(0.4), np.eye(2)) @ cx @ np.kron(np.eye(2), ry(0.7)) @ np.array([1, 0, 0, 0])
    return float(np.real(state.conj() @ np.kron(np.diag([1, -1]), np.eye(2)) @ state))


def noise_sqv():
    return sqv.run("density", circuit=Circuit(1).x(0).to_dict(), noise={"depolarizing": 0.1})["top"][0]["p"]


def noise_numpy():
    x = np.array([[0, 1], [1, 0]])
    rho = x @ np.diag([1, 0]) @ x
    rho = 0.9 * rho + 0.1 * np.eye(2) / 2
    return float(rho[1, 1])


def grover_sqv():
    c = Circuit(2).h(0).h(1).cz(0, 1).h(0).h(1).x(0).x(1).cz(0, 1).x(0).x(1).h(0).h(1)
    return c.expectation(ZZ=1)


def grover_numpy():
    state = np.ones(4) / 2
    oracle = np.diag([1, 1, 1, -1])
    mean = np.full((4, 4), 1 / 4)
    state = (2 * mean - np.eye(4)) @ oracle @ state
    return float(state @ np.diag([1, -1, -1, 1]) @ state)


def lines(f):
    return sum(1 for x in inspect.getsource(f).splitlines()[1:] if x.strip() and not x.strip().startswith("#"))


def main():
    rows = []
    for task in ("bell", "ghz", "rotation", "noise", "grover"):
        ours, base = globals()[f"{task}_sqv"], globals()[f"{task}_numpy"]
        a, b = ours(), base()
        if abs(a - b) > 1e-9:
            raise SystemExit(f"{task}: {a} and {b} differ")
        rows.append({"task": task, "value": round(b, 12), "sansqrit_lines": lines(ours), "numpy_lines": lines(base), "reduction": 1 - lines(ours) / lines(base)})
    print(json.dumps({"tasks": rows, "median_reduction": statistics.median(r["reduction"] for r in rows)}))


if __name__ == "__main__":
    main()
