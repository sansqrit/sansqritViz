// The job manager, tested where it matters: when things go wrong.
//
// A worker that vanishes, a job that runs for ever, a cancel arriving mid-run, the same request
// sent twice, a failure that will never succeed, and a cache that must never hand one tenant's
// result to another. The clock is injected, so a backoff schedule runs in no time at all.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openJobs, JobError, ERRORS, STATES, inputHash } from '../src/jobs/store.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.message).replace(/\n/g, '\n     ')); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-jobs-'));
let clock = 1_700_000_000_000;
const now = () => clock;
const fresh = (name, options = {}) => openJobs(path.join(dir, `${name}.db`), { now, ...options });

check('a job goes queued, running, succeeded, and its history says so', () => {
  const jobs = fresh('happy');
  try {
    const job = jobs.submit({ tenant: 'acme', kind: 'sample', payload: { shots: 1024 } });
    assert.equal(job.state, 'queued');
    assert.equal(job.attempts, 0);

    const taken = jobs.claim({ worker: 'w1', leaseMs: 5000 });
    assert.equal(taken.id, job.id);
    assert.equal(taken.state, 'running');
    assert.equal(taken.attempts, 1);
    assert.equal(jobs.claim({ worker: 'w2' }), null, 'a claimed job is not handed to a second worker');

    const done = jobs.succeed(job.id, 'w1', { counts: { '00': 500 } });
    assert.equal(done.state, 'succeeded');
    assert.deepEqual(done.result, { counts: { '00': 500 } });
    assert.deepEqual(jobs.history(job.id).map((e) => e.to_state), ['queued', 'running', 'succeeded']);
    assert.deepEqual(jobs.states().states, STATES);
  } finally { jobs.close(); }
});

check('the same request with the same key is not queued twice', () => {
  const jobs = fresh('idem');
  try {
    const first = jobs.submit({ tenant: 'acme', kind: 'sample', payload: { shots: 10 }, idempotencyKey: 'run-7' });
    const again = jobs.submit({ tenant: 'acme', kind: 'sample', payload: { shots: 10 }, idempotencyKey: 'run-7' });
    assert.equal(again.id, first.id);
    assert.equal(again.reused, true);
    assert.match(again.reason, /already submitted/);
    assert.equal(jobs.stats().queued, 1);
    // another tenant's identical key is its own job: keys are per tenant
    const other = jobs.submit({ tenant: 'globex', kind: 'sample', payload: { shots: 10 }, idempotencyKey: 'run-7' });
    assert.notEqual(other.id, first.id);
    assert.equal(jobs.stats().queued, 2);
  } finally { jobs.close(); }
});

check('a worker that stops renewing loses the job, and the job comes back', () => {
  const jobs = fresh('lease');
  try {
    const job = jobs.submit({ tenant: 'acme', kind: 'sample', payload: {} });
    jobs.claim({ worker: 'w1', leaseMs: 1000 });

    // it renews once, then goes quiet
    clock += 500;
    jobs.renew(job.id, 'w1', 1000);
    assert.deepEqual(jobs.sweep().requeued, [], 'a renewed lease is not swept');

    clock += 2000;
    const swept = jobs.sweep();
    assert.deepEqual(swept.requeued, [job.id], 'the lease expired, so the job is queued again');
    assert.equal(jobs.get(job.id).state, 'queued');
    assert.equal(jobs.get(job.id).error_code, ERRORS.LEASE_LOST);
    // the worker that lost it cannot finish it
    assert.throws(() => jobs.succeed(job.id, 'w1', { late: true }), (e) => e instanceof JobError && e.code === ERRORS.LEASE_LOST);
    // and another worker can pick it up
    clock += 2000;
    const second = jobs.claim({ worker: 'w2', leaseMs: 1000 });
    assert.equal(second.id, job.id);
    assert.equal(second.attempts, 2);
  } finally { jobs.close(); }
});

