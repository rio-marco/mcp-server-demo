import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { decodeJwt } from "jose";

const state = vi.hoisted(() => ({
  transports: [] as unknown[],
  clients: [] as unknown[],
  connect: vi.fn(),
  listTools: vi.fn(),
  callTool: vi.fn(),
  close: vi.fn(),
}));

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    transport: unknown;
    constructor() {
      state.clients.push(this);
    }
    async connect(transport: unknown) {
      this.transport = transport;
      return state.connect(this);
    }
    async close() {
      return state.close(this);
    }
    listTools(...args: unknown[]) {
      return state.listTools(...args);
    }
    callTool(...args: unknown[]) {
      return state.callTool(...args);
    }
  },
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: class {
    url: URL;
    opts: unknown;
    close = vi.fn(async () => {});
    constructor(url: URL, opts: unknown) {
      this.url = url;
      this.opts = opts;
      state.transports.push(this);
    }
  },
}));

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type CapturedTransport = {
  url: URL;
  opts: { fetch?: FetchLike };
  close: ReturnType<typeof vi.fn>;
};

const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;
let keyPath = "";

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-lifecycle-"));
  keyPath = join(dir, "key.pem");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await writeFile(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), "utf8");
});

afterAll(() => {
  process.env = { ...originalEnv };
});

type AppServer = { url: string; close: () => Promise<void> };

