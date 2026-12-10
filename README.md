# BAI MCP Server

A **transport-flexible MCP server** (Model Context Protocol) with Streamable HTTP and stdio
transports, built with Node.js, TypeScript, Express, MongoDB/Mongoose, Zod and Pino.

It is designed as a secure, testable foundation that can later be integrated into the
BAI Incubator platform. Identity is always derived from a **verified access token** —
never from tool arguments — and every tool call is authorized, validated and audited. The
Streamable HTTP ingress also applies request rate limits.

## Highlights

- **MCP transports** using the official `@modelcontextprotocol/sdk`: remote Streamable HTTP
  at `/mcp` and local stdio for compatible hosts,
  with per-session server instances, `Mcp-Session-Id` handling, default-on `Origin`
  validation, and per-user/global session caps.
- **JWT resource-server behavior**: JWT validation via `jose` (JWKS or pinned public key),
  RFC 9728 protected-resource metadata, and RFC 6750 `WWW-Authenticate` challenges. This
  project does not implement an OAuth authorization server.
- **Fail-closed security**: no symmetric algorithms in JWT mode, development auth is
  forbidden on public interfaces, sessions are bound to the principal that created them,
  and HTTP Host/Origin plus production HTTPS are enforced.
- **MCP tools**: profile, dashboard, report, and invoice operations with strict input/output
  schemas (unknown fields like `userId` are rejected) and cursor/offset pagination.
- **Tenant + user isolation** enforced in queries from the verified principal.
- **Structured logging** (Pino) with request correlation and secret redaction, plus a
  persistent **audit log** (with optional TTL retention).
- **Operational readiness**: `/healthz`, `/readyz`, bounded headers/bodies, IP/auth and
  per-principal operation limits, concurrent request caps, graceful drain, and an optional
  token-protected Prometheus `/metrics` endpoint.
- **Outbound URL safety utilities** for a future MCP client (scheme/credential/allowlist
  checks and private/reserved address blocking).

See [`docs/PHASE10_CLIENT_COMPATIBILITY.md`](docs/PHASE10_CLIENT_COMPATIBILITY.md) for
actual client results and [`docs/CLIENT_CONNECTION_GUIDE.md`](docs/CLIENT_CONNECTION_GUIDE.md)
for repeatable HTTP and stdio examples.

## Requirements

- Node.js **>= 20.19**
- MongoDB (local, container, or Atlas). Tests use `mongodb-memory-server` and need no
  external database.

## Quick start

```bash
npm install
cp .env.example .env          # edit values as needed
npm run dev                   # tsx watch on http://127.0.0.1:8080
```

Mint a local development token (only valid when `AUTH_MODE=dev` and the server is bound to loopback):

```bash
npm run dev:token -- --user=demo-user --tenant=demo-tenant --roles=analyst
```

Smoke test the MCP endpoint with the MCP Inspector or any Streamable HTTP client:

```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP, URL: http://127.0.0.1:8080/mcp
# Add header: Authorization: Bearer <token>
```



## Demo client

`demo-client/` provides a browser UI for connecting to MCP servers, discovering tools, and executing them. It supports:
- Natural Language Prompt mode with deterministic local planning (no OpenAI key or external AI API required)
- Manual Tool Calling mode, with schema-driven forms and explicit confirmation for write tools

The demo client manages MCP bearer credentials on the backend only (never in browser). See [`demo-client/README.md`](demo-client/README.md) and `demo-client/.env.example`.
## Scripts

| Script                            | Description                                   |
| --------------------------------- | --------------------------------------------- |
| `npm run dev`                     | Run with `tsx watch`                          |
| `npm run dev:stdio`               | Run the local stdio MCP server with `tsx`     |
| `npm run build`                   | Compile to `dist/` (TypeScript project build) |
| `npm start`                       | Run the compiled server                       |
| `npm run stdio`                   | Run the compiled local stdio MCP server       |
| `npm run typecheck`               | `tsc --noEmit`                                |
| `npm run lint` / `lint:fix`       | ESLint                                        |
| `npm run format` / `format:check` | Prettier                                      |
| `npm test`                        | Vitest (unit + integration)                   |
| `npm run test:coverage`           | Coverage report                               |
| `npm run dev:token`               | Mint a dev JWT (AUTH_MODE=dev only)           |

## MCP tools

| Tool                  | Access | Permission      | Purpose                                                        |
| --------------------- | ------ | --------------- | -------------------------------------------------------------- |
| `get_user_profile`    | read   | `profile:read`  | Profile of the authenticated user (JIT-provisioned if enabled) |
| `get_dashboard_stats` | read   | `stats:read`    | Report counts for the caller in the current tenant             |
| `create_report`       | write  | `report:write`  | Create a report owned by the caller                            |
| `list_reports`        | read   | `report:read`   | Paginated listing of the caller's reports (cursor or offset)   |
| `create_invoice`      | write  | `invoice:write` | Create a calculated DRAFT invoice for the caller               |
| `get_invoice`         | read   | `invoice:read`  | Retrieve one of the caller's invoices                          |
| `list_invoices`       | read   | `invoice:read`  | Paginated listing of the caller's invoices                     |