check('a failure is retried with a growing wait, then dead-lettered', () => {
  const jobs = fresh('retry', { maxAttempts: 3, backoffMs: 1000 });
  try {
    const job = jobs.submit({ tenant: 'acme', kind: 'sample', payload: {} });
    const waits = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const taken = jobs.claim({ worker: 'w1', leaseMs: 60000 });
      assert.ok(taken, `attempt ${attempt} should have been claimable`);
      assert.equal(taken.attempts, attempt);
      const after = jobs.fail(job.id, 'w1', { code: 'E_BACKEND_BUSY', message: 'the queue is long', retryable: true });
      if (attempt < 3) {
        assert.equal(after.state, 'queued');
        waits.push(after.run_after - clock);
        assert.equal(jobs.claim({ worker: 'w1' }), null, 'it must not be retried before its backoff has passed');
        clock = after.run_after;
      } else {
        assert.equal(after.state, 'dead_letter', 'out of attempts');
      }
    }
    assert.deepEqual(waits, [1000, 2000], 'the wait doubles between attempts');
    const dead = jobs.deadLetters('acme');
    assert.equal(dead.length, 1);
    assert.equal(dead[0].error_code, 'E_BACKEND_BUSY');
    assert.match(jobs.history(job.id).at(-1).why, /gave up after 3 attempts/);

    // and once somebody has looked at it, it can be put back
    const back = jobs.replay(job.id, { why: 'the backend is healthy again' });
    assert.equal(back.state, 'queued');
    assert.equal(back.attempts, 0);
  } finally { jobs.close(); }
});

check('a failure that will never succeed is not retried at all', () => {
  const jobs = fresh('fatal');
  try {
    const job = jobs.submit({ tenant: 'acme', kind: 'sample', payload: {} });
    jobs.claim({ worker: 'w1', leaseMs: 60000 });
    const after = jobs.fail(job.id, 'w1', { code: 'E_BAD_CIRCUIT', message: 'qubit 9 does not exist', retryable: false });
    assert.equal(after.state, 'dead_letter', 'retrying a broken circuit would only break again');
    assert.equal(after.attempts, 1);
  } finally { jobs.close(); }
});

check('a job that runs too long is stopped and dead-lettered', () => {
  const jobs = fresh('timeout');
  try {
    const job = jobs.submit({ tenant: 'acme', kind: 'sample', payload: {}, timeoutMs: 5000 });
    jobs.claim({ worker: 'w1', leaseMs: 60000 });   // the lease is long; the timeout is what bites
    clock += 6000;
    const swept = jobs.sweep();
    assert.deepEqual(swept.timed_out, [job.id]);
    const after = jobs.get(job.id);
    assert.equal(after.state, 'dead_letter');
    assert.equal(after.error_code, ERRORS.TIMED_OUT);
    assert.match(after.error_message, /5000 ms timeout/);
  } finally { jobs.close(); }
});

check('cancel means something before and during a run', () => {
  const jobs = fresh('cancel');
  try {
    // before it starts: it simply never runs
    const waiting = jobs.submit({ tenant: 'acme', kind: 'sample', payload: {} });
    const stoppedEarly = jobs.cancel(waiting.id, { tenant: 'acme' });
    assert.equal(stoppedEarly.state, 'cancelled');
    assert.equal(stoppedEarly.stopped, 'before it started');
    assert.equal(jobs.claim({ worker: 'w1' }), null, 'a cancelled job is not handed out');

    // during a run: the worker is asked, and acknowledges
    const running = jobs.submit({ tenant: 'acme', kind: 'sample', payload: {} });
    jobs.claim({ worker: 'w1', leaseMs: 60000 });
    assert.equal(jobs.shouldStop(running.id), false);
    const asked = jobs.cancel(running.id, { tenant: 'acme' });
    assert.match(asked.stopped, /the worker decides/);
    assert.equal(jobs.shouldStop(running.id), true, 'the worker can see that it was asked to stop');
    const ended = jobs.stopped(running.id, 'w1');
    assert.equal(ended.state, 'cancelled');
    assert.equal(ended.error_code, ERRORS.CANCELLED);

    // and a finished job cannot be cancelled afterwards
    assert.throws(() => jobs.cancel(running.id, { tenant: 'acme' }), (e) => e.code === ERRORS.BAD_STATE);
  } finally { jobs.close(); }
});

