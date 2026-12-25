/**
 * tests/quantum_step.js — the IBM quantum step, the cleaner, the pre-flight and the emulator.
 *
 *   node tests/quantum_step.js
 *
 * No network: IBM is a recorded transport here, with the shapes IBM's REST documentation shows.
 */
import assert from 'node:assert/strict';
import { createIbm, memoryStore, API_VERSION } from '../src/server/ibm.js';
import {
  run_quantum_step, submit_job, get_job_status, fetch_job_result, validate_preflight, clean_quantum_result, emulate_job,
} from '../src/server/quantum_step.js';
import { catalog, withFlows } from '../src/flow/catalog.js';
import { createServices } from '../src/flow/services.js';
import { run as runFlow } from '../src/flow/engine.js';

const only = process.env.SQV_ONLY ? new RegExp(process.env.SQV_ONLY) : null;
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const KEY = 'k'.repeat(44), CRN = 'crn:v1:bluemix:public:quantum-computing:us-east:a/abc:def::';
const CONFIG = { backend_name: 'ibm_fake_heron', backend_version: '1.4.2', basis_gates: ['cz', 'id', 'rz', 'sx', 'x'], n_qubits: 5, coupling_map: [[0, 1], [1, 2], [2, 3], [3, 4]] };
const bell = { qubits: 2, clbits: 2, name: 'bell', ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] };
const reply = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: (n) => headers[n.toLowerCase()] ?? null } });
const hexes = (pairs) => pairs.flatMap(([hex, n]) => Array.from({ length: n }, () => hex));

/**
 * IBM as recorded. `script` entries override a route: {match, method?, answers: [[status, body], …]};
 * the last answer repeats.
 */
function ibmLike(script = [], samples = hexes([['0x0', 500], ['0x3', 524]])) {
  const calls = [];
  let tokens = 0;
  const used = new Map();
  const fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ url, method, headers: init.headers || {}, body: init.body });
    for (const rule of script) {
      if (!rule.match.test(url) || (rule.method && rule.method !== method)) continue;
      const n = used.get(rule) || 0;
      used.set(rule, n + 1);
      const answer = rule.answers[Math.min(n, rule.answers.length - 1)];
      if (answer === 'drop') throw new Error('socket hang up');
      return reply(...answer);
    }
    if (url.includes('iam.cloud.ibm.com')) { tokens += 1; return reply(200, { access_token: `token-${tokens}`, expires_in: 3600 }); }
    if (/\/configuration$/.test(url)) return reply(200, CONFIG);
    if (/\/properties$/.test(url)) return reply(200, { last_update_date: '2026-12-24T01:00:00Z' });
    if (/\/backends(\?|$)/.test(url)) return reply(200, { devices: [{ name: 'ibm_fake_heron', status: { name: 'online' }, is_simulator: false, qubits: 5, queue_length: 1 }] });
    if (/\/jobs\/[^/?]+\/results$/.test(url)) return reply(200, { results: [{ data: { c: { samples, num_bits: 2 } }, metadata: {} }] });
    if (/\/jobs\/[^/?]+$/.test(url)) return reply(200, { state: { status: 'Completed' } });
    if (/\/jobs$/.test(url) && method === 'POST') return reply(200, { id: 'job-step-1', state: { status: 'Queued' } });
    if (/\/jobs\?/.test(url)) return reply(200, { jobs: [] });
    return reply(404, { errors: [{ message: 'nothing here' }] });
  };
  fetch.calls = calls;
  fetch.posts = () => calls.filter((c) => c.method === 'POST' && /\/jobs$/.test(c.url));
  fetch.exchanges = () => calls.filter((c) => c.url.includes('iam.cloud'));
  return fetch;
}
const service = (fetch, extra = {}) => createIbm({ settings: { ibm: { apiKey: KEY, instanceCrn: CRN, ...(extra.saved || {}) } }, env: {}, fetch, store: extra.store || memoryStore(), sleep: async () => {}, random: () => 0, now: extra.now });
const quick = { sleep: async () => {} };
const base = { circuit: bell, backend: 'ibm_fake_heron', shots: 1024 };

