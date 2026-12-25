/** tests/gpu_plan.js - the GPU decision logic, which is testable without a GPU. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planGpuRun, maxQubitsFor, deviceLimits, parityVerdict, SHADER_LIMITS, GpuPlanError } from '../src/core/gpu_plan.js';
import { resolveOp } from '../src/core/gates.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

const BIG = { maxStorageBufferBindingSize: 2 ** 31 - 4, maxBufferSize: 2 ** 31 - 4, maxComputeWorkgroupsPerDimension: 65535 };
const SMALL = { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxBufferSize: 128 * 1024 * 1024, maxComputeWorkgroupsPerDimension: 65535 };

await check('a device limit becomes a qubit count, not a guess', () => {
  assert.equal(maxQubitsFor(SMALL), 24, '128 MiB at 8 bytes an amplitude is 2^24');
  assert.equal(maxQubitsFor(BIG), 27);
  assert.equal(maxQubitsFor({ maxStorageBufferBindingSize: 0, maxBufferSize: 0 }), 0);
  assert.deepEqual(deviceLimits(null), { maxStorageBufferBindingSize: 0, maxBufferSize: 0, maxComputeWorkgroupsPerDimension: 65535 });
  assert.equal(deviceLimits({ limits: { maxStorageBufferBindingSize: 1024 } }).maxStorageBufferBindingSize, 1024);
});

await check('a run that fits goes to the GPU, with its transfer bill stated up front', () => {
  const ops = [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'rzz', qubits: [1, 2], params: [0.3] }];
  const plan = planGpuRun({ qubits: 20, ops, limits: BIG, resolve: resolveOp });
  assert.equal(plan.backend, 'gpu');
  assert.equal(plan.bytes, 2 ** 20 * 8);
  assert.equal(plan.readbackBytes, 2 ** 20 * 8);
  assert.equal(plan.uploadBytes, SHADER_LIMITS.bytesPerAmplitude + 3 * SHADER_LIMITS.uniformBytes);
  assert.ok(plan.dispatches > 0);
  assert.match(plan.precision, /single/);
  assert.deepEqual(plan.blocked, []);
});

await check('three fallbacks, each naming the limit that caused it', () => {
  // no adapter
  const none = planGpuRun({ qubits: 8, ops: [{ gate: 'h', qubits: [0] }], limits: {}, available: false });
  assert.equal(none.backend, 'cpu');
  assert.match(none.why, /no WebGPU adapter/);
  assert.match(none.precision, /double/);

  // a state the device cannot hold: the answer is the CPU, never a smaller state
  const big = planGpuRun({ qubits: 26, ops: [{ gate: 'h', qubits: [0] }], limits: SMALL, resolve: resolveOp });
  assert.equal(big.backend, 'cpu');
  assert.match(big.why, /at most 24 qubits/);
  assert.match(big.why, /rather than truncating the state/);

  // a gate the shader cannot take, named
  const wide = planGpuRun({
    qubits: 10,
    ops: [{ gate: 'h', qubits: [0] }, { gate: 'unitary', qubits: [0, 1, 2], matrix: Array.from({ length: 128 }, (_, i) => (i % 9 === 0 ? 1 : 0)) }],
    limits: BIG, resolve: resolveOp,
  });
  assert.equal(wide.backend, 'cpu');
  assert.equal(wide.blocked.length, 1);
  assert.equal(wide.blocked[0].targets, 3);
  assert.match(wide.why, /more than 2 target qubits/);
  assert.match(wide.why, /decompose them first/);

  // and a controlled gate is fine: controls are not targets
  const controlled = planGpuRun({ qubits: 10, ops: [{ gate: 'ccx', qubits: [0, 1, 2] }], limits: BIG, resolve: resolveOp });
  assert.equal(controlled.backend, 'gpu', 'a Toffoli is one target and two controls');

  assert.throws(() => planGpuRun({ qubits: 0, ops: [] }), GpuPlanError);
});

await check('parity is judged against single precision, and a real difference is called a difference', () => {
  const ok = parityVerdict(2.6e-8);
  assert.equal(ok.agree, true);
  assert.match(ok.reading, /within the 1e-5/);
  const bad = parityVerdict(3e-3);
  assert.equal(bad.agree, false);
  assert.match(bad.reading, /treat the GPU result as wrong, not as rounding/);
});

await check('the recorded GPU run is present, honest about where it came from, and inside tolerance', () => {
  const rec = JSON.parse(readFileSync(new URL('../docs/GPU_MEASUREMENTS.json', import.meta.url), 'utf8'));
  assert.ok(rec.adapter && rec.measuredAt && rec.measuredIn, 'it says which machine and when');
  assert.match(rec.about, /not a benchmark/);
  assert.ok(Array.isArray(rec.runs) && rec.runs.length >= 3);
  for (const run of rec.runs) {
    assert.ok(run.qubits >= 2 && run.gates > 0);
    assert.ok(run.cpuMs > 0, 'the CPU reference was timed too');
    assert.ok(parityVerdict(run.maxError, { tolerance: rec.parityTolerance }).agree, `${run.qubits} qubits: the GPU matched the CPU to ${run.maxError}`);
    assert.ok(run.transfer.uploadBytes > 0 && run.transfer.readbackBytes > 0, 'and the bytes moved are recorded');
    assert.ok(run.transfer.uploadMs >= 0 && run.transfer.readbackMs >= 0);
  }
  // the honest part: not every size is a win, and the record says so
  const losses = rec.runs.filter((r) => r.gpuMs > r.cpuMs);
  assert.ok(losses.length >= 1, 'a record where the GPU always won would be the suspicious one');
  assert.ok(rec.fallbacks.length >= 3, 'and the fallback cases are recorded with the limit that caused each');
  const sizes = rec.runs.map((r) => `${r.qubits}q ${r.gpuMs}ms GPU vs ${r.cpuMs}ms CPU`).join('; ');
  console.log(`     Recorded on ${rec.adapter} (${rec.measuredAt}): ${sizes}; worst parity ${Math.max(...rec.runs.map((r) => r.maxError)).toExponential(1)}.`);
});

console.log(failed ? `${failed} GPU plan checks failed` : `all ${passed} GPU plan checks passed`);
process.exit(failed ? 1 : 0);
