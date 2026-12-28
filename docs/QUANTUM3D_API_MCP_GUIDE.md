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

All endpoints are served locally with zero external CDNs or third-party dependencies.

- **Interactive Swagger UI**: `http://localhost:3456/swagger` (also aliased at `/api/public/v1/docs`)
- **OpenAPI 3.1 Specification**: `GET /api/public/v1/openapi.json`
- **In-App Control Center**: `#/apidocs` (`API, OAuth & MCP` in the sidebar)

### Core Endpoint Groups

| Prefix | Scope | Capabilities |
|---|---|---|
| `/api/public/v1/health`, `/info` | Public | Server status, engine binary status, capabilities, OpenAPI link |
| `/api/public/v1/circuits/*` | `circuits:read`, `circuits:run` | Simulate OpenQASM / JSON circuits, inspect statevectors, density matrices, noise, Q-sphere, partial trace |
| `/api/public/v1/engine/*` | `engine:read`, `engine:run` | List all native Rust ops, inspect schemas, execute any of the 112+ native studies |
| `/api/public/v1/campaigns/*` | `campaigns:run` | Run reproducible 1D/2D parameter sweeps and export CSV/JSON/LaTeX tables |
| `/api/public/v1/flows/*` | `flows:read`, `flows:run` | List/search block catalog, execute Flow graphs, inspect examples |
| `/api/public/v1/workspace/*` | `workspace:read`, `workspace:write` | Read, save, and organize `.sq` / `.qasm` / `.json` files in the workspace |
| `/api/public/v1/settings` | `admin:settings` | Inspect and update local runtime settings |

---

## 4. Local OAuth 2.0 Server & Scoped Tokens

Sansqrit Visual ships a complete, offline RFC-compliant local OAuth 2.0 authorization server (`src/server/oauth.js`) so scripts, CI pipelines, and AI agents can authenticate cleanly with least-privilege scopes.

### Discovery & Endpoints
- `GET /.well-known/oauth-authorization-server` (RFC 8414)
- `GET /.well-known/oauth-protected-resource` (RFC 9728)
- `POST /oauth/register` — Dynamic Client Registration (RFC 7591)
- `GET /oauth/authorize` — Authorization Code + PKCE (`S256`) consent flow
- `POST /oauth/token` — `client_credentials`, `authorization_code` + PKCE, and rotating `refresh_token`
- `POST /oauth/introspect` — Token inspection (RFC 7662)
- `POST /oauth/revoke` — Token revocation (RFC 7009)
- `POST /api/public/v1/tokens` — Issue personal scoped API tokens (HS256 JWTs)

### Available Scopes (13)
`circuits:read`, `circuits:run`, `engine:read`, `engine:run`, `campaigns:run`, `flows:read`, `flows:run`, `workspace:read`, `workspace:write`, `mcp:read`, `mcp:call`, `tokens:manage`, `admin:settings`.

### Quick `client_credentials` Example

```bash
curl -s -X POST http://localhost:3456/oauth/token \
  -H "Content-Type: application/json" \
  -d '{"grant_type":"client_credentials","client_id":"<CLIENT_ID>","client_secret":"<CLIENT_SECRET>","scope":"circuits:run engine:run"}'
```

---

## 5. Model Context Protocol (MCP) for LLMs & Autonomous Agents

Sansqrit Visual exposes **20 MCP tools**, **5 MCP resources**, and **4 MCP prompts** over two transports (`src/server/mcp.js`):

1. **Streamable HTTP MCP**: `POST http://localhost:3456/mcp` (supports `Authorization: Bearer <token>` with `mcp:read` / `mcp:call` scopes, plus `DELETE /mcp` to close sessions).
2. **Stdio MCP**: `node src/server/mcp.js --full` (for Claude Desktop, Cursor, Antigravity, VS Code, or custom MCP clients).

### MCP Client Configuration Example (Stdio)

```json
{
  "mcpServers": {
    "sansqrit-visual": {
      "command": "node",
      "args": ["src/server/mcp.js", "--full"],
      "cwd": "D:/sansqrit/sansqritViz"
    }
  }
}
```

### Related Documentation
- [ENGINE_API.md](ENGINE_API.md) — Complete native Rust engine op reference
- [UI_CONTRACT.md](UI_CONTRACT.md) — Frontend page & component contract
- [IBM_QUANTUM_STEP.md](IBM_QUANTUM_STEP.md) — Local hardware emulator & QPU dispatch architecture
