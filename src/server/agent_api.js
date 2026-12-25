/**
 * src/server/agent_api.js — the assistant panel and its settings talk to these.
 *
 *   GET  /api/v4/agent/providers   which providers exist and which are set up (never a key)
 *   POST /api/v4/agent/providers   save or remove one
 *   POST /api/v4/agent/models      ask a provider which models the key may use
 *   POST /api/v4/agent/run         one request; streams one JSON line per step
 */
import path from 'node:path';
import { createKeys } from '../agent/keys.js';
import { listModels } from '../agent/providers.js';
import { runAgent } from '../agent/agent.js';
import { tryInWorker } from '../agent/tools.js';

export function createAgentApi({ ROOT, WORKSPACE, DATA, python, fetch, env }) {
  const keys = createKeys({ file: path.join(DATA, 'ai_keys.json'), env });
  let running = 0;
  const fail = (ctx, e) => ctx.send(e.kind === 'config' || e.kind === 'credentials' ? 400 : 502, { error: e.message, kind: e.kind });

  /** Returns false when the path is not ours. */
  async function handle(ctx) {
    const { method, path: url } = ctx;
    if (!url.startsWith('/api/v4/agent/')) return false;
    const tail = url.slice('/api/v4/agent'.length);
    try {
      if (method === 'GET' && tail === '/providers') { ctx.send(200, keys.describe()); return true; }
      if (method === 'POST' && tail === '/providers') {
        const b = await ctx.readJson();
        ctx.send(200, b.remove ? keys.remove(String(b.id)) : keys.save(String(b.id), b));
        return true;
      }
      if (method === 'POST' && tail === '/models') {
        const b = await ctx.readJson(), c = keys.resolve(String(b.id));
        ctx.send(200, { models: await listModels({ provider: c.provider, key: c.key, base: c.base, fetch }) });
        return true;
      }
      if (method === 'POST' && tail === '/run') {
        const b = await ctx.readJson(), connection = keys.resolve(b.provider ? String(b.provider) : undefined);
        if (running >= 2) { ctx.send(429, { error: 'Two requests are already running. Stop one first.' }); return true; }
        const { catalog } = await import('../flow/catalog.js');
        const blocks = await catalog();
        const line = ctx.stream(), stop = new AbortController();
        line.onClose(() => stop.abort());
        running++;
        try {
          line.write({ event: 'start', provider: connection.label, model: connection.model });
          const out = await runAgent({
            mode: b.mode, request: b.request, flow: b.flow, page: b.page, connection, blocks, fetch, signal: stop.signal,
            examplesDir: path.join(ROOT, 'examples', 'flows'), emit: (e) => line.write(e),
            tryFlow: (flow) => tryInWorker({ flow, workspace: WORKSPACE, samples: path.join(ROOT, 'public', 'sample-data'), python: python?.(), share: b.shareRows === true, signal: stop.signal }),
          });
          line.write({ event: 'done', ...out });
        } catch (e) {
          line.write({ event: 'failed', error: e.message, kind: e.kind || 'app' });
        } finally { running--; line.close(); }
        return true;
      }
    } catch (e) { fail(ctx, e); return true; }
    return false;
  }

  return { handle, keys };
}
