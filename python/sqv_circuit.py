"""Circuit builder, input checks and notebook explorer for the Sansqrit Visual engine.

    from sqv_circuit import Circuit, Parameter
    t = Parameter("t")
    c = Circuit(2).h(0).rx(1, 2 * t + 0.5).control(0).x(1).measure_all()
    c.bind(t=0.3).sample(shots=1000, seed=7)

Standard library only. Every number comes from the engine; nothing is simulated here.
"""
from __future__ import annotations

import html
import json
import math
from typing import Any, Iterable, Mapping, Union

import sqv_engine as engine

__all__ = ["Circuit", "Parameter", "Explorer", "InputError", "adapt", "quantity"]


class InputError(ValueError):
    """The input was refused before anything ran; the message names the field."""


class Parameter:
    """A named angle, or an arithmetic expression of named angles. Never evaluated as Python code."""

    __slots__ = ("text",)

    def __init__(self, name: str):
        if not isinstance(name, str) or not name.isidentifier():
            raise InputError(f"parameter name {name!r} is not an identifier")
        self.text = name

    @classmethod
    def _of(cls, text: str) -> "Parameter":
        p = object.__new__(cls)
        p.text = text
        return p

    @staticmethod
    def _word(v: Any) -> str:
        if isinstance(v, Parameter):
            return f"({v.text})" if not v.text.isidentifier() else v.text
        return f"({_number(v, 'factor')!r})"

    def __add__(self, o): return self._of(f"{self._word(self)}+{self._word(o)}")
    def __radd__(self, o): return self._of(f"{self._word(o)}+{self._word(self)}")
    def __sub__(self, o): return self._of(f"{self._word(self)}-{self._word(o)}")
    def __rsub__(self, o): return self._of(f"{self._word(o)}-{self._word(self)}")
    def __mul__(self, o): return self._of(f"{self._word(self)}*{self._word(o)}")
    def __rmul__(self, o): return self._of(f"{self._word(o)}*{self._word(self)}")
    def __truediv__(self, o): return self._of(f"{self._word(self)}/{self._word(o)}")
    def __neg__(self): return self._of(f"(0)-{self._word(self)}")
    def __repr__(self): return f"Parameter({self.text})"


Angle = Union[float, int, Parameter]


def _number(v: Any, field: str) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise InputError(f"'{field}' must be a number, not {type(v).__name__}")
    if not math.isfinite(v):
        raise InputError(f"'{field}' must be finite")
    return float(v)


_ONE = "id x y z h s sdg t tdg sx sxdg".split()
_ANGLE = "rx ry rz p".split()
_TWO = "cx cy cz ch cs csdg swap iswap ecr".split()
_TWO_ANGLE = "rxx ryy rzz cp crx cry crz".split()
_THREE = "ccx ccz cswap".split()
_CONTROLLED = {"x": "cx", "y": "cy", "z": "cz", "h": "ch", "s": "cs", "sdg": "csdg", "p": "cp",
               "rx": "crx", "ry": "cry", "rz": "crz", "cx": "ccx", "cz": "ccz", "swap": "cswap"}


