/**
 * tests/agent.js — the assistant: both model API shapes, key storage, the tools, the loop and the
 * server routes. Every model here is a stand-in; nothing is sent to a provider and no real key is read.
 *
 *   node tests/agent.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS, openChat, listModels, checkBaseUrl } from '../src/agent/providers.js';
import { createKeys } from '../src/agent/keys.js';
import { toFlow, createToolbox, tryInWorker, specs } from '../src/agent/tools.js';
import { runAgent, MAX_STEPS } from '../src/agent/agent.js';
import { createAgentApi } from '../src/server/agent_api.js';
import { installV4 } from '../src/server/api_v4.js';
import { catalog } from '../src/flow/catalog.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLES = path.join(ROOT, 'examples', 'flows');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-agent-'));
const blocks = await catalog();

let passed = 0, failed = 0;
const only = process.argv[2];
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  try { await fn(); passed++; console.log(`  ok  ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.stack || e.message}`); }
}

/** A stand-in for fetch: answers from a list and keeps what it was asked. */
function fakeFetch(answers) {
  const seen = [];
  const f = async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers, redirect: init.redirect, body: init.body ? JSON.parse(init.body) : null });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    const { status = 200, body, headers = {} } = typeof next === 'function' ? next(seen.at(-1)) : next;
    return { ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  f.seen = seen;
  return f;
}

const claude = (content, stop = 'end_turn') => ({ body: { content, stop_reason: stop, usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 5 } } });
const gpt = (message, finish = 'stop') => ({ body: { choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 50, completion_tokens: 7 } } });
const use = (name, input, id = `t-${name}`) => ({ type: 'tool_use', id, name, input });
const fn = (name, input, id = `c-${name}`) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(input) } });

const SMALL = {
  name: 'Big orders', about: 'Keeps the orders over 20',
  nodes: [
    { id: 'n1', type: 'inline_data', params: { data: 'order,total\nA,10\nB,30\nC,50' } },
    { id: 'n2', type: 'filter_formula', params: { formula: 'total > 20' } },
  ],
  links: [{ from: 'n1', out: 'out', to: 'n2', in: 'in' }],
};
const PING = [{ name: 'ping', description: 'p', parameters: { type: 'object', properties: {} } }];

