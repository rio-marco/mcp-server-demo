# API Reference

Base URL is `PUBLIC_BASE_URL` (local development default: `http://127.0.0.1:8080`). All MCP requests require
`Authorization: Bearer <access token>`.

## HTTP endpoints

| Method | Path                                        | Auth           | Description                                                   |
| ------ | ------------------------------------------- | -------------- | ------------------------------------------------------------- |
| GET    | `/healthz`                                  | none           | Liveness. `{ status: "ok", service, version, uptimeSeconds }` |
| GET    | `/readyz`                                   | none           | Readiness. `200` when MongoDB is connected, else `503`        |
| GET    | `/.well-known/oauth-protected-resource`     | none           | RFC 9728 protected-resource metadata                          |
| GET    | `/.well-known/oauth-protected-resource/mcp` | none           | Same metadata, resource-path form                             |
| GET    | `/metrics`                                  | Bearer (token) | Prometheus metrics; only mounted when `METRICS_ENABLED=true`  |
| POST   | `/mcp`                                      | Bearer         | Initialize a session or send a JSON-RPC message               |
| GET    | `/mcp`                                      | Bearer         | Open the server→client SSE stream for a session               |
| DELETE | `/mcp`                                      | Bearer         | Terminate a session                                           |

### `/mcp` session rules

- `POST /mcp` **without** `Mcp-Session-Id` must be a JSON-RPC `initialize` request. The
  response includes an `Mcp-Session-Id` header to send on all later requests.
- `GET`/`DELETE` and subsequent `POST`s require `Mcp-Session-Id`; if it is missing the
  response is `400`.
- A session id owned by a different principal, or an unknown id, returns `404`.
- Sessions are limited per principal and globally; an `initialize` over a limit returns
  `429`.
- JSON-RPC batch arrays are rejected with `400` (single message only).
- A browser request with a disallowed `Origin` header returns `403`. Requests without an
  `Origin` (server-to-server clients) are allowed.
- JSON responses are returned (`enableJsonResponse`); SSE is used for streaming.

### Error envelope (HTTP)

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "You do not have permission to call the \"create_report\" tool.",
    "requestId": "..."
  }
}
```

Common statuses: `400` validation (including a missing session id or a batch payload),
`401` unauthenticated/invalid/expired token, `403` forbidden or disallowed Origin, `404`
unknown route/session, `413` body too large, `429` rate limited or session limit reached,
`503` not ready.

## MCP tools

Tool calls that fail return an MCP result with `isError: true` and a safe text message.
Successful calls return both a JSON text content item and `structuredContent`.

### `get_user_profile`

Returns the authenticated user's profile. Calls JIT provisioning when enabled.

- Input: `{}` (strict — no fields accepted)
- Required permission: `profile:read`
- Output:

```json
{
  "id": "demo-user",
  "tenantId": "demo-tenant",
  "email": "demo@example.com",
  "displayName": "Demo User",
  "roles": ["analyst"],
  "permissions": ["profile:read", "report:read", "report:write", "stats:read"],
  "status": "active",
  "createdAt": "2026-01-01T00:00:00.000Z"
}
```

### `get_dashboard_stats`

Report statistics for the caller within their tenant.

- Input:

```json
{ "range": "30d" }
```

`range` is optional: `"7d" | "30d" | "90d"` (default `"30d"`). Strict object.

- Required permission: `stats:read`
- Output:

```json
{
  "range": "30d",
  "totalReports": 3,
  "reportsByStatus": { "draft": 2, "published": 1 },
  "reportsByCategory": { "finance": 2, "other": 1 },
  "reportsLast7Days": 1,
  "generatedAt": "2026-01-01T00:00:00.000Z"
}
```

### `create_report`

Creates a report owned by the caller. Requires write permission.

- Input:

```json
{
  "title": "Q1 review",
  "summary": "Quarterly numbers",
  "category": "finance",
  "priority": "high"
}
```

- `title`: string, 1–200 chars
- `summary`: string, 1–5000 chars
- `category`: `finance | growth | operations | compliance | other`
- `priority`: optional `low | medium | high | critical` (default `medium`)
- Strict object; identity fields are rejected.
- Required permission: `report:write`
- Output:

```json
{
  "id": "65f...",
  "tenantId": "demo-tenant",
  "userId": "demo-user",
  "title": "Q1 review",
  "summary": "Quarterly numbers",
  "category": "finance",
  "priority": "high",
  "status": "draft",
  "createdAt": "2026-01-01T00:00:00.000Z"
}
```

### `list_reports`

Lists reports owned by the caller within their tenant, newest first. Supports cursor and
offset pagination; page size is capped at 100 and offset at 10 000.

- Input (all optional, strict):

```json
{
  "limit": 20,
  "cursor": "eyJ2IjoxLCJjcmVhdGVkQXQiOi...",
  "offset": 0,
  "status": "draft",
  "category": "finance"
}
```

- `limit`: integer `1..100` (default `20`)
- `cursor`: opaque value from a previous `nextCursor`; do not construct it yourself
- `offset`: integer `0..10000`; mutually exclusive with `cursor`
- `status`: `draft | submitted | approved | archived`
- `category`: `finance | growth | operations | compliance | other`
- Required permission: `report:read`
- Output:

```json
{
  "items": [
    {
      "id": "65f...",
      "tenantId": "demo-tenant",
      "userId": "demo-user",
      "title": "Q1 review",
      "summary": "Quarterly numbers",
      "category": "finance",
      "priority": "high",
      "status": "draft",
      "createdAt": "2026-01-01T00:00:00.000Z"
    }
  ],
  "nextCursor": "eyJ2IjoxLCJjcmVhdGVkQXQiOi...",
  "hasMore": true,
  "limit": 20
}
```

Pass `nextCursor` back as `cursor` to fetch the next page. When `hasMore` is false,
`nextCursor` is `null`.

## Metrics

When `METRICS_ENABLED=true`, `GET /metrics` returns Prometheus text exposition. It requires
`Authorization: Bearer <METRICS_TOKEN>` and returns `401` otherwise. When disabled, the
route is absent (`404`). Exported series include HTTP request counts/durations, tool call
counts/durations by outcome, auth/authz failure counts, and active session count. Labels are
bounded and never include tokens, user ids, tenant ids, or raw URLs.

## Example: raw JSON-RPC over Streamable HTTP

```bash
TOKEN=$(npm run dev:token -- --user=demo-user --tenant=demo-tenant --roles=analyst 2>/dev/null | tail -1)

# 1) initialize (capture the session id)
curl -si http://127.0.0.1:8080/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'

# 2) send notifications/initialized and then call a tool, reusing Mcp-Session-Id
```

For network/LAN deployment, use the HTTPS `PUBLIC_BASE_URL` and `AUTH_MODE=jwt`; `AUTH_MODE=dev` is loopback-only.

Most clients should use the official SDK instead:

```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const transport = new StreamableHTTPClientTransport(new URL("http://127.0.0.1:8080/mcp"), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
const client = new Client({ name: "example", version: "1.0.0" });
await client.connect(transport);

const result = await client.callTool({ name: "get_user_profile", arguments: {} });
console.log(result.structuredContent);
await client.close();
```
