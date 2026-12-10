# Implementation Progress

## Status: Phases 1–5, 9A, and 10A–10E complete

| Phase | Scope                                                                                                                        | Status |
| ----- | ---------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1     | Project foundation: config, logging, database, models, errors, middleware, health, shutdown, bootstrap                       | Done   |
| 2     | Security & identity: token verification, dev tokens, OAuth metadata, auth middleware, authorization, user/audit services     | Done   |
| 3     | MCP server: tools, executor, MCP server factory, session manager, Streamable HTTP transport, app wiring                      | Done   |
| 4     | Documentation & hardening (this doc set, smoke test, dependency fix)                                                         | Done   |
| 5     | Pagination, SSRF URL utilities, metrics, and MCP protocol compatibility fixes (Origin, session status codes, batching, caps) | Done   |
| 9A    | Invoice MCP tools, paise calculations, ownership isolation, permissions, and demo client                                     | Done   |
| 10A   | Transport-neutral tool context and authenticated stdio transport                                                             | Done   |
| 10B   | Independent native HTTP and stdio wire interoperability and ownership tests                                                  | Done   |
| 10C   | External JWT issuer verification, principal mapping, and OAuth architecture review                                           | Done   |
| 10D   | Production network controls, layered abuse limits, readiness and graceful drain                                              | Done   |
| 10E   | Real-client interoperability smoke tests with Inspector, Node SDK client, and Python SDK client                              | Done   |

## Historical verification

The following records the last verification before the Phase 10 stdio work; rerun checks
after completing the current phase.

- `npm run typecheck` — clean
- `npm run lint` — clean
- `npm run format:check` — clean
- `npm test` — **98 tests / 14 files passing**
- `npm run build` — clean (`dist/`)
- End-to-end smoke (real `dist/index.js` + in-memory MongoDB, dev auth): initialize →
  tools/list → tools/call → session delete → SIGTERM, exited code 0

## What exists

### Foundation (Phase 1)

- `src/config` — typed, validated env config; fails closed in production.
- `src/logging` — Pino with redaction, AsyncLocalStorage request context.
- `src/database` — Mongoose connect/disconnect, readiness state, index management.
- `src/models` — `User`, `Report`, `AuditLog` (tenant-scoped, compound indexes).
- `src/middleware` — correlation id, HTTP access logs, helmet/CORS/Origin enforcement,
  rate limits, error envelope (`{ error: { code, message, requestId } }`).
- `src/server/health.ts`, `src/server/shutdown.ts` — liveness/readiness and graceful
  shutdown (drain + force-close + cleanup tasks).
- `src/app.ts`, `src/index.ts` — app composition and bootstrap.

### Security & identity (Phase 2)

- `src/auth/tokenVerifier.ts` — `jose`-based verification: issuer, audience, expiry,
  algorithm allowlist; maps claims to `Principal` (roles + scopes + explicit permissions).
- `src/auth/devToken.ts`, `scripts/dev-token.ts` — HS256 dev tokens, dev mode only.
- `src/auth/resourceMetadata.ts` — RFC 9728 metadata at
  `/.well-known/oauth-protected-resource[/mcp]` and RFC 6750 challenges.
- `src/auth/middleware.ts` — `authenticate` populates `req.auth`, `req.principal`, and
  `AuthInfo.extra` (`principal`, `requestId`, `ip`, `userAgent`).
- `src/authorization` — role/scope → permission policy and `authorizeToolCall`.
- `src/services` — JIT user provisioning/suspension checks; redacted audit persistence.

### MCP server (Phase 3)

- `src/tools/types.ts` — `defineTool` with strict Zod input/output validation.
- `src/tools/{getUserProfile,getDashboardStats,createReport,listReports}.ts` — four tools.
- `src/tools/index.ts` — registry; `src/tools/executor.ts` — authorize → validate/run →
  audit, returning safe `CallToolResult`s.
- `src/server/mcpServer.ts` — registers tools, reads `Principal` from `AuthInfo.extra`.
- `src/server/sessionManager.ts` — session lifecycle, principal-bound ownership, per-user
  and global caps, idle sweeper that respects active SSE streams, transport-close cleanup,
  `closeAll`.
- `src/transport/streamableHttp.ts` — POST/GET/DELETE `/mcp` with Origin enforcement, auth,
  per-user rate limiting, body limit, `isInitializeRequest` gating, session routing.

### Phase 5 additions

- `src/tools/listReports.ts` — cursor and offset pagination over report listings, max page
  size 100, max offset 10 000, strict cursor validation, ownership filters from the token.
- `src/security/outboundUrl.ts` — reusable, tested outbound URL validation (scheme,
  credentials, host/port allowlists, DNS resolution, private/reserved/link-local blocking).
  **Not wired into any tool**; see the SSRF caveats in `SECURITY.md`.
