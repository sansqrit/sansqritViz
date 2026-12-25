/**
 * tests/ibm_cloud.js — the IBM Quantum service, against a recorded transport.
 *
 *   node tests/ibm_cloud.js
 *
 * No network: every request is answered here, with the shapes IBM's REST documentation shows. This
 * proves the wiring, the compilation and the error handling; it cannot prove anything about real
 * hardware, and nothing here pretends to.
 */
import assert from 'node:assert/strict';
import {
  createIbm, compileForBackend, countsFromSamples, readResults, readCredentials, describeCredentials,
  maskKey, memoryStore, apiRoot, isFinal, IbmError, API_VERSION,
} from '../src/server/ibm.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ── the recorded backend ─────────────────────────────────────────────────────────────────────────
const CONFIG = {
  backend_name: 'ibm_fake_heron', backend_version: '1.0.0',
  basis_gates: ['cz', 'id', 'rx', 'rz', 'rzz', 'sx', 'x'],
  n_qubits: 5,
  coupling_map: [[0, 1], [1, 0], [1, 2], [2, 1], [2, 3], [3, 2], [3, 4], [4, 3]],
};
const DEVICES = {
  devices: [
    { name: 'ibm_fake_heron', status: { name: 'online' }, is_simulator: false, qubits: 5, queue_length: 3, wait_time_seconds: 40, processor_type: { family: 'Heron', revision: 'r2' }, clops: { type: 'hardware', value: 210000 } },
    { name: 'ibm_fake_busy', status: { name: 'online' }, is_simulator: false, qubits: 127, queue_length: 91, wait_time_seconds: 4000, processor_type: { family: 'Eagle', revision: 'r3' } },
    { name: 'ibm_fake_down', status: { name: 'paused', reason: 'Maintenance' }, is_simulator: false, qubits: 133, queue_length: 0 },
    { name: 'fake_simulator', status: { name: 'online' }, is_simulator: true, qubits: 32, queue_length: 0 },
  ],
};
const SAMPLES = ['0x0', '0x3', '0x3', '0x0', '0x1', '0x3', '0x0', '0x0'];

/** A transport that answers like IBM does, and records what it was asked. */
function recorder(overrides = {}) {
  const calls = [];
  const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const transport = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    for (const [pattern, answer] of Object.entries(overrides)) {
      if (url.includes(pattern)) { const out = typeof answer === 'function' ? answer(url, init, calls) : answer; return reply(out.status, out.body); }
    }
    if (url.includes('iam.cloud.ibm.com')) return reply(200, { access_token: 'token-one', token_type: 'Bearer', expires_in: 3600 });
    if (/\/backends\/[^/]+\/configuration$/.test(url)) return reply(200, CONFIG);
    if (url.endsWith('/backends') || url.includes('/backends?')) return reply(200, DEVICES);
    if (/\/jobs\/[^/]+\/results$/.test(url)) return reply(200, { results: [{ data: { c: { samples: SAMPLES, num_bits: 2 } } }], metadata: { version: 2 } });
    if (/\/jobs\/[^/]+\/cancel$/.test(url)) return reply(200, {});
    if (/\/jobs\/[^/]+$/.test(url)) return reply(200, { id: url.split('/').pop(), state: { status: 'Completed' } });
    if (url.endsWith('/jobs') && (init.method || 'GET') === 'POST') return reply(200, { id: 'job-abc-123', state: 'Queued' });
    return reply(404, { errors: [{ message: 'nothing here' }] });
  };
  transport.calls = calls;
  return transport;
}

const SETTINGS = { ibm: { apiKey: 'a'.repeat(44), instanceCrn: 'crn:v1:bluemix:public:quantum-computing:us-east:a/abc:def::', region: 'us-east' } };
const service = (deps = {}) => createIbm({ settings: SETTINGS, env: {}, fetch: deps.fetch || recorder(), store: deps.store || memoryStore(), now: deps.now, ...deps });
const bell = { qubits: 2, clbits: 2, name: 'bell', ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] };

// ── credentials ──────────────────────────────────────────────────────────────────────────────────
test('credentials come from the settings, and from the environment when nothing is saved', () => {
  const saved = readCredentials({ settings: SETTINGS, env: {} });
  assert.equal(saved.source, 'settings');
  assert.equal(saved.ready, true);
  const fromEnv = readCredentials({ settings: {}, env: { IQP_API_TOKEN: 'k'.repeat(44), IBM_CLOUD_CRN: 'crn:v1:...' } });
  assert.equal(fromEnv.source, 'environment');
  assert.equal(fromEnv.ready, true);
  const none = readCredentials({ settings: {}, env: {} });
  assert.equal(none.ready, false);
  assert.equal(none.source, 'none');
});