// ── the token ────────────────────────────────────────────────────────────────────────────────────
test('the token is renewed five minutes before it expires, not after', async () => {
  const fetch = ibmLike();
  let clock = 1_000_000;
  const s = service(fetch, { now: () => clock });
  assert.equal(await s.token(), 'token-1');
  clock += (3600 - 301) * 1000;
  assert.equal(await s.token(), 'token-1', 'still more than five minutes left');
  clock += 2 * 1000;
  assert.equal(await s.token(), 'token-2', 'under five minutes left, so a new one');
});

test('several calls finding the token stale share one exchange', async () => {
  const fetch = ibmLike();
  const s = service(fetch);
  await Promise.all([s.token(), s.token(), s.token()]);
  assert.equal(fetch.exchanges().length, 1);
});

test('a 401 gets one fresh token and one retry, and every header is sent', async () => {
  const fetch = ibmLike([{ match: /\/backends(\?|$)/, answers: [[401, {}], [200, { devices: [] }]] }]);
  const s = service(fetch);
  assert.deepEqual(await s.backends(), []);
  const calls = fetch.calls.filter((c) => /\/backends/.test(c.url));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, 'Bearer token-1');
  assert.equal(calls[1].headers.Authorization, 'Bearer token-2');
  assert.equal(calls[1].headers['Service-CRN'], CRN);
  assert.equal(calls[1].headers['IBM-API-Version'], API_VERSION);
  assert.equal(calls[1].headers['Content-Type'], 'application/json');
});

test('a second 401 is a credentials error that carries neither the key nor the token', async () => {
  const fetch = ibmLike([{ match: /\/backends(\?|$)/, answers: [[401, { errors: [{ message: `bad token-2 for ${KEY}` }] }]] }]);
  const s = service(fetch);
  await assert.rejects(() => s.backends(), (e) => e.kind === 'credentials' && !e.message.includes(KEY) && !e.message.includes('token-2'));
  assert.equal(fetch.calls.filter((c) => /\/backends/.test(c.url)).length, 2, 'exactly one retry');
});

test('the key and CRN are read from IBM_CLOUD_API_KEY and IBM_QUANTUM_SERVICE_CRN', () => {
  const s = createIbm({ settings: {}, env: { IBM_CLOUD_API_KEY: KEY, IBM_QUANTUM_SERVICE_CRN: CRN } });
  assert.equal(s.credentials().ready, true);
  assert.equal(s.credentials().source, 'environment');
});

// ── pre-flight ───────────────────────────────────────────────────────────────────────────────────
test('pre-flight refuses too many qubits, too much depth and too many shots, before any call', async () => {
  const fetch = ibmLike();
  for (const [extra, re] of [[{ max_qubits: 1 }, /2 qubits is over the cap of 1/], [{ max_2q_depth: 1, circuit: { qubits: 2, clbits: 2, ops: [...bell.ops.slice(0, 2), { gate: 'cx', qubits: [1, 0] }, ...bell.ops.slice(2)] } }, /two-qubit depth 2 is over the cap of 1/], [{ max_shots: 100 }, /1024 shots is over the cap of 100/]]) {
    const out = await run_quantum_step({ ...base, ...extra }, { service: service(fetch), ...quick });
    assert.equal(out.status, 'rejected');
    assert.equal(out.should_fallback, true);
    assert.match(out.fallback_reason, re);
  }
  assert.equal(fetch.calls.length, 0, 'nothing may leave this computer for a refused job');
});

test('the administrator\u2019s caps cannot be loosened by the request', () => {
  const out = validate_preflight({ ...base, shots: 500, max_shots: 100000 }, { caps: { maxShots: 200 } });
  assert.equal(out.ok, false);
  assert.equal(out.caps.max_shots, 200);
});

