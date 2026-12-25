/**
 * The job manager: what happens to a piece of work between asking for it and getting it back.
 *
 * Most of this file is about failure, because that is where job systems are actually judged. A
 * worker that dies holding a job must not take the job with it. A job retried after a crash must
 * not run twice when running twice costs money. A job that will never succeed must stop being
 * retried and go somewhere a person can look at it. A cancel must mean something while the work is
 * already running. None of that is exotic, and all of it has to be written down somewhere.
 *
 * The state machine, in full:
 *
 *   queued ──claim──> running ──succeed──> succeeded
 *     ^                  │
 *     │                  ├──fail (retryable, attempts left)──> queued, after a backoff
 *     │                  ├──fail (not retryable, or out of attempts)──> dead_letter
 *     │                  ├──lease expires (the worker vanished)──> queued, or dead_letter
 *     │                  ├──timeout──> dead_letter, with E_TIMED_OUT
 *     └──────────────────┴──cancel──> cancelled
 *
 * Everything is in one SQLite file, which is the honest local answer: it survives a restart, it
 * handles two processes at once, and it needs nothing installed. A service deployment would put
 * the same contract over a real queue; the states and the error codes would not change, which is
 * the point of writing them down here.
 *
 * The result cache is keyed by tenant, the hash of the input, and the versions of the engine and
 * the code that produced it. A different tenant asking the same question gets its own run: a cache
 * is not a place for one customer's results to leak into another's answer.
 */
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Error codes a caller may depend on. They do not change meaning between versions. */
export const ERRORS = Object.freeze({
  NOT_FOUND: 'E_NOT_FOUND',
  BAD_STATE: 'E_BAD_STATE',
  LEASE_LOST: 'E_LEASE_LOST',
  TIMED_OUT: 'E_TIMED_OUT',
  CANCELLED: 'E_CANCELLED',
  DEAD_LETTERED: 'E_DEAD_LETTERED',
  TENANT_MISMATCH: 'E_TENANT_MISMATCH',
  BAD_REQUEST: 'E_BAD_REQUEST',
});

export const STATES = Object.freeze(['queued', 'running', 'succeeded', 'cancelled', 'dead_letter']);

/** The legal moves, so an illegal one is a reported error and not a quietly broken record. */
const TRANSITIONS = Object.freeze({
  queued: ['running', 'cancelled', 'dead_letter'],
  running: ['succeeded', 'queued', 'cancelled', 'dead_letter'],
  succeeded: [],
  cancelled: [],
  dead_letter: ['queued'],      // only by an explicit replay, never on its own
});

export class JobError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'JobError'; this.code = code; this.details = details; }
}

const sha256 = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

/** A stable hash of a request: the same question asked twice hashes the same, whatever the key order. */
export function inputHash(payload) {
  const canonical = (v) => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
    return v;
  };
  return sha256(canonical(payload));
}

/**
 * Open (or create) a job store.
 * @param {string} file the SQLite file, or ':memory:'
 * @param {{now?: Function, maxAttempts?: number, backoffMs?: number}} options
 */