test('a key is never shown whole', () => {
  const shown = describeCredentials(readCredentials({ settings: SETTINGS, env: {} }));
  assert.ok(!shown.apiKey.includes('aaaaaaaaaa'), 'the middle of the key must be hidden');
  assert.ok(shown.apiKey.startsWith('aaaa') && shown.apiKey.endsWith('aaaa'), 'enough must show to recognise it');
  assert.equal(maskKey(null), null);
  assert.equal(maskKey('short'), '•••••');
  assert.ok(!JSON.stringify(shown).includes(SETTINGS.ibm.apiKey), 'what a screen is given must not hold the key');
});

test('nothing is attempted without credentials', async () => {
  const bare = createIbm({ settings: {}, env: {}, fetch: recorder() });
  await assert.rejects(() => bare.token(), (e) => e instanceof IbmError && e.kind === 'credentials');
  const health = await bare.health();
  assert.equal(health.ready, false);
  assert.equal(health.reachable, false);
});

// ── the token ────────────────────────────────────────────────────────────────────────────────────
test('the API key is exchanged for a bearer token, and the token is reused until it expires', async () => {
  const fetch = recorder();
  let clock = 1_000_000;
  const s = service({ fetch, now: () => clock });
  assert.equal(await s.token(), 'token-one');
  assert.equal(await s.token(), 'token-one');
  assert.equal(fetch.calls.filter((c) => c.url.includes('iam.cloud')).length, 1, 'the key must be exchanged once, not on every call');
  const [exchange] = fetch.calls;
  assert.equal(exchange.method, 'POST');
  assert.equal(exchange.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.ok(exchange.body.includes('grant_type=urn%3Aibm%3Aparams%3Aoauth%3Agrant-type%3Aapikey'), 'the grant type IBM documents must be sent');
  clock += 3600 * 1000; // the hour is up
  assert.equal(await s.token(), 'token-one');
  assert.equal(fetch.calls.filter((c) => c.url.includes('iam.cloud')).length, 2, 'an expired token must be exchanged again');
});

test('a refused API key is reported as a credentials problem, in words', async () => {
  const fetch = recorder({ 'iam.cloud.ibm.com': { status: 400, body: { errorMessage: 'Provided API key could not be found' } } });
  const s = service({ fetch });
  await assert.rejects(() => s.token(), (e) => {
    assert.equal(e.kind, 'credentials');
    assert.match(e.message, /refused the API key \(400\)/);
    assert.match(e.message, /Settings/);
    return true;
  });
});

test('every request carries the bearer token, the CRN and the API version', async () => {
  const fetch = recorder();
  const s = service({ fetch });
  await s.backends();
  const call = fetch.calls.find((c) => c.url.includes('/backends'));
  assert.equal(call.headers.Authorization, 'Bearer token-one');
  assert.equal(call.headers['Service-CRN'], SETTINGS.ibm.instanceCrn);
  assert.equal(call.headers['IBM-API-Version'], API_VERSION);
  assert.ok(call.url.startsWith(apiRoot('us-east')), 'the regional host must be used');
  assert.equal(apiRoot('eu-de'), 'https://eu-de.quantum.cloud.ibm.com/api/v1');
});

// ── backends ─────────────────────────────────────────────────────────────────────────────────────
test('backends are listed with their queues, and simulators are left out by default', async () => {
  const s = service();
  const list = await s.backends();
  assert.deepEqual(list.map((b) => b.name), ['ibm_fake_heron', 'ibm_fake_busy', 'ibm_fake_down']);
  assert.equal(list[0].queue, 3);
  assert.equal(list[0].processor, 'Heron r2');
  assert.equal((await s.backends({ includeSimulators: true })).length, 4);
});

test('the least busy real QPU is chosen, and the choice is explained', async () => {
  const s = service();
  const { chosen, considered, note } = await s.leastBusy({ minQubits: 2 });
  assert.equal(chosen.name, 'ibm_fake_heron', 'the shortest queue wins');
  assert.ok(!considered.some((b) => b.simulator), 'a simulator is not a QPU');
  assert.ok(!considered.some((b) => b.status === 'paused'), 'a paused machine cannot take work');
  assert.match(note, /queue is the shortest/);
});

test('asking for more qubits than any machine has is refused, with what was available', async () => {
  const s = service();
  await assert.rejects(() => s.leastBusy({ minQubits: 500 }), (e) => {
    assert.equal(e.kind, 'provider');
    assert.match(e.message, /None of 3 backend\(s\) is online with at least 500 qubits/);
    return true;
  });
});

// ── compiling ────────────────────────────────────────────────────────────────────────────────────
test('a circuit becomes OpenQASM 3 in the backend\u2019s own gates', () => {
  const out = compileForBackend(bell, CONFIG);
  assert.match(out.qasm, /^OPENQASM 3/m);
  assert.ok(out.qasm.includes('measure'), 'the measurements must survive');
  for (const gate of ['h ', 'cx ']) assert.ok(!out.qasm.includes(gate), `${gate.trim()} is not native to this backend and must be gone`);
  assert.ok(out.basis.includes('cz'), 'the backend\u2019s own entangler must be used');
  assert.ok(out.dropped.includes('rzz'), 'a native gate this project does not use must be named');
  assert.ok(out.twoQubitGates >= 1 && out.gates > 3);
});

test('two-qubit gates end up only on pairs the backend has a coupler for', async () => {
  // qubits 0 and 4 are not coupled: routing has to move them together
  const far = { qubits: 5, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 4] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [4], clbits: [1] }] };
  const out = compileForBackend(far, CONFIG);
  assert.ok(out.qasm.includes('cz'), 'the circuit must come out in the native entangler');
  assert.ok(out.notes.some((n) => /swap/i.test(n)), 'adding swaps must be said out loud');
});

