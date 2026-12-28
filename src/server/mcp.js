/**
 * src/server/mcp.js — Model Context Protocol (JSON-RPC 2.0) server adapter.
 *
 * Works over BOTH:
 *   • Stdio (`scripts/mcp_server.mjs`, newline-delimited JSON-RPC 2.0)
 *   • Streamable HTTP (`POST /mcp` and `POST /api/public/v1/mcp`, per-request Bearer API Key or OAuth 2.0 JWT)
 *
 * Backward-compatibility invariant:
 *   • `createMcpServer({ api, apiKey })` (default `envControl: false`) exposes the exact 7 core
 *     engine tools tested by `tests/mcp.js` (`list_operations`, `run_operation`, `start_job`,
 *     `job_status`, `job_artifact`, `cancel_job`, `health`).
 *   • `createMcpServer({ api, apiKey, envControl: true })` exposes the FULL 20-tool environment
 *     control suite + 5 live MCP Resources + 4 Research Scientist MCP Prompts — every tool backed
 *     1-to-1 by the exact `/api/public/v1/*` route, schema, and auth/scope check.
 */

export const PROTOCOL_VERSION = '2025-06-18';
export const JSONRPC = '2.0';

/** The 7 core engine tools (default mode). */
const CORE_TOOL_ROUTES = [
  {
    name: 'list_operations',
    route: { method: 'GET', url: '/api/public/v1/operations' },
    title: 'List engine operations',
    description: 'Every operation this engine can run, with a one-line summary and an example. Optionally filtered by a search word.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { q: { type: 'string', maxLength: 64, description: 'Only operations whose name or summary contains this' } } },
    query: (args) => (args.q ? `?q=${encodeURIComponent(args.q)}` : ''),
  },
  {
    name: 'run_operation',
    route: { method: 'POST', url: '/api/public/v1/run' },
    title: 'Run an operation and wait',
    description: 'Run one engine operation and return its result. Use list_operations to see the names and their arguments. Long work is better started with start_job.',
    schemaFrom: 'RunRequest',
  },
  {
    name: 'start_job',
    route: { method: 'POST', url: '/api/public/v1/jobs' },
    title: 'Start a job',
    description: 'Start an operation in the background and get a job id back. Ask job_status for where it got to, and job_artifact for the result.',
    schemaFrom: 'JobRequest',
  },
  {
    name: 'job_status',
    route: { method: 'GET', url: '/api/public/v1/jobs/{id}' },
    title: 'Where a job got to',
    description: 'The state of one job: queued, running, succeeded, failed or cancelled.',
    inputSchema: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', maxLength: 64 } } },
  },
  {
    name: 'job_artifact',
    route: { method: 'GET', url: '/api/public/v1/jobs/{id}/artifact' },
    title: 'A finished job\u2019s result',
    description: 'The result of a job that has succeeded, together with the engine version that produced it.',
    inputSchema: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', maxLength: 64 }, version: { type: 'string', description: 'Refuse the artifact unless this engine version produced it' } } },
    query: (args) => (args.version ? `?version=${encodeURIComponent(args.version)}` : ''),
  },
  {
    name: 'cancel_job',
    route: { method: 'POST', url: '/api/public/v1/jobs/{id}/cancel' },
    title: 'Stop a job',
    description: 'Ask a queued or running job to stop. A job that has already finished cannot be cancelled.',
    inputSchema: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', maxLength: 64 } } },
  },
  {
    name: 'health',
    route: { method: 'GET', url: '/api/public/v1/health' },
    title: 'Is the engine there',
    description: 'A quick check: whether the engine answers, how many operations it has loaded, and how many keys exist. Needs no key.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
];

/** Additional 13 full-environment-control tools (enabled when `envControl: true`). */
const ENV_TOOL_ROUTES = [
  {
    name: 'auth_whoami',
    route: { method: 'GET', url: '/api/public/v1/auth/me' },
    title: 'Inspect token identity & scopes',
    description: 'Return the authenticated API key or OAuth 2.0 JWT identity, granted scopes, and expiry.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'system_status',
    route: { method: 'GET', url: '/api/public/v1/env/status' },
    title: 'System & environment telemetry',
    description: 'Inspect local server CPU, RAM, engine version, loaded operations, workspace count, and saved runs.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'settings_get',
    route: { method: 'GET', url: '/api/public/v1/env/settings' },
    title: 'Read environment settings',
    description: 'Read non-secret Sansqrit Visual workspace and lab settings.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'settings_update',
    route: { method: 'PATCH', url: '/api/public/v1/env/settings' },
    title: 'Update environment settings',
    description: 'Update non-secret lab defaults (theme, defaultShots, defaultSeed, labNote).',
    schemaFrom: 'SettingsPatch',
    passFullBody: true,
  },
  {
    name: 'workspace_list',
    route: { method: 'GET', url: '/api/public/v1/workspace' },
    title: 'List workspace files',
    description: 'List notebooks, circuits, OpenQASM, DSL, and data files in the workspace folder.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { path: { type: 'string', maxLength: 300, description: 'Optional relative subfolder' } } },
    query: (args) => (args.path ? `?path=${encodeURIComponent(args.path)}` : ''),
  },
  {
    name: 'workspace_read',
    route: { method: 'GET', url: '/api/public/v1/workspace/file' },
    title: 'Read workspace file',
    description: 'Read a file from the workspace folder by relative path.',
    inputSchema: { type: 'object', required: ['path'], additionalProperties: false, properties: { path: { type: 'string', maxLength: 300 } } },
    query: (args) => `?path=${encodeURIComponent(args.path || '')}`,
  },
  {
    name: 'workspace_write',
    route: { method: 'POST', url: '/api/public/v1/workspace/file' },
    title: 'Write workspace file',
    description: 'Create or update a file in the workspace folder (automatically snapshots prior version to .history).',
    schemaFrom: 'WorkspaceFileWrite',
    passFullBody: true,
  },
  {
    name: 'workspace_delete',
    route: { method: 'DELETE', url: '/api/public/v1/workspace/file' },
    title: 'Trash workspace file',
    description: 'Move a workspace file or folder safely into workspace/.trash.',
    inputSchema: { type: 'object', required: ['path'], additionalProperties: false, properties: { path: { type: 'string', maxLength: 300 } } },
    query: (args) => `?path=${encodeURIComponent(args.path || '')}`,
  },
  {
    name: 'runs_list',
    route: { method: 'GET', url: '/api/public/v1/runs' },
    title: 'List saved experiment runs',
    description: 'List saved Research Studio runs, Advanced Studies, and campaigns stored in data/runs/.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', maxLength: 64 }, q: { type: 'string', maxLength: 64 }, limit: { type: 'integer', minimum: 1, maximum: 500 } } },
    query: (args) => {
      const sp = new URLSearchParams();
      if (args.kind) sp.set('kind', args.kind);
      if (args.q) sp.set('q', args.q);
      if (args.limit) sp.set('limit', String(args.limit));
      const s = sp.toString();
      return s ? `?${s}` : '';
    },
  },
  {
    name: 'runs_get',
    route: { method: 'GET', url: '/api/public/v1/runs/{id}' },
    title: 'Read saved run payload',
    description: 'Fetch a full saved experiment run record including manifest, snapshots, and checksums.',
    inputSchema: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', maxLength: 64 } } },
  },
  {
    name: 'runs_save',
    route: { method: 'POST', url: '/api/public/v1/runs' },
    title: 'Save scientific run record',
    description: 'Persist an agent-executed experiment or study into the Sansqrit Visual runs store.',
    schemaFrom: 'SaveRunRequest',
    passFullBody: true,
  },
  {
    name: 'lab_sweep',
    route: { method: 'POST', url: '/api/public/v1/lab/sweep' },
    title: 'Run scientific parameter sweep',
    description: 'Execute a multi-point parameter sweep on the native Rust engine and return mean, std, 95% CI, min/max, slope, R², and SHA-256 provenance.',
    schemaFrom: 'LabSweepRequest',
    passFullBody: true,
  },
  {
    name: 'workflow_run',
    route: { method: 'POST', url: '/api/public/v1/workflows/run' },
    title: 'Execute BPMN quantum workflow',
    description: 'Execute a BPMN process graph with quantum/classical handlers and return variables and execution trace.',
    schemaFrom: 'WorkflowRequest',
    passFullBody: true,
  },
];

