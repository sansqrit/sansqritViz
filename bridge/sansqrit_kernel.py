#!/usr/bin/env python3
"""Sansqrit Visual 4 -- Python kernel bridge.

A long-lived child process of the Node server. It drives the Sansqrit V2 Python SDK and
runs notebook "Python" cells in a persistent namespace.

Protocol (UTF-8, one JSON object per line):

  request   {"id": <int>, "op": <str>, "args": {...}}                         (stdin)
  reply     {"id", "ok": true,  "result": {...}, "elapsed_ms": <float>}        (stdout)
            {"id", "ok": false, "error": {"type", "code"?, "message", "hint"?, "details"?, "traceback"?},
             "elapsed_ms": <float>}
  events    {"event": "ready", "pid", "protocol"}                              once, at start-up
            {"event": "stream", "id": <request id>, "name": "stdout"|"stderr", "text": <str>}
            {"event": "display", "id": <request id>, "display": {...}}

Protocol lines are written to a private duplicate of file descriptor 1. Descriptor 1 itself is
redirected to stderr and sys.stdout / sys.stderr are replaced by capturing streams, so neither
Python-level prints nor C-level writes of user code can corrupt the protocol.

`result` is always a JSON object and always carries `elapsed_ms`. SDK errors are passed through
unchanged (type, SQ-code, message, remediation as `hint`). Nothing is substituted for a failed call.
`exec` and `run_sq` run user programs: a failure of the *program* is reported inside the result
(`result.error`, with the output produced so far); the reply itself stays ok.

This file never writes into the SDK source tree. Run it with `python -B -u`.
"""
from __future__ import annotations

import ast
import base64
import builtins
import collections
import collections.abc
import dataclasses
import datetime
import enum
import importlib
import importlib.util
import inspect
import io
import json
import linecache
import math
import os
import pathlib
import platform
import sys
import threading
import time
import traceback
import warnings

KERNEL_VERSION = "1.0.0"
PROTOCOL = 1
KERNEL_FILE = os.path.abspath(__file__)

MAX_CAPTURE_CHARS = 2_000_000      # per stream, per request
ARRAY_CAP = 65_536                 # ndarray elements returned before truncation
LIST_CAP = 200_000                 # list elements returned before truncation
BYTES_CAP = 4_000_000
REPR_CAP = 20_000
TABLE_ROW_CAP = 500
MAX_SAFE_INT = 2 ** 53

os.environ.setdefault("MPLBACKEND", "Agg")

# ════════════════════════════════════════════════════════════════════════════
# protocol I/O
# ════════════════════════════════════════════════════════════════════════════
_PROTO = None
_PROTO_LOCK = threading.Lock()
_STDIN = None
_REAL_STDERR = sys.__stderr__


class _Request:
    """Output captured (and streamed) while one request runs."""

    def __init__(self, rid, stream=True):
        self.id = rid
        self.stream = stream
        self.parts = {"stdout": [], "stderr": []}
        self.size = {"stdout": 0, "stderr": 0}
        self.truncated = {"stdout": False, "stderr": False}
        self.pending = []
        self.pending_chars = 0
        self.last_emit = time.monotonic()
        self.lock = threading.RLock()

    def write(self, name, text):
        if not text:
            return
        with self.lock:
            room = MAX_CAPTURE_CHARS - self.size[name]
            self.size[name] += len(text)
            if room <= 0:
                if not self.truncated[name]:
                    self.truncated[name] = True
                return
            if len(text) > room:
                text = text[:room]
                self.truncated[name] = True
            self.parts[name].append(text)
            if not self.stream:
                return
            if self.pending and self.pending[-1][0] == name:
                self.pending[-1][1].append(text)
            else:
                self.pending.append((name, [text]))
            self.pending_chars += len(text)
            now = time.monotonic()
            waited = now - self.last_emit
            if self.pending_chars >= 4096 or waited >= 0.2 or ("\n" in text and waited >= 0.03):
                self.flush()

    def flush(self):
        with self.lock:
            pending, self.pending, self.pending_chars = self.pending, [], 0
            self.last_emit = time.monotonic()
        for name, chunks in pending:
            _send({"event": "stream", "id": self.id, "name": name, "text": "".join(chunks)})

    def text(self, name):
        out = "".join(self.parts[name])
        if self.truncated[name]:
            out += f"\n[output truncated: {self.size[name]} characters produced, {MAX_CAPTURE_CHARS} kept]\n"
        return out


class _Ctx:
    current = None


class _ByteSink:
    def __init__(self, owner):
        self._owner = owner

    def write(self, data):
        self._owner.write(bytes(data).decode("utf-8", "replace"))
        return len(data)

    def flush(self):
        pass


class _Capture(io.TextIOBase):
    """Replacement for sys.stdout / sys.stderr."""

    def __init__(self, name):
        super().__init__()
        self._name = name
        self.buffer = _ByteSink(self)

    encoding = "utf-8"
    errors = "replace"

    def writable(self):
        return True

    def isatty(self):
        return False

    def write(self, text):
        if not isinstance(text, str):
            raise TypeError(f"write() argument must be str, not {type(text).__name__}")
        ctx = _Ctx.current
        if ctx is None:
            try:
                _REAL_STDERR.write(text)
                _REAL_STDERR.flush()
            except Exception:
                pass
        else:
            ctx.write(self._name, text)
        return len(text)

    def flush(self):
        ctx = _Ctx.current
        if ctx is not None:
            ctx.flush()


def _setup_io():
    global _PROTO, _STDIN
    try:
        sys.stdout.flush()
    except Exception:
        pass
    _PROTO = os.fdopen(os.dup(1), "wb")
    try:
        os.dup2(2, 1)
    except OSError:
        pass
    _STDIN = sys.stdin.buffer
    sys.stdin = io.StringIO("")
    sys.stdout = _Capture("stdout")
    sys.stderr = _Capture("stderr")


def _send(obj):
    data = json.dumps(obj, ensure_ascii=True, allow_nan=False, separators=(",", ":")).encode("ascii") + b"\n"
    with _PROTO_LOCK:
        _PROTO.write(data)
        _PROTO.flush()


# ════════════════════════════════════════════════════════════════════════════
# errors
# ════════════════════════════════════════════════════════════════════════════
class BridgeError(Exception):
    """Raised by the bridge itself (never used to wrap an SDK error)."""

    def __init__(self, message, code="BRIDGE-400", hint=None, details=None):
        super().__init__(message)
        self.code = code
        self.hint = hint
        self.details = details


def _missing_module(exc):
    seen = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        if isinstance(exc, ModuleNotFoundError) and getattr(exc, "name", None):
            return exc.name.split(".")[0]
        exc = exc.__cause__ or exc.__context__
    return None


def _pip_hint(module):
    return (f"{module} is not installed for the kernel's Python. Run: \"{sys.executable}\" -m pip install {module} "
            f"(then restart the kernel), or point the kernel at an interpreter that has it.")


def error_info(exc, tb_text=None):
    info = {"type": type(exc).__name__, "message": str(exc)}
    if isinstance(exc, BridgeError):
        info["code"] = exc.code
        if exc.hint:
            info["hint"] = exc.hint
        if exc.details is not None:
            info["details"] = exc.details
        return info
    sdk = None
    try:
        from sansqrit.errors import SansqritError
        if isinstance(exc, SansqritError):
            from sansqrit.contracts import ErrorInfo
            sdk = ErrorInfo.from_exception(exc).to_dict()
    except Exception:
        sdk = None
    if sdk:
        info["code"] = sdk.get("code")
        info["type"] = sdk.get("type") or info["type"]
        info["message"] = sdk.get("message") or info["message"]
        if sdk.get("remediation"):
            info["hint"] = sdk["remediation"]
        if sdk.get("details"):
            info["details"] = sdk["details"]
        info["source"] = "sansqrit"
    elif getattr(exc, "code", None) and isinstance(getattr(exc, "code"), str):
        info["code"] = exc.code
    missing = _missing_module(exc)
    if missing:
        info["missing_module"] = missing
        info["hint"] = (info.get("hint") + " " if info.get("hint") else "") + _pip_hint(missing)
    elif "scipy" in info["message"].lower() and importlib.util.find_spec("scipy") is None:
        info["missing_module"] = "scipy"
        info["hint"] = (info.get("hint") + " " if info.get("hint") else "") + _pip_hint("scipy")
    if isinstance(exc, SyntaxError):
        info["line"] = exc.lineno
        info["column"] = exc.offset
    info["traceback"] = tb_text if tb_text is not None else "".join(
        traceback.format_exception(type(exc), exc, exc.__traceback__))[-20000:]
    return info


# ════════════════════════════════════════════════════════════════════════════
# JSON encoding
# ════════════════════════════════════════════════════════════════════════════
class Encoder:
    """Turns arbitrary Python values into JSON-safe structures. Never raises."""

    def __init__(self, array_cap=ARRAY_CAP):
        self.array_cap = array_cap
        self.notes = set()
        self._stack = set()

    def key(self, k):
        if isinstance(k, str):
            return k
        if isinstance(k, tuple):
            return ",".join(self.key(x) for x in k)
        if isinstance(k, bool) or k is None:
            return str(k)
        if isinstance(k, (int, float)):
            return str(k)
        if isinstance(k, enum.Enum):
            return str(k.value)
        np = _np()
        if np is not None and isinstance(k, np.generic):
            return str(k.item())
        return repr(k)

    def enc(self, o, depth=0):
        if o is None or isinstance(o, (bool, str)):
            return o
        if isinstance(o, int):
            if abs(o) > MAX_SAFE_INT:
                self.notes.add("integers beyond 2^53 are returned as strings")
                return str(o)
            return o
        if isinstance(o, float):
            if math.isfinite(o):
                return o
            self.notes.add("non-finite floats (NaN/Infinity) are returned as null")
            return None
        if isinstance(o, complex):
            return {"re": self.enc(o.real), "im": self.enc(o.imag)}
        if depth > 60:
            return {"__repr__": _safe_repr(o, 500), "__class__": _cls(o), "note": "nesting too deep"}
        oid = id(o)
        if oid in self._stack:
            return {"__repr__": "<circular reference>", "__class__": _cls(o)}
        self._stack.add(oid)
        try:
            return self._enc_container(o, depth)
        except Exception as exc:  # never let an odd object kill a reply
            return {"__repr__": _safe_repr(o, 2000), "__class__": _cls(o), "note": f"not JSON-encodable: {type(exc).__name__}: {exc}"}
        finally:
            self._stack.discard(oid)

    def _enc_container(self, o, depth):
        np = _np()
        if np is not None:
            if isinstance(o, np.generic):
                return self.enc(o.item(), depth + 1)
            if isinstance(o, np.ndarray):
                return self._array(o, depth)
        if isinstance(o, dict):
            return {self.key(k): self.enc(v, depth + 1) for k, v in o.items()}
        if isinstance(o, (list, tuple)):
            return self._seq(list(o) if not isinstance(o, list) else o, depth)
        if isinstance(o, (set, frozenset)):
            items = list(o)
            try:
                items.sort()
            except Exception:
                items.sort(key=repr)
            return self._seq(items, depth)
        if isinstance(o, (bytes, bytearray, memoryview)):
            raw = bytes(o)
            out = {"type": "bytes", "length": len(raw), "base64": base64.b64encode(raw[:BYTES_CAP]).decode("ascii")}
            if len(raw) > BYTES_CAP:
                out["truncated"] = True
            return out
        if isinstance(o, enum.Enum):
            return self.enc(o.value, depth + 1)
        if isinstance(o, (datetime.datetime, datetime.date, datetime.time)):
            return o.isoformat()
        if isinstance(o, pathlib.PurePath):
            return str(o)
        if isinstance(o, BaseException):
            return {"type": type(o).__name__, "message": str(o)}
        to_dict = getattr(o, "to_dict", None)
        if callable(to_dict) and not isinstance(o, type):
            try:
                return self.enc(to_dict(), depth + 1)
            except TypeError:
                pass
        if dataclasses.is_dataclass(o) and not isinstance(o, type):
            return {f.name: self.enc(getattr(o, f.name, None), depth + 1) for f in dataclasses.fields(o)}
        if hasattr(o, "_asdict") and callable(o._asdict):
            return self.enc(o._asdict(), depth + 1)
        if isinstance(o, range):
            return self._seq(list(o), depth)
        if isinstance(o, collections.abc.Mapping):
            return {self.key(k): self.enc(o[k], depth + 1) for k in o}
        return {"__repr__": _safe_repr(o, 2000), "__class__": _cls(o)}

    def _seq(self, items, depth):
        if len(items) > LIST_CAP:
            self.notes.add(f"lists longer than {LIST_CAP} elements are truncated")
            out = [self.enc(x, depth + 1) for x in items[:LIST_CAP]]
            out.append({"truncated": True, "total": len(items), "returned": LIST_CAP})
            return out
        return [self.enc(x, depth + 1) for x in items]

    def _array(self, a, depth):
        np = _np()
        if a.dtype == object:
            return self._seq(a.tolist(), depth)
        if a.size <= self.array_cap:
            if np.iscomplexobj(a):
                return self._complex_nested(a.tolist())
            return self._plain_nested(a.tolist())
        flat = a.reshape(-1)[: self.array_cap]
        data = self._complex_nested(flat.tolist()) if np.iscomplexobj(a) else self._plain_nested(flat.tolist())
        return {"type": "ndarray", "shape": list(a.shape), "dtype": str(a.dtype), "truncated": True,
                "total": int(a.size), "returned": int(flat.size), "data": data,
                "note": "flattened row-major prefix of the array"}

    def _complex_nested(self, x):
        if isinstance(x, list):
            return [self._complex_nested(v) for v in x]
        return self.enc(complex(x))

    def _plain_nested(self, x):
        if isinstance(x, list):
            return [self._plain_nested(v) for v in x]
        return self.enc(x)


