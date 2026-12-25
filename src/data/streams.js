/**
 * Data that keeps arriving, and the four ways it goes wrong.
 *
 * Every connector here answers one specific failure, because those are the failures that quietly
 * corrupt a dataset rather than stopping a run:
 *
 *   a paged REST API   throttles, you retry, and the record arrives twice   → read once, by key
 *   a live stream      drops events while you were away                     → notice the gap, resynchronise
 *   a watched folder   hands you a file that is still being written         → wait until it is whole
 *   a database         changes under you, deletions included                → ordered changes with tombstones
 *
 * Nothing here is a wrapper around a package: there are none. The HTTP and SSE readers use node's
 * own http, the WebSocket client implements RFC 6455 framing, the folder watcher uses fs, and the
 * change feed is a SQLite outbox written by triggers inside the same transaction as the change —
 * which is what makes it ordered and complete rather than a best effort.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { withRetry, retryPolicy, retryBudget } from '../retry.js';

// ── 1. A paged REST API that throttles ────────────────────────────────────────

/**
 * Read every page of an API, retrying what may be retried, and never counting a record twice.
 *
 * The duplicate is the point. A throttled page is retried, and a server that has already committed
 * the page before answering 429 will send those records again; a cursor that moved on is worse. So
 * the reader keeps the key of everything it has seen and drops repeats, and says how many it dropped
 * rather than hiding it.
 *
 * @param {object} options
 *   fetchPage(cursor) → { ok, status, records, next, retryAfter } — one page, as it comes back
 *   key(record) → string — what makes a record itself. Without one, nothing can be de-duplicated.
 */
export async function readPagedApi({ fetchPage, key, policy = retryPolicy({ attempts: 5, baseMs: 20, maxMs: 200 }), budget = retryBudget({ retries: 50, perMs: 60000 }), maxPages = 1000, sleep, random, onPage } = {}) {
  if (typeof fetchPage !== 'function') throw new Error('readPagedApi needs a fetchPage function');
  if (typeof key !== 'function') throw new Error('readPagedApi needs key(record): without it a retried page cannot be de-duplicated');
  const seen = new Set();
  const records = [];
  let cursor = null, pages = 0, retries = 0, throttled = 0, duplicatesDropped = 0;
  const attempts = [];

  while (pages < maxPages) {
    const at = cursor;
    const result = await withRetry(() => fetchPage(at), { policy, budget, method: 'GET', sleep, random });
    retries += result.retried;
    throttled += result.history.filter((h) => h.status === 429).length;
    attempts.push({ cursor: at, attempts: result.attempts, status: result.status });
    if (!result.ok) {
      return { ok: false, why: result.why, records, pages, retries, throttled, duplicatesDropped, attempts, budgetSpent: result.budget_spent };
    }
    const page = result.value || {};
    pages += 1;
    for (const record of page.records || []) {
      const id = String(key(record));
      if (seen.has(id)) { duplicatesDropped += 1; continue; }
      seen.add(id);
      records.push(record);
    }
    if (onPage) onPage({ page: pages, got: (page.records || []).length, next: page.next });
    if (!page.next) break;
    if (page.next === cursor) break;              // a server that never advances must not loop forever
    cursor = page.next;
  }
  return {
    ok: true, records, pages, retries, throttled, duplicatesDropped, attempts,
    reading: `${records.length} record(s) over ${pages} page(s); ${throttled} throttled answer(s), ${retries} retry(ies), ${duplicatesDropped} duplicate(s) dropped by key`,
  };
}

// ── 2. A live stream that drops events ────────────────────────────────────────

/**
 * Sequence numbers in, gaps out.
 *
 * A stream is trusted only as far as it can be checked, and the check is arithmetic: ids arrive in
 * order and without holes, or they do not. When a hole appears the stream says where to resume from,
 * which is what Last-Event-ID is for in SSE and what a replay request is for elsewhere. Events that
 * arrive twice (a reconnect replaying the last one) are dropped, not delivered again.
 */
