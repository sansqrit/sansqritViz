/**
 * src/server/quantum_step.js — one quantum step of a workflow, on IBM hardware or on the emulator.
 *
 * run_quantum_step(payload) does, in this order:
 *   pre-flight  → refuse before any network call
 *   submit      → or resume the job already sent for the same work
 *   poll        → with exponential backoff, up to a time limit
 *   clean       → src/core/quantum_result.js, always; there is no path around it
 *   answer      → one shape, with should_fallback saying whether the next step should trust it
 *
 * The emulator takes the same payload, is checked by the same pre-flight, answers in IBM's own raw
 * shape and goes through the same cleaner. Every emulated answer says `emulated: true` and
 * `source: "emulator"` in the payload itself. It is not a model of any particular machine.
 *
 * Honesty: nothing here has been run against IBM hardware from this project. The requests follow
 * IBM's REST documentation and are tested against a recorded transport (tests/quantum_step.js).
 */
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Circuit } from '../core/circuit.js';
import { DEVICES, getDevice } from '../core/devices.js';
import { PRESETS } from '../core/noise.js';
import { run as runStatevector } from '../core/statevector.js';
import { canSimulate, run as runStabilizer } from '../core/sim_stabilizer.js';
import { runTrajectories } from '../core/sim_trajectory.js';
import { validate_preflight, circuitsOf, normalizeObservables } from '../core/quantum_preflight.js';
import { clean_quantum_result, CLEAN_DEFAULTS } from '../core/quantum_result.js';
import { createIbm, compileForBackend, fileStore, IbmError } from './ibm.js';

export { validate_preflight, clean_quantum_result };

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EMU_IDEAL_LIMIT = 22, EMU_NOISY_LIMIT = 20;

/** Machines the emulator can take a circuit through: its gates and wiring, not its calibration. */
export const EMULATOR_DEVICES = Object.freeze(['none', 'line-5', 'ring-12', 'grid-9', 'heavy-hex-23', 'heavy-hex-65', 'heavy-hex-127'].filter((id) => id === 'none' || DEVICES.some((d) => d.id === id)));
export const EMULATOR_NOISE = Object.freeze(['ideal', ...Object.keys(PRESETS).filter((k) => k !== 'ideal'), 'custom']);

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function defaultService() {
  return createIbm({ env: process.env, store: fileStore(path.join(ROOT, 'data', 'ibm_jobs.json')) });
}

/** What the caller asked the cleaner to do: a `cleaning` object, or the same names at the top. */
function cleaningOptions(payload) {
  const out = {};
  for (const key of Object.keys(CLEAN_DEFAULTS)) {
    const v = payload.cleaning?.[key] ?? (key === 'shots' ? undefined : payload[key]);
    if (v !== undefined && v !== null && v !== '') out[key] = v;
  }
  return out;
}

function mitigationRequested(options) {
  const used = [];
  if (Number(options?.resilience_level) > 0) used.push(`resilience_level ${options.resilience_level}`);
  if (options?.dynamical_decoupling?.enable) used.push('dynamical decoupling');
  if (options?.twirling?.enable_gates || options?.twirling?.enable_measure) used.push('twirling');
  return used.length ? used.join(', ') : false;
}

/** The answer when there are no results to give: the same shape, with the gate shut. */
function refused(status, reason, extra = {}) {
  return {
    status, ok: false, should_fallback: status !== 'dry_run', fallback_reason: status === 'dry_run' ? null : reason,
    counts: {}, probabilities: {}, values: [], std_errs: [], pubs: [], job_id: null,
    quality: {
      total_shots: 0, unique_bitstrings: 0, dropped_shots: 0, truncated: false, confidence_passed: false,
      warnings: reason ? [reason] : [], backend_version: null, calibration_timestamp: null, error_mitigation_applied: false,
    },
    ...extra,
  };
}

// ── the emulator ─────────────────────────────────────────────────────────────────────────────────

