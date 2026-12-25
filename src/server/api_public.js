/**
 * src/server/api_public.js — the API other programs use, under /api/public/v1.
 *
 * This is not the app's own API. It is versioned, it is described by an OpenAPI document served at
 * /api/public/v1/openapi.json, and every call carries a key you create yourself; the browser pages
 * never use it. It still answers on localhost only, like the rest of this server.
 *
 * What it offers: the engine's operations and their shapes, a run that answers at once, a job that
 * runs in the background and can be cancelled, and the artifact a finished job leaves behind, kept
 * under the version of the engine and of this API that made it.
 *
 * What it refuses, before any work starts: a request with no key or a wrong one, a body over the
 * cap, a circuit wider than the cap, more shots than the cap, and an operation that is not in the
 * catalogue. Each refusal says which limit it hit and what the limit is.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const API_VERSION = '1.0.0';

/** The caps a request is measured against. Every one of them is in the OpenAPI document too. */
export const LIMITS = {
  bodyBytes: 4 * 1024 * 1024,
  qubits: 30,
  shots: 1_000_000,
  operationSeconds: 120,
  jobsKept: 200,
  concurrentJobs: 4,
};

class ApiError extends Error { constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; } }

const now = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;

/** Keys are kept hashed: the key itself is shown once, when it is made, and never stored. */
const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');

export function createKeyStore(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { keys: [] }; } };
  const write = (data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data, null, 2)); };
  return {
    list: () => read().keys.map(({ id, name, created, lastUsed, scopes }) => ({ id, name, created, lastUsed, scopes })),
    create(name, scopes = ['read', 'run']) {
      const key = `sqv_${crypto.randomBytes(24).toString('hex')}`;
      const data = read();
      const row = { id: newId('key'), name: String(name || 'unnamed'), created: now(), lastUsed: null, scopes, hash: hashKey(key) };
      data.keys.push(row);
      write(data);
      return { key, id: row.id, name: row.name, scopes, note: 'This is the only time the key is shown. It is kept here only as a hash.' };
    },
    remove(id) { const data = read(); const before = data.keys.length; data.keys = data.keys.filter((k) => k.id !== id); write(data); return before !== data.keys.length; },
    check(key) {
      if (!key) return null;
      const data = read();
      const hash = hashKey(key);
      const row = data.keys.find((k) => crypto.timingSafeEqual(Buffer.from(k.hash, 'hex'), Buffer.from(hash, 'hex')));
      if (!row) return null;
      row.lastUsed = now();
      write(data);
      return { id: row.id, name: row.name, scopes: row.scopes || ['read', 'run'] };
    },
  };
}

