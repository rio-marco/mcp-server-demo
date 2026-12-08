import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { mintDevToken, type DevTokenOptions } from "../../src/auth/devToken.js";
import type { Config } from "../../src/config/index.js";
import { setConfig } from "../../src/config/index.js";
import { Invoice } from "../../src/models/invoice.js";
import { clearDatabase, startTestDatabase, stopTestDatabase } from "../helpers/db.js";
import { makeTestConfig } from "../helpers/env.js";
import { startTestServer, type TestServer } from "../helpers/mcp.js";

const PROTOCOL_VERSION = "2025-11-25";
const ACCEPT = "application/json, text/event-stream";

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface RawSession {
  token: string;
  sessionId: string;
  protocolVersion: string;
}

describe("independent Streamable HTTP MCP client", () => {
  let config: Config;
  let server: TestServer;
  const sessions: RawSession[] = [];

  const claims = (overrides: Partial<DevTokenOptions> = {}): DevTokenOptions => ({
    userId: "wire-alice",
    tenantId: "wire-acme",
    roles: ["analyst"],
    scopes: [],
    ...overrides,
  });

  async function token(overrides: Partial<DevTokenOptions> = {}): Promise<string> {
    return mintDevToken(config, claims(overrides));
  }

  async function post(
    authorization: string | undefined,
    body: unknown,
    options: { sessionId?: string; protocolVersion?: string; rawBody?: string } = {},
  ): Promise<Response> {
    return fetch(server.url, {
      method: "POST",
      headers: {
        accept: ACCEPT,
        "content-type": "application/json",
        ...(authorization ? { authorization: `Bearer ${authorization}` } : {}),
        ...(options.sessionId ? { "mcp-session-id": options.sessionId } : {}),
        ...(options.protocolVersion ? { "mcp-protocol-version": options.protocolVersion } : {}),
      },
      body: options.rawBody ?? JSON.stringify(body),
    });
  }

  async function connect(
    accessToken: string,
    requestedProtocolVersion = PROTOCOL_VERSION,
  ): Promise<RawSession> {
    const initialize = await post(accessToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: requestedProtocolVersion,
        capabilities: {},
        clientInfo: { name: "native-fetch-wire-client", version: "1.0.0" },
      },
    });
    expect(initialize.status).toBe(200);
    expect(initialize.headers.get("content-type")).toContain("application/json");

    const response = (await initialize.json()) as JsonRpcResponse;
    expect(response).toMatchObject({ jsonrpc: "2.0", id: 1 });
    expect(response.error).toBeUndefined();
    expect(response.result).toBeDefined();

    const sessionId = initialize.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    const protocolVersion = response.result?.protocolVersion;
    expect(typeof protocolVersion).toBe("string");

    const session = {
      token: accessToken,
      sessionId: sessionId as string,
      protocolVersion: protocolVersion as string,
    };
    sessions.push(session);
    return session;
  }

  async function notifyInitialized(session: RawSession): Promise<Response> {
    return post(
      session.token,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { sessionId: session.sessionId, protocolVersion: session.protocolVersion },
    );
  }

  async function rpc(
    session: RawSession,
    id: number,
    method: string,
    params: Record<string, unknown> = {},
    options: { protocolVersion?: string } = {},
  ): Promise<{ http: Response; message: JsonRpcResponse }> {
    const http = await post(
      session.token,
      { jsonrpc: "2.0", id, method, params },
      {
        sessionId: session.sessionId,
        protocolVersion: options.protocolVersion ?? session.protocolVersion,
      },
    );
    const message = (await http.json()) as JsonRpcResponse;
    return { http, message };
  }

  beforeAll(async () => {
    await startTestDatabase();
    config = makeTestConfig();
    setConfig(config);
    server = await startTestServer(config);
  });

  afterAll(async () => {
    await server.close();
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await clearDatabase();
  });

  afterEach(async () => {
    for (const session of sessions.splice(0)) {
      await fetch(server.url, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${session.token}`,
          "mcp-session-id": session.sessionId,
          "mcp-protocol-version": session.protocolVersion,
        },
      }).catch(() => undefined);
    }
  });

  it("negotiates, initializes, discovers tools, and executes a tool over JSON HTTP", async () => {
    const session = await connect(await token());
    expect(session.protocolVersion).toBe(PROTOCOL_VERSION);

    const initialized = await notifyInitialized(session);
    expect(initialized.status).toBe(202);
    expect(await initialized.text()).toBe("");

    const listed = await rpc(session, 2, "tools/list");
    expect(listed.http.status).toBe(200);
    expect(listed.http.headers.get("content-type")).toContain("application/json");
    expect(listed.message).toMatchObject({ jsonrpc: "2.0", id: 2 });
    const tools = listed.message.result?.tools as Array<{ name: string }>;
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["get_user_profile", "create_invoice", "get_invoice"]),
    );

    const called = await rpc(session, 3, "tools/call", {
      name: "get_user_profile",
      arguments: {},
    });
    expect(called.http.status).toBe(200);
    expect(called.message).toMatchObject({ jsonrpc: "2.0", id: 3 });
    expect(called.message.error).toBeUndefined();
    expect(called.message.result?.isError).not.toBe(true);
    const content = called.message.result?.content as Array<{ text?: string }>;
    expect(JSON.parse(content[0]?.text ?? "")).toMatchObject({
      id: "wire-alice",
      tenantId: "wire-acme",
    });
  });

  it("returns a JSON-RPC event stream for a session GET and closes it on cancellation", async () => {
    const session = await connect(await token());
    const response = await fetch(server.url, {
      method: "GET",
      headers: {
        accept: "text/event-stream",
        authorization: `Bearer ${session.token}`,
        "mcp-session-id": session.sessionId,
        "mcp-protocol-version": session.protocolVersion,
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    await response.body?.cancel();
  });

  it("rejects missing, invalid, and expired bearer credentials", async () => {
    const body = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "native-fetch-wire-client", version: "1.0.0" },
      },
    };
    for (const authorization of [undefined, "not-a-jwt", await token({ expiresInSeconds: -180 })]) {
      const response = await post(authorization, body);
      expect(response.status).toBe(401);
      const errorBody = (await response.json()) as { error: { code: string } };
      expect(errorBody.error.code).toMatch(/UNAUTHORIZED|INVALID_TOKEN|TOKEN_EXPIRED/);
    }
  });

  it("negotiates an unsupported initialize version and rejects an unsupported session header", async () => {
    const session = await connect(await token(), "2099-01-01");
    expect(session.protocolVersion).toBe(PROTOCOL_VERSION);

    const result = await rpc(session, 4, "tools/list", {}, { protocolVersion: "2099-01-01" });
    expect(result.http.status).toBe(400);
    expect(result.message.error?.message).toContain("Unsupported protocol version");
  });

  it("rejects missing sessions, malformed JSON, invalid JSON-RPC, and unknown tools safely", async () => {
    const accessToken = await token();
    const missingSession = await post(accessToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    expect(missingSession.status).toBe(400);

    const session = await connect(accessToken);
    const malformedJson = await post(
      accessToken,
      {},
      {
        sessionId: session.sessionId,
        protocolVersion: session.protocolVersion,
        rawBody: "{",
      },
    );
    expect(malformedJson.status).toBe(400);

    const invalidRpc = await post(
      accessToken,
      {},
      {
        sessionId: session.sessionId,
        protocolVersion: session.protocolVersion,
        rawBody: JSON.stringify({ jsonrpc: "1.0", id: 5, method: "tools/list", params: {} }),
      },
    );
    expect(invalidRpc.status).toBe(400);
    const invalidRpcBody = (await invalidRpc.json()) as JsonRpcResponse;
    expect(invalidRpcBody.error?.code).toBe(-32700);

    const unknown = await rpc(session, 6, "tools/call", {
      name: "not_a_real_tool",
      arguments: {},
    });
    expect(unknown.message).toMatchObject({ jsonrpc: "2.0", id: 6 });
    expect(unknown.message.result?.isError).toBe(true);
  });

  it("isolates invoice access by verified user and tenant and rejects identity overrides", async () => {
    const alice = await connect(await token());
    const created = await rpc(alice, 10, "tools/call", {
      name: "create_invoice",
      arguments: {
        customerName: "Private Alice Invoice",
        description: "Owned by Alice",
        lineItems: [{ description: "Work", quantity: 1, unitPrice: "42.00" }],
      },
    });
    expect(created.message.error).toBeUndefined();
    const createResult = created.message.result as { structuredContent: { id: string } };
    const invoiceId = createResult.structuredContent.id;
    expect(await Invoice.countDocuments({ tenantId: "wire-acme", userId: "wire-alice" })).toBe(1);

    const owned = await rpc(alice, 11, "tools/call", {
      name: "get_invoice",
      arguments: { invoiceId },
    });
    expect(owned.message.result?.isError).not.toBe(true);

    const bob = await connect(await token({ userId: "wire-bob" }));
    const otherTenant = await connect(await token({ userId: "wire-alice", tenantId: "wire-beta" }));
    const foreignReads = await Promise.all(
      [bob, otherTenant].map((session, index) =>
        rpc(session, 20 + index, "tools/call", {
          name: "get_invoice",
          arguments: { invoiceId },
        }),
      ),
    );
    const foreignMessages = foreignReads.map((read) => {
      expect(read.message.result?.isError).toBe(true);
      return (read.message.result?.content as Array<{ text: string }>)[0]?.text;
    });
    expect(foreignMessages[0]).toBe("Invoice not found.");
    expect(foreignMessages[1]).toBe(foreignMessages[0]);
    expect(JSON.stringify(foreignReads.map((read) => read.message))).not.toContain(
      "Private Alice Invoice",
    );

    const bobList = await rpc(bob, 23, "tools/call", {
      name: "list_invoices",
      arguments: {},
    });
    expect((bobList.message.result?.structuredContent as { items: unknown[] }).items).toEqual([]);

    const overridden = await rpc(alice, 24, "tools/call", {
      name: "create_invoice",
      arguments: {
        customerName: "Smuggled",
        description: "Identity override attempt",
        lineItems: [{ description: "Work", quantity: 1, unitPrice: "1.00" }],
        userId: "wire-bob",
        tenantId: "wire-beta",
      },
    });
    expect(overridden.message.result?.isError).toBe(true);
    expect(await Invoice.countDocuments()).toBe(1);

    const viewer = await connect(
      await token({ userId: "wire-viewer", roles: ["viewer"], scopes: [] }),
    );
    const deniedWrite = await rpc(viewer, 25, "tools/call", {
      name: "create_invoice",
      arguments: {
        customerName: "No write permission",
        description: "Denied before persistence",
        lineItems: [{ description: "Work", quantity: 1, unitPrice: "1.00" }],
      },
    });
    expect(deniedWrite.message.result?.isError).toBe(true);
    expect((deniedWrite.message.result?.content as Array<{ text: string }>)[0]?.text).toContain(
      "permission",
    );
    expect(await Invoice.countDocuments()).toBe(1);
  });
});
