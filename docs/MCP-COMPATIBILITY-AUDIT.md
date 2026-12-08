# MCP Protocol Compatibility Audit

Status: **P0/P1 findings fixed in Phase 5.** Remaining P2 items are tracked as follow-ups.
Audit date: 2026-12-08.

## Scope & method

- Inspected the installed SDK source (`node_modules/@modelcontextprotocol/sdk`) and its
  README/package metadata.
- Compared behavior against the official **MCP 2025-11-25** specification: Transports,
  Lifecycle, and Security Best Practices.
- Reviewed `src/transport/streamableHttp.ts`, `src/server/sessionManager.ts`,
  `src/server/mcpServer.ts`, plus the auth middleware that produces `AuthInfo`.
- Verified behavior with the existing integration tests and a real-process smoke run.

## SDK facts

| Item                                                  | Value                                                                                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Package                                               | `@modelcontextprotocol/sdk`                                                                                                          |
| Installed / latest on npm                             | **1.32.2** (`dist-tags.latest = 1.32.2`)                                                                                             |
| Line                                                  | **v1.x maintenance line**; implements spec **up to 2025-11-25**                                                                      |
| `LATEST_PROTOCOL_VERSION`                             | `2025-11-25`                                                                                                                         |
| `SUPPORTED_PROTOCOL_VERSIONS`                         | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, `2024-10-07`                                                                 |
| `DEFAULT_NEGOTIATED_PROTOCOL_VERSION` (header absent) | `2025-03-26`                                                                                                                         |
| Node engines                                          | `>=18` (project requires `>=20.19`)                                                                                                  |
| Future spec                                           | **2026-07-28** is supported only by the **v2** packages `@modelcontextprotocol/server` + `@modelcontextprotocol/client`, not by v1.x |
| v1 support window                                     | “at least six months after the v2 release (2026-07-27)” ⇒ earliest end **~2027-01-27**                                               |

**Do not “upgrade the SDK” by bumping a version.** v2 is a different package split with a
migration guide; upgrading means rewriting imports/APIs and re-validating the whole
transport. 1.32.2 is already the newest v1 release.

## Protocol version negotiation (compliant)

- SDK server picks `requestedVersion` if supported, otherwise replies with
  `LATEST_PROTOCOL_VERSION` (2025-11-25) — matches the lifecycle spec (“server MUST respond
  with another version it supports”).
- Post-initialization, the SDK validates `MCP-Protocol-Version`: unsupported → `400`;
  absent → assumes `2025-03-26` — matches the transport spec.
- Our code does not pin or override the negotiated version; it inherits SDK behavior.
- Minor upstream nuance: transport feature-gating (e.g. priming events) uses the **raw
  requested** version string rather than the negotiated response, so an unsupported
  request that is negotiated up to 2025-11-25 can gate features as the old value. Low risk.

## Compliance matrix (target: MCP 2025-11-25)

