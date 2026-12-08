# Phase 10E: Third-party MCP client compatibility

This phase checks real client processes against a running BAI MCP Server. It is an
interoperability smoke test, not a claim that every MCP client is compatible.

## Tested clients and runtime

| Client                         | Version                            | Runtime         | Streamable HTTP | stdio  |
| ------------------------------ | ---------------------------------- | --------------- | --------------- | ------ |
| MCP Inspector CLI              | 2.17.0                             | Node.js 24.22.1 | Passed          | Passed |
| Standalone Node client example | `@modelcontextprotocol/sdk` 1.32.2 | Node.js 24.12.0 | Passed          | Passed |
| Official Python MCP SDK client | `mcp` 2.3.0                        | Python 3.12.3   | Passed          | Passed |

Every client negotiated MCP protocol version `2025-11-25`. Inspector's CLI was used for
these checks; the browser UI was not part of this run. The Node example is a separate
process and uses the server's already-installed official SDK package, so it is useful for
connection examples but is not an independently implemented protocol stack. Inspector and
the Python SDK provide the independent client implementations in this phase.

## Results

- Inspector completed `initialize`, protocol negotiation, `tools/list`, and calls to
  `get_user_profile`, `list_invoices`, `create_invoice`, and `get_invoice` over HTTP.
- Inspector completed `initialize`, protocol negotiation, `tools/list`, and calls to
  `get_user_profile` and `list_invoices` over stdio.
- The Node example connected and called `get_user_profile`, `list_invoices`, and
  `get_invoice` over both transports. It also created a controlled draft and retrieved it.
- Python SDK 2.3.0 connected over HTTP and stdio, discovered tools, called the profile and
  invoice tools, created a controlled draft over HTTP, and retrieved that same persisted
  invoice in a later stdio session.
- Three authenticated HTTP clients (two users in one tenant and a user in a second tenant)
  opened distinct sessions and issued concurrent `list_invoices` calls. Alice saw her own
  invoices; Bob and the second-tenant principal saw none. Reusing Alice's session ID with
  Bob's bearer token returned 404 and no Alice identity data.
- Missing, invalid, and expired HTTP bearer credentials received HTTP 401 with a bearer
  challenge. A valid `MCP_STDIO_ACCESS_TOKEN` authenticated stdio clients on both the Node
  and Python SDK implementations. Missing, invalid, and expired stdio credentials failed
  closed without returning protocol data or echoing token values.

The draft invoice used a reserved `.invalid` email domain and test-only data. The fixture
uses an in-memory MongoDB instance and temporary development JWTs; it does not validate a
real issuer, production MongoDB, HTTPS proxy, or deployment environment.

## Authentication behavior

For HTTP clients, send the verified JWT as `Authorization: Bearer <token>` on every MCP
request. The Python example places that header on its HTTP client; the Node example uses
the SDK transport's `requestInit`; Inspector's CLI uses its explicit `--header` option.
The server does not implement an OAuth authorization server. Inspector's OAuth flow is not
evidence of OAuth compatibility with this server.

For stdio, the client process must set `MCP_STDIO_ACCESS_TOKEN` in the environment of the
spawned server. Node's SDK and Python's stdio transport accept explicit child-process
environment variables. Do not place a production token in shared process arguments or
committed client configuration.

## Reproduction

See [`CLIENT_CONNECTION_GUIDE.md`](CLIENT_CONNECTION_GUIDE.md) for exact fixture setup,
commands, tool calls, negative authentication examples, and troubleshooting.

The references used for current client behavior are the [MCP Inspector project and CLI
documentation](https://github.com/modelcontextprotocol/inspector) and the [official Python
SDK](https://github.com/modelcontextprotocol/python-sdk). Versions above are the versions
actually used for this phase's runs.
