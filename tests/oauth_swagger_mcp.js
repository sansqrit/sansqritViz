/**
 * tests/oauth_swagger_mcp.js — End-to-end verification of:
 *   • OAuth 2.0 Server (Discovery, Client Credentials, Authorization Code + PKCE S256,
 *     Refresh Token rotation & reuse protection, Introspection, Revocation, Scope enforcement)
 *   • Full-Environment REST API v1 (Workspace, Runs, Settings, Telemetry, Scientific Sweeps, Workflows)
 *   • Offline Swagger UI (/swagger, /api/public/v1/docs) & OpenAPI 3.1 Spec
 *   • Streamable HTTP MCP (/mcp) with 20 Tools, 5 Resources & 4 Scientist Prompts
 *   • Scientist Campaign Studio analytics & LaTeX / BibTeX / Python publication exports
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { installV4 } from '../src/server/api_v4.js';
import { stopEngine, ENGINE_PATH } from '../src/server/engine.js';
import { computeCampaignStats, buildLatexTable, buildBibtex, buildPythonReproScript } from '../public/app/q3d/campaign_studio.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack || e.message}`); }
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-oauth-mcp-'));
const server = http.createServer((_req, res) => { res.writeHead(404); res.end('legacy'); });
const v4 = installV4(server, { ROOT: root, PUBLIC: path.resolve('public'), getBlocks: () => ({ BLOCKS: [], CATS: {} }) });

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}`;

async function req(method, url, { headers = {}, body = undefined, redirect = 'manual' } = {}) {
  const h = { ...headers };
  let payload;
  if (body !== undefined) {
    if (typeof body === 'string') payload = body;
    else { h['Content-Type'] = h['Content-Type'] || 'application/json'; payload = JSON.stringify(body); }
  }
  const r = await fetch(`${BASE}${url}`, { method, headers: h, body: payload, redirect });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html or empty */ }
  return { status: r.status, headers: r.headers, text, json };
}