export function sequencedStream({ from = 0, onGap = null } = {}) {
  let expect = from + 1, delivered = 0, duplicates = 0, lastId = from;
  const gaps = [];
  return {
    /** @returns {{delivered: boolean, gap: null|{from: number, to: number}, resumeFrom: number}} */
    accept(event) {
      const id = Number(event && event.id);
      if (!Number.isFinite(id)) throw new Error('an event with no numeric id cannot be checked for gaps');
      if (id < expect) { duplicates += 1; return { delivered: false, duplicate: true, gap: null, resumeFrom: lastId }; }
      let gap = null;
      if (id > expect) {
        gap = { from: expect, to: id - 1, missing: id - expect };
        gaps.push(gap);
        if (onGap) onGap(gap);
      }
      expect = id + 1;
      lastId = id;
      delivered += 1;
      return { delivered: true, duplicate: false, gap, resumeFrom: lastId };
    },
    /** Where to ask the server to start again: the last id actually taken in. */
    resumeFrom: () => lastId,
    state: () => ({ lastId, expect, delivered, duplicates, gaps: gaps.slice(), missing: gaps.reduce((n, g) => n + g.missing, 0), continuous: gaps.length === 0 }),
  };
}

/** Parse server-sent events out of a text stream. Returns whole events and keeps the remainder. */
export function parseSse(buffer) {
  const events = [];
  let rest = buffer;
  let cut;
  while ((cut = rest.search(/\r?\n\r?\n/)) >= 0) {
    const block = rest.slice(0, cut);
    rest = rest.slice(cut + (rest.slice(cut).startsWith('\r\n') ? 4 : 2));
    const event = { event: 'message', data: '', id: null, retry: null };
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;                      // a comment, often a keep-alive
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'data') event.data += (event.data ? '\n' : '') + value;
      else if (field === 'event') event.event = value;
      else if (field === 'id') event.id = value;
      else if (field === 'retry') event.retry = Number(value);
    }
    events.push(event);
  }
  return { events, rest };
}

/**
 * Read an SSE stream, telling the server where we got to when we come back.
 * Returns a handle; the reader stops when stop() is called or the server closes.
 */
export function readSse(url, { onEvent, lastEventId = null, headers = {}, onOpen, onClose } = {}) {
  const target = new URL(url);
  const client = target.protocol === 'https:' ? https : http;
  let buffer = '', stopped = false, request = null;
  const open = (resumeFrom) => {
    request = client.request(target, {
      method: 'GET',
      headers: { accept: 'text/event-stream', 'cache-control': 'no-cache', ...(resumeFrom ? { 'last-event-id': String(resumeFrom) } : {}), ...headers },
    }, (res) => {
      if (onOpen) onOpen({ status: res.statusCode, resumedFrom: resumeFrom || null });
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        const { events, rest } = parseSse(buffer);
        buffer = rest;
        for (const event of events) if (!stopped && onEvent) onEvent(event);
      });
      res.on('end', () => { if (onClose && !stopped) onClose({ why: 'the server closed the stream' }); });
    });
    request.on('error', (e) => { if (!stopped && onClose) onClose({ why: e.message }); });
    request.end();
  };
  open(lastEventId);
  return { stop() { stopped = true; if (request) request.destroy(); } };
}

// ── WebSocket, by hand (RFC 6455) ─────────────────────────────────────────────

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** The Sec-WebSocket-Accept a server must answer with, for a client's key. */
export const wsAccept = (key) => crypto.createHash('sha1').update(key + WS_MAGIC).digest('base64');

