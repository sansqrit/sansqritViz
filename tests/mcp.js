// The MCP adapter: the same API, the same keys, the same answers.
//
// Two claims are worth testing here. Authentication: a tool with no key refuses exactly as the HTTP
// route refuses, rather than running anyway. Parity: each tool is a route, takes that route's
// schema, and returns that route's body — so an agent and an HTTP client get the same answers to
// the same questions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createPublicApi } from '../src/server/api_public.js';
import { createMcpServer, PROTOCOL_VERSION, JSONRPC } from '../src/server/mcp.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.message).replace(/\n/g, '\n     ')); }
};

// A tiny engine stand-in, so this suite tests the adapter rather than the simulator.
const CATALOG = [
  { name: 'sample', group: 'Simulation', summary: 'Sample a circuit', ids: 'V2-001', example: '{"circuit":{"qubits":1,"ops":[]}}' },
  { name: 'statevector', group: 'Simulation', summary: 'Every amplitude of a circuit', ids: 'V2-002', example: '{"circuit":{"qubits":1,"ops":[]}}' },
];
const run = async (operation, args) => {
  if (operation === 'sample') return { counts: { '0': args.shots ?? 1 }, shots: args.shots ?? 1 };
  if (operation === 'statevector') return { amplitudes: [[1, 0]] };
  throw new Error(`the stand-in engine does not run ${operation}`);
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-mcp-'));
const api = createPublicApi({ dataDir: dir, catalog: async () => CATALOG, run, engineVersion: '4.0.0', appVersion: '4.0.0' });
const made = api.keys.create('for the tests');
const key = made.key || made.secret || made.token;
const withKey = createMcpServer({ api, apiKey: key, name: 'sansqrit-visual', version: '4.0.0' });
const withoutKey = createMcpServer({ api, name: 'sansqrit-visual', version: '4.0.0' });

const rpc = async (server, method, params, id = 1) => server.handleMessage({ jsonrpc: JSONRPC, id, method, params });
const start = async (server) => rpc(server, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1' } }, 0);

await check('the handshake answers with a protocol version and what the server is', async () => {
  const answer = await start(withKey);
  assert.equal(answer.jsonrpc, JSONRPC);
  assert.equal(answer.result.protocolVersion, PROTOCOL_VERSION);
  assert.equal(answer.result.serverInfo.name, 'sansqrit-visual');
  assert.equal(answer.result.serverInfo.version, '4.0.0');
  assert.ok(answer.result.capabilities.tools, 'it offers tools');
  assert.match(answer.result.instructions, /list_operations/);
  // and a tool call before initialize is refused rather than served
  const cold = createMcpServer({ api, apiKey: key });
  const early = await rpc(cold, 'tools/list', {});
  assert.equal(early.error.code, -32002, JSON.stringify(early));
});

await check('every tool is a route of the public API, with that route\u2019s own schema', async () => {
  await start(withKey);
  const { result } = await rpc(withKey, 'tools/list', {});
  const names = result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['cancel_job', 'health', 'job_artifact', 'job_status', 'list_operations', 'run_operation', 'start_job']);
  for (const tool of result.tools) {
    assert.ok(tool.description && tool.description.length > 20, `${tool.name} needs a description an agent can act on`);
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.inputSchema.properties, `${tool.name} must say what it takes`);
  }
  // the two tools that take a body take the API's own schema object, not a copy of it
  const runTool = result.tools.find((t) => t.name === 'run_operation');
  assert.equal(runTool.inputSchema, api.SCHEMAS.RunRequest, 'run_operation must use the same schema object the REST route validates against');
  assert.equal(result.tools.find((t) => t.name === 'start_job').inputSchema, api.SCHEMAS.JobRequest);

  // and the routes behind the tools are routes the OpenAPI document describes
  const doc = await api.openapi();
  const described = new Set(Object.keys(doc.paths));
  for (const route of withKey.routes()) {
    const url = route.split(' ')[1].replace('/api/public/v1', '').replace('{id}', '{id}');
    assert.ok(described.has(url), `${url} is behind a tool but is not in the OpenAPI document`);
  }
});

await check('a tool returns the same body as the route it is', async () => {
  await start(withKey);
  const viaTool = await rpc(withKey, 'tools/call', { name: 'run_operation', arguments: { operation: 'sample', arguments: { shots: 7 } } });
  const viaRest = await api.handle({
    method: 'POST', url: '/api/public/v1/run', headers: { authorization: `Bearer ${key}` },
    body: { operation: 'sample', arguments: { shots: 7 } }, bodyBytes: 60,
  });
  assert.equal(viaTool.result.isError, false, JSON.stringify(viaTool));
  assert.deepEqual(viaTool.result.structuredContent.result, viaRest.body.result);
  assert.equal(viaTool.result.structuredContent.operation, 'sample');
  assert.equal(viaTool.result.structuredContent.engine, '4.0.0');
  // the text form is the same JSON, for clients that read only text
  assert.deepEqual(JSON.parse(viaTool.result.content[0].text).result, viaRest.body.result);

  // and listing operations agrees too
  const listed = await rpc(withKey, 'tools/call', { name: 'list_operations', arguments: {} });
  assert.equal(listed.result.structuredContent.count, CATALOG.length);
  const filtered = await rpc(withKey, 'tools/call', { name: 'list_operations', arguments: { q: 'amplitude' } });
  assert.equal(filtered.result.structuredContent.count, 1, 'the search word reaches the route');
  assert.equal(filtered.result.structuredContent.operations[0].name, 'statevector');
});

