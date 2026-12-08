# MCP client connection guide

This guide connects independent clients to a local, isolated Phase 10E fixture. The fixture
binds HTTP to loopback, starts a temporary in-memory MongoDB server, provisions test JWTs,
and writes them to a mode-0600 file under `/tmp`. It uses development authentication and
must not be exposed through a tunnel or public interface.

## Start the local fixture

From the repository root, build the stdio entry point and start the fixture:

```sh
npm run build
npm exec -- tsx scripts/phase10e-fixture.ts
```

The fixture prints its local URL and credential-file path, but never prints token values.
The default endpoint is `http://127.0.0.1:8093/mcp`. It uses MongoDB port `27189`; change
these with `PHASE10E_PORT` and `PHASE10E_MONGO_PORT` if either port is occupied. Stop the
fixture with Ctrl-C. The test database is in memory and the credential file is removed on
normal shutdown.

In a second terminal:

```sh
export PHASE10E_RUNTIME_FILE=/tmp/bai-mcp-phase10e-runtime.json
```

The file contains Alice, Bob, second-tenant, viewer, invalid, and expired test credentials,
plus child-process configuration for stdio. Keep it private and use only on this local
fixture.

## Standalone Node.js client

The repository's separately runnable example uses the official TypeScript/JavaScript MCP
SDK client and does not import server test helpers:

```sh
node examples/phase10e/node-client.mjs --transport=http --principal=alice --list-invoices
node examples/phase10e/node-client.mjs --transport=http --principal=alice --create-invoice
node examples/phase10e/node-client.mjs --transport=stdio --principal=alice --list-invoices
node examples/phase10e/node-client.mjs --transport=stdio --principal=alice --get-invoice=<invoice-id>
```

The create example calls `create_invoice`, then retrieves the returned invoice ID with
`get_invoice`. Output is JSON. Errors go to stderr; bearer tokens are redacted.
`--principal=bob` and `--principal=tenantB` select the other fixture identities.

## Official Python MCP SDK

Tested with Python 3.12.3 and `mcp==2.3.0`:

```sh
python3 -m venv /tmp/bai-mcp-python-venv
/tmp/bai-mcp-python-venv/bin/pip install -r examples/phase10e/requirements.txt
/tmp/bai-mcp-python-venv/bin/python examples/phase10e/python-client.py \
  --transport http --principal alice --list-invoices
/tmp/bai-mcp-python-venv/bin/python examples/phase10e/python-client.py \
  --transport stdio --principal alice --list-invoices
```

Create a controlled draft over HTTP and print its result:

```sh
/tmp/bai-mcp-python-venv/bin/python examples/phase10e/python-client.py \
  --transport http --principal alice --create-invoice
```

Pass that invoice ID to a later HTTP or stdio run with `--get-invoice <invoice-id>` to
confirm persistence across client sessions and transports. For a different HTTP JWT, set
`MCP_ACCESS_TOKEN`; the HTTP client supplies it through its authorization header. The stdio
example passes the token through `MCP_STDIO_ACCESS_TOKEN` to the child server process.

## MCP Inspector

Inspector 2.17.0 was tested with Node.js 24.22.1. Current Inspector releases require a
patched Node 22/24/26 runtime; use a supported version when running the commands below.
For a valid HTTP request, load the temporary bearer into a shell variable without printing
it:

```sh
export MCP_ACCESS_TOKEN="$(jq -r '.tokens.alice' "$PHASE10E_RUNTIME_FILE")"
npx --yes @modelcontextprotocol/inspector@2.17.0 --cli \
  --transport http --server-url http://127.0.0.1:8093/mcp \
  --header "Authorization: Bearer $MCP_ACCESS_TOKEN" \
  --method initialize --format json
npx --yes @modelcontextprotocol/inspector@2.17.0 --cli \
  --transport http --server-url http://127.0.0.1:8093/mcp \
  --header "Authorization: Bearer $MCP_ACCESS_TOKEN" \
  --method tools/list --format json
npx --yes @modelcontextprotocol/inspector@2.17.0 --cli \
  --transport http --server-url http://127.0.0.1:8093/mcp \
  --header "Authorization: Bearer $MCP_ACCESS_TOKEN" \
  --method tools/call --tool-name get_user_profile --tool-args-json '{}' --format json
npx --yes @modelcontextprotocol/inspector@2.17.0 --cli \
  --transport http --server-url http://127.0.0.1:8093/mcp \
  --header "Authorization: Bearer $MCP_ACCESS_TOKEN" \
  --method tools/call --tool-name list_invoices --tool-args-json '{"limit":10}' --format json
```

