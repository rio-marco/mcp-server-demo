# Phase 8B: Working MCP demo

This guide runs the existing Streamable HTTP server and a separate client built with
`@modelcontextprotocol/sdk` v1.32.2. The local development token exercises the server's
normal authentication, authorization, tenant scoping and audit path. This demo is not a
production deployment recipe.

## Prerequisites

- Node.js 20.19 or newer and npm
- MongoDB 6 or newer, running locally or reachable by URI
- This repository's dependencies installed with `npm install`

## MongoDB and environment

Start MongoDB locally, for example with your existing MongoDB service, then copy the
example configuration and set a private development secret of at least 32 characters:

```bash
cp .env.example .env
```

Set `MONGODB_URI` to your local or isolated demo database, such as
`mongodb://127.0.0.1:27017/bai_mcp_demo`. For this local-only flow keep
`AUTH_MODE=dev`, `NODE_ENV=development`, `HOST=127.0.0.1`, and matching `PUBLIC_BASE_URL`
and `DEV_AUTH_AUDIENCE` values (`http://127.0.0.1:8080` by default). Dev auth is
loopback-only; do not bind it to a LAN IP. The checked-in example secret is illustrative;
replace it for your local setup. Never use dev auth in production.

The demo client reads `MCP_SERVER_URL` (default `http://127.0.0.1:8080/mcp`),
`MCP_CLIENT_TIMEOUT_MS` (default `15000`) and `DEMO_AUTH_TOKEN`. Set the token only in your
shell; do not add it to `.env`, source control, screenshots or logs.

## Start the server

```bash
npm run dev
```

The server connects to MongoDB and builds indexes before listening. Check liveness and
readiness in another terminal:

```bash
curl http://127.0.0.1:8080/healthz
curl http://127.0.0.1:8080/readyz
```

MCP endpoint: `http://127.0.0.1:8080/mcp`.

## Mint a demo token and connect

In another terminal, mint a short-lived token using the server's configured local dev
secret. The token command prints the credential once; put it directly into the environment
without echoing or saving it in the repository:

```bash
export DEMO_AUTH_TOKEN="$(npm run --silent dev:token -- --user=demo-user --tenant=demo-tenant --roles=analyst --scopes=mcp:read,mcp:write)"
export MCP_SERVER_URL=http://127.0.0.1:8080/mcp
npm run demo:client
```

The client initializes an MCP session, lists tool names and descriptions, and calls
`get_user_profile`, `get_dashboard_stats`, and `list_reports`. To also create a report,
run `npm run demo:client -- --create-report`. Creation requires `report:write`; a local
`analyst` dev token with `mcp:write` receives that permission through the existing policy.
The created report belongs to the token's user and tenant. Re-running this option creates
another isolated demo report.

To demonstrate read-only authorization, mint another token with `--roles=viewer
--scopes=mcp:read` and attempt the write option. The server rejects the tool call. To
demonstrate tenant isolation, use a different `--tenant` value and observe that its report
list and counts do not include the first tenant's data.

## Example output

Tool names/descriptions are printed first, followed by formatted structured JSON, for
example:

```text
Connected and initialized: http://127.0.0.1:8080/mcp
Available tools:
- get_user_profile: Get the authenticated user's profile.
- get_dashboard_stats: Summarize the caller's report activity.
- list_reports: List reports owned by the authenticated user within their tenant...
- create_report: Create a new report owned by the authenticated user...
get_dashboard_stats result: {
  "totalReports": 0,
  "reportsByStatus": {}
}
```

Actual profile fields and report counts depend on the isolated database and token identity.

## Authentication and authorization

Every MCP request requires `Authorization: Bearer <token>`. The client sends the token
from `DEMO_AUTH_TOKEN`; it does not bypass the server middleware. In `AUTH_MODE=dev`,
the token must be signed by the configured `DEV_AUTH_JWT_SECRET`, issuer and audience and
must not be expired. In `AUTH_MODE=jwt`, provide a valid issuer token accepted by the
configured JWKS/public key, audience, algorithm and claim mapping. Tool permissions are
derived from the verified principal. User and tenant ownership are never taken from tool
arguments.

## Troubleshooting

- **MongoDB unavailable / `/readyz` returns 503:** start MongoDB and verify `MONGODB_URI`
  and database access. The process must connect before binding its HTTP listener.
- **401 / authentication failure:** confirm the token was minted for this server's issuer
  and audience, has not expired, and uses the same auth configuration as the server.
  Remint it; never paste it into logs or support messages.
- **Permission denied:** use a principal with the permission required by the tool. Read
  tools require read permissions; `create_report` requires `report:write`.
- **Connection refused / timeout:** check the server is listening, `MCP_SERVER_URL` points
  to `/mcp`, and the configured client timeout is sufficient.
- **Host/origin rejection:** use the configured host and avoid adding an unapproved browser
  `Origin`; server-to-server clients do not send one by default.
- **Dev token command refuses to run:** the local demo token helper only works when the
  server configuration has `AUTH_MODE=dev`; it is intentionally unavailable in JWT mode.