await check('without a key the tools refuse, in the same words as the route', async () => {
  await start(withoutKey);
  const answer = await rpc(withoutKey, 'tools/call', { name: 'run_operation', arguments: { operation: 'sample', arguments: {} } });
  assert.equal(answer.result.isError, true);
  assert.equal(answer.result.structuredContent.code, 'no_key');
  const rest = await api.handle({ method: 'POST', url: '/api/public/v1/run', headers: {}, body: { operation: 'sample' }, bodyBytes: 20 });
  assert.equal(rest.status, 401);
  assert.equal(answer.result.structuredContent.error, rest.body.error, 'the refusal must read the same whichever way you arrive');
  // health needs no key, in both
  const health = await rpc(withoutKey, 'tools/call', { name: 'health', arguments: {} });
  assert.equal(health.result.isError, false, JSON.stringify(health));
  assert.equal(health.result.structuredContent.result.operations, CATALOG.length);
  // and the handshake warns that nothing else will work
  const hello = await start(withoutKey);
  assert.match(hello.result.instructions, /No API key was given/);
});

await check('the limits and schema checks are the API\u2019s, not a second set', async () => {
  await start(withKey);
  // over the shot limit: refused with the same code as the route
  const tooMany = await rpc(withKey, 'tools/call', { name: 'run_operation', arguments: { operation: 'sample', arguments: { shots: api.LIMITS.shots + 1 } } });
  assert.equal(tooMany.result.isError, true);
  assert.equal(tooMany.result.structuredContent.code, 'too_many_shots');
  assert.equal(tooMany.result.structuredContent.limit, api.LIMITS.shots);
  // an operation the engine does not have
  const nonsense = await rpc(withKey, 'tools/call', { name: 'run_operation', arguments: { operation: 'teleport_me', arguments: {} } });
  assert.equal(nonsense.result.structuredContent.code, 'unknown_operation');
  // a body that does not match the schema
  const bad = await rpc(withKey, 'tools/call', { name: 'run_operation', arguments: {} });
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.structuredContent.code, 'bad_request');
});

await check('a job can be started, watched, collected and cancelled through the tools', async () => {
  await start(withKey);
  const started = await rpc(withKey, 'tools/call', { name: 'start_job', arguments: { operation: 'sample', arguments: { shots: 3 }, label: 'from an agent' } });
  assert.equal(started.result.isError, false, JSON.stringify(started));
  const id = started.result.structuredContent.id;
  assert.ok(id, 'a job id comes back');
  assert.equal(started.result.structuredContent.label, 'from an agent');

  await new Promise((r) => setTimeout(r, 50));
  const state = await rpc(withKey, 'tools/call', { name: 'job_status', arguments: { id } });
  assert.equal(state.result.structuredContent.state, 'succeeded', JSON.stringify(state.result.structuredContent));
  const artifact = await rpc(withKey, 'tools/call', { name: 'job_artifact', arguments: { id } });
  assert.deepEqual(artifact.result.structuredContent.result, { counts: { 0: 3 }, shots: 3 });
  assert.equal(artifact.result.structuredContent.engine, '4.0.0');
  // asking for the artifact of another engine version is refused, through the tool as through the route
  const wrong = await rpc(withKey, 'tools/call', { name: 'job_artifact', arguments: { id, version: '9.9.9' } });
  assert.equal(wrong.result.structuredContent.code, 'version_mismatch');
  // and a finished job cannot be cancelled
  const late = await rpc(withKey, 'tools/call', { name: 'cancel_job', arguments: { id } });
  assert.equal(late.result.structuredContent.code, 'already_finished');
});

await check('bad input to the protocol is answered, never crashed on', async () => {
  await start(withKey);
  assert.equal((await withKey.handleLine('not json at all')).error.code, -32700);
  assert.equal((await withKey.handleLine('[]')).error.code, -32600);
  assert.equal((await withKey.handleLine(JSON.stringify({ jsonrpc: '1.0', id: 2, method: 'ping' }))).error.code, -32600);
  assert.equal((await rpc(withKey, 'what/even', {}, 3)).error.code, -32601);
  const unknownTool = await rpc(withKey, 'tools/call', { name: 'delete_everything', arguments: {} });
  assert.equal(unknownTool.result.isError, true);
  assert.match(unknownTool.result.content[0].text, /no tool called "delete_everything"/);
  // a notification gets no answer at all, as the protocol requires
  assert.equal(await withKey.handleMessage({ jsonrpc: JSONRPC, method: 'notifications/initialized' }), null);
  assert.equal((await rpc(withKey, 'ping', {}, 9)).result && typeof (await rpc(withKey, 'ping', {}, 9)).result, 'object');
});

await check('it runs over a pipe, one JSON message per line', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const server = createMcpServer({ api, apiKey: key, version: '4.0.0' });
  server.serve({ input, output });
  const lines = [];
  output.on('data', (chunk) => { for (const line of String(chunk).split('\n')) if (line.trim()) lines.push(JSON.parse(line)); });

  input.write(`${JSON.stringify({ jsonrpc: JSONRPC, id: 1, method: 'initialize', params: {} })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: JSONRPC, method: 'notifications/initialized' })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: JSONRPC, id: 2, method: 'tools/call', params: { name: 'run_operation', arguments: { operation: 'statevector', arguments: {} } } })}\n`);
  await new Promise((r) => setTimeout(r, 120));

  assert.equal(lines.length, 2, `one answer per request, and none for the notification: ${JSON.stringify(lines)}`);
  assert.equal(lines[0].result.protocolVersion, PROTOCOL_VERSION);
  assert.equal(lines[1].id, 2);
  assert.deepEqual(lines[1].result.structuredContent.result, { amplitudes: [[1, 0]] });
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} MCP checks failed` : 'all 8 MCP adapter checks passed');
process.exitCode = failures ? 1 : 0;
