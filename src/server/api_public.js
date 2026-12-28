/**
 * src/server/api_public.js — Versioned Public & Full-Environment REST API under /api/public/v1.
 *
 * Supports BOTH:
 *   • Scoped Personal Access API Keys (`Authorization: Bearer sqv_...`)
 *   • OAuth 2.0 HS256 JWT Access Tokens (`Authorization: Bearer eyJ...`) via src/server/oauth.js
 *
 * Described completely by OpenAPI 3.1 at `/api/public/v1/openapi.json` and explored interactively
 * at `/swagger` and `/api/public/v1/docs` (100% offline, zero CDN, zero npm dependencies).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_SCOPES, hasScope, normalizeScopes } from './oauth.js';

export const API_VERSION = '1.0.0';

/** The caps a request is measured against. Every one of them is in the OpenAPI document too. */
export const LIMITS = {
  bodyBytes: 4 * 1024 * 1024,
  qubits: 30,
  shots: 1_000_000,
  operationSeconds: 120,
  jobsKept: 200,
  concurrentJobs: 4,
  sweepPoints: 64,
};

class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const now = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');

export function createKeyStore(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { keys: [] }; } };
  const write = (data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data, null, 2)); };
  return {
    list: () => read().keys.map(({ id, name, created, lastUsed, scopes }) => ({ id, name, created, lastUsed, scopes })),
    create(name, scopes = ['read', 'run']) {
      const cleanScopes = normalizeScopes(scopes, ['read', 'run']);
      const key = `sqv_${crypto.randomBytes(24).toString('hex')}`;
      const data = read();
      const row = { id: newId('key'), name: String(name || 'unnamed'), created: now(), lastUsed: null, scopes: cleanScopes, hash: hashKey(key) };
      data.keys.push(row);
      write(data);
      return { key, id: row.id, name: row.name, scopes: cleanScopes, note: 'This is the only time the key is shown. It is kept here only as a hash.' };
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
      return { id: row.id, name: row.name, authType: 'api_key', scopes: row.scopes || ['read', 'run'] };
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
  WorkspaceFileWrite: {
    type: 'object', required: ['path', 'content'], additionalProperties: false,
    properties: {
      path: { type: 'string', maxLength: 300, description: 'Workspace-relative file path (e.g. experiments/bell.sqc)' },
      content: { type: 'string', description: 'UTF-8 file content' },
      createOnly: { type: 'boolean', description: 'If true, fail with 409 if the file already exists' },
    },
  },
  LabSweepRequest: {
    type: 'object', required: ['operation', 'parameter', 'values'], additionalProperties: false,
    properties: {
      operation: { type: 'string', maxLength: 64, description: 'Rust engine operation to sweep (e.g. density, open_system, molecule, vqe)' },
      parameter: { type: 'string', maxLength: 120, description: 'Dot-path inside baseArguments to vary (e.g. noise.depolarizing, t2, time)' },
      values: { type: 'array', maxItems: LIMITS.sweepPoints, items: { type: 'number' }, description: 'Grid values to evaluate (up to 64 points)' },
      baseArguments: { type: 'object', description: 'Fixed arguments cloned for each sweep point' },
      metricPath: { type: 'string', maxLength: 120, description: 'Optional dot-path into each result to extract a scalar y-value (e.g. fidelity_to_ideal)' },
    },
  },
  WorkflowRequest: {
    type: 'object', required: ['process'], additionalProperties: false,
    properties: {
      process: { type: 'object', description: 'BPMN process JSON object with nodes and edges' },
      variables: { type: 'object', description: 'Initial workflow variables' },
      dryRun: { type: 'boolean', description: 'Dry-run without side effects' },
    },
  },
  SaveRunRequest: {
    type: 'object', required: ['name', 'kind'],
    properties: {
      id: { type: 'string', maxLength: 64 },
      name: { type: 'string', maxLength: 160 },
      kind: { type: 'string', maxLength: 64 },
      status: { type: 'string', maxLength: 32 },
      backend: { type: 'string', maxLength: 80 },
      summary: { type: 'string', maxLength: 300 },
      tags: { type: 'array', items: { type: 'string' } },
      result: { type: 'object' },
    },
  },
  SettingsPatch: {
    type: 'object',
    properties: {
      theme: { type: 'string', enum: ['light', 'dark'] },
      defaultShots: { type: 'integer', minimum: 1, maximum: LIMITS.shots },
      defaultSeed: { type: 'integer', minimum: 0 },
      labNote: { type: 'string', maxLength: 500 },
    },
  },
  TokenIdentity: {
    type: 'object', required: ['authType', 'scopes'],
    properties: {
      id: { type: 'string' }, name: { type: 'string' }, sub: { type: 'string' }, client_id: { type: 'string' },
      authType: { type: 'string', enum: ['api_key', 'oauth_jwt'] },
      scopes: { type: 'array', items: { type: 'string' } }, exp: { type: 'integer' },
    },
  },
  Problem: {
    type: 'object', required: ['error', 'code'],
    properties: { error: { type: 'string' }, code: { type: 'string' }, limit: { type: 'number' }, given: { type: 'number' }, problems: { type: 'array', items: { type: 'string' } } },
  },
};

/** The OpenAPI 3.1 document, built from the same schemas the server checks against. */
export function openapi({ operations = [], engineVersion = 'unknown', appVersion = 'unknown', serverUrl = 'http://localhost:3456/api/public/v1' } = {}) {
  const origin = serverUrl.replace(/\/api\/public\/v1\/?$/, '');
  const problem = (about) => ({ description: about, content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } } });
  const json = (ref, about) => ({ description: about, content: { 'application/json': { schema: { $ref: `#/components/schemas/${ref}` } } } });
  const okObj = (about) => ({ description: about, content: { 'application/json': { schema: { type: 'object' } } } });
  return {
    openapi: '3.1.0',
    info: {
      title: 'Sansqrit Visual Full-Environment REST, OAuth 2.0 & MCP API',
      version: API_VERSION,
      summary: 'Programmatic control of the Rust quantum engine, scientific sweeps, workspace files, saved runs, BPMN workflows, settings, OAuth 2.0 tokens, and Streamable HTTP MCP.',
      description: [
        'Answers on localhost and authenticates with either a Scoped API Key (`Authorization: Bearer sqv_...`) or an OAuth 2.0 JWT Access Token (`Authorization: Bearer eyJ...` from `POST /oauth/token`).',
        `Limits, refused before any work starts: body ${LIMITS.bodyBytes} bytes, ${LIMITS.qubits} qubits, ${LIMITS.shots} shots, ${LIMITS.operationSeconds} seconds per run, ${LIMITS.concurrentJobs} jobs at once.`,
        'Interactive Swagger UI is served offline at `/swagger` and `/api/public/v1/docs`. Streamable HTTP MCP is served at `POST /mcp` and `POST /api/public/v1/mcp`.',
      ].join('\n'),
      license: { name: 'See LICENSE in the project' },
    },
    servers: [{ url: serverUrl, description: 'Local Sansqrit Visual instance' }],
    security: [{ apiKey: [] }, { oauth2: ['read', 'run'] }],
    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'sqv_key', description: 'Scoped Personal Access Key from Settings → API keys (`Authorization: Bearer sqv_...`)' },
        oauth2: {
          type: 'oauth2',
          description: 'Local OAuth 2.0 server supporting Client Credentials, Authorization Code + PKCE (S256), and Refresh Tokens.',
          flows: {
            clientCredentials: {
              tokenUrl: `${origin}/oauth/token`,
              scopes: Object.fromEntries(ALL_SCOPES.map((s) => [s, s])),
            },
            authorizationCode: {
              authorizationUrl: `${origin}/oauth/authorize`,
              tokenUrl: `${origin}/oauth/token`,
              scopes: Object.fromEntries(ALL_SCOPES.map((s) => [s, s])),
            },
          },
        },
      },
      schemas: SCHEMAS,
    },
    paths: {
      '/health': { get: { tags: ['System'], summary: 'Engine health, loaded operations count, and version metadata', security: [], operationId: 'health', responses: { 200: json('RunResult', 'versions and engine state') } } },
      '/auth/me': { get: { tags: ['Auth & OAuth'], summary: 'Inspect the authenticated API key or OAuth 2.0 JWT identity and granted scopes', operationId: 'authMe', responses: { 200: json('TokenIdentity', 'token claims'), 401: problem('unauthenticated') } } },
      '/env/status': { get: { tags: ['Environment'], summary: 'System telemetry: CPU, memory, versions, engine ops, workspace files and saved run counts', operationId: 'envStatus', responses: { 200: okObj('environment telemetry'), 401: problem('unauthenticated'), 403: problem('missing scope settings:read') } } },
      '/env/settings': {
        get: { tags: ['Environment'], summary: 'Read non-secret lab environment settings', operationId: 'getSettings', responses: { 200: okObj('settings'), 403: problem('missing scope settings:read') } },
        patch: { tags: ['Environment'], summary: 'Update non-secret lab environment settings', operationId: 'patchSettings', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SettingsPatch' } } } }, responses: { 200: okObj('updated settings'), 403: problem('missing scope settings:write') } },
      },
      '/operations': {
        get: {
          tags: ['Engine'], summary: 'List every native Rust engine operation with summary and example JSON',
          operationId: 'listOperations',
          parameters: [{ name: 'q', in: 'query', schema: { type: 'string' }, description: 'Filter operations by substring' }],
          responses: { 200: okObj(`${operations.length} operations`), 401: problem('no key, or a key that is not known') },
        },
      },
      '/run': {
        post: {
          tags: ['Engine'], summary: 'Run one native Rust engine operation synchronously and wait for the result',
          operationId: 'run',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RunRequest' } } } },
          responses: {
            200: json('RunResult', 'the operation\u2019s own answer'),
            400: problem('the body does not match the schema'), 401: problem('no key'),
            403: problem('missing scope run'), 404: problem('no such operation'),
            413: problem('the body is over the cap'), 422: problem('a limit on size or shots would be passed'),
            504: problem('the operation took longer than its deadline'),
          },
        },
      },
      '/jobs': {
        get: { tags: ['Async Jobs'], summary: 'List background jobs', operationId: 'listJobs', responses: { 200: okObj('jobs, newest first') } },
        post: {
          tags: ['Async Jobs'], summary: 'Start an asynchronous background job and return its id',
          operationId: 'createJob',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/JobRequest' } } } },
          responses: { 202: json('Job', 'the job as it was accepted'), 429: problem('too many jobs are already running') },
        },
      },
      '/jobs/{id}': { get: { tags: ['Async Jobs'], summary: 'Get the current status of a background job', operationId: 'getJob', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json('Job', 'the job'), 404: problem('no such job') } } },
      '/jobs/{id}/cancel': { post: { tags: ['Async Jobs'], summary: 'Cancel a queued or running background job', operationId: 'cancelJob', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json('Job', 'the job, now cancelled'), 404: problem('no such job'), 409: problem('the job had already finished') } } },
      '/jobs/{id}/artifact': {
        get: {
          tags: ['Async Jobs'], summary: 'Fetch the version-stamped result artifact of a finished job',
          operationId: 'getArtifact',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'version', in: 'query', schema: { type: 'string' }, description: 'Refuse unless produced by this engine version' }],
          responses: { 200: okObj('the artifact'), 404: problem('no artifact yet'), 409: problem('the artifact was made by another version') },
        },
      },
      '/workspace': {
        get: {
          tags: ['Workspace'], summary: 'List files and folders inside the workspace',
          operationId: 'listWorkspace',
          parameters: [{ name: 'path', in: 'query', schema: { type: 'string' }, description: 'Optional relative subfolder' }],
          responses: { 200: okObj('workspace entries'), 403: problem('missing scope workspace:read') },
        },
      },
      '/workspace/file': {
        get: {
          tags: ['Workspace'], summary: 'Read a workspace file (.sqc, .sqnb, .qasm, .sq, .json, .csv, .py)',
          operationId: 'readWorkspaceFile',
          parameters: [{ name: 'path', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { 200: okObj('file content & metadata'), 404: problem('file not found') },
        },
        post: {
          tags: ['Workspace'], summary: 'Create or update a workspace file (with automatic .history snapshot)',
          operationId: 'writeWorkspaceFile',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/WorkspaceFileWrite' } } } },
          responses: { 200: okObj('saved file metadata'), 403: problem('missing scope workspace:write') },
        },
        delete: {
          tags: ['Workspace'], summary: 'Move a workspace file or folder to .trash',
          operationId: 'deleteWorkspaceFile',
          parameters: [{ name: 'path', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { 200: okObj('trashed confirmation'), 404: problem('not found') },
        },
      },
      '/runs': {
        get: {
          tags: ['Saved Runs'], summary: 'List saved experiment runs and 3D Quantum Lab studies',
          operationId: 'listRuns',
          parameters: [{ name: 'kind', in: 'query', schema: { type: 'string' } }, { name: 'q', in: 'query', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer' } }],
          responses: { 200: okObj('saved runs list') },
        },
        post: {
          tags: ['Saved Runs'], summary: 'Persist a scientific run record with provenance',
          operationId: 'saveRun',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SaveRunRequest' } } } },
          responses: { 201: okObj('saved run summary') },
        },
      },
      '/runs/{id}': {
        get: { tags: ['Saved Runs'], summary: 'Fetch a full saved run payload and provenance manifest', operationId: 'getRun', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: okObj('run payload'), 404: problem('run not found') } },
        delete: { tags: ['Saved Runs'], summary: 'Delete a saved run record', operationId: 'deleteRun', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: okObj('deleted') } },
      },
      '/lab/sweep': {
        post: {
          tags: ['Research Lab'], summary: 'Run a multi-point scientific parameter sweep on the Rust engine with statistical summary (mean, std, 95% CI, argmin/argmax)',
          operationId: 'labSweep',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/LabSweepRequest' } } } },
          responses: { 200: okObj('sweep points and statistics'), 400: problem('invalid sweep request'), 403: problem('missing scope lab') },
        },
      },
      '/workflows/validate': {
        post: {
          tags: ['Workflows'], summary: 'Validate a BPMN / quantum workflow graph',
          operationId: 'validateWorkflow',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/WorkflowRequest' } } } },
          responses: { 200: okObj('validation diagnostics') },
        },
      },
      '/workflows/run': {
        post: {
          tags: ['Workflows'], summary: 'Execute a BPMN / quantum workflow and return trace & variables',
          operationId: 'runWorkflow',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/WorkflowRequest' } } } },
          responses: { 200: okObj('workflow execution result') },
        },
      },
      '/mcp': {
        post: {
          tags: ['MCP Transport'], summary: 'Streamable HTTP Model Context Protocol (JSON-RPC 2.0) endpoint for LLMs and autonomous agents',
          operationId: 'mcpRpc',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
          responses: { 200: okObj('JSON-RPC 2.0 MCP response'), 401: problem('unauthenticated') },
        },
      },
    },
    'x-oauth': {
      discovery: `${origin}/.well-known/oauth-authorization-server`,
      protectedResource: `${origin}/.well-known/oauth-protected-resource`,
      authorize: `${origin}/oauth/authorize`,
      token: `${origin}/oauth/token`,
      introspect: `${origin}/oauth/introspect`,
      revoke: `${origin}/oauth/revoke`,
    },
    'x-versions': { api: API_VERSION, engine: engineVersion, app: appVersion },
  };
}

function setNestedPath(obj, dotPath, value) {
  const parts = String(dotPath).split('.').filter(Boolean);
  if (!parts.length) return;
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (cur[k] === null || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
}

function getNestedPath(obj, dotPath) {
  if (!dotPath) return null;
  return String(dotPath).split('.').filter(Boolean).reduce((cur, k) => (cur && typeof cur === 'object' ? cur[k] : undefined), obj);
}

function autoMetric(res) {
  for (const key of ['fidelity_to_ideal', 'fidelity', 'energy', 'value', 'ground_energy', 'qfi', 'approximation_ratio', 'concurrence', 'purity', 'trace', 'success_probability', 'logical_error']) {
    if (typeof res?.[key] === 'number' && Number.isFinite(res[key])) return { key, value: res[key] };
  }
  if (Array.isArray(res?.series) && res.series.length) {
    const last = res.series.at(-1);
    if (typeof last?.z?.[0] === 'number') return { key: 'series[-1].z[0]', value: last.z[0] };
  }
  if (typeof res?.hartree_fock?.energy === 'number') return { key: 'hartree_fock.energy', value: res.hartree_fock.energy };
  return { key: null, value: null };
}

function computeSweepStats(points) {
  const valid = points.filter((p) => typeof p.y === 'number' && Number.isFinite(p.y));
  if (!valid.length) return { count: points.length, finite: 0 };
  const ys = valid.map((p) => p.y);
  const n = ys.length;
  const mean = ys.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? ys.reduce((a, y) => a + (y - mean) ** 2, 0) / (n - 1) : 0;
  const std = Math.sqrt(variance);
  const ci95 = n > 1 ? 1.96 * std / Math.sqrt(n) : 0;
  let minPt = valid[0], maxPt = valid[0];
  for (const p of valid) { if (p.y < minPt.y) minPt = p; if (p.y > maxPt.y) maxPt = p; }
  // Linear regression slope dY/dX and R^2
  const xs = valid.map((p) => p.x);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - mean);
    syy += (ys[i] - mean) ** 2;
  }
  const slope = sxx > 1e-18 ? sxy / sxx : 0;
  const r2 = sxx > 1e-18 && syy > 1e-18 ? (sxy * sxy) / (sxx * syy) : 1;
  return { count: points.length, finite: n, mean, std, ci95, min: { x: minPt.x, y: minPt.y }, max: { x: maxPt.x, y: maxPt.y }, slope, r2 };
}

