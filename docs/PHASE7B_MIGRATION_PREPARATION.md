# Phase 7B: SDK v2 Migration Preparation

**Status:** Preparation complete; Phase 7C has not started.  
**Research checked:** 2026-12-08.  
**Scope:** Documentation and audit only. No dependencies or application source were changed.

## Executive summary

The authoritative repository is `mcp-server-demo`, on `develop` at baseline
`0eeedab732e0b51ef28b546ed20d3e7fe157a01d`. The old `mcp-server` directory has no
valid Git metadata, and the supplied comparison found no source, test, package manifest,
README, or tsconfig differences that need recovery. The few reported differences are
formatting-only documentation, additional Node.js ignore rules, and the new repository's
LICENSE.

This project currently uses the v1 monolithic `@modelcontextprotocol/sdk` 1.32.2 package,
with a project Node.js engine floor of `>=20.19.0`. The official v2 stable line is split
into role-specific packages. At the research date, the official SDK release and npm pages
show `@modelcontextprotocol/server`, `@modelcontextprotocol/client`, and `@modelcontextprotocol/core`
at **2.4.0**, with the Node HTTP adapter `@modelcontextprotocol/node` at **2.1.2**. The
official v2 line supports Streamable HTTP, the 2026-07-28 modern protocol revision, and
2025-era compatibility paths. That does not establish drop-in compatibility with this
repository's sessionful server or custom authentication stack.

Phase 7C should be an isolated, reviewed migration. Preserve the existing application
security and business layers and replace only the MCP SDK/transport integration after
proving the required request context, protocol eras, session ownership, observability,
and operational endpoints. Do not treat SDK v2 adoption as production readiness.

## Repository baseline and recovery decision

- Branch: `develop`; working tree was clean at audit start.
- Remote: `origin` → `https://github.com/rio-marco/mcp-server-demo.git`.
- Baseline: `0eeedab732e0b51ef28b546ed20d3e7fe157a01d`.
- `main` and `develop` both point to that baseline; they have no divergence at this point.
- The old `~/Ronak/mcp-server` folder is reported to have no valid Git metadata. The supplied
  comparison reports identical source, tests, `package.json`, README, and tsconfig; docs
  differ only in formatting. The new repository has additional Node.js `.gitignore` rules
  and a LICENSE.

**Decision: keep `mcp-server-demo` authoritative; do not recover source from `mcp-server`.**
The old folder cannot provide a trusted commit history, and the comparison identified no
missing source or test content. Replacing or copying files would add recovery risk without
restoring any known functionality. Preserve the old folder as-is.

## Verified SDK research

