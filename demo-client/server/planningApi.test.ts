import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ToolDefinition } from "./plannerTypes.js";
import { coinremitterTools } from "./testFixtures.js";

const connect = vi.fn();
const close = vi.fn();
const listTools = vi.fn();
const callTool = vi.fn();
const ctor = vi.fn();

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    constructor(opts: unknown) {
      ctor(opts);
    }
    connect = connect;
    close = close;
    listTools = listTools;
    callTool = callTool;
  },
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: class {
    url: URL;
    opts: unknown;
    constructor(url: URL, opts: unknown) {
      this.url = url;
      this.opts = opts;
    }
  },
}));

type AppServer = { url: string; close: () => Promise<void> };

async function startApp(
  options: { tools?: ToolDefinition[]; env?: Record<string, string | undefined> } = {},
): Promise<{ server: AppServer }> {
  vi.resetModules();
  process.env.MCP_ACCESS_TOKEN = "test-mcp-token";
  process.env.MCP_ALLOWED_HOSTS = "mcp.example.test";
  process.env.ALLOW_PRIVATE_MCP_HOSTS = "false";
  delete process.env.OPENAI_API_KEY;
  process.env.FRONTEND_ORIGIN = "http://localhost:5173";
  for (const [k, v] of Object.entries(options.env ?? {})) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  connect.mockReset().mockResolvedValue(undefined);
  close.mockReset().mockResolvedValue(undefined);
  listTools.mockReset().mockResolvedValue({ tools: options.tools ?? coinremitterTools });
  callTool.mockReset().mockResolvedValue({
    content: [{ type: "text", text: "{\"ok\":true}" }],
    structuredContent: { ok: true },
  });

  const mod = await import("./index.js");
  const server = await new Promise<AppServer>((resolve) => {
    const s = mod.app.listen(0, "127.0.0.1", () => {
      const addr = s.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => s.close(() => r())),
      });
    });
  });
  return { server };
}

