// The four failures the streaming connectors exist to answer, each one provoked on purpose:
// a throttling API that re-sends a committed page, a stream with a hole in it, a file that is still
// being written, and a database whose rows are deleted while a consumer is away.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readPagedApi, sequencedStream, parseSse, readSse, wsAccept, wsFrame, wsParse, connectWebSocket, serveWebSocket, createInbox, writeWhenWhole, createCdc } from '../src/data/streams.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

await check('a throttling API is read once, with no duplicate records', async () => {
  // Pages of three, and a cursor that is a boundary rather than an index — which is how a
  // "?since=<timestamp>" API behaves. The server throttles the first ask of pages 2 and 3, and when
  // the page is asked for again it re-includes the record on the boundary. That record has already
  // been read, so without a key it would be counted twice.
  const all = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, value: `row ${i + 1}` }));
  const thrown = new Set();
  let asks = 0;
  const fetchPage = async (cursor) => {
    asks += 1;
    const at = cursor ? Number(cursor) : 0;
    if ((at === 3 || at === 6) && !thrown.has(at)) {
      thrown.add(at);
      return { ok: false, status: 429, retryAfter: '0', records: [] };
    }
    const overlap = thrown.has(at) ? 1 : 0;               // the retry re-sends the boundary record
    const records = all.slice(Math.max(0, at - overlap), at + 3);
    return { ok: true, status: 200, records, next: at + 3 < all.length ? String(at + 3) : null };
  };
  const seenByTheReader = [];
  const out = await readPagedApi({
    fetchPage: async (cursor) => { const page = await fetchPage(cursor); for (const r of page.records || []) seenByTheReader.push(r.id); return page; },
    key: (r) => r.id,
    sleep: async () => {},
  });
  assert.equal(out.ok, true, out.why);
  assert.equal(out.records.length, 9, 'nine rows exist and nine rows come back');
  assert.deepEqual(out.records.map((r) => r.id), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(out.throttled, 2, 'both throttles were met');
  assert.equal(out.retries, 2);
  assert.equal(out.duplicatesDropped, 2, 'the re-sent boundary records were dropped by key, not kept');
  assert.equal(seenByTheReader.length, 11, 'the wire really did carry eleven records for nine rows');
  assert.equal(asks, 5, 'three pages, two retries');

  // and a server that keeps answering 429 stops rather than hammering, with the reason given
  const always = await readPagedApi({ fetchPage: async () => ({ ok: false, status: 429, records: [] }), key: (r) => r.id, sleep: async () => {} });
  assert.equal(always.ok, false);
  assert.match(always.why, /attempt|retry|gave up|429/i);
});

await check('a hole in a live stream is noticed and resynchronised from', async () => {
  const gaps = [];
  const stream = sequencedStream({ onGap: (g) => gaps.push(g) });
  for (const id of [1, 2, 3]) assert.equal(stream.accept({ id }).gap, null);
  const jump = stream.accept({ id: 7 });                       // 4, 5 and 6 never arrived
  assert.deepEqual(jump.gap, { from: 4, to: 6, missing: 3 });
  assert.equal(jump.resumeFrom, 7);
  assert.equal(gaps.length, 1);
  // a reconnect replays what we already had: taken in once, not twice
  const again = stream.accept({ id: 7 });
  assert.equal(again.delivered, false);
  assert.equal(again.duplicate, true);
  const state = stream.state();
  assert.equal(state.delivered, 4);
  assert.equal(state.duplicates, 1);
  assert.equal(state.missing, 3);
  assert.equal(state.continuous, false);
  // an event with no id cannot be checked, and says so rather than passing
  assert.throws(() => sequencedStream().accept({ data: 'x' }), /numeric id/);
});

