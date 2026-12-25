/**
 * tests/public_api.js — the public REST API and the MCP adapter.
 *
 * The API is checked against its own OpenAPI document: every answer it gives is validated with the
 * schema the document publishes, so the two cannot drift apart without a test going red. The MCP
 * adapter is started as a real process and spoken to over stdio.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPublicApi, validate, openapi, API_VERSION, LIMITS } from '../src/server/api_public.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

// A stand-in engine: two operations, one slow, one that fails. No Rust needed for these checks.
const CATALOG = [
  { name: 'add', group: 'Test', summary: 'add two numbers', ids: ['T-1'], example: { a: 1, b: 2 } },
  { name: 'slow', group: 'Test', summary: 'takes a while', ids: [], example: {} },
  { name: 'boom', group: 'Test', summary: 'always fails', ids: [], example: {} },
];
const engine = async (name, args) => {
  if (name === 'add') return { sum: (args.a || 0) + (args.b || 0) };
  if (name === 'slow') { await new Promise((r) => setTimeout(r, 400)); return { done: true }; }
  throw new Error('boom, as asked');
};

function freshApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-api-'));
  return { api: createPublicApi({ dataDir: dir, catalog: () => CATALOG, run: engine, engineVersion: '4.0.0-test', appVersion: '4.0.0' }), dir };
}
const call = (api, method, url, body, key) => api.handle({
  method, url, body,
  bodyBytes: body ? Buffer.byteLength(JSON.stringify(body)) : 0,
  headers: key ? { authorization: `Bearer ${key}` } : {},
});

const doc = openapi({ operations: CATALOG, engineVersion: '4.0.0-test', appVersion: '4.0.0' });
const schema = (name) => doc.components.schemas[name];

await check('the OpenAPI document describes every route, with a key and the limits written down', () => {
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.info.version, API_VERSION);
  assert.ok(doc.components.securitySchemes.apiKey, 'there must be a security scheme');
  for (const [route, methods] of Object.entries(doc.paths)) {
    for (const [verb, spec] of Object.entries(methods)) {
      assert.ok(spec.operationId, `${verb} ${route} has no operationId`);
      assert.ok(spec.summary, `${verb} ${route} has no summary`);
      assert.ok(Object.keys(spec.responses).length, `${verb} ${route} documents no answer`);
    }
  }
  for (const key of ['bodyBytes', 'qubits', 'shots', 'operationSeconds']) assert.ok(doc.info.description.includes(String(LIMITS[key])), `${key} is not in the description`);
  // every $ref points at a schema that exists
  const text = JSON.stringify(doc);
  for (const [, ref] of text.matchAll(/"\$ref":"#\/components\/schemas\/([A-Za-z]+)"/g)) assert.ok(doc.components.schemas[ref], `${ref} is referenced but not defined`);
});

await check('a call with no key, or a wrong key, is refused and says so in the documented shape', async () => {
  const { api } = freshApi();
  for (const [method, url, body] of [['GET', '/api/public/v1/operations', null], ['POST', '/api/public/v1/run', { operation: 'add' }]]) {
    const r = await call(api, method, url, body);
    assert.equal(r.status, 401);
    assert.deepEqual(validate(schema('Problem'), r.body), []);
    assert.equal(r.body.code, 'no_key');
  }
  const bad = await call(api, 'GET', '/api/public/v1/operations', null, 'sqv_not_a_real_key');
  assert.equal(bad.status, 401);
  // health and the document itself are open, so a program can find its way in
  assert.equal((await call(api, 'GET', '/api/public/v1/health')).status, 200);
  assert.equal((await call(api, 'GET', '/api/public/v1/openapi.json')).status, 200);
});

await check('a key made in the app opens the API, and only the hash of it is kept', async () => {
  const { api, dir } = freshApi();
  const made = api.keys.create('my script');
  assert.match(made.key, /^sqv_[0-9a-f]{48}$/);
  const onDisk = fs.readFileSync(path.join(dir, 'api_keys.json'), 'utf8');
  assert.ok(!onDisk.includes(made.key), 'the key itself must never be written down');
  assert.ok(onDisk.includes('hash'));
  const r = await call(api, 'GET', '/api/public/v1/operations', null, made.key);
  assert.equal(r.status, 200);
  assert.equal(r.body.count, CATALOG.length);
  assert.equal(api.keys.list()[0].name, 'my script');
  // a withdrawn key stops working at once
  assert.ok(api.keys.remove(made.id));
  assert.equal((await call(api, 'GET', '/api/public/v1/operations', null, made.key)).status, 401);
});

await check('a run answers in the shape the document publishes', async () => {
  const { api } = freshApi();
  const key = api.keys.create('t').key;
  const r = await call(api, 'POST', '/api/public/v1/run', { operation: 'add', arguments: { a: 2, b: 3 } }, key);
  assert.equal(r.status, 200);
  assert.deepEqual(validate(schema('RunResult'), r.body), []);
  assert.equal(r.body.result.sum, 5);
  assert.equal(r.body.engine, '4.0.0-test');
  // an operation that fails is reported, not swallowed
  const bad = await call(api, 'POST', '/api/public/v1/run', { operation: 'boom' }, key);
  assert.equal(bad.status, 500);
  assert.deepEqual(validate(schema('Problem'), bad.body), []);
  assert.match(bad.body.error, /boom/);
});

await check('bad input is named field by field, and an unknown operation is not guessed at', async () => {
  const { api } = freshApi();
  const key = api.keys.create('t').key;
  const missing = await call(api, 'POST', '/api/public/v1/run', { arguments: {} }, key);
  assert.equal(missing.status, 400);
  assert.ok(missing.body.problems.some((p) => p.includes('operation is required')), JSON.stringify(missing.body));
  const strange = await call(api, 'POST', '/api/public/v1/run', { operation: 'add', nonsense: 1 }, key);
  assert.equal(strange.status, 400);
  assert.ok(strange.body.problems.some((p) => p.includes('nonsense')));
  const unknown = await call(api, 'POST', '/api/public/v1/run', { operation: 'no_such_thing' }, key);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, 'unknown_operation');
  const wrongVersion = await call(api, 'GET', '/api/public/v2/operations', null, key);
  assert.equal(wrongVersion.status, 404);
  assert.equal(wrongVersion.body.code, 'unknown_version');
});

await check('a submission that is too big or too costly is refused before any work starts', async () => {
  const { api } = freshApi();
  const key = api.keys.create('t').key;
  let ran = false;
  const watched = createPublicApi({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-api-')),
    catalog: () => CATALOG, run: async (...a) => { ran = true; return engine(...a); }, engineVersion: 'v', appVersion: 'v',
  });
  const watchedKey = watched.keys.create('t').key;
  const wide = await watched.handle({ method: 'POST', url: '/api/public/v1/run', headers: { authorization: `Bearer ${watchedKey}` }, body: { operation: 'add', arguments: { circuit: { qubits: LIMITS.qubits + 5 } } }, bodyBytes: 60 });
  assert.equal(wide.status, 422);
  assert.equal(wide.body.code, 'too_many_qubits');
  assert.equal(wide.body.limit, LIMITS.qubits);
  assert.equal(ran, false, 'nothing may run when a limit is passed');
  const shots = await call(api, 'POST', '/api/public/v1/run', { operation: 'add', arguments: { shots: LIMITS.shots * 2 } }, key);
  assert.equal(shots.status, 422);
  assert.equal(shots.body.code, 'too_many_shots');
  const huge = await api.handle({ method: 'POST', url: '/api/public/v1/run', headers: { authorization: `Bearer ${key}` }, body: { operation: 'add' }, bodyBytes: LIMITS.bodyBytes + 1 });
  assert.equal(huge.status, 413);
  assert.deepEqual(validate(schema('Problem'), huge.body), []);
});

await check('a job can be watched, cancelled, and its artifact fetched under the version that made it', async () => {
  const { api } = freshApi();
  const key = api.keys.create('t').key;
  const made = await call(api, 'POST', '/api/public/v1/jobs', { operation: 'slow', label: 'a slow one' }, key);
  assert.equal(made.status, 202);
  assert.deepEqual(validate(schema('Job'), made.body), []);
  const id = made.body.id;
  const early = await call(api, 'GET', `/api/public/v1/jobs/${id}/artifact`, null, key);
  assert.equal(early.status, 404);
  assert.equal(early.body.code, 'no_artifact');
  // cancel it while it is still going
  const stopped = await call(api, 'POST', `/api/public/v1/jobs/${id}/cancel`, {}, key);
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.state, 'cancelled');
  const again = await call(api, 'POST', `/api/public/v1/jobs/${id}/cancel`, {}, key);
  assert.equal(again.status, 409);
  // and one that is allowed to finish leaves an artifact stamped with the engine that made it
  const quick = await call(api, 'POST', '/api/public/v1/jobs', { operation: 'add', arguments: { a: 4, b: 4 } }, key);
  const qid = quick.body.id;
  for (let i = 0; i < 50 && (await call(api, 'GET', `/api/public/v1/jobs/${qid}`, null, key)).body.state !== 'succeeded'; i++) await new Promise((r) => setTimeout(r, 20));
  const got = await call(api, 'GET', `/api/public/v1/jobs/${qid}/artifact`, null, key);
  assert.equal(got.status, 200);
  assert.equal(got.body.result.sum, 8);
  assert.equal(got.body.engine, '4.0.0-test');
  const mismatch = await call(api, 'GET', `/api/public/v1/jobs/${qid}/artifact?version=3.0.0`, null, key);
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.code, 'version_mismatch');
  const list = await call(api, 'GET', '/api/public/v1/jobs', null, key);
  assert.equal(list.body.jobs.length, 2);
  for (const job of list.body.jobs) assert.deepEqual(validate(schema('Job'), job), []);
  const nothing = await call(api, 'GET', '/api/public/v1/jobs/job_0000000000000000', null, key);
  assert.equal(nothing.status, 404);
});

await check('only so many jobs run at once, and the refusal says the limit', async () => {
  const { api } = freshApi();
  const key = api.keys.create('t').key;
  const started = [];
  for (let i = 0; i < LIMITS.concurrentJobs; i++) started.push(await call(api, 'POST', '/api/public/v1/jobs', { operation: 'slow' }, key));
  assert.ok(started.every((r) => r.status === 202));
  const extra = await call(api, 'POST', '/api/public/v1/jobs', { operation: 'slow' }, key);
  assert.equal(extra.status, 429);
  assert.equal(extra.body.limit, LIMITS.concurrentJobs);
  for (const r of started) await call(api, 'POST', `/api/public/v1/jobs/${r.body.id}/cancel`, {}, key);
});

await check('the MCP adapter answers over stdio, and every tool it lists has a schema', async () => {
  const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'sqv.js'), 'mcp'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const replies = [];
  let buffer = '';
  child.stdout.on('data', (d) => {
    buffer += d.toString();
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1); if (line) replies.push(JSON.parse(line)); }
  });
  const ask = (id, method, params) => new Promise((resolve, reject) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    const started = Date.now();
    const tick = setInterval(() => {
      const found = replies.find((r) => r.id === id);
      if (found) { clearInterval(tick); resolve(found); }
      else if (Date.now() - started > 30000) { clearInterval(tick); reject(new Error(`no answer to ${method}`)); }
    }, 25);
  });
  try {
    const hello = await ask(1, 'initialize', { protocolVersion: '2024-11-05' });
    assert.equal(hello.result.serverInfo.name, 'sansqrit-visual');
    assert.ok(hello.result.capabilities.tools);
    const tools = await ask(2, 'tools/list', {});
    assert.ok(tools.result.tools.length >= 3, 'the adapter should offer tools');
    for (const t of tools.result.tools) {
      assert.ok(t.name && t.description, `a tool with no name or description: ${JSON.stringify(t)}`);
      assert.equal(t.inputSchema.type, 'object', `${t.name} has no object schema`);
    }
    // a tool call comes back as content, and an unknown method is refused in JSON-RPC's own way
    const listed = await ask(3, 'tools/call', { name: 'engine_list', arguments: {} });
    const payload = JSON.parse(listed.result.content[0].text);
    assert.ok(Array.isArray(payload) && payload.length > 50, 'engine_list should return the catalogue');
    assert.ok(payload.every((o) => o.name && o.summary));
    const wrong = await ask(4, 'nonsense/method', {});
    assert.equal(wrong.error.code, -32601);
  } finally { child.kill(); }
});

console.log(failed ? `\n${passed} passed, ${failed} failed` : `\nall ${passed} public API checks passed`);
process.exitCode = failed ? 1 : 0;
