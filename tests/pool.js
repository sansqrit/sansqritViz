/** Run child processes a few at a time and collect their output. */
import { spawn } from 'node:child_process';
import os from 'node:os';

export const WORKERS = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));

export function run(cmd, args, options = {}) {
  return new Promise((done) => {
    const t0 = Date.now();
    const p = spawn(cmd, args, options);
    let stdout = '', stderr = '';
    p.stdout?.on('data', (d) => { stdout += d; });
    p.stderr?.on('data', (d) => { stderr += d; });
    p.on('error', (e) => done({ status: -1, stdout, stderr: stderr + e.message, ms: Date.now() - t0 }));
    p.on('close', (status) => done({ status, stdout, stderr, ms: Date.now() - t0 }));
  });
}

/** Results come back in input order. */
export async function pool(items, work, workers = WORKERS) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(workers, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await work(items[i], i); } }));
  return out;
}
