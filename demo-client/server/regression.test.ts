import { afterEach, describe, expect, it, vi } from "vitest";

import { coinremitterTools } from "./testFixtures.js";

const connect = vi.fn();
const close = vi.fn();
const listTools = vi.fn();
const callTool = vi.fn();

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    connect = connect;
    close = close;
    listTools = listTools;
    callTool = callTool;
  },
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: class {
    constructor() {}
  },
}));

vi.mock("openai", () => ({
  default: class {
    constructor() {
      throw new Error("OpenAI must not be used by the natural-language tool flow.");
    }
    chat = {
      completions: {
        create: () => {
          throw new Error("OpenAI must not be used by the natural-language tool flow.");
        },
      },
    };
  },
}));

type AppServer = { url: string; close: () => Promise<void> };

async function req(
  base: string,
  path: string,
  opts: { body?: unknown; cookie?: string } = {},
) {
  const res = await fetch(`${base}${path}`, {
    method: opts.body ? "POST" : "GET",
    headers: {
      "content-type": "application/json",
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  return {
    res,
    json: text ? JSON.parse(text) : undefined,
    cookie: res.headers.get("set-cookie")?.split(";")[0],
  };
}

describe("OpenAI-free end-to-end regression", () => {
  let server: AppServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it("plans and executes an MCP write with OPENAI_API_KEY unset and a throwing OpenAI mock", async () => {
    vi.resetModules();
    delete process.env.OPENAI_API_KEY;
    process.env.MCP_ACCESS_TOKEN = "test-mcp-token";
    process.env.MCP_ALLOWED_HOSTS = "mcp.example.test";
    process.env.ALLOW_PRIVATE_MCP_HOSTS = "false";
    process.env.FRONTEND_ORIGIN = "http://localhost:5173";

    connect.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    listTools.mockReset().mockResolvedValue({ tools: coinremitterTools });
    callTool.mockReset().mockResolvedValue({
      content: [{ type: "text", text: "{\"success\":true}" }],
      structuredContent: { success: true, data: { id: "INV-123" } },
    });

    const mod = await import("./index.js");
    server = await new Promise<AppServer>((resolve) => {
      const s = mod.app.listen(0, "127.0.0.1", () => {
        const addr = s.address() as { port: number };
        resolve({
          url: `http://127.0.0.1:${addr.port}`,
          close: () => new Promise<void>((r) => s.close(() => r())),
        });
      });
    });

    const created = await req(server.url, "/api/connections", {
      body: { name: "Coinremitter", url: "https://mcp.example.test/mcp" },
    });
    const cookie = created.cookie!;
    const connectionId = created.json.id as string;
    await req(server.url, `/api/connections/${connectionId}/connect`, {
      body: {},
      cookie,
    });

    const plan = await req(server.url, "/api/plan", {
      cookie,
      body: {
        connectionId,
        prompt:
          "Create a Coinremitter invoice for 25 USDT denominated in USD. The customer name is Ronak. Please provide the invoice details after creation.",
      },
    });
    expect(plan.res.status).toBe(200);
    expect(plan.json.tool.name).toBe("coinremitter_create_invoice");
    expect(plan.json.arguments).toEqual({ amount: "25", name: "Ronak", fiat_currency: "USD" });
    expect(plan.json.requiresConfirmation).toBe(true);
    expect(callTool).not.toHaveBeenCalled();

    const executed = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(executed.res.status).toBe(200);
    expect(executed.json.toolName).toBe("coinremitter_create_invoice");
    expect(executed.json.result.structuredContent).toEqual({
      success: true,
      data: { id: "INV-123" },
    });
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith({
      name: "coinremitter_create_invoice",
      arguments: { amount: "25", name: "Ronak", fiat_currency: "USD" },
    });
  });
});