/** A tiny schema checker: enough to say plainly which field is wrong, and to be checked against. */
export function validate(schema, value, where = 'body') {
  const problems = [];
  const walk = (s, v, at) => {
    if (s.type === 'object') {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return problems.push(`${at} should be an object`);
      for (const key of s.required || []) if (v[key] === undefined) problems.push(`${at}.${key} is required`);
      for (const [key, sub] of Object.entries(s.properties || {})) if (v[key] !== undefined) walk(sub, v[key], `${at}.${key}`);
      if (s.additionalProperties === false) for (const key of Object.keys(v)) if (!(s.properties || {})[key]) problems.push(`${at}.${key} is not a field this call takes`);
    } else if (s.type === 'array') {
      if (!Array.isArray(v)) return problems.push(`${at} should be a list`);
      if (s.maxItems !== undefined && v.length > s.maxItems) problems.push(`${at} has ${v.length} items; the most is ${s.maxItems}`);
      if (s.items) v.forEach((item, i) => walk(s.items, item, `${at}[${i}]`));
    } else if (s.type === 'integer' || s.type === 'number') {
      if (typeof v !== 'number' || Number.isNaN(v)) return problems.push(`${at} should be a number`);
      if (s.type === 'integer' && !Number.isInteger(v)) problems.push(`${at} should be a whole number`);
      if (s.minimum !== undefined && v < s.minimum) problems.push(`${at} is below the smallest allowed, ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) problems.push(`${at} is above the largest allowed, ${s.maximum}`);
    } else if (s.type === 'string') {
      if (typeof v !== 'string') return problems.push(`${at} should be text`);
      if (s.enum && !s.enum.includes(v)) problems.push(`${at} should be one of ${s.enum.join(', ')}`);
      if (s.maxLength !== undefined && v.length > s.maxLength) problems.push(`${at} is longer than ${s.maxLength} characters`);
    } else if (s.type === 'boolean') {
      if (typeof v !== 'boolean') problems.push(`${at} should be true or false`);
    }
  };
  walk(schema, value, where);
  return problems;
}

const SCHEMAS = {
  RunRequest: {
    type: 'object', required: ['operation'], additionalProperties: false,
    properties: {
      operation: { type: 'string', maxLength: 64, description: 'The name of an engine operation, as /operations lists them' },
      arguments: { type: 'object', description: 'The operation\u2019s own arguments' },
      seconds: { type: 'integer', minimum: 1, maximum: LIMITS.operationSeconds, description: 'Give up after this long' },
    },
  },
  JobRequest: {
    type: 'object', required: ['operation'], additionalProperties: false,
    properties: {
      operation: { type: 'string', maxLength: 64 },
      arguments: { type: 'object' },
      label: { type: 'string', maxLength: 120 },
    },
  },
  RunResult: {
    type: 'object', required: ['operation', 'result', 'milliseconds', 'engine'],
    properties: { operation: { type: 'string' }, result: { type: 'object' }, milliseconds: { type: 'number' }, engine: { type: 'string' } },
  },
  Job: {
    type: 'object', required: ['id', 'state', 'operation', 'created'],
    properties: {
      id: { type: 'string' }, state: { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] },
      operation: { type: 'string' }, label: { type: 'string' }, created: { type: 'string' }, finished: { type: 'string' },
      error: { type: 'string' }, artifact: { type: 'string' },
    },
  },
  Problem: {
    type: 'object', required: ['error', 'code'],
    properties: { error: { type: 'string' }, code: { type: 'string' }, limit: { type: 'number' }, given: { type: 'number' }, problems: { type: 'array', items: { type: 'string' } } },
  },
};

/** The OpenAPI document, built from the same schemas the server checks against. */
export function openapi({ operations = [], engineVersion = 'unknown', appVersion = 'unknown' } = {}) {
  const problem = (about) => ({ description: about, content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } } });
  const json = (ref, about) => ({ description: about, content: { 'application/json': { schema: { $ref: `#/components/schemas/${ref}` } } } });
  return {
    openapi: '3.1.0',
    info: {
      title: 'Sansqrit Visual public API',
      version: API_VERSION,
      summary: 'Run the engine from your own programs.',
      description: [
        'This API answers on localhost only and needs a key you make yourself in Settings → API keys.',
        `Limits, refused before any work starts: body ${LIMITS.bodyBytes} bytes, ${LIMITS.qubits} qubits, ${LIMITS.shots} shots, ${LIMITS.operationSeconds} seconds per run, ${LIMITS.concurrentJobs} jobs at once.`,
        'Nothing here reaches the internet. A hardware run goes through your own IBM credentials and is charged to your account.',
      ].join('\n'),
      license: { name: 'See LICENSE in the project' },
    },
    servers: [{ url: 'http://localhost:3000/api/public/v1', description: 'this computer' }],
    security: [{ apiKey: [] }],
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'A key from Settings → API keys, sent as Authorization: Bearer …' } },
      schemas: SCHEMAS,
    },
    paths: {
      '/health': { get: { summary: 'Is the engine there, and which versions are these', security: [], operationId: 'health', responses: { 200: json('RunResult', 'versions and engine state') } } },
      '/operations': {
        get: {
          summary: 'Every engine operation, with the catalog rows each one answers',
          operationId: 'listOperations',
          parameters: [{ name: 'q', in: 'query', schema: { type: 'string' }, description: 'Only operations whose name or summary contains this' }],
          responses: { 200: { description: `${operations.length} operations`, content: { 'application/json': { schema: { type: 'object' } } } }, 401: problem('no key, or a key that is not known') },
        },
      },
      '/run': {
        post: {
          summary: 'Run one operation and wait for the answer',
          operationId: 'run',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RunRequest' } } } },
          responses: {
            200: json('RunResult', 'the operation\u2019s own answer'),
            400: problem('the body does not match the schema'), 401: problem('no key'),
            404: problem('no such operation'), 413: problem('the body is over the cap'),
            422: problem('a limit on size or shots would be passed'), 504: problem('the operation took longer than its deadline'),
          },
        },
      },
      '/jobs': {
        get: { summary: 'The jobs this key has made', operationId: 'listJobs', responses: { 200: { description: 'jobs, newest first', content: { 'application/json': { schema: { type: 'object' } } } } } },
        post: {
          summary: 'Start a job and come back for it',
          operationId: 'createJob',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/JobRequest' } } } },
          responses: { 202: json('Job', 'the job as it was accepted'), 429: problem('too many jobs are already running') },
        },
      },
      '/jobs/{id}': { get: { summary: 'How a job is getting on', operationId: 'getJob', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json('Job', 'the job'), 404: problem('no such job') } } },
      '/jobs/{id}/cancel': { post: { summary: 'Stop a job', operationId: 'cancelJob', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json('Job', 'the job, now cancelled'), 404: problem('no such job'), 409: problem('the job had already finished') } } },
      '/jobs/{id}/artifact': {
        get: {
          summary: 'What a finished job left behind, under the versions that made it',
          operationId: 'getArtifact',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'version', in: 'query', schema: { type: 'string' }, description: 'Refuse the artifact unless it was made by this engine version' }],
          responses: { 200: { description: 'the artifact', content: { 'application/json': { schema: { type: 'object' } } } }, 404: problem('no artifact yet'), 409: problem('the artifact was made by another version') },
        },
      },
    },
    'x-versions': { api: API_VERSION, engine: engineVersion, app: appVersion },
  };
}

