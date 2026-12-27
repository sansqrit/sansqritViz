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
    return fs.readdirSync(EXAMPLES).filter((f) => /\.(sq|flow)$/i.test(f)).map((f) => {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(EXAMPLES, f), 'utf8'));
        if (!Array.isArray(j.nodes)) return null;
        return { file: f, name: j.name || f.replace(/\.(sq|flow)$/i, ''), about: j.about || '', blocks: (j.nodes || []).length, needs: j.needs || '' };
      } catch { return null; }
    }).filter(Boolean);
  };
  const resolveExampleFile = (rawName) => {
    const name = path.basename(rawName);
    const candidates = /\.(sq|flow)$/i.test(name) ? [name] : [`${name}.sq`, `${name}.flow`];
    for (const c of candidates) {
      const file = path.join(EXAMPLES, c);
      if (file.startsWith(EXAMPLES) && fs.existsSync(file)) return { name: c, file };
    }
    return null;
  };

  /** Handles one request; returns false when the path is not ours. */
  async function handle(ctx) {
    const { method, path: url } = ctx;
    if (!url.startsWith('/api/v4/flow')) return false;
    const tail = url.slice('/api/v4/flow'.length) || '/';
    if (method === 'GET' && tail === '/catalog') { ctx.send(200, await catalogue()); return true; }
    if (method === 'GET' && tail === '/examples') {
      const { getQuantumExamples, QUANTUM_GROUP_META } = await import('../flow/quantum_examples_500.js');
      const qGet = (k) => String((ctx.query?.get ? ctx.query.get(k) : ctx.query?.[k]) || '');
      const groupFilter = qGet('group');
      const categoryFilter = qGet('category');
      const q = qGet('q').trim().toLowerCase();
      const offset = Math.max(0, Number(qGet('offset') || 0));
      const rawLimit = qGet('limit');
      const limit = rawLimit ? Math.min(1200, Math.max(1, Number(rawLimit))) : 1200;

      const flagship = examples().map((e) => ({
        ...e,
        id: e.file.replace(/\.(sq|flow)$/i, ''),
        category: 'Flagship Guides',
        group: 'Flagship Guides',
        groupSlug: 'flagship',
        answer: `Open this ${e.blocks}-block starter flow and press Run to inspect live intermediate tables, charts, and truth-labeled quantum/classical results.`,
        kind: 'flagship',
      }));
      const quantum = getQuantumExamples().map(({ id, file, name, about, answer, blocks, category, group, groupSlug, arch, target, noise, format, algo, kind }) => ({
        id, file, name, about, answer, blocks, category, group, groupSlug, arch, target, noise, format, algo, kind,
      }));
      const merged = [...flagship, ...quantum];
      const filtered = merged.filter((e) => (!categoryFilter || categoryFilter === 'All' || e.category === categoryFilter)
        && (!groupFilter || groupFilter === 'All' || e.group === groupFilter || e.groupSlug === groupFilter)
        && (!q || `${e.id || ''} ${e.name} ${e.category || ''} ${e.group} ${e.about} ${e.answer || ''} ${e.algo || ''} ${e.target || ''} ${e.noise || ''} ${e.format || ''}`.toLowerCase().includes(q)));
      const groups = [
        { group: 'Flagship Guides', slug: 'flagship', category: 'Flagship Guides', arch: 'mixed', summary: 'Curated starter flows covering data wrangling, forecasting, ML, routing, error correction, and hardware fallback.', count: flagship.length },
        ...QUANTUM_GROUP_META,
      ];
      const catCounts = new Map();
      for (const e of merged) catCounts.set(e.category || 'Core Industry & Science', (catCounts.get(e.category || 'Core Industry & Science') || 0) + 1);
      const categories = [
        'Biology & Life Sciences',
        'Astronomy & Astrophysics',
        '2026 Worldwide Frontiers',
        'Core Industry & Science',
        'Flagship Guides',
      ].filter((c) => catCounts.has(c)).map((c) => ({ category: c, count: catCounts.get(c) }));
      ctx.send(200, {
        total: filtered.length,
        bankSize: merged.length,
        flagshipCount: flagship.length,
        quantumCount: quantum.length,
        categories,
        groups,
        examples: filtered.slice(offset, offset + limit),
      });
      return true;
    }
    if (method === 'POST' && tail.startsWith('/example/') && tail.endsWith('/compile')) {
      const { getQuantumExampleById } = await import('../flow/quantum_examples_500.js');
      const raw = decodeURIComponent(tail.slice('/example/'.length, -'/compile'.length));
      if (/^quantum:/i.test(raw)) {
        const ex = getQuantumExampleById(raw);
        if (!ex) { ctx.send(404, { error: 'No such quantum example' }); return true; }
        const val = await ask({ kind: 'validate', flow: ex.flow });
        const { rust, cargoToml } = ex.compileRust();
        ctx.send(200, { ok: val.kind !== 'failed' && (!val.problems || !val.problems.length), problems: val.problems || [], rust, cargoToml, target: ex.target, format: ex.format, blocks: ex.blocks });
        return true;
      }
      const found = resolveExampleFile(raw);
      if (!found) { ctx.send(404, { error: 'No such example' }); return true; }
      const flow = JSON.parse(fs.readFileSync(found.file, 'utf8'));
      const val = await ask({ kind: 'validate', flow });
      const rust = `//! Flagship flow: ${flow.name || found.name}\n//! Blocks: ${(flow.nodes || []).length}\nfn main() { println!("Validated ${(flow.nodes || []).length} blocks for ${String(flow.name || found.name).replace(/"/g, '\\"')}"); }\n`;
      ctx.send(200, { ok: val.kind !== 'failed' && (!val.problems || !val.problems.length), problems: val.problems || [], rust, cargoToml: `[package]\nname = "flagship_flow"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\n`, blocks: (flow.nodes || []).length });
      return true;
    }
    if (method === 'GET' && tail.startsWith('/example/')) {
      const { getQuantumExampleById } = await import('../flow/quantum_examples_500.js');
      const raw = decodeURIComponent(tail.slice('/example/'.length));
      if (/^quantum:/i.test(raw)) {
        const ex = getQuantumExampleById(raw);
        if (!ex) { ctx.send(404, { error: 'No such quantum example' }); return true; }
        const { rust, cargoToml } = ex.compileRust();
        ctx.send(200, {
          flow: ex.flow,
          meta: { id: ex.id, category: ex.category, group: ex.group, answer: ex.answer, target: ex.target, noise: ex.noise, format: ex.format, algo: ex.algo, blocks: ex.blocks },
          rust,
          cargoToml,
        });
        return true;
      }
      const found = resolveExampleFile(raw);
      if (!found) { ctx.send(404, { error: 'No such example' }); return true; }
      ctx.send(200, { flow: JSON.parse(fs.readFileSync(found.file, 'utf8')) }); return true;
    }
    if (method === 'GET' && tail === '/problems') {
      const { getQuantumExamples, QUANTUM_GROUP_META } = await import('../flow/quantum_examples_500.js');
      const qGet = (k) => String((ctx.query?.get ? ctx.query.get(k) : ctx.query?.[k]) || '');
      const dom = qGet('domain') || qGet('group');
      const q = qGet('q').trim().toLowerCase();
      const offset = Math.max(0, Number(qGet('offset') || 0));
      const limit = Math.min(1200, Math.max(1, Number(qGet('limit') || 50)));
      const all = getQuantumExamples().filter((p) => (!dom || dom === 'All' || p.group === dom || p.groupSlug === dom || p.category === dom)
        && (!q || `${p.id} ${p.title} ${p.category} ${p.group} ${p.statement} ${p.answer || ''} ${p.algo} ${p.target} ${p.format}`.toLowerCase().includes(q)));
      const items = all.slice(offset, offset + limit).map(({ id, file, category, group, title, statement, answer, blocks, target, noise, format, algo }) => ({
        id, file, category, domain: group, title, statement, answer, blocks, target, noise, format, algo,
      }));
      ctx.send(200, { total: all.length, bankSize: getQuantumExamples().length, domains: QUANTUM_GROUP_META.map((g) => g.group), items });
      return true;
    }
    if (method === 'POST' && tail.startsWith('/problem/') && tail.endsWith('/compile')) {
      const { getQuantumExampleById } = await import('../flow/quantum_examples_500.js');
      const id = decodeURIComponent(tail.slice('/problem/'.length, -'/compile'.length));
      let ex = getQuantumExampleById(id);
      if (!ex && /^P\d+$/i.test(id)) { const { getProblemById } = await import('../flow/problems500.js'); ex = getProblemById(id); }
      if (!ex) { ctx.send(404, { error: 'No such problem' }); return true; }
      const val = await ask({ kind: 'validate', flow: ex.flow });
      const { rust, cargoToml } = ex.compileRust();
      ctx.send(200, { ok: val.kind !== 'failed' && (!val.problems || !val.problems.length), problems: val.problems || [], rust, cargoToml });
      return true;
    }
    if (method === 'GET' && tail.startsWith('/problem/')) {
      const { getQuantumExampleById } = await import('../flow/quantum_examples_500.js');
      const id = decodeURIComponent(tail.slice('/problem/'.length).replace(/\/$/, ''));
      let ex = getQuantumExampleById(id);
      if (!ex && /^P\d+$/i.test(id)) { const { getProblemById } = await import('../flow/problems500.js'); ex = getProblemById(id); }
      if (!ex) { ctx.send(404, { error: 'No such problem' }); return true; }
      const { rust, cargoToml } = ex.compileRust();
      ctx.send(200, { problem: { id: ex.id, category: ex.category, domain: ex.group || ex.domain, title: ex.title, statement: ex.statement, answer: ex.answer || '', blocks: ex.blocks || ex.flow.nodes.length }, flow: ex.flow, rust, cargoToml });
      return true;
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