test('session mode is blocked on the Open Plan, and a saved plan wins over the request', () => {
  assert.match(validate_preflight({ ...base, mode: 'session' }).errors.join(), /not available on the Open Plan/);
  assert.match(validate_preflight({ ...base, mode: 'session', plan: 'paid' }, { caps: { plan: 'open' } }).errors.join(), /Open Plan/);
  assert.equal(validate_preflight({ ...base, mode: 'session', plan: 'paid', session_id: 's1' }).ok, true);
  assert.equal(validate_preflight(base).mode, 'job');
});

test('a dry run estimates and submits nothing', async () => {
  const fetch = ibmLike();
  const out = await run_quantum_step({ ...base, dry_run: true }, { service: service(fetch), ...quick });
  assert.equal(out.status, 'dry_run');
  assert.equal(out.should_fallback, false);
  assert.equal(out.preflight.estimate.qubits, 2);
  assert.equal(out.preflight.estimate.two_qubit_depth, 1);
  assert.equal(out.preflight.estimate.circuit_executions, 1024);
  assert.equal(fetch.calls.length, 0);
});

test('the local check runs small circuits, says when it cannot, and takes a hook', () => {
  assert.equal(validate_preflight(base).local_checks[0].status, 'passed');
  const wide = { qubits: 30, clbits: 1, ops: [...Array.from({ length: 30 }, (_, q) => ({ gate: 't', qubits: [q] })), { gate: 'h', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }] };
  const skipped = validate_preflight({ circuit: wide });
  assert.equal(skipped.local_checks[0].status, 'skipped');
  assert.match(skipped.warnings.join(), /Not checked locally/);
  const vetoed = validate_preflight({ ...base, local_check: () => ({ ok: false, reason: 'parity is wrong' }) });
  assert.equal(vetoed.ok, false);
  assert.match(vetoed.errors.join(), /parity is wrong/);
});

test('OpenQASM 3 text and pre-formatted PUBs are checked like circuits', () => {
  const qasm = 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc[0] = measure q[0];\nc[1] = measure q[1];';
  assert.equal(validate_preflight({ qasm }).estimate.qubits, 2);
  assert.equal(validate_preflight({ pubs: [[qasm, null, 100], [qasm, null, 30000]] }).ok, false);
  assert.match(validate_preflight({ qasm: 'this is not a program' }).errors.join(), /could not be read/);
});

// ── cleaning ─────────────────────────────────────────────────────────────────────────────────────
test('bit strings are trimmed, padded, checked and merged; wrappers are stripped', () => {
  const raw = { body: { result: { results: [{ data: { c: { num_bits: 3, counts: { ' 1 ': 3, '001': '2', '0x5': 4, '12': 1 } } } }] } } };
  const out = clean_quantum_result(raw, 'sampler', { shots: 10 });
  assert.deepEqual(out.counts, { '001': 5, 101: 4 });
  assert.equal(out.quality.total_shots, 10);
  assert.equal(out.quality.dropped_shots, 1);
  assert.match(out.quality.warnings.join(), /not valid 3-bit strings/);
  assert.equal(typeof out.counts['001'], 'number');
  assert.equal(clean_quantum_result(JSON.stringify(raw), 'sampler').quality.total_shots, 10);
});

test('bit order and stripped bits work as said', () => {
  const raw = { results: [{ data: { c: { num_bits: 3, counts: { '001': 4, 101: 6 } } } }] };
  assert.deepEqual(clean_quantum_result(raw, 'sampler', { bit_order: 'lsb' }).counts, { 101: 6, 100: 4 });
  assert.deepEqual(clean_quantum_result(raw, 'sampler', { strip_bits: [2] }).counts, { '01': 10 });
});