try {
  // 1. OAuth Discovery & Swagger UI
  await check('OAuth 2.0 RFC 8414/9728 discovery metadata & offline Swagger UI load cleanly', async () => {
    const disc = await req('GET', '/.well-known/oauth-authorization-server');
    assert.equal(disc.status, 200);
    assert.ok(disc.json.token_endpoint.endsWith('/oauth/token'));
    assert.ok(disc.json.code_challenge_methods_supported.includes('S256'));

    const prm = await req('GET', '/.well-known/oauth-protected-resource');
    assert.equal(prm.status, 200);
    assert.ok(prm.json.resource.endsWith('/api/public/v1'));

    const swag = await req('GET', '/swagger');
    assert.equal(swag.status, 200);
    assert.match(swag.text, /Sansqrit Visual Swagger UI/);
    assert.ok(!/https?:\/\/cdn\./i.test(swag.text), 'Swagger UI must be 100% offline with zero CDNs');

    const docs = await req('GET', '/api/public/v1/docs');
    assert.equal(docs.status, 200);

    const spec = await req('GET', '/api/public/v1/openapi.json');
    assert.equal(spec.status, 200);
    assert.equal(spec.json.openapi, '3.1.0');
    assert.ok(spec.json.components.securitySchemes.oauth2);
    assert.ok(spec.json.paths['/lab/sweep']);
    assert.ok(spec.json.paths['/workspace/file']);
    assert.ok(spec.json.paths['/mcp']);
  });

  // 2. OAuth 2.0 Client Credentials + Scope Enforcement + Introspect + Revoke
  let fullJwt = '';
  let oauthClient = null;
  await check('OAuth 2.0 client_credentials issues signed HS256 JWT, enforces scopes, introspects & revokes', async () => {
    const made = await req('POST', '/api/v4/oauth/clients', {
      headers: { 'X-Sansqrit-Token': v4.TOKEN },
      body: {
        name: 'Research Bot',
        scopes: ['read', 'run', 'jobs', 'workspace:read', 'workspace:write', 'runs:read', 'runs:write', 'lab', 'workflows', 'settings:read', 'settings:write', 'mcp'],
        redirect_uris: [`${BASE}/swagger`],
      },
    });
    assert.equal(made.status, 200);
    oauthClient = made.json;
    assert.match(oauthClient.client_id, /^sqv_cid_/);
    assert.match(oauthClient.client_secret, /^sqv_csec_/);

    // Issue narrow read-only token via Basic Auth + form-urlencoded
    const basic = Buffer.from(`${oauthClient.client_id}:${oauthClient.client_secret}`).toString('base64');
    const roTok = await req('POST', '/oauth/token', {
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials&scope=read',
    });
    assert.equal(roTok.status, 200);
    assert.equal(roTok.json.token_type, 'Bearer');
    assert.equal(roTok.json.scope, 'read');

    const me = await req('GET', '/api/public/v1/auth/me', { headers: { Authorization: `Bearer ${roTok.json.access_token}` } });
    assert.equal(me.status, 200);
    assert.equal(me.json.authType, 'oauth_jwt');
    assert.deepEqual(me.json.scopes, ['read']);

    // Scope enforcement: read-only token MUST be refused with 403 on workspace write!
    const denied = await req('POST', '/api/public/v1/workspace/file', {
      headers: { Authorization: `Bearer ${roTok.json.access_token}` },
      body: { path: 'denied.txt', content: 'nope' },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, 'insufficient_scope');

    // Introspect active -> Revoke -> Introspect inactive -> 401 on API
    const intro1 = await req('POST', '/oauth/introspect', { body: { token: roTok.json.access_token } });
    assert.equal(intro1.json.active, true);
    const rev = await req('POST', '/oauth/revoke', { body: { token: roTok.json.access_token } });
    assert.equal(rev.json.revoked, true);
    const intro2 = await req('POST', '/oauth/introspect', { body: { token: roTok.json.access_token } });
    assert.equal(intro2.json.active, false);
    const afterRev = await req('GET', '/api/public/v1/auth/me', { headers: { Authorization: `Bearer ${roTok.json.access_token}` } });
    assert.equal(afterRev.status, 401);

    // Issue full-scope JWT for subsequent environment & MCP tests
    const fullTok = await req('POST', '/oauth/token', {
      body: { grant_type: 'client_credentials', client_id: oauthClient.client_id, client_secret: oauthClient.client_secret },
    });
    assert.equal(fullTok.status, 200);
    fullJwt = fullTok.json.access_token;
  });

  // 3. OAuth 2.0 Authorization Code + PKCE (S256) + Refresh Token Rotation
  await check('OAuth 2.0 authorization_code + PKCE (S256) and rotating refresh_token flow', async () => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const qs = new URLSearchParams({
      response_type: 'code', client_id: oauthClient.client_id, redirect_uri: `${BASE}/swagger`,
      scope: 'read run mcp', state: 'xyz123', code_challenge: challenge, code_challenge_method: 'S256',
    });
    const consent = await req('GET', `/oauth/authorize?${qs.toString()}`);
    assert.equal(consent.status, 200);
    const nonceMatch = consent.text.match(/name="nonce" value="([0-9a-f]+)"/);
    assert.ok(nonceMatch, 'Consent page must include CSRF nonce');

    const approved = await req('POST', '/oauth/authorize', {
      headers: { Accept: 'application/json' },
      body: { nonce: nonceMatch[1], decision: 'approve' },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.state, 'xyz123');
    const code = approved.json.code;

    // Wrong verifier must fail (and consumes one-time code, so re-issue for valid check)
    const badPkce = await req('POST', '/oauth/token', {
      body: { grant_type: 'authorization_code', client_id: oauthClient.client_id, client_secret: oauthClient.client_secret, code, redirect_uri: `${BASE}/swagger`, code_verifier: 'wrong_verifier' },
    });
    assert.equal(badPkce.status, 400);

    // Issue fresh code and exchange with valid PKCE verifier
    const consent2 = await req('GET', `/oauth/authorize?${qs.toString()}`);
    const nonce2 = consent2.text.match(/name="nonce" value="([0-9a-f]+)"/)[1];
    const approved2 = await req('POST', '/oauth/authorize', { headers: { Accept: 'application/json' }, body: { nonce: nonce2, decision: 'approve' } });
    const exchanged = await req('POST', '/oauth/token', {
      body: { grant_type: 'authorization_code', client_id: oauthClient.client_id, client_secret: oauthClient.client_secret, code: approved2.json.code, redirect_uri: `${BASE}/swagger`, code_verifier: verifier },
    });
    assert.equal(exchanged.status, 200);
    assert.ok(exchanged.json.access_token && exchanged.json.refresh_token);

    // Rotate refresh token
    const refreshed = await req('POST', '/oauth/token', {
      body: { grant_type: 'refresh_token', client_id: oauthClient.client_id, client_secret: oauthClient.client_secret, refresh_token: exchanged.json.refresh_token },
    });
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.json.refresh_token, exchanged.json.refresh_token);

    // Reusing old refresh token must fail
    const reused = await req('POST', '/oauth/token', {
      body: { grant_type: 'refresh_token', client_id: oauthClient.client_id, client_secret: oauthClient.client_secret, refresh_token: exchanged.json.refresh_token },
    });
    assert.equal(reused.status, 400);
  });

  // 4. Full-Environment REST API Control
  await check('Full-environment REST API controls telemetry, settings, workspace files, runs, workflows & Rust lab sweeps', async () => {
    const auth = { Authorization: `Bearer ${fullJwt}` };
    const st = await req('GET', '/api/public/v1/env/status', { headers: auth });
    assert.equal(st.status, 200);
    assert.ok(st.json.cpus >= 1 && st.json.workspaceFiles >= 1);

    const patched = await req('PATCH', '/api/public/v1/env/settings', { headers: auth, body: { defaultShots: 2048, labNote: 'OAuth verified' } });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.defaultShots, 2048);

    const written = await req('POST', '/api/public/v1/workspace/file', { headers: auth, body: { path: 'agent_exp/test.qasm', content: 'OPENQASM 3.0;\nqubit[1] q;\nh q[0];\n' } });
    assert.equal(written.status, 200);
    const readBack = await req('GET', '/api/public/v1/workspace/file?path=agent_exp/test.qasm', { headers: auth });
    assert.equal(readBack.status, 200);
    assert.match(readBack.json.content, /OPENQASM 3\.0/);
    const delFile = await req('DELETE', '/api/public/v1/workspace/file?path=agent_exp/test.qasm', { headers: auth });
    assert.equal(delFile.status, 200);
    assert.equal(delFile.json.ok, true);

    const savedRun = await req('POST', '/api/public/v1/runs', { headers: auth, body: { name: 'OAuth Bell Run', kind: 'quantum3d-research', status: 'completed', result: { fidelity: 0.998 } } });
    assert.equal(savedRun.status, 201);
    const gotRun = await req('GET', `/api/public/v1/runs/${savedRun.json.id}`, { headers: auth });
    assert.equal(gotRun.status, 200);
    assert.equal(gotRun.json.result.fidelity, 0.998);
    const delRun = await req('DELETE', `/api/public/v1/runs/${savedRun.json.id}`, { headers: auth });
    assert.equal(delRun.status, 200);

    const wfVal = await req('POST', '/api/public/v1/workflows/validate', { headers: auth, body: { process: { name: 'Empty', nodes: [], edges: [] } } });
    assert.equal(wfVal.status, 200);
    assert.ok(Array.isArray(wfVal.json.problems));

    if (fs.existsSync(ENGINE_PATH)) {
      const sweep = await req('POST', '/api/public/v1/lab/sweep', {
        headers: auth,
        body: {
          operation: 'density', parameter: 'noise.depolarizing', values: [0, 0.02, 0.05],
          baseArguments: { noise: { depolarizing: 0 }, circuit: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] } },
          metricPath: 'fidelity_to_ideal',
        },
      });
      assert.equal(sweep.status, 200);
      assert.equal(sweep.json.points.length, 3);
      assert.ok(sweep.json.points[0].y > sweep.json.points[2].y, 'Fidelity must decrease as noise increases');
      assert.ok(sweep.json.stats.slope < 0 && sweep.json.provenanceHash.startsWith('sha256:'));
    }
  });

  // 5. Streamable HTTP MCP (20 Tools + 5 Resources + 4 Prompts)
  await check('Streamable HTTP MCP (/mcp) exposes 20 tools, 5 resources, 4 prompts and runs live agent tool calls', async () => {
    const auth = { Authorization: `Bearer ${fullJwt}` };
    const disc = await req('GET', '/mcp');
    assert.equal(disc.status, 200);
    assert.equal(disc.json.transport, 'streamable-http');
    assert.equal(disc.json.tools.length, 20);

    const init = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } } });
    assert.equal(init.status, 200);
    assert.ok(init.json.result.capabilities.resources && init.json.result.capabilities.prompts);

    const listed = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} } });
    assert.equal(listed.json.result.tools.length, 20);

    const resources = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} } });
    assert.equal(resources.json.result.resources.length, 5);
    const readRes = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'sansqrit://env/status' } } });
    assert.equal(readRes.status, 200);
    assert.ok(JSON.parse(readRes.json.result.contents[0].text).cpus >= 1);

    const prompts = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 5, method: 'prompts/list', params: {} } });
    assert.equal(prompts.json.result.prompts.length, 4);
    const gotPrompt = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 6, method: 'prompts/get', params: { name: 'benchmark_molecule', arguments: { molecule: 'LiH' } } } });
    assert.match(gotPrompt.json.result.messages[0].content.text, /LiH/);

    // Live tool calls authenticated via OAuth JWT
    const who = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'auth_whoami', arguments: {} } } });
    assert.equal(who.json.result.isError, false);
    assert.equal(who.json.result.structuredContent.authType, 'oauth_jwt');

    const wWrite = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'workspace_write', arguments: { path: 'mcp/note.txt', content: 'from-mcp' } } } });
    assert.equal(wWrite.json.result.isError, false);
    const wRead = await req('POST', '/mcp', { headers: auth, body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'workspace_read', arguments: { path: 'mcp/note.txt' } } } });
    assert.equal(wRead.json.result.structuredContent.content, 'from-mcp');

    // Unauthenticated MCP tool call must refuse with 401 no_key
    const noAuth = await req('POST', '/mcp', { body: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'workspace_list', arguments: {} } } });
    assert.equal(noAuth.json.result.isError, true);
    assert.equal(noAuth.json.result.structuredContent.code, 'no_key');
  });

  // 6. Scientist Campaign Analytics & Publication Exporters
  await check('Scientist campaign stats, LaTeX table, BibTeX and Python repro script builders work accurately', () => {
    const rows = [{ x: 0, y: 1.0 }, { x: 0.05, y: 0.9 }, { x: 0.1, y: 0.8 }];
    const stats = computeCampaignStats(rows);
    assert.ok(Math.abs(stats.mean - 0.9) < 1e-9);
    assert.ok(Math.abs(stats.slope - (-2.0)) < 1e-9);
    assert.ok(Math.abs(stats.r2 - 1.0) < 1e-9);
    const camp = {
      mode: 'noise_sweep', title: 'Bell Noise Sweep', engineVersion: '4.0.0',
      provenanceHash: 'sha256:abcdef1234567890', completedAt: '2026-12-28T00:00:00Z',
      columns: [{ key: 'x', label: 'p' }, { key: 'y', label: 'Fidelity' }], rows,
    };
    const tex = buildLatexTable(camp);
    assert.ok(tex.includes('\\begin{tabular}') && tex.includes('Bell Noise Sweep'));
    const bib = buildBibtex(camp);
    assert.ok(bib.startsWith('@misc{sansqrit_noise_sweep_') && bib.includes('sha256:abcdef1234567890'));
    const py = buildPythonReproScript(camp);
    assert.ok(py.includes('/api/public/v1/lab/sweep') && py.includes('SQV_TOKEN'));
  });
} finally {
  server.close();
  await v4.stop();
  stopEngine();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(failed ? `\n${passed} passed, ${failed} failed` : `\nall ${passed} OAuth, Swagger, REST, MCP & Scientist Campaign checks passed`);
process.exitCode = failed ? 1 : 0;