The source of truth is the official [TypeScript SDK repository](https://github.com/modelcontextprotocol/typescript-sdk),
its [v1-to-v2 migration guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/migration/upgrade-to-v2.md),
the [2026-07-28 protocol guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/migration/support-2026-07-28.md),
and the [official releases](https://github.com/modelcontextprotocol/typescript-sdk/releases). The
release versions were cross-checked against [npm's server package page](https://www.npmjs.com/package/%40modelcontextprotocol/server)
and the [official npm organization](https://www.npmjs.com/org/modelcontextprotocol).

### Verified facts

| Area                       | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Current project SDK        | `@modelcontextprotocol/sdk` **1.32.2** in `package.json` and lockfile. This is the v1 package line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Stable v2 packages         | `@modelcontextprotocol/server` **2.4.0**, `@modelcontextprotocol/client` **2.4.0**, `@modelcontextprotocol/core` **2.4.0**, `@modelcontextprotocol/server-legacy` **2.4.0**, and `@modelcontextprotocol/codemod` **2.4.0**. The official release page marks v2 stable and its listed release as latest at research time.                                                                                                                                                                                                                                                                               |
| Node HTTP adapter          | `@modelcontextprotocol/node` **2.1.2**. Framework adapter package versions are independent; verify their current exact versions again before Phase 7C chooses one.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Package split              | Server and client are separate packages. `core` provides public wire schemas. Optional Node/Express/Hono/Fastify adapters handle framework integration. `server-legacy` contains frozen v1 server-side SSE/OAuth Authorization Server surfaces for migration compatibility, not the default new implementation.                                                                                                                                                                                                                                                                                        |
| Node compatibility         | The official SDK states it runs on Node.js, Bun, and Deno; its troubleshooting documentation says every `@modelcontextprotocol/*` package requires Node.js **20 or newer**. This project requires **20.19.0 or newer**, which is within that stated floor. The project runtime observed during this audit is Node **v24.12.0**. Check each selected adapter's package metadata and deployment runtime before implementation.                                                                                                                                                                           |
| Streamable HTTP            | Supported. v2 exposes a web-standard HTTP handler/transport; `@modelcontextprotocol/node` adapts to Node `IncomingMessage`/`ServerResponse`. Express support is supplied by an optional adapter. The official modern entry point is `createMcpHandler`.                                                                                                                                                                                                                                                                                                                                                |
| Modern protocol            | The v2 stable line implements MCP protocol revision **2026-07-28**. Its modern per-request model includes a `_meta` envelope and uses `createMcpHandler` for HTTP. This is an architectural protocol implementation change, not a mechanical codemod.                                                                                                                                                                                                                                                                                                                                                  |
| Legacy protocol            | v2 HTTP handler defaults to legacy stateless support for 2025-era traffic alongside modern traffic. Existing sessionful v1 Streamable HTTP can continue serving 2025-era clients only through a compatibility routing strategy; the guide describes routing legacy requests to the existing handler and modern requests to a strict modern handler. The v2 SDK does not imply support for the old HTTP+SSE transport; the frozen `server-legacy` package exists for that separate compatibility case.                                                                                                  |
| Authentication integration | The SDK provides authorization integration surfaces, but this project owns its JWT validation and authorization. Its `authenticate` middleware verifies Bearer JWTs and attaches normalized `Principal` and SDK `AuthInfo` to Express requests. A new handler/adapter must retain this verification before MCP work and explicitly transfer trusted identity and request context into v2 tool callbacks. SDK migration does not automatically preserve this custom behavior. The v1-to-v2 guide has a manual auth section; verify the exact v2 context API against the selected release before coding. |
| Transport API migration    | The v1 transport/session-manager design is not a mechanical import-only move. The v2 guide calls out package/import changes, transport changes, handler context, registration API, HTTP/header behavior, errors, and auth as areas requiring review. `createMcpHandler` uses a request handler/factory and `toNodeHandler` adapts it to Node HTTP. Existing v1 `StreamableHTTPServerTransport` session routing needs an explicit mapping or compatibility path.                                                                                                                                        |

### Assumptions and items requiring confirmation in Phase 7C

- The exact v2 handler context can carry this app's `Principal`, correlation id, and request-scoped logger through the Express/Node adapter without weakening trust boundaries. This is a design requirement, not yet proven in this repository.
- Existing global/per-principal session limits, same-principal session ownership, idle expiry, graceful shutdown, and active-session metrics can be preserved with the chosen v2 handler lifecycle. Validate by prototype and tests before replacing the existing transport.
- The project's stated engine floor is compatible in principle with the SDK's Node >=20 requirement. Deployment images, CI matrices, and adapter package engine metadata still need an explicit check.
- Exact adapter release numbers beyond `@modelcontextprotocol/node` 2.1.2 were not selected because the architecture should decide whether the core handler or Express/Node adapter best fits the existing middleware order.

## Current architecture baseline to preserve

The Express app (`src/app.ts`) composes request context, metrics, HTTP logging, security
headers, CORS, health/readiness, OAuth resource metadata, optional protected metrics, and
the authenticated `/mcp` router. This ordering and endpoint behavior are part of the
application contract.

Phase 7C must preserve these boundaries:

- **Tools registry:** `src/tools/index.ts` remains the canonical tool definitions and
  lookup. SDK registration is an adapter over these definitions, not a second source of
  tool behavior.
- **Tool executor:** `src/tools/executor.ts` remains the single path for permission checks,
  input/output validation, execution, safe errors, audit events, and tool metrics.
- **Authentication and JWT verification:** `src/auth/middleware.ts` and
  `src/auth/tokenVerifier.ts` verify bearer tokens and issuer/audience/signature/expiry
  constraints before MCP processing. Preserve challenges and failure metrics.
- **Principal normalization:** `src/types/principal.ts` and token verification map claims to
  the normalized user, tenant, role, scope, permission, client, and expiry fields. Tool
  handlers must receive only this verified principal, never an untrusted client-supplied
  identity.
- **Tenant isolation:** authorization guards and MongoDB query filters derive tenant/user
  ownership from the verified principal. Preserve per-request authentication and session
  owner checks; a session identifier is not an authorization credential.
- **Authorization policies:** `src/authorization` remains authoritative for role/scope
  permissions, write mode, token expiry, and tenant/user access. Do not replace these rules
  with transport-level capability claims.
- **MongoDB services:** Mongoose models, indexes, `userService`, and report/data services
  remain the persistence boundary. Preserve tenant-scoped unique indexes and query filters.
- **Audit logging:** `recordAudit` and audit persistence/log redaction remain in the executor
  and auth decision paths. Preserve success, denial, and failure outcomes.
- **Metrics:** preserve HTTP, tool, authentication, authorization, and active-session
  metrics, bounded labels, and the optional token-protected `/metrics` endpoint.
- **Health/readiness:** `/healthz` remains liveness; `/readyz` continues to reflect MongoDB
  readiness and return 503 while unavailable. Keep both outside MCP handler routing.
- **Operational lifecycle:** keep graceful server shutdown, connection cleanup, configured
  limits, and security middleware behavior intact.

## Migration risks

1. **Protocol semantics:** v2 adds a newer protocol revision and changes HTTP request
   framing. 2025-era support needs deliberate compatibility handling, especially because
   this app currently owns sessionful sessions.
2. **Identity context loss:** middleware-provided `req.principal`, `req.auth`, request id,
   and logger context may not automatically cross into a handler factory or SDK callback.
3. **Session isolation regression:** existing sessions are bound to `(tenantId, userId)`;
   regressions could expose data across users or tenants.
4. **Security middleware ordering:** adapter wiring could bypass Origin validation, body
   limits, rate limits, CORS/headers, JWT checks, or error normalization.
5. **Behavior and API changes:** registration, validation, error and response behavior may
   change. Existing tests and external MCP clients may depend on details not represented by
   type compatibility.
6. **Observability gaps:** per-request modern handling may alter session lifecycle signals,
   disconnect behavior, metrics, logging, and audit correlation.
7. **Dependency/toolchain compatibility:** pin exact package versions and inspect the
   adapter's engine/peer dependency requirements. Do not install or upgrade dependencies as
   part of this preparation audit.
8. **Dual-path complexity:** keeping old and new protocol handlers simultaneously can
   create divergent auth and policy paths. Both must call the same tool registry and
   executor.

## Phase 7C checklist

### Before implementation

- [ ] Create an isolated migration branch from the verified baseline; do not work directly
      on `main` or `develop`.
- [ ] Recheck official release pages and exact versions at implementation start; pin
      versions instead of using floating ranges for the migration trial.
- [ ] Confirm deployment Node versions and selected adapter engine/peer dependencies.
- [ ] Write down the current endpoint, session, auth, logging, metric, and error contracts
      from the baseline tests and documentation.
- [ ] Read the v1-to-v2 guide's packaging, transport, context, registration, HTTP, errors,
      auth, schema, and behavior sections for the selected v2 release.

### Staged migration

1. **Dependency/import stage:** use the official v1-to-v2 codemod on the isolated branch
   only after a clean snapshot; review all diffs, then make manual API/context changes.
2. **Architecture adapter stage:** retain `tools/index.ts` and `executeTool`; create a
   narrow SDK adapter that supplies the normalized principal to existing execution logic.
3. **Security stage:** preserve Express verification and authorization, and prove request
   identity is propagated through every HTTP method and both protocol paths.
4. **Legacy compatibility stage:** continue routing current 2025-era sessionful requests
   through the existing proven path while validating v2's legacy stateless handler against
   the actual client population. Explicitly decide whether existing sessions must survive
   deployments or may reconnect.
5. **Modern protocol stage:** introduce 2026-07-28 handling through the official v2 handler
   path. Keep `/mcp` auth/security middleware in front of it, preserve the shared executor,
   and gate rollout until security and compatibility tests pass.
6. **Operations stage:** validate metrics, audit correlation, health/readiness, graceful
   shutdown, overload limits, and logging under both paths.
7. **Canary stage:** enable for a controlled client/traffic cohort with observable rollback
   thresholds; compare auth outcomes, tool outcomes, latency/error rates, session behavior,
   and tenant-isolation results before expanding.

### Required regression tests

- Existing typecheck, lint, unit, integration, build, and formatting checks pass.
- Valid, expired, malformed, wrong-issuer/audience, and missing JWT cases retain expected
  status/challenge behavior; no unauthenticated request reaches tool execution.
- Principal claim normalization and role/scope/permission policies are unchanged.
- Cross-tenant and cross-user access is rejected for every tool and existing session.
- Tool registry names/schemas and executor validation/audit/metrics outcomes remain stable.
- MongoDB service ownership filters and audit writes remain tenant-scoped and redacted.
- 2025-era initialize, session continuation, GET SSE, DELETE, reconnect, invalid session,
  session limit, expiry, and shutdown behavior are tested on the compatibility path.
- 2026-07-28 discovery/negotiation, tool listing/call, request context, error mapping,
  streaming/cancellation, and malformed modern envelopes are tested on the v2 path.
- Origin/Host checks, body size, request rate limits, CORS, error handling, `/healthz`,
  `/readyz`, `/metrics` auth, and correlation logging remain covered.
- Run official MCP conformance checks applicable to both protocol eras, in addition to this
  project's integration coverage.

### Canary requirements

- Start with a small, reversible cohort and no changes to authorization policy.
- Require explicit success thresholds for auth failures, 4xx/5xx, tool error rate, latency,
  active sessions, audit completeness, and MongoDB readiness before expanding.
- Verify client protocol-era distribution and session reconnect behavior.
- Exercise rollback during canary and confirm new sessions are accepted by the v1 path;
  document that already-established session continuity may require reconnect.
- Stop rollout on any cross-tenant signal, missing audit records, unexpected auth bypass,
  or unexplained changes in tool results.

## Acceptance criteria for Phase 7B

- [x] Repository branch, clean tree, remote, baseline, and main/develop relationship recorded.
- [x] Existing SDK, Node engine, and project scripts recorded.
- [x] Recovery decision documented from the supplied old-folder comparison.
- [x] Official v2 package names/versions and protocol/auth/transport considerations researched.
- [x] Existing architecture invariants and migration/rollback requirements documented.
- [x] This preparation document is the only intended repository change.
- [ ] Requested final verification commands pass (results recorded in the Phase 7B report).

## Rollback plan

The rollback baseline is the unchanged v1 tree at
`0eeedab732e0b51ef28b546ed20d3e7fe157a01d` on `develop`, using
`@modelcontextprotocol/sdk` 1.32.2 and the existing sessionful Streamable HTTP transport.
Keep migration work isolated and preserve this baseline as a deployable/rebuildable
artifact. Roll back by disabling modern traffic/canary routing and deploying the v1 artifact;
do not attempt an in-place SDK downgrade on the migration branch. Any schema or persisted
data changes require a separately reviewed backward-compatibility plan; the intended SDK
migration should not require data migrations. Existing v1 sessions may need clients to
reconnect after a process rollback.

## Open questions

1. Which MCP clients and protocol revisions are in production, and is 2025-era
   sessionful compatibility required for all clients?
2. Can the v2 HTTP handler's per-request model preserve the current session owner binding,
   session limits, idle cleanup, SSE behavior, and shutdown guarantees, or is a transitional
   sessionful transport needed?
3. Which adapter best preserves the existing Express middleware sequence: direct
   `createMcpHandler` with an adapter, or the official Express adapter?
4. What is the exact v2 callback/context API needed to carry `Principal`, `AuthInfo`, request
   id, logger, and cancellation signal safely?
5. What client-level canary, rollback thresholds, and session reconnection expectations
   should operations approve?
6. Which supported Node versions are actually used in CI and production, and what exact
   engine constraints apply to the chosen adapter release?

## Verification record

Repository check commands requested by the Phase 7B task are recorded in the final report.
The audit does not fix unrelated source issues and does not assert production readiness.