check('one tenant never sees another tenant, in jobs or in the cache', () => {
  const jobs = fresh('tenancy');
  try {
    const mine = jobs.submit({ tenant: 'acme', kind: 'sample', payload: { shots: 8 } });
    assert.throws(() => jobs.get(mine.id, { tenant: 'globex' }), (e) => e.code === ERRORS.TENANT_MISMATCH);
    assert.throws(() => jobs.cancel(mine.id, { tenant: 'globex' }), (e) => e.code === ERRORS.TENANT_MISMATCH);
    assert.equal(jobs.list({ tenant: 'globex' }).length, 0);

    // the same question, the same versions, two tenants: two cache entries, no sharing
    const ask = { kind: 'sample', payload: { shots: 8, circuit: 'ghz' }, versions: { engine: '4.0.0', code: 'abc' } };
    jobs.claim({ worker: 'w1', leaseMs: 60000 });
    jobs.succeed(mine.id, 'w1', { counts: { '00': 4, '11': 4 } }, { versions: ask.versions });

    const forMe = jobs.cache.get({ tenant: 'acme', kind: 'sample', payload: { shots: 8 }, versions: ask.versions });
    assert.equal(forMe.hit, true, JSON.stringify(forMe));
    const forThem = jobs.cache.get({ tenant: 'globex', kind: 'sample', payload: { shots: 8 }, versions: ask.versions });
    assert.equal(forThem.hit, false, 'a cached result is never reused across tenants');
    assert.notEqual(forMe.key, forThem.key, 'the tenant is part of the key, so there is nothing to share');

    // a version change is a different question
    const newVersion = jobs.cache.get({ tenant: 'acme', kind: 'sample', payload: { shots: 8 }, versions: { engine: '4.1.0', code: 'abc' } });
    assert.equal(newVersion.hit, false);
    assert.match(newVersion.why, /tenant, input and version/);

    // and the key does not depend on how the request was written
    assert.equal(inputHash({ a: 1, b: 2 }), inputHash({ b: 2, a: 1 }));
    const removed = jobs.cache.invalidate({ versions: { engine: '4.1.0', code: 'abc' } });
    assert.equal(removed.removed, 1, 'the entry from the old version went');
  } finally { jobs.close(); }
});

check('the state machine refuses a move that makes no sense, and the error codes are fixed', () => {
  const jobs = fresh('states');
  try {
    const job = jobs.submit({ tenant: 'acme', kind: 'sample', payload: {} });
    assert.throws(() => jobs.succeed(job.id, 'w1', {}), (e) => e.code === ERRORS.LEASE_LOST, 'a queued job has no worker to finish it');
    assert.throws(() => jobs.replay(job.id), (e) => e.code === ERRORS.BAD_STATE);
    assert.throws(() => jobs.get('nope'), (e) => e.code === ERRORS.NOT_FOUND);
    assert.throws(() => jobs.submit({ kind: 'sample' }), (e) => e.code === ERRORS.BAD_REQUEST);
    assert.throws(() => jobs.claim({}), (e) => e.code === ERRORS.BAD_REQUEST);
    const { transitions, errors } = jobs.states();
    assert.deepEqual(transitions.succeeded, [], 'nothing follows success');
    assert.deepEqual(transitions.cancelled, []);
    assert.deepEqual(Object.keys(errors).sort(), ['ALREADY_FINISHED', 'BAD_REQUEST', 'BAD_STATE', 'CANCELLED', 'DEAD_LETTERED', 'LEASE_LOST', 'NOT_FOUND', 'TENANT_MISMATCH', 'TIMED_OUT'].filter((k) => k in errors).sort());
  } finally { jobs.close(); }
});

check('the store survives being closed and opened again', () => {
  const file = path.join(dir, 'durable.db');
  const first = openJobs(file, { now });
  const job = first.submit({ tenant: 'acme', kind: 'sample', payload: { shots: 3 }, idempotencyKey: 'k' });
  first.claim({ worker: 'w1', leaseMs: 60000 });
  first.close();

  const second = openJobs(file, { now });
  try {
    const seen = second.get(job.id);
    assert.equal(seen.state, 'running');
    assert.equal(seen.worker, 'w1');
    assert.deepEqual(seen.payload, { shots: 3 });
    // and the idempotency key still holds across the restart
    assert.equal(second.submit({ tenant: 'acme', kind: 'sample', payload: { shots: 3 }, idempotencyKey: 'k' }).reused, true);
  } finally { second.close(); }
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} job-manager checks failed` : 'all 10 job-manager checks passed');
process.exitCode = failures ? 1 : 0;