// ── providers ───────────────────────────────────────────────────────────────
await test('claude: tool round trip keeps thinking blocks and sends no sampling settings', async () => {
  const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
  const f = fakeFetch([claude([thinking, use('ping', { a: 1 }, 'tu1')], 'tool_use'), claude([{ type: 'text', text: 'done' }])]);
  const chat = openChat({ provider: 'anthropic', key: 'test-key-0000000000', model: 'claude-opus-5-6', system: 'S', tools: PING, fetch: f });
  chat.user('hello');
  const first = await chat.step();
  assert.deepEqual(first.calls, [{ id: 'tu1', name: 'ping', input: { a: 1 } }]);
  assert.equal(first.usage.input, 105);
  chat.results([{ id: 'tu1', content: 'pong' }]);
  assert.equal((await chat.step()).text, 'done');
  const [a, b] = f.seen;
  assert.equal(a.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(a.headers['x-api-key'], 'test-key-0000000000');
  assert.equal(a.headers['anthropic-version'], '2023-06-01');
  assert.equal(a.redirect, 'error');
  for (const k of ['temperature', 'thinking', 'tool_choice', 'top_p']) assert.ok(!(k in a.body), k);
  assert.equal(a.body.system[0].text, 'S');
  assert.equal(a.body.tools[0].input_schema.type, 'object');
  assert.deepEqual(b.body.messages[1].content[0], thinking);
  assert.deepEqual(b.body.messages[2].content, [{ type: 'tool_result', tool_use_id: 'tu1', content: 'pong' }]);
});

await test('openai shape: tool round trip, the right length field, extra fields sent back', async () => {
  const f = fakeFetch([gpt({ role: 'assistant', content: null, refusal: null, annotations: [], reasoning_content: 'r', tool_calls: [fn('ping', { a: 2 }, 'c1')] }, 'tool_calls'), gpt({ role: 'assistant', content: 'fine' })]);
  const chat = openChat({ provider: 'openai', key: 'test-key-0000000000', model: 'm-1', system: 'S', tools: PING, fetch: f });
  chat.user('hi');
  assert.deepEqual((await chat.step()).calls, [{ id: 'c1', name: 'ping', input: { a: 2 } }]);
  chat.results([{ id: 'c1', content: 'pong' }]);
  assert.equal((await chat.step()).text, 'fine');
  const [a, b] = f.seen;
  assert.equal(a.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(a.headers.authorization, 'Bearer test-key-0000000000');
  assert.ok(a.body.max_completion_tokens && !('max_tokens' in a.body) && !('temperature' in a.body));
  const sent = b.body.messages[2];
  assert.equal(sent.reasoning_content, 'r');
  assert.ok(!('refusal' in sent) && !('annotations' in sent));
  assert.deepEqual(b.body.messages[3], { role: 'tool', tool_call_id: 'c1', content: 'pong' });
});

await test('each OpenAI-shaped provider is called at its own address', async () => {
  for (const id of ['qwen', 'deepseek', 'grok', 'gemini', 'mistral', 'openrouter', 'groq', 'ollama']) {
    const f = fakeFetch([gpt({ role: 'assistant', content: 'ok' })]);
    const chat = openChat({ provider: id, key: PROVIDERS[id].keyless ? null : 'test-key-0000000000', model: 'm', system: 'S', fetch: f });
    chat.user('x');
    await chat.step();
    assert.equal(f.seen[0].url, `${PROVIDERS[id].base}/chat/completions`, id);
    assert.ok(f.seen[0].body.max_tokens, id);
    assert.equal('authorization' in f.seen[0].headers, !PROVIDERS[id].keyless, id);
  }
});

await test('bad arguments from a model are reported, not guessed', async () => {
  const f = fakeFetch([gpt({ role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'ping', arguments: '{oops' } }] }, 'tool_calls')]);
  const chat = openChat({ provider: 'deepseek', key: 'k', model: 'm', system: 'S', tools: PING, fetch: f });
  chat.user('x');
  assert.match((await chat.step()).calls[0].error, /not valid JSON/);
});

await test('errors never quote the key; a busy provider is tried again', async () => {
  const key = 'test-secret-ABCDEF123456';
  const bad = openChat({ provider: 'openai', key, model: 'm', system: 'S', fetch: fakeFetch([{ status: 401, body: { error: { message: `Incorrect key ${key}` } } }]) });
  bad.user('x');
  await assert.rejects(bad.step(), (e) => e.kind === 'credentials' && !e.message.includes(key) && e.message.includes('[key]'));
  const waits = [];
  const f = fakeFetch([{ status: 429, body: { error: { message: 'slow down' } }, headers: { 'retry-after': '2' } }, gpt({ role: 'assistant', content: 'ok' })]);
  const chat = openChat({ provider: 'openai', key, model: 'm', system: 'S', fetch: f, sleep: async (ms) => { waits.push(ms); } });
  chat.user('x');
  assert.equal((await chat.step()).text, 'ok');
  assert.deepEqual(waits, [2000]);
  const down = openChat({ provider: 'openai', key, model: 'm', system: 'S', fetch: async () => { throw new Error(`connect failed ${key}`); } });
  down.user('x');
  await assert.rejects(down.step(), (e) => e.kind === 'network' && !e.message.includes(key));
});