/**
 * Mount the public & full-environment API.
 * `deps`: `{ dataDir, catalog, run, engineVersion, appVersion, oauth?, env? }`.
 */
export function createPublicApi({ dataDir, catalog, run, engineVersion = 'unknown', appVersion = 'unknown', oauth = null, env = null }) {
  const keys = createKeyStore(path.join(dataDir, 'api_keys.json'));
  const jobs = new Map();
  const order = [];

  const list = async () => { const c = await catalog(); return Array.isArray(c) ? c : []; };
  const names = async () => (await list()).map((o) => o.name);

  function authenticate(headers = {}) {
    const auth = String(headers.authorization || headers.Authorization || '');
    const raw = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (headers['x-api-key'] ? String(headers['x-api-key']).trim() : null);
    if (!raw) return null;
    if (oauth && raw.includes('.')) {
      const jwt = oauth.verifyAccessToken(raw);
      if (jwt) {
        return {
          id: jwt.jti, name: jwt.client_id, sub: jwt.sub, client_id: jwt.client_id,
          authType: 'oauth_jwt', scopes: jwt.scopes || normalizeScopes(jwt.scope, ['read']), exp: jwt.exp,
        };
      }
    }
    return keys.check(raw);
  }

  function requireScope(principal, ...accepted) {
    if (accepted.some((req) => hasScope(principal.scopes, req))) return;
    throw new ApiError(403, 'insufficient_scope', `Token lacks required scope (${accepted.join(' or ')}). Granted: ${principal.scopes.join(', ')}.`, { required: accepted, granted: principal.scopes });
  }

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

  async function handle({ method, url, headers = {}, body = null, bodyBytes = 0 }) {
    if (!url.startsWith('/api/public/')) return null;
    const [rawPath, rawQuery = ''] = url.split('?');
    const query = new URLSearchParams(rawQuery);
    const rest = rawPath.slice('/api/public/'.length);
    if (!rest.startsWith('v1/') && rest !== 'v1') {
      return { status: 404, body: { error: `This server speaks version 1 of the public API. Ask for /api/public/v1/…`, code: 'unknown_version' } };
    }
    const route = rest.slice('v1'.length).replace(/\/$/, '') || '/';
    const host = String(headers.host || 'localhost:3456');

    if (route === '/openapi.json') {
      return { status: 200, body: openapi({ operations: await list(), engineVersion, appVersion, serverUrl: `http://${host}/api/public/v1` }) };
    }
    if (route === '/health') {
      return {
        status: 200,
        body: {
          operation: 'health',
          result: {
            ok: true, operations: (await names()).length, keys: keys.list().length,
            oauthClients: oauth ? oauth.listClients().length : 0,
            envControl: Boolean(env),
            endpoints: { swagger: '/swagger', openapi: '/api/public/v1/openapi.json', mcp: '/mcp', oauthDiscovery: '/.well-known/oauth-authorization-server' },
          },
          milliseconds: 0, engine: engineVersion, api: API_VERSION, app: appVersion,
        },
      };
    }

    const principal = authenticate(headers);
    if (!principal) {
      return { status: 401, body: { error: 'This call needs a key: Authorization: Bearer <key>. Make one in Settings → API keys.', code: 'no_key' } };
    }
    if (bodyBytes > LIMITS.bodyBytes) {
      return { status: 413, body: { error: `The body is ${bodyBytes} bytes; this API stops at ${LIMITS.bodyBytes}`, code: 'body_too_large', limit: LIMITS.bodyBytes, given: bodyBytes } };
    }

    try {
      if (route === '/auth/me' && method === 'GET') {
        return { status: 200, body: principal };
      }
      if (route === '/operations' && method === 'GET') {
        requireScope(principal, 'read');
        const needle = (query.get('q') || '').toLowerCase();
        const all = (await list()).filter((o) => !needle || `${o.name} ${o.summary}`.toLowerCase().includes(needle));
        return { status: 200, body: { operations: all.map((o) => ({ name: o.name, group: o.group, summary: o.summary, rows: o.ids, example: o.example })), count: all.length } };
      }
      if (route === '/run' && method === 'POST') {
        requireScope(principal, 'run');
        const problems = validate(SCHEMAS.RunRequest, body || {});
        if (problems.length) return { status: 400, body: { error: 'The body does not match the schema', code: 'bad_request', problems } };
        await checkLimits(body.operation, body.arguments || {});
        const started = Date.now();
        const result = await run(body.operation, body.arguments || {}, Math.min(body.seconds || LIMITS.operationSeconds, LIMITS.operationSeconds));
        return { status: 200, body: { operation: body.operation, result, milliseconds: Date.now() - started, engine: engineVersion, api: API_VERSION } };
      }
      if (route === '/jobs' && method === 'GET') {
        requireScope(principal, 'jobs', 'run', 'read');
        return { status: 200, body: { jobs: order.map((id) => jobs.get(id)).filter(Boolean).reverse().map(strip) } };
      }
      if (route === '/jobs' && method === 'POST') {
        requireScope(principal, 'jobs', 'run');
        const problems = validate(SCHEMAS.JobRequest, body || {});
        if (problems.length) return { status: 400, body: { error: 'The body does not match the schema', code: 'bad_request', problems } };
        await checkLimits(body.operation, body.arguments || {});
        const job = await startJob(principal, { operation: body.operation, args: body.arguments || {}, label: body.label });
        return { status: 202, body: strip(job) };
      }
      const match = route.match(/^\/jobs\/([A-Za-z0-9_]+)(\/cancel|\/artifact)?$/);
      if (match) {
        requireScope(principal, 'jobs', 'run', 'read');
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
          const wanted = query.get('version');
          if (wanted && wanted !== job.artifactBody.engine) {
            return { status: 409, body: { error: `That artifact was made by engine ${job.artifactBody.engine}, not ${wanted}`, code: 'version_mismatch' } };
          }
          return { status: 200, body: job.artifactBody };
        }
      }

      // ── Scientific Parameter Sweep Engine (Native Rust) ─────────────────────
      if (route === '/lab/sweep' && method === 'POST') {
        requireScope(principal, 'lab', 'run');
        const problems = validate(SCHEMAS.LabSweepRequest, body || {});
        if (problems.length) return { status: 400, body: { error: 'The sweep request does not match the schema', code: 'bad_request', problems } };
        const { operation, parameter, values, baseArguments = {}, metricPath = '' } = body;
        if (!values.length) return { status: 400, body: { error: 'Provide at least one sweep value', code: 'bad_request' } };
        await checkLimits(operation, baseArguments);
        const t0 = Date.now();
        const points = [];
        let resolvedMetric = metricPath || null;
        for (const x of values) {
          const args = structuredClone(baseArguments);
          setNestedPath(args, parameter, x);
          await checkLimits(operation, args);
          const p0 = Date.now();
          const result = await run(operation, args, LIMITS.operationSeconds);
          let y = metricPath ? getNestedPath(result, metricPath) : null;
          if (typeof y !== 'number' || !Number.isFinite(y)) {
            const auto = autoMetric(result);
            if (!resolvedMetric && auto.key) resolvedMetric = auto.key;
            y = auto.value;
          }
          points.push({ x, y, milliseconds: Date.now() - p0, result });
        }
        const stats = computeSweepStats(points);
        const provenance = crypto.createHash('sha256').update(JSON.stringify({ operation, parameter, values, baseArguments, engineVersion })).digest('hex');
        return {
          status: 200,
          body: {
            operation, parameter, metric: resolvedMetric, points, stats,
            milliseconds: Date.now() - t0, engine: engineVersion, api: API_VERSION,
            provenanceHash: `sha256:${provenance}`, completedAt: now(),
          },
        };
      }

      // ── Full Environment Control Routes (backed by `env` hooks from api_v4) ─
      const needEnv = () => { if (!env) throw new ApiError(501, 'env_unavailable', 'Environment hooks are not mounted on this standalone API instance.'); };

      if (route === '/env/status' && method === 'GET') {
        requireScope(principal, 'settings:read', 'read');
        needEnv();
        return { status: 200, body: await env.systemStatus() };
      }
      if (route === '/env/settings' && method === 'GET') {
        requireScope(principal, 'settings:read', 'read');
        needEnv();
        return { status: 200, body: await env.getSettings() };
      }
      if (route === '/env/settings' && (method === 'PATCH' || method === 'POST')) {
        requireScope(principal, 'settings:write');
        needEnv();
        const problems = validate(SCHEMAS.SettingsPatch, body || {});
        if (problems.length) return { status: 400, body: { error: 'Invalid settings patch', code: 'bad_request', problems } };
        return { status: 200, body: await env.patchSettings(body || {}) };
      }

      if (route === '/workspace' && method === 'GET') {
        requireScope(principal, 'workspace:read', 'read');
        needEnv();
        return { status: 200, body: await env.listWorkspace(query.get('path') || '') };
      }
      if (route === '/workspace/file') {
        needEnv();
        if (method === 'GET') {
          requireScope(principal, 'workspace:read', 'read');
          const rel = query.get('path') || '';
          if (!rel) return { status: 400, body: { error: 'Query parameter path is required', code: 'bad_request' } };
          return { status: 200, body: await env.readWorkspaceFile(rel) };
        }
        if (method === 'POST') {
          requireScope(principal, 'workspace:write');
          const problems = validate(SCHEMAS.WorkspaceFileWrite, body || {});
          if (problems.length) return { status: 400, body: { error: 'Invalid file write payload', code: 'bad_request', problems } };
          return { status: 200, body: await env.writeWorkspaceFile(body) };
        }
        if (method === 'DELETE') {
          requireScope(principal, 'workspace:write');
          const rel = query.get('path') || (body && body.path) || '';
          if (!rel) return { status: 400, body: { error: 'path is required', code: 'bad_request' } };
          return { status: 200, body: await env.deleteWorkspaceFile(rel) };
        }
      }

      if (route === '/runs' && method === 'GET') {
        requireScope(principal, 'runs:read', 'read');
        needEnv();
        return { status: 200, body: await env.listRuns({ kind: query.get('kind') || '', q: query.get('q') || '', limit: Number(query.get('limit')) || 100 }) };
      }
      if (route === '/runs' && method === 'POST') {
        requireScope(principal, 'runs:write', 'run');
        needEnv();
        const problems = validate(SCHEMAS.SaveRunRequest, body || {});
        if (problems.length) return { status: 400, body: { error: 'Invalid run record', code: 'bad_request', problems } };
        return { status: 201, body: await env.saveRun(body) };
      }
      const runMatch = route.match(/^\/runs\/([A-Za-z0-9_-]{4,64})$/);
      if (runMatch) {
        needEnv();
        if (method === 'GET') { requireScope(principal, 'runs:read', 'read'); return { status: 200, body: await env.getRun(runMatch[1]) }; }
        if (method === 'DELETE') { requireScope(principal, 'runs:write'); return { status: 200, body: await env.deleteRun(runMatch[1]) }; }
      }

      if (route === '/workflows/validate' && method === 'POST') {
        requireScope(principal, 'workflows', 'run');
        needEnv();
        const problems = validate(SCHEMAS.WorkflowRequest, body || {});
        if (problems.length) return { status: 400, body: { error: 'Invalid workflow payload', code: 'bad_request', problems } };
        return { status: 200, body: await env.validateWorkflow(body.process) };
      }
      if (route === '/workflows/run' && method === 'POST') {
        requireScope(principal, 'workflows', 'run');
        needEnv();
        const problems = validate(SCHEMAS.WorkflowRequest, body || {});
        if (problems.length) return { status: 400, body: { error: 'Invalid workflow payload', code: 'bad_request', problems } };
        return { status: 200, body: await env.runWorkflow(body) };
      }

      return { status: 404, body: { error: `No route ${method} ${route} in version 1 of this API. The whole of it is in /api/public/v1/openapi.json`, code: 'no_route' } };
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, body: { error: e.message, code: e.code, ...e.extra } };
      if (e && typeof e.status === 'number') return { status: e.status, body: { error: e.message, code: 'env_error' } };
      return { status: 500, body: { error: String(e && e.message ? e.message : e), code: 'engine_error' } };
    }
  }

  return {
    handle, keys, authenticate,
    openapi: async (serverUrl) => openapi({ operations: await list(), engineVersion, appVersion, ...(serverUrl ? { serverUrl } : {}) }),
    LIMITS, SCHEMAS, jobsNow: () => [...jobs.values()].map(strip),
  };
}
