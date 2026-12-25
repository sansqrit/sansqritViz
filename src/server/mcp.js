/**
 * The same API again, this time for an agent: a Model Context Protocol adapter.
 *
 * An assistant that can call this engine is more useful than one that can describe it, and the way
 * to let it is MCP: JSON-RPC 2.0 over stdin and stdout, which needs no port, no certificate and no
 * package. This file is that adapter.
 *
 * The important design decision is that it is not a second API. Every tool here is one route of the
 * public REST API, called through the very same handler, with the same schema, the same key check
 * and the same limits. Parity is therefore not something to keep in step by hand and hope about: a
 * tool that disagreed with its route would have to disagree with itself. The tests check it anyway.
 *
 * What an agent gets:
 *
 *   list_operations   what the engine can do, searchable
 *   run_operation     run one and wait for it
 *   start_job         start a long one and come back for it
 *   job_status        where it got to
 *   job_artifact      the result, with the engine version that produced it
 *   cancel_job        stop it
 *   health            is anything listening, and how many operations are loaded
 *
 * Authentication: the key is given to the adapter when it starts, because stdio carries no headers.
 * Without one, every tool refuses with the same words and the same code as the REST route would,
 * rather than quietly running unauthenticated.
 */

export const PROTOCOL_VERSION = '2025-06-18';
export const JSONRPC = '2.0';

/** The tools, each one naming the route it is. */
const TOOL_ROUTES = [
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

const err = (id, code, message, data) => ({ jsonrpc: JSONRPC, id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
const ok = (id, result) => ({ jsonrpc: JSONRPC, id, result });

/**
 * Build the adapter.
 * @param {{api: object, apiKey?: string, name?: string, version?: string}} options
 *   api: what createPublicApi returned — the same object the HTTP server uses.
 */
export function createMcpServer({ api, apiKey = null, name = 'sansqrit-visual', version = '0.0.0' } = {}) {
  if (!api || typeof api.handle !== 'function') throw new Error('createMcpServer needs the public API object');
  let initialized = false;

  /** The tool list, with each input schema taken from the API's own schemas. */
  function tools() {
    return TOOL_ROUTES.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.schemaFrom ? api.SCHEMAS[t.schemaFrom] : t.inputSchema,
      _route: `${t.route.method} ${t.route.url}`,
    }));
  }

  /** Call one tool by handing its arguments to the REST route it is. */
  async function callTool(toolName, args = {}) {
    const tool = TOOL_ROUTES.find((t) => t.name === toolName);
    if (!tool) {
      return { isError: true, content: [{ type: 'text', text: `There is no tool called "${toolName}". The tools are: ${TOOL_ROUTES.map((t) => t.name).join(', ')}.` }] };
    }
    let url = tool.route.url;
    if (url.includes('{id}')) {
      if (!args.id) return { isError: true, content: [{ type: 'text', text: 'That tool needs a job id.' }] };
      url = url.replace('{id}', encodeURIComponent(String(args.id)));
    }
    if (tool.query) url += tool.query(args);

    const body = tool.route.method === 'POST' && !url.includes('/cancel')
      ? { operation: args.operation, ...(args.arguments === undefined ? {} : { arguments: args.arguments }), ...(args.label === undefined ? {} : { label: args.label }), ...(args.seconds === undefined ? {} : { seconds: args.seconds }) }
      : null;

    const answer = await api.handle({
      method: tool.route.method,
      url,
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      body,
      bodyBytes: body ? Buffer.byteLength(JSON.stringify(body)) : 0,
    });
    if (!answer) return { isError: true, content: [{ type: 'text', text: `The API did not recognise ${tool.route.method} ${url}.` }] };

    const failed = answer.status >= 400;
    return {
      isError: failed,
      // The structured answer is the same object the REST route returns, so an agent that was built
      // against the HTTP API already knows this shape.
      structuredContent: answer.body,
      content: [{ type: 'text', text: failed ? `${answer.status}: ${answer.body && answer.body.error ? answer.body.error : 'the call failed'}` : JSON.stringify(answer.body, null, 2).slice(0, 60000) }],
      _status: answer.status,
    };
  }

  /** One JSON-RPC message in, one message (or null, for a notification) out. */
  async function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return err(null, -32600, 'A request must be a JSON-RPC 2.0 object');
    if (message.jsonrpc !== JSONRPC) return err(message.id, -32600, `This server speaks JSON-RPC ${JSONRPC}`);
    const { method, id, params = {} } = message;
    const isNotification = id === undefined || id === null;

    switch (method) {
      case 'initialize':
        initialized = true;
        return ok(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name, version, title: 'Sansqrit Visual engine' },
          instructions: 'Call list_operations first to see what this engine can do; run_operation runs one and waits. Results are the same JSON the HTTP API returns.'
            + (apiKey ? '' : ' No API key was given to this adapter, so every tool but health will refuse.'),
        });
      case 'notifications/initialized':
        return null;
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        if (!initialized) return err(id, -32002, 'Call initialize first');
        return ok(id, { tools: tools().map(({ _route, ...t }) => t) });
      case 'tools/call': {
        if (!initialized) return err(id, -32002, 'Call initialize first');
        if (!params.name) return err(id, -32602, 'tools/call needs a tool name');
        const result = await callTool(params.name, params.arguments || {});
        const { _status, ...out } = result;
        return ok(id, out);
      }
      case 'resources/list':
        return ok(id, { resources: [] });
      case 'prompts/list':
        return ok(id, { prompts: [] });
      default:
        if (isNotification) return null;
        return err(id, -32601, `This server has no method "${method}". It has initialize, ping, tools/list and tools/call.`);
    }
  }

  /** A whole line of input: parse it, answer it, and never throw at the transport. */
  async function handleLine(line) {
    const text = String(line).trim();
    if (!text) return null;
    let message;
    try { message = JSON.parse(text); }
    catch (e) { return err(null, -32700, `That was not JSON: ${e.message}`); }
    try { return await handleMessage(message); }
    catch (e) { return err(message && message.id, -32603, `The server failed while handling that: ${e && e.message ? e.message : e}`); }
  }

  /**
   * Run over a stream pair — stdin and stdout by default. Messages are newline-delimited JSON,
   * which is what MCP's stdio transport sends.
   */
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

  return { handleMessage, handleLine, serve, tools, callTool, PROTOCOL_VERSION, routes: () => TOOL_ROUTES.map((t) => `${t.route.method} ${t.route.url}`) };
}