test('top_k and thresholds prune, renormalise and say what they dropped', () => {
  const raw = { results: [{ data: { c: { num_bits: 2, counts: { '00': 60, 11: 30, '01': 8, 10: 2 } } } }] };
  const top = clean_quantum_result(raw, 'sampler', { shots: 100, top_k: 2 });
  assert.deepEqual(top.counts, { '00': 60, 11: 30 });
  assert.equal(top.quality.dropped_shots, 10);
  assert.equal(top.quality.truncated, true);
  assert.equal(top.probabilities['00'], 0.6);
  assert.ok(Math.abs(clean_quantum_result(raw, 'sampler', { top_k: 2, renormalize: true }).probabilities['00'] - 2 / 3) < 1e-12);
  // JavaScript orders integer-like keys first, so the set is what matters here; tables sort by count
  assert.deepEqual(Object.keys(clean_quantum_result(raw, 'sampler', { min_count: 5 }).counts).sort(), ['00', '01', '11']);
  assert.deepEqual(Object.keys(clean_quantum_result(raw, 'sampler', { min_prob: 0.1 }).counts).sort(), ['00', '11']);
});

test('a shot mismatch is warned about, and a large one fails the gate', () => {
  const raw = { results: [{ data: { c: { num_bits: 1, counts: { 0: 990 } } } }] };
  const near = clean_quantum_result(raw, 'sampler', { shots: 1000 });
  assert.match(near.quality.warnings.join(), /totals do not match/);
  assert.equal(near.should_fallback, false);
  assert.equal(clean_quantum_result(raw, 'sampler', { shots: 4000 }).should_fallback, true);
});

test('estimator NaN, Inf and out-of-range values are caught', () => {
  const raw = { results: [{ data: { evs: [0.5, 'NaN', 1.8, 1.01], stds: [0.01, 0.02, 0.01, 0.02] } }] };
  const out = clean_quantum_result(raw, 'estimator');
  assert.deepEqual(out.values, [0.5, null, 1.8, 1.01]);
  assert.equal(out.std_errs.length, 4);
  assert.equal(out.should_fallback, true);
  assert.match(out.quality.warnings.join(), /value 1 is not a finite number/);
  assert.match(out.quality.warnings.join(), /value 2 is outside its physical range/);
  assert.deepEqual(clean_quantum_result(raw, 'estimator', { clamp: true }).values, [0.5, null, 1, 1]);
  assert.equal(clean_quantum_result({ results: [{ data: { evs: 1.01, stds: 0.02 } }] }, 'estimator').should_fallback, false);
  assert.deepEqual(clean_quantum_result({ results: [{ data: { evs: Infinity, stds: 0 } }] }, 'estimator').values, [null]);
});

test('an empty or unreadable answer fails the gate without throwing, and raw is left out', () => {
  for (const raw of [null, {}, 'nonsense', { results: [] }]) {
    const out = clean_quantum_result(raw, 'sampler');
    assert.equal(out.should_fallback, true);
    assert.equal(out.raw, undefined);
  }
  assert.ok(clean_quantum_result({ results: [] }, 'sampler', { include_raw: true }).raw);
});

// ── the whole step on hardware (recorded) ────────────────────────────────────────────────────────
test('a step runs end to end: checked, sent once, polled, cleaned and graded', async () => {
  const fetch = ibmLike([{ match: /\/jobs\/job-step-1$/, answers: [[200, { state: { status: 'Queued' }, position: 3 }], [200, { state: { status: 'Running' } }], [200, { state: { status: 'Completed' } }]] }]);
  const waits = [], seen = [];
  const out = await run_quantum_step({ ...base, workflow_id: 'wf 7' }, { service: service(fetch), sleep: async (ms) => { waits.push(ms); }, onStatus: (s) => seen.push(s.status) });
  assert.equal(out.status, 'ok');
  assert.equal(out.should_fallback, false);
  assert.equal(out.source, 'hardware');
  assert.equal(out.emulated, false);
  assert.deepEqual(out.counts, { 11: 524, '00': 500 });
  assert.equal(out.quality.total_shots, 1024);
  assert.equal(out.quality.backend_version, '1.4.2');
  assert.equal(out.quality.calibration_timestamp, '2026-12-24T01:00:00Z');
  assert.equal(out.raw, undefined);
  assert.deepEqual(waits, [2000, 3200], 'the wait must grow');
  assert.deepEqual(seen, ['Queued', 'Queued', 'Running', 'Completed']);
  const [post] = fetch.posts();
  const body = JSON.parse(post.body);
  assert.equal(body.program_id, 'sampler');
  assert.equal(body.params.version, 2);
  assert.ok(body.tags.includes('wf-wf_7') && body.tags.some((t) => t.startsWith('sqv-')));
});