const MCP_RESOURCES = [
  { uri: 'sansqrit://openapi', name: 'OpenAPI 3.1 Specification', description: 'Complete REST API schema for /api/public/v1', mimeType: 'application/json', route: '/api/public/v1/openapi.json' },
  { uri: 'sansqrit://operations', name: 'Native Rust Engine Catalog', description: 'All native Rust quantum, chemistry, QEC, and ML operations', mimeType: 'application/json', route: '/api/public/v1/operations' },
  { uri: 'sansqrit://env/status', name: 'Environment Telemetry', description: 'Server CPU, memory, engine version, workspace & run counts', mimeType: 'application/json', route: '/api/public/v1/env/status' },
  { uri: 'sansqrit://workspace', name: 'Workspace File Listing', description: 'Files in the active workspace folder', mimeType: 'application/json', route: '/api/public/v1/workspace' },
  { uri: 'sansqrit://runs', name: 'Saved Research Runs', description: 'Recent saved runs and studies in data/runs/', mimeType: 'application/json', route: '/api/public/v1/runs?limit=50' },
];

const MCP_PROMPTS = [
  {
    name: 'benchmark_molecule',
    description: 'Run a full Hartree–Fock, Full-CI, and VQE electronic structure benchmark on a benchmark molecule (H2, HeH+, LiH, BeH2, H2O).',
    arguments: [{ name: 'molecule', description: 'Molecule name (e.g. LiH, H2, H2O)', required: true }],
    render: ({ molecule = 'LiH' }) => `Benchmark ${molecule} electronic structure using run_operation(operation="molecule") across jordan_wigner, parity, and bravyi_kitaev mappings, compare Hartree–Fock vs Full-CI correlation energy, run molecular_vqe, and save the provenance report with runs_save.`,
  },
  {
    name: 'qec_threshold_campaign',
    description: 'Run a multi-distance QEC logical error threshold study and compare Union-Find vs BP+OSD vs Matching decoders.',
    arguments: [{ name: 'code', description: 'QEC code family (surface, toric, color, repetition)', required: false }],
    render: ({ code = 'surface' }) => `Inspect ${code} stabilizers with run_operation(operation="qec_code"), sweep physical error rates with run_operation(operation="threshold_study"), test syndrome decoding with decode, and summarize threshold crossing and physical qubit overhead via resource_estimate.`,
  },
  {
    name: 'noise_mitigation_study',
    description: 'Sweep depolarizing noise on a circuit and benchmark ZNE, PEC, and Readout Mitigation effectiveness.',
    arguments: [{ name: 'noise_max', description: 'Maximum depolarizing rate (e.g. 0.08)', required: false }],
    render: ({ noise_max = '0.08' }) => `Use lab_sweep with operation="density" and parameter="noise.depolarizing" from 0 up to ${noise_max}, then compare raw noisy fidelity against run_operation(operation="zne") and run_operation(operation="pec"). Report error reduction and sampling overhead.`,
  },
  {
    name: 'hardware_preflight_audit',
    description: 'Audit a quantum circuit against IBM Heron, Google Willow, Quantinuum H2, and QuEra Aquila capabilities, routing, and tariff costs.',
    arguments: [{ name: 'circuit_path', description: 'Optional workspace circuit path (e.g. Getting started/Bell pair.sqc)', required: false }],
    render: ({ circuit_path = 'Getting started/Bell pair.sqc' }) => `Read "${circuit_path}" with workspace_read, run compile_report and route across ibm/ion/neutral_atom bases, check backend_choice tariffs, and provide a hardware-readiness verdict.`,
  },
];