/** One frame out. Text only, which is all a JSON stream needs; masked when a client sends it. */
export function wsFrame(text, { mask = false, opcode = 0x1 } = {}) {
  const body = Buffer.from(text, 'utf8');
  const head = [0x80 | opcode];
  const len = body.length;
  if (len < 126) head.push((mask ? 0x80 : 0) | len);
  else if (len < 65536) head.push((mask ? 0x80 : 0) | 126, len >> 8, len & 0xff);
  else head.push((mask ? 0x80 : 0) | 127, 0, 0, 0, 0, (len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff);
  if (!mask) return Buffer.concat([Buffer.from(head), body]);
  const maskKey = crypto.randomBytes(4);
  const masked = Buffer.from(body);
  for (let i = 0; i < masked.length; i++) masked[i] ^= maskKey[i % 4];
  return Buffer.concat([Buffer.from(head), maskKey, masked]);
}

/** Frames in: returns the complete ones and what is left over. */
export function wsParse(buffer) {
  const frames = [];
  let at = 0;
  while (buffer.length - at >= 2) {
    const first = buffer[at], second = buffer[at + 1];
    const opcode = first & 0x0f, masked = (second & 0x80) !== 0;
    let len = second & 0x7f, offset = at + 2;
    if (len === 126) { if (buffer.length - offset < 2) break; len = buffer.readUInt16BE(offset); offset += 2; }
    else if (len === 127) { if (buffer.length - offset < 8) break; len = Number(buffer.readBigUInt64BE(offset)); offset += 8; }
    let maskKey = null;
    if (masked) { if (buffer.length - offset < 4) break; maskKey = buffer.subarray(offset, offset + 4); offset += 4; }
    if (buffer.length - offset < len) break;
    const body = Buffer.from(buffer.subarray(offset, offset + len));
    if (maskKey) for (let i = 0; i < body.length; i++) body[i] ^= maskKey[i % 4];
    frames.push({ opcode, fin: (first & 0x80) !== 0, text: opcode === 0x1 ? body.toString('utf8') : null, bytes: body });
    at = offset + len;
  }
  return { frames, rest: buffer.subarray(at) };
}

/** A WebSocket client: the handshake, then text frames. */
export function connectWebSocket(url, { onMessage, onOpen, onClose, headers = {} } = {}) {
  const target = new URL(url);
  const key = crypto.randomBytes(16).toString('base64');
  const socket = net.connect({ host: target.hostname, port: Number(target.port || 80) });
  let buffer = Buffer.alloc(0), upgraded = false, closed = false;
  socket.on('connect', () => {
    socket.write(`GET ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${target.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n`
      + Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n');
  });
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!upgraded) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = buffer.subarray(0, end).toString('utf8');
      buffer = buffer.subarray(end + 4);
      const got = /sec-websocket-accept:\s*(\S+)/i.exec(head);
      if (!/^HTTP\/1\.1 101/.test(head) || !got || got[1] !== wsAccept(key)) {
        closed = true;
        socket.destroy();
        if (onClose) onClose({ why: 'the server did not complete the WebSocket handshake' });
        return;
      }
      upgraded = true;
      if (onOpen) onOpen();
    }
    const { frames, rest } = wsParse(buffer);
    buffer = rest;
    for (const frame of frames) {
      if (frame.opcode === 0x8) { closed = true; socket.end(); if (onClose) onClose({ why: 'the server sent a close frame' }); return; }
      if (frame.opcode === 0x9) { socket.write(wsFrame('', { mask: true, opcode: 0xa })); continue; }   // ping → pong
      if (frame.opcode === 0x1 && onMessage) onMessage(frame.text);
    }
  });
  socket.on('error', (e) => { if (!closed && onClose) onClose({ why: e.message }); });
  socket.on('close', () => { if (!closed && onClose) onClose({ why: 'the connection closed' }); });
  return {
    send: (text) => socket.write(wsFrame(text, { mask: true })),
    close: () => { closed = true; try { socket.write(wsFrame('', { mask: true, opcode: 0x8 })); } catch { /* already gone */ } socket.end(); },
  };
}