test('running the same work again finds the job instead of paying twice; a fresh tag sends again', async () => {
  const fetch = ibmLike(), store = memoryStore();
  const first = await run_quantum_step(base, { service: service(fetch, { store }), ...quick });
  const again = await run_quantum_step(base, { service: service(fetch, { store }), ...quick });
  assert.equal(again.job_id, first.job_id);
  assert.equal(again.resumed, true);
  assert.equal(fetch.posts().length, 1);
  await run_quantum_step({ ...base, run_tag: 'second' }, { service: service(fetch, { store }), ...quick });
  assert.equal(fetch.posts().length, 2);
});

test('a 429 is retried; a dropped submit is looked up by tag before anything is sent again', async () => {
  const busy = ibmLike([{ match: /\/jobs$/, method: 'POST', answers: [[429, {}], [200, { id: 'job-after-429' }]] }, { match: /\/jobs\/job-after-429$/, answers: [[429, {}, { 'retry-after': '0' }], [200, { state: { status: 'Completed' } }]] }]);
  const out = await run_quantum_step(base, { service: service(busy), ...quick });
  assert.equal(out.status, 'ok');
  assert.equal(out.job_id, 'job-after-429');
  assert.equal(busy.posts().length, 2);

  let tag;
  const lost = ibmLike([{ match: /\/jobs$/, method: 'POST', answers: ['drop'] }]);
  const wrapped = async (url, init = {}) => {
    if (init.method === 'POST' && /\/jobs$/.test(url)) tag = JSON.parse(init.body).tags[0];
    if (/\/jobs\?/.test(url)) return reply(200, { jobs: [{ id: 'job-it-did-arrive', tags: [tag], state: { status: 'Completed' } }] });
    return lost(url, init);
  };
  const found = await run_quantum_step(base, { service: service(wrapped), ...quick });
  assert.equal(found.job_id, 'job-it-did-arrive');
  assert.equal(lost.posts().length, 1, 'it must not be sent a second time');
});

test('a crash between sending and writing the answer down does not send twice', async () => {
  const store = memoryStore();
  const dead = ibmLike([{ match: /\/jobs$/, method: 'POST', answers: ['drop'] }, { match: /\/jobs\?/, answers: ['drop'] }]);
  const first = await run_quantum_step(base, { service: service(dead, { store }), ...quick });
  assert.equal(first.status, 'error');
  assert.match(first.fallback_reason, /not sent again|could not be checked/);
  const still = await run_quantum_step(base, { service: service(dead, { store }), ...quick });
  assert.match(still.fallback_reason, /Nothing was sent/);
  assert.equal(dead.posts().length, 1);
});

test('a job can be submitted, checked and fetched by id in separate runs', async () => {
  const fetch = ibmLike(), store = memoryStore();
  const id = await submit_job(base, { service: service(fetch, { store }) });
  assert.equal(id, 'job-step-1');
  const state = await get_job_status(id, { service: service(fetch, { store }) });
  assert.equal(state.status, 'Completed');
  assert.equal(state.done, true);
  const result = await fetch_job_result(id, { service: service(fetch, { store }) });
  assert.equal(result.quality.total_shots, 1024);
  const resumed = await run_quantum_step({ ...base, job_id: id }, { service: service(fetch, { store }), ...quick });
  assert.equal(resumed.resumed, true);
  assert.equal(fetch.posts().length, 1);
});

