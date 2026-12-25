/**
 * src/server/pybridge.js — manages the long-lived Python kernel (bridge/sansqrit_kernel.py).
 *
 * The kernel speaks JSON lines: one request per line on stdin, one reply per line on stdout,
 * plus unsolicited `stream` / `display` events while a request runs. See the header of
 * bridge/sansqrit_kernel.py for the protocol.
 *
 * Calls are serialised: the Sansqrit DSL keeps process-global state (runtime.last_engine()),
 * and the notebook namespace is shared, so only one request is in flight at a time.
 *
 * interrupt() and a per-call timeout both KILL the child and start a new one. Python offers no
 * safe way to abort arbitrary native code from outside on Windows, so the notebook namespace
 * (variables defined by earlier `exec` calls) and the MatrixEngine caches are lost. Queued calls
 * survive and run on the new kernel.
 */
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(HERE, '..', '..');
export const DEFAULT_SDK_SRC = path.join(os.homedir(), 'OneDrive', 'Documents', 'sansqrit', 'Sansqrit_V2_Claude_Complete_Handoff', 'Sansqrit_V2_Claude_Handoff', 'src');

/** Error raised for a failed kernel call. `kernel` is true when the kernel itself replied with ok:false. */
export class KernelError extends Error {
  constructor(message, fields = {}) {
    super(message);
    this.name = 'KernelError';
    Object.assign(this, fields);
  }
  toJSON() {
    const { type, code, message, hint, details, traceback, missing_module, source, elapsed_ms } = this;
    return { type: type || this.name, code, message, hint, details, traceback, missing_module, source, elapsed_ms };
  }
}

function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

/**
 * Resolve the interpreter and SDK source.
 * Order: explicit config → SANSQRIT_PYTHON / SANSQRIT_SDK_SRC → <root>/.venv → `python` on PATH.
 * SDK source defaults to DEFAULT_SDK_SRC when that folder exists; otherwise an installed
 * `sansqrit` package is used (PYTHONPATH is left alone).
 */
export function resolveKernelConfig(config = {}, env = process.env) {
  const root = path.resolve(config.root || DEFAULT_ROOT);
  let python, pythonSource;
  const venv = process.platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe') : path.join(root, '.venv', 'bin', 'python');
  if (config.python) { python = config.python; pythonSource = 'config'; }
  else if (env.SANSQRIT_PYTHON) { python = env.SANSQRIT_PYTHON; pythonSource = 'env:SANSQRIT_PYTHON'; }
  else if (isFile(venv)) { python = venv; pythonSource = 'venv'; }
  else { python = process.platform === 'win32' ? 'python' : 'python3'; pythonSource = 'path'; }
  let sdkSrc = null, sdkSource = 'installed-package';
  if (config.sdkSrc) { sdkSrc = config.sdkSrc; sdkSource = 'config'; }
  else if (env.SANSQRIT_SDK_SRC) { sdkSrc = env.SANSQRIT_SDK_SRC; sdkSource = 'env:SANSQRIT_SDK_SRC'; }
  else if (isDir(DEFAULT_SDK_SRC)) { sdkSrc = DEFAULT_SDK_SRC; sdkSource = 'default'; }
  return {
    root, python, pythonSource, sdkSrc, sdkSource,
    kernelPath: config.kernelPath || path.join(root, 'bridge', 'sansqrit_kernel.py'),
    workspace: config.workspace || path.join(root, 'workspace'),
    home: config.home || path.join(root, 'data', 'sansqrit_home'),
  };
}

/** Splits a byte stream into lines without quadratic copying, tolerating partial and very long lines. */
class LineSplitter {
  constructor(onLine) { this.onLine = onLine; this.parts = []; }
  push(chunk) {
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, start);
      if (nl === -1) break;
      const piece = chunk.subarray(start, nl);
      const line = this.parts.length ? Buffer.concat([...this.parts, piece]) : piece;
      this.parts = [];
      start = nl + 1;
      if (line.length) this.onLine(line.toString('utf8'));
    }
    if (start < chunk.length) this.parts.push(chunk.subarray(start));
  }
  reset() { this.parts = []; }
}

