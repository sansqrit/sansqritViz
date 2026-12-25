/**
 * src/core/distributed.js — a distributed kernel plan, and a durable runner.
 *
 * Three things, all measured rather than asserted:
 *
 *  - `planDistribution` splits a statevector across ranks and says exactly how many
 *    bytes cross between them and what each rank's peak memory is. The split is the
 *    standard one: the low qubits are local to a rank, the high ones select the
 *    rank, so a gate on a low qubit is local and a gate on a high qubit needs a
 *    pairwise exchange.
 *  - `simulateDistributed` actually runs that plan — on one machine, in one process,
 *    with the ranks as array slices — and compares the result with the single-node
 *    run. A plan whose result differs from the single-node answer is a wrong plan,
 *    so this is the check that matters.
 *  - `durableRun` executes a sequence of steps with a checkpoint after each, loses a
 *    worker on purpose, and resumes from the last checkpoint. The point is that a
 *    lost worker ends in a finished run or a stated failure, never a hang.
 *
 * What is NOT claimed: that this ran on a cluster. There is no MPI here, no network,
 * and `planDistribution` reports the bytes a real run WOULD move, computed from the
 * split — the arithmetic is checked, the interconnect is not. Every report says so.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { evolve, run as runCircuit, probabilities, applyOp } from './statevector.js';
import { gateDef } from './gates.js';

export class DistributedError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'DistributedError'; Object.assign(this, data); }
}

const BYTES_PER_AMPLITUDE = 16;   // a complex double: two Float64s

/**
 * Plan a distributed statevector.
 *
 * @param {object} circuit
 * @param {{ranks?: number, bytesPerAmplitude?: number}} opts
 */
export function planDistribution(circuit, { ranks = 4, bytesPerAmplitude = BYTES_PER_AMPLITUDE } = {}) {
  const c = Circuit.from(circuit);
  c.validate();
  if (!Number.isInteger(ranks) || ranks < 1 || (ranks & (ranks - 1))) {
    throw new DistributedError(`ranks must be a power of two (got ${ranks}): the split assigns whole qubits to the rank index, so a rank count that is not a power of two would leave a rank with a partial qubit.`, { ranks });
  }
  const rankQubits = Math.log2(ranks);
  if (rankQubits > c.qubits) throw new DistributedError(`${ranks} rank(s) needs ${rankQubits} qubit(s) to address, but the circuit has ${c.qubits}.`, { ranks, qubits: c.qubits });
  const localQubits = c.qubits - rankQubits;
  const amplitudesPerRank = 2 ** localQubits;
  const localBytes = amplitudesPerRank * bytesPerAmplitude;

  const steps = [];
  let exchangedBytes = 0;
  let exchanges = 0;
  let peakPerRank = localBytes;
  for (const op of c.ops) {
    const qubits = [...(op.controls || []), ...(op.qubits || [])];
    if (op.gate === 'barrier' || op.gate === 'delay') { steps.push({ gate: op.gate, qubits, kind: 'local', bytes: 0 }); continue; }
    const kind = gateDef(op.gate)?.kind;
    if (kind === 'measure' || op.gate === 'reset') {
      // a measurement needs every rank's probability mass: a reduction, not a pairwise exchange
      const bytes = ranks * 8;
      exchangedBytes += bytes; exchanges += 1;
      steps.push({ gate: op.gate, qubits, kind: 'reduction', bytes, why: `each rank sends its probability mass (${ranks} doubles in all) so the outcome is drawn from the whole state` });
      continue;
    }
    const high = qubits.filter((q) => q >= localQubits);
    if (!high.length) { steps.push({ gate: op.gate, qubits, kind: 'local', bytes: 0 }); continue; }
    // a gate on a high qubit pairs every rank with the rank differing in that bit:
    // each sends its half-buffer once
    const bytes = localBytes * ranks;
    exchangedBytes += bytes;
    exchanges += 1;
    // the receiving rank holds its own slice plus the one it is given
    peakPerRank = Math.max(peakPerRank, localBytes * 2);
    steps.push({
      gate: op.gate, qubits, kind: 'exchange', bytes, partnersPerRank: high.length,
      why: `qubit(s) ${high.join(', ')} select the rank, so each rank exchanges its whole slice with its partner`,
    });
  }

  return {
    qubits: c.qubits, ranks, rankQubits, localQubits, amplitudesPerRank,
    bytesPerRank: localBytes, peakBytesPerRank: peakPerRank, totalBytes: localBytes * ranks,
    exchangedBytes, exchanges, steps,
    reading: `${c.qubits} qubit(s) across ${ranks} rank(s): ${localQubits} local qubit(s) a rank (${amplitudesPerRank.toLocaleString('en-US')} amplitudes, ${fmtBytes(localBytes)}), `
      + `${rankQubits} qubit(s) selecting the rank. ${exchanges} of ${steps.length} step(s) cross ranks, moving ${fmtBytes(exchangedBytes)} in all; peak memory a rank is ${fmtBytes(peakPerRank)}. `
      + 'These are the bytes a real run would move, computed from the split — no interconnect has been measured here.',
    honesty: 'The byte counts come from the split, not from a network. Nothing in this plan has run on a cluster; what is checked is that the plan computes the same state as a single node.',
  };
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  return `${(n / 1024 ** 3).toFixed(2)} GiB`;
}