def _cls(o):
    t = type(o)
    return f"{t.__module__}.{t.__qualname__}"


def _safe_repr(o, cap=REPR_CAP):
    try:
        text = repr(o)
    except Exception as exc:
        text = f"<{_cls(o)} (repr failed: {type(exc).__name__}: {exc})>"
    if len(text) > cap:
        text = text[:cap] + f"... [{len(text) - cap} more characters]"
    return text


_NP = [False, None]


def _np():
    if _NP[0] is False:
        try:
            import numpy
            _NP[1] = numpy
        except Exception:
            _NP[1] = None
        _NP[0] = True
    return _NP[1]


# ════════════════════════════════════════════════════════════════════════════
# kernel state and SDK access
# ════════════════════════════════════════════════════════════════════════════
class State:
    ns = None
    exec_count = 0
    displays = None
    matrix_engine = None
    results = collections.OrderedDict()
    result_seq = 0
    sq_baseline = None
    last_dsl_engine_id = None
    features = None
    started = time.time()


def _sq():
    import sansqrit
    return sansqrit


def _quantum():
    import sansqrit.quantum as q
    return q


def _engine():
    if State.matrix_engine is None:
        from sansqrit.matrix_engine import MatrixEngine
        State.matrix_engine = MatrixEngine()
    return State.matrix_engine


def _arg(args, name, default=None, kind=None, required=False):
    if name not in args or args[name] is None:
        if required:
            raise BridgeError(f"missing argument '{name}'", code="BRIDGE-ARG")
        return default
    value = args[name]
    if kind is not None and not isinstance(value, kind):
        raise BridgeError(f"argument '{name}' has the wrong type ({type(value).__name__})", code="BRIDGE-ARG")
    if kind in (int, float) and isinstance(value, bool):
        raise BridgeError(f"argument '{name}' must be a number", code="BRIDGE-ARG")
    return value


def _pick(args, *names):
    return {n: args[n] for n in names if n in args and args[n] is not None}


OPS = {}
OP_NEEDS = {}


def op(name, needs=()):
    def deco(fn):
        OPS[name] = fn
        OP_NEEDS[name] = tuple(needs)
        return fn
    return deco


def _probe_features(warm=True):
    """Import what each op family needs and record what fails (the `degraded` list)."""
    feats = collections.OrderedDict()

    def probe(name, fn, impact):
        t0 = time.perf_counter()
        try:
            fn()
            feats[name] = {"ok": True, "ms": round((time.perf_counter() - t0) * 1000, 1)}
        except BaseException as exc:
            info = error_info(exc, tb_text="")
            info.pop("traceback", None)
            feats[name] = {"ok": False, "impact": impact, "error": info}

    probe("numpy", lambda: importlib.import_module("numpy"), "everything numerical")
    probe("scipy", lambda: importlib.import_module("scipy"),
          "sansqrit.quantum (CircuitIR, Sampler, Estimator, Emulator on typed circuits), function registry solvers, compiler")
    probe("sansqrit", lambda: importlib.import_module("sansqrit"), "the whole SDK")
    probe("quantum", lambda: importlib.import_module("sansqrit.quantum"), "all circuit_* ops, estimate, sample, domain")
    probe("emulator", lambda: importlib.import_module("sansqrit.emulator"), "circuit_run")
    probe("compiler", lambda: importlib.import_module("sansqrit.compiler"), "circuit_compile, circuit_export")
    probe("matrix", lambda: importlib.import_module("sansqrit.matrix_engine"), "matrix_* ops")
    probe("catalog", lambda: importlib.import_module("sansqrit.catalog"), "catalog_* ops")
    probe("dsl", lambda: importlib.import_module("sansqrit.dsl"), "run_sq, translate_sq, lint_sq")
    if warm:
        probe("registry", lambda: _sq().list_functions(), "functions, describe, plan, run_function, evidence_pack")
    State.features = feats
    return feats


# ════════════════════════════════════════════════════════════════════════════
# visual circuit JSON  <->  sansqrit.quantum.CircuitIR
# ════════════════════════════════════════════════════════════════════════════
VISUAL_ALIASES = {
    "i": "id", "cnot": "cx", "cnot_gate": "cx", "toffoli": "ccx", "ccnot": "ccx", "fredkin": "cswap", "phase": "p",
    "u1": "p", "u3": "u", "cphase": "cp", "cu1": "cp", "cu3": "cu", "sqrtx": "sx", "v": "sx", "vdg": "sxdg",
    "ms": "rxx", "xx": "rxx", "yy": "ryy", "zz": "rzz", "zx": "rzx", "mct": "mcx", "c3x": "mcx", "c4x": "mcx",
    "mcphase": "mcp", "hadamard": "h", "not": "x",
}
# visual gate id -> CircuitIR name, same qubit order, same parameters (verified numerically by tests/bridge.test.js)
V2S = {
    "id": "I", "x": "X", "y": "Y", "z": "Z", "h": "H", "s": "S", "sdg": "Sdg", "t": "T", "tdg": "Tdg", "sx": "SX",
    "sxdg": "SXdg", "rx": "Rx", "ry": "Ry", "rz": "Rz", "p": "Phase", "u": "U3", "u2": "U2",
    "swap": "SWAP", "iswap": "iSWAP", "dcx": "DCX", "rxx": "RXX", "ryy": "RYY", "rzz": "RZZ", "rzx": "RZX",
    "cx": "CNOT", "cy": "CY", "cz": "CZ", "ch": "CH", "csx": "CSX", "cp": "CP", "crx": "CRx", "cry": "CRy",
    "crz": "CRz", "cu": "CU", "ccx": "Toffoli", "ccz": "CCZ", "cswap": "Fredkin", "mcx": "MCX", "mcz": "MCZ",
}
S2V = {v: k for k, v in V2S.items()}
S2V["U1"] = "p"
# number of parameters of each visual gate
V_NPARAMS = {"rx": 1, "ry": 1, "rz": 1, "p": 1, "u": 3, "u2": 2, "r": 2, "rxx": 1, "ryy": 1, "rzz": 1, "rzx": 1,
             "cp": 1, "crx": 1, "cry": 1, "crz": 1, "cu": 3, "mcp": 1, "delay": 1}
# controlled visual gates: id -> (own controls or None for variadic, base gate)
V_CTRL = {"cx": (1, "x"), "cy": (1, "y"), "cz": (1, "z"), "ch": (1, "h"), "cs": (1, "s"), "csdg": (1, "sdg"),
          "csx": (1, "sx"), "csxdg": (1, "sxdg"), "cp": (1, "p"), "crx": (1, "rx"), "cry": (1, "ry"), "crz": (1, "rz"),
          "cu": (1, "u"), "ccx": (2, "x"), "ccz": (2, "z"), "cswap": (1, "swap"),
          "mcx": (None, "x"), "mcz": (None, "z"), "mcp": (None, "p")}
NAMED_CONTROLLED = {("x", 1): "CNOT", ("x", 2): "Toffoli", ("z", 1): "CZ", ("z", 2): "CCZ", ("y", 1): "CY", ("h", 1): "CH",
                    ("sx", 1): "CSX", ("p", 1): "CP", ("rx", 1): "CRx", ("ry", 1): "CRy", ("rz", 1): "CRz", ("u", 1): "CU",
                    ("swap", 1): "Fredkin"}
PHASE_BASES = {"s": math.pi / 2, "sdg": -math.pi / 2, "t": math.pi / 4, "tdg": -math.pi / 4}
UNITARY_FALLBACK_MAX_QUBITS = 8
VISUAL_GATE_IDS = sorted(set(V2S) | set(V_CTRL) | {"r", "ecr", "iswapdg", "dcxdg", "measure", "reset", "barrier", "delay", "unitary"})


def gate_mapping():
    """The mapping table shown by the `circuit_gate_map` op."""
    rows = []
    for vid in VISUAL_GATE_IDS:
        if vid in V2S:
            rows.append({"visual": vid, "sdk": V2S[vid], "kind": "direct"})
        elif vid in ("measure", "reset", "barrier"):
            rows.append({"visual": vid, "sdk": vid, "kind": "direct"})
        elif vid == "unitary":
            rows.append({"visual": vid, "sdk": "unitary", "kind": "direct", "note": "qubit list is reversed: CircuitIR matrices are most-significant-first"})
        elif vid == "cs":
            rows.append({"visual": vid, "sdk": "CP(pi/2)", "kind": "rewrite"})
        elif vid == "csdg":
            rows.append({"visual": vid, "sdk": "CP(-pi/2)", "kind": "rewrite"})
        elif vid == "r":
            rows.append({"visual": vid, "sdk": "U3(theta, phi-pi/2, pi/2-phi)", "kind": "rewrite"})
        elif vid == "dcxdg":
            rows.append({"visual": vid, "sdk": "DCX with the two qubits swapped", "kind": "rewrite"})
        elif vid in ("iswapdg", "csxdg", "ecr"):
            note = "CircuitIR has no such gate" if vid != "ecr" else "CircuitIR's ECR matrix differs from the visual (Qiskit) ECR, so the exact matrix is sent"
            rows.append({"visual": vid, "sdk": "unitary (labelled)", "kind": "unitary", "note": note})
        elif vid == "mcp":
            rows.append({"visual": vid, "sdk": "CP for one control, otherwise unitary (labelled)", "kind": "unitary", "note": "numeric parameter required beyond one control"})
        elif vid == "delay":
            rows.append({"visual": vid, "sdk": None, "kind": "unsupported", "note": "CircuitIR has no delay/idle instruction"})
    extra = [
        {"visual": "op.controls on x / cx / ccx / mcx", "sdk": "CNOT, Toffoli, MCX", "kind": "rewrite"},
        {"visual": "op.controls on z / cz / ccz / mcz", "sdk": "CZ, CCZ, MCZ", "kind": "rewrite"},
        {"visual": "one extra control on y h sx p rx ry rz u swap s sdg t tdg", "sdk": "CY CH CSX CP CRx CRy CRz CU Fredkin CP(const)", "kind": "rewrite"},
        {"visual": "any other controlled op", "sdk": "unitary (labelled)", "kind": "unitary",
         "note": f"numeric parameters, at most {UNITARY_FALLBACK_MAX_QUBITS} qubits"},
        {"visual": "cond with one bit", "sdk": "condition=(clbit, value)", "kind": "direct"},
        {"visual": "cond with several bits", "sdk": None, "kind": "unsupported", "note": "CircuitIR conditions read exactly one classical bit"},
        {"visual": "custom gates (circuit.gates)", "sdk": None, "kind": "unsupported", "note": "expand first (Circuit.expand() in src/core/circuit.js; the HTTP API does this)"},
    ]
    reverse = [{"sdk": k, "visual": v, "kind": "direct"} for k, v in sorted(S2V.items())]
    reverse += [{"sdk": "MS", "visual": "rxx(pi/2)", "kind": "rewrite"},
                {"sdk": "ECR / SqrtSWAP / fSWAP", "visual": "unitary (labelled)", "kind": "unitary"},
                {"sdk": "measure on several qubits", "visual": "one measure op per qubit", "kind": "rewrite"}]
    return {"to_sdk": rows + extra, "from_sdk": reverse}