test('a failed job carries its reason and its id, and can then be sent again', async () => {
  const fetch = ibmLike([{ match: /\/jobs\/job-step-1$/, answers: [[200, { state: { status: 'Failed', reason: 'Error 1517: circuit too long' } }], [200, { state: { status: 'Completed' } }]] }]);
  const store = memoryStore();
  const out = await run_quantum_step(base, { service: service(fetch, { store }), ...quick });
  assert.equal(out.status, 'failed');
  assert.equal(out.should_fallback, true);
  assert.equal(out.job_id, 'job-step-1');
  assert.match(out.fallback_reason, /Error 1517/);
  await run_quantum_step(base, { service: service(fetch, { store }), ...quick });
  assert.equal(fetch.posts().length, 2);
});

test('a cancelled job and a queue that never moves both come back as a fallback', async () => {
  const gone = await run_quantum_step(base, { service: service(ibmLike([{ match: /\/jobs\/job-step-1$/, answers: [[200, { state: { status: 'Cancelled - Ran too long' } }]] }])), ...quick });
  assert.equal(gone.status, 'cancelled');
  let clock = 0;
  const stuck = await run_quantum_step({ ...base, timeout_ms: 10000 }, { service: service(ibmLike([{ match: /\/jobs\/job-step-1$/, answers: [[200, { state: { status: 'Queued' } }]] }])), sleep: async (ms) => { clock += ms; }, now: () => clock });
  assert.equal(stuck.status, 'timeout');
  assert.equal(stuck.job_id, 'job-step-1');
  assert.equal(stuck.should_fallback, true);
});

test('a result that fails the confidence gate asks for the fallback', async () => {
  const out = await run_quantum_step({ ...base, min_top_prob: 0.9 }, { service: service(ibmLike()), ...quick });
  assert.equal(out.status, 'low_confidence');
  assert.equal(out.should_fallback, true);
  assert.match(out.fallback_reason, /below the 90\.0 % required/);
});

test('an estimator job puts each observable on the machine qubits and returns values', async () => {
  const fetch = ibmLike([{ match: /\/results$/, answers: [[200, { results: [{ data: { evs: [0.98, 0.95], stds: [0.01, 0.01] } }] }]] }]);
  const out = await run_quantum_step({ program_id: 'estimator', circuit: bell, observables: ['ZZ', '0.5*XX + 0.5*ZZ'], backend: 'ibm_fake_heron', shots: 2000 }, { service: service(fetch), ...quick });
  assert.equal(out.status, 'ok');
  assert.deepEqual(out.values, [0.98, 0.95]);
  const body = JSON.parse(fetch.posts()[0].body);
  assert.equal(body.program_id, 'estimator');
  assert.equal(body.params.options.default_shots, 2000);
  const [qasm, observables] = body.params.pubs[0];
  assert.ok(!/measure/.test(qasm), 'the estimator takes no measurements');
  assert.deepEqual(observables.map((o) => Object.keys(o).map((k) => k.length)), [[5], [5, 5]], 'observables must be as wide as the machine');
});

// ── the emulator ─────────────────────────────────────────────────────────────────────────────────
test('the emulator answers in the same shape, says it is emulated, and calls nothing', async () => {
  const out = await run_quantum_step({ target: 'emulator', circuit: bell, shots: 4096, seed: 3 });
  assert.equal(out.status, 'ok');
  assert.equal(out.source, 'emulator');
  assert.equal(out.emulated, true);
  assert.match(out.job_id, /^emulated-/);
  assert.match(out.backend, /^emulator:/);
  assert.match(out.quality.warnings[0], /^EMULATED/);
  assert.deepEqual(Object.keys(out.counts).sort(), ['00', '11']);
  assert.equal(out.quality.total_shots, 4096);
  assert.equal(emulate_job({ circuit: bell }).metadata.emulated, true);
});