async function startApp(
  overrides: Record<string, string | undefined> = {},
): Promise<{ server: AppServer }> {
  vi.resetModules();
  state.transports.length = 0;
  state.clients.length = 0;
  state.connect.mockReset().mockResolvedValue(undefined);
  state.listTools.mockReset().mockResolvedValue({ tools: [] });
  state.callTool.mockReset();
  state.close.mockReset().mockResolvedValue(undefined);

  process.env.MCP_ACCESS_TOKEN = "";
  process.env.MCP_JWT_PRIVATE_KEY_PATH = keyPath;
  process.env.MCP_JWT_ISSUER = "http://issuer.test";
  process.env.MCP_JWT_AUDIENCE = "http://aud.test";
  process.env.MCP_JWT_SUBJECT = "demo-client";
  process.env.MCP_JWT_TENANT_ID = "demo-tenant";
  process.env.MCP_JWT_SCOPES = "mcp:read mcp:write";
  process.env.MCP_JWT_TTL_SECONDS = "900";
  process.env.MCP_ALLOWED_HOSTS = "mcp.example.test";
  process.env.ALLOW_PRIVATE_MCP_HOSTS = "false";
  process.env.FRONTEND_ORIGIN = "http://localhost:5173";
  delete process.env.OPENAI_API_KEY;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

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
  return {
    res,
    json: text ? JSON.parse(text) : undefined,
    cookie: res.headers.get("set-cookie")?.split(";")[0],
  };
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

function transportAt(index: number): CapturedTransport {
  return state.transports[index] as CapturedTransport;
}

async function readAuthorization(transport: CapturedTransport): Promise<string | undefined> {
  let authorization: string | undefined;
  const fakeFetch = async (_input: string | URL | Request, init?: RequestInit) => {
    authorization = new Headers(init?.headers).get("authorization") ?? undefined;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  vi.stubGlobal("fetch", fakeFetch);
  try {
    await transport.opts.fetch!(new URL("https://mcp.example.test/mcp"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  } finally {
    vi.stubGlobal("fetch", originalFetch);
  }
  return authorization;
}

describe("MCP connection authentication lifecycle", () => {
  let server: AppServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.stubGlobal("fetch", originalFetch);
    process.env = { ...originalEnv };
  });

  it("mints a valid RS256 JWT for the first connection without exposing it to the frontend", async () => {
    const s = await startApp();
    server = s.server;
    const { created, connected, cookie } = await setupConnection(server.url);

    expect(created.res.status).toBe(201);
    expect(connected.res.status).toBe(200);
    expect(connected.json.status).toBe("connected");
    expect(state.connect).toHaveBeenCalledTimes(1);
    expect(state.transports).toHaveLength(1);

    const authorization = await readAuthorization(transportAt(0));
    expect(authorization).toMatch(/^Bearer eyJ/);
    const token = authorization!.slice("Bearer ".length);
    const payload = decodeJwt(token);
    expect(payload.iss).toBe("http://issuer.test");
    expect(payload.aud).toBe("http://aud.test");
    expect(payload.sub).toBe("demo-client");
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));

    const status = await req(server.url, "/api/status", { cookie });
    for (const body of [created.json, connected.json, status.json]) {
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(token);
      expect(serialized).not.toContain("eyJ");
      expect(serialized).not.toContain(keyPath);
    }
  });

  it("reconnect closes the old transport/client and builds a new transport", async () => {
    const s = await startApp();
    server = s.server;
    const { connected, cookie, id } = await setupConnection(server.url);
    expect(connected.res.status).toBe(200);
    const first = transportAt(0);

    const reconnected = await req(server.url, `/api/connections/${id}/connect`, {
      body: {},
      cookie,
    });
    expect(reconnected.res.status).toBe(200);
    expect(state.transports).toHaveLength(2);
    expect(state.clients).toHaveLength(2);
    expect(state.connect).toHaveBeenCalledTimes(2);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(state.close).toHaveBeenCalledTimes(1);
    expect(transportAt(1)).not.toBe(first);
  });

  it("retries exactly once after TOKEN_EXPIRED and closes the failed transport", async () => {
    const s = await startApp();
    server = s.server;
    state.connect
      .mockRejectedValueOnce(
        new Error(
          'Streamable HTTP error: Error POSTing to endpoint: {"error":{"code":"TOKEN_EXPIRED","message":"The access token has expired."}}',
        ),
      )
      .mockResolvedValue(undefined);

    const { connected } = await setupConnection(server.url);
    expect(connected.res.status).toBe(200);
    expect(connected.json.status).toBe("connected");
    expect(state.connect).toHaveBeenCalledTimes(2);
    expect(state.transports).toHaveLength(2);
    expect(transportAt(0).close).toHaveBeenCalledTimes(1);
    expect(transportAt(1).close).not.toHaveBeenCalled();
  });

  it("does not retry on invalid credentials", async () => {
    const s = await startApp();
    server = s.server;
    state.connect.mockRejectedValue(
      new Error('Streamable HTTP error: 401 {"error":{"code":"INVALID_TOKEN"}}'),
    );

    const { connected } = await setupConnection(server.url);
    expect(connected.res.status).toBe(502);
    expect(state.connect).toHaveBeenCalledTimes(1);
    expect(state.transports).toHaveLength(1);
    expect(transportAt(0).close).toHaveBeenCalledTimes(1);
  });

  it("does not retry TOKEN_EXPIRED when no fresh token can be minted", async () => {
    const s = await startApp({ MCP_JWT_PRIVATE_KEY_PATH: undefined, MCP_ACCESS_TOKEN: "static-token" });
    server = s.server;
    state.connect.mockRejectedValue(
      new Error('Streamable HTTP error: 401 {"error":{"code":"TOKEN_EXPIRED"}}'),
    );

    const { connected } = await setupConnection(server.url);
    expect(connected.res.status).toBe(502);
    expect(state.connect).toHaveBeenCalledTimes(1);
    expect(state.transports).toHaveLength(1);
  });

  it("does not replay a write tool after TOKEN_EXPIRED during execution", async () => {
    const s = await startApp();
    server = s.server;
    state.listTools.mockResolvedValue({
      tools: [
        {
          name: "create_invoice",
          description: "Create invoice",
          inputSchema: {
            type: "object",
            properties: { amount: { type: "number" } },
            required: ["amount"],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false },
        },
      ],
    });
    state.callTool.mockRejectedValue(
      new Error('Streamable HTTP error: 401 {"error":{"code":"TOKEN_EXPIRED"}}'),
    );

    const { cookie, id } = await setupConnection(server.url);
    const plan = await req(server.url, "/api/manual-plan", {
      cookie,
      body: { connectionId: id, toolName: "create_invoice", arguments: { amount: 25 } },
    });
    expect(plan.res.status).toBe(200);
    expect(plan.json.requiresConfirmation).toBe(true);

    const executed = await req(server.url, "/api/execute", {
      cookie,
      body: { planId: plan.json.planId, confirmed: true },
    });
    expect(executed.res.status).toBe(502);
    expect(state.callTool).toHaveBeenCalledTimes(1);
  });
});
