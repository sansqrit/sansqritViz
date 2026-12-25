/**
 * src/core/gpu_plan.js — deciding whether a circuit can run on the GPU, and what that costs.
 *
 * The WebGPU path itself lives in `public/app/webgpu.js`, because it needs a
 * browser. Everything that can be decided without a GPU lives here, so it can be
 * tested in Node and reasoned about without one: which backend a run should use,
 * why, how many bytes cross the bus, and which gates the shader cannot take.
 *
 * The rules are deliberately conservative. A single-precision GPU state is not
 * the same answer as a double-precision CPU state, so a plan that chooses the
 * GPU always carries the precision it will deliver, and the caller is expected to
 * show it. A device that cannot hold the state does not get a smaller state: it
 * gets a plan that says "run this on the CPU", with the limit that decided it.
 *
 * Isomorphic: runs in the browser and in Node.
 */

export class GpuPlanError extends Error {
  constructor(message) { super(message); this.name = 'GpuPlanError'; }
}

/** What the shader in webgpu.js can do. Change the shader, change these. */
export const SHADER_LIMITS = {
  maxTargets: 2,          // one- and two-target gates, any number of controls
  workgroupSize: 256,
  bytesPerAmplitude: 8,   // two 32-bit floats
  uniformBytes: 32 + 128, // the Gate struct: five words of header, then up to an 8×vec4 matrix
  precision: 'single (float32): expect agreement with the CPU to about 1e-6, not to the last bit',
};

/** A WebGPU adapter's limits, as `adapter.limits` reports them (only what matters here). */
export function deviceLimits(adapter) {
  const l = (adapter && adapter.limits) || {};
  return {
    maxStorageBufferBindingSize: l.maxStorageBufferBindingSize ?? 0,
    maxBufferSize: l.maxBufferSize ?? l.maxStorageBufferBindingSize ?? 0,
    maxComputeWorkgroupsPerDimension: l.maxComputeWorkgroupsPerDimension ?? 65535,
  };
}

/** The largest register a device can hold, given its buffer limit. */
export function maxQubitsFor(limits) {
  const cap = Math.min(limits.maxStorageBufferBindingSize || 0, limits.maxBufferSize || Infinity);
  if (!cap) return 0;
  let n = 0;
  while (2 ** (n + 1) * SHADER_LIMITS.bytesPerAmplitude <= cap) n++;
  return n;
}

/**
 * Decide how to run a circuit, and say why.
 *
 * @param {{qubits: number, ops: object[], limits?: object, available?: boolean, resolve?: (op) => {targets: number[]}}} cfg
 * @returns {{backend: 'gpu'|'cpu', why: string, bytes: number, dispatches: number, uploadBytes: number, readbackBytes: number, maxQubits: number, precision: string, blocked: object[]}}
 */
export function planGpuRun(cfg) {
  const { qubits, ops = [] } = cfg;
  if (!Number.isInteger(qubits) || qubits < 1) throw new GpuPlanError(`planGpuRun needs a qubit count of at least 1, got ${qubits}`);
  const limits = cfg.limits || { maxStorageBufferBindingSize: 0, maxBufferSize: 0 };
  const available = cfg.available !== false && !!(limits.maxStorageBufferBindingSize || limits.maxBufferSize);
  const bytes = 2 ** qubits * SHADER_LIMITS.bytesPerAmplitude;
  const maxQubits = maxQubitsFor(limits);
  const resolve = cfg.resolve || ((op) => ({ targets: op.qubits || [] }));

  // gates the shader cannot take, named rather than silently dropped
  const blocked = [];
  let dispatches = 0;
  ops.forEach((op, i) => {
    const targets = (resolve(op).targets || []).length;
    if (targets > SHADER_LIMITS.maxTargets) blocked.push({ at: i, gate: op.gate, targets, why: `the shader takes at most ${SHADER_LIMITS.maxTargets} target qubits` });
    else dispatches += Math.ceil((2 ** qubits >> targets) / SHADER_LIMITS.workgroupSize);
  });

  const workgroupCap = limits.maxComputeWorkgroupsPerDimension ?? 65535;
  const widest = ops.length ? Math.max(...ops.map((op) => Math.ceil((2 ** qubits >> Math.min(SHADER_LIMITS.maxTargets, (resolve(op).targets || []).length)) / SHADER_LIMITS.workgroupSize))) : 0;

  let backend = 'gpu', why = `the state is ${(bytes / 1024 / 1024).toFixed(2)} MiB, which fits in this device's ${(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize) / 1024 / 1024).toFixed(0)} MiB buffer limit`;
  if (!available) { backend = 'cpu'; why = 'this machine has no WebGPU adapter, so the run stays on the CPU'; }
  else if (blocked.length) { backend = 'cpu'; why = `${blocked.length} operation(s) need more than ${SHADER_LIMITS.maxTargets} target qubits (${blocked.map((b) => b.gate).join(', ')}); decompose them first (transpile) or run on the CPU`; }
  else if (bytes > Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize)) {
    backend = 'cpu';
    why = `a ${qubits}-qubit state needs ${(bytes / 1024 / 1024).toFixed(1)} MiB and this device allows ${(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize) / 1024 / 1024).toFixed(0)} MiB, so at most ${maxQubits} qubits: the run falls back to the CPU rather than truncating the state`;
  } else if (widest > workgroupCap) {
    backend = 'cpu';
    why = `one dispatch would need ${widest} workgroups and this device allows ${workgroupCap}`;
  }

  return {
    backend, why, bytes, dispatches, maxQubits, blocked,
    uploadBytes: SHADER_LIMITS.bytesPerAmplitude + ops.length * SHADER_LIMITS.uniformBytes,  // |0…0⟩ plus one uniform block per gate
    readbackBytes: bytes,
    precision: backend === 'gpu' ? SHADER_LIMITS.precision : 'double (float64), as on the CPU',
    reading: backend === 'gpu'
      ? `GPU: ${ops.length} gate(s) in ${dispatches} dispatch(es), ${(bytes / 1024).toFixed(0)} KiB of state read back, ${SHADER_LIMITS.precision}.`
      : `CPU: ${why}.`,
  };
}

/** Was a GPU/CPU comparison close enough for single precision, and if not, by how much? */
export function parityVerdict(maxError, opts = {}) {
  const tolerance = opts.tolerance ?? 1e-5;
  return {
    maxError, tolerance,
    agree: maxError <= tolerance,
    reading: maxError <= tolerance
      ? `The GPU state matches the CPU state to ${maxError.toExponential(1)}, within the ${tolerance.toExponential(0)} expected of single precision.`
      : `The GPU state differs from the CPU state by ${maxError.toExponential(2)}, more than the ${tolerance.toExponential(0)} single precision explains: treat the GPU result as wrong, not as rounding.`,
  };
}
