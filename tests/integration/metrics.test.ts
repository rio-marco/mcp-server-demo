import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { mintDevToken, type DevTokenOptions } from "../../src/auth/devToken.js";
import type { Config } from "../../src/config/index.js";
import { setConfig } from "../../src/config/index.js";
import { resetMetrics } from "../../src/observability/metrics.js";
import { clearDatabase, startTestDatabase, stopTestDatabase } from "../helpers/db.js";
import { makeTestConfig } from "../helpers/env.js";
import {
  connectMcpClient,
  startTestServer,
  type McpTestClient,
  type TestServer,
} from "../helpers/mcp.js";

const METRICS_TOKEN = "test-metrics-token-0123456789";

describe("operational metrics", () => {
  let config: Config;
  let testServer: TestServer;
  let metricsUrl: URL;
  let clients: McpTestClient[] = [];

  const claims = (overrides: Partial<DevTokenOptions> = {}): DevTokenOptions => ({
    userId: "metrics-user",
    tenantId: "acme",
    roles: ["analyst"],
    scopes: ["mcp:read", "mcp:write"],
    ...overrides,
  });

  beforeAll(async () => {
    await startTestDatabase();
    config = makeTestConfig({
      METRICS_ENABLED: "true",
      METRICS_TOKEN,
    });
    setConfig(config);
    testServer = await startTestServer(config);
    metricsUrl = new URL("/metrics", testServer.url.origin);
  });

  afterAll(async () => {
    await testServer.close();
    await stopTestDatabase();
  });

  beforeEach(async () => {
    resetMetrics();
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

  async function scrape(token = METRICS_TOKEN): Promise<Response> {
    return fetch(metricsUrl, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  it("records HTTP, tool, auth and authz signals without sensitive labels", async () => {
    await fetch(new URL("/healthz", testServer.url.origin));

    const unauthorized = await fetch(testServer.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(unauthorized.status).toBe(401);

    const viewer = await connectMcpClient(
      testServer.url,
      await mintDevToken(
        config,
        claims({ userId: "viewer-1", roles: ["viewer"], scopes: ["mcp:read"] }),
      ),
    );
    clients.push(viewer);

    const profile = await viewer.client.callTool({ name: "get_user_profile", arguments: {} });
    expect(profile.isError).not.toBe(true);

    const denied = await viewer.client.callTool({
      name: "create_report",
      arguments: { title: "denied", summary: "denied", category: "other" },
    });
    expect(denied.isError).toBe(true);

    const response = await scrape();
    expect(response.status).toBe(200);
    const body = await response.text();

    expect(body).toContain(
      'mcp_http_requests_total{method="GET",route="/healthz",status_class="2xx"} 1',
    );
    expect(body).toContain('mcp_tool_calls_total{tool="get_user_profile",outcome="success"} 1');
    expect(body).toContain('mcp_tool_calls_total{tool="create_report",outcome="denied"} 1');
    expect(body).toContain('mcp_auth_failures_total{reason="missing_token"} 1');
    expect(body).toContain('mcp_authz_failures_total{reason="permission_denied"} 1');
    expect(body).toContain("mcp_sessions_active 1");

    // No secrets or identity labels in exported metrics.
    expect(body).not.toContain(METRICS_TOKEN);
    expect(body).not.toContain("user-1");
    expect(body).not.toContain("tenant-1");
    expect(body).not.toContain("viewer-1");
  });

  it("requires a bearer token for the metrics endpoint", async () => {
    expect((await scrape("")).status).toBe(401);
    expect((await scrape("wrong-token-0000000000")).status).toBe(401);
    expect((await scrape("short")).status).toBe(401);

    const ok = await scrape();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("text/plain");
    expect(ok.headers.get("cache-control")).toBe("no-store");
  });

  it("is not exposed at all when metrics are disabled", async () => {
    const disabled = await startTestServer(makeTestConfig());
    try {
      const response = await fetch(new URL("/metrics", disabled.url.origin));
      expect(response.status).toBe(404);
    } finally {
      await disabled.close();
    }
  });
});