| Requirement (spec)                                  | Spec level         | SDK behavior                             | Our behavior                                                                                           | Status                                        |
| --------------------------------------------------- | ------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Streamable HTTP POST/GET on one endpoint            | MUST               | Yes                                      | `/mcp` POST/GET/DELETE                                                                                 | Compliant                                     |
| Validate `Origin` on all connections; invalid → 403 | **MUST**           | Only when `enableDnsRebindingProtection` | **Default-on `originGuard`** for `/mcp`; transport DNS-rebinding also enabled with `MCP_ALLOWED_HOSTS` | Compliant (enforced)                          |
| Session id secure, non-deterministic, visible ASCII | MUST/SHOULD        | `randomUUID()`                           | `randomUUID()`                                                                                         | Compliant                                     |
| Terminated / unknown session id → 404               | MUST               | Yes                                      | Yes                                                                                                    | Compliant                                     |
| Missing session id on non-initialize → 400          | SHOULD             | Yes                                      | **400** (`VALIDATION_ERROR`)                                                                           | Compliant                                     |
| `MCP-Protocol-Version` invalid/unsupported → 400    | MUST               | Yes                                      | Inherited                                                                                              | Compliant                                     |
| POST body is a single JSON-RPC message              | MUST               | Still accepts batches ≤100 (legacy)      | **Rejected with 400** at the transport edge                                                            | Compliant                                     |
| Notification/response POST → 202                    | MUST               | Yes                                      | Inherited                                                                                              | Compliant                                     |
| POST response may be JSON or SSE                    | MUST (client both) | Both; we force JSON                      | `enableJsonResponse: true`                                                                             | Compliant (tradeoff)                          |
| GET → SSE or 405; one standalone stream per session | MUST/impl          | SSE; second GET → 409                    | Inherited                                                                                              | Compliant                                     |
| Resumability via `Last-Event-ID`                    | MAY                | Only with `eventStore`                   | No event store; resumes treated as fresh                                                               | Compliant (unsupported)                       |
| Legacy HTTP+SSE (2024-11-05) transport              | optional           | Separate transport                       | Not offered                                                                                            | Compliant (unsupported)                       |
| Per-request auth; sessions MUST NOT be auth         | MUST               | n/a                                      | Re-verifies token every request; ownership check                                                       | Compliant                                     |
| Bind session to user-specific data                  | SHOULD             | n/a                                      | Binds `(tenantId,userId)`                                                                              | Compliant                                     |
| Tool input/output schemas + `structuredContent`     | spec 2025-06-18+   | Always emitted                           | Provided                                                                                               | Compliant (older clients ignore extra fields) |

## File-by-file review

### `src/transport/streamableHttp.ts`

- `originGuard` is mounted on the router before auth: browser requests with an Origin that
  is not `PUBLIC_BASE_URL`/`CORS_ALLOWED_ORIGINS` get **403**; requests without an Origin are
  allowed. This satisfies the transport MUST even when `MCP_ALLOWED_HOSTS` is unset.
- `requireSessionId()` throws `VALIDATION_ERROR` → **400 when the header is missing**. `404`
  is reserved for unknown/terminated/foreign ids.
- A non-initialize POST without a session also returns **400**. `isInitializeRequest`
  gating still controls session creation.
- JSON-RPC batch arrays are rejected with **400** before routing, matching 2025-06-18+.
- Pre-transport errors use the project’s `{ error: { code, message, requestId } }` envelope,
  while SDK transport errors use JSON-RPC error objects (`id: null`). Both are permitted,
  but the shape is inconsistent within `/mcp`.
- `express.json` enforces `MCP_BODY_LIMIT`; auth + per-user rate limiting run before MCP
  handling — good.

### `src/server/sessionManager.ts`

- `transportOptions()` still enables the SDK’s Host/Origin allowlist and DNS-rebinding
  protection when `MCP_ALLOWED_HOSTS` is set. `Origin` is now independently enforced by
  `originGuard`, so the MUST is met by default.
- Session creation is capped globally (`MCP_MAX_SESSIONS`) and per principal
  (`MCP_MAX_SESSIONS_PER_PRINCIPAL`). In-flight initialize reservations are counted so
  concurrent handshakes cannot exceed the caps; excess requests get `429`.
- `transport.onclose` is wired to remove dead sessions immediately (in addition to
  `onsessionclosed` and client `DELETE`).
- Ownership binding compares `(tenantId,userId)` and returns the same 404 as an unknown
  session (anti-enumeration) while auditing the denial — aligned with session-hijacking
  mitigations.
- The idle sweeper skips sessions with an open GET SSE stream (`activeStreams > 0`), so an
  active standalone stream is never reclaimed mid-stream. Session removal is centralized so
  per-principal counts and the active-session gauge stay consistent.
- `terminate()` delegates to the SDK and then safely closes; DELETE-vs-in-flight races are
  covered by SDK `_closed` checks and by tests.

### `src/server/mcpServer.ts`

- Principal is read from `AuthInfo.extra` with a runtime shape check and fails closed (20–34)
  — correct; identity never comes from tool args.
- Tools advertise `outputSchema` + annotations; `structuredContent` is returned on success.
  The SDK does not gate these on negotiated version, so clients on ≤2025-03-26 receive extra
  fields. JSON-RPC clients tolerate unknown fields; low risk.
- `AuthInfo.expiresAt` is populated from the token (auth middleware) — good.
- No logging capability is advertised (only tools), so clients should not expect
  `notifications/message`. Fine, but worth noting for future observability work.