class Conversion:
    def __init__(self):
        self.rewrites = []
        self.notes = []

    def rewrite(self, index, gate, to):
        self.rewrites.append({"op": index, "gate": gate, "to": to})

    def to_dict(self):
        return {"rewrites": self.rewrites, "notes": self.notes}


def _py_expr(text):
    """Translate the app's expression syntax (src/core/expr.js) to what the SDK parser accepts."""
    out, i, n = [], 0, len(text)
    while i < n:
        ch = text[i]
        if ch == "^":
            out.append("**")
            i += 1
        elif ch.isalpha() or ch in "_$":
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in "_$"):
                j += 1
            word = text[i:j]
            low = word.lower()
            if low in ("pi", "\u03c0"):
                word = "pi"
            elif low in ("tau", "\u03c4"):
                word = "(2*pi)"
            elif low in ("e", "euler"):
                word = "e"
            elif low == "ln":
                word = "log"
            out.append(word)
            i = j
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _param_value(p, symbols, where):
    """number | expression string -> float | ParameterExpression (symbols shared by name)."""
    if isinstance(p, bool) or p is None:
        raise BridgeError(f"{where}: invalid parameter {p!r}", code="BRIDGE-CIRCUIT")
    if isinstance(p, (int, float)):
        return float(p)
    if not isinstance(p, str):
        raise BridgeError(f"{where}: parameters must be numbers or expression strings, got {type(p).__name__}", code="BRIDGE-CIRCUIT")
    try:
        return float(p)
    except ValueError:
        pass
    from sansqrit.quantum import parse_expression
    from sansqrit.quantum.parameters import ParameterExpression
    value = parse_expression(_py_expr(p), symbols)
    if isinstance(value, ParameterExpression):
        for sym in value.parameters:
            symbols.setdefault(sym.name, sym)
    return value


def _numeric(values, where):
    out = []
    for v in values:
        if not isinstance(v, float):
            raise BridgeError(f"{where}: this operation has no symbolic CircuitIR form; bind its parameters to numbers first",
                              code="BRIDGE-SYMBOLIC", hint="Pass `params` with a value for every symbol, or bind in the app before sending.")
        out.append(v)
    return out


def _js_matrix(flat, k, where):
    """Interleaved row-major [re, im, ...] of a 2^k x 2^k matrix -> complex ndarray."""
    np = _np()
    d = 1 << k
    arr = np.asarray(list(flat), dtype=float)
    if arr.size != 2 * d * d:
        raise BridgeError(f"{where}: matrix must hold {2 * d * d} numbers (interleaved re, im of a {d}x{d} matrix), got {arr.size}",
                          code="BRIDGE-CIRCUIT")
    return (arr[0::2] + 1j * arr[1::2]).reshape(d, d)


def _base_matrix(base, params, targets, op, where):
    """Matrix of an uncontrolled visual gate and the qubit order it refers to (CircuitIR order: first = most significant)."""
    np = _np()
    from sansqrit.quantum.matrices import gate_matrix, X, Y, I2, u3
    if base == "unitary":
        return _js_matrix(op.get("matrix") or [], len(targets), where), list(reversed(targets))
    if base == "r":
        theta, phi = params
        return u3(theta, phi - math.pi / 2, math.pi / 2 - phi), list(targets)
    if base == "ecr":
        return (np.kron(X, I2) - np.kron(Y, X)) / math.sqrt(2), list(targets)
    if base == "iswapdg":
        return gate_matrix("iSWAP").conj().T, list(targets)
    if base == "dcxdg":
        return gate_matrix("DCX").conj().T, list(targets)
    if base in V2S:
        return np.asarray(gate_matrix(V2S[base], tuple(params)), dtype=complex), list(targets)
    raise BridgeError(f"{where}: gate '{base}' has no CircuitIR equivalent", code="BRIDGE-GATE",
                      details={"gate": base})


def to_circuit_ir(visual, params=None):
    """Visual circuit JSON -> (CircuitIR, Conversion). Raises BridgeError naming any gate CircuitIR cannot hold."""
    np = _np()
    from sansqrit.quantum import CircuitIR
    from sansqrit.quantum.matrices import controlled
    from sansqrit.quantum.parameters import ParameterExpression
    if isinstance(visual, str):
        visual = json.loads(visual)
    if not isinstance(visual, dict):
        raise BridgeError("circuit must be the visual circuit JSON object", code="BRIDGE-CIRCUIT")
    conv = Conversion()
    custom = visual.get("gates") or {}
    symbols = {}
    phase = visual.get("phase") or 0
    phase = _param_value(phase, symbols, "global phase")
    if not isinstance(phase, float):
        if params:
            phase = phase.bind({s: float(params[s.name]) for s in phase.parameters if s.name in params})
        if not isinstance(phase, float):
            raise BridgeError("the global phase is symbolic; CircuitIR needs a number", code="BRIDGE-SYMBOLIC",
                              hint="Bind the circuit parameters before sending it to the kernel.")
    n_qubits = int(visual.get("qubits") or 0)
    ir = CircuitIR(n_qubits, int(visual.get("clbits") or 0), name=str(visual.get("name") or "circuit"), global_phase=float(phase))

    for index, vop in enumerate(visual.get("ops") or []):
        raw_gate = vop.get("gate")
        gate = raw_gate if raw_gate in VISUAL_GATE_IDS else VISUAL_ALIASES.get(raw_gate, raw_gate)
        where = f"op {index} ({raw_gate})"
        if gate not in VISUAL_GATE_IDS:
            if raw_gate in custom:
                raise BridgeError(f"{where}: custom gate '{raw_gate}' must be expanded before it is sent to the SDK",
                                  code="BRIDGE-CUSTOM-GATE", details={"gate": raw_gate},
                                  hint="Call Circuit.expand() (src/core/circuit.js); the /api/v4/py routes do this automatically.")
            raise BridgeError(f"{where}: unknown gate '{raw_gate}'", code="BRIDGE-GATE", details={"gate": raw_gate})
        qubits = [int(q) for q in (vop.get("qubits") or [])]
        extra = [int(q) for q in (vop.get("controls") or [])]
        cond = vop.get("cond")
        condition = None
        if cond:
            bits = list(cond.get("bits") or [])
            if len(bits) != 1:
                raise BridgeError(f"{where}: a condition on {len(bits)} classical bits has no CircuitIR form (exactly one bit is supported)",
                                  code="BRIDGE-CONDITION", details={"gate": raw_gate, "bits": bits})
            condition = (int(bits[0]), int(cond.get("value") or 0))
        kw = {"condition": condition} if condition is not None else {}
        label = vop.get("label")

        if gate == "delay":
            raise BridgeError(f"{where}: 'delay' has no CircuitIR equivalent", code="BRIDGE-GATE", details={"gate": "delay"},
                              hint="Remove delay operations before running on the Sansqrit SDK (they only matter for noise and scheduling).")
        if gate in ("measure", "reset", "barrier"):
            if extra:
                raise BridgeError(f"{where}: '{gate}' cannot be controlled", code="BRIDGE-GATE", details={"gate": gate})
            if gate == "measure":
                ir.append("measure", qubits, clbits=[int(c) for c in (vop.get("clbits") or [])], **kw)
            elif gate == "reset":
                ir.append("reset", qubits, **kw)
            else:
                ir.append("barrier", qubits or list(range(n_qubits)))
            continue

        values = [_param_value(p, symbols, where) for p in (vop.get("params") or [])]
        if params:
            values = [v.bind({s: float(params[s.name]) for s in v.parameters if s.name in params})
                      if isinstance(v, ParameterExpression) else v for v in values]
        expected = 0 if gate == "unitary" else V_NPARAMS.get(gate, 0)
        if len(values) != expected:
            raise BridgeError(f"{where}: expects {expected} parameter(s), got {len(values)}", code="BRIDGE-CIRCUIT")

        # ── no extra controls: direct names first so a round trip preserves the gate list ──
        if not extra:
            if gate in V2S:
                ir.append(V2S[gate], qubits, values, **kw)
                continue
            if gate == "unitary":
                ir.append("unitary", list(reversed(qubits)), matrix=_js_matrix(vop.get("matrix") or [], len(qubits), where),
                          label=label, **kw)
                continue
            if gate in ("cs", "csdg"):
                ir.append("CP", qubits, [PHASE_BASES[V_CTRL[gate][1]]], **kw)
                conv.rewrite(index, gate, "CP(%s)" % ("pi/2" if gate == "cs" else "-pi/2"))
                continue
            if gate == "r":
                theta, phi = values
                ir.append("U3", qubits, [theta, phi - math.pi / 2, math.pi / 2 - phi], **kw)
                conv.rewrite(index, gate, "U3(theta, phi-pi/2, pi/2-phi)")
                continue
            if gate == "dcxdg":
                ir.append("DCX", [qubits[1], qubits[0]], **kw)
                conv.rewrite(index, gate, "DCX on swapped qubits")
                continue
            if gate == "mcp" and len(qubits) == 2:
                ir.append("CP", qubits, values, **kw)
                conv.rewrite(index, gate, "CP")
                continue

        # ── everything else: (controls, base, targets) ──
        if gate in V_CTRL:
            own, base = V_CTRL[gate]
            own = len(qubits) - 1 if own is None else own
            controls, targets = qubits[:own] + extra, qubits[own:]
        else:
            base, controls, targets = gate, list(extra), qubits
        nc = len(controls)
        if base == "x" and nc >= 1:
            name = NAMED_CONTROLLED.get(("x", nc), "MCX")
            ir.append(name, controls + targets, **kw)
            conv.rewrite(index, gate, name)
            continue
        if base == "z" and nc >= 1:
            name = NAMED_CONTROLLED.get(("z", nc), "MCZ")
            ir.append(name, controls + targets, **kw)
            conv.rewrite(index, gate, name)
            continue
        if (base, nc) in NAMED_CONTROLLED:
            name = NAMED_CONTROLLED[(base, nc)]
            ir.append(name, controls + targets, values, **kw)
            conv.rewrite(index, gate, name)
            continue
        if base in PHASE_BASES and nc == 1:
            ir.append("CP", controls + targets, [PHASE_BASES[base]], **kw)
            conv.rewrite(index, gate, "CP(const)")
            continue
        total = nc + len(targets)
        if total > UNITARY_FALLBACK_MAX_QUBITS:
            raise BridgeError(f"{where}: no CircuitIR gate for '{gate}' with {nc} control(s), and an explicit unitary on {total} qubits "
                              f"exceeds the bridge limit of {UNITARY_FALLBACK_MAX_QUBITS}", code="BRIDGE-GATE", details={"gate": gate})
        nums = _numeric(values, where)
        matrix, order = _base_matrix(base, nums, targets, vop, where)
        if nc:
            matrix = controlled(np.asarray(matrix, dtype=complex), nc)
        text = label or (gate if not extra else f"c{len(extra)}-{gate}")
        ir.append("unitary", controls + order, matrix=matrix, label=text, **kw)
        conv.rewrite(index, gate, "unitary")

    if params:
        unknown = sorted(set(params) - set(symbols))
        if unknown:
            conv.notes.append("parameter values not used by this circuit: " + ", ".join(unknown))
    free = sorted(p.name for p in ir.parameters)
    if free:
        conv.notes.append("unbound parameters: " + ", ".join(free))
    return ir, conv


