# BAI MCP Server

A production-oriented **remote MCP server** (Model Context Protocol, Streamable HTTP
transport) built with Node.js, TypeScript, Express, MongoDB/Mongoose, Zod and Pino.

It is designed as a secure, testable foundation that can later be integrated into the
BAI Incubator platform. Identity is always derived from a **verified access token** —
never from tool arguments — and every tool call is authorized, validated, audited and
rate-limited.

## Highlights

- **Streamable HTTP MCP endpoint** at `/mcp` using the official `@modelcontextprotocol/sdk`,
  with per-session server instances, `Mcp-Session-Id` handling, default-on `Origin`
  validation, and per-user/global session caps.
- **OAuth 2.1 resource server** behavior: JWT validation via `jose` (JWKS or pinned public
  key), RFC 9728 protected-resource metadata, and RFC 6750 `WWW-Authenticate` challenges.
- **Fail-closed security**: no symmetric algorithms in JWT mode, development auth is
  forbidden in production, sessions are bound to the principal that created them.
- **Four example tools**: `get_user_profile`, `get_dashboard_stats`, `create_report`,
  `list_reports`, with strict input/output schemas (unknown fields like `userId` are
  rejected) and cursor/offset pagination.
- **Tenant + user isolation** enforced in queries from the verified principal.
- **Structured logging** (Pino) with request correlation and secret redaction, plus a
  persistent **audit log** (with optional TTL retention).
- **Operational readiness**: `/healthz`, `/readyz`, rate limiting, graceful shutdown that
  drains and closes MCP sessions, and an optional token-protected Prometheus `/metrics`
  endpoint.
- **Outbound URL safety utilities** for a future MCP client (scheme/credential/allowlist
  checks and private/reserved address blocking).

## Requirements

- Node.js **>= 20.19**
- MongoDB (local, container, or Atlas). Tests use `mongodb-memory-server` and need no
  external database.

## Quick start

```bash
npm install
cp .env.example .env          # edit values as needed
npm run dev                   # tsx watch on http://localhost:8080
```

Mint a local development token (only valid when `AUTH_MODE=dev`):

```bash
npm run dev:token -- --user=demo-user --tenant=demo-tenant --roles=analyst
```

Smoke test the MCP endpoint with the MCP Inspector or any Streamable HTTP client:

```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP, URL: http://localhost:8080/mcp
# Add header: Authorization: Bearer <token>
```

## Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Run with `tsx watch` |
| `npm run build` | Compile to `dist/` (TypeScript project build) |
| `npm start` | Run the compiled server |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` / `lint:fix` | ESLint |
| `npm run format` / `format:check` | Prettier |
| `npm test` | Vitest (unit + integration) |
| `npm run test:coverage` | Coverage report |
| `npm run dev:token` | Mint a dev JWT (AUTH_MODE=dev only) |

## MCP tools

| Tool | Access | Permission | Purpose |
| --- | --- | --- | --- |
| `get_user_profile` | read | `profile:read` | Profile of the authenticated user (JIT-provisioned if enabled) |
| `get_dashboard_stats` | read | `stats:read` | Report counts for the caller in the current tenant |
| `create_report` | write | `report:write` | Create a report owned by the caller |
| `list_reports` | read | `report:read` | Paginated listing of the caller's reports (cursor or offset) |

See [`docs/API.md`](docs/API.md) for schemas and [`docs/SECURITY.md`](docs/SECURITY.md) for
the security model.

## Configuration

All configuration is environment-based; see [`.env.example`](.env.example) for the full,
annotated list. Important groups:

- **Runtime**: `NODE_ENV`, `HOST`, `PORT`, `LOG_LEVEL`, `PUBLIC_BASE_URL`
- **Database**: `MONGODB_URI`, `MONGODB_DB_NAME`
- **Auth**: `AUTH_MODE` (`jwt`|`dev`), `JWT_*`, `DEV_AUTH_*`, `OAUTH_*`, `AUTH_JIT_PROVISION`
- **Security**: `CORS_ALLOWED_ORIGINS`, `TRUST_PROXY`, `*_BODY_LIMIT`, `*_RATE_LIMIT_*`,
  `MCP_SESSION_TTL_MS`, `MCP_ALLOWED_HOSTS`, `MCP_MAX_SESSIONS`,
  `MCP_MAX_SESSIONS_PER_PRINCIPAL`
- **Metrics**: `METRICS_ENABLED`, `METRICS_TOKEN` (required when enabled, min 16 chars)
- **Audit**: `AUDIT_LOG_RETENTION_DAYS`

Production refuses to start with `AUTH_MODE=dev`, missing JWKS/public key, non-HTTPS
public URLs, or symmetric signing algorithms.

## Project structure

```
src/
  app.ts              Express composition
  index.ts            bootstrap + graceful shutdown
  auth/               token verification, dev tokens, OAuth resource metadata
  authorization/      role/scope -> permission policy, tool authorization
  config/             typed, validated environment configuration
  database/           Mongoose connection + index management
  logging/            Pino factory, request context (AsyncLocalStorage), redaction
  middleware/         request context, access logs, security headers, errors
  models/             User, Report, AuditLog
  observability/      metrics registry, HTTP instrumentation, /metrics endpoint
  security/           outbound URL / SSRF validation utilities (not yet wired)
  server/             health, shutdown, MCP server factory, session manager
  services/           user provisioning, audit persistence
  tools/              tool registry, executor, tool implementations, pagination
  transport/          MCP Streamable HTTP router
tests/
  unit/               config, token verification, authorization, serialization, SSRF
  integration/        health, shutdown, auth, OAuth metadata, services, MCP, metrics
```

## Testing

```bash
npm test              # 98 tests / 14 files
npm run test:coverage
```

Integration tests spin up the real Express app and an in-memory MongoDB, and drive the
MCP endpoint with the official SDK client (session lifecycle, auth, isolation, pagination,
session caps, Origin enforcement, rate limiting, ownership, metrics).

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — components and request/session flow
- [`docs/SECURITY.md`](docs/SECURITY.md) — threat model and controls
- [`docs/API.md`](docs/API.md) — HTTP + MCP tool reference
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — conventions and how to add a tool
- [`docs/MCP-COMPATIBILITY-AUDIT.md`](docs/MCP-COMPATIBILITY-AUDIT.md) — protocol audit and fixes
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — implementation status and roadmap
