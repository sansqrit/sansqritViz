// Client for the native Rust engine: one persistent child process, one JSON request per line.
// There is no fallback: if the engine is not built or fails, the caller gets an error.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const ENGINE_PATH = process.env.SQV_ENGINE || path.join(ROOT, 'rust', 'bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
const NOT_BUILT = 'The Rust engine is not built. Run: node scripts/build_engine.mjs';

let child = null, buffer = '', seq = 0, catalogCache = null;
const waiting = new Map();

function fail(message) {
  for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(new Error(message)); }
  waiting.clear();
  buffer = '';
}

function start() {
  if (child) return child;
  if (!fs.existsSync(ENGINE_PATH)) throw new Error(NOT_BUILT);
  // Blocks, jobs, ledgers and models persist with the project's other data.
  const env = { ...process.env, SQV_STORE: process.env.SQV_STORE || path.join(ROOT, 'data', 'engine') };
  const c = spawn(ENGINE_PATH, ['serve'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env });
  c.stdout.setEncoding('utf8');
  c.stdout.on('data', (d) => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const w = waiting.get(msg.id);
      if (!w) continue;
      waiting.delete(msg.id);
      clearTimeout(w.timer);
      if (msg.ok) w.resolve(msg.result); else w.reject(Object.assign(new Error(msg.error), { engine: true }));
    }
    idle();
  });
  const gone = (why) => { if (child === c) { child = null; fail(why); } };
  c.on('error', (e) => gone(`Engine failed to start: ${e.message}`));
  c.on('exit', (code) => gone(`Engine stopped (exit ${code})`));
  c.stdin.on('error', () => { /* reported by exit */ });
  child = c;
  return c;
}

// An idle engine must not keep a command-line process alive.
function idle() {
  if (!child) return;
  const act = waiting.size ? 'ref' : 'unref';
  child[act](); child.stdin[act](); child.stdout[act]();
}

export function runEngine(op, args = {}, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    let c;
    try { c = start(); } catch (e) { return reject(e); }
    const id = ++seq;
    const timer = setTimeout(() => {
      // The engine works on one request at a time, so a runaway request needs a restart.
      waiting.delete(id);
      reject(new Error(`Stopped after ${timeoutMs / 1000} seconds`));
      if (child === c) { child = null; c.kill(); fail('Engine restarted after a time limit'); }
    }, timeoutMs);
    waiting.set(id, { resolve, reject, timer });
    idle();
    c.stdin.write(JSON.stringify({ id, op, args }) + '\n');
  });
}

export function engineCatalog() {
  if (catalogCache) return Promise.resolve(catalogCache);
  if (!fs.existsSync(ENGINE_PATH)) return Promise.reject(new Error(NOT_BUILT));
  return new Promise((resolve, reject) => {
    execFile(ENGINE_PATH, ['list'], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) return reject(err);
      try { catalogCache = JSON.parse(stdout); resolve(catalogCache); } catch (e) { reject(e); }
    });
  });
}

export function stopEngine() {
  if (!child) return;
  const c = child;
  child = null;
  fail('Engine stopped');
  c.kill();
}
