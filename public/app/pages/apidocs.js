/**
 * public/app/pages/apidocs.js — Full-Environment API, Swagger UI, OAuth 2.0,
 * Scoped Tokens & Streamable HTTP / Stdio MCP Control Center (#/apidocs).
 */
import { h, btn, field, mount, tag, alertBox, toast, confirmDialog, modal } from '../ui.js';

export default {
  async mount(el, ctx) {
    let info = null;
    let activeToken = sessionStorage.getItem('sqv.swagger.token') || '';
    const card = (title, right, ...kids) => h('div', { class: 'card', style: 'margin-bottom:16px' },
      h('div', { class: 'card-head' }, h('span', title), right ? h('div', { class: 'row gap4' }, right) : null),
      h('div', { style: 'padding:14px 16px' }, kids));

    const keyNameIn = h('input', { class: 'input', type: 'text', value: 'research-agent', placeholder: 'Key name', style: 'width:220px' });
    const keyScopeWrap = h('div', { class: 'row gap4 wrap', style: 'margin:8px 0 10px' });
    const keyListBox = h('div', { class: 'small muted' }, 'Loading…');
    const oauthNameIn = h('input', { class: 'input', type: 'text', value: 'llm-mcp-client', placeholder: 'OAuth client name', style: 'width:220px' });
    const oauthRedirectIn = h('input', { class: 'input mono', type: 'text', value: `${location.origin}/swagger`, style: 'width:280px' });
    const oauthClientList = h('div', { class: 'small muted' }, 'Loading…');

    const tokenIn = h('input', { class: 'input mono', type: 'password', value: activeToken, placeholder: 'Paste API Key (sqv_…) or OAuth JWT (eyJ…)', style: 'width:100%' });
    const tokenOut = h('pre', { class: 'mono small', style: 'white-space:pre-wrap;word-break:break-all;margin-top:8px;max-height:220px;overflow:auto;display:none' });

    const mcpToolSel = h('select', { class: 'select', style: 'min-width:220px' });
    const mcpArgsIn = h('textarea', { class: 'input mono', style: 'width:100%;min-height:92px;font-size:12px', value: '{}' });
    const mcpOut = h('pre', { class: 'mono small', style: 'white-space:pre-wrap;word-break:break-all;margin-top:10px;max-height:300px;overflow:auto;display:none' });
    const mcpConfigBox = h('pre', { class: 'mono small', style: 'white-space:pre-wrap;word-break:break-all;margin:8px 0' }, 'Loading…');
    const mcpHttpBox = h('pre', { class: 'mono small', style: 'white-space:pre-wrap;word-break:break-all;margin:8px 0' }, 'Loading…');

    const selectedScopes = new Set(['read', 'run', 'jobs', 'workspace:read', 'workspace:write', 'runs:read', 'runs:write', 'lab', 'workflows', 'settings:read', 'mcp']);

    function setActiveToken(tok) {
      activeToken = String(tok || '').trim();
      tokenIn.value = activeToken;
      if (activeToken) sessionStorage.setItem('sqv.swagger.token', activeToken);
      else sessionStorage.removeItem('sqv.swagger.token');
    }

    const MCP_SAMPLE_ARGS = {
      health: {},
      auth_whoami: {},
      system_status: {},
      list_operations: { q: 'molecule' },
      run_operation: { operation: 'statevector', arguments: { circuit: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] } } },
      start_job: { operation: 'molecule', arguments: { atoms: [['H', 0, 0, 0], ['H', 0, 0, 0.7414]], mapping: 'parity' }, label: 'H2 parity' },
      workspace_list: {},
      workspace_read: { path: 'Getting started/Bell pair.sqc' },
      workspace_write: { path: 'mcp-test/hello.txt', content: 'Created by MCP agent' },
      runs_list: { limit: 10 },
      lab_sweep: { operation: 'density', parameter: 'noise.depolarizing', values: [0, 0.02, 0.05, 0.08], baseArguments: { noise: { depolarizing: 0.01 }, circuit: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] } }, metricPath: 'fidelity_to_ideal' },
      settings_get: {},
    };

    async function refresh() {
      try {
        info = await ctx.api.get('/api/v4/apikeys');
        mount(keyScopeWrap, ...(info.scopes || []).map((sc) => h('label', { class: 'small', style: 'display:inline-flex;align-items:center;gap:4px;padding:3px 7px;border:1px solid var(--border);border-radius:6px;cursor:pointer' },
          h('input', { type: 'checkbox', checked: selectedScopes.has(sc), onchange: (e) => { if (e.target.checked) selectedScopes.add(sc); else selectedScopes.delete(sc); } }),
          h('span', { class: 'mono' }, sc))));
        mount(keyListBox, info.keys.length
          ? h('div', { class: 'kv' }, ...info.keys.flatMap((k) => [
            h('div', h('strong', k.name), ' ', ...(k.scopes || []).map((s) => tag(s, 'blue')),
              h('div', { class: 'small muted' }, `id ${k.id} · created ${new Date(k.created).toLocaleString()}`)),
            h('div', btn('Revoke', { icon: 'trash', sm: true, onClick: async () => {
              if (!(await confirmDialog('Revoke API key', `Immediately revoke "${k.name}"?`, 'Revoke', true))) return;
              await ctx.api.post('/api/v4/apikeys', { remove: k.id });
              toast('Key revoked', 'ok');
              refresh();
            } })),
          ]))
          : h('span', 'No API keys yet. Create a scoped key above for scripts, Swagger UI, or MCP agents.'));

        const clients = info.oauth?.clients || [];
        mount(oauthClientList, clients.length
          ? h('div', { class: 'kv' }, ...clients.flatMap((c) => [
            h('div', h('strong', c.name), ' ', tag(c.client_id, ''),
              h('div', { class: 'small muted' }, `scopes: ${(c.scopes || []).join(', ')} · grants: ${(c.grant_types || []).join(', ')}`)),
            h('div', btn('Delete', { icon: 'trash', sm: true, onClick: async () => {
              if (!(await confirmDialog('Delete OAuth client', `Remove client "${c.name}" (${c.client_id})?`, 'Delete', true))) return;
              await ctx.api.post('/api/v4/oauth/clients', { remove: c.client_id });
              toast('OAuth client removed', 'ok');
              refresh();
            } })),
          ]))
          : h('span', 'No OAuth 2.0 clients registered yet. Register one above to issue short-lived HS256 JWT tokens or run PKCE flows.'));

        if (info.mcp) {
          mount(mcpConfigBox, info.mcp.config);
          mount(mcpHttpBox, info.mcp.httpConfig);
          mount(mcpToolSel, ...info.mcp.tools.map((t) => h('option', { value: t }, t)));
          mcpToolSel.onchange = () => { mcpArgsIn.value = JSON.stringify(MCP_SAMPLE_ARGS[mcpToolSel.value] || {}, null, 2); };
          mcpArgsIn.value = JSON.stringify(MCP_SAMPLE_ARGS[mcpToolSel.value] || {}, null, 2);
        }
      } catch (e) {
        mount(keyListBox, alertBox('err', e.message));
      }
    }

    async function createScopedKey() {
      const scopes = [...selectedScopes];
      const made = await ctx.api.post('/api/v4/apikeys', { name: keyNameIn.value.trim() || 'api-key', scopes });
      setActiveToken(made.key);
      modal({
        title: 'New Scoped API Key (Active in Tester)',
        body: h('div',
          alertBox('warn', 'Copy this key now — only its SHA-256 hash is stored on disk. It has also been loaded into your session Swagger & MCP tester.'),
          h('pre', { class: 'mono', style: 'user-select:all;white-space:pre-wrap;word-break:break-all;margin:8px 0' }, made.key),
          h('div', { class: 'small muted' }, `Scopes: ${made.scopes.join(', ')}`)),
        actions: [
          { label: 'Copy Key', onClick: () => navigator.clipboard?.writeText(made.key).then(() => toast('Copied', 'ok')) },
          { label: 'Open Swagger UI', kind: 'primary', onClick: () => window.open('/swagger', '_blank', 'noreferrer') },
          { label: 'Close' },
        ],
      });
      refresh();
    }

    async function createOauthClient() {
      const scopes = [...selectedScopes];
      const made = await ctx.api.post('/api/v4/oauth/clients', {
        name: oauthNameIn.value.trim() || 'oauth-client',
        scopes,
        redirect_uris: [oauthRedirectIn.value.trim() || `${location.origin}/swagger`],
      });
      // Immediately fetch a live OAuth 2.0 JWT via client_credentials so the user can test right away
      let jwtInfo = null;
      if (made.client_secret) {
        const res = await fetch('/oauth/token', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grant_type: 'client_credentials', client_id: made.client_id, client_secret: made.client_secret, scope: scopes.join(' ') }),
        });
        if (res.ok) { jwtInfo = await res.json(); setActiveToken(jwtInfo.access_token); }
      }
      modal({
        title: 'New OAuth 2.0 Client & Live JWT Token',
        body: h('div',
          alertBox('warn', 'Copy client_secret now — only its SHA-256 hash is stored. A live Bearer JWT has been issued and loaded into your tester.'),
          h('div', { class: 'small muted' }, 'Client ID'),
          h('pre', { class: 'mono small', style: 'user-select:all' }, made.client_id),
          h('div', { class: 'small muted' }, 'Client Secret'),
          h('pre', { class: 'mono small', style: 'user-select:all' }, made.client_secret || '(public PKCE client)'),
          jwtInfo && h('div', { class: 'small muted' }, `Issued JWT (expires in ${jwtInfo.expires_in}s)`),
          jwtInfo && h('pre', { class: 'mono small', style: 'user-select:all;white-space:pre-wrap;word-break:break-all' }, jwtInfo.access_token)),
        actions: [
          { label: 'Copy Client ID + Secret', onClick: () => navigator.clipboard?.writeText(`CLIENT_ID=${made.client_id}\nCLIENT_SECRET=${made.client_secret}`).then(() => toast('Copied', 'ok')) },
          { label: 'Done', kind: 'primary' },
        ],
      });
      refresh();
    }

    async function runMcpCall(method, params) {
      const headers = { 'Content-Type': 'application/json' };
      const tok = tokenIn.value.trim();
      if (tok) headers.Authorization = `Bearer ${tok}`;
      const t0 = performance.now();
      const res = await fetch('/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }) });
      const data = await res.json();
      mcpOut.style.display = 'block';
      mcpOut.textContent = `/* HTTP ${res.status} · ${Math.round(performance.now() - t0)} ms */\n` + JSON.stringify(data, null, 2);
    }

    el.append(
      h('div', { class: 'page-head' },
        h('h1', 'API, Swagger, OAuth 2.0 & MCP Control Center'),
        h('div', { class: 'row gap4 right wrap' },
          btn('Open Interactive Swagger UI (/swagger)', { icon: 'external', kind: 'primary', onClick: () => window.open('/swagger', '_blank', 'noreferrer') }),
          btn('OpenAPI 3.1 JSON', { icon: 'code', onClick: () => window.open('/api/public/v1/openapi.json', '_blank', 'noreferrer') }),
          btn('OAuth Discovery', { icon: 'lock', onClick: () => window.open('/.well-known/oauth-authorization-server', '_blank', 'noreferrer') }))),
      h('div', { class: 'page-scroll' }, h('div', { style: 'max-width:920px' },
        card('1. Scoped Personal Access Keys (Bearer sqv_…)',
          btn('Create Scoped Key', { icon: 'plus', kind: 'primary', sm: true, onClick: createScopedKey }),
          h('div', { class: 'small muted', style: 'margin-bottom:8px' }, 'Choose exact permissions for your REST scripts, Swagger UI, or MCP agents. Keys are stored only as SHA-256 hashes.'),
          h('div', { class: 'row gap4 wrap' }, field('Key name', keyNameIn)),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Granted scopes:'),
          keyScopeWrap,
          keyListBox),

        card('2. OAuth 2.0 Authorization Server (Client Credentials, PKCE Auth Code, Refresh, Introspect & Revoke)',
          btn('Register Client & Issue JWT', { icon: 'plus', kind: 'primary', sm: true, onClick: createOauthClient }),
          h('div', { class: 'small muted', style: 'margin-bottom:8px' },
            'Endpoints: ', h('span', { class: 'mono' }, '/oauth/authorize'), ', ', h('span', { class: 'mono' }, '/oauth/token'), ', ',
            h('span', { class: 'mono' }, '/oauth/introspect'), ', ', h('span', { class: 'mono' }, '/oauth/revoke'), ' · Discovery: ',
            h('span', { class: 'mono' }, '/.well-known/oauth-authorization-server')),
          h('div', { class: 'row gap4 wrap', style: 'margin-bottom:10px' },
            field('Client name', oauthNameIn), field('Redirect URI (for PKCE)', oauthRedirectIn)),
          oauthClientList),

        card('3. Active Bearer Token Inspector (API Key or OAuth 2.0 JWT)',
          h('div', { class: 'row gap4' },
            btn('Verify /auth/me', { sm: true, kind: 'primary', onClick: async () => {
              setActiveToken(tokenIn.value);
              const r = await fetch('/api/public/v1/auth/me', { headers: tokenIn.value.trim() ? { Authorization: `Bearer ${tokenIn.value.trim()}` } : {} });
              tokenOut.style.display = 'block';
              tokenOut.textContent = JSON.stringify({ status: r.status, ...(await r.json()) }, null, 2);
            } }),
            btn('Introspect', { sm: true, onClick: async () => {
              const r = await fetch('/oauth/introspect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tokenIn.value.trim() }) });
              tokenOut.style.display = 'block';
              tokenOut.textContent = JSON.stringify(await r.json(), null, 2);
            } }),
            btn('Revoke JWT', { sm: true, onClick: async () => {
              const r = await fetch('/oauth/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tokenIn.value.trim() }) });
              tokenOut.style.display = 'block';
              tokenOut.textContent = JSON.stringify(await r.json(), null, 2);
            } })),
          field('Active Bearer Token (shared with /swagger)', tokenIn),
          tokenOut),

        card('4. Live Streamable HTTP MCP Tester (20 Tools · 5 Resources · 4 Prompts)',
          h('div', { class: 'row gap4 wrap' },
            btn('initialize', { sm: true, onClick: () => runMcpCall('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'sansqrit-ui', version: '4.0' } }) }),
            btn('tools/list', { sm: true, onClick: () => runMcpCall('tools/list', {}) }),
            btn('resources/list', { sm: true, onClick: () => runMcpCall('resources/list', {}) }),
            btn('prompts/list', { sm: true, onClick: () => runMcpCall('prompts/list', {}) })),
          h('div', { class: 'row gap4 wrap', style: 'margin-bottom:8px;align-items:flex-end' },
            field('MCP Tool', mcpToolSel),
            btn('Call Tool via POST /mcp', { kind: 'primary', sm: true, onClick: () => {
              try { runMcpCall('tools/call', { name: mcpToolSel.value, arguments: JSON.parse(mcpArgsIn.value || '{}') }); }
              catch (e) { toast('Invalid JSON arguments: ' + e.message, 'err'); }
            } }),
            btn('Copy curl', { icon: 'copy', sm: true, onClick: () => {
              const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: mcpToolSel.value, arguments: JSON.parse(mcpArgsIn.value || '{}') } });
              const tok = tokenIn.value.trim() || '<YOUR_BEARER_TOKEN>';
              const cmd = `curl -s -X POST ${location.origin}/mcp -H "Authorization: Bearer ${tok}" -H "Content-Type: application/json" -d '${payload}'`;
              navigator.clipboard?.writeText(cmd).then(() => toast('Copied MCP curl command', 'ok'));
            } })),
          field('Tool arguments (JSON)', mcpArgsIn),
          mcpOut),

        card('5. Connect External LLMs & Agents (Claude, Cursor, Antigravity, OpenAI, LangChain)',
          h('div', { class: 'small muted' }, 'Streamable HTTP MCP configuration (recommended — controls engine, sweeps, workspace, runs, workflows & settings):'),
          mcpHttpBox,
          btn('Copy Streamable HTTP MCP Config', { icon: 'copy', sm: true, onClick: () => navigator.clipboard?.writeText(mcpHttpBox.textContent).then(() => toast('Copied HTTP MCP config', 'ok')) }),
          h('div', { class: 'small muted', style: 'margin-top:12px' }, 'Stdio MCP configuration (`--full` enables full environment control over stdin/stdout):'),
          mcpConfigBox,
          btn('Copy Stdio MCP Config', { icon: 'copy', sm: true, onClick: () => navigator.clipboard?.writeText(mcpConfigBox.textContent).then(() => toast('Copied Stdio MCP config', 'ok')) })))));

    refresh();
  },
};
