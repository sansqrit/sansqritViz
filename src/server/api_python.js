/**
 * src/server/api_python.js — HTTP routes for the Python kernel, mounted under /api/v4/py/.
 *
 *   const py = createPythonApi({ root, getConfig, saveConfig });
 *   if (await py.handle(ctx)) return;          // ctx: { method, path, query, readJson(), send(status, obj), sse() }
 *
 * getConfig()  → { python?: string, sdkSrc?: string } (sync or async; may return nothing)
 * saveConfig({ python, sdkSrc }) persists it (sync or async).
 *
 * Authentication and origin checks belong to the caller; none are done here.
 *
 * There are two Python processes. Notebooks and the other pages share one. The Terminal page adds
 * `?session=terminal` and gets its own, so stopping or restarting it leaves notebooks alone.
 *
 * Routes
 *   GET  /api/v4/py/status
 *   POST /api/v4/py/start | stop | restart | interrupt
 *   GET  /api/v4/py/config            POST /api/v4/py/config { python?, sdkSrc?, restart? }
 *   GET  /api/v4/py/ops
 *   POST /api/v4/py/call              { op, args?, timeoutMs? }
 *   POST /api/v4/py/exec              { code, cell_id?, timeoutMs? }
 *   POST /api/v4/py/exec-stream       { code, cell_id?, timeoutMs?, op?: 'exec' | 'run_sq' }   (Server-Sent Events)
 */
import fs from 'node:fs';
import path from 'node:path';
import { PyKernel, KernelError, resolveKernelConfig } from './pybridge.js';
import { Circuit } from '../core/circuit.js';
import { evalParam, freeSymbols } from '../core/expr.js';

const PREFIX = '/api/v4/py/';
const MAX_TIMEOUT_MS = 30 * 60 * 1000;
const PYTHON_NAME = /^(python[\d.]*w?|pypy[\d.]*)(\.exe)?$/i;

function clampTimeout(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, MAX_TIMEOUT_MS);
}

/** Locate an executable given a path or a bare command name. Returns the absolute path or null. */
function findExecutable(cmd) {
  if (!cmd) return null;
  if (cmd.includes('/') || cmd.includes('\\')) { try { return fs.statSync(cmd).isFile() ? path.resolve(cmd) : null; } catch { return null; } }
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of ['', ...exts]) {
      const p = path.join(dir, cmd + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* keep looking */ }
    }
  }
  return null;
}

/**
 * Make a visual circuit safe for the kernel: validate it, inline custom gates, bind the given
 * parameters and evaluate every parameter that has no free symbol with the app's own expression
 * evaluator (so "pi/2", "asin(0.5)" … mean exactly what they mean in the composer).
 * Returns { circuit, params } where params holds only values that are still needed.
 */
export function prepareCircuit(json, params) {
  if (!json || typeof json !== 'object' || typeof json.schema === 'string') return { circuit: json, params };
  const c = Circuit.from(json);
  c.validate();
  const flat = c.expand();
  const env = params && typeof params === 'object' ? params : {};
  const stillFree = new Set();
  const resolve = (p) => {
    if (typeof p === 'number') return p;
    const free = [...freeSymbols(p)].filter(s => !Object.prototype.hasOwnProperty.call(env, s));
    if (free.length) { free.forEach(s => stillFree.add(s)); return p; }
    return evalParam(p, env);
  };
  flat.ops = flat.ops.map(op => (op.params ? { ...op, params: op.params.map(resolve) } : op));
  flat.phase = resolve(flat.phase || 0);
  const rest = {};
  for (const k of Object.keys(env)) if (stillFree.size) rest[k] = env[k];
  return { circuit: flat.toJSON(), params: stillFree.size ? rest : undefined };
}

function prepareArgs(args) {
  if (!args || typeof args !== 'object') return args;
  const out = { ...args };
  if (out.circuit && typeof out.circuit === 'object') {
    const p = prepareCircuit(out.circuit, out.params);
    out.circuit = p.circuit;
    if (p.params === undefined) delete out.params; else out.params = p.params;
  }
  if (out.args && typeof out.args === 'object' && out.args.circuit && typeof out.args.circuit === 'object') {
    out.args = { ...out.args, circuit: prepareCircuit(out.args.circuit, out.args.params).circuit };
    delete out.args.params;
  }
  return out;
}

function errorBody(e) {
  if (e instanceof KernelError) return { ok: false, error: e.toJSON() };
  return { ok: false, error: { type: e.name || 'Error', message: e.message } };
}

