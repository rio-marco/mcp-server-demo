# Architecture

## Overview

```
                         ┌──────────────────────────────────────────────┐
   MCP client  ──HTTP──▶ │ Express app (src/app.ts)                       │
   (Bearer JWT)          │                                                │
                         │  requestContext ─▶ metrics ─▶ httpLogger        │
                         │       ─▶ security ─▶ CORS ─▶ /healthz,/readyz   │
                         │       ─▶ OAuth metadata ─▶ /metrics (opt-in)     │
                         │       ─▶ /mcp router                            │
                         │                     │                            │
                         │        ┌────────────┴─────────────┐             │
                         │        │ originGuard (403)         │            │
                         │        │ authenticate (JWT)        │            │
                         │        │ mcpRateLimiter (per user) │            │
                         │        │ express.json (body limit) │            │
                         │        └────────────┬─────────────┘             │
                         │                     ▼                            │
                         │        McpSessionManager (in-process)            │
                         │          │ caps: per-user + global               │
                         │          │ initialize → new McpServer+transport │
                         │          │ existing  → route to session         │
                         │          ▼                                       │
                         │        McpServer.registerTool → executeTool      │
                         │                     │                            │
                         │        authorizeToolCall ─▶ tool.execute          │
                         │                     │  (Zod in/out validation) │
                         │                     └─▶ services (User/Report/   │
                         │                          AuditLog via Mongoose) │
                         │                     └─▶ metrics (tool outcome)   │
                         └──────────────────────────────────────────────┘
```

## Request pipeline

1. **Correlation & logging** (`requestContext`, `httpLogger`): assigns a request id, opens
   an AsyncLocalStorage logger context, and emits structured access logs with redaction.
2. **Metrics** (`metricsMiddleware`): records bounded-cardinality request counts and
   durations; tool/auth/authz signals are recorded at their decision points.
3. **Security headers & CORS**: `helmet` and a strict CORS policy (server-to-server clients
   without an `Origin` are allowed; browser origins must be allow-listed).
4. **Health & metadata**: `/healthz`, `/readyz`, and RFC 9728 metadata are unauthenticated.
   `/metrics` is mounted only when metrics are enabled and requires a bearer token.
5. **`/mcp` router**: `originGuard` (403 for a disallowed browser Origin) →
   `authenticate` → `mcpRateLimiter` → `express.json({ limit })`, then session creation or
   routing. JSON-RPC batches and missing session ids are rejected with `400`.
6. **Global rate limit** applies to non-MCP routes (mounted after `/mcp`).
7. **Errors**: centralized handler returns a stable, non-sensitive envelope.

## MCP session lifecycle

- A `POST /mcp` **without** `Mcp-Session-Id` must be an `initialize` request; it creates a
  dedicated `McpServer` + `StreamableHTTPServerTransport` and records the owning principal.
- Subsequent `POST` (messages), `GET` (server→client SSE), and `DELETE` (terminate) requests
  must carry the session id and the **same** principal; otherwise `404 SESSION_NOT_FOUND`.
  A missing session id is a `400` client error.
- Sessions are capped globally and per principal; excess `initialize` requests get `429`.
  The manager also tracks in-flight initialization reservations so concurrent handshakes
  cannot exceed the caps.
- The idle sweeper skips sessions with an open GET SSE stream, `transport.onclose` removes
  dead sessions immediately, and all sessions are closed during graceful shutdown.
- The manager is in-process; horizontal scaling would require a shared/persistent session
  strategy.

## Pagination

- List-style tools use opaque cursors (base64url JSON with a version, `createdAt`, and
  `_id`), sorted by `createdAt`/`_id` descending for a stable order. Offset paging is also
  accepted for small offsets. Page size is capped at 100 and offset at 10 000.
- Cursors are validated structurally (never trusted blindly) and queries are always scoped
  to the caller's `(tenantId, userId)`, so a tampered cursor cannot change ownership.

## Observability

- `src/observability/metrics.ts` implements a small dependency-free Prometheus registry.
- Metrics cover HTTP requests/durations, tool calls/durations by outcome, authentication and
  authorization failures, and active MCP sessions. Label cardinality is deliberately bounded
  and excludes identity, URLs, and secrets.
- The `/metrics` endpoint is opt-in (`METRICS_ENABLED`) and token-protected
  (`METRICS_TOKEN`), with constant-time comparison.

## Identity model

- `Principal` (`src/types/principal.ts`) is built only from verified token claims:
  subject (`userId`), tenant claim, roles, scopes, and derived effective permissions.
- `authenticate` attaches `req.principal` and an MCP `AuthInfo` whose `extra` carries the
  principal plus request metadata. Tools read the principal from `AuthInfo.extra` with a
  runtime shape check and fail closed if absent.
- Authorization is centralized in `authorizeToolCall` (permission + write-mode checks +
  token expiry). Effective permissions are the union of role, scope, and explicit grants.

## Layers

- **Transport** (`src/transport`) — protocol edge only.
- **Server** (`src/server`) — MCP server factory, session manager, health, shutdown.
- **Tools** (`src/tools`) — registry, executor (auth → validate → run → audit), tools,
  pagination cursor helpers.
- **Services** (`src/services`) — persistence and provisioning logic.
- **Domain** (`src/models`) — Mongoose schemas and indexes.
- **Observability** (`src/observability`) — metrics registry, HTTP instrumentation, endpoint.
- **Outbound safety** (`src/security`) — reusable URL/SSRF validation utilities.
- **Cross-cutting** — config, logging, errors, middleware, auth, authorization.

## Data

- `User` — `(tenantId, externalId)` unique; roles/permissions/status; JIT provisionable.
- `Report` — tenant/user scoped, status/category/priority, timestamps and indexes, including
  a `(tenantId, userId, createdAt, _id)` index for stable pagination.
- `AuditLog` — redacted tool/auth events with optional TTL retention.
