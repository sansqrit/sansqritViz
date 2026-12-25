/**
 * One runtime, two modes, the same contracts.
 *
 * The review found three things tangled together: a drawing where a gateway and a load balancer are
 * always present, a local library and a service that had drifted into different shapes, and logs
 * that could not say what a run cost or what it left behind. They are one problem. If local and
 * service are two code paths, they will disagree, and the disagreement will show up as a result
 * that cannot be reproduced on the other side.
 *
 * So there is one path here. A request is checked, planned, run and answered through the same
 * functions in both modes. What service mode adds is not a second implementation but three things
 * around the same core:
 *
 *   an access boundary   a key names a tenant; without one, nothing runs
 *   a queue              work is taken by workers, leased, retried, and can be cancelled
 *   quotas               a tenant can use what it was given and no more
 *
 * Local mode has none of those, on purpose: in this process there is nobody to keep apart, nothing
 * to queue for, and a quota would only be a limit on yourself. The contracts do not change, and
 * the test for that is simple — the same request gives the same Result shape either way.
 *
 * Every line the runtime logs carries the tenant, the request, what it cost, and the artifacts it
 * produced. A log line without those cannot answer the question people actually ask of a log,
 * which is "what did this cost and where is the file".
 */
import crypto from 'node:crypto';
import { must, check, versions } from './types.js';

const now = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
const hash = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value ?? null)).digest('hex').slice(0, 16);

export const ERRORS = {
  NO_KEY: 'no_key',
  UNKNOWN_FUNCTION: 'unknown_function',
  OVER_QUOTA: 'over_quota',
  CANNOT_MEET: 'cannot_meet_what_was_asked',
  FAILED: 'function_failed',
  NOT_FOUND: 'not_found',
};

/**
 * The log, which is also the trace.
 *
 * Every record carries tenant, request, cost and artifacts, because those are the four questions
 * asked of a log afterwards. Records are kept in memory here and handed to `sink` as they are made,
 * so a service can send them on to whatever it uses without this file knowing about it.
 */
export function createLog({ sink = null, keep = 500 } = {}) {
  const records = [];
  const write = (record) => {
    const full = {
      at: now(),
      tenant: record.tenant ?? null,
      request: record.request ?? null,
      span: record.span || 'runtime',
      event: record.event,
      mode: record.mode ?? null,
      cost: { milliseconds: 0, shots: 0, money: 0, ...(record.cost || {}) },
      artifacts: record.artifacts || [],
      detail: record.detail || {},
    };
    records.push(full);
    while (records.length > keep) records.shift();
    if (sink) sink(full);
    return full;
  };
  return {
    write,
    all: () => records.slice(),
    /** Every record has the four fields a log is asked for afterwards. */
    complete: () => records.every((r) => r.tenant !== null && r.request !== null && r.cost && typeof r.cost.milliseconds === 'number' && Array.isArray(r.artifacts)),
    /** What one tenant spent, added up from the records rather than counted separately. */
    spentBy: (tenant) => records.filter((r) => r.tenant === tenant).reduce((total, r) => ({
      milliseconds: total.milliseconds + (r.cost.milliseconds || 0),
      shots: total.shots + (r.cost.shots || 0),
      money: total.money + (r.cost.money || 0),
      records: total.records + 1,
    }), { milliseconds: 0, shots: 0, money: 0, records: 0 }),
    artifactsOf: (tenant) => records.filter((r) => r.tenant === tenant).flatMap((r) => r.artifacts),
  };
}

/**
 * Build the runtime.
 *
 * @param {object} options
 *   mode      'local' (in this process) or 'service' (across an access boundary, with a queue)
 *   functions FunctionManifest objects, by name
 *   run       (name, args, context) → the answer, or a thrown Error
 *   keys      service mode only: key → { tenant, quota }
 *   quotas    service mode only: tenant → { calls, milliseconds, shots }
 */
