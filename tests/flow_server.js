/** The canvas talks to the flow engine over HTTP: node tests/flow_server.js */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3000 + 700 + (process.pid % 200), base = `http://localhost:${PORT}`;
let failed = 0;
const check = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message.slice(0, 400)}`); } };
const server = spawn(process.execPath, ['src/server/server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });

let token = '';
const get = (u) => fetch(base + u, { headers: { 'X-Sansqrit-Token': token } });
const post = (u, body) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sansqrit-Token': token }, body: JSON.stringify(body || {}) });
async function stream(body) {
  const res = await post('/api/v4/flow/run', body), text = await res.text();
  assert.ok(res.ok, `run gave HTTP ${res.status}: ${text.slice(0, 200)}`);
  const events = text.trim().split('\n').map((l) => JSON.parse(l));
  return { events, end: events.find((e) => e.event === 'end' || e.event === 'failed') };
}
const T = { columns: ['item', 'units'], rows: [['a', 3], ['b', 7], ['c', null]] };
const flow = (nodes, links) => ({ version: 5, nodes, links });

try {
  for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/v4/session`); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  token = (await (await fetch(`${base}/api/v4/session`)).json()).token;
  assert.ok(token, 'no session token');

  await check('the catalog lists every block with what the palette needs', async () => {
    const c = await (await get('/api/v4/flow/catalog')).json();
    assert.ok(c.blocks.length > 400, `only ${c.blocks.length} blocks`);
    assert.equal(c.missing, null);
    for (const b of c.blocks) { assert.ok(b.name && b.group && b.icon && b.shape && b.about, b.id); assert.ok(Array.isArray(b.params) && Array.isArray(b.in) && Array.isArray(b.out), b.id); assert.equal(b.run, undefined, 'the catalog must not try to send code'); }
    assert.ok(c.groups.includes('Sources') && c.groups.includes('Flow'));
    assert.ok(c.blocks.some((b) => b.id === 'engine_statevector') && c.blocks.some((b) => b.id === 'group_by'));
  });

  await check('a flow runs and streams one line per event', async () => {
    const { events, end } = await stream({ flow: flow([
      { id: 'a', type: 'inline_data', x: 0, y: 0, params: { data: 'item,units\na,3\nb,7' } },
      { id: 'b', type: 'group_by', x: 200, y: 0, params: { values: [{ column: 'units', fn: 'sum', as: 'total' }] } },
      { id: 'c', type: 'show_table', x: 400, y: 0, params: {} },
    ], [{ id: '1', from: 'a', out: 'out', to: 'b', in: 'in' }, { id: '2', from: 'b', out: 'out', to: 'c', in: 'in' }]) });
    assert.equal(end.status, 'done', JSON.stringify(end.problems || end));
    assert.equal(events[0].event, 'start');
    const res = events.filter((e) => e.event === 'result');
    assert.equal(res.length, 3);
    assert.deepEqual(res[1].ports.out.rows, [[10]]);
    assert.equal(res[1].ports.out.kind, 'table');
    assert.deepEqual(Object.keys(end.nodes).sort(), ['a', 'b', 'c']);
    assert.ok(end.ms >= 0 && end.sizes.b.out === 1);
  });

  await check('the second run of the same flow comes from the kept results', async () => {
    const f = flow([{ id: 'a', type: 'sample_data', x: 0, y: 0, params: { name: 'sales' } }], []);
    await stream({ flow: f });
    const { end } = await stream({ flow: f });
    assert.equal(end.nodes.a.status, 'cached');
    await post('/api/v4/flow/forget');
    assert.equal((await stream({ flow: f })).end.nodes.a.status, 'done');
  });

  await check('a failing block reports its own message, and the rest is skipped', async () => {
    const { end } = await stream({ flow: flow([
      { id: 'a', type: 'read_file', x: 0, y: 0, params: { path: 'nothing-here.csv' } },
      { id: 'b', type: 'show_table', x: 200, y: 0, params: {} },
    ], [{ id: '1', from: 'a', out: 'out', to: 'b', in: 'in' }]) });
    assert.equal(end.status, 'failed');
    assert.match(end.nodes.a.error, /no file "nothing-here.csv"/);
    assert.equal(end.nodes.b.status, 'skipped');
  });

  await check('a flow the canvas would refuse is not run', async () => {
    const { end } = await stream({ flow: flow([{ id: 'a', type: 'group_by', x: 0, y: 0, params: {} }], []) });
    assert.equal(end.status, 'invalid');
    assert.match(end.problems[0].text, /Connect a table/);
  });

  await check('run to here runs only what that block needs', async () => {
    const { end } = await stream({ until: 'b', flow: flow([
      { id: 'a', type: 'inline_data', x: 0, y: 0, params: { data: 'n\n1' } },
      { id: 'b', type: 'formula', x: 200, y: 0, params: { name: 'm', formula: 'n * 2' } },
      { id: 'c', type: 'write_file', x: 400, y: 0, params: { path: 'should-not-exist.csv' } },
    ], [{ id: '1', from: 'a', out: 'out', to: 'b', in: 'in' }, { id: '2', from: 'b', out: 'out', to: 'c', in: 'in' }]) });
    assert.deepEqual(Object.keys(end.nodes).sort(), ['a', 'b']);
    assert.equal((await (await get('/api/v4/ws/read?path=should-not-exist.csv')).json()).error !== undefined, true);
  });

  await check('a preview leaves out the blocks that write or take long', async () => {
    const { end } = await stream({ preview: true, flow: flow([
      { id: 'a', type: 'inline_data', x: 0, y: 0, params: { data: 'n\n1' } },
      { id: 'b', type: 'write_file', x: 200, y: 0, params: { path: 'preview.csv' } },
    ], [{ id: '1', from: 'a', out: 'out', to: 'b', in: 'in' }]) });
    assert.equal(end.nodes.b.status, 'skipped');
    assert.match(end.nodes.b.note, /press Run/);
  });

  await check('validate marks the problems without running', async () => {
    const r = await (await post('/api/v4/flow/validate', { flow: flow([{ id: 'a', type: 'nope', x: 0, y: 0, params: {} }], []) })).json();
    assert.match(r.problems[0].text, /Unknown block "nope"/);
  });

  await check('an old flow opens on the new canvas', async () => {
    const r = await (await post('/api/v4/flow/convert', { flow: { title: 'old', blocks: [{ id: 'a', type: 'csv_reader', params: { filename: 'sales.csv' } }, { id: 'b', type: 'applied_protein_folding', params: {} }], wires: [{ fid: 'a', tid: 'b' }] }, name: 'old' })).json();
    assert.equal(r.flow.nodes[0].type, 'read_file');
    assert.equal(r.flow.nodes[1].type, 'old_block');
    assert.ok(r.notes.length >= 1);
    const again = await post('/api/v4/flow/convert', { flow: r.flow });
    assert.equal(again.status, 400);
  });

  await check('a long run can be stopped', async () => {
    const f = flow([{ id: 'a', type: 'wait', x: 0, y: 0, params: { seconds: 30 } }, { id: 's', type: 'sample_data', x: -200, y: 0, params: { name: 'sales' } }], [{ id: '1', from: 's', out: 'out', to: 'a', in: 'in' }]);
    const run = stream({ flow: f });
    await new Promise((r) => setTimeout(r, 700));
    const busy = await post('/api/v4/flow/run', { flow: f });
    assert.equal(busy.status, 409);
    const stopped = await (await post('/api/v4/flow/stop')).json();
    assert.equal(stopped.stopped, true);
    const { end } = await run;
    assert.ok(end.event === 'failed' || end.status === 'stopped', JSON.stringify(end).slice(0, 200));
    const after = await stream({ flow: flow([{ id: 'a', type: 'inline_data', x: 0, y: 0, params: { data: 'n\n1' } }], []) });
    assert.equal(after.end.status, 'done', 'the next run starts a fresh thread');
  });

  await check('running needs the session token', async () => {
    const res = await fetch(`${base}/api/v4/flow/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ flow: flow([{ id: 'a', type: 'inline_data', x: 0, y: 0, params: {} }], []) }) });
    assert.equal(res.status, 401);
    assert.equal((await get('/api/v4/flow/catalog')).status, 200);
  });

  await check('the examples that ship with the project are listed and load', async () => {
    const r = await (await get('/api/v4/flow/examples')).json();
    assert.ok(r.examples.length >= 8, `only ${r.examples.length} examples`);
    for (const e of r.examples) { assert.ok(e.name && e.about && e.blocks > 1, e.file); const one = await (await get(`/api/v4/flow/example/${encodeURIComponent(e.file)}`)).json(); assert.equal(one.flow.nodes.length, e.blocks); }
    assert.equal((await get('/api/v4/flow/example/..%2F..%2Fpackage.json')).status, 404);
  });

  await check('the canvas page is served', async () => {
    const page = await (await get('/app/flow/canvas.js')).text();
    assert.match(page, /export/);
  });
} finally {
  server.kill();
}
console.log(failed ? `${failed} flow server check(s) failed` : 'all flow server checks passed');
process.exitCode = failed ? 1 : 0;
