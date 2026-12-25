/**
 * src/server/ibm.js — run a circuit on IBM Quantum hardware, with the user's own credentials.
 *
 * Bring your own: an IBM Cloud API key and the CRN of a Qiskit Runtime instance. The key is
 * exchanged for a short-lived IAM bearer token, which is what every request carries. Nothing here
 * happens unless the user has saved credentials, and no key is ever written to a log or a result.
 *
 * What it does, in order:
 *   1. credentials()  — from the saved settings or the environment; the key is only ever masked.
 *   2. token()        — exchange the key for a bearer token, kept until a minute before it expires.
 *   3. backends()     — the instance's backends; leastBusy() picks a real QPU with the shortest queue.
 *   4. compile()      — the circuit, taken down to the backend's own gates and wiring, as OpenQASM 3.
 *   5. submit()       — one sampler v2 job; returns the job id at once and never waits.
 *   6. status()/results() — poll when you like; results come back as plain bitstring counts.
 *
 * Endpoints and payload shapes follow IBM's own REST documentation:
 *   https://quantum.cloud.ibm.com/docs/guides/cloud-setup-rest-api   (IAM token, Service-CRN header)
 *   https://quantum.cloud.ibm.com/docs/guides/sampler-rest-api       (sampler v2 job body, results)
 *   https://quantum.cloud.ibm.com/docs/api/qiskit-runtime-rest       (backends, configuration, jobs)
 *
 * Honesty: this project cannot test against real hardware. Every path here is exercised against a
 * recorded transport in tests/ibm_cloud.js; the first real run is the user's, and the UI says so.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Circuit } from '../core/circuit.js';
import { makeTarget } from '../core/devices.js';
import { toQasm3 } from '../core/qasm.js';
import { clean_quantum_result } from '../core/quantum_result.js';
import * as T from '../core/transpiler.js';
import { withRetry, retryPolicy, retryBudget, describeAttempts } from '../retry.js';

/** The date-based version IBM's current API reference uses; settings.apiVersion or IBM_API_VERSION override it. */
export const API_VERSION = '2026-04-15';
/** Refresh the bearer token this long before it runs out. */
export const TOKEN_MARGIN_MS = 5 * 60 * 1000;
export const IAM_URL = 'https://iam.cloud.ibm.com/identity/token';
/** The regional API root. An instance lives in one region; eu-de has its own host. */
export const apiRoot = (region) => (region && region !== 'us-east' ? `https://${region}.quantum.cloud.ibm.com/api/v1` : 'https://quantum.cloud.ibm.com/api/v1');

/** Every failure here carries a kind, so a screen can say the right thing about it. */
export class IbmError extends Error {
  constructor(kind, message, extra = {}) { super(message); this.name = 'IbmError'; this.kind = kind; Object.assign(this, extra); }
}

const KINDS = ['credentials', 'network', 'provider', 'qasm', 'queue_timeout', 'budget', 'not_found', 'cancelled'];
export const ERROR_KINDS = Object.freeze(KINDS);

/** Show a key as its first and last few characters only; never the middle. */
export function maskKey(key) {
  if (!key) return null;
  const s = String(key);
  return s.length <= 10 ? '•'.repeat(s.length) : `${s.slice(0, 4)}${'•'.repeat(Math.max(4, s.length - 8))}${s.slice(-4)}`;
}

/**
 * Credentials, from the saved settings first and the environment second.
 * Environment names follow IBM's own: IQP_API_TOKEN, and IBM_CLOUD_* as a second chance.
 */
export function readCredentials({ settings = {}, env = {} } = {}) {
  const saved = settings.ibm || {};
  const apiKey = saved.apiKey || env.IQP_API_TOKEN || env.IBM_CLOUD_API_KEY || env.IBM_QUANTUM_API_KEY || null;
  const instanceCrn = saved.instanceCrn || env.IBM_QUANTUM_SERVICE_CRN || env.IBM_CLOUD_CRN || env.IBM_QUANTUM_CRN || env.IQP_INSTANCE_CRN || null;
  const region = saved.region || env.IBM_CLOUD_REGION || 'us-east';
  const source = saved.apiKey ? 'settings' : apiKey ? 'environment' : 'none';
  return {
    apiKey, instanceCrn, region, source,
    ready: Boolean(apiKey && instanceCrn),
    budget: { maxJobs: saved.maxJobs ?? 10, maxShots: saved.maxShots ?? 20000, maxSeconds: saved.maxSeconds ?? 600, ...(saved.budget || {}) },
    defaultBackend: saved.defaultBackend || null,
    apiVersion: saved.apiVersion || env.IBM_API_VERSION || API_VERSION,
    guard: { maxQubits: saved.maxQubits ?? null, max2qDepth: saved.max2qDepth ?? null, maxShots: saved.maxShots ?? 20000, plan: saved.plan || null },
  };
}

