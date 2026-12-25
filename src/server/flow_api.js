/**
 * src/server/flow_api.js — the canvas talks to the flow engine through these routes.
 *
 *   GET  /api/v4/flow/catalog    every block, as the palette and the settings panel show it
 *   GET  /api/v4/flow/examples   the example flows that ship with the project
 *   POST /api/v4/flow/validate   the problems the canvas marks, without running anything
 *   POST /api/v4/flow/run        runs a flow and streams one JSON line per event
 *   POST /api/v4/flow/stop       ends the run that is going on
 *   POST /api/v4/flow/convert    turns a flow saved by the old canvas into a new one
 *   POST /api/v4/flow/peek       asks the last run for more rows of one result
 *
 * Runs happen in src/flow/worker.js, one at a time. "Stop" ends that thread, because a block may be
 * inside a call that cannot be interrupted; the next run starts a fresh one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, '..', 'flow', 'worker.js');

export function createFlowApi({ ROOT, WORKSPACE, python }) {
  const EXAMPLES = path.join(ROOT, 'examples', 'flows');
  let worker = null, ready = null, waiting = new Map(), seq = 0, running = null, describe = null;

  function start() {
    if (worker) return ready;
    const w = new Worker(WORKER, { workerData: { workspace: WORKSPACE, samples: path.join(ROOT, 'public', 'sample-data'), python: python || null } });
    worker = w;
    ready = new Promise((ok, no) => {
      const first = (m) => { if (m.kind === 'ready') { w.off('message', first); ok(m); } };
      w.on('message', first);
      w.once('error', no);
    });
    w.on('message', (m) => { const h = waiting.get(m.id); if (!h) return; if (m.kind !== 'event') waiting.delete(m.id); h(m); });
    w.on('error', (e) => { for (const h of waiting.values()) h({ kind: 'failed', error: `The flow thread stopped: ${e.message}` }); waiting.clear(); worker = null; ready = null; running = null; });
    w.on('exit', () => { for (const h of waiting.values()) h({ kind: 'failed', error: 'The flow was stopped' }); waiting.clear(); if (worker === w) { worker = null; ready = null; running = null; } });
    w.unref();
    return ready;
  }

  /** One request, one answer. */
  async function ask(msg, onEvent) {
    await start();
    const id = `r${++seq}`;
    return new Promise((done) => {
      waiting.set(id, (m) => { if (m.kind === 'event') onEvent?.(m.event); else done(m); });
      worker.postMessage({ ...msg, id });
    });
  }

  async function catalogue() {
    if (describe) return describe;
    const { catalog, describe: one } = await import('../flow/catalog.js');
    const { GROUPS } = await import('../flow/catalog.js');
    const blocks = await catalog();
    describe = { groups: GROUPS, missing: blocks.missing || null, blocks: [...blocks.values()].map(one) };
    return describe;
  }

  const examples = () => {
    if (!fs.existsSync(EXAMPLES)) return [];
    return fs.readdirSync(EXAMPLES).filter((f) => f.endsWith('.flow')).map((f) => {
      try { const j = JSON.parse(fs.readFileSync(path.join(EXAMPLES, f), 'utf8')); return { file: f, name: j.name || f.replace(/\.flow$/, ''), about: j.about || '', blocks: (j.nodes || []).length, needs: j.needs || '' }; } catch { return null; }
    }).filter(Boolean);
  };

  /** Handles one request; returns false when the path is not ours. */
  async function handle(ctx) {
    const { method, path: url } = ctx;
    if (!url.startsWith('/api/v4/flow')) return false;
    const tail = url.slice('/api/v4/flow'.length) || '/';
    if (method === 'GET' && tail === '/catalog') { ctx.send(200, await catalogue()); return true; }
    if (method === 'GET' && tail === '/examples') { ctx.send(200, { examples: examples() }); return true; }
    if (method === 'GET' && tail === '/problems') {
      const { getProblemBank, PROBLEM_DOMAINS } = await import('../flow/problems500.js');
      const u = new URL(ctx.url, 'http://localhost');
      const dom = u.searchParams.get('domain') || '';
      const q = (u.searchParams.get('q') || '').trim().toLowerCase();
      const offset = Math.max(0, Number(u.searchParams.get('offset') || 0));
      const limit = Math.min(200, Math.max(1, Number(u.searchParams.get('limit') || 50)));
      const all = getProblemBank().filter((p) => (!dom || dom === 'All' || p.domain === dom)
        && (!q || `${p.id} ${p.title} ${p.domain} ${p.statement} ${p.tags.join(' ')}`.toLowerCase().includes(q)));
      const items = all.slice(offset, offset + limit).map(({ id, domain, title, statement, difficulty, compileTarget, tags, flow }) => ({
        id, domain, title, statement, difficulty, compileTarget, tags, blocks: flow.nodes.length,
      }));
      ctx.send(200, { total: all.length, bankSize: getProblemBank().length, domains: PROBLEM_DOMAINS, items });
      return true;
    }
    if (method === 'GET' && tail.startsWith('/problem/')) {
      const { getProblemById } = await import('../flow/problems500.js');
      const id = decodeURIComponent(tail.slice('/problem/'.length).replace(/\/$/, ''));
      const p = getProblemById(id);
      if (!p) { ctx.send(404, { error: 'No such problem' }); return true; }
      const { rust, cargoToml } = p.compileRust();
      ctx.send(200, {
        problem: { id: p.id, domain: p.domain, title: p.title, statement: p.statement, difficulty: p.difficulty, compileTarget: p.compileTarget, tags: p.tags },
        flow: p.flow,
        bpmn: p.toBpmn(),
        rust,
        cargoToml,
      });
      return true;
    }
    if (method === 'POST' && tail.startsWith('/problem/') && tail.endsWith('/compile')) {
      const { getProblemById } = await import('../flow/problems500.js');
      const id = decodeURIComponent(tail.slice('/problem/'.length, -'/compile'.length));
      const p = getProblemById(id);
      if (!p) { ctx.send(404, { error: 'No such problem' }); return true; }
      const val = await ask({ kind: 'validate', flow: p.flow });
      const { rust, cargoToml } = p.compileRust();
      ctx.send(200, { ok: val.kind !== 'failed' && (!val.problems || !val.problems.length), problems: val.problems || [], rust, cargoToml });
      return true;
    }
    if (method === 'GET' && tail.startsWith('/example/')) {
      const name = path.basename(tail.slice('/example/'.length));
      const file = path.join(EXAMPLES, name.endsWith('.flow') ? name : `${name}.flow`);
      if (!file.startsWith(EXAMPLES) || !fs.existsSync(file)) { ctx.send(404, { error: 'No such example' }); return true; }
      ctx.send(200, { flow: JSON.parse(fs.readFileSync(file, 'utf8')) }); return true;
    }
    if (method === 'POST' && tail === '/validate') { const b = await ctx.readJson(); const r = await ask({ kind: 'validate', flow: b.flow || {} }); ctx.send(r.kind === 'failed' ? 400 : 200, r.kind === 'failed' ? { error: r.error } : { problems: r.problems }); return true; }
    if (method === 'POST' && tail === '/convert') { const b = await ctx.readJson(); const r = await ask({ kind: 'convert', old: b.flow, name: b.name || 'flow' }); ctx.send(r.kind === 'failed' ? 400 : 200, r.kind === 'failed' ? { error: r.error } : { flow: r.flow, notes: r.notes }); return true; }
    if (method === 'POST' && tail === '/forget') { await ask({ kind: 'forget' }); ctx.send(200, { ok: true }); return true; }
    if (method === 'POST' && tail === '/peek') { const b = await ctx.readJson(); const r = await ask({ kind: 'peek', node: b.node, port: b.port || 'out', rows: Math.min(2000, Number(b.rows) || 200) }); ctx.send(r.kind === 'failed' ? 400 : 200, r.kind === 'failed' ? { error: r.error } : { value: r.value }); return true; }
    if (method === 'POST' && tail === '/stop') {
      if (!worker || !running) { ctx.send(200, { stopped: false }); return true; }
      const w = worker; worker = null; ready = null; running = null;
      await w.terminate();
      ctx.send(200, { stopped: true }); return true;
    }
    if (method === 'POST' && tail === '/run') {
      const b = await ctx.readJson();
      if (running) { ctx.send(409, { error: 'A flow is already running. Stop it first.' }); return true; }
      const line = ctx.stream();
      running = Date.now();
      line.write({ event: 'start', at: running });
      const r = await ask({ kind: 'run', flow: b.flow || {}, until: b.until, preview: !!b.preview, vars: b.vars || {}, rows: Math.min(500, Number(b.rows) || 50) }, (e) => line.write(e));
      running = null;
      line.write(r.kind === 'failed' ? { event: 'failed', error: r.error } : { event: 'end', status: r.status, problems: r.problems, nodes: r.nodes, ms: r.ms, stopped: r.stopped, sizes: r.sizes });
      line.close();
      return true;
    }
    return false;
  }

  return { handle, stop: async () => { const w = worker; worker = null; ready = null; if (w) await w.terminate(); }, examples, catalogue };
}
