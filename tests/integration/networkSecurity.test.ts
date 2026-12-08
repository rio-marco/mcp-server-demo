import express from "express";
import { request as httpRequest } from "node:http";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";

import { mintDevToken } from "../../src/auth/devToken.js";
import { createApp } from "../../src/app.js";
import { trustedProxyAddress } from "../../src/middleware/security.js";
import type { McpSessionManager } from "../../src/server/sessionManager.js";
import { makeTestConfig } from "../helpers/env.js";
import { startTestServer, type TestServer } from "../helpers/mcp.js";

describe("network and request hardening", () => {
  let server: TestServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it("rejects an invalid Host and accepts configured public hosts", async () => {
    const app = createApp({ config: makeTestConfig() });
    const invalid = await request(app).get("/healthz").set("Host", "attacker.example");
    expect(invalid.status).toBe(403);

    const allowed = await request(app).get("/healthz").set("Host", "127.0.0.1:8080");
    expect(allowed.status).toBe(200);
  });

  it("answers CORS preflight only with allowlisted origins", async () => {
    const app = createApp({
      config: makeTestConfig({ CORS_ALLOWED_ORIGINS: "https://console.example.com" }),
    });
    const allowed = await request(app)
      .options("/mcp")
      .set("Origin", "https://console.example.com")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "authorization,content-type,mcp-protocol-version");
    expect(allowed.status).toBe(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://console.example.com");

    const denied = await request(app)
      .options("/mcp")
      .set("Origin", "https://attacker.example")
      .set("Access-Control-Request-Method", "POST");
    expect(denied.status).toBe(403);
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("does not trust forwarded client addresses outside configured proxy CIDRs", async () => {
    const config = makeTestConfig();
    const app = express();
    app.set("trust proxy", trustedProxyAddress(config));
    app.get("/ip", (req, res) => res.json({ ip: req.ip }));
    const response = await request(app).get("/ip").set("X-Forwarded-For", "198.51.100.77");
    expect(response.body.ip).not.toBe("198.51.100.77");
  });

  it("enforces the MCP JSON body limit", async () => {
    server = await startTestServer(makeTestConfig({ MCP_BODY_LIMIT: "64b" }));
    const config = makeTestConfig({ MCP_BODY_LIMIT: "64b" });
    const token = await mintDevToken(config, {
      userId: "body-user",
      tenantId: "tenant-1",
      roles: ["analyst"],
    });
    const response = await fetch(server.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "large-client", version: "x".repeat(256) },
        },
      }),
    });
    expect(response.status).toBe(413);
  });

  it("rejects unsupported MCP content types and HTTP methods", async () => {
    server = await startTestServer(makeTestConfig());
    const config = makeTestConfig();
    const token = await mintDevToken(config, {
      userId: "method-user",
      tenantId: "tenant-1",
      roles: ["analyst"],
    });
    const contentType = await fetch(server.url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" },
      body: "{}",
    });
    expect(contentType.status).toBe(400);

    const method = await fetch(server.url, { method: "PUT" });
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toContain("POST");
  });

  it("enforces the configured Node request header size", async () => {
    server = await startTestServer(makeTestConfig({ HTTP_MAX_HEADER_SIZE_BYTES: "1024" }));
    const statusCode = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        server!.url,
        { headers: { "x-large-header": "a".repeat(2_000) } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      req.once("error", reject);
      req.end();
    });
    expect(statusCode).toBe(431);
  });

  it("limits repeated authentication failures by source IP", async () => {
    server = await startTestServer(makeTestConfig({ MCP_AUTH_FAILURE_RATE_LIMIT: "2" }));
    const response = async (): Promise<number> =>
      (
        await fetch(server!.url, {
          headers: { authorization: "Bearer invalid-token", accept: "text/event-stream" },
        })
      ).status;

    expect(await response()).toBe(401);
    expect(await response()).toBe(401);
    expect(await response()).toBe(429);
  });

  it("does not count an open authenticated SSE stream against the auth-failure cap", async () => {
    server = await startTestServer(makeTestConfig({ MCP_AUTH_FAILURE_RATE_LIMIT: "2" }));
    const config = makeTestConfig({ MCP_AUTH_FAILURE_RATE_LIMIT: "2" });
    const token = await mintDevToken(config, {
      userId: "sse-user",
      tenantId: "tenant-1",
      roles: ["analyst"],
    });
    const initialized = await fetch(server.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "sse-client", version: "1" },
        },
      }),
    });
    const sessionId = initialized.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    const stream = await fetch(server.url, {
      headers: {
        authorization: `Bearer ${token}`,
        "mcp-session-id": sessionId as string,
        "mcp-protocol-version": "2025-11-25",
        accept: "text/event-stream",
      },
    });
    expect(stream.status).toBe(200);

    const failed = async (): Promise<number> =>
      (
        await fetch(server!.url, {
          headers: { authorization: "Bearer invalid-token", accept: "text/event-stream" },
        })
      ).status;
    expect(await failed()).toBe(401);
    expect(await failed()).toBe(401);
    expect(await failed()).toBe(429);
    await stream.body?.cancel();
  });

  it("applies a separate initialization rate limit", async () => {
    server = await startTestServer(makeTestConfig({ MCP_INITIALIZE_RATE_LIMIT: "1" }));
    const config = makeTestConfig({ MCP_INITIALIZE_RATE_LIMIT: "1" });
    const token = await mintDevToken(config, {
      userId: "init-user",
      tenantId: "tenant-1",
      roles: ["analyst"],
    });
    const initialize = async (id: number): Promise<Response> =>
      fetch(server!.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "rate-client", version: "1" },
          },
        }),
      });

    const first = await initialize(1);
    expect(first.status).toBe(200);
    expect((await initialize(2)).status).toBe(429);
    const sessions = server.sessions as McpSessionManager;
    await sessions.closeAll();
  });

  it("rejects MCP requests over plain HTTP in production unless a configured proxy asserts HTTPS", async () => {
    const base = {
      NODE_ENV: "production",
      PUBLIC_BASE_URL: "https://mcp.example.com",
      MONGODB_URI: "mongodb://db.internal/bai?tls=true",
      OAUTH_AUTHORIZATION_SERVER: "https://identity.example.com",
      AUTH_MODE: "jwt",
      JWT_ISSUER: "https://identity.example.com",
      JWT_AUDIENCE: "https://mcp.example.com",
      JWT_ALGORITHMS: "RS256",
      JWT_JWKS_URI: "https://identity.example.com/.well-known/jwks.json",
      MCP_ALLOWED_HOSTS: "mcp.example.com",
    };
    const untrusted = createApp({ config: makeTestConfig(base) });
    const blocked = await request(untrusted).get("/mcp").set("Host", "mcp.example.com");
    expect(blocked.status).toBe(403);

    const trusted = createApp({
      config: makeTestConfig({ ...base, TRUST_PROXY: "127.0.0.1/32" }),
    });
    const forwarded = await request(trusted)
      .get("/mcp")
      .set("Host", "mcp.example.com")
      .set("X-Forwarded-Proto", "https");
    expect(forwarded.status).toBe(401); // HTTPS passed; authentication is then required.
  });
});