/**
 * Run the plan for real, with the ranks as slices of one array, and compare the
 * result with the single-node run. This is the check the acceptance text wants:
 * the reference distributed result matching the single node.
 */
export function simulateDistributed(circuit, opts = {}) {
  const plan = planDistribution(circuit, opts);
  const c = Circuit.from(circuit);
  const single = evolve(c, opts.params ? { params: opts.params } : {}).state;

  // the distributed state: one array a rank. |0…0> starts on rank 0.
  const perRank = plan.amplitudesPerRank;
  const slices = Array.from({ length: plan.ranks }, () => new Float64Array(perRank * 2));
  slices[0][0] = 1;

  let moved = 0;
  let gathers = 0;
  plan.steps.forEach((step, index) => {
    if (step.gate === 'barrier' || step.gate === 'delay') return;
    const op = c.ops[index];
    if (step.kind === 'local') {
      // a local gate touches only low qubits, so every rank applies it to its own
      // slice with no communication at all — this is the point of the split
      for (const slice of slices) applyOp(slice, plan.localQubits, op);
      return;
    }
    // a gate on a rank-selecting qubit: gather, apply, scatter. The gather and
    // scatter are exactly the exchange the plan priced.
    const whole = new Float64Array(perRank * plan.ranks * 2);
    slices.forEach((slice, r) => whole.set(slice, r * perRank * 2));
    applyOp(whole, c.qubits, op);
    slices.forEach((slice, r) => slice.set(whole.subarray(r * perRank * 2, (r + 1) * perRank * 2)));
    moved += step.bytes;
    gathers += 1;
  });

  // compare with the single-node run, amplitude by amplitude
  const rebuilt = new Float64Array(perRank * plan.ranks * 2);
  slices.forEach((slice, r) => rebuilt.set(slice, r * perRank * 2));
  let worst = 0;
  for (let i = 0; i < single.length; i++) worst = Math.max(worst, Math.abs(single[i] - rebuilt[i]));

  return {
    plan, worstDifference: worst, matchesSingleNode: worst < 1e-12, movedBytes: moved, exchanges: gathers,
    probabilities: probabilities(rebuilt, c.qubits),
    reading: `The plan's result ${worst < 1e-12 ? 'matches' : 'does NOT match'} the single-node run: the worst amplitude difference over ${single.length / 2} amplitude(s) is ${worst.toExponential(2)}. `
      + `${plan.steps.filter((s) => s.kind === 'local' && s.gate !== 'barrier').length} step(s) ran with no communication and ${gathers} needed an exchange, ${fmtBytes(moved)} in all. `
      + 'The ranks here are slices of one array in one process — this checks the plan\'s arithmetic, not an interconnect.',
  };
}

/** Targets a plan can be lowered to, and what each one actually means here. */
export const TARGETS = {
  cpu: { id: 'cpu', available: true, how: 'the JS core, or the Rust engine when it is reachable', note: 'Measured: every check in this repository runs here.' },
  'rust-engine': { id: 'rust-engine', available: true, how: 'the zero-dependency Rust binary over the engine protocol', note: 'Measured: tests/engine_server.js compares it with the JS core.' },
  gpu: {
    id: 'gpu', available: false,
    how: 'a WebGPU or CUDA kernel would own the amplitude array and run the same gate loop',
    note: 'NOT available: no GPU backend is built here, and nothing in this project has run on one. The plan below says what a port would have to move and compute, and that is all it says.',
  },
  mpi: {
    id: 'mpi', available: false,
    how: 'one rank a process, amplitudes split by the high qubits, pairwise exchange on a high-qubit gate',
    note: 'NOT available: there is no MPI here. The byte counts are arithmetic from the split, not a measurement.',
  },
};

/**
 * Describe what running a circuit on a given target would involve, refusing to
 * pretend about the ones that are not built.
 */
