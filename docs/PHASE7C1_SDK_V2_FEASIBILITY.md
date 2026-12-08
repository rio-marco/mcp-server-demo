# Phase 7C-1: SDK v2 feasibility audit

**Status:** Audit complete; implementation has not started.  
**Checked:** 2026-12-08.  
**Branch:** `phase-7c-sdk-v2-migration`, currently at `4cda758` (Phase 7B documentation
commit); required baseline `0eeedab` is its parent.  
**Scope:** Documentation only. No source, dependency manifest, or lockfile changes.

## Summary

The current server can adopt v2 and temporarily preserve its current 2025-era,
sessionful Streamable HTTP path in the same Express app. Route requests with the official
v2 `isLegacyRequest` classifier to the existing v1 session manager, and route modern
requests to `createMcpHandler(..., { legacy: 'reject' })`. This is a transitional
dual-SDK arrangement: the v1 package must remain installed while that sessionful route is
used. The v2 `server-legacy` package does **not** provide sessionful Streamable HTTP; it
contains frozen old SSE transport and OAuth Authorization Server helpers.

The official v2 handler itself is stateless per request. It is not a drop-in replacement
for `McpSessionManager`, and its default 2025 fallback is stateless. The split design
therefore supports protocol routing, but continuity of existing sessions across deployment
or process restart is not claimed. A later decision must define how long the v1 route and
dependency remain, how clients reconnect, and how write retries are made safe.

The project already verifies JWTs before MCP handling. Keep that application middleware,
pass its `req.auth` `AuthInfo` through the Node adapter, and read `ctx.http.authInfo` in v2
tool callbacks. Build the v2 server for each request and use the exact verified principal
from the server-created `AuthInfo.extra`; never accept an identity from MCP body fields,
request `_meta`, or a client-supplied session/request-state value.

This is a feasibility recommendation, not production readiness and not approval to begin
the full migration without Phase 7C-2 review.

## Files inspected

- `package.json`
- `src/server/mcpServer.ts`
- `src/server/sessionManager.ts`
- `src/transport/streamableHttp.ts`
- `src/auth/middleware.ts`
- `src/auth/tokenVerifier.ts`
- `src/tools/index.ts`
- `src/tools/executor.ts`
- `src/types/principal.ts`
- `tests/helpers/mcp.ts`, `tests/helpers/db.ts`, `tests/helpers/env.ts`
- All 14 existing unit and integration test files under `tests/unit` and
  `tests/integration`, including auth, MCP server, transport compatibility, reports,
  services, metrics, health, OAuth metadata, and shutdown coverage.

`package.json` has the `typecheck`, `lint`, `test`, `build`, and `format:check` scripts;
the existing suite reports 98 tests (Phase 7B verification). No checks were run for this
feasibility-only milestone.

## Official SDK packages and versions