/** What a screen may show about the credentials: enough to recognise them, never enough to use them. */
export function describeCredentials(c) {
  return { ready: c.ready, source: c.source, region: c.region, apiKey: maskKey(c.apiKey), instanceCrn: c.instanceCrn ? `${String(c.instanceCrn).slice(0, 28)}…` : null, budget: c.budget, defaultBackend: c.defaultBackend, guard: c.guard, apiVersion: c.apiVersion };
}

/** A store for job records and idempotency keys. The file form is used by the server. */
export function fileStore(file) {
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { jobs: {}, keys: {} }; } };
  return {
    read: load,
    write(next) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(next, null, 2)); },
  };
}
export function memoryStore(initial = { jobs: {}, keys: {} }) {
  let state = JSON.parse(JSON.stringify(initial));
  return { read: () => JSON.parse(JSON.stringify(state)), write: (next) => { state = JSON.parse(JSON.stringify(next)); } };
}

/**
 * Take a circuit down to what the backend can actually run, and write it as OpenQASM 3.
 * @param circuit a circuit in this project's own form
 * @param configuration the backend's `configuration` response: basis_gates, coupling_map, n_qubits
 * @returns {{qasm: string, qubits: number, twoQubitGates: number, depth: number, basis: string[], dropped: string[], notes: string[]}}
 */
