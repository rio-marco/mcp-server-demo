import { randomUUID } from "node:crypto";

import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";

import { mintDevToken, type DevTokenOptions } from "../../src/auth/devToken.js";
import { makeTestConfig } from "../helpers/env.js";
import {
  connectMcpClient,
  type McpTestClient,
  startTestServer,
  type TestServer,
} from "../helpers/mcp.js";

const claims = (overrides: Partial<DevTokenOptions> = {}): DevTokenOptions => ({
  userId: "user-1",
  tenantId: "tenant-1",
  roles: ["analyst"],
  scopes: ["mcp:read", "mcp:write"],
  ...overrides,
});

const initializeBody = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "raw-test", version: "1.0.0" },
  },
};

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (!predicate()) throw new Error("Timed out waiting for condition");
}

describe("MCP transport compatibility and session lifecycle", () => {
  let server: TestServer | null = null;
  let clients: McpTestClient[] = [];

  afterEach(async () => {
    for (const connected of clients) {
      try {
        await connected.client.close();
      } catch {
        // session may already be gone
      }
    }
    clients = [];
    if (server) {
      await server.close();
      server = null;
    }
  });

  async function start(overrides: Record<string, string | undefined> = {}): Promise<TestServer> {
    server = await startTestServer(makeTestConfig(overrides));
    return server;
  }

  it("rejects a disallowed Origin with 403 before routing", async () => {
    const testServer = await start();
    const token = await mintDevToken(makeTestConfig(), claims());

    const request = (origin?: string): Promise<Response> =>
      fetch(testServer.url, {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "text/event-stream",
          ...(origin ? { origin } : {}),
        },
      });

    expect((await request("https://evil.example")).status).toBe(403);
    expect((await request("null")).status).toBe(403);
    // Allowed/public origin and no-Origin (server-to-server) pass the guard and
    // then fail later because no session id was supplied.
    expect((await request("http://localhost:8080")).status).toBe(400);
    expect((await request()).status).toBe(400);
  });

  it("returns 400 rather than 404 when Mcp-Session-Id is missing", async () => {
    const testServer = await start();
    const token = await mintDevToken(makeTestConfig(), claims());

    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    };

    const post = await fetch(testServer.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(post.status).toBe(400);
    expect(((await post.json()) as { error: { code: string } }).error.code).toBe(
      "VALIDATION_ERROR",
    );

    const get = await fetch(testServer.url, {
      method: "GET",
      headers: { ...headers, accept: "text/event-stream" },
    });
    expect(get.status).toBe(400);

    const del = await fetch(testServer.url, { method: "DELETE", headers });
    expect(del.status).toBe(400);

    const unknown = await fetch(testServer.url, {
      method: "POST",
      headers: { ...headers, "mcp-session-id": randomUUID() },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
    });
    expect(unknown.status).toBe(404);
  });

  it("rejects JSON-RPC batches with 400", async () => {
    const testServer = await start();
    const token = await mintDevToken(makeTestConfig(), claims());

    const response = await fetch(testServer.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }]),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message.toLowerCase()).toContain("batch");
  });

  it("enforces the per-principal session cap", async () => {
    const testServer = await start({
      MCP_MAX_SESSIONS_PER_PRINCIPAL: "2",
      MCP_MAX_SESSIONS: "100",
    });
    const config = makeTestConfig({
      MCP_MAX_SESSIONS_PER_PRINCIPAL: "2",
      MCP_MAX_SESSIONS: "100",
    });
    const token = await mintDevToken(config, claims());

    const first = await connectMcpClient(testServer.url, token);
    clients.push(first);
    const second = await connectMcpClient(testServer.url, token);
    clients.push(second);
    expect(testServer.sessions.size).toBe(2);

    await expect(connectMcpClient(testServer.url, token)).rejects.toBeInstanceOf(Error);
    expect(testServer.sessions.size).toBe(2);
  });

  it("enforces the global session cap across principals", async () => {
    const testServer = await start({ MCP_MAX_SESSIONS: "2", MCP_MAX_SESSIONS_PER_PRINCIPAL: "5" });
    const config = makeTestConfig({ MCP_MAX_SESSIONS: "2", MCP_MAX_SESSIONS_PER_PRINCIPAL: "5" });

    const aliceToken = await mintDevToken(config, claims({ userId: "alice" }));
    const bobToken = await mintDevToken(config, claims({ userId: "bob" }));

    clients.push(await connectMcpClient(testServer.url, aliceToken));
    clients.push(await connectMcpClient(testServer.url, aliceToken));
    expect(testServer.sessions.size).toBe(2);

    await expect(connectMcpClient(testServer.url, bobToken)).rejects.toBeInstanceOf(Error);
    expect(testServer.sessions.size).toBe(2);
  });

  it("removes a session when a client terminates it via DELETE", async () => {
    const testServer = await start();
    const token = await mintDevToken(makeTestConfig(), claims());
    const connected = await connectMcpClient(testServer.url, token);
    clients.push(connected);
    expect(testServer.sessions.size).toBe(1);

    await connected.transport.terminateSession();
    await waitFor(() => testServer.sessions.size === 0);
    expect(testServer.sessions.size).toBe(0);
  });

  it("never reaps a session while it has an open SSE stream", async () => {
    const testServer = await start();
    const config = makeTestConfig();
    const token = await mintDevToken(config, claims());
    const connected = await connectMcpClient(testServer.url, token);
    clients.push(connected);
    expect(testServer.sessions.size).toBe(1);
    const sessionId = connected.transport.sessionId as string;

    // The SDK client opens a standalone GET SSE stream after initialization.
    await waitFor(() => testServer.sessions.activeStreamCount(sessionId) > 0);
    // The session must survive an aggressive idle sweep while that stream is live.
    testServer.sessions.reapIdle(Date.now() + 3_600_000);
    expect(testServer.sessions.size).toBe(1);

    // Closing the client tears down that stream; once it is gone the idle
    // session becomes eligible for reclamation.
    await connected.client.close();
    await waitFor(() => testServer.sessions.activeStreamCount(sessionId) === 0);
    testServer.sessions.reapIdle(Date.now() + 3_600_000);
    expect(testServer.sessions.size).toBe(0);
  });

  it("still accepts a valid initialize request", async () => {
    const testServer = await start();
    const token = await mintDevToken(makeTestConfig(), claims());
    const response = await fetch(testServer.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(initializeBody),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-session-id")).toBeTruthy();
  });
});
