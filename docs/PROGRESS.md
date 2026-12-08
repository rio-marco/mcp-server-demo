# Implementation Progress

## Status: Phases 1–5 complete

| Phase | Scope                                                                                                                        | Status |
| ----- | ---------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1     | Project foundation: config, logging, database, models, errors, middleware, health, shutdown, bootstrap                       | Done   |
| 2     | Security & identity: token verification, dev tokens, OAuth metadata, auth middleware, authorization, user/audit services     | Done   |
| 3     | MCP server: tools, executor, MCP server factory, session manager, Streamable HTTP transport, app wiring                      | Done   |
| 4     | Documentation & hardening (this doc set, smoke test, dependency fix)                                                         | Done   |
| 5     | Pagination, SSRF URL utilities, metrics, and MCP protocol compatibility fixes (Origin, session status codes, batching, caps) | Done   |

## Verification (last run)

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
