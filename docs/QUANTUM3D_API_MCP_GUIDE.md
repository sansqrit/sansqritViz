# 3D Quantum Lab, Campaigns, REST API v1, Swagger, OAuth 2.0 & MCP Guide

This reference documents the **3D Quantum Lab** (`#/quantum3d`), **Experiment Campaigns & Parameter Sweeps**, **Full-Environment REST API v1**, **Offline Swagger UI** (`/swagger`), **Local OAuth 2.0 & Scoped Tokens**, and **Model Context Protocol (MCP)** integration in Sansqrit Visual.

For interactive, chapter-by-chapter tutorials with animated SVG diagrams and self-check quizzes, open **Tutorials (`#/learn`) → 3D Lab, API & MCP** (Part 21, 24 chapters).

---

## 1. 3D Quantum Lab (`#/quantum3d`)

The 3D Quantum Lab provides eight interactive, real-time workspaces backed by both an in-browser exact statevector/density-matrix engine and the zero-crate native Rust engine (`sqv-engine`).

| Tab | What It Simulates | Highlights |
|---|---|---|
| **Research Studio** | Exact multi-qubit statevectors, density matrices, Lindblad noise, Bloch spheres, Q-spheres, partial-trace entanglement | 46 circuits, 32 unitary gates, 22 Lindblad noise models, `Subsystem (2q)` view, Bloch camera presets, CSV/JSON/SVG/HTML report export |
| **Advanced Studies** | 112 native Rust physics, QEC, chemistry, hardware, compilation, and verification studies | Organized across 11 research domains with live search filter, `<optgroup>` selector, and **Raw Rust JSON Override** |
| **Campaigns & Sweeps** | Reproducible 1D/2D parameter sweeps, Monte Carlo noise benchmarks, ablation runs | Fixed seeds, multi-backend comparison, JSON/CSV/LaTeX-table export, and full run provenance |
| **Atoms & Orbitals** | 3D hydrogenic & multi-electron wavefunctions $\psi_{n,\ell,m}(r,\theta,\phi)$ and superpositions | 16 hybrid/superposition presets, radial probability $4\pi r^2 |R_{n\ell}(r)|^2$, phase coloring, nodal plane slicing |
| **Bonding & MD** | Molecular orbitals, covalent/ionic bonding, and real-time molecular dynamics | 20 molecules, 8 reaction pathways, Lennard-Jones / Morse potential energy surfaces, temperature thermostat |
| **Gate Bench** | Interactive 3D optical/superconducting gate rail with custom add/edit/remove | 24 preset circuits, live per-step Bloch & statevector evolution, direct link to Circuit Composer |
| **Calibration & TDSE** | Hardware calibration telemetry & 1D/2D Time-Dependent Schrödinger Equation | 19 hardware profiles, 8 calibration sequences (Rabi, Ramsey, Hahn echo, CPMG, DRAG), 14 TDSE potentials (tunneling, double-well, harmonic, Stark, Kronig-Penney) |
| **Wigner & Scale Explorer** | Phase-space Wigner quasiprobability $W(x,p)$ & logarithmic scale dive | 12 Wigner states (Fock, coherent, squeezed, cat, GKP, binomial), continuous scale explorer from Planck length to observable universe |

---

## 2. Campaigns & Parameter Sweeps

Scientists can run reproducible parameter sweeps directly in `#/quantum3d` → **Campaigns & Sweeps** or programmatically via `POST /api/public/v1/campaigns/sweep`.

Supported sweep patterns:
- **1D sweeps**: Vary one parameter (e.g., depolarization rate $p \in [0, 0.15]$, rotation angle $\theta \in [0, 2\pi]$, temperature $T$, or shot count) across linear or log grids.
- **2D grids**: Sweep two parameters jointly (e.g., $T_1$ vs. $T_2$ or depth vs. gate error) to locate fault-tolerance thresholds.
- **Provenance**: Every run records the exact circuit, noise parameters, seed, timestamp, engine version, and summary statistics (mean, standard deviation, 95% confidence interval).

---

## 3. REST API v1 & Offline Swagger UI

All endpoints are served locally with zero external CDNs or third-party dependencies. Default port is `http://localhost:3000` (use `:3456` if `PORT=3456`).

- **Interactive Swagger UI**: `http://localhost:3000/swagger` (aliases: `/api-docs`, `/api/public/v1/docs`, `/api/public/v1/swagger`)
- **OpenAPI 3.1 Specification**: `GET /api/public/v1/openapi.json`
- **In-App Control Center**: `#/apidocs` (`API, OAuth & MCP` in the sidebar)

### Core Endpoint Groups