test('a circuit that cannot run is refused before anything is sent', () => {
  const tooWide = { qubits: 9, clbits: 1, ops: [{ gate: 'h', qubits: [8] }, { gate: 'measure', qubits: [8], clbits: [0] }] };
  assert.throws(() => compileForBackend(tooWide, CONFIG), (e) => e.kind === 'qasm' && /9 qubits; ibm_fake_heron has 5/.test(e.message));
  const unbound = { qubits: 1, clbits: 1, ops: [{ gate: 'rz', qubits: [0], params: ['theta'] }, { gate: 'measure', qubits: [0], clbits: [0] }] };
  assert.throws(() => compileForBackend(unbound, CONFIG), (e) => e.kind === 'qasm' && /no value yet/.test(e.message));
  assert.throws(() => compileForBackend(bell, { ...CONFIG, basis_gates: [] }), (e) => e.kind === 'provider' && /which gates/.test(e.message));
});

test('a circuit with no measurement is compiled, and says it would return nothing', () => {
  const quiet = { qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };
  const out = compileForBackend(quiet, CONFIG);
  assert.ok(out.notes.some((n) => /no measurement/.test(n)), 'the user must be told why nothing would come back');
});

// ── jobs ─────────────────────────────────────────────────────────────────────────────────────────
test('a job is sent as one sampler v2 PUB and the id comes back at once', async () => {
  const fetch = recorder();
  const s = service({ fetch });
  const out = await s.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 512 });
  assert.equal(out.id, 'job-abc-123');
  assert.equal(out.state, 'Queued');
  assert.equal(out.reused, false);
  const post = fetch.calls.find((c) => c.method === 'POST' && c.url.endsWith('/jobs'));
  const body = JSON.parse(post.body);
  assert.equal(body.program_id, 'sampler');
  assert.equal(body.backend, 'ibm_fake_heron');
  assert.equal(body.params.pubs.length, 1);
  const [qasm, params, shots] = body.params.pubs[0];
  assert.match(qasm, /^OPENQASM 3/m);
  assert.equal(params, null);
  assert.equal(shots, 512);
});

test('without a backend, the job goes to the least busy one', async () => {
  const s = service();
  const out = await s.submit({ circuit: bell, shots: 128 });
  assert.equal(out.backend, 'ibm_fake_heron');
});

test('the same idempotency key never sends twice', async () => {
  const fetch = recorder();
  const s = service({ fetch });
  const first = await s.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 100, idempotencyKey: 'run-7' });
  const second = await s.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 100, idempotencyKey: 'run-7' });
  assert.equal(second.id, first.id);
  assert.equal(second.reused, true);
  assert.equal(fetch.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/jobs')).length, 1, 'IBM must only be asked once');
});

test('a job over the user\u2019s own caps is refused before it is sent', async () => {
  const fetch = recorder();
  const capped = createIbm({ settings: { ibm: { ...SETTINGS.ibm, maxShots: 200, maxJobs: 1 } }, env: {}, fetch, store: memoryStore() });
  await assert.rejects(() => capped.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 4096 }), (e) => e.kind === 'budget' && /cap is 200/.test(e.message));
  await capped.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 100 });
  await assert.rejects(() => capped.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 100, idempotencyKey: 'another' }), (e) => e.kind === 'budget' && /cap is 1/.test(e.message));
  assert.equal(fetch.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/jobs')).length, 1, 'a refused job must never reach IBM');
});

test('status and results come back as plain counts', async () => {
  const s = service();
  const sent = await s.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 8 });
  const state = await s.status(sent.id);
  assert.equal(state.state, 'Completed');
  assert.equal(state.done, true);
  assert.equal(state.failed, false);
  const out = await s.results(sent.id);
  assert.deepEqual(out.counts, { '00': 4, '01': 1, '11': 3 });
  assert.equal(out.shots, 8);
  assert.equal(out.pubs[0].bits, 2);
  assert.equal(s.job(sent.id).shotsReturned, 8);
});

