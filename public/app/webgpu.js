/**
 * State-vector simulation on the GPU through WebGPU. Single precision, so
 * results are approximate (~1e-6). Handles gates with one or two target qubits
 * and any number of controls.
 */
import { resolveOp } from '/core/gates.js';
import { evolve } from '/core/statevector.js';
import { rng } from '/core/linalg.js';
import { planGpuRun, deviceLimits, maxQubitsFor, parityVerdict, SHADER_LIMITS } from '/core/gpu_plan.js';

const SHADER = `
struct Gate { t0: u32, t1: u32, targets: u32, controls: u32, groups: u32, a: u32, b: u32, c: u32, m: array<vec4<f32>, 8> };
@group(0) @binding(0) var<storage, read_write> psi: array<vec2<f32>>;
@group(0) @binding(1) var<uniform> g: Gate;
fn insert0(x: u32, q: u32) -> u32 { let low = x & ((1u << q) - 1u); return ((x >> q) << (q + 1u)) | low; }
fn elem(i: u32) -> vec2<f32> { let v = g.m[i / 2u]; if (i % 2u == 0u) { return v.xy; } return v.zw; }
fn cmul(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> { return vec2<f32>(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let n = id.x;
  if (n >= g.groups) { return; }
  let d = 1u << g.targets;
  var base = insert0(n, g.t0);
  if (g.targets == 2u) { base = insert0(insert0(n, min(g.t0, g.t1)), max(g.t0, g.t1)); }
  if ((base & g.controls) != g.controls) { return; }
  var idx: array<u32, 4>;
  var v: array<vec2<f32>, 4>;
  for (var j = 0u; j < d; j++) {
    var k = base | ((j & 1u) << g.t0);
    if (g.targets == 2u) { k = k | (((j >> 1u) & 1u) << g.t1); }
    idx[j] = k;
    v[j] = psi[k];
  }
  for (var r = 0u; r < d; r++) {
    var s = vec2<f32>(0.0, 0.0);
    for (var c = 0u; c < d; c++) { s += cmul(elem(r * d + c), v[c]); }
    psi[idx[r]] = s;
  }
}`;

async function openDevice() {
  if (!navigator.gpu) throw new Error('This browser has no WebGPU support.');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter is available on this machine.');
  const device = await adapter.requestDevice();
  const info = adapter.info || {};
  return { device, adapter, limits: deviceLimits(adapter), name: [info.vendor, info.architecture].filter(Boolean).join(' ') || 'WebGPU adapter' };
}

/**
 * What this machine can do, without running anything: whether there is an
 * adapter at all, and how wide a state its buffers can hold.
 */
export async function gpuCapability() {
  if (!navigator.gpu) return { available: false, why: 'this browser has no WebGPU support', maxQubits: 0, limits: null, shader: SHADER_LIMITS };
  let adapter = null;
  try { adapter = await navigator.gpu.requestAdapter(); } catch (e) { return { available: false, why: e.message, maxQubits: 0, limits: null, shader: SHADER_LIMITS }; }
  if (!adapter) return { available: false, why: 'this machine has no WebGPU adapter', maxQubits: 0, limits: null, shader: SHADER_LIMITS };
  const limits = deviceLimits(adapter);
  const info = adapter.info || {};
  return {
    available: true,
    adapter: [info.vendor, info.architecture].filter(Boolean).join(' ') || 'WebGPU adapter',
    limits, maxQubits: maxQubitsFor(limits), shader: SHADER_LIMITS,
    why: `up to ${maxQubitsFor(limits)} qubits fit in this device's ${(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize) / 1024 / 1024).toFixed(0)} MiB buffer limit`,
  };
}