def _expr_text(d):
    op_ = d.get("op")
    if op_ == "const":
        v = float(d["value"])
        return repr(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(v)
    if op_ == "sym":
        return str(d["name"])
    args = [_expr_text(a) for a in d.get("args", [])]
    if op_ in ("+", "-", "*", "/", "**"):
        return f"({args[0]} {op_} {args[1]})"
    return f"{op_}({', '.join(args)})"


def _matrix_to_js(m):
    np = _np()
    m = np.asarray(m, dtype=complex)
    out = np.empty(2 * m.size, dtype=float)
    out[0::2] = m.real.reshape(-1)
    out[1::2] = m.imag.reshape(-1)
    return out.tolist()


def from_circuit_ir(ir):
    """CircuitIR -> (visual circuit JSON, Conversion)."""
    from sansqrit.quantum.matrices import gate_matrix
    from sansqrit.quantum.parameters import ParameterExpression
    conv = Conversion()
    ops = []
    for index, ins in enumerate(ir.instructions):
        name = ins.name
        qubits = [int(q) for q in ins.qubits]
        extra = {}
        if ins.condition is not None:
            extra["cond"] = {"bits": [int(ins.condition[0])], "value": int(ins.condition[1])}
        if name == "measure":
            for q, c in zip(qubits, ins.clbits):
                ops.append({"gate": "measure", "qubits": [q], "clbits": [int(c)], **extra})
            continue
        if name in ("reset", "barrier"):
            for q in (qubits if name == "reset" else [None]):
                ops.append({"gate": name, "qubits": [q] if name == "reset" else qubits, **extra})
            continue
        if name == "unitary":
            o = {"gate": "unitary", "qubits": list(reversed(qubits)), "matrix": _matrix_to_js(ins.matrix), **extra}
            if ins.label:
                o["label"] = ins.label
            ops.append(o)
            continue
        params = [(_expr_text(p.to_dict()) if p.parameters else float(p.evaluate({}))) if isinstance(p, ParameterExpression) else float(p)
                  for p in ins.params]
        if name in S2V:
            o = {"gate": S2V[name], "qubits": qubits}
            if params:
                o["params"] = params
            o.update(extra)
            ops.append(o)
            continue
        if name == "MS":
            ops.append({"gate": "rxx", "qubits": qubits, "params": [math.pi / 2], **extra})
            conv.rewrite(index, name, "rxx(pi/2)")
            continue
        # ECR (different matrix convention), SqrtSWAP, fSWAP: exact matrix
        matrix = gate_matrix(name, tuple(float(p) for p in ins.params), len(qubits))
        ops.append({"gate": "unitary", "qubits": list(reversed(qubits)), "matrix": _matrix_to_js(matrix), "label": name, **extra})
        conv.rewrite(index, name, "unitary")
    visual = {"name": ir.name, "qubits": int(ir.n_qubits), "clbits": int(ir.n_clbits), "phase": float(ir.global_phase),
              "ops": ops, "gates": {}, "meta": {"source": "sansqrit-sdk", **({"sdk_metadata": ir.metadata} if ir.metadata else {})}}
    return visual, conv


def _circuit_arg(args, key="circuit"):
    """Accept visual JSON (default) or SQIR ({"schema": "sansqrit.circuit_ir/1", ...})."""
    value = _arg(args, key, required=True)
    params = _arg(args, "params", None, dict)
    if isinstance(value, dict) and str(value.get("schema", "")).startswith("sansqrit.circuit_ir"):
        from sansqrit.quantum import CircuitIR
        ir, conv = CircuitIR.from_dict(value), Conversion()
        if params:
            names = {p.name for p in ir.parameters}
            ir = ir.bind({k: float(v) for k, v in params.items() if k in names})
        return ir, conv
    return to_circuit_ir(value, params)


def _bits(index, n):
    return format(int(index), "b").zfill(n)


def _visual_or_error(ir):
    try:
        visual, conv = from_circuit_ir(ir)
        return visual, conv.to_dict(), None
    except Exception as exc:
        return None, None, error_info(exc, tb_text="")


# ════════════════════════════════════════════════════════════════════════════
# notebook: exec / display
# ════════════════════════════════════════════════════════════════════════════
def _is_counts(d):
    if not isinstance(d, dict) or not d:
        return False
    for k, v in d.items():
        if not isinstance(k, str) or not k or set(k) - set("01 "):
            return False
        if isinstance(v, bool) or not isinstance(v, int):
            np = _np()
            if not (np is not None and isinstance(v, np.integer)):
                return False
    return True


def _table(rows):
    columns = []
    for r in rows[:TABLE_ROW_CAP]:
        for k in r:
            k = str(k)
            if k not in columns:
                columns.append(k)
    out = {"type": "table", "columns": columns, "rows": [{str(k): v for k, v in r.items()} for r in rows[:TABLE_ROW_CAP]],
           "total_rows": len(rows)}
    if len(rows) > TABLE_ROW_CAP:
        out["truncated"] = True
    return out


def make_display(obj, auto=False):
    """Rich display record for an object, or None when `auto` and the type is not a recognised rich type."""
    mods = sys.modules
    try:
        # sys.modules can hold a half-imported sansqrit.quantum when scipy is missing: look the classes up defensively
        CircuitIR = getattr(mods.get("sansqrit.quantum.circuit_ir"), "CircuitIR", None)
        if CircuitIR is not None:
            legacy = getattr(mods.get("sansqrit.circuit"), "Circuit", None)
            if legacy is not None and isinstance(obj, legacy):
                obj = CircuitIR.from_legacy(obj)
            if isinstance(obj, CircuitIR):
                visual, conv, err = _visual_or_error(obj)
                d = {"type": "circuit", "circuit": visual, "name": obj.name, "qubits": obj.n_qubits, "clbits": obj.n_clbits,
                     "size": len(obj.instructions), "depth": obj.depth(), "text": obj.draw()}
                if conv:
                    d["conversion"] = conv
                if err:
                    d["conversion_error"] = err
                try:
                    d["qasm"] = obj.to_qasm3()
                except Exception as exc:
                    d["qasm"] = None
                    d["qasm_error"] = f"{type(exc).__name__}: {exc}"
                return d
        Result = getattr(mods.get("sansqrit.contracts"), "Result", None)
        if Result is not None:
            if isinstance(obj, Result):
                return {"type": "result", "result": obj.to_dict(), "summary": obj.summary()}
        Figure = getattr(mods.get("matplotlib.figure"), "Figure", None)
        if Figure is not None:
            if isinstance(obj, Figure):
                buf = io.BytesIO()
                obj.savefig(buf, format="png", dpi=110, bbox_inches="tight")
                return {"type": "image", "mime": "image/png", "base64": base64.b64encode(buf.getvalue()).decode("ascii")}
        DataFrame = getattr(mods.get("pandas"), "DataFrame", None)
        if DataFrame is not None:
            if isinstance(obj, DataFrame):
                d = _table(obj.head(TABLE_ROW_CAP).to_dict("records"))
                d["total_rows"] = int(len(obj))
                d["truncated"] = len(obj) > TABLE_ROW_CAP
                return d
        counts = getattr(obj, "counts", None)
        if not isinstance(obj, (dict, list, tuple, str)) and counts is not None:
            if isinstance(counts, list) and len(counts) == 1:
                counts = counts[0]
            if _is_counts(counts):
                d = {"type": "counts", "counts": counts, "source": type(obj).__name__}
                for k in ("backend", "exact", "shots"):
                    if hasattr(obj, k):
                        d[k] = getattr(obj, k)
                return d
        if isinstance(obj, dict):
            if _is_counts(obj):
                return {"type": "counts", "counts": obj}
            return {"type": "json", "data": obj}
        if isinstance(obj, (list, tuple)):
            if obj and all(isinstance(r, dict) for r in obj):
                return _table(list(obj))
            return {"type": "json", "data": obj}
        np = _np()
        if np is not None and isinstance(obj, np.ndarray):
            return {"type": "json", "data": obj, "shape": list(obj.shape), "dtype": str(obj.dtype)}
    except Exception as exc:
        return {"type": "text", "text": _safe_repr(obj), "display_error": f"{type(exc).__name__}: {exc}"}
    if auto:
        return None
    if isinstance(obj, str):
        return {"type": "text", "text": obj}
    return {"type": "text", "text": _safe_repr(obj)}


def _emit_display(record):
    ctx = _Ctx.current
    enc = Encoder(array_cap=4096)
    record = enc.enc(record)
    if State.displays is not None:
        State.displays.append(record)
    if ctx is not None:
        ctx.flush()
        try:
            _send({"event": "display", "id": ctx.id, "display": record})
        except Exception:
            pass


def display(*objs):
    """Show objects richly in the notebook (tables, counts histograms, circuits, evidence passports, figures)."""
    for o in objs:
        _emit_display(make_display(o))


def display_markdown(text):
    """Render a Markdown string in the notebook output."""
    _emit_display({"type": "markdown", "text": str(text)})


def _fresh_namespace():
    ns = {"__name__": "__main__", "__builtins__": builtins, "display": display, "display_markdown": display_markdown,
          "to_circuit_ir": lambda visual, params=None: to_circuit_ir(visual, params)[0],
          "from_circuit_ir": lambda ir: from_circuit_ir(ir)[0]}
    if _np() is not None:
        ns["np"] = _np()
    try:
        ns["sq"] = _sq()
    except Exception:
        pass
    return ns


def _user_traceback(exc):
    frames = traceback.extract_tb(exc.__traceback__)
    while frames and os.path.abspath(frames[0].filename) == KERNEL_FILE:
        frames = frames[1:]
    lines = ["Traceback (most recent call last):\n"] if frames else []
    lines += traceback.format_list(frames)
    lines += traceback.format_exception_only(type(exc), exc)
    return "".join(lines)[-20000:]


def _capture_figures():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return
    try:
        for num in plt.get_fignums():
            _emit_display(make_display(plt.figure(num)))
        plt.close("all")
    except Exception:
        pass


@op("exec")
def op_exec(args):
    code = _arg(args, "code", "", str)
    cell_id = args.get("cell_id")
    if State.ns is None:
        State.ns = _fresh_namespace()
    State.exec_count += 1
    fname = f"<cell {cell_id if cell_id is not None else State.exec_count}>"
    linecache.cache[fname] = (len(code), None, code.splitlines(True), fname)
    State.displays = []
    ctx = _Ctx.current
    res = {"cell_id": cell_id, "execution_count": State.exec_count, "result_repr": None}
    try:
        tree = ast.parse(code, fname, "exec")
        last = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last = ast.Expression(tree.body.pop().value)
        if tree.body:
            exec(compile(tree, fname, "exec"), State.ns)
        if last is not None:
            value = eval(compile(last, fname, "eval"), State.ns)
            if value is not None and not code.rstrip().endswith(";"):
                State.ns["_"] = value
                res["result_repr"] = _safe_repr(value)
                res["result_type"] = _cls(value)
                record = make_display(value, auto=True)
                if record is not None:
                    _emit_display(record)
    except SystemExit as exc:
        res["error"] = {"type": "SystemExit", "message": f"exit({exc.code!r}) ignored: the kernel keeps running", "traceback": ""}
    except BaseException as exc:
        res["error"] = error_info(exc, tb_text=_user_traceback(exc))
    finally:
        _capture_figures()
        sys.stdout.flush()
    res["stdout"] = ctx.text("stdout") if ctx else ""
    res["stderr"] = ctx.text("stderr") if ctx else ""
    res["displays"] = State.displays
    State.displays = None
    return res


@op("reset")
def op_reset(args):
    State.ns = _fresh_namespace()
    State.exec_count = 0
    State.results.clear()
    return {"reset": True, "names": sorted(k for k in State.ns if not k.startswith("__"))}


@op("variables")
def op_variables(args):
    ns = State.ns or {}
    skip = {"display", "display_markdown", "to_circuit_ir", "from_circuit_ir", "sq", "np", "_"}
    out = []
    for k, v in ns.items():
        if k.startswith("__") or k in skip or inspect.ismodule(v):
            continue
        row = {"name": k, "type": type(v).__name__, "repr": _safe_repr(v, 200)}
        shape = getattr(v, "shape", None)
        if isinstance(shape, tuple):
            row["shape"] = list(shape)
        elif hasattr(v, "__len__"):
            try:
                row["len"] = len(v)
            except Exception:
                pass
        out.append(row)
    return {"variables": out}


@op("ping")
def op_ping(args):
    return {"pong": True, "time": time.time(), "uptime_s": round(time.time() - State.started, 3), "echo": args.get("echo")}


# ════════════════════════════════════════════════════════════════════════════
# hello / diagnostics
# ════════════════════════════════════════════════════════════════════════════
OPTIONAL_SDKS = {"qiskit": "qiskit", "qiskit_aer": "qiskit-aer", "cirq": "cirq", "qsimcirq": "qsimcirq", "stim": "stim",
                 "pymatching": "pymatching", "pennylane": "pennylane", "braket": "amazon-braket-sdk", "cupy": "cupy",
                 "matplotlib": "matplotlib", "pandas": "pandas", "ortools": "ortools", "pyarrow": "pyarrow", "openpyxl": "openpyxl"}


def _dist_version(dist):
    try:
        from importlib import metadata
        return metadata.version(dist)
    except Exception:
        return None


def _samepath(a, b):
    try:
        return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))
    except Exception:
        return False