function noiseModel(payload) {
  const name = payload.noise || 'ideal';
  if (typeof name === 'object') return name;
  if (name === 'ideal') return null;
  if (name === 'custom') {
    const p1 = Number(payload.p1) || 0, p2 = Number(payload.p2) || 0, ro = Number(payload.readout_error) || 0;
    if (![p1, p2, ro].every((v) => v >= 0 && v <= 1)) throw new IbmError('qasm', 'Custom noise probabilities must be between 0 and 1.');
    if (!p1 && !p2 && !ro) return null;
    return {
      name: 'custom', ...(p1 ? { oneQubit: [{ channel: 'depolarizing', p: p1 }] } : {}),
      ...(p2 ? { twoQubit: [{ channel: 'depolarizing2', p: p2 }] } : {}), ...(ro ? { readout: { p01: ro, p10: ro } } : {}),
    };
  }
  if (!PRESETS[name]) throw new IbmError('qasm', `Unknown noise "${name}". Choose one of ${EMULATOR_NOISE.join(', ')}.`);
  return name;
}

function throughDevice(circuit, deviceId, seed) {
  if (!deviceId || deviceId === 'none') return circuit;
  const device = getDevice(deviceId);
  return compileForBackend(circuit, { backend_name: `emulated_${deviceId}`, basis_gates: device.basis.gates, coupling_map: device.edges, n_qubits: device.qubits }, { seed }).circuit;
}

/** Drop idle wires, so a circuit on a 127-qubit map costs only the qubits it really uses. */
function compact(json) {
  const used = new Set();
  const ops = json.ops.filter((op) => op.gate !== 'barrier');
  for (const op of ops) for (const q of [...(op.qubits || []), ...(op.controls || [])]) used.add(q);
  const map = new Map([...used].sort((a, b) => a - b).map((q, i) => [q, i]));
  return {
    ...json, qubits: Math.max(1, map.size),
    ops: ops.map((op) => ({ ...op, qubits: (op.qubits || []).map((q) => map.get(q)), ...(op.controls ? { controls: op.controls.map((q) => map.get(q)) } : {}) })),
  };
}

function sample(circuit, { shots, noise, seed }) {
  const c = compact(Circuit.from(circuit).toJSON());
  if (!noise) {
    if (canSimulate(c).ok) return runStabilizer(c, { shots, seed }).counts;
    if (c.qubits > EMU_IDEAL_LIMIT) throw new IbmError('qasm', `The emulator simulates up to ${EMU_IDEAL_LIMIT} qubits for circuits that are not Clifford; this one uses ${c.qubits}.`);
    return runStatevector(c, { shots, seed }).counts;
  }
  if (c.qubits > EMU_NOISY_LIMIT) throw new IbmError('qasm', `The noisy emulator simulates up to ${EMU_NOISY_LIMIT} qubits; this circuit uses ${c.qubits}. Use noise "ideal" or a smaller circuit.`);
  return runTrajectories(c, { shots, seed, noise }).counts;
}

function samplerPub(item, settings) {
  const counts = sample(throughDevice(item.circuit, settings.device, settings.seed), { ...settings, shots: item.shots });
  const bits = Math.max(1, ...Object.keys(counts).map((k) => k.length));
  const samples = [];
  for (const [key, n] of Object.entries(counts)) { const hex = `0x${BigInt(`0b${key}`).toString(16)}`; for (let i = 0; i < n; i += 1) samples.push(hex); }
  return { data: { c: { samples, num_bits: bits } }, metadata: { shots: item.shots, emulated: true } };
}

