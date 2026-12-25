// The promise the interface makes, and what happens when the other side is having a bad day.
//
// Two things an integration needs and nobody notices until they are missing: the response shape
// does not change under you, and a provider that stumbles is asked again sensibly rather than
// hammered or given up on. Both are checked here without touching a network.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pin, compare, compareAll, shapeOf, typeOf } from '../src/contract.js';
import { withRetry, retryPolicy, retryBudget, waitFor, retryAfterMs, mayRepeat, describeAttempts, RETRYABLE_STATUS } from '../src/retry.js';
import { createIbm, memoryStore } from '../src/server/ibm.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]); }
};

await check('a shape is read field by field, and a breakage is told from an addition', () => {
  const sample = { ok: true, result: { counts: { '00': 60, '11': 68 }, shots: 128 }, warnings: [] };
  const contract = pin('demo', sample, { optional: ['result.metadata'] });
  assert.equal(contract.shape['result.shots'], 'integer');
  assert.equal(contract.shape.warnings, 'array');
  assert.equal(contract.shape['result.counts{}'], 'integer', 'a counts dictionary is pinned by the type of its values, not by which outcomes came up');
  assert.equal(contract.shape['result.counts.00'], undefined, 'the outcomes themselves are data, so they are not fields');
  assert.equal(typeOf(1.5), 'number');
  assert.equal(typeOf(null), 'null');

  // the same shape again holds
  assert.equal(compare(contract, sample).ok, true);

  // an added field is additive: old callers ignore it
  const added = compare(contract, { ...sample, elapsed_ms: 4 });
  assert.equal(added.ok, true);
  assert.deepEqual(added.additive.map((a) => a.path), ['elapsed_ms']);

  // a field that disappears, or changes type, is breaking
  const gone = compare(contract, { ok: true, result: { counts: { '00': 1, '11': 2 } }, warnings: [] });
  assert.equal(gone.ok, false);
  assert.ok(gone.breaking.some((b) => b.path === 'result.shots' && /no longer there/.test(b.why)), JSON.stringify(gone.breaking));
  const retyped = compare(contract, { ok: 'yes', result: { counts: { '00': 1, '11': 2 }, shots: 1 }, warnings: [] });
  assert.equal(retyped.ok, false);
  assert.ok(retyped.breaking.some((b) => b.path === 'ok' && /boolean to string/.test(b.why)), JSON.stringify(retyped.breaking));

  // an integer field answering a fraction is not a breakage; null where a value was promised is
  assert.equal(compare(contract, { ok: true, result: { counts: { '00': 1, '11': 2 }, shots: 1.5 }, warnings: [] }).ok, true);
  const nulled = compare(contract, { ok: true, result: { counts: { '00': 1, '11': 2 }, shots: null }, warnings: [] });
  assert.equal(nulled.ok, false);
  assert.match(nulled.breaking[0].why, /now null/);
});

await check('the pinned contracts match what the server answers today', async () => {
  const file = path.join(root, 'docs', 'CONTRACTS.json');
  assert.ok(existsSync(file), 'there is no pin: run node scripts/contracts.mjs --pin');
  const { sampleEndpoints } = await import('../scripts/contracts.mjs');
  const port = 3560 + (process.pid % 70);
  const { samples, statuses } = await sampleEndpoints({ port, enginePath: process.env.SQV_ENGINE });
  for (const [name, status] of Object.entries(statuses)) assert.ok(status < 400, `${name} answered ${status}`);
  const out = compareAll(JSON.parse(readFileSync(file, 'utf8')), samples);
  const broken = out.results.filter((r) => !r.ok).map((r) => `${r.name}: ${r.breaking.map((b) => b.path + ' ' + b.why).join('; ')}`);
  assert.equal(out.ok, true, 'contracts no longer held → ' + broken.join(' | '));
  console.log(`     ${out.contracts} contracts hold, ${out.results.reduce((a, r) => a + r.checked, 0)} fields checked`);
});

await check('only what is safe to repeat is repeated', () => {
  assert.equal(mayRepeat({ method: 'GET' }), true);
  assert.equal(mayRepeat({ method: 'DELETE' }), true);
  assert.equal(mayRepeat({ method: 'POST' }), false, 'a bare POST could create the same thing twice');
  assert.equal(mayRepeat({ method: 'POST', idempotencyKey: 'abc' }), true);
  assert.deepEqual(RETRYABLE_STATUS, [408, 425, 429, 500, 502, 503, 504]);
});

await check('a busy provider is asked again, and a refusal is not', async () => {
  const policy = retryPolicy({ attempts: 4, baseMs: 100, jitter: 'none' });
  const waited = [];
  const sleep = async (ms) => { waited.push(ms); };

  // three 503s then an answer
  let n = 0;
  const flaky = async () => { n += 1; return n < 4 ? { ok: false, status: 503 } : { ok: true, value: 'through' }; };
  const good = await withRetry(flaky, { policy, sleep, method: 'GET' });
  assert.equal(good.ok, true);
  assert.equal(good.attempts, 4);
  assert.equal(good.retried, 3);
  assert.deepEqual(waited, [100, 200, 400], 'backoff doubles');
  assert.match(describeAttempts(good), /succeeded on attempt 4/);

  // a 403 is the same next time, so it is raised at once
  const refused = await withRetry(async () => ({ ok: false, status: 403 }), { policy, sleep: async () => {}, method: 'GET' });
  assert.equal(refused.ok, false);
  assert.equal(refused.attempts, 1, 'a refusal must not be retried');
  assert.match(refused.why, /answer the same next time/);

  // a POST with no idempotency key is never sent twice
  const unsafe = await withRetry(async () => ({ ok: false, status: 503 }), { policy, sleep: async () => {}, method: 'POST' });
  assert.equal(unsafe.attempts, 1);
  assert.match(unsafe.why, /never sent twice/);
  // with a key, it is
  const keyed = await withRetry(async () => ({ ok: false, status: 503 }), { policy, sleep: async () => {}, method: 'POST', idempotencyKey: 'k1' });
  assert.equal(keyed.attempts, 4);
});