const TRANSPORT_STATUS = { KERNEL_TIMEOUT: 504, KERNEL_START_FAILED: 503, KERNEL_EXITED: 503, KERNEL_STOPPED: 503, KERNEL_INTERRUPTED: 409, BAD_ARGS: 400 };

export function createPythonApi({ root, getConfig, saveConfig, kernelOptions } = {}) {
  const kernel = new PyKernel({ root, ...(kernelOptions || {}) });
  let configLoaded = false;

  let terminal = null;
  /** The Terminal's own process; the object is made on first use and Python starts on the first run. */
  const terminalKernel = () => terminal || (terminal = new PyKernel({ ...kernel.config }));
  const bothKernels = () => [kernel, terminal].filter(Boolean);
  async function stop() { await Promise.all(bothKernels().map((k) => k.stop())); }

  async function loadConfig() {
    if (configLoaded) return;
    configLoaded = true;
    try {
      const cfg = (getConfig && await getConfig()) || {};
      const patch = {};
      if (cfg.python) patch.python = cfg.python;
      if (cfg.sdkSrc) patch.sdkSrc = cfg.sdkSrc;
      if (Object.keys(patch).length) kernel.configure(patch);
    } catch { /* a broken settings file must not take the API down; defaults apply */ }
  }

  function configView() {
    const r = resolveKernelConfig(kernel.config);
    return {
      python: kernel.config.python || null, sdkSrc: kernel.config.sdkSrc || null,
      resolved: { python: r.python, pythonSource: r.pythonSource, pythonFound: findExecutable(r.python), sdkSrc: r.sdkSrc, sdkSource: r.sdkSource, workspace: r.workspace, home: r.home },
      resolution: ['saved settings', 'SANSQRIT_PYTHON / SANSQRIT_SDK_SRC', '<project>/.venv', 'python on PATH'],
    };
  }

  async function allowedOps(k) {
    const hello = k.hello || await k.start();
    return new Set([...(hello.capabilities || []), ...Object.keys(hello.unavailable || {})]);
  }

  /** Run an op and translate the outcome to { status, body }. Op-level failures are 200 with ok:false. */
  async function run(k, op, args, timeoutMs, onStream) {
    try {
      const result = await k.call(op, args, { timeoutMs, onStream });
      return { status: 200, body: { ok: true, result } };
    } catch (e) {
      const status = e instanceof KernelError && !e.kernel ? (TRANSPORT_STATUS[e.code] || 500) : 200;
      return { status, body: errorBody(e) };
    }
  }

  async function handle(ctx) {
    if (!ctx.path.startsWith(PREFIX)) return false;
    const route = ctx.path.slice(PREFIX.length).replace(/\/+$/, '');
    const method = ctx.method.toUpperCase();
    await loadConfig();
    try {
      const session = ctx.query ? ctx.query.get('session') : null;
      if (session && session !== 'terminal') { ctx.send(400, { ok: false, error: { type: 'BadRequest', message: `Unknown Python session "${session}"` } }); return true; }
      const k = session ? terminalKernel() : kernel;
      if (route === 'status' && method === 'GET') {
        if (ctx.query && ctx.query.get('start') === '1' && k.state === 'stopped') await k.start().catch(() => {});
        ctx.send(200, { ok: true, status: k.status(), stderr: k.stderrTail(20) });
        return true;
      }
      if (['start', 'stop', 'restart', 'interrupt'].includes(route) && method === 'POST') {
        // Stop in the Terminal must also drop anything still waiting, so it cannot run afterwards.
        try { await (route === 'interrupt' && session ? k.interrupt({ dropQueued: true }) : k[route]()); }
        catch (e) { ctx.send(503, { ...errorBody(e), status: k.status(), stderr: k.stderrTail(20) }); return true; }
        ctx.send(200, { ok: true, status: k.status() });
        return true;
      }
      if (route === 'config' && method === 'GET') { ctx.send(200, { ok: true, config: configView() }); return true; }
      if (route === 'config' && method === 'POST') {
        const body = (await ctx.readJson()) || {};
        const next = {};
        if ('python' in body) {
          if (body.python === null || body.python === '') next.python = undefined;
          else {
            const found = typeof body.python === 'string' ? findExecutable(body.python) : null;
            if (!found) { ctx.send(400, { ok: false, error: { type: 'ConfigError', message: `Python interpreter not found: ${body.python}` } }); return true; }
            if (!PYTHON_NAME.test(path.basename(found))) { ctx.send(400, { ok: false, error: { type: 'ConfigError', message: `Not a Python interpreter (expected python, python3, python.exe …): ${path.basename(found)}` } }); return true; }
            next.python = body.python.includes('/') || body.python.includes('\\') ? found : body.python;
          }
        }
        if ('sdkSrc' in body) {
          if (body.sdkSrc === null || body.sdkSrc === '') next.sdkSrc = undefined;
          else {
            const dir = typeof body.sdkSrc === 'string' ? path.resolve(body.sdkSrc) : '';
            if (!dir || !fs.existsSync(path.join(dir, 'sansqrit', '__init__.py'))) { ctx.send(400, { ok: false, error: { type: 'ConfigError', message: `No sansqrit package in ${body.sdkSrc} (expected <folder>/sansqrit/__init__.py)` } }); return true; }
            next.sdkSrc = dir;
          }
        }
        kernel.configure(next);
        if (saveConfig) await saveConfig({ python: kernel.config.python || null, sdkSrc: kernel.config.sdkSrc || null });
        terminal?.configure(next);
        let restartError = null;
        for (const one of bothKernels()) {
          if (body.restart !== false && one.state !== 'stopped') { try { await one.restart(); } catch (e) { restartError = errorBody(e).error; } }
        }
        ctx.send(200, { ok: !restartError, config: configView(), status: kernel.status(), ...(restartError ? { error: restartError } : {}) });
        return true;
      }
      if (route === 'ops' && method === 'GET') {
        let hello;
        try { hello = k.hello || await k.start(); } catch (e) { ctx.send(503, { ...errorBody(e), status: k.status() }); return true; }
        ctx.send(200, { ok: true, capabilities: hello.capabilities, unavailable: hello.unavailable, degraded: hello.degraded });
        return true;
      }
      if ((route === 'call' || route === 'exec' || route === 'exec-stream') && method === 'POST') {
        const body = (await ctx.readJson()) || {};
        let op, args;
        if (route === 'call') { op = body.op; args = body.args || {}; }
        else {
          op = route === 'exec-stream' && body.op === 'run_sq' ? 'run_sq' : 'exec';
          if (typeof body.code !== 'string') { ctx.send(400, { ok: false, error: { type: 'BadRequest', message: '"code" (string) is required' } }); return true; }
          args = { code: body.code, cell_id: body.cell_id ?? null };
        }
        if (typeof op !== 'string' || !op) { ctx.send(400, { ok: false, error: { type: 'BadRequest', message: '"op" (string) is required' } }); return true; }
        const mark = k.interrupts;                       // Stop can arrive while Python is still starting
        let allowed;
        try { allowed = await allowedOps(k); } catch (e) { ctx.send(503, { ...errorBody(e), status: k.status(), stderr: k.stderrTail(20) }); return true; }
        if (!allowed.has(op)) { ctx.send(400, { ok: false, error: { type: 'BadRequest', code: 'UNKNOWN_OP', message: `Unknown kernel op "${op}"`, details: { ops: [...allowed].sort() } } }); return true; }
        try { args = prepareArgs(args); } catch (e) { ctx.send(200, { ok: false, error: { type: e.name === 'Error' ? 'CircuitError' : (e.constructor && e.constructor.name) || 'CircuitError', code: 'CIRCUIT_INVALID', message: e.message } }); return true; }
        const timeoutMs = clampTimeout(body.timeoutMs, k.defaultTimeoutMs);
        const stoppedFirst = () => (k.interrupts === mark ? null : { status: 409, body: { ok: false, error: { type: 'KernelError', code: 'KERNEL_INTERRUPTED', message: 'Stopped before it started; nothing was run' } } });
        if (route !== 'exec-stream') {
          const r = stoppedFirst() || await run(k, op, args, timeoutMs);
          ctx.send(r.status, r.body);
          return true;
        }
        const sse = ctx.sse();
        sse.write('start', { op, cell_id: args.cell_id ?? null });
        const r = stoppedFirst() || await run(k, op, args, timeoutMs, (ev) => {
          if (ev.name === 'display') sse.write('display', ev.display);
          else sse.write('stream', { name: ev.name, text: ev.text });
        });
        sse.write('done', r.body);
        sse.close();
        return true;
      }
      ctx.send(404, { ok: false, error: { type: 'NotFound', message: `No Python route ${method} ${ctx.path}` } });
      return true;
    } catch (e) {
      try { ctx.send(500, errorBody(e)); } catch { /* response already started */ }
      return true;
    }
  }

  return { kernel, terminalKernel, handle, stop, prepareCircuit };
}

export default createPythonApi;