/** Each Pauli term is measured in its own rotated run; terms are not grouped. */
function estimatorPub(item, settings) {
  const json = Circuit.from(item.circuit).toJSON();
  const base = json.ops.filter((op) => op.gate !== 'measure');
  const evs = [], stds = [];
  item.observables.forEach((observable, o) => {
    let value = 0, variance = 0;
    Object.entries(observable).forEach(([pauli, coefficient], t) => {
      const active = [...pauli].map((ch, i) => [ch, pauli.length - 1 - i]).filter(([ch]) => ch !== 'I');
      if (!active.length) { value += coefficient; return; }
      const ops = [...base];
      for (const [ch, q] of active) {
        if (ch === 'Y') ops.push({ gate: 'sdg', qubits: [q] });
        if (ch === 'X' || ch === 'Y') ops.push({ gate: 'h', qubits: [q] });
      }
      active.forEach(([, q], clbit) => ops.push({ gate: 'measure', qubits: [q], clbits: [clbit] }));
      const rotated = { ...json, clbits: active.length, ops };
      const counts = sample(throughDevice(rotated, settings.device, settings.seed), { ...settings, shots: item.shots, seed: settings.seed + 101 * o + t });
      let sum = 0;
      for (const [key, n] of Object.entries(counts)) sum += ([...key].filter((b) => b === '1').length % 2 ? -n : n);
      const mean = sum / item.shots;
      value += coefficient * mean;
      variance += coefficient ** 2 * Math.max(0, 1 - mean ** 2) / item.shots;
    });
    evs.push(value);
    stds.push(Math.sqrt(variance));
  });
  return { data: { evs, stds }, metadata: { shots: item.shots, emulated: true } };
}

/**
 * Answer a job the way IBM would, from a simulator on this computer.
 * @param payload the same payload run_quantum_step takes, plus {device, noise, seed, p1, p2, readout_error}
 * @returns the raw response, in IBM's shape, marked emulated
 */
export function emulate_job(payload) {
  const programId = payload.program_id || 'sampler';
  const shots = Number(payload.shots) || 1024;
  const device = payload.device || 'none';
  if (!EMULATOR_DEVICES.includes(device)) throw new IbmError('qasm', `The emulator has no device "${device}". Choose one of ${EMULATOR_DEVICES.join(', ')}.`);
  const settings = { device, noise: noiseModel(payload), seed: Number(payload.seed ?? 1) };
  const items = circuitsOf({ ...payload, program_id: programId, shots }).map((item) => ({
    ...item, shots: Number(item.shots) || shots,
    circuit: item.params && !Array.isArray(item.params) ? item.circuit.bind(item.params) : item.circuit,
  }));
  const results = items.map((item) => (programId === 'sampler' ? samplerPub(item, settings) : estimatorPub(item, settings)));
  const noiseName = !settings.noise ? 'ideal' : typeof settings.noise === 'string' ? settings.noise : settings.noise.name || 'custom';
  return { results, metadata: { emulated: true, backend_version: 'sansqrit-emulator', device, noise: noiseName, seed: settings.seed } };
}

// ── the resumable pieces ─────────────────────────────────────────────────────────────────────────

/** The same work has the same key, so running it again finds the job instead of paying twice. */
export function jobKey(payload) {
  if (payload.idempotency_key) return payload.idempotency_key;
  return `qs-${digest([payload.program_id || 'sampler', payload.circuit?.circuit || payload.circuit || null, payload.qasm || null, payload.pubs || null, payload.observables || null, payload.params || null, payload.backend || null, Number(payload.shots) || 1024, payload.options || null, payload.workflow_id || null, payload.run_tag || null]).slice(0, 24)}`;
}

function submission(payload) {
  const programId = payload.program_id || 'sampler';
  const base = {
    program: programId, backend: payload.backend || undefined, shots: Number(payload.shots) || 1024,
    options: payload.options || undefined, seed: payload.seed, sessionId: payload.session_id || undefined,
    idempotencyKey: jobKey(payload),
    tags: [...(payload.tags || []), ...(payload.workflow_id ? [`wf-${String(payload.workflow_id).replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 60)}`] : [])],
  };
  if (Array.isArray(payload.pubs) && payload.pubs.length) return { ...base, pubs: payload.pubs };
  if (payload.qasm && payload.precompiled) return { ...base, qasm: payload.qasm, params: payload.params, observables: normalizeObservables(payload.observables) };
  const item = circuitsOf({ ...payload, program_id: programId })[0];
  const bound = item.params && !Array.isArray(item.params) ? item.circuit.bind(item.params) : item.circuit;
  return { ...base, circuit: bound.toJSON(), observables: item.observables };
}

