# Generic MCP Client MVP

The `demo-client/` app connects to multiple remote MCP servers using Streamable HTTP and the official TypeScript SDK. Each browser session owns its connection records and client instances. Server names, URLs, tool catalogs, and status are returned to that session; bearer credentials remain backend-only.

## Setup and connection

Start the backend and frontend using the commands in `demo-client/README.md`. Add a display name and the third-party server's Streamable HTTP URL, such as `https://example.invalid/mcp`. Enter a bearer token in the password field when required. The token is retained only in backend process memory; it is not persisted in localStorage or returned by the API. The backend applies the configured hostname allowlist and HTTP(S)-only URL validation. TLS certificate checks remain enabled.

Select **Connect** to run MCP initialization and `tools/list`; tool pagination is followed until no next cursor remains. Each tool shows its description and input schema. **Refresh tools** repeats discovery.

## Execute

Submit a natural language prompt. Natural-language processing and tool selection happen locally in the demo-client backend using only the connected server's discovered tools and JSON input schemas. No OpenAI key, credits, or other external AI provider is used. The MCP server receives only a structured MCP `tools/call`, not the original prompt. Proposed arguments are checked against discovered JSON Schema including patterns, common formats, enums, number/integer rules, and additional-property rules; the target MCP server's own validation remains authoritative.

The planner is deterministic. It matches tool names/descriptions and intent keywords, extracts arguments from the prompt using schema property names and descriptions, and reports missing required fields, invalid values, and unsupported requested fields instead of inventing values. Ambiguous prompts return the candidate tools and require clarification before any plan can execute. Coinremitter is supported through a domain adapter; most other tools work through the generic matcher.

For Coinremitter invoice creation, the create endpoint has no coin/network argument. If a prompt asks for USDT or a specific network, the UI explains that the wallet is linked to the configured API credentials rather than silently dropping the requirement. Invoice creation still requires the UI's session-bound, expiring, one-time confirmation before `tools/call` occurs.

A secondary **Manual Tool Calling** mode lets the user select a discovered tool and fill the generated schema fields. The same validation and write confirmation rules apply. The result view displays the MCP response without fabricating identifiers, totals, or success details.

## Scope and limitations

This is an MVP, not a production-readiness claim. Only remote Streamable HTTP is supported; OAuth and stdio are not implemented. Connections and credentials are in-memory, sessions have no login identity, and service restarts clear state. MCP write annotations are advisory: confirmation is a client responsibility, while the MCP server enforces authentication and permissions. Restrict allowed hosts and deploy behind appropriate network controls; user-configurable server URLs can otherwise create SSRF exposure. A production deployment needs stronger authenticated identity and egress protections.
