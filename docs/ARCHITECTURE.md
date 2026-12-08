# Architecture

## Overview

```
                         ┌──────────────────────────────────────────────┐
   MCP client ──HTTP───▶ │ Express / Streamable HTTP (src/app.ts)         │
   (Bearer JWT)          │                                                │
   MCP client ──stdio──▶ │ Local stdio entry point (src/stdio.ts)         │
   (verified JWT)        │                                                │
                         │  requestContext ─▶ Host/HTTPS guards             │
                         │       ─▶ metrics/logging/headers/global limiter  │
                         │       ─▶ CORS ─▶ /healthz,/readyz                │
                         │       ─▶ OAuth metadata ─▶ /metrics (opt-in)     │
                         │       ─▶ /mcp router                            │
                         │                     │                            │
                         │        ┌────────────┴─────────────┐             │
                         │        │ originGuard (403)         │            │
                         │        │ IP/auth failure limits   │            │
                         │        │ authenticate (JWT)        │            │
                         │        │ principal/op limits       │            │
                         │        │ JSON type + size checks   │            │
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

1. **Network guards**: Host is checked against the configured hostname allowlist. Production
   `/mcp` requests require TLS directly or an `X-Forwarded-Proto: https` value from an
   explicitly trusted proxy CIDR. Forwarded headers from other peers are ignored.
2. **Correlation, metrics, and logs**: assigns a safe request id, records bounded-cardinality
   metrics, and emits structured access logs without bodies or raw exception messages.
3. **Security headers and global limiter**: `helmet` plus an IP limiter that also covers CORS
   preflight and invalid requests; liveness/readiness have a narrow exemption.
4. **CORS and health**: browser origins are allowlisted; server-to-server clients may omit
   `Origin`. `/healthz`, `/readyz`, and RFC 9728 metadata are unauthenticated. `/metrics` is
   opt-in and bearer-token protected.
5. **`/mcp` router**: origin validation → per-IP/auth-failure limits → JWT authentication →
   principal limit → JSON content type/body checks → per-operation/tool limits → session
   routing. JSON-RPC batches, invalid methods, and missing session ids are rejected.
6. **Errors**: centralized handler returns a stable, non-sensitive envelope.

## MCP session lifecycle

- A `POST /mcp` **without** `Mcp-Session-Id` must be an `initialize` request; it creates a
  dedicated `McpServer` + `StreamableHTTPServerTransport` and records the owning principal.
- Subsequent `POST` (messages), `GET` (server→client SSE), and `DELETE` (terminate) requests
  must carry the session id and the **same** principal; otherwise `404 SESSION_NOT_FOUND`.
  A missing session id is a `400` client error.
- Sessions are capped globally and per principal; excess `initialize` requests get `429`.
  The manager also tracks in-flight initialization reservations so concurrent handshakes
  cannot exceed the caps.
- Authenticated POST requests have a per-principal concurrent cap. Long-lived GET SSE
  streams do not consume that cap and are counted once by request-based limiters, not per
  event. Authentication is verified on every HTTP request.
- The idle sweeper skips sessions with an open GET SSE stream, `transport.onclose` removes
  dead sessions immediately, and all sessions are closed during graceful shutdown.
- The manager is in-process; horizontal scaling would require a shared/persistent session
  strategy.
- Rate-limit storage is in-process as well, so replicas do not share counters.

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
- **stdio entry point** (`src/stdio.ts`) — verifies a configured bearer JWT, injects the
  principal into the shared tool context, and writes diagnostics only to stderr.
- **Server** (`src/server`) — MCP server factory, session manager, health, shutdown.
- **Tools** (`src/tools`) — registry, executor (auth → validate → run → audit), tools,
  pagination cursor helpers.
- **Services** (`src/services`) — persistence and provisioning logic.
- **Domain** (`src/models`) — Mongoose schemas and indexes.
- **Observability** (`src/observability`) — metrics registry, HTTP instrumentation, endpoint.
- **Network controls** — exact hostname allowlist, explicit proxy CIDRs, HTTPS enforcement,
  Node header cap, JSON media-type/body limits, and layered rate limits.
- **Outbound safety** (`src/security`) — reusable URL/SSRF validation utilities.
- **Cross-cutting** — config, logging, errors, middleware, auth, authorization.

## Data

- `User` — `(tenantId, externalId)` unique; roles/permissions/status; JIT provisionable.
- `Report` and `Invoice` — tenant/user scoped; invoices store financial amounts in integer
  paise. Both have compound indexes supporting scoped pagination.
- `AuditLog` — redacted tool/auth events with optional TTL retention.
