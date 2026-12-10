# Coinremitter integration

The adapter is a server-side REST client used by four existing MCP tool definitions. `src/coinremitter/client.ts` uses a configured base URL and fixed POST paths. The MCP registration remains centralized in `src/tools/index.ts`; `src/tools/executor.ts` performs the normal authentication, permission check, input/output validation, metrics, and MongoDB audit record. The existing MongoDB invoice tools are separate and unchanged.

## Configuration

Set these values in the server environment (never in a frontend):

```dotenv
COINREMITTER_BASE_URL=http://192.168.0.140:3005/v1
COINREMITTER_API_KEY=
COINREMITTER_API_PASSWORD=
```

The base URL may use HTTP or HTTPS, must not contain user info, query, or fragment, and is fixed by server configuration. Tool arguments cannot select a URL, path, or header. Invoice tools fail safely when either credential is absent. Rate endpoints do not send credentials. The supplied default is plain HTTP on a private LAN, so protect that network path; use HTTPS when available.

## MCP tools and permissions

| Tool                                    | REST endpoint                   | Permission      | Access                                                           |
| --------------------------------------- | ------------------------------- | --------------- | ---------------------------------------------------------------- |
| `coinremitter_create_invoice`           | `POST /invoice/create`          | `invoice:write` | Write; side effect; clients should require explicit confirmation |
| `coinremitter_get_invoice`              | `POST /invoice/get`             | `invoice:read`  | Read                                                             |
| `coinremitter_get_crypto_to_fiat_rate`  | `POST /rate/crypto-to-fiat`     | `stats:read`    | Read                                                             |
| `coinremitter_get_supported_currencies` | `POST /rate/supported-currency` | `stats:read`    | Read                                                             |

Every tool call requires a verified authenticated MCP context. The existing JWT role/scope mapping supplies the above permissions; tokens may carry `invoice:read`, `invoice:write`, or `stats:read` scopes, or roles already granting them. Create invoice is registered with write/destructive and open-world annotations. The normal executor writes outcome, tool, request id, user, tenant, and timestamp to the audit system. It does not receive raw request arguments in audit metadata.

The demo-client uses the write annotation to require a session-bound user confirmation before its own `tools/call`. MCP annotations are advisory; the MCP server does not have a separate confirmation token/handshake. Other MCP clients can invoke the tool directly if the user is authenticated and authorized for `invoice:write`. Server-side protections are authentication, authorization, validation, and auditing.

## Input and output behavior

- Create invoice requires a string `amount` and an explicit three-letter `fiat_currency` code (for example `USD` or `INR`). It also accepts optional name, email, expiry, notification/redirect URLs, description, and custom data fields. Amounts remain decimal strings and are never converted to JavaScript numbers. Valid fiat codes are normalized to uppercase; the integration never silently defaults to a fiat currency. A fiat denomination does not determine or select the cryptocurrency payment network/wallet.
- Create invoice uses the wallet associated with the configured Coinremitter API key/password. The REST endpoint has no coin or network selection field. The natural-language planner asks the user to confirm which network that credential-linked wallet uses before proposing an invoice. It does not infer the wallet from a prompt. The explicit UI write confirmation is still required after the proposal.
- Get invoice accepts a seven-character `invoice_id`.
- Crypto-to-fiat accepts a Coinremitter coin symbol, positive string `crypto_amount`, and optional three-letter fiat code. For a conversion prompt mentioning USDT, the demo-client first calls the discovered read-only supported-currencies tool through MCP. If multiple networks match (for example `USDTERC20` and `USDTTRC20`), it asks the user to choose. It passes the exact resolved symbol to the model and validates the resolved arguments again.
- Coinremitter's supported-currency endpoint lists coin/network symbols; it does not, in the documented response, establish supported fiat codes. If the requested fiat (including INR) is not explicitly present in the catalog, the planner asks whether to attempt the rate request. A user can explicitly request an attempt, but the provider may reject an unsupported fiat code.
- Supported currencies takes an empty object.

Inputs use strict server-side Zod schemas; unknown fields are rejected, fiat codes are validated against runtime ISO currency codes, and coin symbols are syntax-checked and normalized to uppercase. The demo-client also validates discovered JSON Schema patterns, common formats (email, URI, date-time, date, time, UUID), enums, and `additionalProperties`; server-side Zod validation remains the final enforcement. The adapter sends JSON and credential headers only to the fixed invoice endpoints, rejects redirects, and uses a 10-second timeout. It validates the documented success envelope and data shape before returning the API response. Non-JSON, malformed, HTTP-error, network, and timeout results become safe generic tool errors; raw provider error bodies and headers are not returned. Sensitive-looking response fields and echoed credential strings are removed/redacted.

Successful result data reflects Coinremitter's response. Invoice status and payment data are not inferred or fabricated. No webhook endpoint or automatic fulfillment is implemented. Coinremitter notifications are unsigned and must not be treated as proof of payment; any future payment fulfillment must independently fetch the invoice with `/invoice/get` and verify its status.

## Security notes and limitations

Credentials are read from server config only and are never included in MCP schemas, call arguments, audit metadata, or application logs. The base URL is administrator-controlled; restricting outbound egress to the configured Coinremitter host is recommended. The LAN default uses plaintext HTTP and relies on a trusted network. The adapter does not implement webhook verification, retries, idempotency, or order fulfillment. This integration is not a production-readiness claim; validate provider behavior, deployment network controls, and operational limits before use with valuable payments.
