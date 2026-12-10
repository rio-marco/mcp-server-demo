# Development Guide

## Setup

```bash
npm install
cp .env.example .env
npm run dev
```

For local development keep `HOST=127.0.0.1`, `PUBLIC_BASE_URL=http://127.0.0.1:8080`, and
`DEV_AUTH_AUDIENCE=http://127.0.0.1:8080` with `AUTH_MODE=dev`. Mint tokens with:

```bash
npm run dev:token -- --user=alice --tenant=acme --roles=analyst --scopes=mcp:read,mcp:write
```

Options: `--user`, `--tenant`, `--roles` (comma separated), `--scopes`, `--email`, `--name`,
`--ttl` (seconds). Dev tokens are refused when `AUTH_MODE=jwt`.

`AUTH_MODE=dev` is loopback-only. For LAN or remote access use `AUTH_MODE=jwt`, bind
`HOST` to the intended interface, set `PUBLIC_BASE_URL` to the real HTTPS URL, configure
`JWT_ISSUER`/`JWT_AUDIENCE`/JWKS or a pinned key, and do not expose dev auth through a tunnel.

For a local stdio MCP client, build the project and configure it to launch
`node /absolute/path/to/dist/stdio.js`. Set `MCP_STDIO_ACCESS_TOKEN` in the client process
environment; the server verifies it with the configured JWT verifier. Stdio writes protocol
frames only to stdout and sends diagnostics to stderr. Dev tokens are for local development
and must not be exposed through a public HTTP endpoint or tunnel.

For the isolated Phase 10E fixture and third-party client examples, see
[`CLIENT_CONNECTION_GUIDE.md`](CLIENT_CONNECTION_GUIDE.md).

## Quality gates

Run these before committing:

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
```

Tests use `mongodb-memory-server` (no external MongoDB) and bind an ephemeral port, so they
are safe to run in CI.

The network hardening tests cover Host/Origin enforcement, CORS preflight, request-size and
rate limits, trusted proxy handling, HTTPS enforcement, and graceful drain behavior. See
[`PRODUCTION_DEPLOYMENT.md`](PRODUCTION_DEPLOYMENT.md) before configuring a remote listener.

## Conventions

- **ESM + NodeNext**: relative imports must use the `.js` extension, e.g.
  `import { getTool } from "./tools/index.js"`.
- **Type imports**: use `import type { ... }` for type-only imports (enforced by ESLint
  `consistent-type-imports`).
- **No `any`** where avoidable; validate unknown input with Zod.
- **Errors**: throw `AppError` with a stable code; never leak internal details.
- **Logging**: use `getLogger()` (request-scoped) and structured `{ event, ... }` fields;
  never log tokens, secrets, or full request bodies.
- **TypeScript** is pinned to `~5.9.3` because `typescript-eslint` does not yet support
  TypeScript 6+.

## Adding a tool

1. Create `src/tools/<name>.ts` using `defineTool`:

   ```ts
   import { z } from "zod";
   import { PERMISSIONS } from "../types/principal.js";
   import { defineTool } from "./types.js";

   const inputSchema = z.object({/* fields */}).strict();
   const outputSchema = z.object({/* fields */});

   export const myTool = defineTool({
     name: "my_tool",
     title: "My tool",
     description: "What it does and its authorization requirements.",
     access: "read", // or "write"
     requiredPermission: PERMISSIONS.STATS_READ,
     inputSchema,
     outputSchema,
     async handler(input, ctx) {
       // Use ONLY ctx.principal for identity/tenant. Never trust input for ownership.
       return {/* must match outputSchema */};
     },
   });
   ```

2. Register it in `src/tools/index.ts` (`tools` array).
3. If you introduce a new permission, add it to `src/types/principal.ts` (`PERMISSIONS`)
   and map it to roles/scopes in `src/authorization/policy.ts`.
4. Add tests under `tests/` — cover happy path, validation failure, authorization denial,
   and cross-tenant/user isolation where relevant.
5. Run the quality gates.

## Testing MCP end to end

`tests/helpers/mcp.ts` starts the real app on an ephemeral port and connects the official
SDK client:

```ts
const server = await startTestServer(config);
const { client, transport } = await connectMcpClient(server.url, token);
const result = await client.callTool({ name: "get_user_profile", arguments: {} });
```

See `tests/integration/mcpServer.test.ts` for session lifecycle, identity, isolation,
ownership, and rate-limit examples. Related suites:

- `tests/integration/listReports.test.ts` — cursor/offset pagination, limits, isolation.
- `tests/integration/transportCompatibility.test.ts` — Origin 403, missing-session 400,
  batch rejection, session caps, SSE-aware reaping.
- `tests/integration/metrics.test.ts` — metric correctness and endpoint security. Call
  `resetMetrics()` between tests because the registry is process-global.
- `tests/integration/networkSecurity.test.ts` — Host/CORS, forwarded headers, HTTPS, request
  size, authentication-failure and operation limits.
- `tests/integration/externalJwt.test.ts` — local mock JWKS, signature/claims and key rotation.
- `tests/unit/outboundUrl.test.ts` — SSRF URL/address validation (inject a fake resolver).

## Dependency notes

- `pino-pretty` is a runtime dependency because development logging uses its transport;
  it is not loaded when `NODE_ENV` is not `development`.
- `ipaddr.js` is a direct dependency of the outbound URL validator; do not hand-roll IP
  range parsing.
- `mongodb-memory-server` downloads a `mongod` binary on first run and caches it.
- `vitest` config uses `pool: "forks"` with `fileParallelism: false` to avoid cross-file
  database/global-config/metrics interference.