| Prefix / Route | Scope | Capabilities |
|---|---|---|
| `GET /api/public/v1/health`, `/openapi.json` | Public | Server/engine status, op count, discovery links, OpenAPI 3.1 schema |
| `GET /api/public/v1/auth/me` | Authenticated | Inspect active API key or OAuth 2.0 JWT identity, scopes & expiry |
| `GET /api/public/v1/operations?q=`, `POST /run` | `read`, `run` | List/search all native Rust ops and run synchronously |
| `GET`/`POST /api/public/v1/jobs`, `/{id}`, `/{id}/cancel`, `/{id}/artifact` | `jobs` / `run` / `read` | Start, poll, cancel, and fetch version-stamped async job artifacts |
| `POST /api/public/v1/lab/sweep` | `lab` / `run` | Multi-point native Rust parameter sweep (up to 64 points) with mean, std, 95% CI, slope, $R^2$ & SHA-256 provenance |
| `GET`/`POST`/`DELETE /api/public/v1/workspace`, `/workspace/file` | `workspace:read`, `workspace:write` | List, read, write (with `.history` snapshot), or trash workspace files |
| `GET`/`POST`/`DELETE /api/public/v1/runs`, `/runs/{id}` | `runs:read`, `runs:write` | List, persist, fetch, or delete saved research runs |
| `POST /api/public/v1/workflows/validate`, `/workflows/run` | `workflows` / `run` | Validate and execute BPMN / quantum workflows |
| `GET /api/public/v1/env/status`, `GET`/`PATCH /env/settings` | `settings:read`, `settings:write` | Telemetry and non-secret lab defaults (`theme`, `defaultShots`, `defaultSeed`, `labNote`) |
| `GET`/`POST /api/public/v1/mcp` | `mcp` (per-tool scope) | Streamable HTTP MCP alias (same as `/mcp`) |

---

## 4. Local OAuth 2.0 Server & Scoped Tokens

Sansqrit Visual ships a complete, offline RFC-compliant local OAuth 2.0 authorization server (`src/server/oauth.js`) so scripts, CI pipelines, and AI agents can authenticate cleanly with least-privilege scopes.

### Discovery & Endpoints
- `GET /.well-known/oauth-authorization-server` (RFC 8414)
- `GET /.well-known/oauth-protected-resource` (RFC 9728)
- `GET` / `POST /oauth/authorize` — Authorization Code + PKCE (`S256` / `plain`) consent flow
- `POST /oauth/token` — `client_credentials`, `authorization_code` + PKCE, and rotating `refresh_token`
- `POST /oauth/introspect` — Token inspection (RFC 7662)
- `POST /oauth/revoke` — Token revocation (RFC 7009)
- Client registration (browser session protected): create/revoke OAuth clients in `#/apidocs` or via `POST /api/v4/oauth/clients`
- Personal API keys (`sqv_...`): create via Settings → API keys, `#/apidocs`, or `node scripts/api_key.mjs create "my laptop"`

### Available Scopes (13)
`read`, `run`, `jobs`, `workspace:read`, `workspace:write`, `runs:read`, `runs:write`, `lab`, `workflows`, `settings:read`, `settings:write`, `mcp`, `admin`.

### Quick `client_credentials` Example

```bash
curl -s -X POST http://localhost:3000/oauth/token \
  -H "Content-Type: application/json" \
  -d '{"grant_type":"client_credentials","client_id":"<CLIENT_ID>","client_secret":"<CLIENT_SECRET>","scope":"read run lab workspace:read mcp"}'
```

---

## 5. Model Context Protocol (MCP) for LLMs & Autonomous Agents

Sansqrit Visual exposes **20 MCP tools** (7 core + 13 full-env), **5 MCP resources**, and **4 MCP prompts** over two transports (`src/server/mcp.js`, protocol `2025-06-18`):

1. **Streamable HTTP MCP**: `POST http://localhost:3000/mcp` (and `GET /mcp` for discovery; accepts `Authorization: Bearer <sqv_key_or_oauth_jwt>` or `X-API-Key`).
2. **Stdio MCP**: `node scripts/mcp_server.mjs --full` (or omit `--full` for the 7 core engine tools; pass `SQV_API_KEY` or `--key`).

### MCP Client Configuration Example (Stdio)

```json
{
  "mcpServers": {
    "sansqrit-visual": {
      "command": "node",
      "args": ["D:/sansqrit/sansqritViz/scripts/mcp_server.mjs", "--full"],
      "env": { "SQV_API_KEY": "sqv_<your_key>" }
    }
  }
}
```

### MCP Client Configuration Example (Streamable HTTP)

```json
{
  "mcpServers": {
    "sansqrit_http": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer <sqv_key_or_oauth_jwt>" }
    }
  }
}
```

### Related Documentation
- [ENGINE_API.md](ENGINE_API.md) — Complete native Rust engine op reference
- [UI_CONTRACT.md](UI_CONTRACT.md) — Frontend page & component contract
- [IBM_QUANTUM_STEP.md](IBM_QUANTUM_STEP.md) — Local hardware emulator & QPU dispatch architecture
