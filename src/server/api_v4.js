/**
 * src/server/api_v4.js — Sansqrit Visual 4 server layer.
 *
 * Installed as the OUTERMOST request handler of the legacy server. It provides:
 *   • a security gate (loopback Host check, same-origin check for writes, session
 *     token for endpoints that execute code or touch git) — spec item NEW-001;
 *   • safe static file serving for public/ and the shared core at /core/*;
 *   • the workspace file API (with version history and a trash folder);
 *   • the runs store (job history + evidence passports);
 *   • settings, system info, and the Python kernel bridge mount (/api/v4/py/*).
 *
 * Pure Node built-ins; no npm dependencies.
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import v8 from 'v8';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { createFlowApi } from './flow_api.js';
import { createPublicApi, API_VERSION as PUBLIC_API_VERSION, LIMITS as PUBLIC_LIMITS } from './api_public.js';
import { createOAuthService, ALL_SCOPES, SCOPE_DESCRIPTIONS } from './oauth.js';
import { createMcpServer } from './mcp.js';
import { renderSwaggerHtml } from './swagger_ui.js';
import { runEngine, engineCatalog } from './engine.js';

export const VERSION = '4.0.0';

const MIME = {
  '.html': 'text/html;charset=utf-8', '.css': 'text/css;charset=utf-8', '.js': 'application/javascript;charset=utf-8',
  '.mjs': 'application/javascript;charset=utf-8', '.json': 'application/json;charset=utf-8', '.csv': 'text/csv;charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain;charset=utf-8',
  '.md': 'text/markdown;charset=utf-8', '.wasm': 'application/wasm', '.sanskrit': 'application/json;charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** File kinds the workspace understands, by extension. */
export const FILE_KINDS = {
  '.sqnb': 'notebook', '.ipynb': 'notebook', '.sqc': 'circuit', '.sq': 'dsl', '.flow': 'flow', '.sanskrit': 'flow', '.qasm': 'qasm', '.py': 'python',
  '.md': 'markdown', '.json': 'json', '.csv': 'data', '.txt': 'text', '.stim': 'stim', '.cube': 'data', '.fcidump': 'data', '.bpmn': 'bpmn',
};

