// End-to-end check of the Rust engine through the HTTP API: node tests/engine_server.js
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEngine, engineCatalog, stopEngine } from '../src/server/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('  ok   ' + name); } catch (e) { failed++; console.log('  FAIL ' + name + ': ' + e.message); }
};

const operations = await engineCatalog();

await check('every operation runs its own example through the persistent engine', async () => {
  const bad = [];
  for (const op of operations) {
    try { await runEngine(op.name, op.example); } catch (e) { bad.push(`${op.name}: ${e.message}`); }
  }
  assert.deepEqual(bad, []);
});

await check('errors are reported, not replaced by another method', async () => {
  await assert.rejects(runEngine('no_such_operation', {}), /./);
  await assert.rejects(runEngine('run_circuit', { method: 'statevector', circuit: { qubits: 80, ops: [{ gate: 'h', qubits: [0] }] } }), /qubit/i);
});

const PORT = 3000 + 500 + (process.pid % 400);
const server = spawn(process.execPath, ['src/server/server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
const base = `http://localhost:${PORT}`;
try {
  for (let i = 0; i < 100; i++) {
    try { await fetch(base + '/api/v4/engine'); break; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  await check('GET /api/v4/engine lists the operations', async () => {
    const r = await (await fetch(base + '/api/v4/engine')).json();
    assert.equal(r.operations.length, operations.length);
  });
  await check('POST /api/v4/engine/<op> returns a result and 400 on bad input', async () => {
    const post = (op, body) => fetch(`${base}/api/v4/engine/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ok = await post('shot_budget', { precision: 0.1 });
    assert.equal(ok.status, 200);
    assert.ok((await ok.json()).result.shots_per_group > 0);
    const bad = await post('shot_budget', { precision: 7 });
    assert.equal(bad.status, 400);
  });
  // The IBM routes, as far as they can be checked without touching IBM. Anything that would reach
  // the provider is left out on purpose: tests/ibm_cloud.js covers that against a recorded transport.
  await check('the IBM routes answer, and refuse a write without the session token', async () => {
    const token = (await (await fetch(base + '/api/v4/session')).json()).token;
    const health = await (await fetch(base + '/api/v4/ibm/health')).json();
    assert.equal(typeof health.ready, 'boolean');
    assert.ok(!('apiKey' in health) || health.apiKey === null || /•/.test(health.apiKey), 'a key must only ever come back masked');
    const jobs = await (await fetch(base + '/api/v4/ibm/jobs')).json();
    assert.ok(Array.isArray(jobs.jobs));
    const noToken = await fetch(base + '/api/v4/ibm/credentials', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(noToken.status, 401, 'saving credentials must need the session token');
    const halfFilled = await fetch(base + '/api/v4/ibm/credentials', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sansqrit-token': token }, body: JSON.stringify({ apiKey: 'x'.repeat(44) }) });
    assert.equal(halfFilled.status, 400, 'a key with no instance CRN is not enough');
    const nonsense = await fetch(base + '/api/v4/ibm/nonsense');
    assert.equal(nonsense.status, 404);
    if (!health.ready) {
      const compile = await fetch(base + '/api/v4/ibm/compile', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sansqrit-token': token }, body: JSON.stringify({ circuit: { qubits: 1, ops: [] } }) });
      assert.equal(compile.status, 401, 'without credentials nothing is attempted');
      assert.match((await compile.json()).error || '', /API key/i);
    }
  });

  // The public API as another program meets it: over HTTP, with a key it was given.
  await check('the public API is documented, needs a key, and runs a real operation with one', async () => {
    const doc = await (await fetch(base + '/api/public/v1/openapi.json')).json();
    assert.equal(doc.openapi, '3.1.0');
    assert.ok(doc.paths['/run'] && doc.paths['/jobs/{id}/artifact'], 'the document should describe the routes');
    const locked = await fetch(base + '/api/public/v1/operations');
    assert.equal(locked.status, 401);
    const token = (await (await fetch(base + '/api/v4/session')).json()).token;
    const made = await (await fetch(base + '/api/v4/apikeys', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sansqrit-token': token }, body: JSON.stringify({ name: 'test suite' }) })).json();
    assert.match(made.key, /^sqv_/);
    const headers = { Authorization: `Bearer ${made.key}` };
    const list = await (await fetch(base + '/api/public/v1/operations?q=statevector', { headers })).json();
    assert.ok(list.count >= 1 && list.operations[0].name, JSON.stringify(list).slice(0, 200));
    const ran = await (await fetch(base + '/api/public/v1/run', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'run_circuit', arguments: { method: 'statevector', circuit: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] } } }),
    })).json();
    assert.ok(ran.result, JSON.stringify(ran).slice(0, 200));
    assert.equal(ran.operation, 'run_circuit');
    // a request over the qubit cap is refused before the engine is asked
    const wide = await fetch(base + '/api/public/v1/run', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'run_circuit', arguments: { circuit: { qubits: 999, ops: [] } } }),
    });
    assert.equal(wide.status, 422);
    assert.equal((await wide.json()).code, 'too_many_qubits');
    // and the key can be withdrawn from the app
    await fetch(base + '/api/v4/apikeys', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sansqrit-token': token }, body: JSON.stringify({ remove: made.id }) });
    assert.equal((await fetch(base + '/api/public/v1/operations', { headers })).status, 401);
  });
} finally {
  server.kill();
  stopEngine();
}
console.log(failed ? `${failed} check(s) failed` : `all engine checks passed (${operations.length} operations)`);
process.exitCode = failed ? 1 : 0;
