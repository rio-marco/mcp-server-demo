# Security

## Goals

1. Only authenticated, authorized callers can invoke tools.
2. Identity and tenant scope always come from a **verified token**, never client input.
3. A compromised session id cannot be used by a different principal.
4. Secrets never appear in logs or error responses.
5. Production misconfiguration fails closed.

## Authentication

- **JWT mode** (`AUTH_MODE=jwt`): tokens are verified with `jose` against the configured
  issuer, audience, expiration (plus optional max token age), clock tolerance, and an
  **asymmetric algorithm allowlist** (`RS*`, `PS*`, `ES*`, `EdDSA`). Symmetric algorithms
  are rejected at config load. Keys come from a JWKS URI or a pinned PEM public key.
- **Dev mode** (`AUTH_MODE=dev`): HS256 tokens minted by `npm run dev:token`. This mode is
  **rejected in production** by configuration validation.
- **Challenges**: unauthenticated `/mcp` requests return `401` with a RFC 6750
  `WWW-Authenticate: Bearer ... resource_metadata="..."` header.

## Authorization

- `Principal` carries effective permissions = union of role permissions, scope
  permissions, and valid explicit permission claims.
- Every tool call runs `authorizeToolCall` before execution: token expiry, permission
  presence, and write-vs-read consistency (write tools must require a write permission).
- Tools never accept identity parameters. Input schemas are `.strict()`; fields such as
  `userId`/`tenantId` are rejected, preventing identity smuggling.

## Tenant & user isolation

- All queries are scoped by `principal.tenantId` and `principal.userId` taken from the
  verified token (e.g. dashboard aggregation, report creation).
- Cross-tenant/cross-user helpers (`assertTenantAccess`, `assertUserAccess`) are available
  for future read tools.

## MCP session security

- Each session is bound to the principal that initialized it. Requests presenting a session
  id owned by another principal (or an unknown id) receive `404 SESSION_NOT_FOUND` — the
  same response, to avoid enumeration — and a denied audit event is recorded.
- A missing `Mcp-Session-Id` on a non-initialize request returns `400` (a client error),
  keeping `404` reserved for unknown, terminated, or foreign sessions.
- Concurrent sessions are capped globally (`MCP_MAX_SESSIONS`, default 1000) and per
  principal (`MCP_MAX_SESSIONS_PER_PRINCIPAL`, default 20). New initialize requests over a
  limit receive `429` before a transport is created.
- Idle sessions expire after `MCP_SESSION_TTL_MS`; sessions with an open server→client SSE
  stream are never reaped mid-stream. Sessions are removed when their transport closes
  (`transport.onclose`) and all sessions close on shutdown.
- JSON-RPC batch arrays are rejected with `400`, matching the 2025-06-18+ protocol.

## Origin & DNS rebinding

- `Origin` is enforced on `/mcp` by default. Browser requests must match `PUBLIC_BASE_URL`
  or an entry in `CORS_ALLOWED_ORIGINS`; any other Origin receives `403`. Requests without
  an `Origin` header (server-to-server MCP clients) are allowed.
- When `MCP_ALLOWED_HOSTS` is set, the SDK transport additionally enforces its Host/Origin
  allowlist and DNS-rebinding protection. `Host` matching includes the port, so configure it
  for the exact public authority (and account for `TRUST_PROXY` behind a proxy).

## Metrics endpoint

- Disabled by default. Set `METRICS_ENABLED=true` and a `METRICS_TOKEN` (min 16 characters)
  to expose `GET /metrics` in Prometheus text format.
- The endpoint always requires `Authorization: Bearer <METRICS_TOKEN>` and compares the
  token in constant time. When disabled, the route is not mounted (`404`).
- Labels are bounded: HTTP method/normalized route/status class, tool name/outcome, and
  auth/authz failure reason. Metrics never include tokens, user ids, tenant ids, raw URLs,
  or query strings.

## Input handling & limits

- Strict Zod validation on tool input **and** output.
- Separate JSON body limits: `REQUEST_BODY_LIMIT` (general) and `MCP_BODY_LIMIT` (MCP).
- Payload-too-large and malformed-JSON errors map to safe `413`/`400` envelopes.
- Listing tools cap page size at 100 and offset at 10 000, reject malformed cursors, and
  always scope queries to the caller's `(tenantId, userId)`.

## Rate limiting

- Global limiter on non-MCP routes keyed by normalized IP.
- Dedicated MCP limiter keyed by the **verified user id** (falls back to IP), applied after
  authentication and before MCP handling.

## Logging & auditing

- Pino redacts authorization/cookie headers and token/password/secret fields (including
  nested `*.field` paths).
- Tool calls produce audit records with `success` / `denied` / `error` outcomes, request
  id, principal, tool name, and non-sensitive metadata. Optional TTL via
  `AUDIT_LOG_RETENTION_DAYS`.
- Error responses expose only a stable code, public message, and request id — never stack
  traces or internal details.

## Production checklist

- `NODE_ENV=production`, `PUBLIC_BASE_URL` and OAuth/JWKS URLs are HTTPS.
- `AUTH_MODE=jwt` with `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ALGORITHMS`, and `JWT_JWKS_URI`
  or `JWT_PUBLIC_KEY_PEM`.
- `AUTH_JIT_PROVISION=false` unless intentional; provision users out-of-band.
- Set `MCP_ALLOWED_HOSTS` and `CORS_ALLOWED_ORIGINS` for the deployment domain.
- Configure `TRUST_PROXY` to match the proxy topology so rate limiting keys correctly.
- Keep `METRICS_ENABLED=false` unless scraping is required; if enabled, set a strong
  `METRICS_TOKEN`, restrict the endpoint at the network edge, and scrape over TLS.
- Tune `MCP_MAX_SESSIONS` / `MCP_MAX_SESSIONS_PER_PRINCIPAL` for your expected concurrency.
- Rotate and keep secrets out of source control; terminate TLS at the edge or app.
- Set `AUDIT_LOG_RETENTION_DAYS` to satisfy your retention policy.

## Outbound URL safety (SSRF)

`src/security/outboundUrl.ts` provides reusable URL validation for future outbound clients:
only `http`/`https` (optionally HTTPS-only), no URL credentials, optional host/port
allowlists, and rejection of loopback, private, link-local (including `169.254.169.254`),
CGNAT, multicast, reserved, IPv6 unique-local/link-local, and IPv4-mapped/transition
addresses after DNS resolution.

**This is not a complete SSRF solution and is not wired into any tool.** Before any tool or
MCP client fetches remote URLs, it must additionally:

- re-validate every redirect hop (block cross-host or private redirects),
- pin the validated IP for the actual connection to avoid DNS rebinding (validate-then-
  resolve is otherwise TOCTOU-prone),
- enforce connect/read timeouts, response-size limits, and allowed content types,
- never forward caller credentials or arbitrary headers to outbound hosts, and
- prefer an egress proxy/allowlist for untrusted destinations.

## Out of scope / follow-ups

- In-process sessions assume a single instance; add shared storage before scaling out.
- Revisit SSE POST responses and stream resumability (`Last-Event-ID`) if clients require
  them.