@op("hello")
def op_hello(args):
    feats = _probe_features(warm=bool(args.get("warm", True)))
    versions = {"python": platform.python_version(), "kernel": KERNEL_VERSION, "protocol": PROTOCOL}
    for mod in ("numpy", "scipy"):
        try:
            versions[mod] = importlib.import_module(mod).__version__
        except Exception:
            versions[mod] = None
    sdk = {"version": None, "path": None, "expected_path": os.environ.get("SANSQRIT_SDK_SRC") or None, "path_matches": None}
    try:
        sq = _sq()
        sdk["version"] = getattr(sq, "__version__", None)
        sdk["path"] = os.path.dirname(os.path.dirname(os.path.abspath(sq.__file__)))
        sdk["package_file"] = os.path.abspath(sq.__file__)
        if sdk["expected_path"]:
            sdk["path_matches"] = _samepath(sdk["path"], sdk["expected_path"])
    except Exception as exc:
        sdk["error"] = f"{type(exc).__name__}: {exc}"
    versions["sansqrit"] = sdk["version"]
    optional = {}
    for mod, dist in OPTIONAL_SDKS.items():
        try:
            found = importlib.util.find_spec(mod) is not None
        except Exception:
            found = False
        optional[mod] = {"installed": found, "version": _dist_version(dist) if found else None}
    degraded = []
    for name, f in feats.items():
        if not f["ok"]:
            degraded.append({"feature": name, "impact": f["impact"], "error": f["error"].get("message"),
                             "type": f["error"].get("type"), "code": f["error"].get("code"), "hint": f["error"].get("hint")})
    if sdk["expected_path"] and sdk["path_matches"] is False:
        degraded.append({"feature": "sdk_path", "impact": "a different sansqrit package than the configured SDK source is imported",
                         "error": f"imported from {sdk['path']}, expected {sdk['expected_path']}",
                         "hint": "Check PYTHONPATH / the SDK source setting."})
    unavailable = {}
    for name, needs in OP_NEEDS.items():
        bad = [n for n in needs if n in feats and not feats[n]["ok"]]
        if bad:
            unavailable[name] = "needs " + ", ".join(bad)
    return {
        "versions": versions, "sdk": sdk, "optional_sdks": optional,
        "platform": {"system": platform.system(), "release": platform.release(), "machine": platform.machine(),
                     "platform": platform.platform()},
        "executable": sys.executable, "pid": os.getpid(), "cwd": os.getcwd(),
        "env": {k: os.environ.get(k) for k in ("SANSQRIT_HOME", "SANSQRIT_WORKSPACE", "PYTHONPATH")},
        "capabilities": sorted(n for n in OPS if n not in unavailable),
        "unavailable": unavailable, "degraded": degraded,
        "features": {k: v["ok"] for k, v in feats.items()},
        "feature_ms": {k: v.get("ms") for k, v in feats.items() if v["ok"]},
    }


@op("doctor", needs=("sansqrit",))
def op_doctor(args):
    from sansqrit import diagnostics
    return diagnostics.doctor()


@op("tariffs", needs=("sansqrit",))
def op_tariffs(args):
    from sansqrit import preflight
    return {"tariffs": preflight.list_tariffs()}


@op("quote", needs=("sansqrit",))
def op_quote(args):
    kw = _pick(args, "shots", "tasks", "minutes", "one_qubit_gates", "two_qubit_gates", "currency")
    return _sq().quote(_arg(args, "provider", required=True), _arg(args, "device", required=True), **kw).to_dict()


@op("jobs_list", needs=("sansqrit",))
def op_jobs_list(args):
    return {"jobs": _sq().jobs.list_jobs(), "home": os.environ.get("SANSQRIT_HOME")}


@op("job_get", needs=("sansqrit",))
def op_job_get(args):
    job = _sq().jobs.get(_arg(args, "id", required=True))
    return {f.name: getattr(job, f.name) for f in dataclasses.fields(job)} if dataclasses.is_dataclass(job) else job


# ════════════════════════════════════════════════════════════════════════════
# DSL
# ════════════════════════════════════════════════════════════════════════════
def _sq_line_map(source, translated):
    """translated line number -> .sq source line number (None when the translator's layout is not the expected one)."""
    from sansqrit import dsl
    strip = getattr(dsl, "_strip_comment", None)
    if strip is None:
        return None
    mapping, out = {}, 1
    try:
        for no, raw in enumerate(source.splitlines(), start=1):
            line = strip(raw).strip()
            while line.startswith("}"):
                line = line[1:].strip()
            if not line:
                continue
            out += 1
            mapping[out] = no
    except Exception:
        return None
    return mapping if out == len(translated.splitlines()) else None


def _sq_error(exc, source, translated):
    info = error_info(exc, tb_text=_user_traceback(exc))
    line = None
    if isinstance(exc, SyntaxError):
        line = exc.lineno
    else:
        for fr in reversed(traceback.extract_tb(exc.__traceback__)):
            if fr.filename.endswith(".sq") or fr.filename.startswith("<"):
                if os.path.abspath(fr.filename) != KERNEL_FILE and "sansqrit" + os.sep not in fr.filename:
                    line = fr.lineno
                    break
        if line is None:
            import re
            m = re.search(r"line (\d+) of the translated program", str(exc))
            if m:
                line = int(m.group(1))
    if line is not None:
        info["translated_line"] = line
        mapping = _sq_line_map(source, translated) if translated else None
        info["line"] = mapping.get(line) if mapping else None
        info["line_note"] = "`line` is the .sq source line when it could be mapped; `translated_line` refers to translated_python"
    return info


@op("translate_sq", needs=("dsl",))
def op_translate_sq(args):
    from sansqrit.dsl import translate
    return {"python": translate(_arg(args, "code", "", str), filename=_arg(args, "filename", "<sansqrit>", str))}


@op("lint_sq", needs=("dsl",))
def op_lint_sq(args):
    """Static checks only; nothing is executed."""
    from sansqrit import dsl
    code = _arg(args, "code", "", str)
    filename = _arg(args, "filename", "<sansqrit>", str)
    diagnostics, translated = [], None

    def add(exc, stage):
        info = _sq_error(exc, code, translated)
        diagnostics.append({"severity": "error", "stage": stage, "type": info.get("type"), "code": info.get("code"),
                            "message": info.get("message"), "hint": info.get("hint"), "line": info.get("line"),
                            "column": info.get("column") if isinstance(exc, SyntaxError) else None,
                            "translated_line": info.get("translated_line")})

    try:
        translated = dsl.translate(code, filename=filename)
    except Exception as exc:
        import re
        m = re.search(r":(\d+):", str(exc))
        info = error_info(exc, tb_text="")
        diagnostics.append({"severity": "error", "stage": "translate", "type": info["type"], "code": info.get("code"),
                            "message": info["message"], "hint": info.get("hint"), "line": int(m.group(1)) if m else None,
                            "column": None, "translated_line": None})
    if translated is not None:
        try:
            dsl.guard_translated(translated, filename)
        except Exception as exc:
            add(exc, "security")
        try:
            compile(translated, filename, "exec")
        except SyntaxError as exc:
            add(exc, "syntax")
    out = {"valid": not diagnostics, "diagnostics": diagnostics, "translated_python": translated,
           "scope": "translation, language guard and Python syntax of the translated program; names and gate calls are not resolved without running"}
    try:
        from sansqrit import compiler_a11
        out["native_circuit"] = compiler_a11.lint_sq(code)
        out["native_circuit_note"] = "result of the SDK's static-circuit .sq parser (compiler_a11.lint_sq); general DSL programs are not valid in that dialect"
    except Exception as exc:
        out["native_circuit_error"] = f"{type(exc).__name__}: {exc}"
    return out


def _dsl_baseline():
    if State.sq_baseline is None:
        from sansqrit import dsl
        try:
            State.sq_baseline = set(dsl.run_code("").keys())
        except Exception:
            State.sq_baseline = set()
    return State.sq_baseline


@op("run_sq", needs=("dsl",))
def op_run_sq(args):
    from sansqrit import dsl, runtime
    code = _arg(args, "code", "", str)
    filename = _arg(args, "filename", "<sansqrit>", str)
    ctx = _Ctx.current
    baseline = _dsl_baseline()
    before = runtime.last_engine()
    res = {"translated_python": None, "variables": {}, "engine": None}
    env = None
    try:
        res["translated_python"] = dsl.translate(code, filename=filename)
    except Exception:
        pass
    try:
        env = dsl.run_code(code, filename=filename)
    except SystemExit as exc:
        res["error"] = {"type": "SystemExit", "message": f"exit({exc.code!r}) ignored", "traceback": ""}
    except BaseException as exc:
        res["error"] = _sq_error(exc, code, res["translated_python"])
    sys.stdout.flush()
    if env is not None:
        res["translated_python"] = env.get("__translated_python__", res["translated_python"])
        for k, v in env.items():
            if k.startswith("_") or k in baseline or callable(v) or inspect.ismodule(v):
                continue
            res["variables"][k] = {"type": type(v).__name__, "repr": _safe_repr(v, 400), "value": v if isinstance(v, (int, float, str, bool, list, dict, tuple)) else None}
    eng = runtime.last_engine()
    if eng is not None and eng is not before:
        info = {"type": type(eng).__name__, "n_qubits": getattr(eng, "n_qubits", None)}
        for key, fn in (("probabilities", lambda: eng.probabilities()), ("qasm3", lambda: eng.export_qasm3()),
                        ("qasm2", lambda: eng.export_qasm2()), ("history", lambda: [str(h) for h in eng.history]),
                        ("nnz", lambda: eng.nnz), ("lookup_report", lambda: eng.lookup_report())):
            try:
                info[key] = fn()
            except Exception as exc:
                info[key] = None
                info.setdefault("unavailable", {})[key] = f"{type(exc).__name__}: {exc}"
        probs = info.get("probabilities")
        if isinstance(probs, dict) and len(probs) > 4096:
            top = sorted(probs.items(), key=lambda kv: -kv[1])[:4096]
            info["probabilities"] = dict(top)
            info["probabilities_truncated"] = True
            info["probabilities_total"] = len(probs)
        info["note"] = "engine of the last simulate block (sansqrit.runtime.last_engine())"
        res["engine"] = info
    res["stdout"] = ctx.text("stdout") if ctx else ""
    res["stderr"] = ctx.text("stderr") if ctx else ""
    return res


# ════════════════════════════════════════════════════════════════════════════
# function registry / evidence
# ════════════════════════════════════════════════════════════════════════════
RUN_OPTIONS = ("mode", "solver", "seed", "time_limit", "max_cost", "max_memory_bytes", "compare_quantum", "allow_fallback",
               "store", "idempotency_key", "tags")


def _remember(result):
    State.result_seq += 1
    rid = f"r{State.result_seq}"
    State.results[rid] = result
    while len(State.results) > 32:
        State.results.popitem(last=False)
    return rid


@op("functions", needs=("registry",))
def op_functions(args):
    sq = _sq()
    from sansqrit.registry import REGISTRY
    manifests = {m.name: m.to_dict() for m in REGISTRY.manifests()}
    query = _arg(args, "query", "", str)
    limit = int(_arg(args, "limit", 100000))
    kw = _pick(args, "domain", "maturity", "available_only")
    hits = sq.search(query, limit=100000, **kw)
    full = bool(args.get("full"))
    rows = []
    for h in hits:
        m = manifests.get(h["name"], {})
        row = dict(h)
        if full:
            row.update(m)
            row["score"] = h.get("score")
        else:
            for k in ("description", "modes", "default_mode", "solvers", "keywords", "register_ids"):
                row[k] = m.get(k)
            row["n_inputs"] = len(m.get("inputs") or [])
        rows.append(row)
    domains = collections.Counter(m.get("domain") for m in manifests.values())
    return {"total": len(rows), "registered": len(manifests), "functions": rows[:limit], "domains": dict(sorted(domains.items()))}


