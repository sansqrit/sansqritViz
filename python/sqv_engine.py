"""Python client for the Sansqrit Visual Rust engine (standard library only).

    import sqv_engine as sqv
    sqv.run("statevector", circuit=sqv.bell())
    sqv.compile(circuit, target="ibm")

The engine must have been built with ``node scripts/build_engine.mjs``; there is
no pure-Python fallback.
"""
import json
import os
import subprocess
from pathlib import Path

__version__ = "4.0.0"
__all__ = ["EngineError", "engine_path", "run", "operations", "bell", "compile"]


class EngineError(RuntimeError):
    """The engine refused a request; the message says why."""


def engine_path() -> Path:
    override = os.environ.get("SQV_ENGINE")
    if override:
        return Path(override)
    name = "sqv-engine.exe" if os.name == "nt" else "sqv-engine"
    return Path(__file__).resolve().parent.parent / "rust" / "bin" / name


def _call(args, payload=None, timeout=120):
    exe = engine_path()
    if not exe.is_file():
        raise EngineError(f"engine not built: {exe} (run: node scripts/build_engine.mjs)")
    done = subprocess.run([str(exe), *args], input=payload, capture_output=True,
                          text=True, encoding="utf-8", timeout=timeout)
    if done.returncode != 0:
        raise EngineError(done.stderr.strip() or f"engine exited with {done.returncode}")
    return json.loads(done.stdout)


def run(operation: str, /, *, timeout: float = 120, **arguments) -> dict:
    """Run one operation; keyword arguments are its JSON arguments."""
    return _call(["run", operation], json.dumps(arguments, allow_nan=False), timeout)


def operations() -> list:
    """Every operation with its group, summary and an example."""
    return _call(["list"])


def bell() -> dict:
    return {"qubits": 2, "ops": [{"gate": "h", "qubits": [0]}, {"gate": "cx", "qubits": [0, 1]}]}


def compile(circuit: dict, target: str = "ibm", values: dict | None = None) -> dict:
    """Translate a circuit to a target basis; ``values`` binds symbolic parameters first."""
    if values is not None:
        circuit = run("bind_parameters", circuit=circuit, values=[values])["bound"][0]
    return run("translate", circuit=circuit, basis=target)