await test('a refusal or a cut-off answer is an error', async () => {
  for (const [provider, answer, want] of [['anthropic', claude([], 'refusal'), /declined/], ['anthropic', claude([], 'max_tokens'), /ran out of room/], ['openai', gpt({ role: 'assistant', content: '' }, 'content_filter'), /declined/], ['openai', gpt({ role: 'assistant', content: 'h' }, 'length'), /ran out of room/]]) {
    const chat = openChat({ provider, key: 'k', model: 'm', system: 'S', fetch: fakeFetch([answer]) });
    chat.user('x');
    await assert.rejects(chat.step(), want);
  }
});

await test('listing models', async () => {
  const a = fakeFetch([{ body: { data: [{ id: 'claude-b' }, { id: 'claude-a' }] } }]);
  assert.deepEqual(await listModels({ provider: 'anthropic', key: 'k', fetch: a }), ['claude-a', 'claude-b']);
  assert.equal(a.seen[0].url, 'https://api.anthropic.com/v1/models?limit=100');
  assert.equal(a.seen[0].method, 'GET');
  assert.deepEqual(await listModels({ provider: 'gemini', key: 'k', fetch: fakeFetch([{ body: { data: [{ id: 'models/gem-1' }] } }]) }), ['gem-1']);
});

await test('custom addresses must be https or on this computer', () => {
  assert.equal(checkBaseUrl('https://host.example/v1/'), 'https://host.example/v1');
  assert.equal(checkBaseUrl('http://localhost:1234/v1'), 'http://localhost:1234/v1');
  assert.equal(checkBaseUrl('http://127.0.0.1:9/v1'), 'http://127.0.0.1:9/v1');
  for (const bad of ['http://host.example/v1', 'ftp://x', 'nonsense', 'https://user:pw@host/v1', 'http://localhost.example.com/v1']) assert.throws(() => checkBaseUrl(bad), bad);
});

// ── keys ────────────────────────────────────────────────────────────────────
await test('keys are saved, never described, and the environment is used only when asked', () => {
  const file = path.join(tmp, 'k1.json');
  const keys = createKeys({ file, env: { OPENAI_API_KEY: 'env-key-zzzzzzzz9999' } });
  let info = keys.describe();
  assert.equal(info.active, null);
  const oa = () => info.providers.find((p) => p.id === 'openai');
  assert.ok(oa().envPresent && !oa().hasKey);
  assert.throws(() => keys.resolve(), /No model is set up/);
  info = keys.save('anthropic', { key: 'test-key-abcdefgh1234', active: true });
  assert.equal(info.active, 'anthropic');
  assert.ok(!JSON.stringify(info).includes('abcdefgh'));
  assert.equal(info.providers[0].keyHint, '…1234');
  assert.deepEqual(keys.resolve(), { provider: 'anthropic', label: 'Claude (Anthropic)', key: 'test-key-abcdefgh1234', base: 'https://api.anthropic.com', model: 'claude-opus-5-6' });
  keys.save('anthropic', { key: '', model: 'claude-sonnet-5-6' });
  assert.equal(keys.resolve('anthropic').key, 'test-key-abcdefgh1234');
  info = keys.save('openai', { useEnv: true, model: 'm' });
  assert.equal(oa().source, 'environment');
  assert.equal(keys.resolve('openai').key, 'env-key-zzzzzzzz9999');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('env-key'));
  info = keys.remove('anthropic');
  assert.equal(info.active, 'openai');
  assert.throws(() => keys.save('nobody', {}), /no provider/);
  assert.throws(() => keys.save('__proto__', {}), /no provider/);
  assert.throws(() => keys.save('openai', { key: 'has space' }), /does not look like/);
});

