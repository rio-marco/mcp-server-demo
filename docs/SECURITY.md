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
  are rejected at config load. Keys come from a JWKS URI or a pinned PEM public key. `nbf`
  is enforced by the JWT library. Remote JWKS refresh/caching is managed by `jose`.
- Optional `JWT_ROLE_MAPPINGS`, `JWT_SCOPE_MAPPINGS`, and
  `JWT_PERMISSION_MAPPINGS` map verified provider claim values to internal policy names.
  When a map is set, unmapped values are ignored; internal targets are validated during
  startup. When maps are omitted, legacy identity mapping is retained.
- The configured tenant claim and verified `sub` identify the account under the configured
  issuer. JIT provisioning is disabled by default in production; persisted suspended
  accounts are rejected when resolved.
- **Dev mode** (`AUTH_MODE=dev`): HS256 tokens minted by `npm run dev:token`. This mode is
  **rejected in production** by configuration validation.
- **Challenges**: unauthenticated `/mcp` requests return `401` with a RFC 6750
  `WWW-Authenticate: Bearer ... resource_metadata="..."` header.
- **stdio**: the local process transport requires `MCP_STDIO_ACCESS_TOKEN`, verifies it with
  the same configured JWT verifier, and uses the resulting principal for all calls in that
  process. Diagnostics are sent to stderr; stdout is protocol-only. This is local process
  authentication, not a public endpoint, and `AUTH_MODE=dev` must never be exposed over a
  network listener or tunnel.

## Authorization

- `Principal` carries effective permissions = union of role permissions, scope
  permissions, and valid explicit permission claims.
- Every tool call runs `authorizeToolCall` before execution: token expiry, permission
  presence, and write-vs-read consistency (write tools must require a write permission).
- Tools never accept identity parameters. Input schemas are `.strict()`; fields such as
  `userId`/`tenantId` are rejected, preventing identity smuggling.

The server is an OAuth-protected resource, not an authorization server. RFC 9728 Protected
Resource Metadata is published, but this repository does not issue tokens, publish
Authorization Server Metadata, register clients, run Authorization Code + PKCE, or manage
refresh tokens. Use a maintained external OAuth 2.1/OIDC provider; metadata advertisement
does not mean OAuth authorization is implemented here.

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

- `Host` is checked on all HTTP routes against the `PUBLIC_BASE_URL` hostname plus
  configured `MCP_ALLOWED_HOSTS` aliases. The Express guard does not rely on a forwarded
  host value; the transport also validates allowed Origins.
- `Origin` is enforced on `/mcp` by default. Browser requests must match `PUBLIC_BASE_URL`
  or an entry in `CORS_ALLOWED_ORIGINS`; any other Origin receives `403`. Requests without
  an `Origin` header (server-to-server MCP clients) are allowed.
- DNS-rebinding protection is always enabled. CORS never enables credentials or wildcard
  origins. Production MCP requests require HTTPS, either on the Node socket or through an
  `X-Forwarded-Proto: https` from a trusted proxy.
- `TRUST_PROXY` accepts explicit IP addresses/CIDRs only. Forwarded client/protocol headers
  from other peers do not affect Express's `req.ip` or `req.secure`. Configure the immediate
  proxy network narrowly and firewall Node to accept connections only from it.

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
- Node caps request headers with `HTTP_MAX_HEADER_SIZE_BYTES`; MCP POST requires JSON and is
  bounded by `MCP_BODY_LIMIT`. `REQUEST_BODY_LIMIT` is reserved for future general JSON
  endpoints.
- Payload-too-large and malformed-JSON errors map to safe `413`/`400` envelopes.
- Listing tools cap page size at 100 and offset at 10 000, reject malformed cursors, and
  always scope queries to the caller's `(tenantId, userId)`.

## Rate limiting

- Global IP limiter covers HTTP routes and preflight; health probes are exempt.
- MCP has a pre-authentication IP cap, a completed-401 failure counter, a verified
  tenant/user request cap, per-operation limits for initialize, `tools/list`, and
  `tools/call`, plus a lower cap for expensive tools. All windows are configurable.
- Per-principal concurrent POST calls are capped. Long-lived SSE GET connections are
  counted once on connect and never occupy POST concurrency slots.
- Rate-limit counters are in-process. Multiple replicas do not share counters.
- Stdio does not pass through HTTP rate-limit middleware. It is a local process interface;
  deployments must use MCP host and operating-system process controls to constrain local
  process abuse.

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
- Set `MCP_ALLOWED_HOSTS` and `CORS_ALLOWED_ORIGINS` for the deployment domain; CORS values
  must be explicit HTTPS origins, never `*`.
- For local development only, keep `HOST=127.0.0.1` with `AUTH_MODE=dev`. For a same-host
  reverse proxy use `HOST=127.0.0.1` with `AUTH_MODE=jwt`; for a separate proxy use a
  private interface and firewall the Node listener. Dev auth is restricted to loopback and
  must never be tunneled.
- Configure `TRUST_PROXY` with the immediate proxy IP/CIDR only. Nginx must overwrite
  `Host`, `X-Forwarded-For`, and `X-Forwarded-Proto` based on the connection.
- Set `MONGODB_URI` with TLS enabled and certificate verification intact; restrict database
  network access to app hosts. Tune the pool/selection timeout for the deployment.
- Align reverse-proxy body/header limits with `MCP_BODY_LIMIT` and
  `HTTP_MAX_HEADER_SIZE_BYTES`; disable proxy buffering for SSE.
- Keep `METRICS_ENABLED=false` unless scraping is required; if enabled, set a strong
  `METRICS_TOKEN`, restrict the endpoint at the network edge, and scrape over TLS.
- Tune `MCP_MAX_SESSIONS` / `MCP_MAX_SESSIONS_PER_PRINCIPAL` for your expected concurrency.
- Monitor auth failures, 429 rates, DB readiness, active sessions, and audit write errors.
- Rotate and keep secrets out of source control; terminate TLS at the HTTPS reverse proxy
  or use a separately reviewed TLS-terminating deployment in front of this HTTP listener.
- Set `AUDIT_LOG_RETENTION_DAYS` to satisfy your retention policy.

See [`PRODUCTION_DEPLOYMENT.md`](PRODUCTION_DEPLOYMENT.md) for provider-neutral reverse
proxy, Nginx, network, monitoring, and shutdown examples. These controls do not by themselves
establish production readiness; perform an environment-specific security review and load
test.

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