await check('SSE framing, and a reconnect that asks the server to resume', async () => {
  // the framing first, including a multi-line data field and a keep-alive comment
  const { events, rest } = parseSse('id: 1\nevent: tick\ndata: one\ndata: two\n\n: keep-alive\n\nid: 2\ndata: thr');
  assert.equal(events.length, 2);
  assert.equal(events[0].id, '1');
  assert.equal(events[0].event, 'tick');
  assert.equal(events[0].data, 'one\ntwo');
  assert.equal(events[1].data, '', 'a comment-only block is an event with no data');
  assert.equal(rest, 'id: 2\ndata: thr', 'the half-arrived event is kept for the next chunk');

  // then end to end, with a server that drops the connection after three and resumes where asked
  const asks = [];
  const server = http.createServer((req, res) => {
    asks.push(req.headers['last-event-id'] || null);
    const from = Number(req.headers['last-event-id'] || 0);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (let id = from + 1; id <= from + 3; id++) res.write(`id: ${id}\ndata: ${JSON.stringify({ id, n: id * 10 })}\n\n`);
    res.end();
  });
  const port = await listen(server);
  try {
    const taken = [];
    const stream = sequencedStream();
    const once = (resumeFrom) => new Promise((done) => {
      const handle = readSse(`http://127.0.0.1:${port}/events`, {
        lastEventId: resumeFrom,
        onEvent: (e) => { const r = stream.accept({ id: Number(e.id) }); if (r.delivered) taken.push(JSON.parse(e.data)); },
        onClose: () => { handle.stop(); done(); },
      });
    });
    await once(null);
    await once(stream.resumeFrom());                            // come back where we left off
    assert.deepEqual(asks, [null, '3'], 'the second connection told the server where we got to');
    assert.deepEqual(taken.map((e) => e.id), [1, 2, 3, 4, 5, 6]);
    assert.equal(stream.state().continuous, true, 'nothing was missed across the reconnect');
  } finally { server.close(); }
});