const err = (id, code, message, data) => ({ jsonrpc: JSONRPC, id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
const ok = (id, result) => ({ jsonrpc: JSONRPC, id, result });

/**
 * Build the MCP adapter.
 * @param {{api: object, apiKey?: string, name?: string, version?: string, envControl?: boolean}} options
 */
export function createMcpServer({ api, apiKey = null, name = 'sansqrit-visual', version = '0.0.0', envControl = false } = {}) {
  if (!api || typeof api.handle !== 'function') throw new Error('createMcpServer needs the public API object');
  const TOOL_ROUTES = envControl ? [...CORE_TOOL_ROUTES, ...ENV_TOOL_ROUTES] : CORE_TOOL_ROUTES;
  let initialized = false;

  function tools() {
    return TOOL_ROUTES.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.schemaFrom ? api.SCHEMAS[t.schemaFrom] : t.inputSchema,
      _route: `${t.route.method} ${t.route.url}`,
    }));
  }

  async function callTool(toolName, args = {}, authHeaderOverride = null) {
    const tool = TOOL_ROUTES.find((t) => t.name === toolName);
    if (!tool) {
      return { isError: true, content: [{ type: 'text', text: `There is no tool called "${toolName}". The tools are: ${TOOL_ROUTES.map((t) => t.name).join(', ')}.` }] };
    }
    let url = tool.route.url;
    if (url.includes('{id}')) {
      if (!args.id) return { isError: true, content: [{ type: 'text', text: 'That tool needs an id.' }] };
      url = url.replace('{id}', encodeURIComponent(String(args.id)));
    }
    if (tool.query) url += tool.query(args);

    const hasBody = ['POST', 'PATCH', 'PUT'].includes(tool.route.method) && !url.includes('/cancel');
    const body = hasBody
      ? (tool.passFullBody ? { ...args } : {
          operation: args.operation,
          ...(args.arguments === undefined ? {} : { arguments: args.arguments }),
          ...(args.label === undefined ? {} : { label: args.label }),
          ...(args.seconds === undefined ? {} : { seconds: args.seconds }),
        })
      : null;

    const authHeader = authHeaderOverride ?? (apiKey ? `Bearer ${apiKey}` : null);
    const answer = await api.handle({
      method: tool.route.method,
      url,
      headers: authHeader ? { authorization: authHeader } : {},
      body,
      bodyBytes: body ? Buffer.byteLength(JSON.stringify(body)) : 0,
    });
    if (!answer) return { isError: true, content: [{ type: 'text', text: `The API did not recognise ${tool.route.method} ${url}.` }] };

    const failed = answer.status >= 400;
    return {
      isError: failed,
      structuredContent: answer.body,
      content: [{ type: 'text', text: failed ? `${answer.status}: ${answer.body && answer.body.error ? answer.body.error : 'the call failed'}` : JSON.stringify(answer.body, null, 2).slice(0, 60000) }],
      _status: answer.status,
    };
  }

  async function readResource(uri, authHeaderOverride = null) {
    const res = MCP_RESOURCES.find((r) => r.uri === uri);
    if (!res) return null;
    const authHeader = authHeaderOverride ?? (apiKey ? `Bearer ${apiKey}` : null);
    const answer = await api.handle({ method: 'GET', url: res.route, headers: authHeader ? { authorization: authHeader } : {} });
    return { uri: res.uri, mimeType: res.mimeType, text: JSON.stringify(answer?.body ?? { error: 'unavailable' }, null, 2).slice(0, 60000) };
  }

  /** One JSON-RPC message in, one message (or null, for a notification) out. */
  async function handleMessage(message, { authHeader = null, stateless = false } = {}) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return err(null, -32600, 'A request must be a JSON-RPC 2.0 object');
    if (message.jsonrpc !== JSONRPC) return err(message.id, -32600, `This server speaks JSON-RPC ${JSONRPC}`);
    const { method, id, params = {} } = message;
    const isNotification = id === undefined || id === null;
    const ready = initialized || stateless;

    switch (method) {
      case 'initialize':
        initialized = true;
        return ok(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            ...(envControl ? { resources: { subscribe: false, listChanged: false }, prompts: { listChanged: false } } : {}),
          },
          serverInfo: { name, version, title: envControl ? 'Sansqrit Visual Full-Environment MCP' : 'Sansqrit Visual engine' },
          instructions: 'Call list_operations first to see what this engine can do; run_operation runs one and waits. Results are the same JSON the HTTP API returns.'
            + (apiKey || authHeader ? '' : ' No API key was given to this adapter, so every tool but health will refuse.'),
        });
      case 'notifications/initialized':
        return null;
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        if (!ready) return err(id, -32002, 'Call initialize first');
        return ok(id, { tools: tools().map(({ _route, ...t }) => t) });
      case 'tools/call': {
        if (!ready) return err(id, -32002, 'Call initialize first');
        if (!params.name) return err(id, -32602, 'tools/call needs a tool name');
        const result = await callTool(params.name, params.arguments || {}, authHeader);
        const { _status, ...out } = result;
        return ok(id, out);
      }
      case 'resources/list':
        return ok(id, { resources: envControl ? MCP_RESOURCES.map(({ route, ...r }) => r) : [] });
      case 'resources/read': {
        if (!envControl) return err(id, -32601, 'Resources require envControl mode');
        if (!params.uri) return err(id, -32602, 'resources/read needs a uri');
        const content = await readResource(params.uri, authHeader);
        if (!content) return err(id, -32602, `Unknown resource URI: ${params.uri}`);
        return ok(id, { contents: [content] });
      }
      case 'prompts/list':
        return ok(id, { prompts: envControl ? MCP_PROMPTS.map(({ render, ...p }) => p) : [] });
      case 'prompts/get': {
        if (!envControl) return err(id, -32601, 'Prompts require envControl mode');
        const prompt = MCP_PROMPTS.find((p) => p.name === params.name);
        if (!prompt) return err(id, -32602, `Unknown prompt: ${params.name}`);
        return ok(id, {
          description: prompt.description,
          messages: [{ role: 'user', content: { type: 'text', text: prompt.render(params.arguments || {}) } }],
        });
      }
      default:
        if (isNotification) return null;
        return err(id, -32601, `This server has no method "${method}". It has initialize, ping, tools/list, tools/call, resources/list, resources/read, prompts/list and prompts/get.`);
    }
  }

  async function handleLine(line) {
    const text = String(line).trim();
    if (!text) return null;
    let message;
    try { message = JSON.parse(text); }
    catch (e) { return err(null, -32700, `That was not JSON: ${e.message}`); }
    try { return await handleMessage(message); }
    catch (e) { return err(message && message.id, -32603, `The server failed while handling that: ${e && e.message ? e.message : e}`); }
  }

  function serve({ input = process.stdin, output = process.stdout } = {}) {
    let buffer = '';
    const write = (msg) => { if (msg) output.write(`${JSON.stringify(msg)}\n`); };
    input.setEncoding('utf8');
    const queue = [];
    let working = false;
    const drain = async () => {
      if (working) return;
      working = true;
      while (queue.length) write(await handleLine(queue.shift()));
      working = false;
    };
    input.on('data', (chunk) => {
      buffer += chunk;
      let cut;
      while ((cut = buffer.indexOf('\n')) >= 0) {
        queue.push(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 1);
      }
      drain();
    });
    return { stop: () => input.removeAllListeners('data') };
  }

  return {
    handleMessage, handleLine, serve, tools, callTool, PROTOCOL_VERSION,
    routes: () => TOOL_ROUTES.map((t) => `${t.route.method} ${t.route.url}`),
  };
}