async function req(
  base: string,
  path: string,
  opts: { method?: string; body?: unknown; cookie?: string } = {},
) {
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: {
      "content-type": "application/json",
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : undefined;
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  return { res, json, cookie };
}

async function setupConnection(base: string) {
  const created = await req(base, "/api/connections", {
    body: { name: "Demo", url: "https://mcp.example.test/mcp" },
  });
  const cookie = created.cookie!;
  const id = created.json.id as string;
  const connected = await req(base, `/api/connections/${id}/connect`, { body: {}, cookie });
  return { cookie, id, created, connected };
}

async function prepare(base: string, cookie: string, connectionId: string, prompt: string) {
  return req(base, "/api/plan", { cookie, body: { connectionId, prompt } });
}

describe("natural-language planning API", () => {
  let server: AppServer | undefined;
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it("plans a write operation from discovered tools without executing it", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);

    const plan = await prepare(
      server.url,
      cookie,
      id,
      "Create a Coinremitter invoice for 25 USDT denominated in USD. The customer name is Ronak.",
    );
    expect(plan.res.status).toBe(200);
    expect(plan.json.tool.name).toBe("coinremitter_create_invoice");
    expect(plan.json.arguments).toEqual({ amount: "25", name: "Ronak", fiat_currency: "USD" });
    expect(plan.json.requiresConfirmation).toBe(true);
    expect(plan.json.canExecute).toBe(true);
    expect(typeof plan.json.planId).toBe("string");
    expect(callTool).not.toHaveBeenCalled();
  });

  it("does not execute an invoice plan when fiat currency is missing", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);

    const plan = await prepare(
      server.url,
      cookie,
      id,
      "Create a Coinremitter invoice for 25 USDT. The customer name is Ronak.",
    );
    expect(plan.res.status).toBe(200);
    expect(plan.json.tool.name).toBe("coinremitter_create_invoice");
    expect(plan.json.arguments).toEqual({ amount: "25", name: "Ronak" });
    expect(plan.json.missingFields).toEqual(["fiat_currency"]);
    expect(plan.json.explanation).toMatch(/fiat currency denomination.*USD or INR/i);
    expect(plan.json.canExecute).toBe(false);
    expect(plan.json.planId).toBeUndefined();
    expect(callTool).not.toHaveBeenCalled();
  });

  it("cancels a plan for its owner, rejects another session, and blocks approval", async () => {
    const s = await startApp();
    server = s.server;
    const owner = await setupConnection(server.url);
    const other = await setupConnection(server.url);
    const plan = await prepare(
      server.url,
      owner.cookie,
      owner.id,
      "Create a Coinremitter invoice for 25 USD.",
    );

    expect(plan.res.status).toBe(200);
    expect(plan.json.canExecute).toBe(true);

    const foreign = await req(
      server.url,
      `/api/plans/${plan.json.planId}/cancel`,
      { method: "POST", cookie: other.cookie },
    );
    expect(foreign.res.status).toBe(403);
    expect(callTool).not.toHaveBeenCalled();

    const first = await req(
      server.url,
      `/api/plans/${plan.json.planId}/cancel`,
      { method: "POST", cookie: owner.cookie },
    );
    expect(first.res.status).toBe(200);
    expect(first.json).toEqual({ cancelled: true, alreadyCancelled: false });

    const repeated = await req(
      server.url,
      `/api/plans/${plan.json.planId}/cancel`,
      { method: "POST", cookie: owner.cookie },
    );
    expect(repeated.res.status).toBe(200);
    expect(repeated.json).toEqual({ cancelled: true, alreadyCancelled: true });

    const approval = await req(server.url, "/api/execute", {
      cookie: owner.cookie,
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(approval.res.status).toBe(409);
    expect(callTool).not.toHaveBeenCalled();
  });

  it("reports an expired plan during cancellation", async () => {
    const s = await startApp();
    server = s.server;
    const owner = await setupConnection(server.url);
    const plan = await prepare(
      server.url,
      owner.cookie,
      owner.id,
      "Create a Coinremitter invoice for 25 INR.",
    );

    const spy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_001);
    try {
      const cancelled = await req(
        server.url,
        `/api/plans/${plan.json.planId}/cancel`,
        { method: "POST", cookie: owner.cookie },
      );
      expect(cancelled.res.status).toBe(410);
      expect(callTool).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("shows USD and INR invoice previews and mocks approval with fiat_currency", async () => {
    const cases: Array<[string, string]> = [
      ["Create a Coinremitter invoice for 25 USD", "USD"],
      ["Create a Coinremitter invoice for 25 INR", "INR"],
    ];
    for (const [prompt, fiat] of cases) {
      const s = await startApp();
      server = s.server;
      const { cookie, id } = await setupConnection(server.url);

      const plan = await prepare(server.url, cookie, id, prompt);
      expect(plan.res.status).toBe(200);
      expect(plan.json.arguments).toEqual({ amount: "25", fiat_currency: fiat });
      expect(plan.json.requiresConfirmation).toBe(true);
      expect(plan.json.canExecute).toBe(true);

      const cancellation = await req(server.url, "/api/execute", {
        cookie,
        body: { planId: plan.json.planId },
      });
      expect(cancellation.res.status).toBe(409);
      expect(callTool).not.toHaveBeenCalled();

      const approval = await req(server.url, "/api/execute", {
        cookie,
        body: { planId: plan.json.planId, confirmed: true },
      });
      expect(approval.res.status).toBe(200);
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(callTool).toHaveBeenCalledWith({
        name: "coinremitter_create_invoice",
        arguments: { amount: "25", fiat_currency: fiat },
      });

      await server.close();
      server = undefined;
      callTool.mockReset();
    }
  });

  it("resolves the sole connected MCP server when connectionId is omitted", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie } = await setupConnection(server.url);

    const plan = await req(server.url, "/api/plan", {
      cookie,
      body: { prompt: "Show supported Coinremitter currencies." },
    });
    expect(plan.res.status).toBe(200);
    expect(plan.json.tool.name).toBe("coinremitter_get_supported_currencies");
  });

  it("rejects a connection that is not in the current browser session", async () => {
    const s = await startApp();
    server = s.server;
    const { id } = await setupConnection(server.url);

    const plan = await req(server.url, "/api/plan", {
      body: { connectionId: id, prompt: "Show supported Coinremitter currencies." },
    });
    expect(plan.res.status).toBe(409);
    expect(callTool).not.toHaveBeenCalled();
  });

  it("rejects a disconnected MCP connection", async () => {
    const s = await startApp();
    server = s.server;
    const created = await req(server.url, "/api/connections", {
      body: { name: "Demo", url: "https://mcp.example.test/mcp" },
    });
    const plan = await prepare(
      server.url,
      created.cookie!,
      created.json.id,
      "Show supported Coinremitter currencies.",
    );
    expect(plan.res.status).toBe(409);
    expect(plan.json.error).toMatch(/connect/i);
    expect(callTool).not.toHaveBeenCalled();
  });

  it("does not issue an executable plan when required arguments are missing", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);

    const plan = await prepare(
      server.url,
      cookie,
      id,
      "Get the current crypto to fiat exchange rate.",
    );
    expect(plan.res.status).toBe(200);
    expect(plan.json.canExecute).toBe(false);
    expect(plan.json.planId).toBeUndefined();
    expect(plan.json.missingFields).toEqual(["crypto", "crypto_amount"]);
    expect(callTool).not.toHaveBeenCalled();
  });

  it("does not issue a plan when intent is ambiguous", async () => {
    const ambiguousTools: ToolDefinition[] = [
      {
        name: "invoice_lookup",
        description: "Get invoice details.",
        inputSchema: {
          type: "object",
          properties: { invoice_id: { type: "string" } },
          required: ["invoice_id"],
        },
      },
      {
        name: "invoice_lookups",
        description: "Get invoice details.",
        inputSchema: {
          type: "object",
          properties: { invoice_id: { type: "string" } },
          required: ["invoice_id"],
        },
      },
    ];
    const s = await startApp({ tools: ambiguousTools });
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);

    const plan = await prepare(server.url, cookie, id, "Get invoice details.");
    expect(plan.res.status).toBe(200);
    expect(plan.json.clarificationRequired).toBe(true);
    expect(plan.json.ambiguous).toBe(true);
    expect(plan.json.candidates).toHaveLength(2);
    expect(callTool).not.toHaveBeenCalled();
  });

  it("executes a read-only tool without confirmation", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);

    const plan = await prepare(
      server.url,
      cookie,
      id,
      "Show supported Coinremitter currencies.",
    );
    expect(plan.json.requiresConfirmation).toBe(false);

    const exec = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId },
    });
    expect(exec.res.status).toBe(200);
    expect(exec.json.toolName).toBe("coinremitter_get_supported_currencies");
    expect(callTool).toHaveBeenCalledWith({
      name: "coinremitter_get_supported_currencies",
      arguments: {},
    });
  });

  it("requires confirmation for writes and executes exactly once", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);
    const plan = await prepare(
      server.url,
      cookie,
      id,
      "Create a Coinremitter invoice for 25 USDT denominated in USD. The customer name is Ronak.",
    );

    const noConfirm = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId },
    });
    expect(noConfirm.res.status).toBe(409);
    expect(callTool).not.toHaveBeenCalled();

    const ok = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(ok.res.status).toBe(200);
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith({
      name: "coinremitter_create_invoice",
      arguments: { amount: "25", name: "Ronak", fiat_currency: "USD" },
    });

    const replay = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(replay.res.status).toBe(409);
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("scopes confirmation to the browser session", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);
    const plan = await prepare(
      server.url,
      cookie,
      id,
      "Show supported Coinremitter currencies.",
    );

    const otherSession = await req(server.url, "/api/execute", {
      body: { planId: plan.json.planId },
    });
    expect(otherSession.res.status).toBe(409);
    expect(callTool).not.toHaveBeenCalled();
  });

  it("rejects expired plans", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);
    const plan = await prepare(
      server.url,
      cookie,
      id,
      "Show supported Coinremitter currencies.",
    );

    const now = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(now + 300_001);
    try {
      const exec = await req(server.url, "/api/execute", {
        cookie,
        body: { planId: plan.json.planId },
      });
      expect(exec.res.status).toBe(409);
      expect(callTool).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("does not accept client-submitted replacement arguments at execution time", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);
    const plan = await prepare(
      server.url,
      cookie,
      id,
      "Create a Coinremitter invoice for 25 USDT denominated in USD. The customer name is Ronak.",
    );

    const tampered = await req(server.url, "/api/execute", {
      cookie,
      body: {
        planId: plan.json.planId,
        confirmed: true,
        arguments: { amount: "9999", name: "Attacker" },
      },
    });
    expect(tampered.res.status).toBe(400);
    expect(callTool).not.toHaveBeenCalled();

    const ok = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(ok.res.status).toBe(200);
    expect(callTool).toHaveBeenCalledWith({
      name: "coinremitter_create_invoice",
      arguments: { amount: "25", name: "Ronak", fiat_currency: "USD" },
    });
  });

  it("rejects client-supplied unknown planning values", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);

    const plan = await req(server.url, "/api/plan", {
      cookie,
      body: {
        connectionId: id,
        prompt: "Create a Coinremitter invoice for 25 USDT.",
        values: { injected: "nope" },
      },
    });
    expect(plan.res.status).toBe(400);
    expect(plan.json.error).toMatch(/unsupported argument field/i);
  });

  it("accepts user-provided values for missing required fields", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);

    const plan = await req(server.url, "/api/plan", {
      cookie,
      body: {
        connectionId: id,
        prompt: "Get the current crypto to fiat exchange rate.",
        values: { crypto: "BTC", crypto_amount: "1", fiat: "USD" },
      },
    });
    expect(plan.res.status).toBe(200);
    expect(plan.json.canExecute).toBe(true);
    expect(plan.json.arguments).toEqual({ crypto: "BTC", crypto_amount: "1", fiat: "USD" });
  });
});