- Concurrency: each `tools/call` is an independent async handler; the transport supports
  multiple in-flight requests per session. No shared mutable tool state. Authorization is
  per-call against the immutable principal. No protocol-level concurrency defect found.

## Resolved vs. remaining

Resolved in Phase 5:

1. **Origin validation** is enforced by default (`403` for disallowed browser Origins).
2. **Missing session id** on non-initialize requests returns **400**.
3. **JSON-RPC batching** is rejected with **400**.
4. **`transport.onclose`** now removes sessions; global and per-principal **session caps**
   are enforced; the idle sweeper is **SSE-aware**.

Remaining / accepted:

1. **SDK line is maintenance-only** (v1.x). Spec 2026-07-28 requires v2 packages. Plan
   migration; guaranteed v1 support may end ~2027-01-27.
2. **No resumability** (no `eventStore`); `Last-Event-ID` is not replayed. Allowed, but
   document it for client authors.
3. **Legacy HTTP+SSE transport (2024-11-05)** is not served. Allowed; clients must use
   Streamable HTTP.
4. **JSON-only POST responses** (`enableJsonResponse`) is allowed, but server-initiated
   messages require a `GET` SSE stream; clients that only open POST streams will miss them.
5. Version-specific feature gating uses the raw requested version upstream (low risk);
   tracking the negotiated version per session is a defensive follow-up.

## Phase 5 implementation status

Priority **P0** (protocol/security correctness) — **done**:

1. `originGuard` enforces `Origin` on `/mcp` by default (allowed = `PUBLIC_BASE_URL` +
   `CORS_ALLOWED_ORIGINS`), returning **403** for a disallowed browser Origin. Transport
   Host/DNS-rebinding protection remains available when `MCP_ALLOWED_HOSTS` is set.
2. Missing `Mcp-Session-Id` on non-initialize requests returns **400**; **404** remains for
   unknown/terminated/foreign ids.
3. JSON-RPC batch arrays are rejected with **400**.

Priority **P1** (lifecycle/robustness) — **done**:

4. `transport.onclose` removes sessions; per-principal and global **session caps** are
   enforced (with in-flight reservations); the idle sweeper skips sessions with an open GET
   SSE stream. Tests cover caps, DELETE termination, and SSE-aware reaping.
5. DELETE termination is tested. Negotiated-version tracking/gating remains a defensive
   follow-up.

Priority **P2** (compatibility/operations) — **open**:

- Decide whether to support SSE POST responses in addition to JSON.
- Add an event store for resumability, or document non-resumable streams for clients (partly
  documented in `SECURITY.md`/`API.md`).
- Legacy HTTP+SSE is unsupported; clients must use Streamable HTTP.
- Write a v1 → v2 migration plan (separate packages, 2026-07-28) before the v1 support
  window closes; do not perform a blind upgrade.

Phase 5 also shipped the non-protocol work: cursor/offset **pagination** (`list_reports`),
reusable **outbound URL/SSRF validation utilities** (not wired into any tool), and
**metrics** with a token-protected `/metrics` endpoint. The SSRF utilities are a building
block, not a complete SSRF solution; redirect re-validation, IP pinning, timeouts, size
limits, and egress proxying are documented requirements for the future MCP client.

## Evidence

- SDK constants: `dist/esm/types.js:2-4`.
- Version negotiation: `dist/esm/server/index.js:260-265`.
- Transport session/version/Origin/batch rules: `dist/esm/server/webStandardStreamableHttp.js`
  (Origin `143-165`; GET `223-253`; POST `465-590`; DELETE/validate `712-781`); batch cap
  `dist/esm/server/requestBody.js:4`; SSE keepalive `dist/esm/server/sseKeepAlive.js:2`.
- Spec: MCP 2025-11-25 Transports, Lifecycle, Security Best Practices
  (`modelcontextprotocol.io/specification/2025-11-25/...`).
- Repo: `src/transport/streamableHttp.ts:60-107`, `src/server/sessionManager.ts:72-228`,
  `src/server/mcpServer.ts:20-92`, `src/auth/middleware.ts:19-24`.
