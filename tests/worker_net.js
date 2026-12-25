// A distributed worker that binds to loopback, proves the token before it does anything, and
// disconnects a client that sends without end rather than buffering it.
import assert from 'node:assert/strict';
import net from 'node:net';
import { serveWorkers, connectWorker, proofOf, newToken, LIMITS } from '../src/execute/worker_net.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const adder = async (op, args) => {
  if (op === 'add') return args.a + args.b;
  if (op === 'slow') { await new Promise((r) => setTimeout(r, 30)); return 'done'; }
  throw new Error(`there is no operation called "${op}"`);
};

await check('it will not start without a token, and will not listen on every interface', async () => {
  await assert.rejects(() => serveWorkers({ run: adder }), /needs a shared token/);
  await assert.rejects(() => serveWorkers({ run: adder, token: 'short' }), /at least 16 characters/);
  await assert.rejects(() => serveWorkers({ run: adder, token: newToken(), exposeOn: '0.0.0.0' }), /refusing to listen on every interface/);
  await assert.rejects(() => serveWorkers({ run: adder, token: newToken(), exposeOn: '::' }), /refusing to listen on every interface/);
  await assert.rejects(() => serveWorkers({ token: newToken() }), /needs a run function/);
  // and the default, with nothing said about where to listen, is loopback
  const worker = await serveWorkers({ run: adder, token: newToken() });
  try {
    assert.equal(worker.host, '127.0.0.1');
    assert.equal(worker.exposed, false);
    assert.match(worker.reading, /loopback only/);
  } finally { await worker.close(); }
});

await check('work goes through once the token is proved, and the secret never crosses the wire', async () => {
  const token = newToken();
  const seen = [];
  const worker = await serveWorkers({ run: adder, token, onEvent: (e) => seen.push(e.event) });
  try {
    // what actually travels: a nonce down, an HMAC up
    const wire = [];
    const raw = net.createConnection({ host: worker.host, port: worker.port });
    const hello = await new Promise((resolve) => raw.once('data', (d) => resolve(JSON.parse(d.toString()))));
    assert.equal(hello.hello, 'sansqrit-worker');
    assert.equal(hello.nonce.length, 32);
    const answer = JSON.stringify({ proof: proofOf(token, hello.nonce) });
    wire.push(hello.nonce, answer);
    assert.ok(!wire.join(' ').includes(token), 'the token itself is never sent');
    raw.destroy();

    const client = await connectWorker({ port: worker.port, token });
    assert.equal((await client.work('add', { a: 2, b: 3 })).result, 5);
    assert.equal((await client.work('slow')).result, 'done');
    await assert.rejects(() => client.work('nonsense'), /there is no operation called "nonsense"/);
    client.close();
    await new Promise((r) => setTimeout(r, 50));
    const stats = worker.stats();
    assert.equal(stats.accepted, 1);
    assert.equal(stats.done, 2);
    assert.equal(stats.failed, 1, 'a failed operation is reported, not hidden');
    assert.ok(seen.includes('accepted'));
  } finally { await worker.close(); }
});

await check('the wrong token gets nothing, and no work is run for it', async () => {
  const token = newToken();
  let ran = 0;
  const worker = await serveWorkers({ run: async (...a) => { ran += 1; return adder(...a); }, token });
  try {
    await assert.rejects(() => connectWorker({ port: worker.port, token: newToken() }), /did not match the token/);
    // and a client that skips the handshake entirely cannot ask for work
    const sneaky = net.createConnection({ host: worker.host, port: worker.port });
    sneaky.on('error', () => {});
    const answer = await new Promise((resolve) => {
      let text = '';
      sneaky.on('data', (d) => { text += d.toString(); if (text.split('\n').length > 2) resolve(text); });
      sneaky.once('connect', () => setTimeout(() => sneaky.write(JSON.stringify({ kind: 'work', id: 1, op: 'add', args: { a: 1, b: 1 } }) + '\n'), 10));
      setTimeout(() => resolve(text), 300);
    });
    sneaky.destroy();
    assert.match(answer, /did not match the token/);
    assert.ok(!answer.includes('"result":2'), 'no work was done for an unproved connection');
    assert.equal(ran, 0, 'the run function was never called');
    assert.ok(worker.stats().refused >= 2);
    assert.equal(worker.stats().accepted, 0);
  } finally { await worker.close(); }
});

await check('a client that sends without end is disconnected at the limit, not buffered', async () => {
  const token = newToken();
  const worker = await serveWorkers({ run: adder, token, maxLine: 4096 });
  try {
    // before the handshake the allowance is small: a flood is cut off there
    const flood = net.createConnection({ host: worker.host, port: worker.port });
    flood.on('error', () => {});                 // the server hangs up on it, which is the point
    const said = await new Promise((resolve) => {
      let text = '';
      flood.on('data', (d) => { text += d.toString(); if (text.includes('error')) resolve(text); });
      flood.once('connect', () => { const chunk = 'x'.repeat(2048); for (let i = 0; i < 40; i++) flood.write(chunk); });
      flood.on('close', () => resolve(text));
      setTimeout(() => resolve(text), 1000);
    });
    flood.destroy();
    assert.match(said, /the connection is closed rather than buffered/);
    assert.ok(worker.stats().tooLarge >= 1);

    // after the handshake the limit is the one that was asked for, and an oversized job is refused
    const client = await connectWorker({ port: worker.port, token });
    assert.equal((await client.work('add', { a: 1, b: 1 })).result, 2);
    await assert.rejects(() => client.work('add', { a: 1, b: 1, padding: 'y'.repeat(8000) }), /closed the connection|over 4096 bytes/);
    client.close();
    assert.ok(worker.stats().tooLarge >= 2, 'both floods were counted');
    assert.ok(LIMITS.handshake < LIMITS.line, 'the handshake allowance is the tighter one');
  } finally { await worker.close(); }
});

await check('several workers share the load, and the count of connections is held to', async () => {
  const token = newToken();
  const worker = await serveWorkers({ run: adder, token, maxConnections: 2 });
  try {
    const a = await connectWorker({ port: worker.port, token });
    const b = await connectWorker({ port: worker.port, token });
    const results = await Promise.all([a.work('add', { a: 1, b: 2 }), b.work('add', { a: 10, b: 20 }), a.work('add', { a: 100, b: 200 })]);
    assert.deepEqual(results.map((r) => r.result), [3, 30, 300]);
    for (const r of results) assert.ok(typeof r.milliseconds === 'number');
    await assert.rejects(() => connectWorker({ port: worker.port, token }), /too many connections|closed the connection/);
    a.close(); b.close();
    assert.equal(worker.stats().done, 3);
  } finally { await worker.close(); }
});

console.log(failures ? `${failures} worker checks failed` : 'all 5 distributed worker checks passed');
process.exitCode = failures ? 1 : 0;
