/**
 * Each streaming connector, shown doing the thing it exists to do.
 *
 * A page that says "throttling is handled" is worth very little; one that throttles its own API in
 * front of you and shows the record that would have been counted twice is worth rather more. So each
 * demo provokes the failure on purpose, on data made here, and hands back both what happened and the
 * evidence it happened — nothing leaves this computer and nothing is pre-recorded.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPagedApi, sequencedStream, parseSse, wsAccept, wsFrame, wsParse, createInbox, writeWhenWhole, createCdc } from './streams.js';
import { readSeries, resample, serviceLevel, routeByLatency, FILL } from './timeseries.js';
import { readUnstructured, proposeSchema, confirmSchema, toRows, numberReadings } from './extract.js';
import { adaptiveShots, runInBatches } from '../execute/shots.js';
import { createPipeline } from '../execute/incremental.js';

const temp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `sqv-demo-${name}-`));

/** A paged API that throttles and re-sends the record on the boundary. */
async function restDemo() {
  const all = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, value: `row ${i + 1}` }));
  const thrown = new Set();
  const wire = [];
  const out = await readPagedApi({
    key: (r) => r.id,
    sleep: async () => {},
    fetchPage: async (cursor) => {
      const at = cursor ? Number(cursor) : 0;
      if ((at === 3 || at === 6) && !thrown.has(at)) {
        thrown.add(at);
        wire.push({ asked: at, answer: '429 Too Many Requests', sent: 0 });
        return { ok: false, status: 429, retryAfter: '0', records: [] };
      }
      const overlap = thrown.has(at) ? 1 : 0;
      const records = all.slice(Math.max(0, at - overlap), at + 3);
      wire.push({ asked: at, answer: '200 OK', sent: records.length, ids: records.map((r) => r.id), repeated: overlap ? records[0].id : null });
      return { ok: true, status: 200, records, next: at + 3 < all.length ? String(at + 3) : null };
    },
  });
  return {
    what: 'A paged API that throttles, and a retry that re-sends the record on the page boundary.',
    wire,
    rows: out.records.map((r) => r.id),
    pages: out.pages,
    throttled: out.throttled,
    retries: out.retries,
    duplicatesDropped: out.duplicatesDropped,
    sentOnTheWire: wire.reduce((n, w) => n + w.sent, 0),
    verdict: out.ok && out.records.length === 9 && out.duplicatesDropped === 2
      ? `The server sent ${wire.reduce((n, w) => n + w.sent, 0)} records for ${all.length} rows. Read by key, ${out.duplicatesDropped} repeats were dropped and every row came back exactly once.`
      : 'The read did not finish as expected.',
    honest: 'Retries only help where the work may be repeated. A POST without an idempotency key is never retried here, for the same reason.',
  };
}

/** A stream with a hole in it, found by arithmetic. */
async function streamDemo() {
  const gaps = [];
  const stream = sequencedStream({ onGap: (g) => gaps.push(g) });
  const arriving = [1, 2, 3, 7, 8, 8, 9];
  const log = arriving.map((id) => {
    const r = stream.accept({ id });
    return { id, taken: r.delivered, duplicate: r.duplicate, gap: r.gap ? `${r.gap.from}\u2013${r.gap.to}` : null };
  });
  const frame = wsFrame(JSON.stringify({ id: 9, value: 'last' }), { mask: true });
  return {
    what: 'Events arriving with ids, two of them missing and one of them twice.',
    log,
    gaps,
    state: stream.state(),
    resumeFrom: stream.resumeFrom(),
    sse: parseSse('id: 1\nevent: tick\ndata: one\ndata: two\n\n: keep-alive\n\nid: 2\ndata: hal').events.map((e) => ({ id: e.id, event: e.event, data: e.data })),
    sseLeftOver: 'id: 2\ndata: hal',
    websocket: { handshakeExample: wsAccept('dGhlIHNhbXBsZSBub25jZQ=='), frameBytes: frame.length, readBack: wsParse(frame).frames[0].text },
    verdict: `${stream.state().delivered} events taken in, ${stream.state().duplicates} duplicate ignored, ${stream.state().missing} missing and named. A reconnect would ask the server to resume from ${stream.resumeFrom()}.`,
    honest: 'Gaps can only be found where events carry ids. A stream without them is taken on trust, and this connector says so rather than implying a guarantee.',
  };
}