await check('the provider decides the wait when it says so, and jitter spreads the rest', async () => {
  const policy = retryPolicy({ attempts: 3, baseMs: 1000, jitter: 'none' });
  const waited = [];
  const r = await withRetry(async (n) => (n < 3 ? { ok: false, status: 429, retryAfter: '7' } : { ok: true, value: 1 }), {
    policy, sleep: async (ms) => { waited.push(ms); }, method: 'GET',
  });
  assert.equal(r.ok, true);
  assert.deepEqual(waited, [7000, 7000], 'Retry-After in seconds is obeyed as given');
  assert.equal(r.history[0].wait_came_from, "the provider's Retry-After");

  // an HTTP date is understood too, and an absurd one is capped
  const now = Date.now();
  assert.ok(Math.abs(retryAfterMs(new Date(now + 30000).toUTCString(), now) - 30000) < 1500);
  assert.equal(retryAfterMs('not a date'), null);

  // full jitter keeps the wait inside the ceiling but not at it
  const picks = Array.from({ length: 50 }, (_, i) => waitFor(3, retryPolicy({ baseMs: 100, jitter: 'full' }), () => (i + 0.5) / 50));
  assert.ok(Math.max(...picks) <= 400 && Math.min(...picks) < 400, 'full jitter samples below the ceiling');
  assert.equal(waitFor(5, retryPolicy({ baseMs: 1000, maxMs: 5000, jitter: 'none' })), 5000, 'the ceiling holds');
});

await check('a retry budget stops a bad hour from multiplying the load', async () => {
  const budget = retryBudget({ retries: 2, perMs: 60000, now: () => 1000 });
  const policy = retryPolicy({ attempts: 5, baseMs: 10, jitter: 'none' });
  const r = await withRetry(async () => ({ ok: false, status: 503 }), { policy, budget, sleep: async () => {}, method: 'GET' });
  assert.equal(r.ok, false);
  assert.equal(r.budget_spent, true);
  assert.equal(r.retried, 2, 'it stopped when the budget ran out, not when the attempts did');
  assert.match(r.why, /retry budget is spent/);
  assert.equal(budget.left(), 0);
});

await check('the IBM adapter retries a busy queue, and reports what it cost', async () => {
  let calls = 0;
  const fetchStub = async (url) => {
    if (String(url).includes('iam.cloud.ibm.com')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'token', expires_in: 3600 }), headers: { get: () => null } };
    }
    calls += 1;
    if (calls < 3) return { ok: false, status: 503, json: async () => ({ errors: [{ message: 'busy' }] }), headers: { get: (h) => (h === 'retry-after' ? '2' : null) } };
    return { ok: true, status: 200, json: async () => ({ devices: ['ibm_test'] }), headers: { get: () => null } };
  };
  const waited = [];
  const ibm = createIbm({
    settings: { ibm: { apiKey: 'k'.repeat(20), instanceCrn: 'crn:v1:bluemix:public:quantum-computing:us-east:a/x:y::' } },
    fetch: fetchStub, store: memoryStore(), sleep: async (ms) => { waited.push(ms); },
    retry: { attempts: 4, baseMs: 50, jitter: 'none' },
  });
  const payload = await ibm.api('/backends');
  assert.deepEqual(payload, { devices: ['ibm_test'] });
  assert.equal(calls, 3, 'two 503s then the answer');
  assert.deepEqual(waited, [2000, 2000], "the provider's Retry-After was obeyed");
  const info = ibm.retries();
  assert.equal(info.last.attempts, 3);
  assert.equal(info.last.retried, 2);
  assert.match(info.last.summary, /succeeded on attempt 3/);
  assert.equal(info.budget.spent, 2, 'both retries came out of the shared budget: ' + JSON.stringify(info.budget));
  assert.ok(info.budget.left > 0 && /retries per/.test(info.budget.rule), JSON.stringify(info.budget));

  // a refused key is not retried: it would be refused again
  let keyCalls = 0;
  const refusing = createIbm({
    settings: { ibm: { apiKey: 'k'.repeat(20), instanceCrn: 'crn:v1:bluemix:public:quantum-computing:us-east:a/x:y::' } },
    fetch: async (url) => {
      if (String(url).includes('iam.cloud.ibm.com')) return { ok: true, status: 200, json: async () => ({ access_token: 't', expires_in: 3600 }), headers: { get: () => null } };
      keyCalls += 1;
      return { ok: false, status: 403, json: async () => ({ errors: [{ message: 'not allowed' }] }), headers: { get: () => null } };
    },
    store: memoryStore(), sleep: async () => {}, retry: { attempts: 4, baseMs: 10, jitter: 'none' },
  });
  await assert.rejects(() => refusing.api('/backends'), /refused the request|403/);
  assert.equal(keyCalls, 1, 'a 403 must be raised at once');
});

console.log(failures ? `${failures} contract and retry checks failed` : 'all 7 contract and retry checks passed');
process.exitCode = failures ? 1 : 0;
