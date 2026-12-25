# The IBM Quantum step

One call, or one canvas block, that runs a circuit on IBM Quantum hardware and hands a cleaned,
graded result to whatever comes next. It has a twin, the emulator, that takes the same settings.

**Not yet run against IBM hardware.** Every request here follows IBM's REST documentation and is
tested against a recorded transport. The first real run will be yours.

## Set up

In the app: **Settings → IBM Quantum** — paste the API key and instance CRN, choose the region,
the default machine, the plan and the caps, then **Save and check**.

Outside the app, set `IBM_CLOUD_API_KEY` and `IBM_QUANTUM_SERVICE_CRN`. Neither is ever logged, and
the bearer token is held in memory only.

## Use it

On the canvas: **IBM Quantum hardware** or **IBM Quantum emulator** (group *Run*). The `Results`
port runs when the quality gate passes; the `Fallback` port runs when it does not.
Example flow: *A quantum step with a fallback*.

In code (`examples/run_quantum_step.mjs`):

```js
import { run_quantum_step } from '../src/server/quantum_step.js';

const result = await run_quantum_step({ program_id: 'sampler', qasm, shots: 1024, workflow_id: 'order-17' });
if (result.should_fallback) useClassicalPath(result.fallback_reason);
else nextStep(result.counts, result.quality);
```

The resumable pieces are there too: `submit_job(payload)`, `get_job_status(job_id)`,
`fetch_job_result(job_id)`, `validate_preflight(payload)` and
`clean_quantum_result(raw, program_id, options)`.

In a business process, the **IBM hardware task** runs the same step, on hardware or the emulator.
A result that fails the quality gate raises the BPMN error `QUANTUM_FALLBACK`, so put an error
boundary event on the task to take the classical path. The older run block and the job results
route clean their counts the same way; the run block, which has no fallback port, stops instead.

## What happens, in order

| Stage | What it does |
|---|---|
| Pre-flight | Counts qubits, two-qubit depth (before routing) and shots against the caps; blocks session mode on the Open Plan; runs small circuits here first. No network call. A request can tighten the saved caps, never loosen them. |
| Token | API key → IAM bearer token, renewed five minutes early; one forced renewal and one retry on a 401. |
| Submit | A checkpoint is written before the job is sent. The same work has the same key, so running it again reuses the job. A 429 is retried; after a 5xx or a dropped line IBM is asked, by tag, whether the job arrived before it is sent again. |
| Poll | Exponential backoff up to a time limit. A job that outlives it stays queued at IBM and is picked up next time. |
| Clean | Unwraps, types, validates bit strings, orders bits, strips chosen bits, reconciles shots, prunes, guards NaN/Inf and out-of-range expectation values, and fills `quality`. |
| Answer | `status`, `should_fallback`, `fallback_reason`, `counts` / `probabilities` or `values` / `std_errs`, `quality`, `job_id`, `backend`, `source`, `emulated`. |

## The quality gate

`should_fallback` is true when the job was refused, failed, was cancelled or timed out, or when the
cleaned data fails any of: no shots; nothing left after pruning; more than 1 % invalid strings; more
than `max_dropped_fraction` (50 %) dropped; shot total off by more than 5 %; fewer than `min_shots`;
top outcome below `min_top_prob`; a non-finite expectation value; one outside its range by more than
its error allows; a standard error above `max_std_error`.

## Limits of the emulator

It is a simulator on this computer, not a model of any particular machine: it can route through a
machine's wiring and gate set and add an illustrative noise model. Ideal runs: Clifford circuits at
any size, others up to 22 qubits. Noisy runs: up to 20 qubits. Every answer carries
`emulated: true`, `source: "emulator"` and a warning saying so.

## Sources

- [Sampler with the REST API](https://quantum.cloud.ibm.com/docs/en/ibm-quantum-compute/sampler-rest-api)
- [Set up to use IBM Quantum Platform with REST API](https://quantum.cloud.ibm.com/docs/en/ibm-quantum-platform/cloud-setup-rest-api)
- [Qiskit Runtime REST API reference](https://quantum.cloud.ibm.com/docs/en/api/qiskit-runtime-rest)

The estimator's result shape (`data.evs`, `data.stds`) and the job-list lookup by tag could not be
confirmed from the pages read; check them on the first real run.