export class PyKernel extends EventEmitter {
  /**
   * @param {object} [config] { root, python, sdkSrc, kernelPath, workspace, home, env,
   *   startTimeoutMs=90000, defaultTimeoutMs=120000, autoStart=true, stderrLines=400 }
   */
  constructor(config = {}) {
    super();
    this.config = { ...config };
    this.startTimeoutMs = config.startTimeoutMs ?? 90000;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 120000;
    this.autoStart = config.autoStart ?? true;
    this.stderrLines = config.stderrLines ?? 400;
    this.state = 'stopped';
    this.child = null;
    this.resolved = resolveKernelConfig(this.config);
    this.hello = null;
    this.lastError = null;
    this.startedAt = null;
    this.startupMs = null;
    this.calls = 0;
    this.restarts = 0;
    this.interrupts = 0;
    this._nextId = 1;
    this._queue = [];
    this._active = null;
    this._starting = null;
    this._stderr = [];
    this._generation = 0;
  }

  /** Change interpreter / SDK source. Takes effect at the next start(). */
  configure(config = {}) {
    Object.assign(this.config, config);
    this.resolved = resolveKernelConfig(this.config);
    return this.resolved;
  }

  status() {
    return {
      state: this.state === 'ready' && this._active ? 'busy' : this.state,
      pid: this.child ? this.child.pid : null,
      python: this.resolved.python,
      pythonSource: this.resolved.pythonSource,
      sdkSrc: this.resolved.sdkSrc,
      sdkSource: this.resolved.sdkSource,
      workspace: this.resolved.workspace,
      hello: this.hello,
      degraded: this.hello ? this.hello.degraded : null,
      lastError: this.lastError,
      startedAt: this.startedAt,
      startupMs: this.startupMs,
      calls: this.calls,
      queued: this._queue.length,
      restarts: this.restarts,
      activeOp: this._active ? this._active.op : null,
    };
  }

  /** Last lines the kernel process wrote to stderr outside of any request. */
  stderrTail(n = 40) { return this._stderr.slice(-n).join('\n'); }

  /** Start the kernel (idempotent). Resolves with the `hello` reply. */
  start() {
    if (this.state === 'ready') return Promise.resolve(this.hello);
    if (this._starting) return this._starting;
    this._starting = this._start().finally(() => { this._starting = null; });
    return this._starting;
  }