/** Serve WebSocket connections on an existing http server. Used by the app's live pages and the tests. */
export function serveWebSocket(server, onConnection) {
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) return socket.destroy();
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${wsAccept(key)}\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    const connection = {
      url: req.url,
      headers: req.headers,
      send: (text) => socket.write(wsFrame(text)),
      close: () => { try { socket.write(wsFrame('', { opcode: 0x8 })); } catch { /* gone */ } socket.end(); },
      onMessage: null,
    };
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const { frames, rest } = wsParse(buffer);
      buffer = rest;
      for (const frame of frames) {
        if (frame.opcode === 0x8) return connection.close();
        if (frame.opcode === 0x1 && connection.onMessage) connection.onMessage(frame.text);
      }
    });
    socket.on('error', () => {});
    onConnection(connection);
  });
  return server;
}

// ── 3. A folder whose files are still being written ───────────────────────────

/**
 * An inbox that only hands over whole files.
 *
 * Two ways a file is known to be whole, and the watcher takes either. The sure way is a rename:
 * the writer writes `name.partial` and renames it, which is atomic on one filesystem, so the name
 * never exists half-written. The other way, for writers you do not control, is to wait until the
 * size and modification time have stopped changing for `settleMs` — not a proof, and called an
 * assumption here rather than a guarantee.
 */
export function createInbox(dir, { settleMs = 120, partialSuffix = '.partial', ignore = /^\./ } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const stable = new Map();     // name → { size, mtimeMs, since }
  const handed = new Set();
  let watcher = null;

  const look = (now = Date.now()) => {
    const ready = [], waiting = [];
    for (const name of fs.readdirSync(dir)) {
      if (ignore.test(name) || name.endsWith(partialSuffix) || handed.has(name)) continue;
      let stat;
      try { stat = fs.statSync(path.join(dir, name)); } catch { continue; }
      if (!stat.isFile()) continue;
      const was = stable.get(name);
      if (!was || was.size !== stat.size || was.mtimeMs !== stat.mtimeMs) {
        stable.set(name, { size: stat.size, mtimeMs: stat.mtimeMs, since: now });
        waiting.push({ name, size: stat.size, why: 'still changing' });
        continue;
      }
      if (now - was.since >= settleMs) ready.push({ name, size: stat.size, path: path.join(dir, name) });
      else waiting.push({ name, size: stat.size, why: `settling (${Math.round(now - was.since)}ms of ${settleMs})` });
    }
    return { ready, waiting };
  };

  return {
    /** The files that are whole, by the rules above. */
    ready: () => look().ready,
    waiting: () => look().waiting,
    /** Take a file: it is handed over once, so two readers never process the same arrival. */
    claim(name) {
      if (handed.has(name)) return null;
      handed.add(name);
      return fs.readFileSync(path.join(dir, name));
    },
    /** Watch, and call back with each whole file. Returns a handle with stop(). */
    watch(onFile, { every = 50 } = {}) {
      const tick = () => { for (const file of look().ready) if (!handed.has(file.name)) { handed.add(file.name); onFile({ ...file, bytes: fs.readFileSync(file.path) }); } };
      const timer = setInterval(tick, every);
      timer.unref?.();
      try { watcher = fs.watch(dir, () => tick()); } catch { /* polling alone is enough */ }
      return { stop() { clearInterval(timer); if (watcher) watcher.close(); } };
    },
    close() { if (watcher) watcher.close(); },
  };
}

