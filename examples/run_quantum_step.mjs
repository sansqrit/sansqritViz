/**
 * run_quantum_step() in a workflow: check, run, clean, then either use the result or fall back.
 *
 *   node examples/run_quantum_step.mjs              on the emulator: no account, nothing leaves this computer
 *   node examples/run_quantum_step.mjs --hardware   on IBM Quantum: needs IBM_CLOUD_API_KEY and
 *                                                   IBM_QUANTUM_SERVICE_CRN, and IBM charges for the time
 */
import { run_quantum_step } from '../src/server/quantum_step.js';

const hardware = process.argv.includes('--hardware');
const bell = 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc[0] = measure q[0];\nc[1] = measure q[1];';

const result = await run_quantum_step({
  target: hardware ? 'hardware' : 'emulator',
  program_id: 'sampler',
  qasm: bell,
  shots: 1024,
  workflow_id: 'usage-snippet',
  max_shots: 4096,
  min_top_prob: 0.3,
});

/** What to do when the quantum answer cannot be trusted: here, the textbook distribution. */
const classicalFallback = () => ({ '00': 0.5, 11: 0.5 });

if (result.should_fallback) {
  console.log(`Fallback (${result.status}): ${result.fallback_reason}`);
  console.log(classicalFallback());
} else {
  console.log(`${result.emulated ? 'EMULATED' : `IBM ${result.backend}, job ${result.job_id}`}:`, result.probabilities);
}