- `src/observability/metrics.ts` — dependency-free Prometheus registry (counters,
  histograms, gauge), bounded-cardinality HTTP/tool/auth/authz metrics, and a token-protected
  `/metrics` endpoint.
- MCP compatibility fixes: default-on `Origin` 403 guard, `400` for a missing
  `Mcp-Session-Id`, explicit rejection of JSON-RPC batches, `transport.onclose` cleanup,
  session caps, and SSE-aware idle reaping.

## Notable decisions

- TypeScript pinned to `~5.9.3` (typescript-eslint peer range `<6.1.0`).
- `vitest` uses `pool: "forks"` and `fileParallelism: false` (v5 removed `poolOptions`).
- `pino-http` imported as `{ pinoHttp }` for NodeNext type compatibility.
- `pino-pretty` added as a runtime dependency: development logging transport requires it,
  and it previously caused `npm run dev`/`start` to crash at startup.
- MCP sessions are created only for `initialize` requests. A missing `Mcp-Session-Id` on a
  non-initialize request returns `400`; unknown or foreign session ids return
  `404 SESSION_NOT_FOUND` (no enumeration).
- `Origin` is validated on `/mcp` by default: browser requests must match
  `PUBLIC_BASE_URL` or `CORS_ALLOWED_ORIGINS`, otherwise `403`. Requests without an
  `Origin` header (server-to-server MCP clients) are allowed.
- JSON-RPC batching is rejected with `400` to match the 2025-06-18+ protocol.
- Session limits: `MCP_MAX_SESSIONS` (global) and `MCP_MAX_SESSIONS_PER_PRINCIPAL`; new
  initialize requests beyond the limits receive `429`.
- The idle sweeper skips sessions with an open GET SSE stream.
- Metrics are off by default and require `METRICS_ENABLED=true` plus a `METRICS_TOKEN`
  (min 16 chars). Labels never include user ids, tenant ids, URLs, or tokens.
- Pagination cursors are opaque base64url values; they are validated strictly but not
  signed. Ownership is always enforced by the query, so a tampered cursor can only change
  the caller's own paging position.
- Outbound SSRF utilities are a building block, **not** a complete SSRF protection; a
  future MCP client must add redirect re-validation, IP pinning, timeouts, size limits, and
  an egress proxy.

## Known follow-ups

- Track and gate features on the negotiated protocol version per session (defensive).
- Decide whether to also support SSE POST responses (currently JSON-only).
- Document client expectations for non-resumable streams (`Last-Event-ID` not replayed).
- Write the v1 → v2 SDK migration plan before the v1 support window closes (~2027-01-27).
- Confirm `MCP_ALLOWED_HOSTS`/CORS/`trust proxy` interplay behind the production proxy.
- Optional persistence of MCP sessions if horizontal scaling is needed (manager is
  in-process).
- Activate the outbound HTTP guard only when a tool/client that fetches remote URLs exists.

## Phase 10

See [`PHASE10_UNIVERSAL_MCP.md`](PHASE10_UNIVERSAL_MCP.md) for the platform-independent MCP
roadmap. Phases 10A–10E add authenticated stdio, independent wire-level tests,
provider-neutral JWT verification, network hardening, and real-client interoperability while
reusing verified identity, authorization, validation, audit, and tool execution. OAuth
authorization-server implementation and multi-replica session/rate-limit infrastructure
remain planned.

## Phase 10D verification

- Network hardening covers exact Host allowlisting, explicit trusted proxy CIDRs, HTTPS for
  production MCP, header/body limits, method/content-type checks, layered rate limits, and
  per-principal POST concurrency caps.
- `/readyz` reports only database and static auth configuration status. Shutdown drains HTTP
  work/SSE up to its deadline before closing sessions/database; stdio waits for active tool
  calls up to its deadline.

## Phase 10E verification

- MCP Inspector CLI 2.17.0, Node SDK client 1.32.2, and official Python SDK 2.3.0 completed
  local HTTP/stdio interoperability checks; protocol version `2025-11-25` was observed.
- Invoice create/read/persisted retrieval and concurrent user/tenant/session-isolation checks
  passed against an in-memory MongoDB fixture.
- `npm test` — 145 tests across 21 files passed.
- `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, and
  `git diff --check` — passed.

## Phase 11A — Generic multi-server demo client

- Upgraded `demo-client/` to manage session-scoped remote Streamable HTTP connections, bearer credentials, tool discovery with pagination, refresh, disconnect, and removal.
- Added AI proposal and explicitly labeled non-AI manual schema form modes. Both validate against discovered schemas and issue session-bound one-time write confirmations before MCP tool execution.
- Added [GENERIC_MCP_CLIENT.md](GENERIC_MCP_CLIENT.md) with setup, authentication, discovery, execution, and limitations.
- Scope: OAuth and stdio remain unsupported; connection state is in-memory. This MVP is not production-ready.