export function createRuntime({ mode = 'local', functions = {}, run, keys = {}, quotas = {}, log = createLog(), tenant: localTenant = 'local', clock = Date.now } = {}) {
  if (!['local', 'service'].includes(mode)) throw new Error(`mode is "local" or "service", not "${mode}"`);
  if (typeof run !== 'function') throw new Error('createRuntime needs a run function');
  const used = new Map();                 // tenant → { calls, milliseconds, shots }
  const answered = new Map();             // idempotency key → Result
  const queue = [];                       // service mode only
  const jobs = new Map();

  const spend = (tenant, cost) => {
    const soFar = used.get(tenant) || { calls: 0, milliseconds: 0, shots: 0 };
    const next = { calls: soFar.calls + 1, milliseconds: soFar.milliseconds + (cost.milliseconds || 0), shots: soFar.shots + (cost.shots || 0) };
    used.set(tenant, next);
    return next;
  };

  const overQuota = (tenant) => {
    if (mode !== 'service') return null;   // there is nobody to keep apart from in this process
    const quota = quotas[tenant];
    if (!quota) return null;
    const soFar = used.get(tenant) || { calls: 0, milliseconds: 0, shots: 0 };
    for (const field of ['calls', 'milliseconds', 'shots']) {
      if (quota[field] !== undefined && soFar[field] >= quota[field]) {
        return { field, used: soFar[field], allowed: quota[field] };
      }
    }
    return null;
  };

  /** Who is asking. In local mode, you are; in service mode, a key says so or nothing runs. */
  function whoIsAsking(key) {
    if (mode === 'local') return { tenant: localTenant, through: 'in-process: there is no boundary to cross' };
    const found = keys[key];
    if (!found) return null;
    return { tenant: found.tenant, through: 'the access boundary' };
  }

  const fail = (tenant, request, code, message, extra = {}) => must('Error', {
    tenant, at: now(), code, message, retryable: Boolean(extra.retryable), ...(extra.retryAfterMs ? { retryAfterMs: extra.retryAfterMs } : {}),
    where: `runtime (${mode} mode)`, details: { request, ...(extra.details || {}) },
  });

  /** What will be done, by what, and why — before anything runs. */
  function plan(request) {
    must('ExecutionRequest', request);
    const manifest = functions[request.function];
    if (!manifest) return { ok: false, error: fail(request.tenant, request.id, ERRORS.UNKNOWN_FUNCTION, `There is no function called "${request.function}". There are: ${Object.keys(functions).join(', ') || 'none'}.`) };
    const accept = request.accept || {};
    const exactness = manifest.exactness || 'exact';
    if (accept.exactness && accept.exactness !== 'any' && accept.exactness !== exactness) {
      return {
        ok: false,
        error: fail(request.tenant, request.id, ERRORS.CANNOT_MEET,
          `${request.function} gives an ${exactness} answer and the request will only accept an ${accept.exactness} one. Nothing was run and nothing was downgraded quietly.`,
          { details: { wanted: accept.exactness, gives: exactness } }),
      };
    }
    if (accept.maxCost !== undefined && manifest.cost && manifest.cost.typical !== undefined && manifest.cost.typical > accept.maxCost) {
      return {
        ok: false,
        error: fail(request.tenant, request.id, ERRORS.CANNOT_MEET,
          `${request.function} usually costs ${manifest.cost.typical} ${manifest.cost.unit} and the request allows ${accept.maxCost}.`,
          { details: { typical: manifest.cost.typical, allowed: accept.maxCost, measured: manifest.cost.measured } }),
      };
    }
    const alternatives = Object.values(functions)
      .filter((f) => f.name !== manifest.name && f.answers === manifest.answers && manifest.answers)
      .map((f) => ({ method: f.name, why_not: `${f.name} gives an ${f.exactness || 'exact'} answer at about ${f.cost ? f.cost.typical : 'an unmeasured cost'} ${f.cost ? f.cost.unit : ''}`.trim() }));
    return {
      ok: true,
      plan: must('Plan', {
        tenant: request.tenant, at: now(), id: newId('plan'), for: request.id,
        method: manifest.name,
        because: manifest.why || `${manifest.name} is the function the request asked for, and what it was asked to accept allows it`,
        alternatives,
        exactness,
        estimate: { ...(manifest.cost && manifest.cost.typical !== undefined ? { cost: manifest.cost.typical } : {}), unit: manifest.cost ? manifest.cost.unit : 'none', measured: Boolean(manifest.cost && manifest.cost.measured) },
        mode,
      }),
    };
  }

  /** Do the work, and answer with a Result that carries its passport. */
  async function execute(request, { key = null } = {}) {
    const asking = whoIsAsking(key);
    if (!asking) return { ok: false, error: fail(request.tenant || 'unknown', request.id, ERRORS.NO_KEY, 'This call needs a key. In service mode a key is what names the tenant, and nothing runs without one.') };
    // the key decides the tenant, not the body: a request cannot ask to be someone else
    const tenant = asking.tenant;
    const asked = { ...request, tenant };
    const problems = check('ExecutionRequest', asked);
    if (problems.length) return { ok: false, error: fail(tenant, request.id, 'bad_request', `The request does not hold: ${problems.join('; ')}`) };

    if (asked.idempotencyKey) {
      const already = answered.get(`${tenant}|${asked.idempotencyKey}`);
      if (already) {
        log.write({ tenant, request: asked.id, event: 'answered from the first run', mode, cost: { milliseconds: 0 }, artifacts: already.passport.artifacts, detail: { idempotencyKey: asked.idempotencyKey } });
        return { ok: true, result: already, repeated: true };
      }
    }

    const over = overQuota(tenant);
    if (over) {
      log.write({ tenant, request: asked.id, event: 'refused: over quota', mode, cost: {}, artifacts: [], detail: over });
      return { ok: false, error: fail(tenant, asked.id, ERRORS.OVER_QUOTA, `${tenant} has used ${over.used} of ${over.allowed} ${over.field}.`, { retryable: true, details: over }) };
    }

    const made = plan(asked);
    if (!made.ok) {
      log.write({ tenant, request: asked.id, event: `refused: ${made.error.code}`, mode, cost: {}, artifacts: [], detail: { message: made.error.message } });
      return made;
    }
    log.write({ tenant, request: asked.id, span: 'plan', event: `planned ${made.plan.method}`, mode, cost: {}, artifacts: [], detail: { because: made.plan.because, exactness: made.plan.exactness } });

    const started = clock();
    let value, failure = null;
    try { value = await run(asked.function, asked.arguments, { tenant, mode, request: asked.id }); }
    catch (e) { failure = e; }
    const milliseconds = clock() - started;
    const manifest = functions[asked.function];
    const artifact = newId('artifact');
    const cost = { milliseconds, shots: (asked.arguments && asked.arguments.shots) || 0, money: 0 };
    spend(tenant, cost);

    if (failure) {
      log.write({ tenant, request: asked.id, span: 'run', event: 'failed', mode, cost, artifacts: [], detail: { message: String(failure.message || failure) } });
      return { ok: false, error: fail(tenant, asked.id, ERRORS.FAILED, String(failure.message || failure), { retryable: Boolean(failure.retryable), details: { method: made.plan.method } }) };
    }

    const passport = must('EvidencePassport', {
      tenant, at: now(), id: newId('passport'),
      inputs: [{ name: `arguments of ${asked.function}`, hash: hash(asked.arguments) }],
      versions: { ...versions(), function: manifest.version, mode },
      seeds: asked.arguments && asked.arguments.seed !== undefined ? [Number(asked.arguments.seed)] : [],
      cost,
      artifacts: [artifact],
      claims: [`${asked.function} ran and gave an ${made.plan.exactness} answer`],
      caveats: made.plan.exactness === 'exact' ? [] : ['This answer is not exact; the uncertainty beside it says of what kind.'],
    });
    const result = must('Result', {
      tenant, at: now(), id: newId('result'), for: asked.id, ok: true, value,
      exactness: made.plan.exactness,
      uncertainty: manifest.uncertainty || { kind: made.plan.exactness === 'exact' ? 'none' : 'model', about: 'as the method reports it' },
      passport,
    });
    if (asked.idempotencyKey) answered.set(`${tenant}|${asked.idempotencyKey}`, result);
    log.write({ tenant, request: asked.id, span: 'run', event: 'succeeded', mode, cost, artifacts: [artifact], detail: { method: made.plan.method } });
    return { ok: true, result, plan: made.plan };
  }

  /**
   * Service mode only: put the work on the queue and let a worker take it. The Job it returns has
   * the same shape the in-process path would give, which is the point.
   */
  function submit(request, { key = null } = {}) {
    if (mode !== 'service') throw new Error('There is no queue in local mode: the work runs in this process. That is the difference between the modes.');
    const asking = whoIsAsking(key);
    if (!asking) return { ok: false, error: fail(request.tenant || 'unknown', request.id, ERRORS.NO_KEY, 'This call needs a key.') };
    const job = must('Job', { tenant: asking.tenant, at: now(), id: newId('job'), state: 'queued', function: request.function, attempts: 0, request: request.id });
    jobs.set(job.id, { job, request: { ...request, tenant: asking.tenant }, key });
    queue.push(job.id);
    log.write({ tenant: asking.tenant, request: request.id, span: 'queue', event: 'queued', mode, cost: {}, artifacts: [], detail: { job: job.id, depth: queue.length } });
    return { ok: true, job };
  }

  /** A worker takes the next job and runs it. */
  async function work({ worker = 'worker-1', leaseMs = 30000 } = {}) {
    if (mode !== 'service') throw new Error('Workers belong to service mode.');
    const id = queue.shift();
    if (!id) return { ok: true, idle: true };
    const held = jobs.get(id);
    held.job = must('Job', { ...held.job, state: 'running', attempts: held.job.attempts + 1, worker, leaseUntil: new Date(clock() + leaseMs).toISOString(), at: now() });
    const out = await execute(held.request, { key: held.key });
    held.job = must('Job', { ...held.job, state: out.ok ? 'succeeded' : 'failed', at: now() });
    held.result = out.ok ? out.result : null;
    held.error = out.ok ? null : out.error;
    return { ok: out.ok, job: held.job, result: held.result, error: held.error };
  }

  const jobState = (id) => (jobs.get(id) ? jobs.get(id).job : null);
  const resultOf = (id) => (jobs.get(id) ? jobs.get(id).result : null);

  return {
    mode,
    /** What this mode has around the core. Local mode is honest about having nothing. */
    shape: () => ({
      mode,
      accessBoundary: mode === 'service',
      queue: mode === 'service',
      workers: mode === 'service',
      quotas: mode === 'service',
      inProcess: mode === 'local',
      about: mode === 'local'
        ? 'Local mode calls the engine in this process. There is no gateway, no queue and no quota, because there is nobody to keep apart and nothing to queue behind.'
        : 'Service mode puts an access boundary, a queue, workers and per-tenant quotas around the same core. The contracts are the same ones local mode uses.',
    }),
    contracts: versions,
    plan,
    execute,
    submit,
    work,
    jobState,
    resultOf,
    queueDepth: () => queue.length,
    usedBy: (tenant) => used.get(tenant) || { calls: 0, milliseconds: 0, shots: 0 },
    log,
  };
}