const MAX_BODY = 32 * 1024 * 1024;
const MAX_READ = 8 * 1024 * 1024;
const HISTORY_KEEP = 30;

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export function installV4(server, { ROOT, PUBLIC, getBlocks }) {
  const WORKSPACE = path.join(ROOT, 'workspace');
  const DATA = path.join(ROOT, 'data');
  const RUNS = path.join(DATA, 'runs');
  const SETTINGS = path.join(DATA, 'settings.v4.json');
  const CORE = path.join(ROOT, 'src', 'core');
  for (const d of [WORKSPACE, DATA, RUNS]) fs.mkdirSync(d, { recursive: true });

  const TOKEN = crypto.randomBytes(24).toString('hex');
  const legacy = server.listeners('request')[0];
  server.removeAllListeners('request');

  // ── helpers ────────────────────────────────────────────────────────────────
  const send = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  };
  const readJson = (req) => new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new HttpError(413, 'Request body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'Body is not valid JSON')); } });
    req.on('error', reject);
  });

  /** Resolve a workspace-relative path; throws when it escapes the workspace. */
  function wsPath(rel) {
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean.split('/').some(seg => seg === '..')) throw new HttpError(400, 'Path may not contain ".."');
    const abs = path.resolve(WORKSPACE, clean);
    if (abs !== WORKSPACE && !abs.startsWith(WORKSPACE + path.sep)) throw new HttpError(400, 'Path escapes the workspace');
    return abs;
  }
  const relOf = (abs) => path.relative(WORKSPACE, abs).split(path.sep).join('/');
  const isHidden = (name) => name.startsWith('.');
  function entryOf(abs) {
    const st = fs.statSync(abs);
    const name = path.basename(abs);
    return st.isDirectory()
      ? { name, path: relOf(abs), type: 'dir', mtime: st.mtimeMs }
      : { name, path: relOf(abs), type: 'file', kind: FILE_KINDS[path.extname(name).toLowerCase()] || 'file', size: st.size, mtime: st.mtimeMs };
  }
  function listDir(abs) {
    return fs.readdirSync(abs).filter(n => !isHidden(n)).map(n => entryOf(path.join(abs, n)))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'en', { numeric: true }) : a.type === 'dir' ? -1 : 1));
  }
  function walk(abs, out, depth = 0) {
    if (depth > 8 || out.length > 5000) return out;
    for (const e of listDir(abs)) { out.push(e); if (e.type === 'dir') walk(path.join(abs, e.name), out, depth + 1); }
    return out;
  }
  function snapshot(abs) {
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return;
    const dir = path.join(WORKSPACE, '.history', relOf(abs));
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(abs, path.join(dir, stamp));
    const all = fs.readdirSync(dir).sort();
    while (all.length > HISTORY_KEEP) fs.rmSync(path.join(dir, all.shift()), { force: true });
  }
  function uniqueName(dirAbs, name) {
    const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
    let candidate = name, i = 2;
    while (fs.existsSync(path.join(dirAbs, candidate))) candidate = `${stem} (${i++})${ext}`;
    return candidate;
  }
  const loadSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; } };
  const saveSettings = (s) => fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2));

  // ── runs store ─────────────────────────────────────────────────────────────
  const runFile = (id) => { if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) throw new HttpError(400, 'Bad run id'); return path.join(RUNS, id + '.json'); };
  let runIndex = null;
  function loadRunIndex() {
    if (runIndex) return runIndex;
    runIndex = [];
    for (const f of fs.readdirSync(RUNS)) {
      if (!f.endsWith('.json')) continue;
      try { const r = JSON.parse(fs.readFileSync(path.join(RUNS, f), 'utf8')); runIndex.push(runSummary(r)); } catch { /* skip unreadable run */ }
    }
    // A saved run may carry a numeric or missing start time; order by instant either way.
    const when = (r) => new Date(r.startedAt || 0).getTime() || 0;
    runIndex.sort((a, b) => when(b) - when(a));
    return runIndex;
  }
  function runSummary(r) {
    return { id: r.id, name: r.name, kind: r.kind, status: r.status, backend: r.backend, engine: r.engine, exact: r.exact, maturity: r.maturity, shots: r.shots, seed: r.seed,
      startedAt: r.startedAt, durationMs: r.durationMs, source: r.source, summary: r.summary, tags: r.tags || [], error: r.error ? String(r.error).slice(0, 300) : undefined };
  }

  // ── flow canvas (worker thread, started on the first request) ───────────────
  let flowApi = null;
  const getFlowApi = () => {
    if (!flowApi) flowApi = createFlowApi({ ROOT, WORKSPACE, python: (loadSettings().python || {}).python || (loadSettings().python || {}).path });
    return flowApi;
  };

  // ── the assistant (loaded on the first request) ─────────────────────────────
  let agentApi = null;
  async function getAgentApi() {
    if (!agentApi) {
      const { createAgentApi } = await import('./agent_api.js');
      agentApi = createAgentApi({ ROOT, WORKSPACE, DATA, python: () => (loadSettings().python || {}).python || (loadSettings().python || {}).path });
    }
    return agentApi;
  }

  // ── Python bridge (optional module; mounted lazily) ─────────────────────────
  let pyApi = null, pyApiError = null;
  async function getPyApi() {
    if (pyApi || pyApiError) return pyApi;
    try {
      const mod = await import('./api_python.js');
      pyApi = mod.createPythonApi({
        root: ROOT,
        getConfig: () => loadSettings().python || {},
        saveConfig: (cfg) => { const s = loadSettings(); s.python = cfg; saveSettings(s); },
      });
    } catch (e) { pyApiError = e; }
    return pyApi;
  }

  // ── IBM Quantum Cloud ──────────────────────────────────────────────────────
  // The service is built once, reads the credentials from the settings every time, and keeps its
  // job records beside the other data. No key is ever sent back to a page.
  let ibm = null;
  async function getIbm() {
    if (!ibm) {
      const { createIbm, fileStore } = await import('./ibm.js');
      ibm = createIbm({ settings: loadSettings, env: process.env, store: fileStore(path.join(DATA, 'ibm_jobs.json')) });
    }
    return ibm;
  }
  /** Turn an IbmError into the right HTTP status, keeping its own words. */
  const ibmStatus = { credentials: 401, budget: 402, qasm: 400, not_found: 404, queue_timeout: 504, network: 502, provider: 502, cancelled: 409 };
  async function ibmRoute(req, res, url, query, m) {
    const service = await getIbm();
    const rest = url.slice('/api/v4/ibm'.length).replace(/\/$/, '') || '/';
    try {
      if (m === 'GET' && (rest === '/' || rest === '/health')) return send(res, 200, await service.health());
      if (rest === '/credentials') {
        if (m === 'GET') return send(res, 200, service.describe());
        if (m === 'POST') {
          const b = await readJson(req);
          const s = loadSettings(), current = s.ibm || {};
          if (b.clear) { delete s.ibm; saveSettings(s); ibm = null; return send(res, 200, { cleared: true, ...(await (await getIbm()).health()) }); }
          const next = { ...current };
          // an empty key means "keep the one that is already saved"
          if (typeof b.apiKey === 'string' && b.apiKey.trim() && !/[•]/.test(b.apiKey)) next.apiKey = b.apiKey.trim();
          if (typeof b.instanceCrn === 'string' && b.instanceCrn.trim()) next.instanceCrn = b.instanceCrn.trim();
          if (typeof b.region === 'string' && b.region.trim()) next.region = b.region.trim();
          if (b.defaultBackend !== undefined) next.defaultBackend = b.defaultBackend || null;
          for (const cap of ['maxJobs', 'maxShots', 'maxSeconds']) if (Number.isFinite(Number(b[cap]))) next[cap] = Math.max(0, Math.round(Number(b[cap])));
          // the pre-flight caps: blank means "use the built-in default"
          for (const cap of ['maxQubits', 'max2qDepth']) {
            if (b[cap] === undefined) continue;
            if (b[cap] === null || b[cap] === '' || !(Number(b[cap]) > 0)) delete next[cap]; else next[cap] = Math.round(Number(b[cap]));
          }
          if (['open', 'paid'].includes(b.plan)) next.plan = b.plan;
          // either saved here or supplied by the environment, so the caps can be saved on their own
          const { readCredentials } = await import('./ibm.js');
          if (!readCredentials({ settings: { ibm: next }, env: process.env }).ready) throw new HttpError(400, 'An API key and an instance CRN are both needed.');
          s.ibm = next; saveSettings(s); ibm = null;
          const built = await getIbm();
          return send(res, 200, { saved: true, ...(b.check === false ? built.describe() : await built.health()) });
        }
      }
      if (m === 'GET' && rest === '/backends') return send(res, 200, { backends: await service.backends({ includeSimulators: query.get('simulators') === '1' }) });
      if (m === 'GET' && rest === '/least-busy') return send(res, 200, await service.leastBusy({ minQubits: Math.max(1, Number(query.get('minQubits')) || 1) }));
      if (m === 'GET' && rest.startsWith('/backend/')) {
        const tail = rest.slice('/backend/'.length);
        if (tail.endsWith('/properties')) {
          const name = decodeURIComponent(tail.slice(0, -'/properties'.length));
          const raw = await service.properties(name);
          const { summarizeIbmProperties } = await import('../core/calibration_dd.js');
          return send(res, 200, { name, summary: summarizeIbmProperties(raw), raw });
        }
        const name = decodeURIComponent(tail);
        const [configuration, status] = await Promise.all([service.configuration(name), service.backendStatus(name).catch(() => null)]);
        return send(res, 200, { name, configuration, status });
      }
      if (m === 'POST' && rest === '/compile') {
        const b = await readJson(req);
        return send(res, 200, await service.compile({ circuit: b.circuit, backend: b.backend, params: b.params, seed: b.seed }));
      }
      if (rest === '/jobs') {
        if (m === 'GET') return send(res, 200, { jobs: service.jobs() });
        if (m === 'POST') {
          const b = await readJson(req);
          return send(res, 200, await service.submit({ circuit: b.circuit, qasm: b.qasm, backend: b.backend, shots: b.shots ?? 1024, params: b.params, idempotencyKey: b.idempotencyKey, options: b.options, seed: b.seed }));
        }
      }
      if (rest.startsWith('/jobs/')) {
        const tail = rest.slice('/jobs/'.length);
        const [id, what] = tail.split('/');
        if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw new HttpError(400, 'Bad job id');
        if (m === 'GET' && !what) return send(res, 200, await service.status(id));
        if (m === 'GET' && what === 'results') return send(res, 200, await service.results(id));
        if (m === 'POST' && what === 'cancel') return send(res, 200, await service.cancel(id));
      }
      throw new HttpError(404, `No IBM route ${m} ${url}`);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e && e.name === 'IbmError') throw new HttpError(ibmStatus[e.kind] || 502, e.message, { kind: e.kind });
      throw e;
    }
  }

  // ── Multi-Cloud QPU Hub (IonQ, AWS Braket, Azure Quantum, QuEra) ────────────
  let cloudHub = null;
  async function getCloudHub() {
    if (!cloudHub) {
      const { createCloudHub } = await import('./cloud_providers.js');
      cloudHub = createCloudHub({ settings: loadSettings, storeFile: path.join(DATA, 'cloud_jobs.json') });
    }
    return cloudHub;
  }
  async function cloudRoute(req, res, url, m) {
    const hub = await getCloudHub();
    const rest = url.slice('/api/v4/cloud'.length).replace(/\/$/, '') || '/';
    if (m === 'GET' && (rest === '/' || rest === '/providers')) return send(res, 200, { providers: hub.listProviders(), jobs: hub.jobs() });
    if (m === 'POST' && rest === '/credentials') {
      const b = await readJson(req);
      const id = String(b.provider || '').toLowerCase();
      if (!['ionq', 'braket', 'azure', 'quera'].includes(id)) throw new HttpError(400, 'Unknown cloud provider');
      const s = loadSettings();
      s.cloud = s.cloud || {};
      if (b.clear) { delete s.cloud[id]; saveSettings(s); cloudHub = null; return send(res, 200, { cleared: true, providers: (await getCloudHub()).listProviders() }); }
      const cur = s.cloud[id] || {};
      const next = { ...cur };
      if (typeof b.apiKey === 'string' && b.apiKey.trim() && !/[•]/.test(b.apiKey)) next.apiKey = b.apiKey.trim();
      if (typeof b.endpoint === 'string' && b.endpoint.trim()) next.endpoint = b.endpoint.trim();
      if (typeof b.defaultTarget === 'string' && b.defaultTarget.trim()) next.defaultTarget = b.defaultTarget.trim();
      if (typeof b.s3Bucket === 'string') next.s3Bucket = b.s3Bucket.trim();
      if (typeof b.region === 'string') next.region = b.region.trim();
      if (typeof b.resourceId === 'string') next.resourceId = b.resourceId.trim();
      s.cloud[id] = next; saveSettings(s); cloudHub = null;
      return send(res, 200, { saved: true, providers: (await getCloudHub()).listProviders() });
    }
    const jobMatch = /^\/(ionq|braket|azure|quera)\/jobs(?:\/([^/]+))?$/.exec(rest);
    if (jobMatch) {
      const [, prov, jobId] = jobMatch;
      if (m === 'POST' && !jobId) { const b = await readJson(req); return send(res, 200, await hub.submit(prov, b)); }
      if (m === 'GET' && jobId) return send(res, 200, await hub.status(prov, decodeURIComponent(jobId)));
    }
    throw new HttpError(404, `No Cloud QPU route ${m} ${url}`);
  }

  // ── BPMN processes ─────────────────────────────────────────────────────────
  // A process runs here, in the server, with the same services the canvas blocks use: the same
  // Python, the same engine, the same IBM credentials. Runs are kept so a page can follow one.
  let bpmn = null;
  const processRuns = new Map();
  async function getBpmn() {
    if (!bpmn) {
      const [model, engine, xml, handlers, rustGen, { createServices }] = await Promise.all([
        import('../bpmn/model.js'), import('../bpmn/engine.js'), import('../bpmn/xml.js'), import('../bpmn/handlers.js'), import('../bpmn/rust_codegen.js'), import('../flow/services.js'),
      ]);
      bpmn = { model, engine, xml, handlers, rustGen, createServices };
    }
    return bpmn;
  }
  const processServices = async () => {
    const b = await getBpmn();
    return b.createServices({ workspace: WORKSPACE, python: (loadSettings().python || {}).python || (loadSettings().python || {}).path });
  };
  async function processRoute(req, res, url, query, m) {
    const b = await getBpmn();
    const rest = url.slice('/api/v4/process'.length).replace(/\/$/, '') || '/';
    try {
      if (m === 'GET' && (rest === '/' || rest === '/elements')) {
        return send(res, 200, { groups: b.model.GROUPS, elements: Object.values(b.model.ELEMENTS), connections: b.model.CONNECTIONS, functions: Object.keys((await import('../bpmn/condition.js')).FUNCTIONS) });
      }
      if (m === 'POST' && rest === '/validate') {
        const body = await readJson(req);
        return send(res, 200, { problems: b.model.validate(body.process || body) });
      }
      if (m === 'POST' && rest === '/xml') {
        const body = await readJson(req);
        return send(res, 200, { xml: b.xml.toBpmnXml(body.process || body) });
      }
      if (m === 'POST' && rest === '/rust') {
        const body = await readJson(req);
        return send(res, 200, b.rustGen.generateRustWorkflow(body.process || body));
      }
      if (m === 'POST' && rest === '/import') {
        const body = await readJson(req);
        if (typeof body.xml !== 'string' || !body.xml.trim()) throw new HttpError(400, 'Send the BPMN XML as "xml".');
        if (body.xml.length > 8 * 1024 * 1024) throw new HttpError(413, 'That BPMN file is larger than 8 MB.');
        return send(res, 200, { process: b.xml.fromBpmnXml(body.xml) });
      }
      if (m === 'POST' && rest === '/run') {
        const body = await readJson(req);
        const process = body.process;
        if (!process || !Array.isArray(process.nodes)) throw new HttpError(400, 'Send the process as "process".');
        const services = await processServices();
        const id = `pr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const controller = new AbortController();
        const record = { id, name: process.name, startedAt: new Date().toISOString(), trace: [], status: 'running', controller };
        processRuns.set(id, record);
        for (const [k, r] of processRuns) if (processRuns.size > 50) processRuns.delete(k); else break;
        const runOne = (p, o = {}) => b.engine.runProcess(p, { ...o, handlers: b.handlers.createHandlers(services, { runProcess: runOne, depth: (o.depth || 0) + 1 }) });
        const handlers = b.handlers.createHandlers(services, { runProcess: runOne });
        const run = b.engine.runProcess(process, {
          variables: body.variables || {}, messages: body.messages || {}, answers: body.answers || {},
          handlers: body.dryRun ? { ...b.engine.dryRunHandlers(), ...(body.keepReal ? handlers : {}) } : handlers,
          maxSteps: Math.min(20000, Number(body.maxSteps) || 2000), signal: controller.signal,
          onEvent: (line) => record.trace.push(line),
        });
        if (body.wait === false) { run.then((r) => Object.assign(record, r, { status: r.status })).catch((e) => Object.assign(record, { status: 'failed', error: e.message })); return send(res, 200, { id, started: true }); }
        try {
          const r = await run;
          Object.assign(record, r, { status: r.status, controller: undefined });
          return send(res, 200, { id, ...r });
        } catch (e) {
          record.status = 'failed'; record.error = e.message;
          throw new HttpError(e.name === 'ProcessError' ? 400 : 500, e.message);
        }
      }
      if (m === 'GET' && rest.startsWith('/runs/')) {
        const r = processRuns.get(rest.slice('/runs/'.length));
        if (!r) throw new HttpError(404, 'That process run is not here any more.');
        return send(res, 200, { ...r, controller: undefined });
      }
      if (m === 'POST' && rest.startsWith('/stop/')) {
        const r = processRuns.get(rest.slice('/stop/'.length));
        if (!r) throw new HttpError(404, 'That process run is not here any more.');
        r.controller?.abort();
        return send(res, 200, { stopped: true });
      }
      throw new HttpError(404, `No process route ${m} ${url}`);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e && (e.name === 'ProcessError' || e.name === 'ConditionError' || e.name === 'BpmnError' || e.name === 'FlowError')) throw new HttpError(400, e.message);
      throw e;
    }
  }

  // ── security gate ──────────────────────────────────────────────────────────
  const TOKEN_ROUTES = [/^\/api\/github\//, /^\/api\/v4\/py\//, /^\/api\/v4\/ws\/(write|mkdir|move|copy|delete|restore)$/, /^\/api\/v4\/settings$/, /^\/api\/v4\/runs/, /^\/api\/v4\/flow\/(run|stop)$/, /^\/api\/v4\/ibm\//, /^\/api\/v4\/process\//, /^\/api\/v4\/apikeys$/, /^\/api\/v4\/oauth\//, /^\/api\/v4\/agent\//];
  function gate(req, url) {
    const host = String(req.headers.host || '');
    const hostname = host.replace(/:\d+$/, '');
    if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) throw new HttpError(403, 'This server only answers on localhost');
    const origin = req.headers.origin;
    const own = [`http://${host}`];
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (origin && !own.includes(origin)) throw new HttpError(403, 'Cross-origin request refused');
    if (unsafe && req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw new HttpError(403, 'Cross-site request refused');
    const needsToken = TOKEN_ROUTES.some(r => r.test(url)) && (unsafe || /^\/api\/(github|v4\/py)\//.test(url));
    if (needsToken && req.headers['x-sansqrit-token'] !== TOKEN) throw new HttpError(401, 'Missing or wrong session token');
  }

  function serveStatic(req, res, url) {
    let rel;
    try { rel = decodeURIComponent(url); } catch { throw new HttpError(400, 'Bad URL encoding'); }
    let base = PUBLIC;
    if (rel.startsWith('/core/')) { base = CORE; rel = rel.slice('/core'.length); }
    if (rel === '/' || rel === '') rel = '/index.html';
    const abs = path.resolve(base, '.' + rel);
    if (abs !== base && !abs.startsWith(base + path.sep)) throw new HttpError(400, 'Bad path');
    let file = abs;
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (base === CORE || path.extname(rel)) throw new HttpError(404, 'Not found');
      file = path.join(PUBLIC, 'index.html');           // SPA fallback for extension-less routes
    }
    const data = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  // ── v4 API ─────────────────────────────────────────────────────────────────
  async function api(req, res, url, query) {
    const m = req.method;

    if (m === 'GET' && url === '/api/v4/session') {
      // Same-origin pages can read this; other origins cannot (no CORS headers are ever sent).
      return send(res, 200, { token: TOKEN, version: VERSION, user: os.userInfo().username, platform: process.platform, node: process.version, workspace: path.basename(WORKSPACE) });
    }
    if (m === 'GET' && url === '/api/v4/system') {
      const heap = v8.getHeapStatistics();
      return send(res, 200, { cpus: os.cpus().length, cpuModel: (os.cpus()[0] || {}).model || '', totalMem: os.totalmem(), freeMem: os.freemem(), heapLimit: heap.heap_size_limit, heapUsed: heap.used_heap_size, uptime: process.uptime(), node: process.version, platform: `${os.type()} ${os.release()}`, arch: process.arch, version: VERSION });
    }
    // The saved IBM key lives in the same file, so it is left out of what a page is sent, and only
    // the IBM route may change it.
    if (url === '/api/v4/settings') {
      const shown = ({ ibm, ...rest }) => rest;
      if (m === 'GET') return send(res, 200, shown(loadSettings()));
      if (m === 'POST') { const s = { ...loadSettings(), ...shown((await readJson(req)) || {}) }; saveSettings(s); return send(res, 200, shown(s)); }
    }
    if (m === 'GET' && url === '/api/v4/blocks') { const b = getBlocks(); return send(res, 200, { blocks: b.BLOCKS, categories: b.CATS }); }
    // What this copy can read data from, decided without importing a single driver.
    if (m === 'GET' && url === '/api/v4/connectors') {
      const { listConnectors } = await import('../data/connectors.js');
      return send(res, 200, listConnectors());
    }
    // Each streaming connector, shown doing the thing it exists to do, on data made here and now.
    // Nothing leaves this computer: the API, the stream and the database are all local to the demo.
    if (m === 'GET' && url.startsWith('/api/v4/connectors/demo/')) {
      const what = url.slice('/api/v4/connectors/demo/'.length);
      const { connectorDemo } = await import('../data/demos.js');
      try { return send(res, 200, await connectorDemo(what)); }
      catch (e) { throw new HttpError(400, e.message); }
    }
    // The sample datasets, with licence, version, splits and the hash of the bytes on disk.
    if (m === 'GET' && url === '/api/v4/datasets') {
      const { listDatasets } = await import('../data/datasets.js');
      return send(res, 200, listDatasets());
    }
    if (m === 'GET' && url.startsWith('/api/v4/datasets/')) {
      const { describe, rows } = await import('../data/datasets.js');
      const [id, split] = url.slice('/api/v4/datasets/'.length).split('/').filter(Boolean);
      try { return send(res, 200, { ...describe(id), rows: split ? rows(id, split) : rows(id), split: split || 'all' }); }
      catch (e) { throw new HttpError(404, e.message); }
    }

    // ── keys for the public API (the key itself is shown once, then only its hash is kept) ──
    if (url === '/api/v4/apikeys') {
      if (m === 'GET') {
        const script = path.join(ROOT, 'scripts', 'mcp_server.mjs');
        const host = String(req.headers.host || 'localhost:3456');
        return send(res, 200, {
          keys: publicApi.keys.list(), api: PUBLIC_API_VERSION, limits: PUBLIC_LIMITS,
          document: '/api/public/v1/openapi.json', swagger: '/swagger',
          scopes: ALL_SCOPES, scopeDescriptions: SCOPE_DESCRIPTIONS,
          oauth: {
            clients: oauthService.listClients(),
            discovery: `http://${host}/.well-known/oauth-authorization-server`,
            tokenEndpoint: `http://${host}/oauth/token`,
            authorizeEndpoint: `http://${host}/oauth/authorize`,
          },
          mcp: {
            script,
            httpUrl: `http://${host}/mcp`,
            tools: mcpFull.tools().map((t) => t.name),
            config: JSON.stringify({ mcpServers: { sansqrit: { command: process.execPath, args: [script, '--full'], env: { SQV_API_KEY: '<your key>' } } } }, null, 2),
            httpConfig: JSON.stringify({ mcpServers: { sansqrit_http: { type: 'http', url: `http://${host}/mcp`, headers: { Authorization: 'Bearer <your API key or OAuth JWT>' } } } }, null, 2),
          },
        });
      }
      if (m === 'POST') {
        const b = await readJson(req);
        if (b.remove) return send(res, publicApi.keys.remove(b.remove) ? 200 : 404, { removed: true });
        return send(res, 200, publicApi.keys.create(b.name, b.scopes));
      }
    }

    // ── OAuth 2.0 client management (browser session protected) ──────────────
    if (url === '/api/v4/oauth/clients') {
      if (m === 'GET') {
        return send(res, 200, { clients: oauthService.listClients(), scopes: ALL_SCOPES, scopeDescriptions: SCOPE_DESCRIPTIONS });
      }
      if (m === 'POST') {
        const b = await readJson(req);
        if (b.remove) return send(res, oauthService.removeClient(b.remove) ? 200 : 404, { removed: true });
        return send(res, 200, oauthService.createClient(b || {}));
      }
    }

    // ── IBM Quantum Cloud & Multi-Cloud QPU Hub ───────────────────────────────
    if (url.startsWith('/api/v4/ibm')) return ibmRoute(req, res, url, query, m);
    if (url.startsWith('/api/v4/cloud')) return cloudRoute(req, res, url, m);
    // ── BPMN processes ────────────────────────────────────────────────────────
    if (url.startsWith('/api/v4/process')) return processRoute(req, res, url, query, m);

    // workspace
    if (url.startsWith('/api/v4/ws/')) {
      const op = url.slice('/api/v4/ws/'.length);
      if (m === 'GET' && op === 'list') { const abs = wsPath(query.get('path')); if (!fs.existsSync(abs)) throw new HttpError(404, 'Folder not found'); return send(res, 200, { path: relOf(abs), entries: listDir(abs) }); }
      if (m === 'GET' && op === 'tree') return send(res, 200, { entries: walk(WORKSPACE, []) });
      if (m === 'GET' && op === 'read') {
        const abs = wsPath(query.get('path'));
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, 'File not found');
        const st = fs.statSync(abs);
        if (st.size > MAX_READ) throw new HttpError(413, `File is ${st.size} bytes; the editor limit is ${MAX_READ}`);
        return send(res, 200, { ...entryOf(abs), content: fs.readFileSync(abs, 'utf8') });
      }
      if (m === 'GET' && op === 'search') {
        const q = String(query.get('q') || '').toLowerCase().trim();
        const all = walk(WORKSPACE, []);
        const hits = !q ? [] : all.filter(e => e.name.toLowerCase().includes(q)).slice(0, 50);
        if (q && hits.length < 50) {
          for (const e of all) {
            if (hits.length >= 50) break;
            if (e.type !== 'file' || e.size > 512 * 1024 || hits.includes(e)) continue;
            try { const text = fs.readFileSync(wsPath(e.path), 'utf8'); const i = text.toLowerCase().indexOf(q); if (i >= 0) hits.push({ ...e, snippet: text.slice(Math.max(0, i - 40), i + 80).replace(/\s+/g, ' ') }); } catch { /* unreadable */ }
          }
        }
        return send(res, 200, { hits });
      }
      if (m === 'GET' && op === 'history') {
        const dir = path.join(WORKSPACE, '.history', relOf(wsPath(query.get('path'))));
        const versions = fs.existsSync(dir) ? fs.readdirSync(dir).sort().reverse().map(v => ({ id: v, size: fs.statSync(path.join(dir, v)).size })) : [];
        return send(res, 200, { versions });
      }
      if (m === 'GET' && op === 'version') {
        const id = String(query.get('id') || '');
        if (!/^[0-9TZ-]+$/.test(id)) throw new HttpError(400, 'Bad version id');
        const f = path.join(WORKSPACE, '.history', relOf(wsPath(query.get('path'))), id);
        if (!fs.existsSync(f)) throw new HttpError(404, 'Version not found');
        return send(res, 200, { id, content: fs.readFileSync(f, 'utf8') });
      }
      if (m === 'POST') {
        const b = await readJson(req);
        if (op === 'write') {
          const abs = wsPath(b.path);
          if (abs === WORKSPACE) throw new HttpError(400, 'Missing file path');
          if (typeof b.content !== 'string') throw new HttpError(400, 'content must be a string');
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          if (b.create && fs.existsSync(abs)) throw new HttpError(409, 'A file with that name already exists');
          if (b.expectMtime && fs.existsSync(abs) && Math.abs(fs.statSync(abs).mtimeMs - b.expectMtime) > 2) throw new HttpError(409, 'File changed on disk since it was opened');
          if (!b.autosave) snapshot(abs);
          fs.writeFileSync(abs, b.content, 'utf8');
          return send(res, 200, entryOf(abs));
        }
        if (op === 'mkdir') { const abs = wsPath(b.path); if (fs.existsSync(abs)) throw new HttpError(409, 'Already exists'); fs.mkdirSync(abs, { recursive: true }); return send(res, 200, entryOf(abs)); }
        if (op === 'move' || op === 'copy') {
          const from = wsPath(b.from); let to = wsPath(b.to);
          if (!fs.existsSync(from)) throw new HttpError(404, 'Source not found');
          if (from === WORKSPACE) throw new HttpError(400, 'Cannot move the workspace root');
          if (op === 'copy' && fs.existsSync(to)) to = path.join(path.dirname(to), uniqueName(path.dirname(to), path.basename(to)));
          if (fs.existsSync(to)) throw new HttpError(409, 'Destination already exists');
          if (to.startsWith(from + path.sep)) throw new HttpError(400, 'Cannot move a folder into itself');
          fs.mkdirSync(path.dirname(to), { recursive: true });
          if (op === 'move') fs.renameSync(from, to); else fs.cpSync(from, to, { recursive: true });
          return send(res, 200, entryOf(to));
        }
        if (op === 'delete') {
          // Least destructive: move to the workspace trash instead of unlinking.
          const abs = wsPath(b.path);
          if (abs === WORKSPACE || !fs.existsSync(abs)) throw new HttpError(404, 'Not found');
          const trash = path.join(WORKSPACE, '.trash'); fs.mkdirSync(trash, { recursive: true });
          const dest = path.join(trash, `${new Date().toISOString().replace(/[:.]/g, '-')}__${path.basename(abs)}`);
          fs.renameSync(abs, dest);
          return send(res, 200, { ok: true, trashed: path.basename(dest) });
        }
        if (op === 'restore') {
          const id = String(b.id || '');
          if (!/^[0-9TZ-]+$/.test(id)) throw new HttpError(400, 'Bad version id');
          const abs = wsPath(b.path), f = path.join(WORKSPACE, '.history', relOf(abs), id);
          if (!fs.existsSync(f)) throw new HttpError(404, 'Version not found');
          snapshot(abs); fs.copyFileSync(f, abs);
          return send(res, 200, entryOf(abs));
        }
      }
      throw new HttpError(404, 'Unknown workspace operation');
    }

    // local read-only Git status & diff for the repo / workspace
    if (url.startsWith('/api/v4/git/') && m === 'GET') {
      const sub = url.slice('/api/v4/git/'.length);
      const runGit = (args) => {
        try {
          return { ok: true, out: execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 5000, maxBuffer: 2 * 1024 * 1024 }) };
        } catch (err) {
          return { ok: false, error: err.stderr || err.message || 'git unavailable' };
        }
      };
      if (sub === 'status') {
        const br = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
        if (!br.ok) return send(res, 200, { available: false, reason: String(br.error).slice(0, 240) });
        const st = runGit(['status', '--porcelain=v1']);
        const head = runGit(['log', '-n', '8', '--pretty=format:%h|%cs|%s']);
        const files = (st.out || '').split(/\r?\n/).filter(Boolean).map((line) => ({ code: line.slice(0, 2).trim(), path: line.slice(3).trim() }));
        const commits = (head.out || '').split(/\r?\n/).filter(Boolean).map((line) => { const [sha, date, ...rest] = line.split('|'); return { sha, date, subject: rest.join('|') }; });
        return send(res, 200, { available: true, branch: br.out.trim(), clean: files.length === 0, files, commits });
      }
      if (sub === 'diff') {
        const file = query.get('path');
        const args = file && !file.includes('..') && !file.startsWith('-') ? ['diff', '--', file] : ['diff', '--stat'];
        const d = runGit(args);
        return send(res, 200, { available: d.ok, diff: d.ok ? d.out.slice(0, 120000) : '', error: d.ok ? null : String(d.error).slice(0, 240) });
      }
      throw new HttpError(404, 'Unknown git operation');
    }

    // runs
    if (url === '/api/v4/runs' && m === 'GET') {
      let list = loadRunIndex();
      const kind = query.get('kind'), q = (query.get('q') || '').toLowerCase(), src = query.get('source');
      if (kind) list = list.filter(r => r.kind === kind);
      if (src) list = list.filter(r => r.source && r.source.path === src);
      if (q) list = list.filter(r => JSON.stringify(r).toLowerCase().includes(q));
      const limit = Math.min(1000, +query.get('limit') || 200);
      return send(res, 200, { total: list.length, runs: list.slice(0, limit) });
    }
    if (url === '/api/v4/runs' && m === 'POST') {
      const r = await readJson(req);
      r.id = r.id || `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      r.startedAt = r.startedAt || new Date().toISOString();
      const text = JSON.stringify(r);
      if (text.length > 6 * 1024 * 1024) throw new HttpError(413, 'Run record too large');
      fs.writeFileSync(runFile(r.id), text);
      const idx = loadRunIndex(); const i = idx.findIndex(x => x.id === r.id);
      if (i >= 0) idx[i] = runSummary(r); else idx.unshift(runSummary(r));
      return send(res, 200, runSummary(r));
    }
    if (url.startsWith('/api/v4/runs/')) {
      const id = url.slice('/api/v4/runs/'.length), f = runFile(id);
      if (m === 'GET') { if (!fs.existsSync(f)) throw new HttpError(404, 'Run not found'); return send(res, 200, JSON.parse(fs.readFileSync(f, 'utf8'))); }
      if (m === 'DELETE') { fs.rmSync(f, { force: true }); runIndex = loadRunIndex().filter(r => r.id !== id); return send(res, 200, { ok: true }); }
    }

    // read-only SQLite import from a database inside the workspace
    if (url === '/api/v4/data/sqlite' && m === 'POST') {
      const b = await readJson(req);
      const abs = wsPath(b.path), sql = String(b.query || '').trim().replace(/;\s*$/, '');
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, 'Database file not found in the workspace');
      if (!/^select\s/i.test(sql) || sql.includes(';')) throw new HttpError(400, 'Only a single SELECT statement is allowed');
      let sqlite;
      try { sqlite = await import('node:sqlite'); } catch { throw new HttpError(501, 'This Node version has no built-in SQLite (needs Node 22.5 or newer)'); }
      let db;
      try {
        db = new sqlite.DatabaseSync(abs, { readOnly: true });
        const st = db.prepare(sql), rows = [];
        for (const r of st.iterate()) { rows.push(r); if (rows.length >= 10000) break; }
        const columns = rows.length ? Object.keys(rows[0]) : [];
        return send(res, 200, { columns, rows: rows.map(r => columns.map(c => (typeof r[c] === 'bigint' ? Number(r[c]) : r[c] instanceof Uint8Array ? '(binary)' : r[c] ?? ''))), truncated: rows.length >= 10000 });
      } catch (e) { throw new HttpError(400, `SQLite: ${e.message}`); }
      finally { if (db) db.close(); }
    }

    // content-addressed store (persistent plans, recipes, results)
    if (url === '/api/v4/store' || url.startsWith('/api/v4/store/')) {
      const dir = path.join(DATA, 'store');
      fs.mkdirSync(dir, { recursive: true });
      const hash = url.slice('/api/v4/store/'.length);
      if (m === 'POST' && url === '/api/v4/store') {
        const b = await readJson(req);
        if (!b || typeof b.value !== 'object' || !b.value) throw new HttpError(400, 'value (object) is required');
        const text = JSON.stringify(b.value);
        if (text.length > 4 * 1024 * 1024) throw new HttpError(413, 'Stored object too large');
        const id = crypto.createHash('sha256').update(text).digest('hex'), f = path.join(dir, id + '.json');
        const existed = fs.existsSync(f);
        if (!existed) fs.writeFileSync(f, JSON.stringify({ label: String(b.label || '').slice(0, 200), kind: String(b.kind || 'object').slice(0, 40), savedAt: new Date().toISOString(), value: b.value }));
        return send(res, 200, { id, existed });
      }
      if (m === 'GET' && url === '/api/v4/store') {
        const items = fs.readdirSync(dir).filter(n => n.endsWith('.json')).map(n => {
          const e = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
          return { id: n.slice(0, -5), label: e.label, kind: e.kind, savedAt: e.savedAt, bytes: fs.statSync(path.join(dir, n)).size };
        }).sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
        return send(res, 200, { items });
      }
      if (m === 'GET' && /^[0-9a-f]{64}$/.test(hash)) {
        const f = path.join(dir, hash + '.json');
        if (!fs.existsSync(f)) throw new HttpError(404, 'Not found');
        const e = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (crypto.createHash('sha256').update(JSON.stringify(e.value)).digest('hex') !== hash) throw new HttpError(409, 'Stored object failed its integrity check');
        return send(res, 200, e);
      }
      throw new HttpError(404, 'Unknown store operation');
    }

    // tool registry over REST (pure computations, run in a worker with a time limit)
    if (m === 'GET' && url === '/api/v4/tools') {
      const { TOOLS } = await import('../core/tools.js');
      return send(res, 200, { tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema })) });
    }
    const toolCall = m === 'POST' && /^\/api\/v4\/tools\/(\w+)$/.exec(url);
    if (toolCall) {
      const args = await readJson(req);
      const { Worker } = await import('node:worker_threads');
      const out = await new Promise((resolve) => {
        const w = new Worker(new URL('./tool_worker.js', import.meta.url), { workerData: { name: toolCall[1], args }, resourceLimits: { maxOldGenerationSizeMb: 2048 } });
        const timer = setTimeout(() => { w.terminate(); resolve({ ok: false, error: 'Stopped after 120 seconds' }); }, 120000);
        const finish = (v) => { clearTimeout(timer); resolve(v); w.terminate(); };
        w.once('message', finish);
        w.once('error', (e) => finish({ ok: false, error: e.message }));
      });
      return send(res, out.ok ? 200 : 400, out.ok ? { result: out.result } : { error: out.error });
    }

    // native Rust engine
    if (m === 'GET' && url === '/api/v4/engine') {
      const { engineCatalog } = await import('./engine.js');
      try { return send(res, 200, { operations: await engineCatalog() }); } catch (e) { throw new HttpError(503, e.message); }
    }
    const engineCall = m === 'POST' && /^\/api\/v4\/engine\/(\w+)$/.exec(url);
    if (engineCall) {
      const { runEngine } = await import('./engine.js');
      const args = await readJson(req);
      try { return send(res, 200, { result: await runEngine(engineCall[1], args) }); } catch (e) { throw new HttpError(e.engine ? 400 : 503, e.message); }
    }

    // the flow canvas, and the assistant that uses the user's own model keys
    if (url.startsWith('/api/v4/flow') || url.startsWith('/api/v4/agent/')) {
      const handler = url.startsWith('/api/v4/flow') ? getFlowApi() : await getAgentApi();
      const ctx = {
        method: m, path: url, query, readJson: () => readJson(req), send: (status, obj) => send(res, status, obj),
        stream: () => {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson;charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
          return { write: (obj) => { if (!res.writableEnded) res.write(`${JSON.stringify(obj)}\n`); }, close: () => res.end(), onClose: (fn) => res.on('close', fn) };
        },
      };
      if (await handler.handle(ctx)) return;
    }

    // python kernel
    if (url.startsWith('/api/v4/py/')) {
      const py = await getPyApi();
      if (!py) return send(res, 503, { error: 'Python bridge module is not available', detail: pyApiError ? String(pyApiError.message) : '' });
      const ctx = {
        method: m, path: url, query, readJson: () => readJson(req), send: (status, obj) => send(res, status, obj),
        sse: () => {
          res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
          return { write: (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }, close: () => res.end(), onClose: (fn) => res.on('close', fn) };
        },
      };
      if (await py.handle(ctx)) return;
    }
    throw new HttpError(404, 'Not found');
  }

  // ── OAuth 2.0 + Full-Environment Public API + Streamable HTTP MCP ──────────
  const oauthService = createOAuthService({ dataDir: DATA });
  const envHooks = {
    async systemStatus() {
      const heap = v8.getHeapStatistics();
      const ops = await engineCatalog().catch(() => []);
      return {
        version: VERSION, api: PUBLIC_API_VERSION, node: process.version,
        platform: `${os.type()} ${os.release()}`, arch: process.arch,
        cpus: os.cpus().length, totalMem: os.totalmem(), freeMem: os.freemem(),
        heapUsed: heap.used_heap_size, uptimeSeconds: Math.round(process.uptime()),
        engineOperations: Array.isArray(ops) ? ops.length : 0,
        workspaceFiles: walk(WORKSPACE, []).filter((e) => e.type === 'file').length,
        savedRuns: loadRunIndex().length,
        oauthClients: oauthService.listClients().length,
      };
    },
    async getSettings() {
      const { ibm: _ibm, ...safe } = loadSettings();
      return safe;
    },
    async patchSettings(patch) {
      const { ibm: _ibm, ...safePatch } = patch || {};
      const next = { ...loadSettings(), ...safePatch };
      saveSettings(next);
      const { ibm: _ibm2, ...shown } = next;
      return shown;
    },
    async listWorkspace(rel = '') {
      const abs = wsPath(rel);
      if (!fs.existsSync(abs)) throw new HttpError(404, 'Folder not found');
      return { path: relOf(abs), entries: listDir(abs) };
    },
    async readWorkspaceFile(rel) {
      const abs = wsPath(rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, 'File not found');
      const st = fs.statSync(abs);
      if (st.size > MAX_READ) throw new HttpError(413, `File exceeds ${MAX_READ} bytes`);
      return { ...entryOf(abs), content: fs.readFileSync(abs, 'utf8') };
    },
    async writeWorkspaceFile({ path: rel, content, createOnly = false }) {
      const abs = wsPath(rel);
      if (abs === WORKSPACE) throw new HttpError(400, 'Missing file path');
      if (createOnly && fs.existsSync(abs)) throw new HttpError(409, 'File already exists');
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      snapshot(abs);
      fs.writeFileSync(abs, String(content), 'utf8');
      return entryOf(abs);
    },
    async deleteWorkspaceFile(rel) {
      const abs = wsPath(rel);
      if (abs === WORKSPACE || !fs.existsSync(abs)) throw new HttpError(404, 'File not found');
      const trash = path.join(WORKSPACE, '.trash');
      fs.mkdirSync(trash, { recursive: true });
      const dest = path.join(trash, `${new Date().toISOString().replace(/[:.]/g, '-')}__${path.basename(abs)}`);
      fs.renameSync(abs, dest);
      return { ok: true, trashed: path.basename(dest) };
    },
    async listRuns({ kind = '', q = '', limit = 100 } = {}) {
      let list = loadRunIndex();
      if (kind) list = list.filter((r) => r.kind === kind);
      if (q) list = list.filter((r) => JSON.stringify(r).toLowerCase().includes(q.toLowerCase()));
      const lim = Math.min(500, Math.max(1, Number(limit) || 100));
      return { total: list.length, runs: list.slice(0, lim) };
    },
    async getRun(id) {
      const f = runFile(id);
      if (!fs.existsSync(f)) throw new HttpError(404, 'Run not found');
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    },
    async saveRun(record) {
      const r = { ...record };
      r.id = r.id || `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      r.startedAt = r.startedAt || new Date().toISOString();
      const text = JSON.stringify(r);
      if (text.length > 6 * 1024 * 1024) throw new HttpError(413, 'Run record too large');
      fs.writeFileSync(runFile(r.id), text);
      const idx = loadRunIndex();
      const i = idx.findIndex((x) => x.id === r.id);
      if (i >= 0) idx[i] = runSummary(r); else idx.unshift(runSummary(r));
      return runSummary(r);
    },
    async deleteRun(id) {
      fs.rmSync(runFile(id), { force: true });
      runIndex = loadRunIndex().filter((r) => r.id !== id);
      return { ok: true, id };
    },
    async validateWorkflow(processObj) {
      const b = await getBpmn();
      return { problems: b.model.validate(processObj) };
    },
    async runWorkflow({ process: processObj, variables = {}, dryRun = false }) {
      const b = await getBpmn();
      const services = await processServices();
      const runOne = (p, o = {}) => b.engine.runProcess(p, { ...o, handlers: b.handlers.createHandlers(services, { runProcess: runOne, depth: (o.depth || 0) + 1 }) });
      const handlers = b.handlers.createHandlers(services, { runProcess: runOne });
      return b.engine.runProcess(processObj, { variables, handlers: dryRun ? b.engine.dryRunHandlers() : handlers, maxSteps: 2000 });
    },
  };

  const publicApi = createPublicApi({
    dataDir: DATA,
    catalog: () => { try { return engineCatalog(); } catch { return []; } },
    run: (name, args, seconds) => runEngine(name, args, (seconds || 120) * 1000),
    engineVersion: (() => { try { return VERSION; } catch { return 'unknown'; } })(),
    appVersion: VERSION,
    oauth: oauthService,
    env: envHooks,
  });
  const mcpFull = createMcpServer({ api: publicApi, name: 'sansqrit-visual', version: VERSION, envControl: true });

  async function readBodyFlexible(req, maxBytes = PUBLIC_LIMITS.bodyBytes + 1024) {
    let bytes = 0;
    const raw = await new Promise((resolve, reject) => {
      const parts = [];
      req.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > maxBytes) { reject(new HttpError(413, `Body exceeds ${maxBytes} bytes`)); req.destroy(); return; }
        parts.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
      req.on('error', reject);
    });
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!raw.trim()) return { body: {}, bytes };
    if (ct.includes('application/x-www-form-urlencoded')) {
      return { body: Object.fromEntries(new URLSearchParams(raw).entries()), bytes };
    }
    try { return { body: JSON.parse(raw), bytes }; } catch { throw new HttpError(400, 'Request body is not valid JSON'); }
  }

  async function oauthRoute(req, res) {
    const parsed = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBodyFlexible(req, 256 * 1024) : { body: {} };
    const out = oauthService.handle({ method: req.method, url: req.url, host: String(req.headers.host || 'localhost:3456'), headers: req.headers, body: parsed.body });
    if (!out) return send(res, 404, { error: 'Unknown OAuth endpoint' });
    if (out.isRaw) {
      res.writeHead(out.status, { 'X-Content-Type-Options': 'nosniff', ...(out.headers || {}) });
      res.end(out.body);
      return;
    }
    res.writeHead(out.status, { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(out.headers || {}) });
    res.end(JSON.stringify(out.body));
  }

  async function mcpHttpRoute(req, res) {
    if (req.method === 'GET') {
      const host = String(req.headers.host || 'localhost:3456');
      return send(res, 200, {
        name: 'sansqrit-visual', version: VERSION, protocolVersion: mcpFull.PROTOCOL_VERSION,
        transport: 'streamable-http', endpoint: `http://${host}/mcp`,
        auth: ['Authorization: Bearer <sqv_api_key>', 'Authorization: Bearer <oauth2_jwt>'],
        oauthDiscovery: `http://${host}/.well-known/oauth-authorization-server`,
        swagger: `http://${host}/swagger`,
        tools: mcpFull.tools().map((t) => ({ name: t.name, title: t.title })),
      });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Use GET for MCP discovery or POST for JSON-RPC 2.0' });
    const { body } = await readBodyFlexible(req);
    const authHeader = req.headers.authorization || (req.headers['x-api-key'] ? `Bearer ${req.headers['x-api-key']}` : null);
    const reply = await mcpFull.handleMessage(body, { authHeader, stateless: true });
    if (reply === null) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(reply));
  }

  async function publicRoute(req, res) {
    const cleanPath = req.url.split('?')[0];
    if (req.method === 'GET' && (cleanPath === '/api/public/v1/docs' || cleanPath === '/api/public/v1/swagger')) {
      res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      return res.end(renderSwaggerHtml({ specUrl: '/api/public/v1/openapi.json' }));
    }
    if (cleanPath === '/api/public/v1/mcp') return mcpHttpRoute(req, res);
    let raw = '';
    let bytes = 0;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      raw = await new Promise((resolve, reject) => {
        const parts = [];
        req.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > PUBLIC_LIMITS.bodyBytes + 1024) { reject(new HttpError(413, `The body is over ${PUBLIC_LIMITS.bodyBytes} bytes`)); req.destroy(); return; }
          parts.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
        req.on('error', reject);
      });
    }
    let body = null;
    if (raw) { try { body = JSON.parse(raw); } catch { return send(res, 400, { error: 'The body is not valid JSON', code: 'bad_json' }); } }
    const answer = await publicApi.handle({ method: req.method, url: req.url, headers: req.headers, body, bodyBytes: bytes });
    if (!answer) return send(res, 404, { error: 'No such route', code: 'no_route' });
    res.writeHead(answer.status, { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Sansqrit-Api': PUBLIC_API_VERSION });
    res.end(JSON.stringify(answer.body));
    return undefined;
  }

  server.on('request', async (req, res) => {
    const url = req.url.split('?')[0];
    try {
      gate(req, url);
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (url === '/swagger' || url === '/swagger/' || url === '/api-docs') {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
        return res.end(renderSwaggerHtml({ specUrl: '/api/public/v1/openapi.json' }));
      }
      if (url.startsWith('/oauth/') || url.startsWith('/.well-known/oauth-')) return await oauthRoute(req, res);
      if (url === '/mcp' || url === '/mcp/') return await mcpHttpRoute(req, res);
      if (url.startsWith('/api/public/')) return await publicRoute(req, res);
      if (url.startsWith('/api/v4/')) return await api(req, res, url, new URL('http://x' + req.url).searchParams);
      if (url.startsWith('/api/')) return legacy(req, res);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      return serveStatic(req, res, url);
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch { /* already closed */ } return; }
      const status = e.status || 500;
      if (status === 500) console.error('[v4]', e);
      send(res, status, { error: e.message || 'Internal error' });
    }
  });

  seedWorkspace(WORKSPACE);
  return { TOKEN, WORKSPACE, DATA, stop: async () => { if (pyApi && pyApi.stop) { try { await pyApi.stop(); } catch { /* ignore */ } } if (flowApi) { try { await flowApi.stop(); } catch { /* ignore */ } } } };
}