export function openJobs(file, { now = () => Date.now(), maxAttempts = 3, backoffMs = 1000 } = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 4000; PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
      state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL,
      idempotency_key TEXT, input_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, run_after INTEGER NOT NULL DEFAULT 0,
      timeout_ms INTEGER, started_at INTEGER,
      worker TEXT, lease_expires INTEGER, cancel_requested INTEGER NOT NULL DEFAULT 0,
      result TEXT, error_code TEXT, error_message TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS jobs_idem ON jobs (tenant, idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS jobs_queue ON jobs (state, run_after);
    CREATE TABLE IF NOT EXISTS job_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, at INTEGER NOT NULL,
      from_state TEXT, to_state TEXT NOT NULL, why TEXT, worker TEXT
    );
    CREATE TABLE IF NOT EXISTS results (
      key TEXT PRIMARY KEY, tenant TEXT NOT NULL, kind TEXT NOT NULL, input_hash TEXT NOT NULL,
      versions TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL, job_id TEXT
    );
    CREATE INDEX IF NOT EXISTS results_tenant ON results (tenant, kind, input_hash);
  `);

  const q = (sql) => db.prepare(sql);
  const row = (id) => q('SELECT * FROM jobs WHERE id = ?').get(id);
  const note = (id, from, to, why, worker) => q('INSERT INTO job_events (job_id, at, from_state, to_state, why, worker) VALUES (?,?,?,?,?,?)').run(id, now(), from, to, why ?? null, worker ?? null);
  const plain = (r) => (r ? { ...r, payload: JSON.parse(r.payload), result: r.result ? JSON.parse(r.result) : null, cancel_requested: Boolean(r.cancel_requested) } : null);

  function move(id, to, why, worker) {
    const r = row(id);
    if (!r) throw new JobError(ERRORS.NOT_FOUND, `there is no job ${id}`);
    if (!TRANSITIONS[r.state].includes(to)) throw new JobError(ERRORS.BAD_STATE, `a job that is ${r.state} cannot become ${to}`, { id, from: r.state, to });
    note(id, r.state, to, why, worker);
    return r;
  }

  /** Ask for a piece of work. The same idempotency key never queues twice. */
  function submit({ tenant, kind, payload, idempotencyKey = null, timeoutMs = null, maxAttempts: attempts = maxAttempts }) {
    if (!tenant || !kind) throw new JobError(ERRORS.BAD_REQUEST, 'a job needs a tenant and a kind');
    if (idempotencyKey) {
      const already = q('SELECT * FROM jobs WHERE tenant = ? AND idempotency_key = ?').get(tenant, idempotencyKey);
      if (already) return { ...plain(already), reused: true, reason: 'a job with this idempotency key was already submitted, so it was not submitted again' };
    }
    const id = sha256(`${tenant}|${kind}|${idempotencyKey || Math.random()}|${now()}|${inputHash(payload)}`).slice(0, 24);
    const at = now();
    q(`INSERT INTO jobs (id, tenant, kind, payload, state, attempts, max_attempts, idempotency_key, input_hash, created_at, updated_at, run_after, timeout_ms)
       VALUES (?,?,?,?,'queued',0,?,?,?,?,?,0,?)`).run(id, tenant, kind, JSON.stringify(payload ?? null), attempts, idempotencyKey, inputHash(payload), at, at, timeoutMs);
    note(id, null, 'queued', 'submitted');
    return { ...plain(row(id)), reused: false };
  }

  /**
   * Take the next job, with a lease. The lease is the promise that if this worker goes quiet, the
   * job comes back rather than being lost.
   */
  function claim({ worker, leaseMs = 30000, kinds = null } = {}) {
    if (!worker) throw new JobError(ERRORS.BAD_REQUEST, 'a claim needs a worker name, so a lost lease can be traced');
    const at = now();
    const where = kinds && kinds.length ? ` AND kind IN (${kinds.map(() => '?').join(',')})` : '';
    db.exec('BEGIN IMMEDIATE');
    try {
      const next = q(`SELECT * FROM jobs WHERE state = 'queued' AND run_after <= ?${where} ORDER BY created_at LIMIT 1`).get(at, ...(kinds || []));
      if (!next) { db.exec('COMMIT'); return null; }
      q("UPDATE jobs SET state = 'running', worker = ?, lease_expires = ?, attempts = attempts + 1, started_at = ?, updated_at = ? WHERE id = ?")
        .run(worker, at + leaseMs, at, at, next.id);
      note(next.id, 'queued', 'running', `claimed by ${worker}`, worker);
      db.exec('COMMIT');
      return plain(row(next.id));
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  /** Still working: push the lease out. A worker that stops doing this loses the job. */
  function renew(id, worker, leaseMs = 30000) {
    const r = row(id);
    if (!r) throw new JobError(ERRORS.NOT_FOUND, `there is no job ${id}`);
    if (r.state !== 'running' || r.worker !== worker) throw new JobError(ERRORS.LEASE_LOST, `job ${id} is no longer held by ${worker}`, { state: r.state, held_by: r.worker });
    q('UPDATE jobs SET lease_expires = ?, updated_at = ? WHERE id = ?').run(now() + leaseMs, now(), id);
    return plain(row(id));
  }

  /** Has somebody asked for this to stop? A long job is expected to check. */
  const shouldStop = (id) => Boolean(row(id)?.cancel_requested);

  /** Done. The result is stored, and cached under the tenant it belongs to. */
  function succeed(id, worker, result, { versions = {}, cache = true } = {}) {
    const r = row(id);
    if (!r) throw new JobError(ERRORS.NOT_FOUND, `there is no job ${id}`);
    if (r.state !== 'running' || r.worker !== worker) throw new JobError(ERRORS.LEASE_LOST, `job ${id} is not held by ${worker}`, { state: r.state, held_by: r.worker });
    move(id, 'succeeded', 'finished', worker);
    q("UPDATE jobs SET state = 'succeeded', result = ?, updated_at = ?, lease_expires = NULL WHERE id = ?").run(JSON.stringify(result ?? null), now(), id);
    if (cache) putCache({ tenant: r.tenant, kind: r.kind, payload: JSON.parse(r.payload), versions, result, jobId: id });
    return plain(row(id));
  }

  /** Not done. Retryable and with attempts left means back to the queue after a wait; otherwise the
   *  dead-letter queue, which exists so that a person can look rather than a loop can spin. */
  function fail(id, worker, { code = 'E_UNKNOWN', message = '', retryable = true } = {}) {
    const r = row(id);
    if (!r) throw new JobError(ERRORS.NOT_FOUND, `there is no job ${id}`);
    if (r.state !== 'running' || r.worker !== worker) throw new JobError(ERRORS.LEASE_LOST, `job ${id} is not held by ${worker}`, { state: r.state, held_by: r.worker });
    const canRetry = retryable && r.attempts < r.max_attempts;
    const to = canRetry ? 'queued' : 'dead_letter';
    const wait = backoffMs * 2 ** Math.max(0, r.attempts - 1);
    move(id, to, canRetry ? `attempt ${r.attempts} failed (${code}); trying again in ${wait} ms` : `gave up after ${r.attempts} attempt${r.attempts === 1 ? '' : 's'}: ${code}`, worker);
    q('UPDATE jobs SET state = ?, error_code = ?, error_message = ?, worker = NULL, lease_expires = NULL, run_after = ?, updated_at = ? WHERE id = ?')
      .run(to, code, String(message).slice(0, 500), canRetry ? now() + wait : 0, now(), id);
    return plain(row(id));
  }

  /** Stop it. Queued means it never runs; running means the worker is asked to stop. */
  function cancel(id, { tenant = null, why = 'cancelled by request' } = {}) {
    const r = row(id);
    if (!r) throw new JobError(ERRORS.NOT_FOUND, `there is no job ${id}`);
    if (tenant && r.tenant !== tenant) throw new JobError(ERRORS.TENANT_MISMATCH, 'that job belongs to another tenant');
    if (r.state === 'queued') {
      move(id, 'cancelled', why);
      q("UPDATE jobs SET state = 'cancelled', error_code = ?, error_message = ?, updated_at = ? WHERE id = ?").run(ERRORS.CANCELLED, why, now(), id);
      return { ...plain(row(id)), stopped: 'before it started' };
    }
    if (r.state === 'running') {
      q('UPDATE jobs SET cancel_requested = 1, updated_at = ? WHERE id = ?').run(now(), id);
      note(id, 'running', 'running', 'cancel requested');
      return { ...plain(row(id)), stopped: 'asked to stop; the worker decides when it can' };
    }
    throw new JobError(ERRORS.BAD_STATE, `a job that is ${r.state} cannot be cancelled`, { state: r.state });
  }

  /** The worker acknowledges a cancel it was asked for. */
  function stopped(id, worker) {
    const r = row(id);
    if (!r) throw new JobError(ERRORS.NOT_FOUND, `there is no job ${id}`);
    if (r.state !== 'running' || r.worker !== worker) throw new JobError(ERRORS.LEASE_LOST, `job ${id} is not held by ${worker}`);
    move(id, 'cancelled', 'the worker stopped as asked', worker);
    q("UPDATE jobs SET state = 'cancelled', error_code = ?, error_message = 'stopped as asked', lease_expires = NULL, updated_at = ? WHERE id = ?").run(ERRORS.CANCELLED, now(), id);
    return plain(row(id));
  }

  /**
   * The housekeeping pass: leases that have expired, and jobs that have run longer than they were
   * allowed. Nothing here happens on a timer of its own — a caller runs it, which keeps the thing
   * predictable and testable.
   */
  function sweep() {
    const at = now();
    const requeued = [];
    const dead = [];
    const timedOut = [];
    for (const r of q("SELECT * FROM jobs WHERE state = 'running'").all()) {
      const overTime = r.timeout_ms && r.started_at && at - r.started_at > r.timeout_ms;
      const lost = r.lease_expires && at > r.lease_expires;
      if (overTime) {
        move(r.id, 'dead_letter', `ran longer than its ${r.timeout_ms} ms timeout`, r.worker);
        q('UPDATE jobs SET state = ?, error_code = ?, error_message = ?, worker = NULL, lease_expires = NULL, updated_at = ? WHERE id = ?')
          .run('dead_letter', ERRORS.TIMED_OUT, `ran longer than its ${r.timeout_ms} ms timeout`, at, r.id);
        timedOut.push(r.id);
      } else if (lost) {
        const canRetry = r.attempts < r.max_attempts;
        const to = canRetry ? 'queued' : 'dead_letter';
        move(r.id, to, `the lease held by ${r.worker} expired`, r.worker);
        q('UPDATE jobs SET state = ?, worker = NULL, lease_expires = NULL, run_after = ?, error_code = ?, error_message = ?, updated_at = ? WHERE id = ?')
          .run(to, canRetry ? at + backoffMs : 0, ERRORS.LEASE_LOST, `the worker ${r.worker} stopped renewing its lease`, at, r.id);
        (canRetry ? requeued : dead).push(r.id);
      }
    }
    return { requeued, dead_lettered: dead.concat(timedOut), timed_out: timedOut, at };
  }

  /** Put a dead-lettered job back, once somebody has decided why it failed. */
  function replay(id, { why = 'replayed by hand', resetAttempts = true } = {}) {
    const r = row(id);
    if (!r) throw new JobError(ERRORS.NOT_FOUND, `there is no job ${id}`);
    if (r.state !== 'dead_letter') throw new JobError(ERRORS.BAD_STATE, 'only a dead-lettered job can be replayed', { state: r.state });
    move(id, 'queued', why);
    q("UPDATE jobs SET state = 'queued', attempts = ?, run_after = 0, error_code = NULL, error_message = NULL, updated_at = ? WHERE id = ?")
      .run(resetAttempts ? 0 : r.attempts, now(), id);
    return plain(row(id));
  }

  // ── the result cache, which belongs to one tenant at a time ──────────────────────────────────
  const cacheKey = ({ tenant, kind, payload, versions = {} }) =>
    sha256([tenant, kind, inputHash(payload), inputHash(versions)].join('|'));

  function putCache({ tenant, kind, payload, versions = {}, result, jobId = null }) {
    const key = cacheKey({ tenant, kind, payload, versions });
    q('INSERT OR REPLACE INTO results (key, tenant, kind, input_hash, versions, result, at, job_id) VALUES (?,?,?,?,?,?,?,?)')
      .run(key, tenant, kind, inputHash(payload), JSON.stringify(versions), JSON.stringify(result ?? null), now(), jobId);
    return key;
  }

  /** A hit only for the same tenant, the same input and the same versions. Anything else is a miss. */
  function cached({ tenant, kind, payload, versions = {} }) {
    const key = cacheKey({ tenant, kind, payload, versions });
    const hit = q('SELECT * FROM results WHERE key = ?').get(key);
    if (!hit) return { hit: false, key, why: 'nothing has been stored for this tenant, input and version together' };
    if (hit.tenant !== tenant) return { hit: false, key, why: 'a stored result belongs to another tenant and is never reused across tenants' };
    return { hit: true, key, result: JSON.parse(hit.result), at: hit.at, from_job: hit.job_id };
  }

  /** Throw away what a version change invalidates, naming what went and why. */
  function invalidate({ tenant = null, kind = null, versions = null } = {}) {
    const rows = q('SELECT key, tenant, kind, versions FROM results').all();
    const gone = rows.filter((r) => (tenant === null || r.tenant === tenant) && (kind === null || r.kind === kind)
      && (versions === null || r.versions !== JSON.stringify(versions)));
    for (const r of gone) q('DELETE FROM results WHERE key = ?').run(r.key);
    return { removed: gone.length, kept: rows.length - gone.length, rule: 'a cached result survives only while the tenant, the input and every version behind it are unchanged' };
  }

  return {
    submit, claim, renew, succeed, fail, cancel, stopped, sweep, replay, shouldStop,
    get: (id, { tenant = null } = {}) => {
      const r = plain(row(id));
      if (!r) throw new JobError(ERRORS.NOT_FOUND, `there is no job ${id}`);
      if (tenant && r.tenant !== tenant) throw new JobError(ERRORS.TENANT_MISMATCH, 'that job belongs to another tenant');
      return r;
    },
    list: ({ tenant = null, state = null, limit = 100 } = {}) => q(
      `SELECT * FROM jobs WHERE (? IS NULL OR tenant = ?) AND (? IS NULL OR state = ?) ORDER BY created_at DESC LIMIT ?`,
    ).all(tenant, tenant, state, state, limit).map(plain),
    deadLetters: (tenant = null) => q("SELECT * FROM jobs WHERE state = 'dead_letter' AND (? IS NULL OR tenant = ?) ORDER BY updated_at DESC").all(tenant, tenant).map(plain),
    history: (id) => q('SELECT * FROM job_events WHERE job_id = ? ORDER BY id').all(id).map((e) => ({ ...e })),
    stats: () => Object.fromEntries(STATES.map((s) => [s, q('SELECT COUNT(*) AS n FROM jobs WHERE state = ?').get(s).n])),
    cache: { key: cacheKey, put: putCache, get: cached, invalidate },
    states: () => ({ states: STATES, transitions: TRANSITIONS, errors: ERRORS }),
    close: () => db.close(),
  };
}