### Local stdio client configuration

The stdio server reads `MCP_STDIO_ACCESS_TOKEN`, verifies it with the configured JWT
verifier, and sends all diagnostics to stderr so stdout remains MCP protocol-only. Set the
same database and authentication environment used by the server. Example client launch:

```json
{
  "command": "node",
  "args": ["/absolute/path/to/mcp-server-demo/dist/stdio.js"],
  "env": {
    "MONGODB_URI": "mongodb://127.0.0.1:27017/bai_mcp",
    "PUBLIC_BASE_URL": "http://127.0.0.1:8080",
    "AUTH_MODE": "dev",
    "DEV_AUTH_JWT_SECRET": "replace-with-a-random-local-secret-of-32-or-more-characters",
    "DEV_AUTH_ISSUER": "bai-dev-issuer",
    "DEV_AUTH_AUDIENCE": "http://127.0.0.1:8080",
    "MCP_STDIO_ACCESS_TOKEN": "replace-with-a-short-lived-token"
  }
}
```

Mint a local token with `npm run dev:token -- --user=demo-user --tenant=demo-tenant --roles=analyst`.
Never expose dev authentication through a network listener or tunnel.

See [`docs/API.md`](docs/API.md) for schemas and [`docs/SECURITY.md`](docs/SECURITY.md) for
the security model.

## Configuration

All configuration is environment-based; see [`.env.example`](.env.example) for the full,
annotated list. Important groups:

- **Runtime**: `NODE_ENV`, `HOST`, `PORT`, `LOG_LEVEL`, `PUBLIC_BASE_URL`
- **Database**: `MONGODB_URI`, `MONGODB_DB_NAME`, `MONGODB_MAX_POOL_SIZE`,
  `MONGODB_SERVER_SELECTION_TIMEOUT_MS`
- **Auth**: `AUTH_MODE` (`jwt`|`dev`), `JWT_*`, `DEV_AUTH_*`, `OAUTH_*`, `AUTH_JIT_PROVISION`
- **stdio auth**: `MCP_STDIO_ACCESS_TOKEN` (verified JWT supplied to the local process)
- **Security**: `CORS_ALLOWED_ORIGINS`, explicit proxy CIDRs in `TRUST_PROXY`,
  `HTTP_MAX_HEADER_SIZE_BYTES`, `*_BODY_LIMIT`, `*_RATE_LIMIT_*`,
  `MCP_ALLOWED_HOSTS`, `MCP_MAX_SESSIONS`, and request/session concurrency limits
- **Metrics**: `METRICS_ENABLED`, `METRICS_TOKEN` (required when enabled, min 16 chars)
- **Audit**: `AUDIT_LOG_RETENTION_DAYS`

Production refuses to start with `AUTH_MODE=dev`, missing JWKS/public key, non-HTTPS
public URLs, unencrypted MongoDB URIs, public-interface dev binds, or symmetric signing
algorithms. See [`docs/PRODUCTION_DEPLOYMENT.md`](docs/PRODUCTION_DEPLOYMENT.md) for HTTPS
reverse proxy, Nginx, firewall, monitoring, and shutdown guidance. Passing these checks and
tests does not certify a deployment as production-ready.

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
  models/             User, Report, Invoice, AuditLog
  observability/      metrics registry, HTTP instrumentation, /metrics endpoint
  security/           outbound URL / SSRF validation utilities (not yet wired)
  server/             health, shutdown, MCP server factory, session manager
  services/           user provisioning, audit persistence
  tools/              tool registry, executor, tool implementations, pagination
  transport/          MCP Streamable HTTP router
  stdio.ts            authenticated MCP stdio entry point
tests/
  unit/               config, token verification, authorization, serialization, SSRF
  integration/        health, shutdown, auth, OAuth metadata, services, MCP, metrics
```

## Testing

```bash
npm test              # unit + integration tests
npm run test:coverage
```

Integration tests spin up the real Express app and an in-memory MongoDB, and drive the
MCP endpoint with the official SDK client (session lifecycle, auth, isolation, pagination,
session caps, Origin enforcement, rate limiting, ownership, metrics).

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — components and request/session flow
- [`docs/SECURITY.md`](docs/SECURITY.md) — threat model and controls
- [`docs/PRODUCTION_DEPLOYMENT.md`](docs/PRODUCTION_DEPLOYMENT.md) — provider-neutral deployment guidance
- [`docs/API.md`](docs/API.md) — HTTP + MCP tool reference
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — conventions and how to add a tool
- [`docs/MCP-COMPATIBILITY-AUDIT.md`](docs/MCP-COMPATIBILITY-AUDIT.md) — protocol audit and fixes
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — implementation status and roadmap
- [`docs/PHASE10_UNIVERSAL_MCP.md`](docs/PHASE10_UNIVERSAL_MCP.md) — platform-independent
  transport roadmap