Create and then retrieve an invoice using Inspector:

```sh
npx --yes @modelcontextprotocol/inspector@2.17.0 --cli \
  --transport http --server-url http://127.0.0.1:8093/mcp \
  --header "Authorization: Bearer $MCP_ACCESS_TOKEN" \
  --method tools/call --tool-name create_invoice \
  --tool-args-json '{"customerName":"Inspector demo","description":"Controlled draft","lineItems":[{"description":"Service","quantity":1,"unitPrice":"7.50"}],"currency":"INR","taxRate":"18"}' \
  --format json
```

Copy the returned `structuredContent.id`, then call `get_invoice` with
`--tool-args-json '{"invoiceId":"<id>"}'` in a later invocation.

For stdio, pass the fixture's required environment to the child process. This avoids
committing credentials into Inspector configuration:

```sh
mapfile -t SERVER_ENV < <(jq -r '.stdioEnv | to_entries[] | .key + "=" + .value' "$PHASE10E_RUNTIME_FILE")
INSPECTOR_ENV=()
for pair in "${SERVER_ENV[@]}"; do INSPECTOR_ENV+=(-e "$pair"); done
npx --yes @modelcontextprotocol/inspector@2.17.0 --cli \
  "${INSPECTOR_ENV[@]}" --cwd "$PWD" --method initialize --format json \
  node dist/stdio.js
npx --yes @modelcontextprotocol/inspector@2.17.0 --cli \
  "${INSPECTOR_ENV[@]}" --cwd "$PWD" --method tools/list --format json \
  node dist/stdio.js
```

Inspector's one-shot CLI closes each session after a command. The Inspector browser UI was
not tested in this phase. Do not enable interactive OAuth expectations: this server only
accepts configured JWTs and has no OAuth authorization server.

## Authentication checks

The fixture includes invalid and expired bearer tokens. A missing, invalid, or expired
HTTP token should return 401 and a `WWW-Authenticate` bearer challenge. To check without
putting a token in a URL, use a direct MCP request or an Inspector `--header` argument. The
fixture's valid stdio credential is passed as `MCP_STDIO_ACCESS_TOKEN`; removing it causes
stdio startup to fail closed. There is no anonymous or development-token fallback.

HTTP bearer tokens are sent on each request. Stdio credentials are supplied to the local
server subprocess. These are the tested auth mechanisms; OAuth login, refresh, and client
registration are not implemented here. Missing, invalid, and expired credentials are
rejected; they do not trigger an anonymous fallback.

## Multiple clients and isolation

With the fixture running and Alice's test invoice created, run:

```sh
node examples/phase10e/multi-client-check.mjs
```

The check opens three concurrent authenticated HTTP sessions (Alice, Bob, and a user in a
different tenant), runs concurrent invoice listings, verifies distinct session IDs and
empty results for Bob and the other tenant, then tries Alice's session ID using Bob's
token. The cross-identity attempt must receive 404 with no owner identity in the response.

## Troubleshooting

- `ECONNREFUSED`: start the fixture and use the exact `/mcp` URL it prints.
- 401 with Inspector: confirm the token file belongs to the currently running fixture;
  restarting it rotates the ephemeral signing secret.
- Node Inspector rejects the runtime: use a supported patched Node release (Inspector 2.17.0
  reported Node 24.22.1 as its supported minimum in the tested 24 line).
- stdio exits immediately: rebuild with `npm run build`, keep the fixture's
  `stdioEnv` values intact, and check stderr. stdout is reserved for MCP messages.
- Port already occupied: set `PHASE10E_PORT` and `PHASE10E_MONGO_PORT` before starting the
  fixture, then use its printed HTTP endpoint.
- Python imports the wrong SDK: run in the documented isolated virtual environment and
  verify `python -c 'import importlib.metadata as m; print(m.version("mcp"))'` reports 2.3.0.

The tested Python HTTP client configures authentication through the SDK's custom
`httpx2.AsyncClient` header. Python stdio uses the official SDK subprocess environment
parameter. Other clients may expose these settings differently; only the clients and
versions in [`PHASE10_CLIENT_COMPATIBILITY.md`](PHASE10_CLIENT_COMPATIBILITY.md) were tested.