/**
 * Mount the public API. `deps` gives the engine: `catalog()` and `run(name, args, seconds)`.
 */
export function createPublicApi({ dataDir, catalog, run, engineVersion = 'unknown', appVersion = 'unknown' }) {
  const keys = createKeyStore(path.join(dataDir, 'api_keys.json'));
  const jobs = new Map();
  const order = [];

  // the catalogue may be read from the engine, so it is awaited everywhere it is used
  const list = async () => { const c = await catalog(); return Array.isArray(c) ? c : []; };
  const names = async () => (await list()).map((o) => o.name);

  async function checkLimits(operation, args) {
    const problems = [];
    const seen = new Set();
    const walk = (v, depth = 0) => {
      if (!v || typeof v !== 'object' || depth > 8 || seen.has(v)) return;
      seen.add(v);
      if (typeof v.qubits === 'number' && v.qubits > LIMITS.qubits) problems.push({ code: 'too_many_qubits', message: `${v.qubits} qubits asked for; this API stops at ${LIMITS.qubits}`, limit: LIMITS.qubits, given: v.qubits });
      if (typeof v.shots === 'number' && v.shots > LIMITS.shots) problems.push({ code: 'too_many_shots', message: `${v.shots} shots asked for; this API stops at ${LIMITS.shots}`, limit: LIMITS.shots, given: v.shots });
      for (const sub of Object.values(v)) walk(sub, depth + 1);
    };
    walk(args);
    if (!(await names()).includes(operation)) throw new ApiError(404, 'unknown_operation', `There is no operation called "${operation}". /operations lists them.`);
    if (problems.length) throw new ApiError(422, problems[0].code, problems[0].message, { limit: problems[0].limit, given: problems[0].given });
  }

  async function startJob(key, { operation, args, label }) {
    const running = [...jobs.values()].filter((j) => j.state === 'running' || j.state === 'queued').length;
    if (running >= LIMITS.concurrentJobs) throw new ApiError(429, 'too_many_jobs', `${running} jobs are already going; this API runs ${LIMITS.concurrentJobs} at a time`, { limit: LIMITS.concurrentJobs, given: running });
    const job = { id: newId('job'), state: 'queued', operation, label: label || '', created: now(), owner: key.id, cancelled: false };
    jobs.set(job.id, job);
    order.push(job.id);
    while (order.length > LIMITS.jobsKept) jobs.delete(order.shift());
    (async () => {
      job.state = 'running';
      try {
        const started = Date.now();
        const result = await run(operation, args, LIMITS.operationSeconds);
        if (job.cancelled) return;
        job.artifactBody = { operation, result, milliseconds: Date.now() - started, engine: engineVersion, api: API_VERSION, finished: now() };
        job.artifact = `/api/public/v1/jobs/${job.id}/artifact`;
        job.state = 'succeeded';
      } catch (e) {
        if (job.cancelled) return;
        job.state = 'failed';
        job.error = String(e && e.message ? e.message : e);
      } finally { job.finished = now(); }
    })();
    return job;
  }

  const strip = (job) => ({ id: job.id, state: job.state, operation: job.operation, label: job.label, created: job.created, finished: job.finished, error: job.error, artifact: job.artifact });

  /**
   * Handle one request. Returns `{ status, body }`, or null when the URL is not ours.
   * `body` is the parsed JSON body (already read and size-checked by the caller).
   */
  async function handle({ method, url, headers = {}, body = null, bodyBytes = 0 }) {
    if (!url.startsWith('/api/public/')) return null;
    const rest = url.split('?')[0].slice('/api/public/'.length);   // the query is read where it is needed, not here
    if (!rest.startsWith('v1/') && rest !== 'v1') {
      return { status: 404, body: { error: `This server speaks version 1 of the public API. Ask for /api/public/v1/…`, code: 'unknown_version' } };
    }
    const route = rest.slice('v1'.length).replace(/\/$/, '') || '/';

    if (route === '/openapi.json') return { status: 200, body: openapi({ operations: await list(), engineVersion, appVersion }) };
    if (route === '/health') {
      return { status: 200, body: { operation: 'health', result: { ok: true, operations: (await names()).length, keys: keys.list().length }, milliseconds: 0, engine: engineVersion, api: API_VERSION, app: appVersion } };
    }

    const auth = String(headers.authorization || '');
    const key = keys.check(auth.startsWith('Bearer ') ? auth.slice(7).trim() : null);
    if (!key) return { status: 401, body: { error: 'This call needs a key: Authorization: Bearer <key>. Make one in Settings → API keys.', code: 'no_key' } };
    if (bodyBytes > LIMITS.bodyBytes) return { status: 413, body: { error: `The body is ${bodyBytes} bytes; this API stops at ${LIMITS.bodyBytes}`, code: 'body_too_large', limit: LIMITS.bodyBytes, given: bodyBytes } };

    try {
      if (route === '/operations' && method === 'GET') {
        const q = (url.split('?')[1] || '').match(/(?:^|&)q=([^&]*)/);
        const needle = q ? decodeURIComponent(q[1]).toLowerCase() : '';
        const all = (await list()).filter((o) => !needle || `${o.name} ${o.summary}`.toLowerCase().includes(needle));
        return { status: 200, body: { operations: all.map((o) => ({ name: o.name, group: o.group, summary: o.summary, rows: o.ids, example: o.example })), count: all.length } };
      }
      if (route === '/run' && method === 'POST') {
        const problems = validate(SCHEMAS.RunRequest, body || {});
        if (problems.length) return { status: 400, body: { error: 'The body does not match the schema', code: 'bad_request', problems } };
        await checkLimits(body.operation, body.arguments || {});
        const started = Date.now();
        const result = await run(body.operation, body.arguments || {}, Math.min(body.seconds || LIMITS.operationSeconds, LIMITS.operationSeconds));
        return { status: 200, body: { operation: body.operation, result, milliseconds: Date.now() - started, engine: engineVersion, api: API_VERSION } };
      }
      if (route === '/jobs' && method === 'GET') {
        return { status: 200, body: { jobs: order.map((id) => jobs.get(id)).filter(Boolean).reverse().map(strip) } };
      }
      if (route === '/jobs' && method === 'POST') {
        const problems = validate(SCHEMAS.JobRequest, body || {});
        if (problems.length) return { status: 400, body: { error: 'The body does not match the schema', code: 'bad_request', problems } };
        await checkLimits(body.operation, body.arguments || {});
        const job = await startJob(key, { operation: body.operation, args: body.arguments || {}, label: body.label });
        return { status: 202, body: strip(job) };
      }
      const match = route.match(/^\/jobs\/([A-Za-z0-9_]+)(\/cancel|\/artifact)?$/);
      if (match) {
        const job = jobs.get(match[1]);
        if (!job) return { status: 404, body: { error: 'No job with that id. Jobs are kept for this run of the server only.', code: 'no_such_job' } };
        if (!match[2] && method === 'GET') return { status: 200, body: strip(job) };
        if (match[2] === '/cancel' && method === 'POST') {
          if (['succeeded', 'failed', 'cancelled'].includes(job.state)) return { status: 409, body: { error: `That job had already ${job.state}`, code: 'already_finished' } };
          job.cancelled = true;
          job.state = 'cancelled';
          job.finished = now();
          return { status: 200, body: strip(job) };
        }
        if (match[2] === '/artifact' && method === 'GET') {
          if (!job.artifactBody) return { status: 404, body: { error: `That job is ${job.state}; there is no artifact yet.`, code: 'no_artifact' } };
          const wanted = (url.split('?')[1] || '').match(/(?:^|&)version=([^&]*)/);
          if (wanted && decodeURIComponent(wanted[1]) !== job.artifactBody.engine) {
            return { status: 409, body: { error: `That artifact was made by engine ${job.artifactBody.engine}, not ${decodeURIComponent(wanted[1])}`, code: 'version_mismatch' } };
          }
          return { status: 200, body: job.artifactBody };
        }
      }
      return { status: 404, body: { error: `No route ${method} ${route} in version 1 of this API. The whole of it is in /api/public/v1/openapi.json`, code: 'no_route' } };
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, body: { error: e.message, code: e.code, ...e.extra } };
      return { status: 500, body: { error: String(e && e.message ? e.message : e), code: 'engine_error' } };
    }
  }

  return { handle, keys, openapi: async () => openapi({ operations: await list(), engineVersion, appVersion }), LIMITS, SCHEMAS, jobsNow: () => [...jobs.values()].map(strip) };
}