test('the emulator routes through a machine\u2019s wiring and adds the noise asked for', async () => {
  const far = { qubits: 5, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 4] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [4], clbits: [1] }] };
  for (const device of ['line-5', 'ring-12', 'grid-9', 'heavy-hex-23', 'heavy-hex-65', 'heavy-hex-127']) {
    const out = await run_quantum_step({ target: 'emulator', circuit: far, device, shots: 512 });
    assert.equal(out.status, 'ok', `${device}: ${out.fallback_reason}`);
    assert.deepEqual(Object.keys(out.counts).sort(), ['00', '11'], device);
  }
  const noisy = await run_quantum_step({ target: 'emulator', circuit: bell, shots: 4000, noise: 'custom', p2: 0.2, readout_error: 0.05, seed: 5 });
  assert.ok(Object.keys(noisy.counts).length > 2, 'noise must show up as other outcomes');
});

test('the emulator\u2019s estimator agrees with the exact answer for a Bell state', async () => {
  const out = await run_quantum_step({ target: 'emulator', program_id: 'estimator', circuit: bell, observables: ['ZZ', 'XX', 'YY', 'ZI', '0.5*ZZ + 0.5*XX', 'II'], shots: 4000, seed: 2 });
  const [zz, xx, yy, zi, half, ii] = out.values;
  assert.equal(zz, 1); assert.equal(xx, 1); assert.equal(yy, -1); assert.equal(ii, 1);
  assert.ok(Math.abs(zi) < 0.06, `ZI should be near 0, got ${zi}`);
  assert.ok(Math.abs(half - 1) < 1e-12);
  assert.ok(out.std_errs[3] > 0);
  const routed = await run_quantum_step({ target: 'emulator', program_id: 'estimator', circuit: bell, observables: ['ZZ'], device: 'line-5' });
  assert.equal(routed.values[0], 1);
});

test('the emulator refuses what it cannot simulate, as a fallback and not a number', async () => {
  const wide = { qubits: 30, clbits: 1, ops: [...Array.from({ length: 30 }, (_, q) => ({ gate: 't', qubits: [q] })), { gate: 'h', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }] };
  const out = await run_quantum_step({ target: 'emulator', circuit: wide });
  assert.equal(out.status, 'error');
  assert.equal(out.should_fallback, true);
  assert.deepEqual(out.counts, {});
});