await check('a WebSocket is spoken by hand: handshake, frames, ping and close', async () => {
  // the handshake value is the one RFC 6455 gives as its worked example
  assert.equal(wsAccept('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  // framing round-trips, masked and not, short and long
  for (const text of ['hi', 'x'.repeat(200), 'y'.repeat(70000)]) {
    for (const mask of [false, true]) {
      const { frames, rest } = wsParse(wsFrame(text, { mask }));
      assert.equal(frames.length, 1);
      assert.equal(frames[0].text, text);
      assert.equal(rest.length, 0);
    }
  }
  // a frame split across two chunks waits for the rest
  const whole = wsFrame('split me');
  const partial = wsParse(whole.subarray(0, 4));
  assert.equal(partial.frames.length, 0);
  assert.equal(wsParse(Buffer.concat([partial.rest, whole.subarray(4)])).frames[0].text, 'split me');

  const server = serveWebSocket(http.createServer((_, res) => res.end('ok')), (connection) => {
    connection.onMessage = (text) => connection.send(JSON.stringify({ heard: JSON.parse(text).say, url: connection.url }));
    connection.send(JSON.stringify({ hello: true }));
  });
  const port = await listen(server);
  try {
    const got = [];
    const closed = [];
    await new Promise((done, fail) => {
      const client = connectWebSocket(`ws://127.0.0.1:${port}/live`, {
        onOpen: () => client.send(JSON.stringify({ say: 'anything' })),
        onMessage: (text) => { got.push(JSON.parse(text)); if (got.length === 2) { client.close(); done(); } },
        onClose: (why) => closed.push(why),
      });
      setTimeout(() => fail(new Error(`nothing came back: ${JSON.stringify(got)}`)), 4000);
    });
    assert.deepEqual(got[0], { hello: true });
    assert.equal(got[1].heard, 'anything');
    assert.equal(got[1].url, '/live', 'the path reached the server');
  } finally { server.close(); }
});

await check('a watched folder never hands over a file that is still being written', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-inbox-'));
  try {
    const inbox = createInbox(dir, { settleMs: 80 });
    // a slow writer, in the open: the name exists but the bytes do not, yet
    const slow = path.join(dir, 'slow.csv');
    const handle = fs.openSync(slow, 'w');
    fs.writeSync(handle, 'a,b\n1,2\n');
    assert.deepEqual(inbox.ready(), [], 'a file that just changed is not ready');
    assert.equal(inbox.waiting().length, 1);
    assert.match(inbox.waiting()[0].why, /changing|settling/);
    fs.writeSync(handle, '3,4\n');                         // it grew: the clock restarts
    assert.deepEqual(inbox.ready(), []);
    fs.closeSync(handle);
    await new Promise((r) => setTimeout(r, 140));
    const ready = inbox.ready();
    assert.equal(ready.length, 1, 'once it stops changing it is ready');
    assert.equal(String(inbox.claim('slow.csv')), 'a,b\n1,2\n3,4\n', 'and it is whole');
    assert.equal(inbox.claim('slow.csv'), null, 'a file is handed over once only');

    // the sure way: write beside it and rename, so the name never exists half-written
    const seen = [];
    const watch = inbox.watch((file) => seen.push({ name: file.name, bytes: String(file.bytes) }), { every: 20 });
    try {
      writeWhenWhole(dir, 'atomic.json', JSON.stringify({ rows: 3 }));
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(seen.length, 1, `the renamed file arrived whole: ${JSON.stringify(seen)}`);
      assert.deepEqual(JSON.parse(seen[0].bytes), { rows: 3 });
      assert.equal(fs.existsSync(path.join(dir, 'atomic.json.partial')), false, 'nothing is left behind');
    } finally { watch.stop(); inbox.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

await check('database changes arrive in order, deletions included, and apply twice to the same result', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-cdc-'));
  const file = path.join(dir, 'shop.db');
  const cdc = createCdc(file);
  try {
    cdc.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, who TEXT, total REAL)');
    cdc.install('orders');
    cdc.run('INSERT INTO orders (id, who, total) VALUES (?, ?, ?)', 1, 'ada', 10.5);
    cdc.run('INSERT INTO orders (id, who, total) VALUES (?, ?, ?)', 2, 'grace', 22);
    cdc.run('UPDATE orders SET total = ? WHERE id = ?', 12.75, 1);
    cdc.run('DELETE FROM orders WHERE id = ?', 2);
    cdc.run('INSERT INTO orders (id, who, total) VALUES (?, ?, ?)', 3, 'alan', 7);

    const first = cdc.consume({ from: 0 });
    assert.deepEqual(first.changes.map((c) => `${c.op}:${c.key}`), ['insert:1', 'insert:2', 'update:1', 'delete:2', 'insert:3'], 'one order, across the whole table');
    assert.deepEqual(first.changes.map((c) => c.seq), [1, 2, 3, 4, 5]);
    const tombstone = first.changes.find((c) => c.op === 'delete');
    assert.equal(tombstone.tombstone, true);
    assert.equal(tombstone.row, null, 'a deletion carries no row, only the key it removed');

    // a consumer that was away applies them in order and lands on the real table
    const view = cdc.apply(first.changes);
    assert.deepEqual([...view.keys()].sort(), ['orders:1', 'orders:3']);
    assert.equal(view.get('orders:1').total, 12.75, 'the update won, because it came after the insert');
    assert.equal(view.has('orders:2'), false, 'the tombstone removed it');
    const live = cdc.all('SELECT id, who, total FROM orders ORDER BY id');
    assert.deepEqual([...view.values()].map((r) => r.id).sort(), live.map((r) => r.id), 'the feed and the table agree');

    // applying the same changes again changes nothing: a restart from an unsure cursor is safe
    assert.deepEqual([...cdc.apply(first.changes, view).entries()].map(([k, v]) => [k, v.total]), [['orders:1', 12.75], ['orders:3', 7]]);
    // and a cursor knows how far behind it is
    assert.deepEqual(cdc.lag(3), { cursor: 3, head: 5, behind: 2 });
    assert.equal(cdc.consume({ from: 3 }).changes.length, 2);
    assert.equal(cdc.consume({ from: 5 }).changes.length, 0);

    // the outbox survives the process: it is a table, not a buffer
    cdc.close();
    const again = createCdc(file);
    try {
      assert.equal(again.consume({ from: 0 }).changes.length, 5);
      assert.equal(again.trim(3), 3);
      assert.equal(again.consume({ from: 0 }).changes.length, 2, 'trimming drops only what was taken');
    } finally { again.close(); }
  } finally {
    try { cdc.close(); } catch { /* already closed */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(failures ? `${failures} streaming checks failed` : 'all 6 streaming connector checks passed');
process.exitCode = failures ? 1 : 0;