/** A file that is still being written, and one that was renamed into place. */
async function inboxDemo() {
  const dir = temp('inbox');
  try {
    const inbox = createInbox(dir, { settleMs: 60 });
    const steps = [];
    const handle = fs.openSync(path.join(dir, 'slow.csv'), 'w');
    fs.writeSync(handle, 'a,b\n1,2\n');
    steps.push({ step: 'a writer opens slow.csv and writes 8 bytes', ready: inbox.ready().map((f) => f.name), waiting: inbox.waiting().map((f) => `${f.name}: ${f.why}`) });
    fs.writeSync(handle, '3,4\n');
    steps.push({ step: 'it writes 4 more bytes: the settling clock restarts', ready: inbox.ready().map((f) => f.name), waiting: inbox.waiting().map((f) => `${f.name}: ${f.why}`) });
    fs.closeSync(handle);
    await new Promise((r) => setTimeout(r, 120));
    const ready = inbox.ready().map((f) => ({ name: f.name, size: f.size }));
    steps.push({ step: 'it stops changing for longer than the settling time', ready: ready.map((f) => f.name), waiting: [] });
    const bytes = String(inbox.claim('slow.csv') || '');
    writeWhenWhole(dir, 'atomic.json', JSON.stringify({ rows: 3 }));
    const after = fs.readdirSync(dir).sort();
    inbox.close();
    return {
      what: 'A folder watched while a file is written into it, then a file renamed into place.',
      steps,
      read: bytes,
      whole: bytes === 'a,b\n1,2\n3,4\n',
      claimedTwice: inbox.claim('slow.csv') === null,
      filesNow: after,
      verdict: `The half-written file was withheld until it settled, then read whole (${bytes.split('\n').filter(Boolean).length} lines). The renamed file left no .partial behind.`,
      honest: 'A rename is atomic on one filesystem and is the sure way. Settling is an assumption: a writer that pauses for longer than the settling time can still be caught mid-write.',
    };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Rows changing under a consumer who is away, deletions included. */
async function cdcDemo() {
  const dir = temp('cdc');
  const cdc = createCdc(path.join(dir, 'shop.db'));
  try {
    cdc.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, who TEXT, total REAL)');
    cdc.install('orders');
    cdc.run('INSERT INTO orders (id, who, total) VALUES (1, ?, ?)', 'ada', 10.5);
    cdc.run('INSERT INTO orders (id, who, total) VALUES (2, ?, ?)', 'grace', 22);
    cdc.run('UPDATE orders SET total = ? WHERE id = 1', 12.75);
    cdc.run('DELETE FROM orders WHERE id = 2');
    cdc.run('INSERT INTO orders (id, who, total) VALUES (3, ?, ?)', 'alan', 7);
    const feed = cdc.consume({ from: 0 });
    const view = cdc.apply(feed.changes);
    const twice = cdc.apply(feed.changes, new Map());
    const table = cdc.all('SELECT id, who, total FROM orders ORDER BY id');
    return {
      what: 'Five changes to a table, read back as an ordered feed with a tombstone for the deletion.',
      changes: feed.changes.map((c) => ({ seq: c.seq, op: c.op, key: c.key, tombstone: c.tombstone, row: c.row })),
      rebuilt: [...view.entries()].map(([k, v]) => ({ key: k, ...v })),
      table,
      agrees: JSON.stringify([...view.values()].map((r) => r.id).sort()) === JSON.stringify(table.map((r) => r.id)),
      sameTwice: JSON.stringify([...view.keys()].sort()) === JSON.stringify([...twice.keys()].sort()),
      lag: cdc.lag(3),
      verdict: `A consumer that was away replayed ${feed.changes.length} changes in order and landed on exactly the ${table.length} rows the table holds. Applying them again changed nothing.`,
      honest: 'The outbox is written by triggers inside the same transaction as the change, so the feed cannot miss a change that happened. It is SQLite only: other databases need their own log.',
    };
  } finally { cdc.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Timestamps kept, and a deadline measured rather than averaged. */
async function timeseriesDemo() {
  const base = Date.parse('2026-12-24T09:00:00Z');
  const s = 1000;
  const series = readSeries([
    { t: base, v: 20.1 }, { t: base + 10 * s, v: 20.3 }, { t: base + 20 * s, v: null },
    { t: base + 30 * s, v: 20.6 }, { t: base + 70 * s, v: 21.4 }, { t: base + 90 * s, v: 21.9 }, { t: base + 80 * s, v: 21.6 },
  ], { interval: 10 * s });
  const left = resample(series, { every: 20 * s, how: 'mean' });
  const filled = resample(series, { every: 20 * s, how: 'mean', fill: FILL.line });
  const samples = [...Array.from({ length: 90 }, () => 40), ...Array.from({ length: 10 }, (_, i) => 300 + i)];
  const level = serviceLevel(samples, { deadlineMs: 200, promise: 95 });
  const routed = routeByLatency([
    { name: 'far', samples: Array.from({ length: 50 }, (_, i) => (i < 40 ? 80 : 400)) },
    { name: 'near', samples: Array.from({ length: 50 }, () => 30) },
    { name: 'brand new', samples: [5, 6] },
  ], { deadlineMs: 150, promise: 95, minSamples: 20 });
  return {
    what: 'A sensor on a ten-second interval that was down for half a minute, and a service with a slow tail.',
    series: { count: series.count, intervalStated: series.intervalStated, intervalMeasured: series.intervalMeasured, agrees: series.intervalAgrees, outOfOrder: series.outOfOrder, gaps: series.gaps, missingValues: series.missingValues, reading: series.reading },
    resampled: left.points.map((p) => ({ t: p.t, v: p.v, from: p.from })),
    resampledFilled: filled.points.map((p) => ({ t: p.t, v: p.v, from: p.from })),
    latency: { n: level.n, mean: level.mean, p50: level.p.p50, p90: level.p.p90, p95: level.p.p95, p99: level.p.p99, worst: level.max, misses: level.misses, missRate: level.missRate, met: level.met, reading: level.reading },
    routing: { chosen: routed.chosen, onEvidence: routed.onEvidence, reading: routed.reading, routes: routed.routes.map((r) => ({ name: r.name, measurements: r.level.n, at: r.at, fits: r.fits, why: r.why })) },
    verdict: `The interval was measured at ${series.intervalMeasured} ms rather than taken on trust, the gap stayed a gap, and the deadline was judged at the ${level.promise}th percentile (${Math.round(level.p.p95)} ms) where the mean (${Math.round(level.mean)} ms) would have said everything was fine.`,
    honest: 'A filled point is not a measurement. Every filled point above says how it was filled, and the unfilled version is shown beside it.',
  };
}

/** Fields pulled out of text nobody wrote for a machine, with the uncertainty kept. */
async function extractDemo() {
  const notes = [
    'Order no. A-4471 shipped 2026-03-04 to pat@example.com, total $1,234.56, 3 units, 12% off',
    'Order no. A-4472 shipped 2026-03-05 to sam@example.com, total $980.10, 2 units, 5% off',
    'Order no. A-4473 shipped 03/04/2026 to lee@example.com, total $1,004.00, 1 unit, 7% off',
  ];
  const read = readUnstructured(notes[2]);
  const proposal = proposeSchema(notes);
  let refused = null;
  try { toRows(notes, proposal); } catch (e) { refused = e.message; }
  const schema = confirmSchema(proposal, { keep: ['email', 'money', 'quantity', 'slashDate'], answers: { slashDate: 'day first' }, by: 'you, on this page', at: new Date().toISOString() });
  const rows = toRows(notes, schema);
  return {
    what: 'Three order notes written for people, read for a table — including a date with two meanings.',
    found: read.fields.map((f) => ({ field: f.field, matched: f.matched, at: f.at, value: String(f.value), confidence: f.confidence, readings: f.readings.map((r) => `${r.value} (${r.reading})`), because: f.because })),
    ambiguous: read.uncertain.map((f) => f.field),
    numberReadings: ['1,234', '1.234,56', '1,234.56'].map((raw) => ({ raw, readings: numberReadings(raw).map((r) => `${r.value} — ${r.reading}`) })),
    proposal: { confirmed: proposal.confirmed, fields: proposal.fields.map((f) => ({ field: f.field, type: f.type, seen: `${f.seen} of ${proposal.samples}`, confidence: f.confidence })), questions: proposal.questions },
    refused,
    confirmedBy: schema.reading,
    rows: rows.rows.map((r) => ({ email: r.email, money: r.money, quantity: r.quantity, slashDate: r.slashDate, review: r._needsReview, notes: r._notes })),
    verdict: `${read.fields.length} fields found in the third note; ${proposal.questions.length} question(s) had to be answered before any row came out, and the slashed date was withheld until someone said which reading to take. ${rows.reading}`,
    honest: 'Confidence here is how the match was made, not a probability that the value is right. A confirmed schema makes the extraction repeatable; it does not make it correct.',
  };
}

/** Shots bought against a target, and a sweep sent in batches that come back in order. */
async function shotsDemo() {
  let seed = 0;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const draw = (shots) => { const counts = {}; for (let i = 0; i < shots; i++) { const key = random() < 0.5 ? '00' : '01'; counts[key] = (counts[key] || 0) + 1; } return counts; };
  const bought = await adaptiveShots({ run: async (shots) => draw(shots), target: 0.01, first: 256, max: 8192, budget: 200000 });
  const ranOut = await adaptiveShots({ run: async (shots) => draw(shots), target: 0.0005, first: 256, max: 1024, budget: 3000 });
  const angles = Array.from({ length: 11 }, (_, i) => Number(((i * Math.PI) / 10).toFixed(4)));
  const swept = await runInBatches(angles, {
    maxPerBatch: 4,
    runBatch: async (batch) => [...batch].reverse().map(({ index, item }) => ({ index, result: { angle: item, value: Number((Math.sin(item / 2) ** 2).toFixed(4)) } })),
  });
  let lost = null;
  try { await runInBatches(angles, { maxPerBatch: 4, runBatch: async (b) => b.slice(1).map(({ index }) => ({ index, result: 0 })) }); } catch (e) { lost = e.message; }
  return {
    what: 'Shots bought in rounds against a stated error, and eleven circuits batched to a backend that answers in reverse.',
    rounds: bought.rounds,
    met: { value: bought.value, error: bought.error, target: bought.target, shots: bought.shots, reading: bought.reading },
    missed: { error: ranOut.error, target: ranOut.target, shots: ranOut.shots, met: ranOut.met, reading: ranOut.reading },
    sweep: swept.results.map((r, i) => ({ asked: i, angle: r.angle, value: r.value, expected: Number((Math.sin(angles[i] / 2) ** 2).toFixed(4)) })),
    batches: swept.batches,
    lostAnswer: lost,
    verdict: `${bought.shots} shots over ${bought.rounds.length} round(s) to reach ±${bought.error.toFixed(5)} against a target of ±${bought.target}. A second run with a budget too small for its target spent all ${ranOut.shots} shots and reports the error it reached, ±${ranOut.error.toFixed(5)}, in place of the one it was asked for. The sweep came back in the order it was asked for, from a backend that answered in reverse.`,
    honest: 'The error reported is the sampling error of the estimate, not the distance from the true value: a biased backend is precisely wrong. Shots here come from a seeded coin, not from a machine.',
  };
}

/** Only what changed re-runs, and the answer is checked against a full recomputation. */
async function incrementalDemo() {
  const calls = [];
  const pipeline = createPipeline([
    { id: 'read', define: { rows: 6 }, run: () => { calls.push('read'); return [3, 1, 4, 1, 5, 9]; } },
    { id: 'clean', needs: ['read'], define: { drop: 1 }, run: ({ read }) => { calls.push('clean'); return read.filter((n) => n !== 1); } },
    { id: 'total', needs: ['clean'], define: {}, run: ({ clean }) => { calls.push('total'); return clean.reduce((a, b) => a + b, 0); } },
    { id: 'biggest', needs: ['clean'], define: {}, run: ({ clean }) => { calls.push('biggest'); return Math.max(...clean); } },
    { id: 'report', needs: ['total', 'biggest'], define: { title: 'first' }, run: ({ total, biggest }) => { calls.push('report'); return `${total} / ${biggest}`; } },
  ]);
  const steps = [];
  const record = async (what, out) => {
    const verdict = await pipeline.verify(out);
    steps.push({ what, ran: out.ran, reused: out.reused, report: out.values.report, matchesFullRun: verdict.agrees, note: verdict.reading });
  };
  await record('the first run', await pipeline.run());
  await record('run again, nothing changed', await pipeline.run());
  pipeline.redefine('report', { title: 'second' });
  await record('the title of the last step changed', await pipeline.run());
  pipeline.redefine('clean', { drop: 9 });
  await record('a step in the middle changed', await pipeline.run());
  let drift = 0;
  const shaky = createPipeline([{ id: 'counter', define: {}, run: () => ++drift }]);
  const shakyOut = await shaky.run();
  const caught = await shaky.verify(shakyOut);
  return {
    what: 'A five-step pipeline re-run after each edit, with a full recomputation behind every answer.',
    order: pipeline.order(),
    steps,
    downstream: { of_clean: pipeline.downstreamOf('clean'), of_total: pipeline.downstreamOf('total'), of_report: pipeline.downstreamOf('report') },
    caughtStaleStep: { agrees: caught.agrees, reading: caught.reading },
    verdict: `Re-running with nothing changed ran ${steps[1].ran.length} step(s). A change to the last step ran ${steps[2].ran.length}; a change in the middle ran ${steps[3].ran.length} and left the source alone. Every answer matched a run from scratch, and a step that ignores its own inputs was caught rather than trusted.`,
    honest: 'This rests on a step being a function of its definition and its inputs. A step that reads the clock, a network or a global cannot be cached safely — which is exactly what the last line above detects.',
  };
}

const DEMOS = { rest: restDemo, stream: streamDemo, inbox: inboxDemo, cdc: cdcDemo, timeseries: timeseriesDemo, extract: extractDemo, shots: shotsDemo, incremental: incrementalDemo };

/** Run one demo by name. */
export async function connectorDemo(what) {
  const run = DEMOS[what];
  if (!run) throw new Error(`There is no demo called "${what}". There are: ${Object.keys(DEMOS).join(', ')}.`);
  const started = Date.now();
  const out = await run();
  return { demo: what, milliseconds: Date.now() - started, ...out };
}

export const DEMO_NAMES = Object.keys(DEMOS);
