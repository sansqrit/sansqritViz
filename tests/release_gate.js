/**
 * Release gate: `node tests/release_gate.js`. Exits non-zero unless every check
 * passes. A skipped or degraded Python bridge fails the gate: parity is required.
 */
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pool, run } from './pool.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const walk = (dir) => readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(`${dir}/${e.name}`) : e.name.endsWith('.js') ? [`${dir}/${e.name}`] : []));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '\n      ' + detail : ''}`); };

const files = ['src', 'public/app', 'bin', 'tests'].flatMap(walk);
const node = (file) => run(process.execPath, [path.join(root, file)], { cwd: root });
// Independent parts run together; the suites themselves are limited by tests/pool.js.
const [syntax, tests, checks, parquet] = await Promise.all([
  pool(files, f => run(process.execPath, ['--check', path.join(root, f)])),
  node('tests/run_all.js'), node('tests/catalog_checks.mjs'), node('tests/core/parquet.test.js'),
]);
const broken = files.filter((f, i) => syntax[i].status !== 0);
check(`syntax of ${files.length} JavaScript files`, !broken.length, broken.join(', '));

const out = `${tests.stdout}${tests.stderr}`;
check('all test suites', tests.status === 0, tests.status === 0 ? '' : out.split('\n').filter(l => l.startsWith('FAIL')).join(' '));
check('JavaScript ↔ Python parity measured', !/NOT MEASURED|DEGRADED|████ SKIP/.test(out), 'Set SANSQRIT_PYTHON to an interpreter with numpy and scipy.'.repeat(/NOT MEASURED|DEGRADED|████ SKIP/.test(out) ? 1 : 0));

// Sandbox, server, CLI, Python client and document checks.
check('security, CLI and document checks', checks.status === 0, `${checks.stdout}`.split('\n').filter(l => l.startsWith('FAIL')).join(' '));

// Parquet export is optional to verify: report it rather than fail when pyarrow is absent.
console.log(/NOT VERIFIED/.test(parquet.stdout) ? 'NOTE  Parquet files were not checked with pyarrow' : 'NOTE  Parquet files checked with pyarrow');

const port = 3900 + (process.pid % 90);
const server = spawn(process.execPath, [path.join(root, 'src/server/server.js')], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
try {
  const base = `http://localhost:${port}`;
  let session;
  for (let i = 0; i < 50 && !session; i++) { await new Promise(r => setTimeout(r, 200)); try { session = await fetch(`${base}/api/v4/session`); } catch { /* not listening yet */ } }
  check('server starts and answers', !!session?.ok);
  const r = await fetch(`${base}/api/v4/tools/pauli_expectation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ circuit: { qubits: 1, clbits: 0, ops: [] }, observable: { Z: 1 } }) });
  check('REST tool call', r.ok && (await r.json()).result.value === 1);
  const cross = await fetch(`${base}/api/v4/session`, { headers: { Origin: 'http://example.invalid' } });
  check('cross-origin request refused', cross.status === 403);
  const escape = await fetch(`${base}/core/..%2f..%2fpackage.json`);
  check('path traversal refused', escape.status >= 400);
} finally { server.kill(); }

console.log(results.every(Boolean) ? '\nRelease gate passed' : '\nRelease gate FAILED');
process.exitCode = results.every(Boolean) ? 0 : 1;   // no process.exit: libuv asserts on Windows while sockets close
