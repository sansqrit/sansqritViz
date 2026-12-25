#!/usr/bin/env node
/**
 * sqv — command line for Sansqrit Visual.
 *   sqv tools
 *   sqv <tool> [--arg value]…        e.g. sqv run_circuit --circuit bell.qasm --shots 100
 *   sqv mcp                          Model Context Protocol server on stdio: the local toolbelt
 *   sqv mcp --api [--key <key>]      the public API's own surface over MCP, with its key check
 *   sqv engine list                  native engine operations
 *   sqv engine <op> [--args json|file] [--out file]
 *   sqv flow run <file.flow.json> [--vars json] [--until block]
 *   sqv process run <file.bpmn.json> [--vars json] [--dry]
 *   sqv bundle <file> [--out dir]   |   sqv bundle check <dir>
 * Exit codes: 0 success, 1 the operation failed (JSON diagnostic on stderr), 2 wrong usage.
 * A value that names an existing file is read from it; other values are parsed
 * as JSON when possible.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { TOOLS, runTool } from '../src/core/tools.js';
import { runEngine, engineCatalog, stopEngine } from '../src/server/engine.js';

const ENGINE_TOOLS = [
  { name: 'engine_list', description: 'List native engine operations with a summary and example arguments', inputSchema: { type: 'object', properties: { group: { type: 'string' } } } },
  { name: 'engine_run', description: 'Run one native engine operation', inputSchema: { type: 'object', properties: { operation: { type: 'string' }, args: { type: 'object' } }, required: ['operation'] } },
];
async function engineTool(name, a) {
  if (name === 'engine_run') return runEngine(a.operation, a.args || {});
  return (await engineCatalog()).filter((o) => !a.group || o.group === a.group).map(({ name: n, group, summary, example }) => ({ name: n, group, summary, example }));
}

async function engineCommand(argv) {
  const [op, ...flags] = argv;
  const usage = () => { process.stderr.write('Usage: sqv engine list | sqv engine <operation> [--args json|file] [--out file]\n'); process.exit(2); };
  if (!op) usage();
  const opt = {};
  for (let i = 0; i < flags.length; i += 2) {
    if (!['--args', '--out'].includes(flags[i]) || flags[i + 1] === undefined) usage();
    opt[flags[i].slice(2)] = flags[i + 1];
  }
  try {
    const result = op === 'list' ? await engineTool('engine_list', {}) : await runEngine(op, opt.args ? value(opt.args) : {});
    const text = JSON.stringify(result, null, 2) + '\n';
    if (opt.out) {
      const tmp = `${opt.out}.${process.pid}.tmp`;     // write fully, then rename into place
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, opt.out);
    } else process.stdout.write(text);
  } catch (e) {
    process.stderr.write(JSON.stringify({ ok: false, operation: op, error: e.message }) + '\n');
    process.exitCode = 1;
  } finally { stopEngine(); }
}

const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
function value(raw) {
  const text = (fs.existsSync(raw) && fs.statSync(raw).isFile() ? fs.readFileSync(raw, 'utf8') : raw).replace(/^\uFEFF/, '');   // a file saved on Windows may start with a byte-order mark
  try { return JSON.parse(text); } catch { return text; }
}

async function handle(msg) {
  const { id, method, params = {} } = msg;
  if (id === undefined) return null;                                   // notification
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'sansqrit-visual', version: '4.0.0' } });
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: [...Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema })), ...ENGINE_TOOLS] });
  if (method === 'tools/call') {
    try {
      const run = ENGINE_TOOLS.some((t) => t.name === params.name) ? engineTool : runTool;
      return reply({ content: [{ type: 'text', text: JSON.stringify(await run(params.name, params.arguments || {})) }] });
    }
    catch (e) { return reply({ content: [{ type: 'text', text: e.message }], isError: true }); }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

/** sqv flow run <file> [--vars json] [--until block] — run a saved flow and print its result. */
async function flowCommand(argv) {
  const [sub, file, ...flags] = argv;
  if (sub !== 'run' || !file) { process.stderr.write('Usage: sqv flow run <file.flow.json> [--vars json|file] [--until block-id]\n'); process.exit(2); }
  const opt = {};
  for (let i = 0; i < flags.length; i += 2) opt[(flags[i] || '').slice(2)] = flags[i + 1];
  const flow = value(file);
  if (!flow || !Array.isArray(flow.nodes)) fail(`${file} does not look like a flow (no "nodes").`);
  const { catalog } = await import('../src/flow/catalog.js');
  const { run } = await import('../src/flow/engine.js');
  const lines = [];
  try {
    const out = await run(flow, {
      catalog: await catalog(), vars: opt.vars ? value(opt.vars) : {}, until: opt.until,
      emit: (e) => { if (e && e.node) lines.push(`${e.kind || 'step'} ${e.node}${e.message ? `: ${e.message}` : ''}`); },
    });
    process.stdout.write(`${JSON.stringify({ ok: true, trace: lines, ...out }, null, 2)}\n`);
  } catch (e) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: e.message, trace: lines })}\n`);
    process.exitCode = 1;
  } finally { stopEngine(); }
}

/** sqv process run <file> [--vars json] [--dry] — run a saved business process. */
async function processCommand(argv) {
  const [sub, file, ...flags] = argv;
  if (sub !== 'run' || !file) { process.stderr.write('Usage: sqv process run <file.bpmn.json> [--vars json|file] [--dry]\n'); process.exit(2); }
  const dry = flags.includes('--dry');
  const pairs = flags.filter((f) => f !== '--dry');
  const opt = {};
  for (let i = 0; i < pairs.length; i += 2) opt[(pairs[i] || '').slice(2)] = pairs[i + 1];
  const doc = value(file);
  const process_ = doc && doc.process ? doc.process : doc;
  if (!process_ || !Array.isArray(process_.nodes)) fail(`${file} does not look like a process (no "nodes").`);
  const engine = await import('../src/bpmn/engine.js');
  const handlers = await import('../src/bpmn/handlers.js');
  const { createServices } = await import('../src/flow/services.js');
  const trace = [];
  try {
    const services = createServices({ workspace: path.dirname(path.resolve(file)), python: process.env.SANSQRIT_PYTHON || process.env.SQV_PYTHON });
    const made = handlers.createHandlers(services, {});
    const out = await engine.runProcess(process_, {
      variables: opt.vars ? value(opt.vars) : {},
      handlers: dry ? engine.dryRunHandlers() : made,
      maxSteps: 2000,
      onEvent: (line) => trace.push(line),
    });
    process.stdout.write(`${JSON.stringify({ ok: out.status === 'completed', dryRun: dry, ...out, trace }, null, 2)}\n`);
    if (out.status === 'failed') process.exitCode = 1;
  } catch (e) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: e.message, trace })}\n`);
    process.exitCode = 1;
  } finally { stopEngine(); }
}

