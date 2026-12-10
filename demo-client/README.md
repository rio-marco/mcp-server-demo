# Generic MCP Demo Client

React/Vite and Express client for third-party MCP servers over Streamable HTTP. It uses the official MCP TypeScript SDK for initialization, tool discovery, and execution; it does not import server business logic or access MongoDB.

## Start

Requires Node.js 20.19+. In `demo-client/`, install dependencies, copy `.env.example` to `.env`, then run `npm run dev:server` and `npm run dev:client` in separate terminals. Open the Vite URL shown by Vite (normally `http://localhost:5173`).

No OpenAI key, billing, credits, or other external AI provider is required for the natural-language prompt flow.

## MCP authentication (backend-managed)

The Add Server UI only asks for a display name and MCP URL. The browser never asks for, stores, or receives MCP bearer tokens.

The demo-client backend uses a server-side credential when connecting to an MCP server:

- `MCP_JWT_PRIVATE_KEY_PATH` + `MCP_JWT_ISSUER` + `MCP_JWT_AUDIENCE` (+ optional subject/tenant/scopes/TTL): preferred. The backend mints a short-lived RS256 JWT and renews it before expiry, and requests fetch a fresh header for every MCP HTTP call.
- `MCP_ACCESS_TOKEN`: fallback only when no signing key is configured. A static token cannot be renewed, so an already expired static JWT is rejected instead of being sent.

If both are configured, the signing key wins. This prevents a stale static token from overriding automatic JWT renewal.

Keep private keys and tokens server-side only. Do not put them in `VITE_*` vars, frontend code, browser storage, logs, or API responses. The backend never exposes signing endpoints.

For this repo's local RSA demo, you can point `MCP_JWT_PRIVATE_KEY_PATH` at the server's local private key and set issuer/audience to match the MCP server JWT config. The minted token uses the same claim shape as `scripts/local-rsa-token.ts` (`tenant_id`, `roles`, `scope`, `sub`, `iss`, `aud`, short `exp`).

Clock handling: the client/server clock must agree. The MCP server validates `iat`/`exp` with `JWT_CLOCK_TOLERANCE_SECONDS` (60 seconds in the local config). The demo client uses `MCP_JWT_CLOCK_SKEW_SECONDS` (default 5) only when deciding whether a static JWT is already expired. For the local loopback demo both sides run on the same host and clock; if you split them across machines, keep NTP/time sync enabled.

## Modes

### Natural Language Prompt (primary)

Enter a natural-language request. The backend resolves the connected MCP server from server-side session state, reads its discovered tools and JSON input schemas, and runs a deterministic local planner. It does not call OpenAI, ChatGPT, or any external LLM API. The plan preview shows the detected tool, extracted arguments, any missing or invalid fields, unsupported requested fields, and whether confirmation is required. Write operations require explicit confirmation before the MCP SDK executes the tool.

Example prompts:

- `Create a Coinremitter invoice for 25 USDT. The customer name is Ronak.`
- `Get invoice details for invoice ID ABC1234.`
- `Get the current crypto to fiat exchange rate.` (asks for the missing crypto and amount)
- `Show supported Coinremitter currencies.`

### Manual Tool Calling (secondary)

After connecting, select a discovered tool, fill a dynamic form generated from the tool's JSON Schema, prepare the call, review the exact arguments, and confirm write operations. Read-only tools (`readOnlyHint: true`) can execute without the write-confirmation gate.

The dynamic form supports common schema constructs (string/number/integer/boolean/enum, required/optional, arrays/objects via JSON editor, descriptions/defaults). Unsupported or invalid schema-validated values are rejected with a clear error; the backend also validates arguments against the discovered schema before execution.

## How local planning works

The planner (`server/localToolPlanner.ts`) is deterministic and uses only the prompt plus the discovered tool definitions.

1. **Tool matching** tokenizes the prompt and each tool's name, title, and description. It scores exact name/description token overlap, synonym/concept overlap, action verbs (`create`, `get`, `list`, `convert`, `update`, `delete`), and an explicit tool-name mention. Domain adapters add boosts for known tool families. If the top score is too low, the planner asks for clarification.
2. **Ambiguity detection** compares the top two scores. If both are plausible and close, the planner returns the candidate tools and does not create an executable plan.
3. **Argument extraction** walks the selected tool's actual JSON Schema properties. It recognizes IDs, emails, URLs, amounts, numbers/integers, currencies, names, locations, durations, booleans, enums, and general strings using property names, descriptions, and safe prompt patterns. Coinremitter is implemented as the first domain adapter (`server/coinremitterPlannerAdapter.ts`), which adds aliases and domain-specific unsupported-field warnings.
4. **Schema validation** converts each discovered JSON Schema to a Zod validator. Missing required fields are reported instead of fabricated. Invalid values are reported with the schema error. A value is never invented for a required field that was not present in the prompt.
5. **Unsupported requests** are surfaced, not silently discarded. For example, a Coinremitter invoice creation prompt that asks for USDT is told that the invoice tool does not accept a coin/network argument and that the wallet is linked to the configured API credentials.

Local deterministic parsing is not a general-purpose LLM. Unusual wording, implicit references, or domain concepts outside the supported aliases may require the user to rephrase or clarify.

## Confirmation and safety

- The `/api/plan` endpoint resolves the tool and schema server-side; it does not trust client-supplied tool names or schemas.
- The planner returns a preview without executing the MCP tool.
- Write-capable tools require explicit Confirm Execute.
- Plans are bound to browser session + selected connection + exact tool + exact arguments.
- Plans are one-time, expire, and cannot be replayed.
- The execute endpoint resolves the tool again from the current server-side connection, revalidates arguments against the discovered schema, and never accepts replacement arguments from the client.
- Missing required fields or ambiguous intent never issue an executable plan.
- Cancel does not execute.
- Backend re-validates tool existence and arguments from server-side discovered schemas.
- MCP URL validation keeps the existing allowlist/private-host protections (`MCP_ALLOWED_HOSTS`, `ALLOW_PRIVATE_MCP_HOSTS`).

## Adding support for another MCP server or tool

Most tools work through the generic matcher and schema-based extractor without code changes. Add a domain adapter only when the tool family needs special vocabulary or safety warnings:

1. Implement a `DomainAdapter` from `server/plannerTypes.ts`.
2. Provide `appliesTo` to identify the tool family, `scoreBoost` for intent keywords, `aliasesFor` for property synonyms, and optionally `detectUnsupported` for fields the provider does not accept.
3. Register the adapter in `ADAPTERS` in `server/localToolPlanner.ts`.
4. Add planner tests with the real discovered schemas and prompt examples.

## LAN demo

Run backend on `0.0.0.0`/LAN host as needed and set `FRONTEND_ORIGIN` to the browser origin. Keep `MCP_ALLOWED_HOSTS` strict and only enable `ALLOW_PRIVATE_MCP_HOSTS` for trusted local/LAN testing. Use HTTPS for non-local deployments.

## Limitations

OAuth and stdio are not implemented. Connections/plans are in-memory and disappear on restart. Session cookie is the browser isolation boundary (no user accounts). Review outbound network policy before exposing beyond a trusted demo environment.
