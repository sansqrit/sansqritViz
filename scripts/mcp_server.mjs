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

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const dataDir = process.env.SQV_DATA || path.join(ROOT, 'data');
fs.mkdirSync(dataDir, { recursive: true });

if (!fs.existsSync(ENGINE_PATH)) {
  say(`The engine is not built: ${ENGINE_PATH}`);
  say('Run: node scripts/build_engine.mjs');
  process.exit(2);
}

const api = createPublicApi({
  dataDir,
  catalog: engineCatalog,
  run: (operation, args, seconds) => runEngine(operation, args, Math.max(1, seconds) * 1000),
  engineVersion: pkg.version,
  appVersion: pkg.version,
});

if (!key) {
  say('No API key given, so only the health tool will answer. Pass --key or set SQV_API_KEY.');
} else if (!api.keys.check(key)) {
  say('That key is not in this project\u2019s key store, so every tool but health will refuse.');
  say(`Keys live in ${path.join(dataDir, 'api_keys.json')}; make one in Settings \u2192 API keys.`);
}

const server = createMcpServer({ api, apiKey: key, name: 'sansqrit-visual', version: pkg.version });
server.serve({ input: process.stdin, output: process.stdout });
say(`sansqrit-visual ${pkg.version} on stdio: ${server.tools().length} tools, engine ${path.basename(ENGINE_PATH)}`);