export function compileForBackend(circuit, configuration, opts = {}) {
  const basisGates = (configuration.basis_gates || []).map((g) => String(g).toLowerCase());
  const coupling = configuration.coupling_map || [];
  const qubits = configuration.n_qubits || configuration.num_qubits || (coupling.length ? Math.max(...coupling.flat()) + 1 : 0);
  if (!basisGates.length) throw new IbmError('provider', 'The backend did not say which gates it can run, so nothing can be compiled for it.');
  if (!qubits) throw new IbmError('provider', 'The backend did not say how many qubits it has.');

  let c = Circuit.from(circuit);
  c.validate();
  if (opts.params || (c.meta && c.meta.bindings)) c = c.bind(opts.params || c.meta.bindings);
  const unbound = c.parameters();
  if (unbound.length) throw new IbmError('qasm', `These angles have no value yet: ${unbound.join(', ')}. Give every angle a number before sending a circuit to hardware.`, { parameters: unbound });
  if (c.qubits > qubits) throw new IbmError('qasm', `The circuit uses ${c.qubits} qubits; ${configuration.backend_name} has ${qubits}.`, { needs: c.qubits, has: qubits });

  // IBM's native set may name gates this project does not implement; say which, and work without them.
  const KNOWN = new Set(['rz', 'sx', 'x', 'cx', 'cz', 'ecr', 'id', 'rx', 'ry', 'h', 's', 'sdg', 't', 'tdg', 'swap']);
  const dropped = basisGates.filter((g) => !KNOWN.has(g));
  const usable = basisGates.filter((g) => KNOWN.has(g) && g !== 'id');
  if (!usable.some((g) => ['cx', 'cz', 'ecr', 'swap'].includes(g))) throw new IbmError('provider', `None of ${configuration.backend_name}'s entangling gates (${basisGates.join(', ')}) is one this project can compile to.`);

  const target = makeTarget({ id: configuration.backend_name, name: configuration.backend_name, qubits, edges: coupling.map(([a, b]) => [a, b]), basis: usable, directed: false });
  const notes = [];
  let out = c.toJSON();
  out = T.unrollCustom(out);
  out = T.decomposeMultiControlled(out, {});
  out = T.decomposeUnitary(out, {});
  out = T.translateToBasis(out, target.basis, {});
  let finalLayout = null;
  if (coupling.length) {
    const routed = T.route(out, target, { seed: opts.seed ?? 1 });
    out = routed.circuit || routed;
    finalLayout = routed.finalLayout ? routed.finalLayout.slice(0, c.qubits) : null;
    if (routed.swaps !== undefined) notes.push(`Routing added ${routed.swaps} swap${routed.swaps === 1 ? '' : 's'} to fit ${configuration.backend_name}'s wiring.`);
  }
  out = T.translateToBasis(out, target.basis, {});

  const final = Circuit.from(out);
  const ops = final.expand().ops;
  const strays = [...new Set(ops.filter((op) => !['barrier', 'measure', 'reset', 'delay'].includes(op.gate) && !target.basis.gates.includes(op.gate)).map((op) => op.gate))];
  if (strays.length) throw new IbmError('qasm', `After compiling, these gates are still not native to ${configuration.backend_name}: ${strays.join(', ')}.`, { gates: strays });
  if (coupling.length) {
    const allowed = new Set(coupling.map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`));
    const offEdge = ops.filter((op) => (op.qubits || []).length === 2 && !['barrier', 'measure'].includes(op.gate))
      .filter((op) => !allowed.has(`${Math.min(op.qubits[0], op.qubits[1])}-${Math.max(op.qubits[0], op.qubits[1])}`));
    if (offEdge.length) throw new IbmError('qasm', `After routing, ${offEdge.length} two-qubit gate(s) still sit on qubit pairs ${configuration.backend_name} has no coupler for.`, { pairs: offEdge.slice(0, 8).map((op) => op.qubits) });
  }
  if (!ops.some((op) => op.gate === 'measure')) notes.push('The circuit has no measurement, so the sampler would return nothing: add one before you run it.');
  if (dropped.length) notes.push(`${configuration.backend_name} also has ${dropped.join(', ')}, which this project does not compile to; the circuit uses its other native gates only.`);

  return {
    qasm: toQasm3(out, { includeStdgates: true }),
    circuit: final.toJSON(),
    // where each of the circuit's own qubits ended up on the machine: observables need this
    finalLayout: finalLayout || Array.from({ length: c.qubits }, (_, i) => i),
    backendVersion: configuration.backend_version || null,
    qubits: final.qubits,
    depth: final.depth(),
    twoQubitGates: ops.filter((op) => (op.qubits || []).length === 2 && !['barrier', 'measure'].includes(op.gate)).length,
    gates: ops.length,
    basis: target.basis.gates,
    dropped, notes, backend: configuration.backend_name,
  };
}

/** Turn the sampler's hex samples into counts of bitstrings, widest register first. */
export function countsFromSamples(samples, bits) {
  const counts = {};
  for (const s of samples) {
    const value = typeof s === 'string' ? BigInt(s.startsWith('0x') ? s : `0x${s}`) : BigInt(s);
    const key = value.toString(2).padStart(bits || 1, '0');
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

/** Everything a caller needs from a finished job, in one plain shape. */
export function readResults(payload, { bits } = {}) {
  const results = payload && payload.results;
  if (!Array.isArray(results) || !results.length) throw new IbmError('provider', 'The job finished but came back with no results.');
  const out = results.map((r, i) => {
    const data = r.data || {};
    const registers = {};
    for (const [name, reg] of Object.entries(data)) {
      if (!reg || !Array.isArray(reg.samples)) continue;
      const width = bits || reg.num_bits || (reg.samples[0] ? (BigInt(reg.samples[0]).toString(2).length) : 1);
      registers[name] = { bits: width, counts: countsFromSamples(reg.samples, width), shots: reg.samples.length };
    }
    if (!Object.keys(registers).length) throw new IbmError('provider', `Result ${i} has no classical register with samples in it.`);
    const main = registers.c || registers[Object.keys(registers)[0]];
    return { index: i, registers, counts: main.counts, shots: main.shots, bits: main.bits };
  });
  return { pubs: out, counts: out[0].counts, shots: out[0].shots, metadata: payload.metadata || null };
}

/**
 * The service. Everything that talks to IBM goes through `fetch`, which tests replace.
 * @param {{settings?: object, env?: object, fetch?: Function, now?: Function, store?: object}} deps
 */
export function createIbm(deps = {}) {
  const env = deps.env || {};
  const call = deps.fetch || globalThis.fetch;
  const now = deps.now || (() => Date.now());
  const store = deps.store || memoryStore();
  const settings = () => (typeof deps.settings === 'function' ? deps.settings() : deps.settings || {});
  let cachedToken = null;
  let exchanging = null;
  const sleepFor = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  // one budget for every call this adapter makes, and the last call's attempt history for the UI
  const sharedBudget = deps.budget === null ? null : (deps.budget || retryBudget({ now }));
  let lastAttempts = null;

  const credentials = () => readCredentials({ settings: settings(), env });
  const need = () => {
    const c = credentials();
    if (!c.apiKey) throw new IbmError('credentials', 'No IBM Cloud API key is saved. Add one in Settings → IBM Quantum, or set IQP_API_TOKEN.');
    if (!c.instanceCrn) throw new IbmError('credentials', 'No instance CRN is saved. Copy it from your IBM Quantum instance and add it in Settings → IBM Quantum.');
    return c;
  };

  async function token({ force = false } = {}) {
    const c = need();
    if (!force && cachedToken && cachedToken.key === c.apiKey && cachedToken.refreshAt > now()) return cachedToken.token;
    // several calls finding the token stale at once share one exchange
    if (!exchanging) exchanging = exchange(c).finally(() => { exchanging = null; });
    return exchanging;
  }

  async function exchange(c) {
    let res;
    try {
      res = await call(IAM_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: `grant_type=${encodeURIComponent('urn:ibm:params:oauth:grant-type:apikey')}&apikey=${encodeURIComponent(c.apiKey)}`,
      });
    } catch (e) { throw new IbmError('network', `IBM Cloud could not be reached to exchange the API key: ${e.message}`); }
    const body = await readBody(res);
    if (res.status === 400 || res.status === 401) throw new IbmError('credentials', `IBM Cloud refused the API key (${res.status}). Check it in Settings → IBM Quantum. ${describeProviderError(body)}`.trim());
    if (!res.ok) throw new IbmError('provider', `IBM Cloud returned ${res.status} when exchanging the API key. ${describeProviderError(body)}`.trim());
    if (!body || !body.access_token) throw new IbmError('provider', 'IBM Cloud returned no access token.');
    const life = (Number(body.expires_in) || 3600) * 1000;
    // five minutes early, or halfway through for a token that lives less than ten
    cachedToken = { key: c.apiKey, token: body.access_token, refreshAt: now() + life - Math.min(TOKEN_MARGIN_MS, life / 2) };
    return cachedToken.token;
  }

  async function api(route, { method = 'GET', body, query, idempotencyKey, renewed = false } = {}) {
    const c = need();
    const bearer = await token();
    const qs = query ? `?${new URLSearchParams(query)}` : '';
    const url = `${apiRoot(c.region)}${route}${qs}`;
    /** No error message may carry the key or the token, whatever the provider echoes back. */
    const clean = (text) => String(text).split(bearer).join('[token]').split(c.apiKey).join('[key]');

    // A queue that is busy, or a gateway having a moment, is worth asking again; a refused key is
    // not. src/retry.js holds the rules, and the budget is shared by every call this adapter makes,
    // so a bad hour cannot multiply the load on the provider.
    const attempt = async () => {
      let res;
      try {
        res = await call(url, {
          method,
          headers: {
            Accept: 'application/json', 'Content-Type': 'application/json',
            Authorization: `Bearer ${bearer}`, 'Service-CRN': c.instanceCrn, 'IBM-API-Version': c.apiVersion,
            ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (e) { throw Object.assign(new Error(e.message), { network: true }); }
      const retryAfter = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : undefined;
      return { ok: res.ok || ![408, 425, 429, 500, 502, 503, 504].includes(res.status), status: res.status, retryAfter, value: res };
    };

    const outcome = await withRetry(attempt, {
      policy: retryPolicy(deps.retry || {}),
      budget: sharedBudget,
      method, idempotencyKey,
      sleep: deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
      random: deps.random || Math.random,
      now,
      onAttempt: deps.onRetry || null,
    });
    lastAttempts = outcome;
    if (!outcome.ok) {
      const detail = describeAttempts(outcome);
      if (outcome.error) throw new IbmError('network', clean(`IBM Quantum could not be reached (${method} ${route}): ${outcome.error.message}. ${detail}`));
      throw new IbmError('provider', `IBM Quantum returned ${outcome.status} for ${method} ${route}. ${detail}`, { status: outcome.status });
    }
    const res = outcome.value;
    // a token can be revoked or expire early: fetch a fresh one and ask exactly once more
    if (res.status === 401 && !renewed) {
      await token({ force: true });
      return api(route, { method, body, query, idempotencyKey, renewed: true });
    }
    const payload = await readBody(res);
    if (res.status === 401 || res.status === 403) { cachedToken = null; throw new IbmError('credentials', clean(`IBM Quantum refused the request (${res.status}). The token or the instance CRN is not accepted. ${describeProviderError(payload)}`).trim(), { status: res.status }); }
    if (res.status === 404) throw new IbmError('not_found', clean(`IBM Quantum has no ${route.replace(/^\//, '')}. ${describeProviderError(payload)}`).trim(), { status: 404 });
    if (!res.ok) throw new IbmError('provider', clean(`IBM Quantum returned ${res.status} for ${method} ${route}. ${describeProviderError(payload)}`).trim(), { status: res.status });
    return payload;
  }

  /** Every backend the instance can see, with its queue length. */
  async function backends({ includeSimulators = false } = {}) {
    const payload = await api('/backends', { query: { fields: 'wait_time_seconds' } });
    const devices = payload.devices || payload.backends || [];
    return devices
      .map((d) => ({
        name: d.name, qubits: d.qubits ?? d.n_qubits ?? null, simulator: Boolean(d.is_simulator),
        status: (d.status && d.status.name) || 'unknown', reason: (d.status && d.status.reason) || null,
        queue: d.queue_length ?? null, waitSeconds: d.wait_time_seconds ?? null,
        processor: d.processor_type ? [d.processor_type.family, d.processor_type.revision, d.processor_type.segment].filter(Boolean).join(' ') : null,
        clops: d.clops && typeof d.clops === 'object' ? d.clops.value ?? null : d.clops ?? null,
      }))
      .filter((d) => includeSimulators || !d.simulator);
  }

  const configuration = (name) => api(`/backends/${encodeURIComponent(name)}/configuration`);
  const properties = (name) => api(`/backends/${encodeURIComponent(name)}/properties`);
  const backendStatus = (name) => api(`/backends/${encodeURIComponent(name)}/status`);

  /** The operational real QPU with the shortest queue that is big enough. */
  async function leastBusy({ minQubits = 1 } = {}) {
    const all = await backends();
    const usable = all.filter((b) => b.status === 'online' || b.status === 'active').filter((b) => (b.qubits || 0) >= minQubits);
    if (!usable.length) {
      const why = all.length ? `None of ${all.length} backend(s) is online with at least ${minQubits} qubits: ${all.map((b) => `${b.name} (${b.status}, ${b.qubits} qubits)`).join('; ')}.` : 'This instance can see no backends at all.';
      throw new IbmError('provider', why, { backends: all });
    }
    usable.sort((a, b) => (a.queue ?? 1e9) - (b.queue ?? 1e9) || (a.waitSeconds ?? 1e9) - (b.waitSeconds ?? 1e9) || b.qubits - a.qubits);
    return { chosen: usable[0], considered: usable, note: `Chosen because its queue is the shortest of the ${usable.length} backend(s) big enough for this circuit.` };
  }

  /** Compile a circuit for a named backend (or for the least busy one). */
  async function compile({ circuit, backend, params, seed } = {}) {
    if (!circuit) throw new IbmError('qasm', 'There is no circuit to compile.');
    const name = backend || (await leastBusy({ minQubits: Circuit.from(circuit).qubits })).chosen.name;
    const config = await configuration(name);
    return { ...compileForBackend(circuit, config, { params, seed }), backend: name };
  }

  /** Keep what we know about a job, so a page can list jobs without asking IBM again. */
  function remember(job) {
    const state = store.read();
    state.jobs[job.id] = { ...(state.jobs[job.id] || {}), ...job };
    if (job.idempotencyKey) state.keys[job.idempotencyKey] = job.id;
    store.write(state);
    return state.jobs[job.id];
  }
  const jobs = () => Object.values(store.read().jobs).sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
  const job = (id) => store.read().jobs[id] || null;

  /** What this job would spend, against the caps the user set. Shots and jobs, not money. */
  function checkBudget({ shots, backendName }) {
    const c = credentials();
    const spent = jobs().filter((j) => j.state !== 'Cancelled');
    const used = spent.reduce((n, j) => n + (j.shots || 0), 0);
    const quote = { shots, jobsSoFar: spent.length, shotsSoFar: used, caps: c.budget, backend: backendName };
    if (shots > c.budget.maxShots) throw new IbmError('budget', `This job asks for ${shots} shots; your cap is ${c.budget.maxShots} per job. Raise it in Settings → IBM Quantum if you mean to.`, quote);
    if (spent.length >= c.budget.maxJobs) throw new IbmError('budget', `You have already sent ${spent.length} job(s) and your cap is ${c.budget.maxJobs}. Raise it in Settings → IBM Quantum, or clear the job list.`, quote);
    return quote;
  }

  /**
   * Send one sampler v2 job. Returns as soon as IBM gives the job an id: nothing here waits.
   * The same idempotencyKey never sends twice, so a retry cannot cost a second run.
   */
  const dead = (state) => /^(failed|error|cancel)/i.test(String(state || ''));
  const statusText = (state) => (state && typeof state === 'object' ? state.status : state);

  /** A note written before a job is sent, so a crash in between is noticed and not paid for twice. */
  function checkpoint(key, value) {
    const state = store.read();
    state.pending = state.pending || {};
    if (value === null) delete state.pending[key]; else state.pending[key] = value;
    store.write(state);
  }

  /** Ask IBM whether it already has a job carrying this tag. Throws when it cannot say. */
  async function findByTag(tag) {
    const payload = await api('/jobs', { query: { tags: tag, limit: '5' } });
    const list = Array.isArray(payload?.jobs) ? payload.jobs : Array.isArray(payload) ? payload : null;
    if (!list) throw new IbmError('provider', 'IBM Quantum did not answer the job list in a shape this app can read.');
    return list.find((j) => (j.tags || []).includes(tag)) || null;
  }

  /**
   * Send the job itself. A 429 was not accepted, so it is simply tried again. A 5xx or a dropped
   * connection may or may not have been accepted, so IBM is asked by tag before anything is resent.
   */
  async function sendOnce(body, tag) {
    const attempts = deps.submitAttempts ?? 4;
    for (let n = 1; ; n += 1) {
      try { return await api('/jobs', { method: 'POST', body }); } catch (e) {
        const rejected = e.status === 429;
        const unclear = e.kind === 'network' || e.status >= 500;
        if (n >= attempts || !(rejected || (unclear && tag))) throw e;
        if (unclear) {
          let found;
          try { found = await findByTag(tag); } catch (lookup) { throw new IbmError('provider', `${e.message} It could not be checked whether IBM accepted the job (${lookup.message}), so it was not sent again. Look for the tag ${tag} on the IBM Quantum dashboard.`, { tag }); }
          if (found) return found;
        }
        await sleepFor(Math.min(30000, 1000 * 2 ** (n - 1)));
      }
    }
  }

  /**
   * Send one sampler or estimator job. Returns as soon as IBM gives the job an id: nothing here waits.
   * The same idempotencyKey never sends twice unless the earlier job failed or was cancelled.
   */
  async function submit({ program = 'sampler', circuit, qasm, pubs, observables, backend, shots = 1024, params, idempotencyKey, options, seed, tags = [], sessionId } = {}) {
    if (!['sampler', 'estimator'].includes(program)) throw new IbmError('qasm', `Unknown program "${program}": use sampler or estimator.`);
    if (!Number.isInteger(shots) || shots < 1 || shots > 100000) throw new IbmError('qasm', 'Shots must be a whole number from 1 to 100000.');
    const tag = idempotencyKey ? `sqv-${createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 20)}` : null;
    if (idempotencyKey) {
      const state = store.read();
      const known = state.keys[idempotencyKey];
      if (known && !dead(statusText(job(known)?.state))) return { ...job(known), reused: true, note: 'This job was already sent with the same key, so it was not sent again.' };
      const unfinished = state.pending?.[idempotencyKey];
      if (unfinished) {
        // the last attempt never got an answer written down: ask IBM rather than guess
        let found;
        try { found = await findByTag(unfinished.tag); } catch (e) { throw new IbmError('provider', `An earlier attempt to send this job did not finish, and IBM could not be asked whether it arrived (${e.message}). Nothing was sent. Look for the tag ${unfinished.tag} on the IBM Quantum dashboard.`, { tag: unfinished.tag }); }
        checkpoint(idempotencyKey, null);
        if (found && !dead(statusText(found.state))) return { ...remember({ id: found.id, program: unfinished.program, backend: unfinished.backend, shots: unfinished.shots, state: statusText(found.state) || 'Queued', submittedAt: unfinished.at, idempotencyKey }), reused: true, note: 'An earlier attempt did reach IBM; that job is used.' };
      }
    }
    let compiled = null, name = backend, list = pubs;
    if (!list) {
      let text = qasm, obs = observables;
      if (!text) {
        const source = program === 'estimator' ? stripMeasurements(circuit) : circuit;
        compiled = await compile({ circuit: source, backend, params, seed });
        name = compiled.backend;
        text = compiled.qasm;
        // observables are written for the circuit's qubits; the machine needs them on its own
        if (program === 'estimator') obs = placeObservables(observables, compiled.finalLayout, compiled.qubits);
      }
      if (program === 'estimator') {
        if (!obs || !obs.length) throw new IbmError('qasm', 'The estimator needs at least one observable.');
        list = [[text, obs.length === 1 ? obs[0] : obs]];
      } else {
        list = [[text, !compiled && params && Object.keys(params).length ? params : null, shots]];
      }
    }
    if (!name) throw new IbmError('qasm', 'Name the backend to run on, or give a circuit so the least busy one can be chosen.');
    for (const pub of list) if (!/OPENQASM\s+3/.test(String(pub[0]))) throw new IbmError('qasm', `The ${program} needs OpenQASM 3. This text does not start with OPENQASM 3.`);
    const quote = checkBudget({ shots, backendName: name });
    const settingsFor = program === 'estimator' ? { default_shots: shots, ...(options || {}) } : options;
    const body = {
      program_id: program, backend: name,
      ...(sessionId ? { session_id: sessionId } : {}),
      ...(tag || tags.length ? { tags: [...(tag ? [tag] : []), ...tags] } : {}),
      params: { pubs: list, version: 2, ...(settingsFor ? { options: settingsFor } : {}) },
    };
    const at = new Date(now()).toISOString();
    if (idempotencyKey) checkpoint(idempotencyKey, { tag, at, backend: name, shots, program });
    let payload;
    try { payload = await sendOnce(body, tag); } catch (e) {
      // a clear refusal means nothing was created; anything else leaves the note for next time
      if (idempotencyKey && e.status >= 400 && e.status < 500) checkpoint(idempotencyKey, null);
      throw e;
    }
    const id = payload.id || payload.job_id;
    if (!id) throw new IbmError('provider', 'IBM Quantum accepted the job but returned no job id.');
    const record = remember({
      id, program, backend: name, shots, state: statusText(payload.state) || payload.status || 'Queued', submittedAt: at,
      idempotencyKey: idempotencyKey || null, qasmBytes: String(list[0][0]).length, qubits: compiled ? compiled.qubits : null,
      twoQubitGates: compiled ? compiled.twoQubitGates : null, notes: compiled ? compiled.notes : [], budget: quote,
      backendVersion: compiled ? compiled.backendVersion : null, reused: false,
    });
    if (idempotencyKey) checkpoint(idempotencyKey, null);
    return record;
  }

  /** The job's results exactly as IBM sent them; clean_quantum_result is what makes them usable. */
  const rawResults = (id) => api(`/jobs/${encodeURIComponent(id)}/results`);

  /** Where a job has got to. */
  async function status(id) {
    const payload = await api(`/jobs/${encodeURIComponent(id)}`);
    const state = payload.state && typeof payload.state === 'object' ? payload.state.status : payload.state || payload.status;
    const record = remember({ id, state, updatedAt: new Date(now()).toISOString(), ...(payload.created ? { created: payload.created } : {}) });
    const failed = /fail|error|cancel/i.test(String(state));
    const reason = failed ? (payload.state?.reason || payload.reason || payload.error_message || describeProviderError(payload) || null) : null;
    return { id, state, done: isFinal(state), failed, reason, queuePosition: payload.position ?? payload.queue_position ?? null, raw: payload, record };
  }

  /**
   * The results of a finished job. Nothing leaves here uncleaned: counts and values come from
   * clean_quantum_result, with its quality report and should_fallback alongside.
   */
  async function results(id, { bits } = {}) {
    const payload = await api(`/jobs/${encodeURIComponent(id)}/results`);
    const record = job(id);
    const program = record?.program || 'sampler';
    const cleaned = clean_quantum_result(payload, program, { shots: record?.shots ?? null, num_bits: bits });
    const verdict = { quality: cleaned.quality, should_fallback: cleaned.should_fallback, fallback_reason: cleaned.fallback_reason };
    if (program === 'estimator') {
      remember({ id, state: 'Completed', resultsAt: new Date(now()).toISOString() });
      return { id, values: cleaned.values, std_errs: cleaned.std_errs, counts: {}, shots: cleaned.quality.total_shots, pubs: cleaned.pubs, ...verdict };
    }
    // readResults also refuses, in words, an answer that has nothing to read
    const out = readResults(payload, { bits });
    const pubs = out.pubs.map((p, i) => ({ ...p, counts: cleaned.pubs[i].counts, shots: cleaned.pubs[i].received }));
    remember({ id, state: 'Completed', resultsAt: new Date(now()).toISOString(), shotsReturned: cleaned.quality.total_shots });
    return { id, pubs, counts: cleaned.counts, shots: cleaned.quality.total_shots, metadata: out.metadata, ...verdict };
  }

  /**
   * Watch a job until it finishes. The caller gets control back at once if it passes onUpdate;
   * a queue that never moves ends in a queue_timeout error rather than waiting for ever.
   */
  async function poll(id, { intervalMs = 5000, timeoutMs = 15 * 60 * 1000, onUpdate, sleep } = {}) {
    const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const started = now();
    let last = null;
    for (;;) {
      const s = await status(id);
      if (onUpdate && s.state !== last) onUpdate(s);
      last = s.state;
      if (s.done) {
        if (s.failed) throw new IbmError(/cancel/i.test(String(s.state)) ? 'cancelled' : 'provider', `The job ended as "${s.state}".`, { id, state: s.state });
        return results(id);
      }
      if (now() - started > timeoutMs) throw new IbmError('queue_timeout', `The job is still "${s.state}" after ${Math.round((now() - started) / 1000)} s. It is still queued at IBM: its id is ${id}, and you can come back to it.`, { id, state: s.state });
      await wait(intervalMs);
    }
  }

  async function cancel(id) {
    await api(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
    return remember({ id, state: 'Cancelled', cancelledAt: new Date(now()).toISOString() });
  }

  /** Is anything set up, and what can it reach? Safe to call on a page load. */
  async function health() {
    const c = credentials();
    const out = { ...describeCredentials(c), checkedAt: new Date(now()).toISOString() };
    if (!c.ready) return { ...out, reachable: false, why: 'No credentials are saved yet.' };
    try {
      const list = await backends({ includeSimulators: true });
      return { ...out, reachable: true, backends: list.length, online: list.filter((b) => b.status === 'online' || b.status === 'active').length };
    } catch (e) { return { ...out, reachable: false, why: e.message, kind: e.kind || 'provider' }; }
  }

  return {
    credentials, describe: () => describeCredentials(credentials()), token, api, backends, configuration, properties,
    backendStatus, leastBusy, compile, submit, status, results, rawResults, findByTag, poll, cancel, jobs, job, checkBudget, health,
    /** What the last call cost in attempts and waiting, and what the retry budget has left. */
    retries: () => ({
      last: lastAttempts ? { attempts: lastAttempts.attempts, retried: lastAttempts.retried, history: lastAttempts.history, summary: describeAttempts(lastAttempts) } : null,
      budget: sharedBudget ? { spent: sharedBudget.spent(), left: sharedBudget.left(), rule: sharedBudget.reason } : null,
    }),
  };
}

const FINAL = ['completed', 'failed', 'cancelled', 'canceled', 'error'];
// IBM also writes "Cancelled - Ran too long", so a final word may be followed by its reason
export const isFinal = (state) => { const s = String(state || '').toLowerCase(); return FINAL.some((f) => s === f || s.startsWith(`${f} `)); };

/** The estimator takes no measurements: the observable says what to measure. */
export function stripMeasurements(circuit) {
  if (!circuit) throw new IbmError('qasm', 'There is no circuit to compile.');
  const json = Circuit.from(circuit).toJSON();
  return { ...json, ops: json.ops.filter((op) => op.gate !== 'measure') };
}

/** Move observables written for the circuit's qubits onto the machine qubits they were routed to. */
export function placeObservables(observables, finalLayout, width) {
  return (observables || []).map((obs) => Object.fromEntries(Object.entries(obs).map(([pauli, coefficient]) => {
    const n = pauli.length;
    const placed = new Array(width).fill('I');
    for (let q = 0; q < n; q += 1) placed[width - 1 - finalLayout[q]] = pauli[n - 1 - q];
    return [placed.join(''), coefficient];
  })));
}

async function readBody(res) {
  if (!res) return null;
  if (typeof res.json === 'function') { try { return await res.json(); } catch { /* not JSON */ } }
  if (typeof res.text === 'function') { try { return { message: await res.text() }; } catch { /* nothing readable */ } }
  return null;
}
function describeProviderError(body) {
  if (!body) return '';
  const e = body.errors && body.errors[0];
  return String(e ? e.message || e.code : body.errorMessage || body.message || body.error_description || body.error || '').slice(0, 300);
}
