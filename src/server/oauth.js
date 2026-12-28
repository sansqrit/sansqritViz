/**
 * src/server/oauth.js — Standards-compliant local OAuth 2.0 & Scoped Token Service.
 *
 * Pure Node.js (`node:crypto`, `node:fs`, `node:path`) — zero external dependencies.
 * Implements:
 *   • RFC 8414  OAuth 2.0 Authorization Server Metadata (`/.well-known/oauth-authorization-server`)
 *   • RFC 9728  Protected Resource Metadata (`/.well-known/oauth-protected-resource`) for MCP clients
 *   • RFC 6749  Grant types: `client_credentials`, `authorization_code`, `refresh_token`
 *   • RFC 7636  PKCE (`S256` & `plain`) on authorization code flow
 *   • RFC 7519  Compact HS256 JWT access tokens (`eyJ...`) with `jti`, `sub`, `client_id`, `scope`, `exp`, `iat`
 *   • RFC 7662  Token Introspection (`/oauth/introspect`)
 *   • RFC 7009  Token Revocation (`/oauth/revoke`) with refresh-token rotation
 *
 * Client secrets are stored exclusively as SHA-256 hashes (shown once on creation).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ALL_SCOPES = Object.freeze([
  'read', 'run', 'jobs',
  'workspace:read', 'workspace:write',
  'runs:read', 'runs:write',
  'lab', 'workflows',
  'settings:read', 'settings:write',
  'mcp', 'admin',
]);

export const SCOPE_DESCRIPTIONS = Object.freeze({
  read: 'List engine operations, read health and OpenAPI schemas',
  run: 'Execute synchronous Rust engine operations',
  jobs: 'Start, inspect, cancel and fetch async job artifacts',
  'workspace:read': 'List and read files in the workspace folder',
  'workspace:write': 'Create, edit and trash files in the workspace folder',
  'runs:read': 'List and read saved experiments and studies',
  'runs:write': 'Save or delete experiment run records',
  lab: 'Execute multi-point 3D Quantum Lab scientific parameter sweeps',
  workflows: 'Validate and execute BPMN / quantum workflows',
  'settings:read': 'Read non-secret environment status and settings',
  'settings:write': 'Update non-secret lab environment settings',
  mcp: 'Connect and invoke tools/resources/prompts over Streamable HTTP MCP',
  admin: 'Full administrative access (includes all scopes)',
});

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (str) => Buffer.from(String(str), 'base64url');
const sha256Hex = (val) => crypto.createHash('sha256').update(String(val)).digest('hex');
const sha256B64u = (val) => crypto.createHash('sha256').update(String(val)).digest('base64url');
const nowSec = () => Math.floor(Date.now() / 1000);
const safeEqualHex = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')); } catch { return false; }
};
const safeEqualStr = (a, b) => {
  const ba = Buffer.from(String(a || '')), bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};
const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function normalizeScopes(raw, fallback = ['read', 'run']) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,]+/).filter(Boolean);
  const valid = [...new Set(list.filter((s) => ALL_SCOPES.includes(s)))];
  return valid.length ? valid : [...fallback];
}

export function hasScope(granted = [], required = []) {
  const set = new Set(Array.isArray(granted) ? granted : String(granted || '').split(/\s+/).filter(Boolean));
  if (set.has('admin')) return true;
  const req = Array.isArray(required) ? required : [required];
  return req.every((r) => set.has(r));
}

export function createOAuthService({ dataDir, issuerFor = (host) => `http://${host}`, accessTtlSec = 3600, refreshTtlSec = 86400 * 14 } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const clientsFile = path.join(dataDir, 'oauth_clients.json');
  const keyFile = path.join(dataDir, 'oauth_signing.key');

  let signingKey;
  if (fs.existsSync(keyFile)) {
    signingKey = fs.readFileSync(keyFile, 'utf8').trim();
  } else {
    signingKey = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(keyFile, signingKey, { mode: 0o600 });
  }

  const readClients = () => { try { return JSON.parse(fs.readFileSync(clientsFile, 'utf8')); } catch { return { clients: [] }; } };
  const writeClients = (data) => fs.writeFileSync(clientsFile, JSON.stringify(data, null, 2));

  // Ephemeral authorization codes, consent nonces, refresh tokens, and revoked JTIs
  const authCodes = new Map();
  const consentNonces = new Map();
  const refreshTokens = new Map();
  const revokedJtis = new Map();

  function signJwt(payload) {
    const header = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const body = b64u(JSON.stringify(payload));
    const sig = crypto.createHmac('sha256', signingKey).update(`${header}.${body}`).digest('base64url');
    return `${header}.${body}.${sig}`;
  }

  function verifyJwt(token) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, s] = parts;
    const expected = crypto.createHmac('sha256', signingKey).update(`${h}.${p}`).digest('base64url');
    if (!safeEqualStr(s, expected)) return null;
    let payload;
    try { payload = JSON.parse(fromB64u(p).toString('utf8')); } catch { return null; }
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.exp === 'number' && payload.exp <= nowSec()) return null;
    if (payload.jti && revokedJtis.has(payload.jti)) return null;
    return payload;
  }

  function issueTokens({ clientId, sub, scopes, issuer, includeRefresh = true }) {
    const iat = nowSec();
    const exp = iat + accessTtlSec;
    const jti = `tok_${crypto.randomBytes(12).toString('hex')}`;
    const scopeStr = scopes.join(' ');
    const access_token = signJwt({ iss: issuer, sub, aud: 'sansqrit-visual-api', client_id: clientId, scope: scopeStr, scopes, iat, exp, jti });
    const out = { access_token, token_type: 'Bearer', expires_in: accessTtlSec, scope: scopeStr };
    if (includeRefresh) {
      const rt = `sqv_rt_${crypto.randomBytes(24).toString('hex')}`;
      refreshTokens.set(sha256Hex(rt), { clientId, sub, scopes, exp: iat + refreshTtlSec, used: false, jti });
      out.refresh_token = rt;
    }
    return out;
  }

  function listClients() {
    return readClients().clients.map(({ client_id, name, scopes, redirect_uris, grant_types, public: isPublic, created, lastUsed }) => ({
      client_id, name, scopes, redirect_uris, grant_types, public: Boolean(isPublic), created, lastUsed,
    }));
  }

  function createClient({ name = 'OAuth Client', scopes = ALL_SCOPES.filter((s) => s !== 'admin'), redirect_uris = [], grant_types = ['client_credentials', 'authorization_code', 'refresh_token'], isPublic = false } = {}) {
    const data = readClients();
    const client_id = `sqv_cid_${crypto.randomBytes(10).toString('hex')}`;
    const client_secret = isPublic ? null : `sqv_csec_${crypto.randomBytes(24).toString('hex')}`;
    const cleanScopes = normalizeScopes(scopes, ['read', 'run']);
    const cleanRedirects = (Array.isArray(redirect_uris) ? redirect_uris : String(redirect_uris || '').split(/[\n,]+/))
      .map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u));
    const cleanGrants = [...new Set((Array.isArray(grant_types) ? grant_types : ['client_credentials']).filter((g) => ['client_credentials', 'authorization_code', 'refresh_token'].includes(g)))];
    const row = {
      client_id,
      name: String(name || 'OAuth Client').slice(0, 120),
      secret_hash: client_secret ? sha256Hex(client_secret) : null,
      public: Boolean(isPublic),
      scopes: cleanScopes,
      redirect_uris: cleanRedirects.length ? cleanRedirects : ['http://localhost:3456/swagger', 'http://localhost:3000/swagger'],
      grant_types: cleanGrants.length ? cleanGrants : ['client_credentials'],
      created: new Date().toISOString(),
      lastUsed: null,
    };
    data.clients.push(row);
    writeClients(data);
    return {
      client_id,
      ...(client_secret ? { client_secret } : {}),
      name: row.name,
      scopes: row.scopes,
      redirect_uris: row.redirect_uris,
      grant_types: row.grant_types,
      public: row.public,
      created: row.created,
      note: client_secret ? 'Copy client_secret now; only its SHA-256 hash is stored.' : 'Public PKCE client (no secret).',
    };
  }

  function removeClient(clientId) {
    const data = readClients();
    const before = data.clients.length;
    data.clients = data.clients.filter((c) => c.client_id !== clientId);
    writeClients(data);
    return data.clients.length !== before;
  }

  function findClient(clientId) {
    return readClients().clients.find((c) => c.client_id === clientId) || null;
  }

  function authenticateClient(clientId, clientSecret, headers = {}) {
    let cid = clientId, csec = clientSecret;
    const auth = String(headers.authorization || '');
    if ((!cid || !csec) && auth.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx > 0) { cid = cid || decoded.slice(0, idx); csec = csec || decoded.slice(idx + 1); }
      } catch { /* ignore */ }
    }
    if (!cid) return null;
    const data = readClients();
    const row = data.clients.find((c) => c.client_id === cid);
    if (!row) return null;
    if (!row.public) {
      if (!csec || !row.secret_hash || !safeEqualHex(row.secret_hash, sha256Hex(csec))) return null;
    }
    row.lastUsed = new Date().toISOString();
    writeClients(data);
    return row;
  }

  function metadata(host) {
    const iss = issuerFor(host);
    return {
      issuer: iss,
      authorization_endpoint: `${iss}/oauth/authorize`,
      token_endpoint: `${iss}/oauth/token`,
      introspection_endpoint: `${iss}/oauth/introspect`,
      revocation_endpoint: `${iss}/oauth/revoke`,
      registration_endpoint: `${iss}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['client_credentials', 'authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
      code_challenge_methods_supported: ['S256', 'plain'],
      scopes_supported: [...ALL_SCOPES],
      service_documentation: `${iss}/swagger`,
    };
  }

  function protectedResourceMetadata(host) {
    const iss = issuerFor(host);
    return {
      resource: `${iss}/api/public/v1`,
      authorization_servers: [iss],
      bearer_methods_supported: ['header'],
      scopes_supported: [...ALL_SCOPES],
      resource_documentation: `${iss}/swagger`,
    };
  }

  function renderConsentHtml({ nonce, client, redirectUri, scopeList, state, codeChallenge, codeChallengeMethod }) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize ${escHtml(client.name)} — Sansqrit Visual OAuth 2.0</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
.card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;max-width:480px;width:100%;padding:24px;box-shadow:0 10px 30px rgba(15,23,42,.08)}
h1{font-size:18px;margin:0 0 8px}p{font-size:13px;color:#475569;line-height:1.5;margin:0 0 14px}
ul{margin:0 0 18px;padding-left:18px;font-size:13px;line-height:1.6}code{background:#f1f5f9;padding:1px 5px;border-radius:4px;font-size:12px}
.row{display:flex;gap:10px;justify-content:flex-end}button{padding:9px 16px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;font-weight:600}
button.primary{background:#2563eb;border-color:#2563eb;color:#fff}</style></head><body>
<div class="card"><h1>Authorize ${escHtml(client.name)}</h1>
<p>Client <code>${escHtml(client.client_id)}</code> requests OAuth 2.0 access to your local Sansqrit Visual environment.</p>
<p><strong>Requested scopes:</strong></p>
<ul>${scopeList.map((s) => `<li><code>${escHtml(s)}</code> — ${escHtml(SCOPE_DESCRIPTIONS[s] || s)}</li>`).join('')}</ul>
<form method="POST" action="/oauth/authorize">
<input type="hidden" name="nonce" value="${escHtml(nonce)}">
<input type="hidden" name="client_id" value="${escHtml(client.client_id)}">
<input type="hidden" name="redirect_uri" value="${escHtml(redirectUri)}">
<input type="hidden" name="scope" value="${escHtml(scopeList.join(' '))}">
<input type="hidden" name="state" value="${escHtml(state || '')}">
<input type="hidden" name="code_challenge" value="${escHtml(codeChallenge || '')}">
<input type="hidden" name="code_challenge_method" value="${escHtml(codeChallengeMethod || 'S256')}">
<div class="row"><button type="submit" name="decision" value="deny">Deny</button><button class="primary" type="submit" name="decision" value="approve">Approve &amp; Issue Code</button></div>
</form></div></body></html>`;
  }

  /**
   * Handle `/oauth/*` and `/.well-known/oauth-*` routes.
   * Returns `{ status, headers, body, isRaw }` or `null` if not handled.
   */
  function handle({ method, url, host = 'localhost:3000', headers = {}, body = {} }) {
    const [pathname, rawQuery = ''] = url.split('?');
    const query = new URLSearchParams(rawQuery);
    const iss = issuerFor(host);

    if (method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
      return { status: 200, body: metadata(host) };
    }
    if (method === 'GET' && pathname === '/.well-known/oauth-protected-resource') {
      return { status: 200, body: protectedResourceMetadata(host) };
    }

    if (pathname === '/oauth/authorize') {
      if (method === 'GET') {
        const clientId = query.get('client_id') || '';
        const redirectUri = query.get('redirect_uri') || '';
        const responseType = query.get('response_type') || 'code';
        const state = query.get('state') || '';
        const codeChallenge = query.get('code_challenge') || '';
        const codeChallengeMethod = query.get('code_challenge_method') || 'S256';
        const client = findClient(clientId);
        if (!client) return { status: 400, body: { error: 'invalid_client', error_description: 'Unknown client_id' } };
        if (responseType !== 'code') return { status: 400, body: { error: 'unsupported_response_type', error_description: 'Only response_type=code is supported' } };
        if (!redirectUri || !client.redirect_uris.includes(redirectUri)) {
          return { status: 400, body: { error: 'invalid_request', error_description: 'redirect_uri is not registered for this client' } };
        }
        const requested = normalizeScopes(query.get('scope') || client.scopes.join(' '), client.scopes)
          .filter((s) => hasScope(client.scopes, s));
        const nonce = crypto.randomBytes(16).toString('hex');
        consentNonces.set(nonce, { clientId, redirectUri, scopes: requested, state, codeChallenge, codeChallengeMethod, exp: nowSec() + 600 });
        return {
          status: 200,
          headers: { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store' },
          body: renderConsentHtml({ nonce, client, redirectUri, scopeList: requested, state, codeChallenge, codeChallengeMethod }),
          isRaw: true,
        };
      }
      if (method === 'POST') {
        const p = body || {};
        const record = p.nonce ? consentNonces.get(p.nonce) : null;
        if (!record || record.exp <= nowSec()) {
          return { status: 400, body: { error: 'invalid_request', error_description: 'Expired or invalid authorization consent nonce' } };
        }
        consentNonces.delete(p.nonce);
        const dest = new URL(record.redirectUri);
        if (p.decision !== 'approve') {
          dest.searchParams.set('error', 'access_denied');
          if (record.state) dest.searchParams.set('state', record.state);
          return { status: 302, headers: { Location: dest.toString() }, body: '', isRaw: true };
        }
        const code = `sqv_code_${crypto.randomBytes(20).toString('hex')}`;
        authCodes.set(code, {
          clientId: record.clientId, redirectUri: record.redirectUri, scopes: record.scopes,
          codeChallenge: record.codeChallenge, codeChallengeMethod: record.codeChallengeMethod,
          exp: nowSec() + 300,
        });
        dest.searchParams.set('code', code);
        if (record.state) dest.searchParams.set('state', record.state);
        if (String(headers.accept || '').includes('application/json')) {
          return { status: 200, body: { code, state: record.state, redirect_uri: dest.toString() } };
        }
        return { status: 302, headers: { Location: dest.toString() }, body: '', isRaw: true };
      }
    }

    if (method === 'POST' && pathname === '/oauth/token') {
      const p = body || {};
      const grant = String(p.grant_type || '');
      if (grant === 'client_credentials') {
        const client = authenticateClient(p.client_id, p.client_secret, headers);
        if (!client || client.public || !client.grant_types.includes('client_credentials')) {
          return { status: 401, body: { error: 'invalid_client', error_description: 'Invalid client credentials or grant_type not permitted' } };
        }
        const wanted = p.scope ? normalizeScopes(p.scope, []) : client.scopes;
        const allowed = wanted.filter((s) => hasScope(client.scopes, s));
        if (!allowed.length) return { status: 400, body: { error: 'invalid_scope', error_description: 'None of the requested scopes are allowed for this client' } };
        return { status: 200, body: issueTokens({ clientId: client.client_id, sub: `client:${client.client_id}`, scopes: allowed, issuer: iss, includeRefresh: false }) };
      }
      if (grant === 'authorization_code') {
        const code = String(p.code || '');
        const rec = authCodes.get(code);
        authCodes.delete(code);
        if (!rec || rec.exp <= nowSec()) return { status: 400, body: { error: 'invalid_grant', error_description: 'Invalid or expired authorization code' } };
        const client = authenticateClient(p.client_id || rec.clientId, p.client_secret, headers);
        if (!client || client.client_id !== rec.clientId) return { status: 401, body: { error: 'invalid_client', error_description: 'Client authentication failed' } };
        if (p.redirect_uri && p.redirect_uri !== rec.redirectUri) return { status: 400, body: { error: 'invalid_grant', error_description: 'redirect_uri mismatch' } };
        if (rec.codeChallenge) {
          const verifier = String(p.code_verifier || '');
          const computed = rec.codeChallengeMethod === 'plain' ? verifier : sha256B64u(verifier);
          if (!verifier || !safeEqualStr(computed, rec.codeChallenge)) {
            return { status: 400, body: { error: 'invalid_grant', error_description: 'PKCE code_verifier check failed' } };
          }
        }
        return { status: 200, body: issueTokens({ clientId: client.client_id, sub: `user:${client.name}`, scopes: rec.scopes, issuer: iss, includeRefresh: true }) };
      }
      if (grant === 'refresh_token') {
        const rawRt = String(p.refresh_token || '');
        const key = sha256Hex(rawRt);
        const rec = refreshTokens.get(key);
        if (!rec || rec.exp <= nowSec() || rec.used) {
          if (rec?.used && rec.jti) revokedJtis.set(rec.jti, nowSec() + accessTtlSec);
          return { status: 400, body: { error: 'invalid_grant', error_description: 'Invalid, expired, or already-rotated refresh_token' } };
        }
        const client = authenticateClient(p.client_id || rec.clientId, p.client_secret, headers);
        if (!client || client.client_id !== rec.clientId) return { status: 401, body: { error: 'invalid_client', error_description: 'Client authentication failed' } };
        rec.used = true;
        const wanted = p.scope ? normalizeScopes(p.scope, []).filter((s) => hasScope(rec.scopes, s)) : rec.scopes;
        return { status: 200, body: issueTokens({ clientId: client.client_id, sub: rec.sub, scopes: wanted.length ? wanted : rec.scopes, issuer: iss, includeRefresh: true }) };
      }
      return { status: 400, body: { error: 'unsupported_grant_type', error_description: 'Use client_credentials, authorization_code, or refresh_token' } };
    }

    if (method === 'POST' && pathname === '/oauth/introspect') {
      const token = String((body || {}).token || '');
      const jwt = verifyJwt(token);
      if (jwt) {
        return { status: 200, body: { active: true, sub: jwt.sub, client_id: jwt.client_id, scope: jwt.scope, scopes: jwt.scopes, exp: jwt.exp, iat: jwt.iat, jti: jwt.jti, token_type: 'Bearer' } };
      }
      const rt = refreshTokens.get(sha256Hex(token));
      if (rt && !rt.used && rt.exp > nowSec()) {
        return { status: 200, body: { active: true, sub: rt.sub, client_id: rt.clientId, scope: rt.scopes.join(' '), exp: rt.exp, token_type: 'refresh_token' } };
      }
      return { status: 200, body: { active: false } };
    }

    if (method === 'POST' && pathname === '/oauth/revoke') {
      const token = String((body || {}).token || '');
      const jwt = verifyJwt(token);
      if (jwt?.jti) revokedJtis.set(jwt.jti, jwt.exp || nowSec() + accessTtlSec);
      const rtKey = sha256Hex(token);
      if (refreshTokens.has(rtKey)) refreshTokens.delete(rtKey);
      return { status: 200, body: { revoked: true } };
    }

    return null;
  }

  return {
    ALL_SCOPES, SCOPE_DESCRIPTIONS,
    listClients, createClient, removeClient, findClient,
    verifyAccessToken: verifyJwt,
    metadata, protectedResourceMetadata,
    handle,
  };
}
