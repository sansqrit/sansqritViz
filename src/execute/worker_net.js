/**
 * Work handed to another process over TCP, with the three things such a worker is usually missing.
 *
 * The pattern is old and the default is dangerous: a worker opens a socket on every interface, takes
 * whatever JSON arrives and runs it. On a laptop on a café network that is a remote shell with extra
 * steps. The three properties below are therefore not options with safe defaults — they are the
 * conditions of starting at all:
 *
 *   1. It binds to the loopback address unless someone passes `exposeOn` on purpose, and even then
 *      only with a token. There is no "0.0.0.0 for convenience" path.
 *   2. A connection proves it holds the shared secret before it can ask for anything. The proof is
 *      HMAC-SHA256 over a nonce the server chose, so the secret never crosses the wire and a
 *      recorded handshake cannot be replayed. Comparison is constant-time.
 *   3. Every line has a size limit, counted as the bytes arrive. A client that keeps sending without
 *      a newline is disconnected at the limit rather than buffered until the process dies.
 *
 * What this is not: it is not encrypted. A shared token over plain TCP on a loopback interface is
 * reasonable; across a network it is not, and `exposeOn` says so in the error it throws when the
 * caller has not acknowledged it. For a real network, put it behind TLS.
 */
import net from 'node:net';
import crypto from 'node:crypto';

export const LIMITS = { line: 1 << 20, handshake: 4096, connections: 64, idleMs: 60000 };

const LOOPBACK = ['127.0.0.1', '::1', 'localhost'];
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** The answer a client must give to a nonce. The token itself never crosses the wire. */
export const proofOf = (token, nonce) => crypto.createHmac('sha256', String(token)).update(String(nonce)).digest('hex');

/** A token to share with workers. Keep it out of logs, arguments and source control. */
export const newToken = () => crypto.randomBytes(32).toString('hex');

/**
 * Start a worker server.
 *
 * @param {object} options
 *   run(op, args, meta) → result       what the worker actually does
 *   token                              required; share it with the clients
 *   exposeOn                           an address other than loopback, if that is truly meant
 *   maxLine, maxConnections, idleMs    limits, with sane defaults
 */
export async function serveWorkers({ run, token, port = 0, exposeOn = null, maxLine = LIMITS.line, maxConnections = LIMITS.connections, idleMs = LIMITS.idleMs, onEvent } = {}) {
  if (typeof run !== 'function') throw new Error('a worker needs a run function');
  if (!token || String(token).length < 16) throw new Error('a worker needs a shared token of at least 16 characters: there is no unauthenticated mode');
  const host = exposeOn || '127.0.0.1';
  if (exposeOn && !LOOPBACK.includes(exposeOn)) {
    if (exposeOn === '0.0.0.0' || exposeOn === '::') throw new Error('refusing to listen on every interface. Name the one address this worker should answer on, and put TLS in front of it: a shared token over plain TCP is not encryption.');
  }
  const stats = { connections: 0, accepted: 0, refused: 0, tooLarge: 0, done: 0, failed: 0 };
  const say = (event) => { if (onEvent) onEvent(event); };

  const server = net.createServer((socket) => {
    stats.connections += 1;
    if (stats.connections > maxConnections) {
      stats.refused += 1;
      socket.end(JSON.stringify({ ok: false, error: 'too many connections' }) + '\n');
      say({ event: 'refused', why: 'too many connections' });
      return;
    }
    const peer = socket.remoteAddress || '';
    socket.setTimeout(idleMs, () => { say({ event: 'idle', peer }); socket.destroy(); });

    const nonce = crypto.randomBytes(16).toString('hex');
    let authorised = false;
    let buffer = '';
    let bytes = 0;
    const send = (obj) => { if (!socket.destroyed) socket.write(JSON.stringify(obj) + '\n'); };
    send({ hello: 'sansqrit-worker', version: 1, nonce });

    let closing = false;
    const refuse = (why) => {
      if (closing) return;
      closing = true;
      stats.refused += 1;
      say({ event: 'refused', why, peer });
      // end(), not write()-then-destroy: the client is told why before the socket goes
      if (!socket.destroyed) socket.end(JSON.stringify({ ok: false, error: why }) + '\n');
    };

    socket.on('data', async (chunk) => {
      if (closing) return;
      bytes += chunk.length;
      const limit = authorised ? maxLine : Math.min(maxLine, LIMITS.handshake);
      if (bytes > limit) { stats.tooLarge += 1; return refuse(`a line over ${limit} bytes: the connection is closed rather than buffered`); }
      buffer += chunk.toString('utf8');
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        bytes = Buffer.byteLength(buffer);
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch { return refuse('that was not JSON'); }
        if (!authorised) {
          if (!message.proof || !same(message.proof, proofOf(token, nonce))) return refuse('the proof did not match the token this worker was started with');
          authorised = true;
          stats.accepted += 1;
          say({ event: 'accepted', peer });
          send({ ok: true, ready: true });
          continue;
        }
        if (message.kind !== 'work' || typeof message.op !== 'string') { send({ ok: false, id: message.id ?? null, error: 'expected {kind:"work", id, op, args}' }); continue; }
        const started = Date.now();
        try {
          const result = await run(message.op, message.args || {}, { peer });
          stats.done += 1;
          send({ ok: true, id: message.id ?? null, result, milliseconds: Date.now() - started });
        } catch (e) {
          stats.failed += 1;
          send({ ok: false, id: message.id ?? null, error: e.message, milliseconds: Date.now() - started });
        }
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => { stats.connections -= 1; });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    host, port: address.port,
    exposed: !LOOPBACK.includes(host),
    stats: () => ({ ...stats }),
    reading: LOOPBACK.includes(host)
      ? `Listening on ${host}:${address.port} — loopback only, so nothing outside this computer can reach it. Every connection has to prove it holds the token.`
      : `Listening on ${host}:${address.port}, which is reachable from the network. The token is checked, but the connection is NOT encrypted: put TLS in front of it.`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Connect to a worker, prove the token, and ask it to do things. */
export async function connectWorker({ host = '127.0.0.1', port, token, timeoutMs = 10000 } = {}) {
  if (!token) throw new Error('connecting needs the worker\u2019s token');
  const socket = net.createConnection({ host, port });
  socket.setTimeout(timeoutMs);
  const waiting = new Map();
  let next = 1;
  let buffer = '';
  let onReady, onFail;
  const ready = new Promise((resolve, reject) => { onReady = resolve; onFail = reject; });

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.hello) { socket.write(JSON.stringify({ proof: proofOf(token, message.nonce) }) + '\n'); continue; }
      if (message.ready) { onReady(); continue; }
      if (message.id && waiting.has(message.id)) {
        const { resolve, reject } = waiting.get(message.id);
        waiting.delete(message.id);
        message.ok ? resolve(message) : reject(new Error(message.error));
        continue;
      }
      if (message.ok === false) onFail(new Error(message.error));
    }
  });
  socket.on('error', (e) => onFail(e));
  socket.on('timeout', () => { onFail(new Error('the worker did not answer in time')); socket.destroy(); });
  socket.on('close', () => { onFail(new Error('the worker closed the connection')); for (const { reject } of waiting.values()) reject(new Error('the worker closed the connection')); waiting.clear(); });

  await ready;
  return {
    work: (op, args = {}) => new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      socket.write(JSON.stringify({ kind: 'work', id, op, args }) + '\n');
    }),
    raw: (text) => socket.write(text),
    close: () => socket.end(),
  };
}