// ── on the canvas ────────────────────────────────────────────────────────────────────────────────
const blocks = await catalog();
const services = withFlows(createServices({}), blocks);
const node = (id, type, params = {}) => ({ id, type, params, x: 0, y: 0 });
const link = (from, out, to, port) => ({ id: `${from}.${out}-${to}.${port}`, from, out, to, in: port });
const flowOf = (params, type = 'ibm_emulator_step') => ({
  nodes: [node('c', 'circuit_text', { text: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc[0] = measure q[0];\nc[1] = measure q[1];' }), node('s', type, params), node('good', 'sort', { by: [{ column: 'count', dir: 'descending' }] }), node('bad', 'sort', { by: [{ column: 'status', dir: 'ascending' }] })],
  links: [link('c', 'circuit', 's', 'circuit'), link('s', 'out', 'good', 'in'), link('s', 'fallback', 'bad', 'in')],
});

test('on the canvas, a trusted result goes down the results branch only', async () => {
  const out = await runFlow(flowOf({ shots: 256 }), { catalog: blocks, services });
  assert.equal(out.nodes.s.status, 'done', out.nodes.s.error);
  assert.equal(out.nodes.good.status, 'done');
  assert.equal(out.nodes.bad.status, 'skipped');
  const table = out.results.get('good').out;
  assert.deepEqual(table.columns, ['bits', 'count', 'probability', 'source']);
  assert.ok(table.rows.every((r) => r[3] === 'emulator'), 'every row must say where it came from');
});

test('on the canvas, an untrusted result goes down the fallback branch only', async () => {
  const out = await runFlow(flowOf({ shots: 256, minTopProb: 0.99 }), { catalog: blocks, services });
  assert.equal(out.nodes.s.status, 'done', out.nodes.s.error);
  assert.equal(out.nodes.good.status, 'skipped');
  assert.equal(out.nodes.bad.status, 'done');
  assert.equal(out.results.get('bad').out.rows[0][0], 'low_confidence');
  const stopped = await runFlow(flowOf({ shots: 256, minTopProb: 0.99, onProblem: 'stop' }), { catalog: blocks, services });
  assert.equal(stopped.nodes.s.status, 'failed');
});

test('on the canvas, the hardware block sends through the saved account, and fails plainly without one', async () => {
  const fetch = ibmLike();
  const fake = service(fetch);
  const out = await runFlow(flowOf({ shots: 1024, backend: 'ibm_fake_heron' }, 'ibm_quantum_step'), { catalog: blocks, services: { ...services, ibm: async () => fake } });
  assert.equal(out.nodes.s.status, 'done', out.nodes.s.error);
  assert.equal(out.results.get('good').out.rows[0][3], 'ibm hardware');
  assert.equal(fetch.posts().length, 1);
  const bare = createIbm({ settings: {}, env: {}, fetch, store: memoryStore() });
  const refused = await runFlow(flowOf({}, 'ibm_quantum_step'), { catalog: blocks, services: { ...services, ibm: async () => bare } });
  assert.equal(refused.nodes.s.status, 'failed');
  assert.match(refused.nodes.s.error, /API key/);
});

test('in a business process, the step feeds variables on, and raises QUANTUM_FALLBACK when not to be trusted', async () => {
  const { createHandlers } = await import('../src/bpmn/handlers.js');
  const file = JSON.stringify({ circuit: bell });
  const handlers = createHandlers({ readText: () => file,ibm: async () => createIbm({ settings: {}, env: {}, store: memoryStore() }) });
  const node = (config) => ({ node: { id: 'q', name: 'quantum', config: { circuit: 'bell.sqc', shots: 200, target: 'emulator', ...config } }, variables: {} });
  const ran = await handlers.ibmTask(node({}));
  assert.equal(ran.variables.counts_source, 'emulator');
  assert.equal(Object.values(ran.variables.counts).reduce((a, b) => a + b, 0), 200);
  assert.match(ran.note, /EMULATED/);
  await assert.rejects(() => handlers.ibmTask(node({ minTopProb: 0.99 })), (e) => e.code === 'QUANTUM_FALLBACK');
});

test('hardware results are cleaned on every path, including the older run block and the jobs list', async () => {
  const short = ibmLike([], hexes([['0x0', 4]]));
  const s = service(short);
  const sent = await s.submit({ ...base, shots: 1024 });
  const out = await s.results(sent.id);
  assert.equal(out.should_fallback, true, 'four shots for 1024 asked is not a result to trust');
  assert.match(out.fallback_reason, /off by more than/);
  assert.equal(out.quality.total_shots, 4);
});

test('the emulator block has every setting the hardware block has', () => {
  const emu = new Set(blocks.get('ibm_emulator_step').params.map((p) => p.id));
  for (const p of blocks.get('ibm_quantum_step').params) assert.ok(emu.has(p.id), p.id);
});

const failed = [];
for (const [name, fn] of cases) {
  if (only && !only.test(name)) continue;
  try { await fn(); console.log(`  ok  ${name}`); } catch (e) { failed.push(name); console.log(`FAIL  ${name}\n      ${String(e.stack || e.message).split('\n').slice(0, 6).join('\n      ')}`); }
}
console.log(`\n${cases.length - failed.length} of ${cases.length} passed`);
process.exit(failed.length ? 1 : 0);