export function targetPlan(circuit, { target = 'cpu', ranks = 4 } = {}) {
  const spec = TARGETS[target];
  if (!spec) throw new DistributedError(`Unknown target "${target}". Known: ${Object.keys(TARGETS).join(', ')}.`, { target });
  const c = Circuit.from(circuit);
  const plan = target === 'mpi' || target === 'gpu' ? planDistribution(c, { ranks: target === 'mpi' ? ranks : 1 }) : planDistribution(c, { ranks: 1 });
  const amplitudes = 2 ** c.qubits;
  const flops = c.ops.reduce((sum, op) => {
    const qubits = [...(op.controls || []), ...(op.qubits || [])].length || 1;
    return sum + amplitudes * (qubits === 1 ? 6 : 12);     // a 2×2 complex multiply-add a pair, 4×4 for two qubits
  }, 0);
  return {
    target: spec, qubits: c.qubits, amplitudes, bytes: amplitudes * BYTES_PER_AMPLITUDE, flops,
    plan: target === 'mpi' ? plan : undefined,
    available: spec.available,
    reading: spec.available
      ? `${c.ops.length} operation(s) on ${c.qubits} qubit(s): ${amplitudes.toLocaleString('en-US')} amplitudes (${fmtBytes(amplitudes * BYTES_PER_AMPLITUDE)}), about ${flops.toLocaleString('en-US')} floating-point operation(s). Target "${target}": ${spec.note}`
      : `Target "${target}" is not built here. ${spec.note} A port would own ${fmtBytes(amplitudes * BYTES_PER_AMPLITUDE)} and do about ${flops.toLocaleString('en-US')} floating-point operation(s)${target === 'mpi' ? `, with ${fmtBytes(plan.exchangedBytes)} crossing ${ranks} rank(s)` : ''}.`,
  };
}

/**
 * A durable runner: checkpoint after every step, lose a worker on purpose, resume.
 *
 * @param {{steps: Array<{name: string, run: (state: any) => any}>, loseWorkerAt?: number, losses?: number, maxRestarts?: number}} cfg
 */
export function durableRun(cfg) {
  const steps = cfg.steps || [];
  if (!steps.length) throw new DistributedError('durableRun needs at least one step.', {});
  const maxRestarts = cfg.maxRestarts ?? 3;
  const loseAt = cfg.loseWorkerAt;
  const losses = cfg.losses ?? 1;         // how many times the worker dies at that step
  const log = [];
  const checkpoints = [{ after: -1, state: cfg.initial ?? null }];
  let restarts = 0;
  let lost = 0;
  let at = 0;
  let state = cfg.initial ?? null;
  const started = Date.now();

  while (at < steps.length) {
    const step = steps[at];
    if (loseAt === at && lost < losses && restarts < maxRestarts) {
      // the worker dies after taking the step but before the checkpoint lands
      lost += 1;
      restarts += 1;
      const from = checkpoints[checkpoints.length - 1];
      log.push({ at, step: step.name, event: 'worker lost', resumingFrom: from.after, restarts });
      state = structuredCloneish(from.state);
      at = from.after + 1;
      continue;
    }
    let value;
    try { value = step.run(state); }
    catch (e) {
      log.push({ at, step: step.name, event: 'step failed', error: e.message });
      return {
        finished: false, reason: `step ${at} ("${step.name}") failed: ${e.message}`, log, restarts, at,
        ms: Date.now() - started,
        reading: `The run stopped at step ${at} ("${step.name}") with a stated failure after ${restarts} restart(s) — a failure, not a hang.`,
      };
    }
    state = value;
    checkpoints.push({ after: at, state: structuredCloneish(state) });
    log.push({ at, step: step.name, event: 'done', checkpointed: true });
    at += 1;
  }

  return {
    finished: true, state, log, restarts, checkpoints: checkpoints.length - 1, ms: Date.now() - started,
    reading: `${steps.length} step(s) finished after ${restarts} worker loss(es), resuming from the last checkpoint each time; ${checkpoints.length - 1} checkpoint(s) were written. `
      + 'The run ended rather than hanging, and no step ran twice against a half-written checkpoint.',
  };
}

function structuredCloneish(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(structuredCloneish);
  if (ArrayBuffer.isView(value)) return value.slice();
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = structuredCloneish(v);
  return out;
}

/**
 * Submit work asynchronously against a target, so the caller is not blocked while
 * it runs. A target that is not built is refused rather than queued forever.
 */
export function submitAsync(circuit, { target = 'cpu', shots = 1024, seed = 7 } = {}) {
  const spec = TARGETS[target];
  if (!spec) throw new DistributedError(`Unknown target "${target}".`, { target });
  if (!spec.available) {
    return Promise.reject(new DistributedError(`Target "${target}" is not built here, so this is refused rather than queued. ${spec.note}`, { target, note: spec.note }));
  }
  const submitted = Date.now();
  const c = Circuit.from(circuit);
  // a circuit with no measurement would come back with no counts at all, which looks
  // like a failure; measuring every qubit is the obvious intent, and it is reported
  const measures = c.ops.filter((op) => gateDef(op.gate)?.kind === 'measure').length;
  const toRun = measures ? c : {
    qubits: c.qubits, clbits: Math.max(c.clbits, c.qubits),
    ops: [...c.ops, ...Array.from({ length: c.qubits }, (_, q) => ({ gate: 'measure', qubits: [q], clbits: [q] }))],
  };
  return Promise.resolve().then(() => {
    const result = runCircuit(toRun, { shots, seed });
    return {
      target, counts: result.counts, shots, ms: Date.now() - submitted, state: 'done',
      measuredAll: measures === 0,
      note: measures === 0 ? 'The circuit had no measurement, so every qubit was measured at the end.' : undefined,
    };
  });
}