/** sqv bundle <file> [--out dir] — a folder someone else can run and compare. */
async function bundleCommand(argv) {
  const [file, ...flags] = argv;
  if (!file) { process.stderr.write('Usage: sqv bundle <file> [--out dir] [--shots n] [--seed n] | sqv bundle check <dir>\n'); process.exit(2); }
  const { makeBundle, checkBundle } = await import('../src/bundle.js');
  if (file === 'check') {
    const dir = flags[0];
    if (!dir) { process.stderr.write('Usage: sqv bundle check <dir>\n'); process.exit(2); }
    const r = checkBundle(dir);
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    if (r.problems.length) process.exitCode = 1;
    return;
  }
  const opt = {};
  for (let i = 0; i < flags.length; i += 2) opt[(flags[i] || '').slice(2)] = flags[i + 1];
  const doc = value(file);
  if (typeof doc !== 'object' || doc === null) fail(`${file} is not a JSON document this can bundle.`);
  const outDir = opt.out || `${path.basename(file).replace(/\.[^.]+$/, '')}-bundle`;
  try {
    const manifest = await makeBundle({
      file, doc, outDir, run: (op, a) => runEngine(op, a), appVersion: '4.0.0',
      engineVersion: process.env.SQV_ENGINE_VERSION || 'local build',
      shots: Number(opt.shots) || 1024, seed: Number(opt.seed) || 1,
    });
    process.stdout.write(`${JSON.stringify({ ok: true, out: outDir, ...manifest }, null, 2)}\n`);
  } catch (e) { fail(e.message); } finally { stopEngine(); }
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'engine') {
  await engineCommand(rest);
} else if (command === 'flow') {
  await flowCommand(rest);
} else if (command === 'process') {
  await processCommand(rest);
} else if (command === 'bundle') {
  await bundleCommand(rest);
} else if (command === 'mcp' && rest.includes('--api')) {
  // The public API's own surface, over MCP: the same seven routes, the same schemas, the same key
  // check and the same limits as HTTP. Use this one when the engine is shared; `sqv mcp` on its own
  // is the local toolbelt, which needs no key because it is already inside the machine's boundary.
  const { createPublicApi } = await import('../src/server/api_public.js');
  const { createMcpServer } = await import('../src/server/mcp.js');
  const at = rest.indexOf('--key');
  const key = (at >= 0 ? rest[at + 1] : '') || process.env.SQV_API_KEY || null;
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const api = createPublicApi({
    dataDir: process.env.SQV_DATA || path.join(root, 'data'),
    catalog: engineCatalog,
    run: (op, args, seconds) => runEngine(op, args, Math.max(1, seconds) * 1000),
    engineVersion: '4.0.0', appVersion: '4.0.0',
  });
  if (!key) process.stderr.write('No API key given, so only the health tool will answer. Pass --key or set SQV_API_KEY.\n');
  createMcpServer({ api, apiKey: key, version: '4.0.0' }).serve({ input: process.stdin, output: process.stdout });
} else if (command === 'mcp') {
  const rl = readline.createInterface({ input: process.stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let out;
    try { out = await handle(JSON.parse(line)); }
    catch { out = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  }
} else if (!command || command === 'help' || command === 'tools') {
  process.stdout.write('Usage: sqv <tool> [--name value]…   |   sqv mcp [--api --key <key>]   |   sqv engine <op>   |   sqv flow run <file>   |   sqv process run <file>   |   sqv bundle <file>\n\n' + Object.entries(TOOLS).map(([n, t]) => `  ${n.padEnd(20)} ${t.description}\n  ${''.padEnd(20)} arguments: ${Object.keys(t.inputSchema.properties).join(', ') || 'none'}`).join('\n') + '\n');
} else {
  const args = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith('--') || rest[i + 1] === undefined) fail(`Expected "--name value", got "${rest[i]}"`);
    args[rest[i].slice(2)] = value(rest[i + 1]);
  }
  try { process.stdout.write(JSON.stringify(await runTool(command, args), null, 2) + '\n'); }
  catch (e) { fail(e.message); }
}
