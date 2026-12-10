import { randomUUID } from "node:crypto";

import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { Report } from "../../src/models/report.js";
import { User } from "../../src/models/user.js";
import type { Config } from "../../src/config/index.js";
import { mintDevToken } from "../../src/auth/devToken.js";
import type { DevTokenOptions } from "../../src/auth/devToken.js";
import { setConfig } from "../../src/config/index.js";
import { startTestDatabase, stopTestDatabase, clearDatabase } from "../helpers/db.js";
import { makeTestConfig } from "../helpers/env.js";
import {
  connectMcpClient,
  resultText,
  startTestServer,
  structured,
  type McpTestClient,
  type TestServer,
} from "../helpers/mcp.js";

describe("MCP streamable HTTP server", () => {
  let config: Config;
  let testServer: TestServer;
  let clients: McpTestClient[] = [];

  const claims = (overrides: Partial<DevTokenOptions> = {}): DevTokenOptions => ({
    userId: "user-1",
    tenantId: "tenant-1",
    roles: ["analyst"],
    scopes: ["mcp:read", "mcp:write"],
    email: "user-1@example.test",
    ...overrides,
  });

  async function connectClient(tokenClaims: Partial<DevTokenOptions> = {}): Promise<McpTestClient> {
    const token = await mintDevToken(config, claims(tokenClaims));
    const connected = await connectMcpClient(testServer.url, token);
    clients.push(connected);
    return connected;
  }

  beforeAll(async () => {
    await startTestDatabase();
    config = makeTestConfig();
    setConfig(config);
    testServer = await startTestServer(config);
  });

  afterAll(async () => {
    await testServer.close();
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await clearDatabase();
  });

  afterEach(async () => {
    for (const connected of clients) {
      try {
        await connected.client.close();
      } catch {
        // session may already be gone
      }
    }
    clients = [];
  });

  it("initializes a session and advertises the available tools", async () => {
    const { client } = await connectClient();

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "coinremitter_create_invoice",
      "coinremitter_get_crypto_to_fiat_rate",
      "coinremitter_get_invoice",
      "coinremitter_get_supported_currencies",
      "create_invoice",
      "create_report",
      "get_dashboard_stats",
      "get_invoice",
      "get_user_profile",
      "list_invoices",
      "list_reports",
    ]);

    const profileTool = tools.find((tool) => tool.name === "get_user_profile");
    expect(profileTool).toBeDefined();
    expect(
      (profileTool?.inputSchema as { additionalProperties?: unknown }).additionalProperties,
    ).toBe(false);
  });

  it("derives identity from the verified token for get_user_profile", async () => {
    const { client } = await connectClient({ userId: "alice", tenantId: "acme" });

    const result = await client.callTool({ name: "get_user_profile", arguments: {} });
    expect(result.isError).not.toBe(true);

    const profile = structured(result);
    expect(profile.id).toBe("alice");
    expect(profile.tenantId).toBe("acme");

    const user = await User.findOne({ tenantId: "acme", externalId: "alice" });
    expect(user).not.toBeNull();
    expect(user?.status).toBe("active");
  });

  it("returns verified effective roles and permissions while preserving stored profile fields", async () => {
    const createdAt = new Date("2024-01-02T03:04:05.000Z");
    await User.create({
      tenantId: "acme",
      externalId: "alice",
      email: "stored@example.test",
      displayName: "Stored Alice",
      roles: ["viewer"],
      permissions: ["profile:read", "invoice:read"],
      status: "active",
      createdAt,
    });
    const { client } = await connectClient({ userId: "alice", tenantId: "acme" });

    const result = await client.callTool({ name: "get_user_profile", arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(structured(result)).toMatchObject({
      id: "alice",
      tenantId: "acme",
      email: "stored@example.test",
      displayName: "Stored Alice",
      roles: ["analyst"],
      permissions: expect.arrayContaining(["invoice:read", "invoice:write"]),
      status: "active",
      createdAt: createdAt.toISOString(),
    });
    const stored = await User.findOne({ tenantId: "acme", externalId: "alice" });
    expect(stored?.roles).toEqual(["viewer"]);
    expect(stored?.permissions).toEqual(["profile:read", "invoice:read"]);
    expect(stored?.email).toBe("stored@example.test");
    expect(stored?.displayName).toBe("Stored Alice");
    expect(stored?.createdAt.toISOString()).toBe(createdAt.toISOString());
  });

  it("keeps suspended users forbidden from get_user_profile", async () => {
    await User.create({
      tenantId: "acme",
      externalId: "alice",
      email: "stored@example.test",
      displayName: "Stored Alice",
      roles: ["analyst"],
      permissions: ["profile:read"],
      status: "suspended",
    });
    const { client } = await connectClient({ userId: "alice", tenantId: "acme" });

    const result = await client.callTool({ name: "get_user_profile", arguments: {} });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("suspended");
  });

  it("ignores/rejects identity smuggled through tool arguments", async () => {
    const { client } = await connectClient({ userId: "alice", tenantId: "acme" });

    const result = await client.callTool({
      name: "get_user_profile",
      arguments: { userId: "victim" },
    });
    expect(result.isError).toBe(true);

    const after = await client.callTool({ name: "get_user_profile", arguments: {} });
    expect(structured(after).tenantId).toBe("acme");
    expect(await User.countDocuments({ externalId: "victim" })).toBe(0);
  });

  it("creates a report and reports it in the caller's dashboard stats", async () => {
    const { client } = await connectClient();

    const created = await client.callTool({
      name: "create_report",
      arguments: { title: "Q1 review", summary: "Quarterly numbers", category: "finance" },
    });
    expect(created.isError).not.toBe(true);
    const report = structured(created);
    expect(report.title).toBe("Q1 review");
    expect(report.tenantId).toBe("tenant-1");
    expect(report.status).toBe("draft");
    expect(await Report.countDocuments({ tenantId: "tenant-1" })).toBe(1);

    const stats = await client.callTool({
      name: "get_dashboard_stats",
      arguments: { range: "30d" },
    });
    expect(stats.isError).not.toBe(true);
    const summary = structured(stats);
    expect(summary.totalReports).toBe(1);
    expect(summary.reportsByStatus).toEqual({ draft: 1 });
  });

  it("rejects invalid tool input without writing", async () => {
    const { client } = await connectClient();

    const result = await client.callTool({
      name: "create_report",
      arguments: { summary: "missing title", category: "finance" },
    });
    expect(result.isError).toBe(true);
    expect(await Report.countDocuments({})).toBe(0);
  });

  it("denies write tools to read-only principals", async () => {
    const { client } = await connectClient({
      userId: "viewer",
      roles: ["viewer"],
      scopes: ["mcp:read"],
    });

    const result = await client.callTool({
      name: "create_report",
      arguments: { title: "nope", summary: "should fail", category: "finance" },
    });
    expect(result.isError).toBe(true);
    expect(resultText(result).toLowerCase()).toContain("permission");
    expect(await Report.countDocuments({})).toBe(0);
  });

  it("isolates reports between users in the same tenant", async () => {
    const alice = await connectClient({ userId: "alice", tenantId: "acme" });
    const bob = await connectClient({ userId: "bob", tenantId: "acme" });

    const created = await alice.client.callTool({
      name: "create_report",
      arguments: { title: "alice only", summary: "private", category: "other" },
    });
    expect(created.isError).not.toBe(true);

    const bobStats = await bob.client.callTool({ name: "get_dashboard_stats", arguments: {} });
    expect(structured(bobStats).totalReports).toBe(0);

    const aliceStats = await alice.client.callTool({ name: "get_dashboard_stats", arguments: {} });
    expect(structured(aliceStats).totalReports).toBe(1);
  });

  it("isolates reports between tenants", async () => {
    const acme = await connectClient({ userId: "alice", tenantId: "acme" });
    const other = await connectClient({ userId: "alice", tenantId: "other" });

    const created = await acme.client.callTool({
      name: "create_report",
      arguments: { title: "acme secret", summary: "private", category: "other" },
    });
    expect(created.isError).not.toBe(true);

    const otherStats = await other.client.callTool({ name: "get_dashboard_stats", arguments: {} });
    expect(structured(otherStats).totalReports).toBe(0);
  });

  it("supports concurrent authenticated sessions", async () => {
    const a = await connectClient({ userId: "alice", tenantId: "acme" });
    const b = await connectClient({ userId: "bob", tenantId: "beta" });

    expect(testServer.sessions.size).toBeGreaterThanOrEqual(2);

    const [ra, rb] = await Promise.all([
      a.client.callTool({ name: "get_user_profile", arguments: {} }),
      b.client.callTool({ name: "get_user_profile", arguments: {} }),
    ]);
    expect(structured(ra).tenantId).toBe("acme");
    expect(structured(rb).tenantId).toBe("beta");
  });

  it("rejects unauthenticated connections", async () => {
    await expect(connectMcpClient(testServer.url)).rejects.toBeInstanceOf(Error);
  });

  it("reports a connection failure when the MCP endpoint is unavailable", async () => {
    const unavailable = new URL("http://192.168.0.131:1/mcp");
    await expect(connectMcpClient(unavailable, "invalid-but-not-logged")).rejects.toBeInstanceOf(
      Error,
    );
  });

  it("rejects tampered and expired tokens", async () => {
    const valid = await mintDevToken(config, claims());
    const tampered = `${valid.slice(0, -2)}xx`;
    await expect(connectMcpClient(testServer.url, tampered)).rejects.toBeInstanceOf(Error);

    const expired = await mintDevToken(config, claims({ expiresInSeconds: -60 }));
    await expect(connectMcpClient(testServer.url, expired)).rejects.toBeInstanceOf(Error);
  });

  it("refuses to reuse a session id from a different principal", async () => {
    const owner = await connectClient({ userId: "alice", tenantId: "acme" });
    const sessionId = owner.transport.sessionId;
    expect(sessionId).toBeTruthy();

    const intruderToken = await mintDevToken(config, claims({ userId: "bob", tenantId: "beta" }));

    const hijack = await fetch(testServer.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${intruderToken}`,
        "mcp-session-id": sessionId as string,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(hijack.status).toBe(404);

    const unknown = await fetch(testServer.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${intruderToken}`,
        "mcp-session-id": randomUUID(),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
    });
    expect(unknown.status).toBe(404);
  });

  it("closes all sessions on shutdown", async () => {
    await connectClient();
    expect(testServer.sessions.size).toBeGreaterThanOrEqual(1);

    await testServer.sessions.closeAll();
    expect(testServer.sessions.size).toBe(0);
  });
});

describe("MCP endpoint rate limiting", () => {
  it("returns 429 once the per-user limit is exceeded", async () => {
    const config = makeTestConfig({ MCP_RATE_LIMIT_MAX: "2" });
    const server = await startTestServer(config);
    try {
      const token = await mintDevToken(config, {
        userId: "rate-user",
        tenantId: "tenant-1",
        roles: ["analyst"],
      });
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "raw", version: "1.0.0" },
        },
      });
      const send = (): Promise<Response> =>
        fetch(server.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
          },
          body,
        });

      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(429);
    } finally {
      await server.close();
    }
  });
});