class Circuit:
    """A circuit description that grows by method calls. Each gate method returns the circuit."""

    def __init__(self, qubits: int, clbits: int = 0):
        if isinstance(qubits, bool) or not isinstance(qubits, int) or not 1 <= qubits <= 5000:
            raise InputError("'qubits' must be a whole number from 1 to 5000")
        self.qubits, self.clbits, self.ops = qubits, clbits, []
        self._controls: list = []

    def gate(self, name: str, qubits: Iterable[int], params: Iterable[Angle] = ()) -> "Circuit":
        qs = [self._qubit(q) for q in qubits]
        if self._controls:
            controls, self._controls = self._controls, []
            for _ in controls:
                if name not in _CONTROLLED:
                    raise InputError(f"no controlled form of '{name}' with {len(controls)} controls; use the engine's 'mcx' or a matrix")
                name = _CONTROLLED[name]
            qs = controls + qs
        if len(set(qs)) != len(qs):
            raise InputError(f"'{name}' uses a qubit twice: {qs}")
        op: dict = {"gate": name, "qubits": qs}
        ps = [p.text if isinstance(p, Parameter) else _number(p, f"{name} angle") for p in params]
        if ps:
            op["params"] = ps
        self.ops.append(op)
        return self

    def _qubit(self, q: Any) -> int:
        if isinstance(q, bool) or not isinstance(q, int) or not 0 <= q < self.qubits:
            raise InputError(f"qubit {q!r} is outside 0 to {self.qubits - 1}")
        return q

    def control(self, *qubits: int) -> "Circuit":
        """Control the next gate."""
        self._controls = [self._qubit(q) for q in qubits]
        return self

    def matrix(self, rows, *qubits: int) -> "Circuit":
        """A gate from a square matrix of complex numbers; the engine refuses it unless it is unitary."""
        size = 1 << len(qubits)
        if len(rows) != size or any(len(r) != size for r in rows):
            raise InputError(f"a gate on {len(qubits)} qubits needs a {size} by {size} matrix")
        self.gate("unitary", qubits)
        self.ops[-1]["matrix"] = [x for r in rows for v in r for x in (complex(v).real, complex(v).imag)]
        return self

    def measure(self, qubit: int, clbit: int) -> "Circuit":
        self.clbits = max(self.clbits, clbit + 1)
        self.ops.append({"gate": "measure", "qubits": [self._qubit(qubit)], "clbits": [clbit]})
        return self

    def measure_all(self) -> "Circuit":
        for q in range(self.qubits):
            self.measure(q, q)
        return self

    # ── the engine does the rest ──
    def to_dict(self) -> dict:
        if self._controls:
            raise InputError("control() is waiting for a gate")
        return {"qubits": self.qubits, "clbits": self.clbits, "ops": json.loads(json.dumps(self.ops))}

    @classmethod
    def from_dict(cls, data: Mapping) -> "Circuit":
        data = adapt(data, {"qubits": int, "ops": list})
        c = cls(data["qubits"], data.get("clbits", 0))
        c.ops = json.loads(json.dumps(data["ops"]))
        return c

    @property
    def parameters(self) -> list:
        """Free names, found by the engine's expression parser."""
        return engine.run("bind_parameters", circuit=self.to_dict(), values=[])["symbols"] if self._symbolic else []

    @property
    def _symbolic(self) -> bool:
        return any(isinstance(p, str) for o in self.ops for p in o.get("params", ()))

    def bind(self, **values: float) -> "Circuit":
        clean = {k: _number(v, k) for k, v in values.items()}
        return Circuit.from_dict(engine.run("bind_parameters", circuit=self.to_dict(), values=[clean])["bound"][0])

    def statevector(self) -> dict:
        return engine.run("statevector", circuit=self.to_dict())

    def sample(self, shots: int = 1024, seed: int = 1) -> dict:
        return engine.run("sample", circuit=self.to_dict(), shots=shots, seed=seed)["counts"]

    def expectation(self, **terms: float) -> float:
        """``c.expectation(ZZ=1, XI=0.5)``; words are written with the highest qubit first."""
        return engine.run("expectation", circuit=self.to_dict(), observable=[[k, v] for k, v in terms.items()])["value"]

    def equivalent(self, other: "Circuit") -> dict:
        return engine.run("equivalence", a=self.to_dict(), b=other.to_dict())

    def svg(self) -> str:
        """The diagram labels gates by name only, so free angles need no value."""
        shown = self.bind(**dict.fromkeys(self.parameters, 0.0)) if self._symbolic else self
        return engine.run("draw_circuit", circuit=shown.to_dict())["svg"]

    def _repr_svg_(self) -> str:
        return self.svg()

    def __repr__(self) -> str:
        return f"Circuit({self.qubits} qubits, {len(self.ops)} operations)"


def _simple(name: str, n: int, angle: bool):
    def method(self, *args):
        if len(args) != n + angle:
            raise InputError(f"{name} takes {n} qubit{'s' * (n > 1)}{' and an angle' if angle else ''}")
        return self.gate(name, args[:n], args[n:])
    method.__name__ = name
    method.__doc__ = f"Append '{name}' on {n} qubit{'s' * (n > 1)}{', angle in radians last' if angle else ''}."
    return method


for _names, _n, _a in ((_ONE, 1, 0), (_ANGLE, 1, 1), (_TWO, 2, 0), (_TWO_ANGLE, 2, 1), (_THREE, 3, 0)):
    for _g in _names:
        setattr(Circuit, _g, _simple(_g, _n, bool(_a)))


# ── input checks ────────────────────────────────────────────────────────────
_UNITS = {
    "angle": {"rad": 1.0, "deg": math.pi / 180, "turn": 2 * math.pi},
    "time": {"s": 1.0, "ms": 1e-3, "us": 1e-6, "ns": 1e-9},
    "frequency": {"Hz": 1.0, "kHz": 1e3, "MHz": 1e6, "GHz": 1e9},
    "length": {"m": 1.0, "nm": 1e-9, "um": 1e-6, "angstrom": 1e-10},
}


def quantity(value: Any, unit: str, kind: str, field: str = "value") -> float:
    """Convert to the base unit of its kind (rad, s, Hz, m); a unit of another kind is refused."""
    table = _UNITS.get(kind)
    if table is None:
        raise InputError(f"unknown kind {kind!r}; kinds: {', '.join(_UNITS)}")
    if unit not in table:
        raise InputError(f"'{field}': {unit!r} is not a unit of {kind}; units: {', '.join(table)}")
    return _number(value, field) * table[unit]


