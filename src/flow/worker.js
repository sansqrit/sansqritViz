/**
 * src/flow/worker.js — runs flows in a thread of their own.
 *
 * The canvas asks for one run at a time. Blocks may call the engine, SQLite or Python, and some of
 * those calls cannot be interrupted, so "stop" ends the whole thread; the server then starts a new
 * one. Results stay in this thread: only previews cross back, so a million-row table is never copied.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { catalog, withFlows } from './catalog.js';
import { createServices } from './services.js';
import { check, run, sizeOf, preview } from './engine.js';
import { convert, isOldFlow } from './legacy.js';
import { FlowError } from './table.js';

const blocks = await catalog();
const services = withFlows(createServices({ workspace: workerData.workspace, samples: workerData.samples, python: workerData.python }), blocks);
const cache = new Map();
let current = null;

const post = (m) => parentPort.postMessage(m);
post({ kind: 'ready', blocks: blocks.size, missing: blocks.missing || null });

parentPort.on('message', async (m) => {
  const reply = (obj) => post({ ...obj, id: m.id });
  try {
    if (m.kind === 'validate') return reply({ kind: 'done', problems: check(m.flow, blocks) });
    if (m.kind === 'convert') { if (!isOldFlow(m.old)) throw new FlowError('That file is already a new flow'); return reply({ kind: 'done', ...convert(m.old, blocks, m.name) }); }
    if (m.kind === 'forget') { cache.clear(); return reply({ kind: 'done', cleared: true }); }
    if (m.kind === 'peek') { const v = current?.results?.get(m.node)?.[m.port]; return reply({ kind: 'done', value: v === undefined ? null : preview(v, m.rows || 200) }); }
    if (m.kind !== 'run') throw new FlowError(`Unknown request "${m.kind}"`);
    const stop = new AbortController();
    current = { id: m.id, stop, results: null };
    const r = await run(m.flow, {
      catalog: blocks, cache, services, signal: stop.signal, until: m.until || undefined, preview: !!m.preview,
      vars: m.vars || {}, rows: m.rows || 50, emit: (e) => reply({ kind: 'event', event: e }),
    });
    current.results = r.results;
    reply({ kind: 'done', status: r.status, problems: r.problems || [], nodes: r.nodes, ms: r.ms, stopped: r.stoppedBy || null, sizes: Object.fromEntries([...r.results].map(([id, ports]) => [id, Object.fromEntries(Object.entries(ports).map(([k, v]) => [k, sizeOf(v)]))])) });
  } catch (e) { reply({ kind: 'failed', error: e.message || String(e) }); }
});