/** First-run content so the workspace is never empty. */
function seedWorkspace(WORKSPACE) {
  if (fs.readdirSync(WORKSPACE).some(n => !n.startsWith('.'))) return;
  const w = (rel, obj) => { const f = path.join(WORKSPACE, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2)); };
  w('Getting started/Bell pair.sqc', { name: 'Bell pair', qubits: 2, clbits: 2, phase: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }], gates: {}, meta: { description: 'Two maximally entangled qubits. Expect 00 and 11 with equal probability and never 01 or 10.' } });
  w('Getting started/GHZ 5.sqc', { name: 'GHZ 5', qubits: 5, clbits: 5, phase: 0, ops: [{ gate: 'h', qubits: [0] }, ...[0, 1, 2, 3].map(i => ({ gate: 'cx', qubits: [i, i + 1] })), ...[0, 1, 2, 3, 4].map(i => ({ gate: 'measure', qubits: [i], clbits: [i] }))], gates: {}, meta: { description: 'Five-qubit GHZ state: 00000 and 11111 only.' } });
  w('Getting started/Teleportation.sqc', { name: 'Teleportation', qubits: 3, clbits: 3, phase: 0, ops: [
    { gate: 'ry', qubits: [0], params: ['pi/3'] }, { gate: 'rz', qubits: [0], params: ['pi/5'] }, { gate: 'barrier', qubits: [0, 1, 2] },
    { gate: 'h', qubits: [1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'h', qubits: [0] },
    { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] },
    { gate: 'x', qubits: [2], cond: { bits: [1], value: 1 } }, { gate: 'z', qubits: [2], cond: { bits: [0], value: 1 } }], gates: {}, meta: { description: 'Dynamic circuit: mid-circuit measurement with classical feed-forward moves the state of q0 onto q2.' } });
  w('Getting started/Welcome.sqnb', { format: 'sansqrit.notebook/1', title: 'Welcome', defaultLanguage: 'circuit', cells: [
    { id: 'c1', type: 'markdown', source: '# Welcome to Sansqrit Visual\n\nThis notebook mixes **Markdown**, **OpenQASM circuits**, **Sansqrit DSL** and **Python** cells. Run a cell with `Ctrl+Enter`, or everything with **Run all**.\n\n- Circuit cells run on the local simulators in your browser and show a histogram, the state vector and a Q-sphere.\n- DSL cells run the classic Sanskrit interpreter on the local server.\n- Python cells run in the Sansqrit Python kernel (attach it from the compute selector at the top right).' },
    { id: 'c2', type: 'code', language: 'qasm', source: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[3] q;\nbit[3] c;\nh q[0];\ncx q[0], q[1];\ncx q[1], q[2];\nc = measure q;' },
    { id: 'c3', type: 'code', language: 'dsl', source: 'q = qubits(2)\nH(q[0])\nCNOT(q[0], q[1])\nprint(measure_all(q, shots=200))' },
    { id: 'c4', type: 'code', language: 'python', source: 'import sansqrit as sq\nsq.search("maxcut")' },
  ] });
  w('Getting started/README.md', '# Workspace\n\nEverything you create is stored as plain files in the `workspace/` folder next to the app:\n\n| Extension | What it is |\n|---|---|\n| `.sqnb` | Notebook |\n| `.sqc` | Circuit (composer) |\n| `.sq` | Sansqrit DSL program |\n| `.qasm` | OpenQASM 2 or 3 |\n| `.sanskrit` | Flow canvas |\n\nDeleted files go to `workspace/.trash`, and every save keeps a version in `workspace/.history`.\n');
}