  async _start() {
    const r = (this.resolved = resolveKernelConfig(this.config));
    const t0 = Date.now();
    this.state = 'starting';
    this.hello = null;
    this.emit('state', this.state);
    try {
      if (!isFile(r.kernelPath)) throw new KernelError(`Kernel script not found: ${r.kernelPath}`, { code: 'KERNEL_START_FAILED' });
      if (r.sdkSrc && !isDir(r.sdkSrc)) throw new KernelError(`Sansqrit SDK source folder not found: ${r.sdkSrc}`, { code: 'KERNEL_START_FAILED', hint: 'Set the SDK source in the Python settings or SANSQRIT_SDK_SRC.' });
      fs.mkdirSync(r.workspace, { recursive: true });
      fs.mkdirSync(r.home, { recursive: true });
      const env = { ...process.env, ...(this.config.env || {}) };
      Object.assign(env, {
        PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PYTHONUTF8: '1',
        SANSQRIT_HOME: r.home, SANSQRIT_WORKSPACE: r.workspace, MPLBACKEND: 'Agg',
      });
      if (r.sdkSrc) { env.PYTHONPATH = r.sdkSrc; env.SANSQRIT_SDK_SRC = r.sdkSrc; } else delete env.SANSQRIT_SDK_SRC;
      const generation = ++this._generation;
      const child = spawn(r.python, ['-B', '-u', r.kernelPath], { cwd: r.workspace, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      this.child = child;
      const splitter = new LineSplitter((line) => this._onLine(line, generation));
      child.stdout.on('data', (c) => splitter.push(c));
      const errSplit = new LineSplitter((line) => { this._stderr.push(line); if (this._stderr.length > this.stderrLines) this._stderr.splice(0, this._stderr.length - this.stderrLines); this.emit('stderr', line); });
      child.stderr.on('data', (c) => errSplit.push(c));
      child.stdin.on('error', () => { /* reported through 'exit' */ });
      const spawned = new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', (e) => reject(new KernelError(`Could not start Python "${r.python}": ${e.message}`, {
          code: 'KERNEL_START_FAILED', hint: 'Install Python 3.10+ with numpy and scipy, or set the interpreter path (SANSQRIT_PYTHON or the Python settings).',
        })));
      });
      child.once('exit', (code, signal) => this._onExit(generation, code, signal));
      await spawned;
      const hello = await this._request('hello', {}, { timeoutMs: this.startTimeoutMs, internal: true });
      this.hello = hello;
      this.startedAt = new Date().toISOString();
      this.startupMs = Date.now() - t0;
      this.lastError = null;
      this.state = 'ready';
      this.emit('state', this.state);
      this.emit('ready', hello);
      this._pump();
      return hello;
    } catch (e) {
      this.lastError = { message: e.message, code: e.code || 'KERNEL_START_FAILED', hint: e.hint, at: new Date().toISOString(), stderr: this.stderrTail(15) };
      this._kill();
      this.state = 'error';
      this.emit('state', this.state);
      const queued = this._queue.splice(0);
      for (const job of queued) job.reject(new KernelError(`Kernel failed to start: ${e.message}`, { code: 'KERNEL_START_FAILED', hint: e.hint }));
      throw e instanceof KernelError ? e : new KernelError(e.message, { code: 'KERNEL_START_FAILED' });
    }
  }

  /** Stop the kernel. Pending and queued calls are rejected with code KERNEL_STOPPED. */
  async stop() {
    const pending = [this._active, ...this._queue.splice(0)].filter(Boolean);
    this._active = null;
    for (const job of pending) { clearTimeout(job.timer); job.reject(new KernelError('Kernel stopped', { code: 'KERNEL_STOPPED' })); }
    await this._killAndWait();
    this.state = 'stopped';
    this.hello = null;
    this.emit('state', this.state);
  }

  /** Stop and start again. The notebook namespace is lost. */
  async restart() {
    await this.stop();
    this.restarts++;
    return this.start();
  }

  /**
   * Abort the running call by killing the kernel, then start a fresh one.
   * The running call rejects with code KERNEL_INTERRUPTED; queued calls stay queued.
   * The notebook namespace (all variables) is lost.
   */
  async interrupt({ dropQueued = false } = {}) {
    this.interrupts++;
    const cancel = (job) => { clearTimeout(job.timer); job.reject(new KernelError('Interrupted: the kernel was restarted and its namespace was cleared', { code: 'KERNEL_INTERRUPTED' })); };
    // While it is still starting there is nothing of the caller's to kill: cancel what waits, let the start finish.
    if (this._starting) { this._queue.splice(0).forEach(cancel); return this._starting; }
    const job = this._active;
    this._active = null;
    if (job) cancel(job);
    if (dropQueued) this._queue.splice(0).forEach(cancel);
    this.state = 'starting';
    await this._killAndWait();
    this.restarts++;
    return this.start();
  }

  /**
   * Run one kernel op. Resolves with the reply's `result` object (always has `elapsed_ms`).
   * Rejects with a KernelError carrying the kernel's `error` fields (type, code, message, hint, traceback).
   * @param {string} op
   * @param {object} [args]
   * @param {{timeoutMs?: number, onStream?: (event: {name: string, text?: string, display?: object}) => void}} [opts]
   */
  call(op, args = {}, opts = {}) {
    return new Promise((resolve, reject) => {
      this._queue.push({ op, args, opts, resolve, reject });
      if (this.state === 'ready') this._pump();
      else if ((this.state === 'stopped' || this.state === 'error') && this.autoStart) this.start().catch(() => { /* queued jobs were rejected in _start */ });
      else if (this.state === 'stopped' || this.state === 'error') {
        this._queue.pop();
        reject(new KernelError('Kernel is not running', { code: 'KERNEL_STOPPED' }));
      }
    });
  }

  // ── internals ───────────────────────────────────────────────────────────────
  _pump() {
    if (this.state !== 'ready' || this._active || !this._queue.length) return;
    const job = this._queue.shift();
    this._send(job);
  }

  _request(op, args, opts) {
    return new Promise((resolve, reject) => this._send({ op, args, opts, resolve, reject }));
  }

  _send(job) {
    job.id = this._nextId++;
    this._active = job;
    this.calls++;
    const timeoutMs = job.opts.timeoutMs ?? this.defaultTimeoutMs;
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) job.timer = setTimeout(() => this._onTimeout(job, timeoutMs), timeoutMs);
    let line;
    try { line = JSON.stringify({ id: job.id, op: job.op, args: job.args ?? {} }) + '\n'; }
    catch (e) {
      clearTimeout(job.timer); this._active = null;
      job.reject(new KernelError(`Arguments are not JSON-serialisable: ${e.message}`, { code: 'BAD_ARGS' }));
      this._pump();
      return;
    }
    this.child.stdin.write(line, 'utf8');
    if (!job.opts.internal) this.emit('busy', job.op);
  }

  _onLine(line, generation) {
    if (generation !== this._generation) return;
    let msg;
    try { msg = JSON.parse(line); } catch {
      this._stderr.push(`[non-protocol stdout] ${line.slice(0, 500)}`);
      return;
    }
    const job = this._active;
    if (msg.event) {
      if (msg.event === 'ready') return;
      if (job && msg.id === job.id && job.opts.onStream) {
        try { job.opts.onStream(msg.event === 'stream' ? { name: msg.name, text: msg.text } : { name: msg.event, display: msg.display }); } catch { /* listener errors must not break the protocol */ }
      }
      this.emit(msg.event, msg);
      return;
    }
    if (!job || msg.id !== job.id) return;
    clearTimeout(job.timer);
    this._active = null;
    if (msg.ok) {
      const result = msg.result;
      if (msg.encoding_notes && result && typeof result === 'object') result.encoding_notes = msg.encoding_notes;
      job.resolve(result);
    } else {
      const e = msg.error || {};
      job.reject(new KernelError(e.message || 'Kernel error', { ...e, kernel: true, elapsed_ms: msg.elapsed_ms }));
    }
    if (this.state === 'ready') { this.emit('idle'); this._pump(); }
  }

  _onTimeout(job, timeoutMs) {
    if (this._active !== job) return;
    this._active = null;
    const err = new KernelError(`Kernel call "${job.op}" exceeded ${timeoutMs} ms; the kernel was killed and restarted (notebook variables are lost)`, {
      code: 'KERNEL_TIMEOUT', hint: 'Raise timeoutMs for long computations, or reduce the problem size.',
    });
    this.lastError = { message: err.message, code: err.code, at: new Date().toISOString() };
    if (job.opts.internal) {
      job.reject(new KernelError(`Kernel did not answer "hello" within ${timeoutMs} ms`, { code: 'KERNEL_START_FAILED', hint: 'Check the interpreter path and that numpy/scipy import quickly.' }));
      return;
    }
    job.reject(err);
    this.state = 'starting';
    this._killAndWait().then(() => {
      this.restarts++;
      return this.start();
    }).catch(() => { /* state and lastError already describe the failure */ });
  }

  _onExit(generation, code, signal) {
    if (generation !== this._generation) return;
    this.child = null;
    if (this._killing) return;
    const tail = this.stderrTail(15);
    const err = new KernelError(`Python kernel exited unexpectedly (code ${code}${signal ? `, signal ${signal}` : ''})${tail ? `\n${tail}` : ''}`, { code: 'KERNEL_EXITED' });
    this.lastError = { message: err.message, code: err.code, at: new Date().toISOString() };
    const job = this._active;
    this._active = null;
    const wasStarting = this.state === 'starting';
    this.state = 'error';
    this.emit('state', this.state);
    if (job) { clearTimeout(job.timer); job.reject(err); }
    if (!wasStarting && this._queue.length && this.autoStart) { this.restarts++; this.start().catch(() => {}); }
  }

  _kill() {
    const child = this.child;
    if (!child) return;
    this._generation++;
    this.child = null;
    try { child.stdin.end(); } catch { /* already closed */ }
    try { child.kill(); } catch { /* already gone */ }
  }

  _killAndWait() {
    const child = this.child;
    if (!child) return Promise.resolve();
    this._killing = true;
    return new Promise((resolve) => {
      const finish = () => { clearTimeout(t); this._killing = false; resolve(); };
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(); }, 5000);
      child.once('exit', finish);
      this._kill();
    });
  }
}

export default PyKernel;