await test('a custom key does not follow the address somewhere else; a region picks the address', () => {
  const keys = createKeys({ file: path.join(tmp, 'k2.json'), env: {} });
  keys.save('custom', { baseUrl: 'http://localhost:1234/v1', key: 'test-key-custom-0001', model: 'm' });
  assert.equal(keys.resolve('custom').key, 'test-key-custom-0001');
  keys.save('custom', { baseUrl: 'https://elsewhere.example/v1' });
  assert.equal(keys.resolve('custom').key, null);
  assert.throws(() => keys.save('custom', { baseUrl: 'http://elsewhere.example/v1' }), /https/);
  keys.save('qwen', { key: 'test-key-qwen-000001', region: 'beijing', model: 'm' });
  assert.equal(keys.resolve('qwen').base, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  keys.save('openai', { baseUrl: 'https://elsewhere.example/v1', key: 'test-key-openai-0001', model: 'm' });
  assert.equal(keys.resolve('openai').base, 'https://api.openai.com/v1', 'a named provider cannot be pointed elsewhere');
});

// ── tools ───────────────────────────────────────────────────────────────────
await test('a draft is cleaned and laid out left to right', () => {
  const flow = toFlow({ ...SMALL, nodes: SMALL.nodes.map((n) => ({ ...n, x: 9, extra: 'no' })) });
  assert.equal(flow.version, 5);
  assert.equal(flow.links[0].id, 'l1');
  assert.ok(flow.nodes[1].x > flow.nodes[0].x);
  assert.ok(!('extra' in flow.nodes[0]));
  assert.throws(() => toFlow({}), /nodes/);
});

await test('the tools find blocks, mark mistakes and refuse an unfinished flow', async () => {
  const box = createToolbox({ blocks, examplesDir: EXAMPLES, tryFlow: async () => ({ status: 'done', blocks: [] }) });
  assert.match((await box.run('search_blocks', { query: 'group totals' })).content, /group_by/);
  const read = JSON.parse((await box.run('get_blocks', { ids: ['filter_formula', 'no_such'] })).content);
  assert.equal(read[0].settings[0].id, 'formula');
  assert.match(read[1].error, /no such block/);
  assert.ok(JSON.parse((await box.run('list_examples', {})).content).length >= 10);
  assert.equal((await box.run('get_example', { file: '../../package.json' })).isError, true);
  const broken = { nodes: [{ id: 'a', type: 'made_up', params: {} }], links: [] };
  assert.equal(JSON.parse((await box.run('check_flow', { flow: broken })).content).ok, false);
  const no = await box.run('finish_flow', { flow: broken, explanation: 'x' });
  assert.ok(no.isError && !box.finished());
  assert.equal((await box.run('rm_rf', {})).isError, true);
  assert.equal(specs().length, 7);
});

await test('a finished flow lists the blocks that need a look', async () => {
  const box = createToolbox({ blocks, tryFlow: async () => ({}) });
  const flow = { ...SMALL, nodes: [...SMALL.nodes, { id: 'n3', type: 'write_file', params: { path: 'x.csv' } }], links: [...SMALL.links, { from: 'n2', out: 'out', to: 'n3', in: 'in' }] };
  await box.run('finish_flow', { flow, explanation: 'e', steps: [{ id: 'n3', why: 'saves it' }, { id: 'zz', why: 'not there' }] });
  assert.deepEqual(box.finished().cautions.map((c) => c.id), ['n3']);
  assert.deepEqual(box.finished().steps.map((s) => s.type), ['write_file']);
});

await test('a trial run runs the safe blocks, skips writing and code, and keeps rows private', async () => {
  const ws = fs.mkdtempSync(path.join(tmp, 'ws-'));
  const flow = toFlow({
    ...SMALL,
    nodes: [...SMALL.nodes, { id: 'n3', type: 'write_file', params: { path: 'out.csv' } }, { id: 'n4', type: 'python', params: { code: 'open("made.txt","w").write("x")\nresult=[]' } }],
    links: [...SMALL.links, { from: 'n2', out: 'out', to: 'n3', in: 'in' }, { from: 'n2', out: 'out', to: 'n4', in: 'in' }],
  });
  const seen = await tryInWorker({ flow, workspace: ws });
  const by = Object.fromEntries(seen.blocks.map((b) => [b.id, b]));
  assert.equal(by.n2.status, 'done', JSON.stringify(seen));
  assert.equal(by.n2.ports.out.rows, 2);
  assert.ok(!by.n2.ports.out.sample);
  assert.notEqual(by.n3.status, 'done');
  assert.notEqual(by.n4.status, 'done');
  assert.deepEqual(fs.readdirSync(ws).filter((f) => !f.startsWith('.')), []);
  const shared = await tryInWorker({ flow: toFlow(SMALL), workspace: ws, share: true });
  assert.equal(shared.blocks[1].ports.out.sample.length, 2);
  assert.match((await tryInWorker({ flow: toFlow(SMALL), workspace: ws, timeoutMs: 1 })).error, /stopped after/);
});

// ── the loop ────────────────────────────────────────────────────────────────
const connection = { provider: 'anthropic', key: 'test-key-0000000000', model: 'claude-opus-5-6' };
const tryFlow = async () => ({ status: 'done', blocks: [{ id: 'n1', status: 'done' }] });

await test('build: looks up, checks, tries, hands in, and reports each step', async () => {
  const events = [];
  const f = fakeFetch([
    claude([use('get_blocks', { ids: ['inline_data', 'filter_formula'] })], 'tool_use'),
    claude([{ type: 'text', text: 'Checking.' }, use('check_flow', { flow: SMALL }), use('try_flow', { flow: SMALL })], 'tool_use'),
    claude([use('finish_flow', { flow: SMALL, explanation: 'It keeps big orders.' })], 'tool_use'),
  ]);
  const out = await runAgent({ mode: 'build', request: 'keep orders over 20', connection, blocks, examplesDir: EXAMPLES, tryFlow, emit: (e) => events.push(e), fetch: f });
  assert.equal(out.flow.nodes.length, 2);
  assert.equal(out.explanation, 'It keeps big orders.');
  assert.equal(out.usage.input, 315);
  assert.equal(f.seen.length, 3);
  assert.deepEqual(events.filter((e) => e.event === 'tool').map((e) => e.name), ['get_blocks', 'check_flow', 'try_flow', 'finish_flow']);
  assert.equal(events.filter((e) => e.event === 'draft').length, 2);
  assert.match(f.seen[0].body.system[0].text, /filter_formula/);
  assert.equal(f.seen[1].body.messages[2].content[0].type, 'tool_result');
});

await test('explain: only the lookup tools, and the flow and page are marked as content', async () => {
  const f = fakeFetch([claude([use('try_flow', { flow: SMALL })], 'tool_use'), claude([{ type: 'text', text: 'Two steps.' }])]);
  const out = await runAgent({ mode: 'explain', flow: toFlow(SMALL), page: 'Page: Flow canvas', connection, blocks, tryFlow: async () => { throw new Error('must not run'); }, fetch: f });
  assert.equal(out.text, 'Two steps.');
  assert.deepEqual(f.seen[0].body.tools.map((t) => t.name), ['search_blocks', 'get_blocks']);
  assert.match(f.seen[0].body.messages[0].content, /<flow>[\s\S]*<page>/);
  assert.match(f.seen[1].body.messages[2].content[0].content, /not available/);
});

await test('a model that never hands in is nudged once, and the step limit holds', async () => {
  const quiet = fakeFetch([claude([{ type: 'text', text: 'I think so.' }])]);
  const a = await runAgent({ request: 'x', connection, blocks, tryFlow, fetch: quiet });
  assert.ok(a.unfinished);
  assert.equal(quiet.seen.length, 2);
  const busy = fakeFetch([claude([use('list_examples', {})], 'tool_use')]);
  const b = await runAgent({ request: 'x', connection, blocks, examplesDir: EXAMPLES, tryFlow, fetch: busy });
  assert.ok(b.unfinished);
  assert.equal(busy.seen.length, MAX_STEPS);
});

await test('nothing is sent for an empty, oversized or stopped request', async () => {
  const f = fakeFetch([claude([])]);
  const base = { connection, blocks, tryFlow, fetch: f };
  await assert.rejects(runAgent({ ...base, mode: 'build', request: ' ' }), /Say what/);
  await assert.rejects(runAgent({ ...base, mode: 'fix' }), /no flow/);
  await assert.rejects(runAgent({ ...base, mode: 'delete', request: 'x' }), /no job/);
  await assert.rejects(runAgent({ ...base, request: 'x'.repeat(70000) }), /too long/);
  await assert.rejects(runAgent({ ...base, request: 'x', signal: AbortSignal.abort() }), /Stopped/);
  assert.equal(f.seen.length, 0);
});

// ── server ──────────────────────────────────────────────────────────────────
await test('routes: keys stay on the server and a run streams its steps', async () => {
  const f = fakeFetch([claude([use('finish_flow', { flow: SMALL, explanation: 'ok' })], 'tool_use')]);
  const api = createAgentApi({ ROOT, WORKSPACE: tmp, DATA: path.join(tmp, 'data'), fetch: f, env: {} });
  const call = async (method, url, body) => {
    const got = { lines: [] };
    await api.handle({ method, path: url, readJson: async () => body, send: (status, obj) => Object.assign(got, { status, obj }), stream: () => ({ write: (o) => got.lines.push(o), close: () => {}, onClose: () => {} }) });
    return got;
  };
  assert.equal((await call('GET', '/api/v4/agent/providers')).obj.active, null);
  assert.equal((await call('POST', '/api/v4/agent/run', { mode: 'build', request: 'x' })).status, 400);
  const saved = await call('POST', '/api/v4/agent/providers', { id: 'anthropic', key: 'test-key-route-secret99', active: true });
  assert.ok(!JSON.stringify(saved.obj).includes('route-secret'));
  const run = await call('POST', '/api/v4/agent/run', { mode: 'build', request: 'x' });
  assert.deepEqual(run.lines.map((l) => l.event).filter((e) => ['start', 'done', 'failed'].includes(e)), ['start', 'done']);
  assert.ok(!JSON.stringify(run.lines).includes('route-secret'));
  assert.equal((await call('POST', '/api/v4/agent/providers', { id: 'bad', key: 'k' })).status, 400);
  assert.equal(f.seen.length, 1);
});

await test('server: the settings reply holds no IBM key, and the agent routes need the session token', async () => {
  const root = fs.mkdtempSync(path.join(tmp, 'root-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const file = path.join(root, 'data', 'settings.v4.json');
  fs.writeFileSync(file, JSON.stringify({ ibm: { apiKey: 'fake-ibm-key' }, python: { python: 'py' } }));
  const server = http.createServer((q, s) => s.end());
  const v4 = installV4(server, { ROOT: root, PUBLIC: path.join(ROOT, 'public'), getBlocks: () => ({ BLOCKS: [], CATS: [] }) });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const session = await (await fetch(`${base}/api/v4/session`)).json();
    const got = await (await fetch(`${base}/api/v4/settings`)).text();
    assert.ok(!got.includes('fake-ibm'), got);
    assert.match(got, /"python"/);
    const headers = { 'content-type': 'application/json', 'x-sansqrit-token': session.token };
    const posted = await (await fetch(`${base}/api/v4/settings`, { method: 'POST', headers, body: JSON.stringify({ note: 1, ibm: { apiKey: 'replaced' } }) })).text();
    assert.ok(!posted.includes('fake-ibm') && !posted.includes('replaced'));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).ibm.apiKey, 'fake-ibm-key');
    const refused = await fetch(`${base}/api/v4/agent/providers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(refused.status, 401);
    const listed = await fetch(`${base}/api/v4/agent/providers`);
    assert.equal(listed.status, 200);
    assert.ok((await listed.json()).providers.length >= 10);
  } finally { await v4.stop(); server.closeAllConnections(); server.close(); }
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nAgent: ${passed} passed, ${failed} failed`);
// not process.exit: on Windows that can crash Node while connections are still closing
process.exitCode = failed ? 1 : 0;