@op("describe", needs=("registry",))
def op_describe(args):
    return _sq().describe(_arg(args, "name", required=True))


@op("plan", needs=("registry",))
def op_plan(args):
    plan = _sq().plan(_arg(args, "name", required=True), _arg(args, "inputs", {}, dict), **_pick(args, *RUN_OPTIONS[:8]))
    out = plan.to_dict()
    try:
        out["explain"] = plan.explain()
    except Exception as exc:
        out["explain"] = None
        out["explain_error"] = f"{type(exc).__name__}: {exc}"
    return out


@op("run_function", needs=("registry",))
def op_run_function(args):
    result = _sq().run(_arg(args, "name", required=True), _arg(args, "inputs", {}, dict), **_pick(args, *RUN_OPTIONS))
    out = result.to_dict()
    out["ok"] = bool(result.ok)
    try:
        out["summary"] = result.summary()
    except Exception:
        out["summary"] = None
    out["result_id"] = _remember(result)
    return out


@op("evidence_pack", needs=("registry",))
def op_evidence_pack(args):
    from sansqrit.evidence import evidence_pack
    fmt = _arg(args, "format", "markdown", str)
    rid = args.get("result_id")
    if rid is not None:
        if rid not in State.results:
            raise BridgeError(f"no cached result '{rid}' (the kernel keeps the last 32 run_function results)", code="BRIDGE-RESULT",
                              hint="Call run_function again, or pass name and inputs.")
        result = State.results[rid]
    else:
        result = _sq().run(_arg(args, "name", required=True), _arg(args, "inputs", {}, dict), **_pick(args, *RUN_OPTIONS))
        rid = _remember(result)
    text = evidence_pack(result, fmt=fmt)
    return {"format": fmt, "text": text, "result_id": rid, "function": result.function, "status": result.status}


@op("generate_code", needs=("registry",))
def op_generate_code(args):
    return {"code": _sq().generate_code(_arg(args, "name", required=True), _arg(args, "inputs", {}, dict))}


@op("solvers", needs=("sansqrit",))
def op_solvers(args):
    import sansqrit.solvers as solvers
    return {"solvers": solvers.list_solvers()}


# ════════════════════════════════════════════════════════════════════════════
# catalog
# ════════════════════════════════════════════════════════════════════════════
@op("catalog_summary", needs=("catalog",))
def op_catalog_summary(args):
    import sansqrit.catalog as cat
    rows = cat.rows()
    facets = {}
    for key in ("status", "priority", "kind", "layer", "release", "workstream"):
        facets[key] = dict(collections.Counter(str(r.get(key, "")) for r in rows).most_common())
    out = {"summary": cat.summary(), "total_rows": len(rows), "facets": facets}
    try:
        out["capability_counts"] = cat.capability_counts()
    except Exception as exc:
        out["capability_counts"] = None
        out["capability_counts_error"] = f"{type(exc).__name__}: {exc}"
    return out


@op("catalog_rows", needs=("catalog",))
def op_catalog_rows(args):
    import sansqrit.catalog as cat
    rows = cat.rows(**_pick(args, "status", "priority", "layer", "kind"))
    for key in ("release", "workstream"):
        if args.get(key):
            rows = [r for r in rows if r.get(key) == args[key]]
    query = _arg(args, "query", "", str).lower().split()
    if query:
        def hay(r):
            return " ".join(str(r.get(k, "")) for k in ("id", "feature", "workstream", "layer", "note", "acceptance", "call", "track")).lower() \
                + " " + " ".join(r.get("apis") or []).lower()
        rows = [r for r in rows if all(tok in h for h in [hay(r)] for tok in query)]
    offset = max(0, int(_arg(args, "offset", 0)))
    limit = max(1, min(2000, int(_arg(args, "limit", 50))))
    return {"total": len(rows), "offset": offset, "limit": limit, "rows": rows[offset: offset + limit]}


@op("catalog_row", needs=("catalog",))
def op_catalog_row(args):
    import sansqrit.catalog as cat
    return cat.get(_arg(args, "id", required=True))


# ════════════════════════════════════════════════════════════════════════════
# circuits
# ════════════════════════════════════════════════════════════════════════════
EMULATOR_BACKENDS = ("auto", "sparse", "dense", "stabilizer", "mps", "product", "factor", "dd", "gpu")
EMULATOR_LIMITS = ("max_qubits", "max_support", "max_dense_bytes", "max_shots", "max_operations", "max_bond_dim", "mps_cutoff")
TEXT_FORMATS = ("sqir", "qasm2", "qasm3", "sq", "svg", "dot", "text", "quil", "qsharp", "qiskit_source", "cirq_source")
SDK_FORMATS = {"qiskit": "qiskit", "qpy": "qiskit", "cirq": "cirq", "braket": "braket", "pennylane": "pennylane", "stim": "stim"}


def _emulator(args):
    from sansqrit.emulator import Emulator
    limits = _arg(args, "limits", {}, dict)
    bad = sorted(set(limits) - set(EMULATOR_LIMITS))
    if bad:
        raise BridgeError(f"unknown emulator limit(s): {bad}", code="BRIDGE-ARG", details={"allowed": list(EMULATOR_LIMITS)})
    return Emulator(engine=_engine(), **limits)


def _amplitude_rows(amps, n, cap):
    rows = sorted(amps.items(), key=lambda kv: -(abs(kv[1]) ** 2))
    total = len(rows)
    rows = rows[:cap]
    out = [{"state": _bits(i, n), "re": float(a.real), "im": float(a.imag), "p": float(abs(a) ** 2)} for i, a in rows]
    return out, total


@op("circuit_gate_map")
def op_circuit_gate_map(args):
    return gate_mapping()


@op("circuit_to_ir", needs=("quantum",))
def op_circuit_to_ir(args):
    ir, conv = _circuit_arg(args)
    return {"sqir": ir.to_dict(), "conversion": conv.to_dict(), "parameters": [p.name for p in ir.parameters]}


@op("circuit_from_ir", needs=("quantum",))
def op_circuit_from_ir(args):
    from sansqrit.quantum import CircuitIR
    sqir = _arg(args, "sqir", required=True)
    ir = CircuitIR.from_json(sqir) if isinstance(sqir, str) else CircuitIR.from_dict(sqir)
    visual, conv = from_circuit_ir(ir)
    return {"circuit": visual, "conversion": conv.to_dict()}


@op("circuit_run", needs=("quantum", "emulator"))
def op_circuit_run(args):
    ir, conv = _circuit_arg(args)
    shots = int(_arg(args, "shots", 1024))
    seed = args.get("seed")
    requested = str(_arg(args, "backend", "auto"))
    want_amps = bool(args.get("return_amplitudes")) or bool(args.get("return_probabilities"))
    cap = max(1, min(65536, int(_arg(args, "max_amplitudes", 1024))))
    measured = any(i.name == "measure" for i in ir.instructions)
    out = {"requested_backend": requested, "shots": shots, "seed": seed, "qubits": ir.n_qubits, "clbits": ir.n_clbits,
           "measured": measured, "dynamic": ir.has_mid_circuit_measurement(),
           "counts_over": "classical bits (clbit 0 rightmost)" if measured else "all qubits (qubit 0 rightmost); the circuit has no measurement",
           "conversion": conv.to_dict()}
    amps = None
    if requested in EMULATOR_BACKENDS:
        emu = _emulator(args)
        try:
            from sansqrit import execution_a17
            out["preflight"] = execution_a17.checked_preflight(ir, backend=requested, shots=shots, emulator=emu, return_amplitudes=want_amps)
        except Exception as exc:
            info = error_info(exc, tb_text="")
            info.pop("traceback", None)
            out["preflight_error"] = info
        res = emu.run(ir, shots=shots, seed=seed, backend=requested, return_amplitudes=want_amps)
        out.update({"family": "emulator", "counts": res.counts, "backend": res.backend, "exact": res.exact, "metadata": res.metadata})
        amps = res.amplitudes
        out["matrix_engine_stats"] = dict(_engine().stats)
    elif requested == "statevector":
        from sansqrit.quantum import StatevectorSimulator
        sim = StatevectorSimulator(seed=seed)
        out.update({"family": "statevector", "counts": sim.run(ir, shots), "backend": "statevector", "exact": True,
                    "metadata": {"shots": shots, "seed": seed, "note": "dense reference simulator (sansqrit.quantum.StatevectorSimulator)"}})
        if want_amps:
            vec = sim.statevector(ir)
            amps = {int(i): complex(vec[i]) for i in _np().flatnonzero(_np().abs(vec) > 1e-14)}
    elif requested.startswith("legacy:"):
        from sansqrit.quantum import Sampler
        if want_amps:
            raise BridgeError("legacy backends reached through the Sampler return counts only", code="BRIDGE-ARG",
                              hint="Use backend 'auto', 'sparse', 'dense' or 'statevector' for amplitudes.")
        name = requested.split(":", 1)[1]
        r = Sampler(backend=name, seed=seed, **_arg(args, "options", {}, dict)).run([ir], shots=shots)
        out.update({"family": "legacy", "counts": r.counts[0], "backend": r.backend, "exact": None,
                    "metadata": {"shots": r.shots, "seed": seed, "note": "legacy 0.3 engine via sansqrit.quantum.Sampler; exactness is not reported by the SDK for this path", **(r.metadata or {})}})
    else:
        raise BridgeError(f"unknown backend '{requested}'", code="BRIDGE-ARG",
                          details={"emulator": list(EMULATOR_BACKENDS), "other": ["statevector", "legacy:<sparse|mps|stabilizer|density|hierarchical|sharded|threaded|hybrid>"]})
    if want_amps:
        if amps is None:
            out["amplitudes"] = None
            out["amplitudes_note"] = f"backend {out['backend']} did not return amplitudes"
        else:
            rows, total = _amplitude_rows(amps, ir.n_qubits, cap)
            out["amplitudes"] = rows
            out["amplitudes_total"] = total
            out["amplitudes_truncated"] = total > len(rows)
            out["probabilities"] = {r["state"]: r["p"] for r in rows}
    return out


@op("circuit_statevector", needs=("quantum",))
def op_circuit_statevector(args):
    np = _np()
    ir, conv = _circuit_arg(args)
    limit = max(1, min(16, int(_arg(args, "max_qubits", 14))))
    if ir.n_qubits > limit:
        raise BridgeError(f"circuit_statevector returns all 2^n amplitudes and is limited to {limit} qubits here (requested {ir.n_qubits})",
                          code="BRIDGE-LIMIT", hint="Use circuit_run with return_amplitudes for sparse states, or raise max_qubits (at most 16).")
    vec = np.asarray(ir.statevector(), dtype=complex)
    return {"qubits": ir.n_qubits, "dim": int(vec.size), "re": vec.real.tolist(), "im": vec.imag.tolist(),
            "probabilities": (np.abs(vec) ** 2).tolist(), "index_order": "little-endian: qubit 0 is the least significant bit",
            "conversion": conv.to_dict()}


@op("circuit_support", needs=("quantum",))
def op_circuit_support(args):
    from sansqrit import capability_a21
    ir, conv = _circuit_arg(args)
    out = {"rows": capability_a21.support_matrix(ir, shots=int(_arg(args, "shots", 1024))), "conversion": conv.to_dict()}
    try:
        from sansqrit import backend_a12
        out["backend_manifest"] = backend_a12.backend_manifest()
    except Exception as exc:
        out["backend_manifest_error"] = f"{type(exc).__name__}: {exc}"
    return out


def _try(out, key, fn):
    try:
        out[key] = fn()
    except Exception as exc:
        info = error_info(exc, tb_text="")
        info.pop("traceback", None)
        out[key] = None
        out[key + "_error"] = info


