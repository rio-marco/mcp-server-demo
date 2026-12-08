# Phase 10: Universal MCP server foundation

## Objective

Keep the BAI MCP tools and authorization policy independent of client vendors and support
both remote Streamable HTTP and local stdio MCP clients. Integrations remain opt-in through
standard MCP transports and verified identity rather than vendor-specific packages.

## Phased plan

| Phase | Scope                                                                                                | Status |
| ----- | ---------------------------------------------------------------------------------------------------- | ------ |
| 10A   | Transport-neutral tool context, authenticated stdio transport, and setup docs                        | Done   |
| 10B   | Independent wire-level interoperability tests for stdio and Streamable HTTP                          | Done   |
| 10C   | External JWT issuer verification, principal mapping, and OAuth architecture review                   | Done   |
| 10D   | Production deployment hardening, including host policy, proxy guidance, readiness and scaling limits | Done   |
| 10E   | Real-client interoperability checks with Inspector, Node, and Python MCP clients                     | Done   |

## Phase 10A implementation

The shared `McpServer` factory accepts a transport context resolver. Streamable HTTP continues
to derive context from middleware-attached `AuthInfo`; stdio verifies
`MCP_STDIO_ACCESS_TOKEN` through the same JWT verifier and supplies that verified principal
for each tool call. The existing tool executor retains authorization, strict schema
validation, audit behavior, and tenant ownership enforcement.

The stdio entry point uses the official SDK transport. Its Pino logger writes to stderr, and
the entry point emits no diagnostic data to stdout, which is reserved for MCP framing. The
stdio transport is local process communication; dev authentication remains forbidden in
production and must not be used over a network.

### Phase 10A verification

- `npm test` — 111 tests passed, including an SDK stdio client process that discovers tools,
  resolves the authenticated profile, and creates a persisted invoice.
- `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, and
  `git diff --check` — passed.

## Phase 10B implementation

Independent tests speak the wire protocols directly: HTTP uses Node's native `fetch`, and
stdio uses a spawned server process with native stdin/stdout newline-delimited JSON-RPC.
Neither test client imports or instantiates an MCP SDK client. HTTP coverage exercises
protocol negotiation, session headers, initialized notification, discovery, calls, JSON and
SSE responses, authentication failures, malformed requests, and unknown tools. Ownership
cases use isolated in-memory MongoDB data to check same-tenant user isolation, cross-tenant
isolation, identity-argument rejection, and denied writes. Stdio coverage checks handshake,
discovery, profile and invoice calls, valid/invalid/expired tokens, stdout framing, stderr
diagnostics, and process exit.

The server is built on MCP SDK 1.32.2 and advertises protocol versions
`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, and `2024-10-07`. These tests
exercise the current server's negotiation and request behavior; they are evidence for the
covered wire paths, not a claim of compatibility with every MCP client or feature.

### Phase 10B verification

