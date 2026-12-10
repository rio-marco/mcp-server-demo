# Phase 11A: Universal MCP Demo Client

## Architecture

`demo-client/` is an independent Node/TypeScript application. Express keeps MCP credentials on the backend. `@modelcontextprotocol/sdk` uses Streamable HTTP at the configured server URL, initializes a session, and calls `tools/list` and `tools/call`. The client reads the discovered tool catalogue and JSON input schemas from that connection and runs a deterministic local planner (`server/localToolPlanner.ts`). No external AI/LLM API is used for the default natural-language flow. The selected tool must match a discovered tool; arguments are validated against a Zod schema generated from its JSON Schema before a plan can be issued. No database or server internals are accessed.

## Run

From `demo-client/`, copy `.env.example` to `.env`, configure the backend MCP credential (`MCP_ACCESS_TOKEN` or the JWT signing key variables), then run `npm install`, `npm run dev:server`, and in a second terminal `npm run dev:client`. Browse to `http://127.0.0.1:5173` (or the Vite URL shown). The backend defaults to port 3100; Vite proxies `/api` there. The MCP URL for this server is normally `http://127.0.0.1:8080/mcp` in local loopback development (`AUTH_MODE=dev`). For LAN access, run the MCP server with `AUTH_MODE=jwt` over HTTPS and use a real JWT; do not expose dev auth on a network interface. The token format is `Authorization: Bearer <JWT>`. An OpenAI key is not required.

## Planning and confirmation

For “Create a Coinremitter invoice for 25 USDT. The customer name is Ronak.”, the local planner selects `coinremitter_create_invoice` from the discovered tools, extracts `amount` and `name` using the actual schema, and reports that the tool does not accept a coin/network argument. The UI presents those exact validated arguments. The backend issues an expiring opaque plan bound to a random HttpOnly session cookie. Confirmation consumes that plan before invoking the MCP SDK, preventing replay and concurrent duplicate execution. Cancellation discards the plan. Actual values and success/error status are taken from the returned MCP result. Missing required fields, invalid values, and ambiguous prompts do not produce an executable plan.

## Environment and limits

See `demo-client/.env.example`. `MCP_ALLOWED_HOSTS` restricts the configured server hostname; set `ALLOW_PRIVATE_MCP_HOSTS=false` outside local development and use HTTPS remotely. CORS permits only `FRONTEND_ORIGIN`. Requests are size limited and rate limited. Error messages are bounded and credential values are never intentionally logged. Missing MCP credentials produce explicit setup/connection errors. This phase is a presentation demo, not production readiness: sessions and plans are in-memory, there is no user login/CSRF identity layer, and private/local targets need careful deployment configuration.

## Validation status

The client suite covers local planner matching/extraction/validation, ambiguous and unknown intents, missing/unsupported fields, session-bound write confirmation, replay/expiry rejection, and an OpenAI-free end-to-end planning and execution regression with a throwing OpenAI mock and a mocked MCP server. Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` in `demo-client/`, plus the root project's test/typecheck/lint/format/build gates before release.