@op("circuit_plan", needs=("quantum",))
def op_circuit_plan(args):
    from sansqrit import execution_a17, preflight, planner
    from sansqrit.quantum import CircuitIR
    ir, conv = _circuit_arg(args)
    shots = int(_arg(args, "shots", 1024))
    out = {"conversion": conv.to_dict(), "qubits": ir.n_qubits}
    emu = _emulator(args)
    sel = {}
    _try(sel, "v", lambda: execution_a17.select_method(ir, shots=shots, emulator=emu, allow_approximate=bool(args.get("allow_approximate"))))
    if sel.get("v") is not None:
        out["selected"] = sel["v"].get("selected")
        out["candidates"] = sel["v"].get("candidates")
    else:
        out["selected"] = None
        out["selection_error"] = sel.get("v_error")
    _try(out, "resources", lambda: preflight.estimate_circuit_resources(ir, **_pick(args, "max_memory_bytes")).to_dict())
    _try(out, "preflight", lambda: emu.preflight(ir, shots=shots))

    def legacy():
        gates = CircuitIR(ir.n_qubits, 0, [i for i in ir.instructions if i.name not in ("measure", "barrier")], ir.name)
        plan = planner.analyze_operations(ir.n_qubits, gates.to_legacy().operations, shots=shots, **_pick(args, "noise", "prefer", "force_dense"))
        d = plan.to_dict()
        d["explain"] = plan.explain()
        d["note"] = "legacy 0.3 planner, computed on the gate-only part of the circuit (measurements and barriers removed)"
        return d
    _try(out, "legacy_planner", legacy)
    return out


def _target(args):
    from sansqrit.compiler import CompilerTarget
    coupling, basis = args.get("coupling"), args.get("basis")
    if coupling is None and basis is None:
        return None
    return CompilerTarget(coupling=tuple(tuple(int(x) for x in e) for e in coupling) if coupling is not None else None,
                          basis=frozenset(basis) if basis is not None else None,
                          name=str(_arg(args, "target_name", "custom")), directed=bool(args.get("directed", False)))


def _metrics(ir):
    from sansqrit import compiler_passes
    out = {"size": len(ir.instructions), "depth": ir.depth(), "count_ops": ir.count_ops()}
    _try(out, "resource_metrics", lambda: compiler_passes.resource_metrics(ir))

    def a17():
        from sansqrit import compiler_a17
        return compiler_a17.metrics(ir)
    _try(out, "metrics", a17)
    return out


def _formats():
    rows = [{"format": f, "available": True, "requires": None, "kind": "text"} for f in TEXT_FORMATS]
    for f, mod in SDK_FORMATS.items():
        try:
            ok = importlib.util.find_spec(mod) is not None
        except Exception:
            ok = False
        rows.append({"format": f, "available": ok, "requires": mod, "kind": "binary" if f == "qpy" else "text"})
    return rows


@op("circuit_formats")
def op_circuit_formats(args):
    out = {"export": _formats(), "import": ["qasm", "qasm2", "qasm3", "sqir", "sq", "canvas"]}
    try:
        from sansqrit import compiler_a11
        out["adapter_manifest"] = compiler_a11.adapter_manifest()
    except Exception as exc:
        out["adapter_manifest_error"] = f"{type(exc).__name__}: {exc}"
    return out


@op("circuit_compile", needs=("quantum", "compiler"))
def op_circuit_compile(args):
    from sansqrit.compiler import compile_circuit
    ir, conv = _circuit_arg(args)
    optimization = args.get("optimization", True)
    kw = {"target": _target(args), "optimize": bool(optimization), "engine": _engine()}
    for flag in ("fuse", "verify", "phase_polynomial", "linear_reversible"):
        if flag in args and args[flag] is not None:
            kw[flag] = bool(args[flag])
    if args.get("compression_preset") is not None:
        kw["compression_preset"] = args["compression_preset"]
    steps = []

    def callback(record, circuit):
        steps.append({**record, "count_ops": circuit.count_ops()})
    kw["callback"] = callback
    cc = compile_circuit(ir, **kw)
    visual, back, err = _visual_or_error(cc.circuit)
    out = {"passes": cc.passes, "steps": steps, "verification": cc.verification, "manifest": cc.manifest(),
           "metrics": {"before": _metrics(ir), "after": _metrics(cc.circuit)},
           "circuit": visual, "sqir": cc.circuit.to_dict(), "conversion": conv.to_dict(), "conversion_back": back,
           "options": {k: v for k, v in kw.items() if k not in ("callback", "engine", "target")},
           "target": {"coupling": args.get("coupling"), "basis": args.get("basis"), "directed": bool(args.get("directed", False))},
           "exports": _formats()}
    if err:
        out["circuit_error"] = err
    return out


def _export(ir, fmt):
    from sansqrit.compiler import export_circuit
    if fmt in ("sqir", "json"):
        return {"text": ir.to_json(), "mime": "application/json"}
    if fmt == "qasm2":
        return {"text": ir.to_qasm2(), "mime": "text/plain"}
    if fmt == "qasm3":
        return {"text": ir.to_qasm3(), "mime": "text/plain"}
    if fmt == "text":
        return {"text": ir.draw(), "mime": "text/plain"}
    if fmt in ("sq", "dot"):
        return {"text": export_circuit(ir, fmt), "mime": "text/plain"}
    if fmt == "svg":
        return {"text": export_circuit(ir, "svg"), "mime": "image/svg+xml"}
    if fmt in ("quil", "qsharp"):
        from sansqrit import interop_a9
        return {"text": (interop_a9.quil_source if fmt == "quil" else interop_a9.qsharp_source)(ir), "mime": "text/plain"}
    if fmt in ("qiskit_source", "cirq_source"):
        from sansqrit import compiler_exports
        return {"text": compiler_exports.sdk_source(ir, fmt.split("_")[0]), "mime": "text/x-python"}
    if fmt == "qpy":
        from sansqrit import compiler_exports
        raw = compiler_exports.qpy_bytes(ir)
        return {"base64": base64.b64encode(raw).decode("ascii"), "bytes": len(raw), "mime": "application/octet-stream"}
    if fmt == "stim":
        from sansqrit import sdk_a21
        return {"text": str(sdk_a21.to_stim(ir)), "mime": "text/plain"}
    if fmt in SDK_FORMATS:
        obj = export_circuit(ir, fmt)
        return {"text": str(obj), "mime": "text/plain", "object_type": _cls(obj),
                "note": "text rendering of the SDK object; the object itself lives only inside the kernel"}
    raise BridgeError(f"unsupported export format '{fmt}'", code="BRIDGE-ARG",
                      details={"formats": list(TEXT_FORMATS) + list(SDK_FORMATS)})


@op("circuit_export", needs=("quantum", "compiler"))
def op_circuit_export(args):
    ir, conv = _circuit_arg(args)
    fmt = str(_arg(args, "format", required=True)).lower()
    out = _export(ir, fmt)
    out["format"] = fmt
    out["conversion"] = conv.to_dict()
    return out


@op("circuit_import", needs=("quantum",))
def op_circuit_import(args):
    from sansqrit.quantum import CircuitIR
    text = _arg(args, "text", required=True)
    fmt = str(_arg(args, "format", "qasm")).lower()
    if fmt in ("qasm", "qasm2", "qasm3"):
        ir = CircuitIR.from_qasm(text)
    elif fmt in ("sqir", "json"):
        ir = CircuitIR.from_json(text) if isinstance(text, str) else CircuitIR.from_dict(text)
    elif fmt == "sq":
        from sansqrit import compiler_a11
        ir = compiler_a11.parse_sq(text)
    elif fmt == "canvas":
        from sansqrit import compiler_a17
        ir = compiler_a17.visual_program(json.loads(text) if isinstance(text, str) else text)
    else:
        raise BridgeError(f"unsupported import format '{fmt}'", code="BRIDGE-ARG",
                          details={"formats": ["qasm", "qasm2", "qasm3", "sqir", "sq", "canvas"]})
    visual, conv = from_circuit_ir(ir)
    return {"circuit": visual, "conversion": conv.to_dict(), "format": fmt, "parameters": [p.name for p in ir.parameters]}


@op("estimate", needs=("quantum",))
def op_estimate(args):
    from sansqrit.quantum import Estimator, PauliSum
    ir, conv = _circuit_arg(args)
    observable = _arg(args, "observable", required=True)
    obs = PauliSum.from_dict({str(k): float(v) for k, v in observable.items()}) if isinstance(observable, dict) else PauliSum.from_list(observable)
    gates = ir
    if any(i.name == "measure" for i in ir.instructions) and not ir.has_mid_circuit_measurement():
        from sansqrit.quantum import CircuitIR
        gates = CircuitIR(ir.n_qubits, ir.n_clbits, [i for i in ir.instructions if i.name != "measure"], ir.name, dict(ir.metadata), ir.global_phase)
        conv.notes.append("terminal measurements were removed before estimating the observable")
    shots = args.get("shots")
    r = Estimator(seed=args.get("seed")).run([gates], [obs], shots=shots)
    return {"value": r.values[0], "std_error": r.std_errors[0], "shots": r.shots, "backend": r.backend, "exact": r.exact,
            "metadata": r.metadata, "observable": obs.to_dict(), "label_order": "leftmost label character acts on the highest qubit",
            "conversion": conv.to_dict()}


@op("sample", needs=("quantum",))
def op_sample(args):
    from sansqrit.quantum import Sampler
    backend = str(_arg(args, "backend", "statevector"))
    shots = int(_arg(args, "shots", 1024))
    sets = args.get("parameter_sets")
    base = dict(args)
    circuits, used, conv = [], [], None
    if sets:
        for values in sets:
            base["params"] = {**(args.get("params") or {}), **values}
            ir, conv = _circuit_arg(base)
            circuits.append(ir)
            used.append(base["params"])
    else:
        ir, conv = _circuit_arg(args)
        circuits.append(ir)
        used.append(args.get("params") or {})
    r = Sampler(backend=backend, seed=args.get("seed"), **_arg(args, "options", {}, dict)).run(circuits, shots=shots)
    quasi = r.quasi_dists()
    return {"backend": r.backend, "shots": r.shots, "seed": args.get("seed"), "metadata": r.metadata,
            "results": [{"params": p, "counts": c, "quasi_dist": q} for p, c, q in zip(used, r.counts, quasi)],
            "counts": r.counts[0], "conversion": conv.to_dict()}


@op("circuit_lint", needs=("quantum", "compiler"))
def op_circuit_lint(args):
    from sansqrit import compiler_passes
    ir, conv = _circuit_arg(args)
    diags = compiler_passes.lint(ir, _target(args))
    return {"diagnostics": diags, "errors": sum(1 for d in diags if d.get("severity") == "error"),
            "warnings": sum(1 for d in diags if d.get("severity") != "error"), "conversion": conv.to_dict(),
            "note": "`instruction` is the index in the converted CircuitIR; see conversion.rewrites when ops were rewritten"}


@op("circuit_metrics", needs=("quantum",))
def op_circuit_metrics(args):
    ir, conv = _circuit_arg(args)
    out = _metrics(ir)
    out.update({"qubits": ir.n_qubits, "clbits": ir.n_clbits, "parameters": [p.name for p in ir.parameters],
                "dynamic": ir.has_mid_circuit_measurement(), "layers": len(ir.layers()), "conversion": conv.to_dict()})
    return out


# ════════════════════════════════════════════════════════════════════════════
# MatrixEngine
# ════════════════════════════════════════════════════════════════════════════
def _cnum(v, where):
    if isinstance(v, bool):
        raise BridgeError(f"{where}: booleans are not matrix values", code="BRIDGE-MATRIX")
    if isinstance(v, (int, float)):
        return complex(v)
    if isinstance(v, (list, tuple)) and len(v) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v):
        return complex(v[0], v[1])
    if isinstance(v, dict) and "re" in v:
        return complex(float(v["re"]), float(v.get("im", 0.0)))
    raise BridgeError(f"{where}: value must be a number, [re, im] or {{re, im}}", code="BRIDGE-MATRIX")