async function runOnDevice(device, circuit) {
  const n = circuit.qubits, N = 2 ** n, bytes = N * 8;
  const state = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const first = new Float32Array(2); first[0] = 1;
  device.queue.writeBuffer(state, 0, first);
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'main' } });
  const timing = { uploadMs: 0, computeMs: 0, readbackMs: 0, uploadBytes: first.byteLength, readbackBytes: bytes, dispatches: 0 };
  const tUpload = performance.now();
  const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass(), uniforms = [];
  pass.setPipeline(pipeline);
  for (const op of circuit.ops) {
    const { targets, controls, u } = resolveOp(op);
    if (targets.length > 2) throw new Error(`The GPU path handles one- and two-target gates; "${op.gate}" has ${targets.length}.`);
    const data = new ArrayBuffer(32 + 128), head = new Uint32Array(data, 0, 8), mat = new Float32Array(data, 32);
    const groups = N >> targets.length;
    head.set([targets[0], targets[1] ?? 0, targets.length, controls.reduce((m, q) => m | (1 << q), 0), groups]);
    mat.set(u);
    const uniform = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(uniform, 0, data);
    uniforms.push(uniform);
    timing.uploadBytes += data.byteLength;
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: state } }, { binding: 1, resource: { buffer: uniform } }] }));
    pass.dispatchWorkgroups(Math.ceil(groups / 256));
    timing.dispatches += Math.ceil(groups / 256);
  }
  pass.end();
  encoder.copyBufferToBuffer(state, 0, read, 0, bytes);
  timing.uploadMs = performance.now() - tUpload;
  const tCompute = performance.now();
  device.queue.submit([encoder.finish()]);
  await device.queue.onSubmittedWorkDone();
  timing.computeMs = performance.now() - tCompute;
  const tRead = performance.now();
  await read.mapAsync(GPUMapMode.READ);
  const out = new Float32Array(read.getMappedRange().slice(0));
  read.unmap();
  timing.readbackMs = performance.now() - tRead;
  for (const b of [state, read, ...uniforms]) b.destroy();
  return { out, timing };
}

export async function gpuCompare({ qubits = 16, layers = 6, seed = 1 } = {}) {
  if (!(qubits >= 2 && qubits <= 22) || !(layers >= 1 && layers <= 100)) throw new Error('Use 2–22 qubits and 1–100 layers.');
  const random = rng(seed), ops = [];
  for (let l = 0; l < layers; l++) {
    for (let q = 0; q < qubits; q++) ops.push({ gate: ['rx', 'ry', 'rz'][Math.floor(random() * 3)], qubits: [q], params: [random() * 6] });
    for (let q = l % 2; q + 1 < qubits; q += 2) ops.push(random() < 0.5 ? { gate: 'cx', qubits: [q, q + 1] } : { gate: 'rzz', qubits: [q, q + 1], params: [random() * 3] });
  }
  const circuit = { name: 'gpu test', qubits, clbits: 0, ops };
  const capability = await gpuCapability();
  const plan = planGpuRun({ qubits, ops, limits: capability.limits || {}, available: capability.available, resolve: resolveOp });
  if (plan.backend === 'cpu') {
    // the fallback is a result, not a failure: run it on the CPU and say why
    const t = performance.now();
    const cpu = evolve(circuit).state;
    return {
      adapter: capability.adapter || 'none', qubits, gates: ops.length, backend: 'cpu', plan,
      gpuMs: null, cpuMs: performance.now() - t, maxError: 0, transfer: null,
      parity: { agree: true, maxError: 0, reading: 'Nothing ran on the GPU, so there is nothing to compare.' },
      reading: `Ran on the CPU: ${plan.why}.`,
      cpuAmplitudes: cpu.length / 2,
    };
  }
  const { device, name } = await openDevice();
  try {
    let t = performance.now();
    const { out: gpu, timing } = await runOnDevice(device, circuit);
    const gpuMs = performance.now() - t;
    t = performance.now();
    const cpu = evolve(circuit).state;
    const cpuMs = performance.now() - t;
    let maxError = 0;
    for (let i = 0; i < cpu.length; i++) maxError = Math.max(maxError, Math.abs(cpu[i] - gpu[i]));
    const parity = parityVerdict(maxError);
    const transferMs = timing.uploadMs + timing.readbackMs;
    return {
      adapter: name, qubits, gates: ops.length, backend: 'gpu', plan, gpuMs, cpuMs, maxError, parity,
      transfer: { ...timing, transferMs, transferShare: gpuMs > 0 ? transferMs / gpuMs : 0 },
      reading: `${plan.reading} ${parity.reading} Of the ${gpuMs.toFixed(1)} ms on the GPU path, ${transferMs.toFixed(1)} ms (${(100 * transferMs / Math.max(gpuMs, 1e-9)).toFixed(0)}%) was moving data: ${(timing.uploadBytes / 1024).toFixed(1)} KiB up in ${timing.uploadMs.toFixed(1)} ms, ${(timing.readbackBytes / 1024).toFixed(0)} KiB back in ${timing.readbackMs.toFixed(1)} ms. The CPU took ${cpuMs.toFixed(1)} ms.`,
    };
  } finally { device.destroy(); }
}