def adapt(data: Any, schema: Mapping[str, Any]) -> dict:
    """Check a mapping, a JSON text or a table object against ``{field: type or (rows, columns)}``.

    A shape uses ``None`` for a free length. Missing fields, wrong types, ragged or wrongly sized
    arrays and non-finite numbers are refused; nothing is filled in.
    """
    if isinstance(data, str):
        try:
            data = json.loads(data, parse_constant=lambda s: (_ for _ in ()).throw(InputError(f"{s} is not a finite number")))
        except json.JSONDecodeError as e:
            raise InputError(f"not valid JSON: {e}") from None
    elif hasattr(data, "to_dict") and not isinstance(data, Mapping):
        data = data.to_dict()
    if not isinstance(data, Mapping):
        raise InputError(f"expected fields and values, not {type(data).__name__}")
    out = dict(data)
    for field, want in schema.items():
        if field not in out:
            raise InputError(f"missing field '{field}'")
        v = out[field]
        if hasattr(v, "tolist"):
            v = out[field] = v.tolist()
        if isinstance(want, tuple):
            out[field] = _shaped(v, want, field)
        elif want is float:
            out[field] = _number(v, field)
        elif not isinstance(v, want) or (want is int and isinstance(v, bool)):
            raise InputError(f"'{field}' must be {want.__name__}, not {type(v).__name__}")
    return out


def _shaped(v: Any, shape: tuple, field: str) -> Any:
    if not shape:
        return _number(v, field)
    if not isinstance(v, (list, tuple)):
        raise InputError(f"'{field}' needs {len(shape)} more dimension{'s' * (len(shape) > 1)}")
    if shape[0] is not None and len(v) != shape[0]:
        raise InputError(f"'{field}' has length {len(v)}, expected {shape[0]}")
    if len(shape) > 1 and shape[1] is None and len({len(r) if isinstance(r, (list, tuple)) else -1 for r in v}) > 1:
        raise InputError(f"'{field}' has rows of different lengths")
    return [_shaped(x, shape[1:], f"{field}[{i}]") for i, x in enumerate(v)]


# ── notebooks ───────────────────────────────────────────────────────────────
class Explorer:
    """Rebind a circuit and rerun it, within a fixed limit on qubits, shots and reruns.

    In a notebook the last expression shows the diagram and a histogram. ``interact`` adds sliders
    when ipywidgets is installed; without it, call ``set(...)`` in a cell.
    """

    def __init__(self, circuit: Circuit, *, max_qubits: int = 16, max_shots: int = 10_000, max_runs: int = 200, seed: int = 1, **values: float):
        if circuit.qubits > max_qubits:
            raise InputError(f"{circuit.qubits} qubits is above this explorer's limit of {max_qubits}")
        self.circuit, self.max_shots, self.max_runs, self.seed = circuit, max_shots, max_runs, seed
        self.shots, self.runs, self.values, self.counts = min(1000, max_shots), 0, {}, {}
        self.names = circuit.parameters
        self.set(**{**dict.fromkeys(self.names, 0.0), **values})

    def set(self, shots: int | None = None, **values: float) -> "Explorer":
        unknown = sorted(set(values) - set(self.names))
        if unknown:
            raise InputError(f"the circuit has no parameter {', '.join(unknown)}")
        shots = self.shots if shots is None else shots
        if not 1 <= shots <= self.max_shots:
            raise InputError(f"shots must be between 1 and {self.max_shots}")
        if self.runs >= self.max_runs:
            raise InputError(f"this explorer has used its {self.max_runs} runs; make a new one to go on")
        new = {**self.values, **values}
        bound = self.circuit.bind(**new) if self.names else self.circuit
        measured = bound if any(o["gate"] == "measure" for o in bound.ops) else Circuit.from_dict(bound.to_dict()).measure_all()
        counts = measured.sample(shots, self.seed)
        self.values, self.shots, self.counts, self.bound = new, shots, counts, bound
        self.runs += 1
        return self

    def _repr_html_(self) -> str:
        top = max(self.counts.values())
        rows = "".join(f"<tr><td><code>{html.escape(k)}</code></td><td><div style='background:#2272b4;height:12px;width:{180 * v / top:.0f}px'></div></td><td>{v}</td></tr>"
                       for k, v in sorted(self.counts.items(), key=lambda x: -x[1])[:16])
        more = f"<p>{len(self.counts) - 16} more outcomes</p>" if len(self.counts) > 16 else ""
        named = ", ".join(f"{html.escape(k)} = {v:g}" for k, v in self.values.items()) or "no parameters"
        return f"<div><p>{named}; {self.shots} shots, seed {self.seed}, run {self.runs} of {self.max_runs}</p>{self.bound.svg()}<table>{rows}</table>{more}</div>"

    def interact(self):
        try:
            import ipywidgets
        except ImportError:
            raise RuntimeError("sliders need the ipywidgets package; without it use explorer.set(name=value)") from None
        return ipywidgets.interactive(lambda **v: self.set(**v), **{n: ipywidgets.FloatSlider(min=-math.pi, max=math.pi, value=self.values[n], continuous_update=False) for n in self.names})