def _matrix_arg(args, key):
    """Nested rows (elements: number | [re, im] | {re, im}) or {"shape": [r, c], "entries": [[i, j, value], ...]}."""
    from sansqrit.matrix_engine import SparseMatrix
    np = _np()
    m = _arg(args, key, required=True)
    if isinstance(m, dict):
        shape = m.get("shape")
        if not (isinstance(shape, list) and len(shape) == 2):
            raise BridgeError(f"matrix '{key}': sparse form needs shape [rows, cols]", code="BRIDGE-MATRIX")
        entries = {}
        for n, e in enumerate(m.get("entries") or []):
            if isinstance(e, dict):
                i, j, v = e.get("i"), e.get("j"), e.get("value", e.get("v"))
            elif isinstance(e, (list, tuple)) and len(e) == 3:
                i, j, v = e
            elif isinstance(e, (list, tuple)) and len(e) == 4:
                i, j, v = e[0], e[1], [e[2], e[3]]
            else:
                raise BridgeError(f"matrix '{key}': entry {n} must be [i, j, value]", code="BRIDGE-MATRIX")
            entries[(int(i), int(j))] = _cnum(v, f"matrix '{key}' entry {n}")
        return SparseMatrix.from_entries((int(shape[0]), int(shape[1])), entries)
    if not (isinstance(m, list) and m and all(isinstance(r, list) for r in m)):
        raise BridgeError(f"matrix '{key}' must be a non-empty list of rows or a sparse object", code="BRIDGE-MATRIX")
    width = len(m[0])
    if width == 0 or any(len(r) != width for r in m):
        raise BridgeError(f"matrix '{key}': rows must be non-empty and of equal length", code="BRIDGE-MATRIX")
    dense = np.array([[_cnum(v, f"matrix '{key}' [{i},{j}]") for j, v in enumerate(r)] for i, r in enumerate(m)], dtype=complex)
    return SparseMatrix.from_dense(dense)


def _matrix_out(sm, dense_cap=4096, entry_cap=20000):
    entries = list(sm.entries)
    out = {"shape": list(sm.shape), "nnz": int(sm.nnz),
           "entries": [[int(i), int(j), float(complex(v).real), float(complex(v).imag)] for i, j, v in entries[:entry_cap]],
           "entries_format": "[row, col, re, im]", "entries_truncated": len(entries) > entry_cap}
    if sm.shape[0] * sm.shape[1] <= dense_cap:
        d = _np().asarray(sm.to_dense(), dtype=complex)
        out["dense"] = [[[float(v.real), float(v.imag)] for v in row] for row in d]
        out["dense_format"] = "rows of [re, im]"
    else:
        out["dense"] = None
        out["dense_note"] = f"dense form omitted above {dense_cap} elements"
    return out


@op("matrix_multiply", needs=("matrix",))
def op_matrix_multiply(args):
    e = _engine()
    a, b = _matrix_arg(args, "a"), _matrix_arg(args, "b")
    method = str(_arg(args, "method", "formula"))
    before = dict(e.stats)
    out = {}
    _try(out, "plan", lambda: e.execution_plan(a, b))
    t0 = time.perf_counter()
    if method == "formula":
        product, used = e.multiply(a, b), "formula (MatrixEngine.multiply)"
    elif method in ("adaptive", "auto", "dense", "csr"):
        product, chosen = e.multiply_adaptive(a, b, method="auto" if method == "adaptive" else method)
        used = f"adaptive -> {chosen}"
    else:
        raise BridgeError(f"unknown method '{method}'", code="BRIDGE-ARG", details={"methods": ["formula", "adaptive", "dense", "csr"]})
    out["multiply_ms"] = round((time.perf_counter() - t0) * 1000, 4)
    after = dict(e.stats)
    out.update({"method": used, "result": _matrix_out(product), "stats": after,
                "stats_delta": {k: after.get(k, 0) - before.get(k, 0) for k in after},
                "left": {"shape": list(a.shape), "nnz": int(a.nnz)}, "right": {"shape": list(b.shape), "nnz": int(b.nnz)}})
    _try(out, "fingerprint", lambda: e.plan(a, b).fingerprint())
    return out


@op("matrix_plan", needs=("matrix",))
def op_matrix_plan(args):
    e = _engine()
    a, b = _matrix_arg(args, "a"), _matrix_arg(args, "b")
    cap = max(1, min(20000, int(_arg(args, "max_formulas", 2000))))
    plan = e.plan(a, b)
    formulas = plan.formulas()
    keys = list(formulas)[:cap]
    out = {"fingerprint": plan.fingerprint(), "left_shape": list(plan.left_shape), "right_shape": list(plan.right_shape),
           "left_pattern": [list(p) for p in plan.left_pattern[:cap]], "right_pattern": [list(p) for p in plan.right_pattern[:cap]],
           "terms": len(plan.terms), "output_entries": len(formulas),
           "formulas": {f"{k[0]},{k[1]}": formulas[k] for k in keys}, "formulas_truncated": len(formulas) > cap,
           "formula_key": "row,col of the product", "stats": dict(e.stats)}
    _try(out, "execution_plan", lambda: e.execution_plan(a, b))
    _try(out, "palette", lambda: plan.prepare_palette([v for _, _, v in a.entries], [v for _, _, v in b.entries]).stats())
    return out


@op("matrix_inspect", needs=("matrix",))
def op_matrix_inspect(args):
    from sansqrit import matrix_a11
    a, b = _matrix_arg(args, "a"), _matrix_arg(args, "b")
    return matrix_a11.inspect_plan(_engine(), a, b, max_terms=int(_arg(args, "max_terms", 10000)))


@op("matrix_stats", needs=("matrix",))
def op_matrix_stats(args):
    from sansqrit.matrix_engine import DEFAULT_MATRIX_ENGINE
    out = {"stats": dict(_engine().stats), "default_engine_stats": dict(DEFAULT_MATRIX_ENGINE.stats),
           "note": "`stats` is the kernel's MatrixEngine, shared by matrix_* ops, circuit_run (Emulator) and circuit_compile"}
    _try(out, "formula_registry", lambda: importlib.import_module("sansqrit.matrix_a16").formula_registry())
    _try(out, "lookup_metadata", lambda: importlib.import_module("sansqrit.lookup").packaged_metadata())
    return out


@op("matrix_benchmark", needs=("matrix",))
def op_matrix_benchmark(args):
    from sansqrit import matrix_a11
    return matrix_a11.benchmark_matrix(**_pick(args, "size", "density", "repeats", "seed"))


@op("matrix_reset", needs=("matrix",))
def op_matrix_reset(args):
    from sansqrit.matrix_engine import MatrixEngine
    State.matrix_engine = MatrixEngine(**_pick(args, "max_plans", "max_terms", "max_block_entries", "max_blocks", "max_cached_terms"))
    return {"reset": True, "stats": dict(State.matrix_engine.stats)}


# ════════════════════════════════════════════════════════════════════════════
# domain entry points (allow-list)
# ════════════════════════════════════════════════════════════════════════════
def _domain_table():
    q = _quantum()
    sq = _sq()

    def vqe_h2(a):
        return q.vqe(q.h2_hamiltonian_sto3g(), **a)

    def qaoa_maxcut(a):
        a = dict(a)
        n, edges, p = a.pop("n_nodes"), a.pop("edges"), a.pop("p", 1)
        return q.qaoa_maxcut(int(n), [tuple(e) for e in edges], int(p), **a)

    def grover_search(a):
        a = dict(a)
        return q.grover_search(int(a.pop("n")), a.pop("marked"), **a)

    def noisy_density(a):
        a = dict(a)
        ir, _ = _circuit_arg(a)
        a.pop("circuit", None)
        a.pop("params", None)
        return sq.noisy_density(ir, **a)

    def repetition_benchmark(a):
        from sansqrit import qec_a19
        a = dict(a)
        return qec_a19.repetition_benchmark(int(a.pop("d")), float(a.pop("p")), **a)

    def kernel_experiment(a):
        a = dict(a)
        return sq.kernel_experiment(a.pop("X"), a.pop("y"), **a)

    def h2_model(a):
        from sansqrit import chemistry_a17
        return chemistry_a17.h2_model(**a)

    return {
        "vqe_h2": (vqe_h2, "optimizer?, maxiter?, seed?, tol?, initial_point?, learning_rate?"),
        "qaoa_maxcut": (qaoa_maxcut, "n_nodes, edges [[a,b] or [a,b,w]], p?, shots?, seed?, ..."),
        "grover_search": (grover_search, "n, marked (int or list), shots?, seed?, iterations?"),
        "noisy_density": (noisy_density, "circuit (visual JSON), depolarizing?, amplitude_damping?, max_qubits?"),
        "repetition_benchmark": (repetition_benchmark, "d, p, trials?, seed?"),
        "kernel_experiment": (kernel_experiment, "X, y, test_fraction?, seed?, reg?, reps?, max_samples?, max_features?"),
        "h2_model": (h2_model, "distance?, units?"),
    }


@op("domain", needs=("quantum",))
def op_domain(args):
    table = _domain_table()
    call = _arg(args, "call", required=True)
    if call == "list":
        return {"calls": {k: v[1] for k, v in table.items()}}
    if call not in table:
        raise BridgeError(f"domain call '{call}' is not on the allow-list", code="BRIDGE-ARG", details={"calls": sorted(table)})
    value = table[call][0](_arg(args, "args", {}, dict))
    out = {"call": call, "result": value, "result_type": _cls(value)}
    circ = getattr(value, "circuit", None)
    if circ is not None and type(circ).__name__ == "CircuitIR":
        visual, conv, err = _visual_or_error(circ)
        out["circuit"] = visual
        if err:
            out["circuit_error"] = err
    return out


# ════════════════════════════════════════════════════════════════════════════
# main loop
# ════════════════════════════════════════════════════════════════════════════
def handle(msg):
    rid = msg.get("id")
    name = msg.get("op")
    args = msg.get("args")
    t0 = time.perf_counter()
    ctx = _Request(rid)
    _Ctx.current = ctx
    result, err, caught = None, None, []
    try:
        if name not in OPS:
            raise BridgeError(f"unknown op '{name}'", code="BRIDGE-OP", hint="Call 'hello' for the capability list.")
        if args is None:
            args = {}
        if not isinstance(args, dict):
            raise BridgeError("'args' must be an object", code="BRIDGE-ARG")
        if name in ("exec", "run_sq"):
            result = OPS[name](args)
        else:
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                result = OPS[name](args)
    except BaseException as exc:
        err = error_info(exc)
    finally:
        try:
            ctx.flush()
        except Exception:
            pass
        _Ctx.current = None
    elapsed = round((time.perf_counter() - t0) * 1000, 3)
    if err is not None:
        _send({"id": rid, "ok": False, "error": Encoder().enc(err), "elapsed_ms": elapsed})
        return
    try:
        enc = Encoder(array_cap=int(args.get("array_cap", ARRAY_CAP)) if isinstance(args.get("array_cap"), int) else ARRAY_CAP)
        payload = enc.enc(result)
        if not isinstance(payload, dict):
            payload = {"value": payload}
        payload["elapsed_ms"] = elapsed
        if caught:
            payload["warnings"] = [{"category": w.category.__name__, "message": str(w.message)} for w in caught][:50]
        if name not in ("exec", "run_sq"):
            for stream in ("stdout", "stderr"):
                text = ctx.text(stream)
                if text and stream not in payload:
                    payload[stream] = text
        reply = {"id": rid, "ok": True, "result": payload, "elapsed_ms": elapsed}
        if enc.notes:
            reply["encoding_notes"] = sorted(enc.notes)
        _send(reply)
    except BaseException as exc:
        _send({"id": rid, "ok": False, "elapsed_ms": elapsed,
               "error": {"type": "EncodingError", "code": "BRIDGE-ENCODE", "message": f"the result could not be encoded as JSON: {type(exc).__name__}: {exc}"}})


def main():
    _setup_io()
    _send({"event": "ready", "pid": os.getpid(), "protocol": PROTOCOL, "kernel": KERNEL_VERSION})
    while True:
        raw = _STDIN.readline()
        if not raw:
            break
        raw = raw.strip()
        if not raw:
            continue
        try:
            msg = json.loads(raw.decode("utf-8"))
            if not isinstance(msg, dict):
                raise ValueError("a request must be a JSON object")
        except Exception as exc:
            _send({"id": None, "ok": False, "error": {"type": "ProtocolError", "code": "BRIDGE-PROTOCOL", "message": f"bad request line: {exc}"}})
            continue
        if msg.get("op") == "shutdown":
            _send({"id": msg.get("id"), "ok": True, "result": {"shutdown": True, "elapsed_ms": 0.0}, "elapsed_ms": 0.0})
            break
        handle(msg)


if __name__ == "__main__":
    main()
