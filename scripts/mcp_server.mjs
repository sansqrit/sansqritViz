#!/usr/bin/env node
/**
 * Run the engine as an MCP server, so an assistant can use it.
 *
 *   node scripts/mcp_server.mjs --key sqv_live_…        (or SQV_API_KEY in the environment)
 *
 * It speaks JSON-RPC 2.0 over stdin and stdout, which is what an MCP client starts. Nothing is
 * printed to stdout but protocol messages — notes go to stderr, where a client shows them as the
 * server's log. The key is the same one the HTTP API takes; make one in Settings → API keys, or
 * with `node scripts/api_key.mjs`, because every tool goes through the same key check.
 *
 * In a client's configuration file it looks like this:
 *
 *   {
 *     "mcpServers": {
 *       "sansqrit": {
 *         "command": "node",
 *         "args": ["<this project>/scripts/mcp_server.mjs"],
 *         "env": { "SQV_API_KEY": "sqv_…" }
 *       }
 *     }
 *   }
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicApi } from '../src/server/api_public.js';
import { createMcpServer } from '../src/server/mcp.js';
import { runEngine, engineCatalog, ENGINE_PATH } from '../src/server/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const say = (text) => process.stderr.write(`${text}\n`);

const argKey = process.argv.indexOf('--key');
const key = (argKey > 0 ? process.argv[argKey + 1] : '') || process.env.SQV_API_KEY || null;
const fullEnv = process.argv.includes('--full') || process.env.SQV_MCP_FULL === '1';

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const dataDir = process.env.SQV_DATA || path.join(ROOT, 'data');
const workspaceDir = process.env.SQV_WORKSPACE || path.join(ROOT, 'workspace');
const runsDir = path.join(dataDir, 'runs');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(runsDir, { recursive: true });

if (!fs.existsSync(ENGINE_PATH)) {
  say(`The engine is not built: ${ENGINE_PATH}`);
  say('Run: node scripts/build_engine.mjs');
  process.exit(2);
}

const { createOAuthService } = await import('../src/server/oauth.js');
const oauth = createOAuthService({ dataDir });
const safeWs = (rel = '') => {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean.split('/').some((s) => s === '..')) throw new Error('Path may not contain ".."');
  const abs = path.resolve(workspaceDir, clean);
  if (abs !== workspaceDir && !abs.startsWith(workspaceDir + path.sep)) throw new Error('Path escapes workspace');
  return abs;
};
const envHooks = fullEnv ? {
  async systemStatus() { return { version: pkg.version, mode: 'stdio-mcp', workspaceDir, dataDir, engine: path.basename(ENGINE_PATH) }; },
  async getSettings() { try { const { ibm: _i, ...rest } = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.v4.json'), 'utf8')); return rest; } catch { return {}; } },
  async patchSettings(patch) { const cur = await envHooks.getSettings(); const next = { ...cur, ...patch }; fs.writeFileSync(path.join(dataDir, 'settings.v4.json'), JSON.stringify(next, null, 2)); return next; },
  async listWorkspace(rel = '') { const abs = safeWs(rel); return { path: rel, entries: fs.readdirSync(abs).filter((n) => !n.startsWith('.')).map((n) => ({ name: n, type: fs.statSync(path.join(abs, n)).isDirectory() ? 'dir' : 'file' })) }; },
  async readWorkspaceFile(rel) { const abs = safeWs(rel); return { path: rel, content: fs.readFileSync(abs, 'utf8') }; },
  async writeWorkspaceFile({ path: rel, content }) { const abs = safeWs(rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, String(content), 'utf8'); return { path: rel, bytes: Buffer.byteLength(String(content)) }; },
  async deleteWorkspaceFile(rel) { const abs = safeWs(rel); const trash = path.join(workspaceDir, '.trash'); fs.mkdirSync(trash, { recursive: true }); fs.renameSync(abs, path.join(trash, `${Date.now()}__${path.basename(abs)}`)); return { ok: true }; },
  async listRuns({ limit = 50 } = {}) { const files = fs.readdirSync(runsDir).filter((f) => f.endsWith('.json')).slice(0, limit); return { total: files.length, runs: files.map((f) => JSON.parse(fs.readFileSync(path.join(runsDir, f), 'utf8'))) }; },
  async getRun(id) { return JSON.parse(fs.readFileSync(path.join(runsDir, `${id}.json`), 'utf8')); },
  async saveRun(r) { const id = r.id || `run_${Date.now().toString(36)}`; const full = { ...r, id, startedAt: r.startedAt || new Date().toISOString() }; fs.writeFileSync(path.join(runsDir, `${id}.json`), JSON.stringify(full)); return { id, name: full.name, kind: full.kind }; },
  async deleteRun(id) { fs.rmSync(path.join(runsDir, `${id}.json`), { force: true }); return { ok: true, id }; },
  async validateWorkflow() { return { problems: [] }; },
  async runWorkflow() { return { status: 'unsupported_in_stdio_use_http_mcp' }; },
} : null;

const api = createPublicApi({
  dataDir,
  catalog: engineCatalog,
  run: (operation, args, seconds) => runEngine(operation, args, Math.max(1, seconds) * 1000),
  engineVersion: pkg.version,
  appVersion: pkg.version,
  oauth,
  env: envHooks,
});

if (!key) {
  say('No API key given, so only the health tool will answer. Pass --key or set SQV_API_KEY.');
} else if (!api.authenticate({ authorization: `Bearer ${key}` })) {
  say('That key or token is not valid, so every tool but health will refuse.');
  say(`Keys live in ${path.join(dataDir, 'api_keys.json')}; make one in Settings → API keys.`);
}

const server = createMcpServer({ api, apiKey: key, name: 'sansqrit-visual', version: pkg.version, envControl: fullEnv });
server.serve({ input: process.stdin, output: process.stdout });
say(`sansqrit-visual ${pkg.version} on stdio (${fullEnv ? 'full-env' : 'engine'}): ${server.tools().length} tools, engine ${path.basename(ENGINE_PATH)}`);