/** Pre-flight, then send. Returns the job id. Throws IbmError when the job may not be sent. */
export async function submit_job(payload, deps = {}) {
  const service = deps.service || defaultService();
  const preflight = validate_preflight(payload, { caps: service.credentials().guard });
  if (!preflight.ok) throw new IbmError('budget', `Pre-flight refused this job: ${preflight.errors.join(' ')}`, { preflight });
  const record = await service.submit(submission(payload));
  return record.id;
}

export async function get_job_status(job_id, deps = {}) {
  const service = deps.service || defaultService();
  const s = await service.status(job_id);
  return { job_id, status: s.state, done: s.done, failed: s.failed, reason: s.reason, queue_position: s.queuePosition, backend: s.record?.backend || null };
}

/** The cleaned result of a finished job. */
export async function fetch_job_result(job_id, deps = {}, options = {}) {
  const service = deps.service || defaultService();
  const record = service.job(job_id);
  const programId = options.program_id || record?.program || 'sampler';
  const raw = await service.rawResults(job_id);
  return { job_id, backend: record?.backend || null, source: 'hardware', emulated: false, ...clean_quantum_result(raw, programId, { shots: record?.shots ?? null, ...options }) };
}

// ── the whole step ───────────────────────────────────────────────────────────────────────────────

/**
 * @param payload {program_id, circuit|qasm|pubs, observables, params, backend, shots, workflow_id,
 *   tags, mode, plan, session_id, dry_run, max_qubits, max_2q_depth, max_shots, local_check,
 *   job_id, run_tag, precompiled, options, timeout_ms, poll_ms, target: 'hardware'|'emulator',
 *   device, noise, seed, cleaning: {…}, include_raw, persist_raw}
 * @param {{service?: object, caps?: object, sleep?: Function, now?: Function, signal?: AbortSignal,
 *          onStatus?: Function, saveRaw?: Function}} [deps]
 * @returns {Promise<object>} always the same shape; check `should_fallback`
 */