/** Write a file so that no reader can ever see it half-written: write beside it, then rename. */
export function writeWhenWhole(dir, name, bytes, { partialSuffix = '.partial' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const temporary = path.join(dir, name + partialSuffix);
  const final = path.join(dir, name);
  const handle = fs.openSync(temporary, 'w');
  try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  fs.renameSync(temporary, final);
  return final;
}

// ── 4. A database that changes under you ──────────────────────────────────────

/**
 * Change data capture on a SQLite file: an outbox written by triggers.
 *
 * The outbox is written inside the same transaction as the change, so a change is in the feed if and
 * only if it happened — there is no window in which the row moved and the feed did not. Order comes
 * from one autoincrementing sequence across every table, and a delete leaves a tombstone, because a
 * consumer that is never told about a deletion keeps the row forever.
 */
export function createCdc(file, { tables = [], key = 'id' } = {}) {
  // node:sqlite ships with node, so this stays dependency-free
  const { DatabaseSync } = process.getBuiltinModule ? process.getBuiltinModule('node:sqlite') : require('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`CREATE TABLE IF NOT EXISTS _cdc_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    tbl TEXT NOT NULL, op TEXT NOT NULL, pk TEXT NOT NULL,
    payload TEXT, at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);

  const install = (table) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    const json = (prefix) => columns.map((c) => `'${c}', ${prefix}.${c}`).join(', ');
    db.exec(`DROP TRIGGER IF EXISTS _cdc_${table}_insert`);
    db.exec(`DROP TRIGGER IF EXISTS _cdc_${table}_update`);
    db.exec(`DROP TRIGGER IF EXISTS _cdc_${table}_delete`);
    db.exec(`CREATE TRIGGER _cdc_${table}_insert AFTER INSERT ON ${table} BEGIN
      INSERT INTO _cdc_outbox (tbl, op, pk, payload) VALUES ('${table}', 'insert', CAST(NEW.${key} AS TEXT), json_object(${json('NEW')}));
    END`);
    db.exec(`CREATE TRIGGER _cdc_${table}_update AFTER UPDATE ON ${table} BEGIN
      INSERT INTO _cdc_outbox (tbl, op, pk, payload) VALUES ('${table}', 'update', CAST(NEW.${key} AS TEXT), json_object(${json('NEW')}));
    END`);
    db.exec(`CREATE TRIGGER _cdc_${table}_delete AFTER DELETE ON ${table} BEGIN
      INSERT INTO _cdc_outbox (tbl, op, pk, payload) VALUES ('${table}', 'delete', CAST(OLD.${key} AS TEXT), NULL);
    END`);
  };
  for (const table of tables) install(table);

  return {
    db,
    install,
    exec: (sql) => db.exec(sql),
    run: (sql, ...params) => db.prepare(sql).run(...params),
    all: (sql, ...params) => db.prepare(sql).all(...params).map((r) => ({ ...r })),

    /** Changes after `from`, in the order they happened. A delete comes through as a tombstone. */
    consume({ from = 0, limit = 1000 } = {}) {
      const rows = db.prepare('SELECT seq, tbl, op, pk, payload, at FROM _cdc_outbox WHERE seq > ? ORDER BY seq LIMIT ?').all(from, limit);
      const changes = rows.map((r) => ({ seq: r.seq, table: r.tbl, op: r.op, key: r.pk, tombstone: r.op === 'delete', row: r.payload ? JSON.parse(r.payload) : null, at: r.at }));
      return { changes, cursor: changes.length ? changes[changes.length - 1].seq : from, more: changes.length === limit };
    },

    /**
     * Apply changes to a plain Map, in order. Applying the same changes twice leaves the same map,
     * which is what lets a consumer restart from a cursor it is not sure about.
     */
    apply(changes, into = new Map()) {
      for (const change of changes) {
        const id = `${change.table}:${change.key}`;
        if (change.tombstone) into.delete(id);
        else into.set(id, change.row);
      }
      return into;
    },

    /** How far behind a cursor is, and what the feed holds. */
    lag(cursor = 0) {
      const last = db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM _cdc_outbox').get().n;
      const behind = db.prepare('SELECT COUNT(*) AS n FROM _cdc_outbox WHERE seq > ?').get(cursor).n;
      return { cursor, head: last, behind };
    },

    /** Drop what every consumer has already taken. */
    trim(before) { return db.prepare('DELETE FROM _cdc_outbox WHERE seq <= ?').run(before).changes; },
    close() { db.close(); },
  };
}