- `npm test` — 120 tests passed, including the native HTTP and stdio wire clients.
- `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, and
  `git diff --check` — passed.

## Boundaries and remaining work

- The project verifies JWTs but does not implement an OAuth authorization server. A provider
  must issue compatible signed access tokens, or a separate OAuth integration phase is needed.
- Stdio uses one verified token/principal for the process lifetime. Token expiry is checked
  by the shared authorization layer on each tool call; restarting the process refreshes
  identity and permissions.
- Phase 10B tests cover the current independent wire paths. Additional third-party client
  implementations and broader protocol feature coverage remain future interoperability work.
- Stdio currently relies on host/process controls rather than HTTP request rate limiting.
- Production readiness is not claimed. Deployment, OAuth, scaling, and platform interop need
  separate evidence and review.

## Phase 10C: external identity providers

HTTP and stdio continue to use the same provider-neutral `TokenVerifier` interface and
normalized `Principal`. In `AUTH_MODE=jwt`, `jose` verifies signatures against either a
configured JWKS endpoint or a pinned public key, and enforces the configured issuer,
audience, allowed asymmetric algorithms, expiration, and `nbf` (with bounded clock
tolerance). Remote JWKS refresh and cache behavior are handled by `jose`; an unknown `kid`
can trigger refresh after its cooldown. No unverified payload fields are used to construct
the principal.

The configured tenant claim and `sub` form the account lookup identity within the single
configured issuer. Unknown users are denied when `AUTH_JIT_PROVISION=false`; suspended
persisted users are rejected by user resolution. Invoice ownership continues to use the
principal's resolved user and verified tenant. Tool arguments cannot replace either value.
The persisted schema stores tenant plus subject, not issuer; changing the configured issuer
therefore requires a controlled identity migration. Simultaneous multi-issuer account
linking is not implemented.

`JWT_ROLE_MAPPINGS`, `JWT_SCOPE_MAPPINGS`, and `JWT_PERMISSION_MAPPINGS` are optional JSON
objects mapping provider-specific claim values to internal policy names. If omitted, the
existing identity mapping behavior is retained for compatibility. If configured, values
absent from the map are ignored. Mapping targets are validated at startup against the
internal roles, scopes, and permissions. Only verified token claims are considered, and
unknown internal role/scope/permission values do not grant access.

### OAuth architecture decision

The project is an MCP resource server. Its RFC 9728 Protected Resource Metadata and
`WWW-Authenticate` challenge identify an authorization server, but it does not implement
Authorization Server Metadata, client registration, login/consent, authorization codes,
PKCE, token issuance, refresh tokens, or revocation. This phase does not add a partial OAuth
implementation.

For the universal server, integrate with a mature external OAuth 2.1/OIDC authorization
server and configure its issuer, audience, JWKS URI, and claim mappings here. If operating
an authorization server becomes a requirement, design and deliver it as a separately
threat-modeled service using a maintained implementation: publish RFC 8414 metadata; use
Authorization Code with PKCE S256; validate exact registered redirect URIs; issue
resource-bound short-lived access tokens; rotate and revoke refresh tokens; and define
client registration, consent, key rotation, scope policy, logout, persistence, and incident
response. That work must receive its own interoperability, abuse-case, and security review.

### Phase 10C verification

- `npm test` — 130 tests passed across 19 files.
- `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, and
  `git diff --check` — passed.
- External issuer tests use generated local signing keys and an in-process mock JWKS
  endpoint, with no live identity provider.

## Phase 10D: deployment and network hardening

HTTP requests now pass an application Host allowlist, and production MCP requests require
TLS on the connection or an HTTPS assertion from a peer explicitly trusted by IP/CIDR.
Development auth binds only to localhost. CORS remains origin-allowlisted without
credentials, Host and Origin guards run before transport handling, and DNS-rebinding checks
remain enabled. Node's HTTP parser, MCP JSON parser, method routing, and JSON content type
are bounded/validated.

Abuse controls include a global IP limit, a pre-auth MCP IP limit, a bounded 401-failure
counter, per-tenant/user and per-operation limits, lower caps for selected expensive tools,
session caps, and a cap on concurrent POST requests per principal. SSE connections count as
one request and do not consume the POST concurrency budget. Limit/session state remains
in-process; horizontal scaling needs shared infrastructure.

Readiness reports only database and static authentication-configuration state. Logs avoid
raw exception messages and request bodies. HTTP shutdown drains active requests and SSE up
to its deadline before closing sessions and MongoDB; stdio pauses input and waits for active
tool calls up to its deadline. The new
[`PRODUCTION_DEPLOYMENT.md`](PRODUCTION_DEPLOYMENT.md) describes Nginx/HTTPS, external JWT,
firewall, monitoring, and restart configuration.

### Phase 10D verification

- `npm test` — 145 tests across 21 files passed.
- `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, and
  `git diff --check` — passed.
- These checks are implementation evidence, not a production-readiness certification.

## Phase 10E verification

- Actual clients: MCP Inspector CLI 2.17.0, standalone Node SDK client 1.32.2, and official
  Python MCP SDK 2.3.0. Each negotiated `2025-11-25` on the tested transports.
- Each client connected over Streamable HTTP; each also connected over stdio. Invoice
  creation and retrieval were exercised across sessions and transports.
- Concurrent sessions for three principals confirmed user and tenant invoice isolation;
  reuse of one principal's session ID by another principal returned 404.
- `npm test` — 145 tests across 21 files passed. `npm run typecheck`, `npm run lint`,
  `npm run format:check`, `npm run build`, and `git diff --check` passed.
- The results are limited to these client versions and the local fixture. This is not a
  claim of universal client compatibility or production readiness.

See [`PHASE10_CLIENT_COMPATIBILITY.md`](PHASE10_CLIENT_COMPATIBILITY.md) for results and
[`CLIENT_CONNECTION_GUIDE.md`](CLIENT_CONNECTION_GUIDE.md) for setup and commands.