export async function run_quantum_step(payload, deps = {}) {
  const programId = payload.program_id || 'sampler';
  const target = payload.target === 'emulator' ? 'emulator' : 'hardware';
  const emulated = target === 'emulator';
  const now = deps.now || (() => Date.now());
  const service = deps.service || (emulated ? null : defaultService());
  const head = { program_id: programId, source: target, emulated };

  const caps = deps.caps || service?.credentials().guard || {};
  const preflight = validate_preflight(payload, { caps });
  if (!preflight.ok) return refused('rejected', `Pre-flight refused this step: ${preflight.errors.join(' ')}`, { ...head, preflight });
  if (payload.dry_run) return refused('dry_run', null, { ...head, preflight, ok: true, note: 'Nothing was submitted.' });

  const shots = preflight.estimate.shots;
  const cleaning = cleaningOptions(payload);
  const observables = programId === 'estimator' ? circuitsOf({ ...payload, program_id: programId }).flatMap((i) => i.observables) : [];
  const finish = (raw, extra) => {
    const perPub = Array.isArray(payload.pubs) ? new Set(payload.pubs.map((p) => (Array.isArray(p) && p[2]) || shots)) : new Set([shots]);
    const cleaned = clean_quantum_result(raw, programId, {
      shots: perPub.size === 1 ? [...perPub][0] : null,
      ...(programId === 'estimator' ? { bounds: observables.map((o) => Object.values(o).reduce((a, c) => a + Math.abs(c), 0)) } : {}),
      ...extra.quality,
      ...cleaning,
    });
    delete extra.quality;
    return {
      status: cleaned.should_fallback ? 'low_confidence' : 'ok', ok: !cleaned.should_fallback,
      ...head, ...cleaned, ...(observables.length ? { observables } : {}), shots, preflight, ...extra,
    };
  };

  if (emulated) {
    let raw;
    try { raw = emulate_job(payload); } catch (e) { return refused('error', e.message, { ...head, preflight, error: { kind: e.kind || 'emulator', message: e.message } }); }
    const out = finish(raw, {
      job_id: `emulated-${digest([jobKey(payload), payload.noise, payload.device, payload.seed]).slice(0, 12)}`,
      backend: `emulator:${raw.metadata.device}`, emulator: { device: raw.metadata.device, noise: raw.metadata.noise, seed: raw.metadata.seed },
      quality: { backend_version: 'sansqrit-emulator', error_mitigation_applied: false },
    });
    out.quality.warnings.unshift('EMULATED: these numbers came from a simulator on this computer, not from IBM hardware.');
    return out;
  }

  let jobId = payload.job_id || null;
  let record = jobId ? service.job(jobId) : null;
  let resumed = Boolean(jobId);
  const sleep = deps.sleep || ((ms) => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    deps.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new IbmError('cancelled', `Stopped here. The job is still at IBM${jobId ? `, id ${jobId}` : ''}.`)); }, { once: true });
  }));
  try {
    if (!jobId) {
      record = await service.submit(submission(payload));
      jobId = record.id;
      resumed = Boolean(record.reused);
    }
    deps.onStatus?.({ job_id: jobId, status: record?.state || 'resumed', resumed });
    const started = now();
    const limit = Number(payload.timeout_ms) || 20 * 60 * 1000;
    let delay = Number(payload.poll_ms) || 2000, last = null, state;
    for (;;) {
      if (deps.signal?.aborted) throw new IbmError('cancelled', `Stopped here. The job is still at IBM, id ${jobId}.`);
      state = await service.status(jobId);
      if (state.state !== last) deps.onStatus?.({ job_id: jobId, status: state.state, queue_position: state.queuePosition });
      last = state.state;
      if (state.done) break;
      if (now() - started >= limit) {
        return refused('timeout', `Job ${jobId} is still "${state.state}" after ${Math.round((now() - started) / 1000)} s. It stays queued at IBM; run the same step again to pick it up.`, { ...head, preflight, job_id: jobId, backend: record?.backend || state.record?.backend || null, resumed, job_state: state.state });
      }
      await sleep(delay);
      delay = Math.min(60000, Math.round(delay * 1.6));
    }
    const backend = record?.backend || state.record?.backend || payload.backend || null;
    if (state.failed) {
      const status = /cancel/i.test(String(state.state)) ? 'cancelled' : 'failed';
      return refused(status, `Job ${jobId} ended as "${state.state}"${state.reason ? `: ${state.reason}` : ''}.`, { ...head, preflight, job_id: jobId, backend, resumed, error: { kind: status, message: state.reason || state.state, job_id: jobId } });
    }
    const raw = await service.rawResults(jobId);
    let calibration = null;
    // worth having, never worth failing a finished job over
    try { calibration = backend ? (await service.properties(backend))?.last_update_date ?? null : null; } catch { calibration = null; }
    let rawSaved = null;
    if (payload.persist_raw) {
      const save = deps.saveRaw || ((id, body) => {
        const file = path.join(ROOT, 'data', 'ibm_raw', `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(body));
        return file;
      });
      rawSaved = save(jobId, raw);
    }
    return finish(raw, {
      job_id: jobId, backend, resumed, ...(rawSaved ? { raw_saved_to: rawSaved } : {}),
      quality: { backend_version: record?.backendVersion ?? null, calibration_timestamp: calibration, error_mitigation_applied: mitigationRequested(payload.options) },
    });
  } catch (e) {
    if (!(e instanceof IbmError)) throw e;
    return refused(e.kind === 'cancelled' ? 'cancelled' : 'error', e.message, { ...head, preflight, job_id: jobId, resumed, error: { kind: e.kind, message: e.message, job_id: jobId } });
  }
}