Versions were checked against the [official TypeScript SDK release page](https://github.com/modelcontextprotocol/typescript-sdk/releases)
and [official npm package pages](https://www.npmjs.com/org/modelcontextprotocol). The
release page lists the v2 release as stable. Recheck exact versions before implementation;
these are audit-time facts, not evergreen pins.

| Package                               | Verified stable version | Needed?                                   | Role for this project                                                                                                                                                                                                        |
| ------------------------------------- | ----------------------: | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@modelcontextprotocol/server`        |               **2.4.0** | Yes                                       | v2 server, `McpServer`, handler, per-request context, `isLegacyRequest`, error/type exports.                                                                                                                                 |
| `@modelcontextprotocol/client`        |               **2.4.0** | Yes for tests                             | Replaces test helper's v1 client and Streamable HTTP client transport; not needed at runtime by this server.                                                                                                                 |
| `@modelcontextprotocol/core`          |               **2.4.0** | Usually no direct dependency              | Public wire schema constants. Use only if application code directly imports MCP wire schemas. Shared TypeScript types are exported from server/client; they do not require a direct `core` import.                           |
| `@modelcontextprotocol/node`          |               **2.1.2** | Likely yes                                | Node `IncomingMessage`/`ServerResponse` bridge: `toNodeHandler`, `toWebRequest`, `NodeStreamableHTTPServerTransport`. Needed for a Node/Express mount unless another verified adapter supplies the bridge.                   |
| `@modelcontextprotocol/express`       |               **2.0.2** | No, optional                              | Express helpers, including `requireBearerAuth`, metadata router, and host validation. This app has custom equivalents and a custom JWT verifier; replacing them is unnecessary. Adapter package is a thin integration layer. |
| `@modelcontextprotocol/server-legacy` |               **2.4.0** | No for proposed Streamable HTTP dual path | Deprecated/frozen v1 **SSE** transport and OAuth Authorization Server helpers. It does not supply current sessionful Streamable HTTP; do not mistake its name for a sessionful HTTP compatibility package.                   |
| `@modelcontextprotocol/codemod`       |               **2.4.0** | Migration tool only                       | Official `v1-to-v2` mechanical rewrite utility. It rewrites in place and must only run in Phase 7C-2 on a clean, isolated working branch with diff review.                                                                   |

The official SDK states Node.js **20+**; this project requires `>=20.19.0`. Confirm
the exact engine and peer requirements of selected packages and deployment images when
implementation begins. The project's current Zod is 4.x; v2 requires Standard Schema
compatibility and the guide documents Zod >=4.2.0 as the supported automatic conversion
path. Check the lockfile-resolved Zod and avoid changing its version as part of this audit.

Sources: [package split](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/get-started/packages.md),
[release versions](https://github.com/modelcontextprotocol/typescript-sdk/releases),
[npm server](https://www.npmjs.com/package/%40modelcontextprotocol/server),
[npm client](https://www.npmjs.com/package/%40modelcontextprotocol/client),
[npm core](https://www.npmjs.com/package/%40modelcontextprotocol/core),
[npm Node adapter](https://www.npmjs.com/package/%40modelcontextprotocol/node),
[npm Express adapter](https://www.npmjs.com/package/%40modelcontextprotocol/express),
[npm server-legacy](https://www.npmjs.com/package/%40modelcontextprotocol/server-legacy).

## Verified v2 API behavior

The official [HTTP serving guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/http.md)
documents `createMcpHandler(factory)`, returning a web-standard handler with `fetch`,
`close`, `notify`, and `bus`. The factory runs per request and receives `{ era, authInfo,
requestInfo }`. It must create a fresh `McpServer`, register tools, and return it for that
request. The handler serves modern 2026-07-28 requests and, by default, legacy 2025-era
stateless requests.

For Node, the official `@modelcontextprotocol/node` adapter exposes `toNodeHandler` and
request conversion helpers. The Node handler forwards `req.auth` as `ctx.http.authInfo`.
When Express has already parsed the body, pass `req.body` as the adapter's parsed-body
argument; do not try to consume the request stream a second time.

The official [authorization guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/authorization.md)
is explicit that the SDK does not verify a token from headers automatically. A caller must
verify first, set/pass the resulting `AuthInfo`, and handlers read it at
`ctx.http.authInfo`. The custom verifier remains valid; v2's `requireBearerAuth` and
`@modelcontextprotocol/express` are alternatives for SDK-style bearer verification, not
requirements for this project.

The official [legacy client guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/legacy-clients.md)
documents the intended dual route: `isLegacyRequest(request)` classifies the request;
legacy traffic is sent to the existing sessionful v1 wiring, and all `false` results go to
a v2 handler configured with `legacy: 'reject'`. Behind an Express parser,
`toWebRequest(req, req.body)` can form the request for classification without reading the
body stream twice. Do not create a different local classifier: use the SDK predicate so
classification and strict handler routing agree.

### Facts versus design assumptions

**Verified from official docs:** v2 `createMcpHandler` handles 2026-07-28 per-request
traffic; default legacy fallback handles stateless 2025 traffic; the classifier plus a
strict modern handler supports routing an existing stateful legacy deployment; request
auth is pass-through; origin/host validation and token verification are not performed by
`createMcpHandler`; v2 tool callbacks use `ServerContext` and
`ctx.http.authInfo`.

**Not yet proven in this repository:** the adapters preserve this app's full Express
middleware ordering and response/error contracts; the dual deployment behaves correctly
for all current client versions; write clients and intermediaries never retry a request;
and v1 session owners can safely share application services with v2 handler instances.
Those require implementation prototypes and integration tests.

## v1-to-v2 API mapping

| Current API/use                                                                                           | v2 direction                                                                                                                                                                                                                                                         | Impact                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@modelcontextprotocol/sdk/server/mcp.js` → `McpServer`                                                   | `McpServer` from `@modelcontextprotocol/server`                                                                                                                                                                                                                      | Root exports replace v1 deep imports.                                                                                                                       |
| `@modelcontextprotocol/sdk/server/auth/types.js` → `AuthInfo`                                             | Type from `@modelcontextprotocol/server`                                                                                                                                                                                                                             | Keep app-built `AuthInfo`; v2 HTTP context carries it.                                                                                                      |
| `@modelcontextprotocol/sdk/types.js` → `CallToolResult`, `LATEST_PROTOCOL_VERSION`, `isInitializeRequest` | Types/guards from `@modelcontextprotocol/server` or `@modelcontextprotocol/client` as appropriate; raw schema constants from `@modelcontextprotocol/core`                                                                                                            | Separate runtime server/client/type imports; verify each export against 2.4.0 declarations before codemod review.                                           |
| `@modelcontextprotocol/sdk/client/index.js` and `/client/streamableHttp.js`                               | `Client` and `StreamableHTTPClientTransport` from `@modelcontextprotocol/client`                                                                                                                                                                                     | Test helper import rewrite; same client and transport class concepts.                                                                                       |
| `StreamableHTTPServerTransport` from v1 SDK deep path                                                     | For modern HTTP, `createMcpHandler` plus `toNodeHandler`; for existing sessionful 2025 route, retain v1 transport temporarily. v2 also exports `NodeStreamableHTTPServerTransport` / `WebStandardStreamableHTTPServerTransport` for explicit transport integrations. | Do not equate low-level v2 transport APIs with the modern per-request handler. A future replacement of the legacy path needs separate lifecycle proof.      |
| `new McpServer(info)` once per legacy session                                                             | `createMcpHandler(({ authInfo, era, requestInfo }) => { const server = new McpServer(info); …; return server; })` per modern request                                                                                                                                 | Modern requests have no `Mcp-Session-Id`; do not retain connection state on the instance.                                                                   |
| `server.registerTool(name, config, async (args, extra) => …)`                                             | `registerTool` remains; callback context is `ServerContext` and HTTP auth is `ctx.http?.authInfo`                                                                                                                                                                    | Current registration shape and Zod v4 schemas are close. `extra.authInfo` moves to context. Recheck output schema inference and `structuredContent` typing. |
| `executeTool({ tool, rawInput, ctx })` and internal `ToolContext`                                         | Keep application executor and registry; adapt v2 callback args/context into the existing internal context                                                                                                                                                            | Prevent business logic or security rules from migrating into callbacks. Check `CallToolResult` type package after migration.                                |
| `transport.handleRequest(req, res, body)`                                                                 | `toNodeHandler(createMcpHandler(factory))(req, res, req.body)` for modern route                                                                                                                                                                                      | Middleware remains outside the adapter. Confirm body limits, status/error response translation, and header behavior.                                        |
| `onsessioninitialized`, `onsessionclosed`, `onclose`; in-memory session map                               | No equivalent app-level session lifecycle in `createMcpHandler` modern requests; it owns only in-flight per-request handlers. Keep these on the v1 route.                                                                                                            | Modern route cannot enforce current active session ownership/caps by inventing a header-based session id.                                                   |
| `McpServer.connect(transport)`                                                                            | Handler factory manages the server/transport connection; low-level explicit transport path still uses `connect` with v2 types                                                                                                                                        | Handler API is preferred for modern HTTP; no session continuity implied.                                                                                    |
| `McpError` / `ErrorCode` / `RequestHandlerExtra` in SDK APIs                                              | `ProtocolError` and v2 error enums; `ServerContext` replaces `RequestHandlerExtra`                                                                                                                                                                                   | The app currently uses its own `AppError`, not `McpError`; preserve the public safe error mapping and change only actual SDK imports/usages.                |
| `extra.authInfo`, `extra.sessionId`, `extra.requestId`                                                    | `ctx.http?.authInfo`, `ctx.sessionId` (legacy context only), and `ctx.mcpReq.id` / request context                                                                                                                                                                   | Modern path has no session id. Derive app request correlation from outer middleware and pass it through trusted context.                                    |
| v1 server session close during shutdown                                                                   | Call `handler.close()` for modern in-flight handler and retain `McpSessionManager.closeAll()` for v1 sessions                                                                                                                                                        | Both cleanup paths must run during graceful shutdown; test timeout/failure isolation.                                                                       |

The mapping is an audit, not a generated code patch. Exact symbols should be checked against
the installed 2.4.0 package declarations during Phase 7C-2. The v1-to-v2 codemod covers
mechanical API changes, but official docs explicitly exclude adopting the 2026-07-28
request model as a mechanical transformation.

## Proposed dual-path architecture

```text
Express shared middleware
  request context → metrics/logging → headers/CORS
  → Origin/Host validation → JWT authenticate → rate limit → bounded JSON parse
                      │
                      ├─ isLegacyRequest(web Request, parsed body) = true
                      │    → existing v1 Streamable HTTP session manager
                      │      session lookup + `(tenantId,userId)` owner check
                      │      → v1 McpServer/tool adapter → shared tools/executor
                      │
                      └─ isLegacyRequest(...) = false
                           → v2 createMcpHandler({ legacy: 'reject' })
                             through @modelcontextprotocol/node toNodeHandler
                             req.auth → ctx.http.authInfo → shared tools/executor
```

Use one public `/mcp` endpoint and one upstream security pipeline. Keep v1 package and
legacy session manager while 2025 sessionful requests are routed to them. Build v2 servers
per request, with fresh callback closures over only that request's verified principal and
correlation values. The tool registry, executor, MongoDB services, authorization, audit,
and metrics remain shared application-owned components.

`@modelcontextprotocol/express` is not needed for this architecture because the app already
has custom Origin checks, Express parsing, rate limiting, JWT verification, and RFC 9728
metadata. If chosen later, its defaults must not replace or accidentally conflict with
those existing guarantees. `@modelcontextprotocol/core` is not required for ordinary
`McpServer`/`Client` usage. `server-legacy` is not a solution for the sessionful route.

### Compatibility limits

- Official v2 `createMcpHandler` can serve 2025-era **stateless** requests by default. It
  does not maintain the current session map, per-principal/global session caps, session
  owner binding, idle reaper, or GET-stream-aware cleanup.
- The official migration guide describes user-land routing to keep a current sessionful
  2025 deployment alive. The routing leg must remain on v1 because `server-legacy` only
  supplies old HTTP+SSE and OAuth Authorization Server code, not v1 Streamable HTTP.
- Thus the dual path is feasible **as a temporary parallel runtime**, subject to tests; it
  is not a single-SDK v2 solution for sessionful legacy clients. To remove v1 later, either
  retire sessionful compatibility after a measured reconnect window or design and validate
  a v2 low-level session manager separately. Do not claim either outcome yet.
- 2026-07-28 is per request and has no MCP session id. Any state that must survive a
  multi-round-trip request belongs in authenticated/integrity-protected request state. SDK
  docs say echoed `requestState` is untrusted; integrity-protect it and bind it to principal,
  operation, and expiry.
- Stateless request retries can repeat writes. `create_report` currently has no
  idempotency key contract. Before modern write rollout, decide a stable operation key and
  enforce deduplication bound to the verified principal and tool. JSON-RPC request IDs or
  arbitrary MCP metadata alone are not a safe durable idempotency key.
- Handler closure ends in-flight work, but it is not equivalent to closing the current
  persistent sessions. Test shutdown with traffic and both route types active.

## Security preservation strategy

1. **Authenticate before dispatch.** Keep `originGuard`, `authenticate`, per-user MCP rate
   limiting, and the bounded JSON parser ahead of path classification and either handler.
   Missing, invalid, expired, wrong-issuer/audience, oversized, or malformed credentials
   must never execute a tool.
2. **Pass server-created identity only.** `authenticate` verifies the bearer token using
   `createTokenVerifier`, normalizes claims into `Principal`, and creates `req.auth` with
   `extra.principal`. The Node adapter can forward `req.auth` to v2 `ctx.http.authInfo`.
   Tool callbacks read that trusted object, validate principal shape, and construct the
   existing `ToolContext`. Never read identity from tool arguments, protocol `_meta`,
   request headers other than bearer credentials verified by middleware, or client state.
3. **Fail closed on missing context.** If verified `AuthInfo` or its normalized principal is
   absent/invalid, stop before calling `executeTool`. Do not call tools under anonymous
   defaults or construct a Principal from client fields.
4. **Keep authorization application-owned.** `authorizeToolCall`, per-tool permission,
   write-mode and token-expiry checks remain in `executeTool`; tenant/user query guards and
   Mongo ownership filters remain in authorization/services. SDK scopes or tool
   visibility are not substitutes for per-call enforcement.
5. **Keep session authorization on legacy path.** Reverify bearer JWT on every HTTP
   request, then check the verified `(tenantId,userId)` against the stored session owner.
   The session id only locates a record; possession does not grant access.
6. **Keep boundary protections.** Retain project Origin and Host policy, CORS, body limit,
   MCP rate limit, metrics authentication, error handling, and audit/log redaction. The
   official modern handler does no token verification or Origin/Host validation itself.
7. **Isolate contexts.** Create a fresh handler server per modern request. Do not mutate
   shared `AuthInfo`, principal arrays, callback closures, or global “current user” state.
   AsyncLocalStorage must remain correctly scoped across adapter conversion and concurrent
   calls; tests should use two principals with overlapping requests.

## Mapping the existing 98 tests

Retain the full 98-test regression suite and move or adapt assertions as follows. Tests
that verify application-owned rules should remain unchanged where possible; transport
assertions should be split by modern and legacy route rather than weakened.

| Existing coverage                                                                                                                                                                                      | Files / migration treatment                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Configuration, auth claim parsing, JWT signature/expiry/issuer/audience, permission mapping, tenant/user guards, safe errors/serialization, outbound URL validation                                    | `tests/unit/config.test.ts`, `tokenVerifier.test.ts`, `authorization.test.ts`, `serialize.test.ts`, `outboundUrl.test.ts`; retain as application invariants.                                                                 |
| Missing/malformed/expired bearer token, challenge, valid principal, raw-token redaction                                                                                                                | `tests/integration/authMiddleware.test.ts`; retain and add direct modern and legacy route assertions that both are behind the same middleware.                                                                               |
| MCP initialize, tool discovery/call, verified identity, smuggled identity, schema validation, write denial, same/cross-tenant isolation, concurrency, bad token, foreign session, rate limit, shutdown | `tests/integration/mcpServer.test.ts`; keep identity/data/auth assertions against both paths where applicable. Move session assertions to the legacy path and add modern request flow coverage.                              |
| Origin rejection, missing session, batches, caps, DELETE, active SSE/reaping, initialize                                                                                                               | `tests/integration/transportCompatibility.test.ts`; preserve against legacy path. Add classifier edge cases, modern rejection of legacy-shaped requests on the strict branch, Host validation, and consumed-body conversion. |
| Cursor paging, bad cursor, filters, tenant isolation, report permission                                                                                                                                | `tests/integration/listReports.test.ts`; execute through both path adapters to prove shared registry/executor.                                                                                                               |
| HTTP/tool/auth/authz/session metrics, protected `/metrics`                                                                                                                                             | `tests/integration/metrics.test.ts`; assert legacy session metric remains meaningful and modern traffic does not create fake session counts.                                                                                 |
| Mongo services, JIT user resolution, suspended user, audit redaction                                                                                                                                   | `tests/integration/services.test.ts`; retain unchanged, then verify each handler path records audit identity from the trusted principal.                                                                                     |
| Health/readiness, correlation id, safe errors, security headers, CORS                                                                                                                                  | `tests/integration/health.test.ts`; retain on shared Express app.                                                                                                                                                            |
| RFC 9728 metadata                                                                                                                                                                                      | `tests/integration/oauthMetadata.test.ts`; retain independently of SDK auth helper choices.                                                                                                                                  |
| Graceful shutdown                                                                                                                                                                                      | `tests/integration/shutdown.test.ts`; extend to close modern handler and v1 sessions when both are active.                                                                                                                   |

### Additional tests required

- Modern initialize/discovery/tools/list/tool call from a real v2 client at protocol
  2026-07-28, plus malformed envelope and unsupported/missing modern request cases.
- Legacy initialize, negotiated 2025 revision, session continuation, GET SSE, DELETE,
  invalid/expired/foreign session, owner mismatch, idle cleanup, caps, open-stream reaping,
  and shutdown through classifier-selected v1 handler.
- Missing, tampered, expired, wrong issuer/audience JWT through both paths; assert no
  executor invocation, DB write, or tool audit success.
- Cross-tenant and cross-user access through modern and legacy paths, including attempts to
  smuggle `Principal` via tool arguments, `_meta`, or any state envelope.
- Unauthorized read/write tool calls through both paths; assert permission check, denial
  audit, and authz metrics occur exactly once.
- Request-context isolation with concurrent calls for two principals and unique request
  ids; assert no principal, tenant, logger, or correlation leakage.
- Concurrent POSTs with shared/duplicate JSON-RPC ids and distinct ids; test SDK and app
  response mapping under overlap. Include races around close/shutdown.
- Modern stateless write retry/replay: deliberately repeat an operation and verify the
  approved idempotency contract prevents duplicate side effects. Do not assume SDK retries
  are at-most-once.
- Origin and Host validation on both routes; test absent Origin behavior, allowed and
  denied values, forwarded hosts as configured, and that checks happen before body parse/
  dispatch.
- Body-limit handling and JSON parser errors for both classification and v2 handler paths;
  prove parsed request bodies are not consumed twice and size limits are not bypassed by
  handing a pre-parsed body to an adapter.
- Health/readiness/metrics auth, CORS/security headers, audit redaction, logging, and
  graceful shutdown while modern and legacy requests are concurrent.
- SDK conformance coverage for the modern revision and the supported 2025 Streamable HTTP
  surface, with explicitly documented exceptions.

## Implementation order for Phase 7C-2

1. Confirm rollout contract: which clients/revisions need current sessionful compatibility,
   required session drain/reconnect window, write idempotency semantics, supported Node
   matrix, and canary/rollback signals.
2. Create a clean implementation snapshot on this branch and record v1 test baseline.
3. Pin verified v2 package versions. Initially retain v1 SDK for the compatibility route;
   add v2 server and test-only v2 client. Add Node adapter if using its documented
   `toNodeHandler`/request-conversion APIs. Avoid installing `core`, `express`, or
   `server-legacy` without an actual required import.
4. Migrate pure type/client imports and tool callback context first. Keep shared registry,
   executor, auth verifier, Principal, services, policies, audit, and metrics behavior
   stable.
5. Implement the v2 handler and authenticated context adapter behind the existing Express
   middleware; test modern behavior before exposing routing to normal traffic.
6. Add official classification and dual routing. Keep v1 sessionful logic isolated and
   re-run all legacy session/security tests.
7. Add idempotency design for writes and request-context isolation coverage before
   canarying modern writes.
8. Run the full regression suite plus SDK conformance, inspect the dependency tree and
   built output, and conduct canary/rollback rehearsal before any production rollout.

## Rollback plan

Known baseline: commit `0eeedab732e0b51ef28b546ed20d3e7fe157a01d` with v1 SDK
`@modelcontextprotocol/sdk` 1.32.2 and current sessionful Streamable HTTP. The required
branch currently contains the Phase 7B documentation commit `4cda758`, whose parent is
that baseline; no history rewrite is warranted.

During migration keep a deployable v1 artifact and v1 sessionful route until the canary
passes and the legacy drain/reconnect plan is accepted. Roll back by routing all eligible
traffic back to v1 and deploying the baseline artifact. Do not in-place downgrade a
partially migrated working tree. No database schema change is part of this audit; any
future idempotency storage or schema change needs its own backward-compatible rollback
plan. Existing client sessions may have to reconnect after process rollback.

## Open risks / decisions

1. How long must existing 2025 sessionful clients retain session continuity, and can those
   clients reconnect during a controlled migration?
2. Does the project want to keep v1 transport as a temporary independent compatibility
   runtime, or develop and test a separate low-level v2 session manager? The SDK v2 default
   handler is stateless either way.
3. What idempotency key contract can clients provide for writes, and what durable uniqueness
   scope/retention does the server enforce?
4. Which production Node versions and adapter engine ranges must be supported?
5. Does existing `create_report` response serialization and audit outcome remain the same
   under v2 Standard Schema result typing and modern wire encoding?
6. What are the canary thresholds and who owns the traffic switch and rollback decision?

## Recommendation for Phase 7C-2

Proceed to a **small, gated implementation prototype**, not a wholesale replacement:
first adapt one read-only tool to v2 modern requests with trusted `AuthInfo` passthrough,
then prove the classifier routes 2025 sessionful traffic to the untouched v1 session
manager. Keep the v1 dependency during this dual phase. Before expanding to writes, add a
principal-bound idempotency contract and tests. If sessionful 2025 compatibility must
continue after v1 removal, pause broader migration until a v2 session lifecycle design is
implemented and tested. This recommendation does not establish production readiness.
