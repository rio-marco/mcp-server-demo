import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

async function startApp(env: Record<string, string | undefined> = {}): Promise<{ server: AppServer }> {
  vi.resetModules();
  process.env.MCP_ACCESS_TOKEN = "test-mcp-token";
  process.env.MCP_ALLOWED_HOSTS = "mcp.example.test";
  process.env.ALLOW_PRIVATE_MCP_HOSTS = "false";
  delete process.env.OPENAI_API_KEY;
  process.env.FRONTEND_ORIGIN = "http://localhost:5173";
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  connect.mockReset().mockResolvedValue(undefined);
  close.mockReset().mockResolvedValue(undefined);
  listTools.mockReset().mockResolvedValue({
    tools: [
      {
        name: "get_invoice",
        description: "Get invoice",
        inputSchema: {
          type: "object",
          properties: { invoice_id: { type: "string", description: "Invoice ID" } },
          required: ["invoice_id"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "create_invoice",
        description: "Create invoice",
        inputSchema: {
          type: "object",
          properties: {
            amount: { type: "number", description: "Amount" },
            currency: { type: "string", enum: ["USD", "BTC"] },
            note: { type: "string" },
          },
          required: ["amount", "currency"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: false },
      },
    ],
  });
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

describe("demo-client backend", () => {
  let server: AppServer | undefined;
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it("adds connection without frontend token and never exposes token", async () => {
    const s = await startApp();
    server = s.server;
    const { created, connected, cookie } = await setupConnection(server.url);
    expect(created.res.status).toBe(201);
    expect(created.json).not.toHaveProperty("token");
    expect(JSON.stringify(created.json)).not.toContain("test-mcp-token");

    expect(connected.res.status).toBe(200);
    expect(connected.json.status).toBe("connected");
    expect(connected.json.tools).toHaveLength(2);
    expect(JSON.stringify(connected.json)).not.toContain("test-mcp-token");

    const status = await req(server.url, "/api/status", { cookie });
    expect(JSON.stringify(status.json)).not.toContain("test-mcp-token");

    // transport got backend credential
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("rejects token field from frontend", async () => {
    const s = await startApp();
    server = s.server;
    const r = await req(server.url, "/api/connections", {
      body: { name: "Demo", url: "https://mcp.example.test/mcp", token: "should-not-be-accepted" },
    });
    expect(r.res.status).toBe(400);
  });

  it("returns clear error when credential is missing", async () => {
    const s = await startApp({ MCP_ACCESS_TOKEN: undefined, MCP_JWT_PRIVATE_KEY_PATH: undefined });
    server = s.server;
    const r = await req(server.url, "/api/connections", {
      body: { name: "Demo", url: "https://mcp.example.test/mcp" },
    });
    expect(r.res.status).toBe(400);
    expect(r.json.error).toMatch(/credential is not configured/i);
    expect(r.json.error).not.toMatch(/MCP_ACCESS_TOKEN|private key|Bearer/i);
  });

  it("executes read-only manual tool without confirmation", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);
    const plan = await req(server.url, "/api/manual-plan", {
      cookie,
      body: { connectionId: id, toolName: "get_invoice", arguments: { invoice_id: "INV-1" } },
    });
    expect(plan.res.status).toBe(200);
    expect(plan.json.requiresConfirmation).toBe(false);

    const exec = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId },
    });
    expect(exec.res.status).toBe(200);
    expect(exec.json.toolName).toBe("get_invoice");
    expect(exec.json.result.structuredContent.ok).toBe(true);
    expect(callTool).toHaveBeenCalledWith({ name: "get_invoice", arguments: { invoice_id: "INV-1" } });
  });

  it("requires confirmation for write tools and executes once", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);
    const plan = await req(server.url, "/api/manual-plan", {
      cookie,
      body: { connectionId: id, toolName: "create_invoice", arguments: { amount: 25, currency: "USD" } },
    });
    expect(plan.json.requiresConfirmation).toBe(true);

    const noConfirm = await req(server.url, "/api/execute", { cookie, body: { planId: plan.json.planId } });
    expect(noConfirm.res.status).toBe(409);
    expect(callTool).not.toHaveBeenCalled();

    const ok = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(ok.res.status).toBe(200);
    expect(callTool).toHaveBeenCalledTimes(1);

    const replay = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(replay.res.status).toBe(409);
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid arguments and keeps confirmation scoped to session", async () => {
    const s = await startApp();
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);

    const bad = await req(server.url, "/api/manual-plan", {
      cookie,
      body: { connectionId: id, toolName: "create_invoice", arguments: { amount: "x", currency: "USD" } },
    });
    expect(bad.res.status).toBe(400);
    expect(bad.json.error).toMatch(/do not match/i);

    const plan = await req(server.url, "/api/manual-plan", {
      cookie,
      body: { connectionId: id, toolName: "create_invoice", arguments: { amount: 1, currency: "USD" } },
    });
    const otherSession = await req(server.url, "/api/execute", {
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(otherSession.res.status).toBe(409);
    expect(callTool).not.toHaveBeenCalled();
  });

  it("does not require an external AI provider for manual execution", async () => {
    const s = await startApp({ OPENAI_API_KEY: undefined });
    server = s.server;
    const { cookie, id } = await setupConnection(server.url);
    const plan = await req(server.url, "/api/manual-plan", {
      cookie,
      body: { connectionId: id, toolName: "get_invoice", arguments: { invoice_id: "INV-1" } },
    });
    expect(plan.res.status).toBe(200);
    expect(plan.json.canExecute).toBe(true);
    const exec = await req(server.url, "/api/execute", { cookie, body: { planId: plan.json.planId } });
    expect(exec.res.status).toBe(200);
  });
});