test('polling returns the results, and a queue that never moves ends in a timeout', async () => {
  const s = service();
  const sent = await s.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 8 });
  const seen = [];
  const done = await s.poll(sent.id, { intervalMs: 1, sleep: async () => {}, onUpdate: (u) => seen.push(u.state) });
  assert.deepEqual(done.counts, { '00': 4, '01': 1, '11': 3 });
  assert.deepEqual(seen, ['Completed']);

  let clock = 0;
  const stuck = service({ fetch: recorder({ '/jobs/job-abc-123': { status: 200, body: { id: 'job-abc-123', state: { status: 'Queued' } } } }), now: () => clock });
  const queued = await stuck.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 8 });
  await assert.rejects(() => stuck.poll(queued.id, { intervalMs: 1, timeoutMs: 1000, sleep: async () => { clock += 600; } }), (e) => {
    assert.equal(e.kind, 'queue_timeout');
    assert.match(e.message, /still "Queued"/);
    assert.match(e.message, /job-abc-123/);
    return true;
  });
});

test('a job that fails at IBM is reported as a failure, not as an empty result', async () => {
  const s = service({ fetch: recorder({ '/jobs/job-abc-123': { status: 200, body: { id: 'job-abc-123', state: { status: 'Failed' } } } }) });
  const sent = await s.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 8 });
  await assert.rejects(() => s.poll(sent.id, { intervalMs: 1, sleep: async () => {} }), (e) => e.kind === 'provider' && /ended as "Failed"/.test(e.message));
});

test('a job can be cancelled, and the list remembers it', async () => {
  const s = service();
  const sent = await s.submit({ circuit: bell, backend: 'ibm_fake_heron', shots: 8 });
  const out = await s.cancel(sent.id);
  assert.equal(out.state, 'Cancelled');
  assert.equal(s.jobs().length, 1);
  assert.equal(s.jobs()[0].state, 'Cancelled');
});

test('a token that stops being accepted is thrown away, not reused', async () => {
  let refuse = false;
  const fetch = recorder({ '/backends': (url, init) => (refuse ? { status: 401, body: { errors: [{ message: 'token expired' }] } } : { status: 200, body: DEVICES }) });
  const s = service({ fetch });
  await s.backends();
  refuse = true;
  await assert.rejects(() => s.backends(), (e) => e.kind === 'credentials');
  refuse = false;
  await s.backends();
  // one at first, one forced by the 401 before its single retry, one after that was refused too
  assert.equal(fetch.calls.filter((c) => c.url.includes('iam.cloud')).length, 3, 'after a refusal the key must be exchanged again');
});

test('a network that is not there is a network error, not a crash', async () => {
  const s = service({ fetch: async () => { throw new Error('getaddrinfo ENOTFOUND'); } });
  await assert.rejects(() => s.token(), (e) => e.kind === 'network' && /could not be reached/.test(e.message));
});

// ── reading results ──────────────────────────────────────────────────────────────────────────────
test('hex samples become bitstring counts', () => {
  assert.deepEqual(countsFromSamples(['0x0', '0x1', '0x1', '0x7'], 3), { '000': 1, '001': 2, '111': 1 });
  assert.deepEqual(countsFromSamples(['0x2'], 4), { '0010': 1 });
});

test('a result with no register is an error with a reason', () => {
  assert.throws(() => readResults({ results: [{ data: {} }] }), (e) => e.kind === 'provider' && /no classical register/.test(e.message));
  assert.throws(() => readResults({ results: [] }), (e) => e.kind === 'provider' && /no results/.test(e.message));
});

test('a job state is final only when IBM says it is', () => {
  for (const s of ['Completed', 'Failed', 'Cancelled', 'error']) assert.equal(isFinal(s), true, `${s} is final`);
  for (const s of ['Queued', 'Running', 'Validating', undefined]) assert.equal(isFinal(s), false, `${s} is not final`);
});

test('health says what is set up without reaching for anything it should not', async () => {
  const s = service();
  const h = await s.health();
  assert.equal(h.ready, true);
  assert.equal(h.reachable, true);
  assert.equal(h.backends, 4);
  assert.equal(h.online, 3);
  assert.ok(!JSON.stringify(h).includes(SETTINGS.ibm.apiKey), 'health must not carry the key');
});

let failed = 0;
for (const t of tests) {
  try { await t.fn(); console.log(`ok   ${t.name}`); }
  catch (e) { failed++; console.log(`FAIL ${t.name}\n       ${String(e.message).split('\n').slice(0, 3).join(' / ')}`); }
}
console.log(failed ? `${tests.length - failed} passed, ${failed} failed` : `all ${tests.length} IBM Quantum checks passed (recorded transport, no network)`);
process.exitCode = failed ? 1 : 0;
