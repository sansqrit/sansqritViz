/**
 * src/server/swagger_ui.js — Self-contained, 100% offline Interactive Swagger / OpenAPI 3.1 +
 * OAuth 2.0 + MCP Testing Explorer HTML page. Zero external CDNs, zero npm packages.
 */
export function renderSwaggerHtml({ specUrl = '/api/public/v1/openapi.json', title = 'Sansqrit Visual — Interactive Swagger, OAuth 2.0 & MCP Explorer' } = {}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
:root{--bg:#f8fafc;--card:#fff;--border:#cbd5e1;--text:#0f172a;--muted:#475569;--primary:#2563eb;--get:#0284c7;--post:#16a34a;--patch:#d97706;--del:#dc2626;--mono:ui-monospace,SFMono-Regular,Consolas,monospace}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);line-height:1.45}
header{background:#0f172a;color:#fff;padding:14px 24px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;position:sticky;top:0;z-index:20}
header h1{margin:0;font-size:17px;display:flex;align-items:center;gap:10px}.badge{background:#2563eb;color:#fff;font-size:11px;padding:2px 8px;border-radius:999px;font-weight:600}
.wrap{max-width:1180px;margin:0 auto;padding:20px 24px 60px}.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.card{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:16px;margin-bottom:16px}
.auth-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-top:10px}
label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:var(--muted)}
input,textarea,select{font:13px/1.4 var(--mono);padding:7px 10px;border:1px solid var(--border);border-radius:6px;background:#fff;color:var(--text);width:100%}
textarea{min-height:110px;resize:vertical}
button{padding:7px 13px;border-radius:6px;border:1px solid var(--border);background:#fff;color:var(--text);font-weight:600;font-size:12px;cursor:pointer}
button.primary{background:var(--primary);border-color:var(--primary);color:#fff}
button:hover{filter:brightness(.96)}
.tag-head{font-size:15px;font-weight:700;margin:22px 0 8px;padding-bottom:6px;border-bottom:2px solid var(--border);display:flex;justify-content:space-between}
details.op{background:#fff;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;overflow:hidden}
details.op summary{list-style:none;cursor:pointer;padding:10px 14px;display:flex;align-items:center;gap:10px;font-size:13px;background:#fff}
details.op summary:hover{background:#f1f5f9}
.m{font:700 11px var(--mono);padding:3px 8px;border-radius:4px;color:#fff;min-width:60px;text-align:center;text-transform:uppercase}
.m-get{background:var(--get)}.m-post{background:var(--post)}.m-patch{background:var(--patch)}.m-delete{background:var(--del)}
.path{font:600 13px var(--mono)}.sum{color:var(--muted);font-size:12px;margin-left:auto}
.op-body{padding:14px;border-top:1px solid var(--border);background:#f8fafc;display:grid;gap:10px}
pre{background:#0f172a;color:#e2e8f0;padding:12px;border-radius:6px;overflow:auto;font:12px/1.45 var(--mono);margin:0;max-height:360px}
.status-ok{color:#16a34a;font-weight:700}.status-err{color:#dc2626;font-weight:700}
.pill{font-size:11px;padding:2px 7px;border-radius:999px;background:#e2e8f0;color:#0f172a;font-family:var(--mono)}
a{color:#93c5fd;text-decoration:none}
</style>
</head>
<body>
<header>
  <h1>Sansqrit Visual Swagger UI <span class="badge">OpenAPI 3.1</span> <span class="badge" style="background:#0d9488">OAuth 2.0 + MCP</span></h1>
  <div class="row">
    <a href="/#/apidocs">← Open App API Console</a>
    <a href="${specUrl}" target="_blank">openapi.json</a>
    <a href="/.well-known/oauth-authorization-server" target="_blank">OAuth Discovery</a>
    <a href="/mcp" target="_blank">MCP Info</a>
  </div>
</header>
<div class="wrap">
  <div class="card">
    <div class="row" style="justify-content:space-between">
      <div><strong>Authentication (Bearer API Key or OAuth 2.0 JWT Access Token)</strong><div id="authState" style="font-size:12px;color:var(--muted);margin-top:2px">Not authorized yet — paste an API key (sqv_…) or fetch an OAuth 2.0 token below.</div></div>
      <div class="row">
        <button id="btnCheckMe" type="button">Verify /auth/me</button>
        <button id="btnClearAuth" type="button">Clear Token</button>
      </div>
    </div>
    <div class="auth-grid">
      <label>Bearer Token (API Key sqv_… or OAuth JWT eyJ…)<input id="bearerInput" type="password" placeholder="Paste sqv_… or eyJ…" autocomplete="off"></label>
      <label>OAuth 2.0 Client ID (Client Credentials Grant)<input id="oauthCid" type="text" placeholder="sqv_cid_…"></label>
      <label>OAuth 2.0 Client Secret<input id="oauthSec" type="password" placeholder="sqv_csec_…" autocomplete="off"></label>
      <label>OAuth Scopes (space-separated)<input id="oauthScope" type="text" value="read run jobs workspace:read workspace:write runs:read runs:write lab workflows settings:read mcp"></label>
    </div>
    <div class="row" style="margin-top:10px">
      <button id="btnApplyToken" class="primary" type="button">Set Bearer Token</button>
      <button id="btnFetchOauth" type="button">Request OAuth 2.0 Token (POST /oauth/token)</button>
      <button id="btnIntrospect" type="button">Introspect Token (/oauth/introspect)</button>
      <button id="btnRevoke" type="button">Revoke Token (/oauth/revoke)</button>
    </div>
    <pre id="authOut" style="margin-top:10px;display:none"></pre>
  </div>

  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <strong>Interactive Streamable HTTP MCP Tester (POST /mcp)</strong>
      <div class="row">
        <button type="button" data-mcp="init">1. initialize</button>
        <button type="button" data-mcp="tools">2. tools/list</button>
        <button type="button" data-mcp="resources">3. resources/list</button>
        <button type="button" data-mcp="prompts">4. prompts/list</button>
        <button type="button" data-mcp="call">5. tools/call (health)</button>
      </div>
    </div>
    <textarea id="mcpReq">{ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }</textarea>
    <div class="row" style="margin-top:8px"><button id="btnSendMcp" class="primary" type="button">Send JSON-RPC to POST /mcp</button><span id="mcpMeta" style="font-size:12px;color:var(--muted)"></span></div>
    <pre id="mcpRes" style="margin-top:8px;display:none"></pre>
  </div>

  <div class="card" style="padding:10px 14px">
    <label>Filter REST endpoints<input id="filterInput" type="search" placeholder="Search path, method, tag or summary (e.g. sweep, workspace, jobs, runs, mcp)…"></label>
  </div>

  <div id="routes">Loading OpenAPI 3.1 specification…</div>
</div>
<script>
const SPEC_URL = ${JSON.stringify(specUrl)};
const bearerInput = document.getElementById('bearerInput');
const authState = document.getElementById('authState');
const authOut = document.getElementById('authOut');
const routesEl = document.getElementById('routes');
let SPEC = null;

function getToken() { return (bearerInput.value || sessionStorage.getItem('sqv.swagger.token') || '').trim(); }
function setToken(t) {
  const clean = String(t || '').trim();
  bearerInput.value = clean;
  if (clean) sessionStorage.setItem('sqv.swagger.token', clean);
  else sessionStorage.removeItem('sqv.swagger.token');
  authState.textContent = clean ? ('Authorized (' + (clean.includes('.') ? 'OAuth 2.0 JWT' : 'API Key') + ', ' + clean.slice(0, 12) + '…)') : 'Not authorized.';
}
setToken(sessionStorage.getItem('sqv.swagger.token') || '');

function showAuthOut(obj) { authOut.style.display = 'block'; authOut.textContent = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2); }

document.getElementById('btnApplyToken').onclick = () => { setToken(bearerInput.value); showAuthOut({ applied: Boolean(getToken()) }); };
document.getElementById('btnClearAuth').onclick = () => { setToken(''); authOut.style.display = 'none'; };
document.getElementById('btnCheckMe').onclick = async () => {
  const r = await fetch('/api/public/v1/auth/me', { headers: getToken() ? { Authorization: 'Bearer ' + getToken() } : {} });
  showAuthOut({ status: r.status, body: await r.json() });
};
document.getElementById('btnFetchOauth').onclick = async () => {
  const r = await fetch('/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: document.getElementById('oauthCid').value.trim(),
      client_secret: document.getElementById('oauthSec').value.trim(),
      scope: document.getElementById('oauthScope').value.trim(),
    }),
  });
  const body = await r.json();
  if (r.ok && body.access_token) setToken(body.access_token);
  showAuthOut({ status: r.status, body });
};
document.getElementById('btnIntrospect').onclick = async () => {
  const r = await fetch('/oauth/introspect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: getToken() }) });
  showAuthOut({ status: r.status, body: await r.json() });
};
document.getElementById('btnRevoke').onclick = async () => {
  const r = await fetch('/oauth/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: getToken() }) });
  showAuthOut({ status: r.status, body: await r.json() });
};

const MCP_PRESETS = {
  init: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'swagger-ui', version: '1.0' } } },
  tools: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  resources: { jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} },
  prompts: { jsonrpc: '2.0', id: 4, method: 'prompts/list', params: {} },
  call: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'health', arguments: {} } },
};
document.querySelectorAll('[data-mcp]').forEach((b) => b.onclick = () => {
  document.getElementById('mcpReq').value = JSON.stringify(MCP_PRESETS[b.dataset.mcp], null, 2);
});
document.getElementById('btnSendMcp').onclick = async () => {
  const t0 = performance.now();
  const headers = { 'Content-Type': 'application/json' };
  if (getToken()) headers.Authorization = 'Bearer ' + getToken();
  const r = await fetch('/mcp', { method: 'POST', headers, body: document.getElementById('mcpReq').value });
  const text = await r.text();
  document.getElementById('mcpMeta').textContent = 'HTTP ' + r.status + ' · ' + Math.round(performance.now() - t0) + ' ms';
  const out = document.getElementById('mcpRes');
  out.style.display = 'block';
  try { out.textContent = JSON.stringify(JSON.parse(text), null, 2); } catch { out.textContent = text; }
};

const EXAMPLES = {
  '/run': { operation: 'statevector', arguments: { circuit: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] } } },
  '/jobs': { operation: 'molecule', arguments: { atoms: [['H', 0, 0, 0], ['H', 0, 0, 0.7414]], mapping: 'parity' }, label: 'H2 parity job' },
  '/lab/sweep': { operation: 'density', parameter: 'noise.depolarizing', values: [0, 0.01, 0.03, 0.05, 0.08], baseArguments: { noise: { depolarizing: 0.01 }, circuit: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] } }, metricPath: 'fidelity_to_ideal' },
  '/workspace/file': { path: 'api-demo/bell.sqc', content: '{"name":"Bell","qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}' },
  '/runs': { name: 'API Experiment', kind: 'quantum3d-research', status: 'completed', summary: 'Saved via Swagger UI', result: { fidelity: 0.99 } },
  '/env/settings': { defaultShots: 2048 },
  '/mcp': MCP_PRESETS.tools,
};

function renderRoutes(filter = '') {
  if (!SPEC) return;
  const q = filter.trim().toLowerCase();
  const byTag = new Map();
  for (const [p, methods] of Object.entries(SPEC.paths || {})) {
    for (const [verb, op] of Object.entries(methods)) {
      const tag = (op.tags && op.tags[0]) || 'General';
      if (q && !(p + ' ' + verb + ' ' + tag + ' ' + (op.summary || '')).toLowerCase().includes(q)) continue;
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push({ p, verb, op });
    }
  }
  routesEl.innerHTML = '';
  for (const [tag, list] of byTag.entries()) {
    const h = document.createElement('div');
    h.className = 'tag-head';
    h.innerHTML = '<span>' + tag + '</span><span class="pill">' + list.length + '</span>';
    routesEl.appendChild(h);
    for (const { p, verb, op } of list) {
      const d = document.createElement('details');
      d.className = 'op';
      const s = document.createElement('summary');
      s.innerHTML = '<span class="m m-' + verb + '">' + verb + '</span><span class="path">/api/public/v1' + p + '</span><span class="sum">' + (op.summary || '') + '</span>';
      d.appendChild(s);
      const body = document.createElement('div');
      body.className = 'op-body';
      const params = op.parameters || [];
      const paramInputs = {};
      for (const prm of params) {
        const lbl = document.createElement('label');
        lbl.textContent = prm.name + ' (' + prm.in + (prm.required ? ', required' : '') + ') — ' + (prm.description || '');
        const inp = document.createElement('input');
        inp.placeholder = prm.name;
        paramInputs[prm.name] = { prm, inp };
        lbl.appendChild(inp);
        body.appendChild(lbl);
      }
      let reqArea = null;
      if (op.requestBody) {
        const lbl = document.createElement('label');
        lbl.textContent = 'JSON Request Body';
        reqArea = document.createElement('textarea');
        reqArea.value = JSON.stringify(EXAMPLES[p] || {}, null, 2);
        lbl.appendChild(reqArea);
        body.appendChild(lbl);
      }
      const actions = document.createElement('div');
      actions.className = 'row';
      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'primary';
      runBtn.textContent = 'Try it out → Execute';
      const meta = document.createElement('span');
      meta.style.fontSize = '12px';
      const resPre = document.createElement('pre');
      resPre.style.display = 'none';
      const curlPre = document.createElement('pre');
      curlPre.style.display = 'none';
      runBtn.onclick = async () => {
        let target = '/api/public/v1' + p;
        const qs = new URLSearchParams();
        for (const [k, { prm, inp }] of Object.entries(paramInputs)) {
          const val = inp.value.trim();
          if (prm.in === 'path') target = target.replace('{' + k + '}', encodeURIComponent(val));
          else if (prm.in === 'query' && val) qs.set(k, val);
        }
        if ([...qs.keys()].length) target += '?' + qs.toString();
        const headers = {};
        if (getToken()) headers.Authorization = 'Bearer ' + getToken();
        const init = { method: verb.toUpperCase(), headers };
        if (reqArea) { headers['Content-Type'] = 'application/json'; init.body = reqArea.value; }
        curlPre.style.display = 'block';
        curlPre.textContent = 'curl -X ' + init.method + (getToken() ? ' -H "Authorization: Bearer <TOKEN>"' : '') + (reqArea ? " -H 'Content-Type: application/json' -d '" + reqArea.value.replace(/\s+/g, ' ') + "'" : '') + ' ' + location.origin + target;
        const t0 = performance.now();
        const r = await fetch(target, init);
        const txt = await r.text();
        meta.className = r.ok ? 'status-ok' : 'status-err';
        meta.textContent = 'HTTP ' + r.status + ' · ' + Math.round(performance.now() - t0) + ' ms';
        resPre.style.display = 'block';
        try { resPre.textContent = JSON.stringify(JSON.parse(txt), null, 2); } catch { resPre.textContent = txt; }
      };
      actions.append(runBtn, meta);
      body.append(actions, curlPre, resPre);
      d.appendChild(body);
      routesEl.appendChild(d);
    }
  }
}

document.getElementById('filterInput').oninput = (e) => renderRoutes(e.target.value);
fetch(SPEC_URL).then((r) => r.json()).then((spec) => { SPEC = spec; renderRoutes(); }).catch((e) => { routesEl.textContent = 'Failed to load OpenAPI spec: ' + e.message; });
</script>
</body>
</html>`;
}
