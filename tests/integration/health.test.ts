import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import type { DatabaseStatus } from "../../src/database/connection.js";
import { createHealthRouter } from "../../src/server/health.js";
import { makeTestConfig } from "../helpers/env.js";

const connected: DatabaseStatus = { readyState: 1, state: "connected", connected: true };
const disconnected: DatabaseStatus = { readyState: 0, state: "disconnected", connected: false };

describe("health endpoints", () => {
  it("GET /healthz reports liveness", async () => {
    const app = createApp({ config: makeTestConfig(), getDbStatus: () => connected });
    const response = await request(app).get("/healthz");
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
    expect(response.body.service).toBe("bai-mcp-server");
  });

  it("GET /readyz is 200 when the database is connected", async () => {
    const app = createApp({ config: makeTestConfig(), getDbStatus: () => connected });
    const response = await request(app).get("/readyz");
    expect(response.status).toBe(200);
    expect(response.body.checks.database).toBe("up");
  });

  it("GET /readyz is 503 when the database is down", async () => {
    const app = createApp({ config: makeTestConfig(), getDbStatus: () => disconnected });
    const response = await request(app).get("/readyz");
    expect(response.status).toBe(503);
    expect(response.body.status).toBe("not_ready");
  });

  it("reports authentication configuration readiness without exposing provider details", async () => {
    const app = express().use(
      createHealthRouter({ getDbStatus: () => connected, isAuthConfigured: () => false }),
    );
    const response = await request(app).get("/readyz");
    expect(response.status).toBe(503);
    expect(response.body.checks).toEqual({ database: "up", authentication: "not_configured" });
    expect(JSON.stringify(response.body)).not.toMatch(/issuer|jwks|secret|token/i);
  });

  it("echoes a well-formed request id", async () => {
    const app = createApp({ config: makeTestConfig(), getDbStatus: () => connected });
    const response = await request(app).get("/healthz").set("x-request-id", "test-request-1234");
    expect(response.headers["x-request-id"]).toBe("test-request-1234");
  });

  it("replaces a malformed request id", async () => {
    const app = createApp({ config: makeTestConfig(), getDbStatus: () => connected });
    const response = await request(app).get("/healthz").set("x-request-id", "bad");
    expect(response.headers["x-request-id"]).not.toBe("bad");
    expect(response.headers["x-request-id"]).toMatch(/^[A-Za-z0-9._-]{8,128}$/);
  });

  it("returns a safe 404 envelope for unknown routes", async () => {
    const app = createApp({ config: makeTestConfig(), getDbStatus: () => connected });
    const response = await request(app).get("/does-not-exist");
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("NOT_FOUND");
    expect(response.body.error.requestId).toBeDefined();
    expect(response.body.error.stack).toBeUndefined();
  });

  it("maps unexpected errors to a safe 500 envelope without leaking internals", async () => {
    const app = createApp({
      config: makeTestConfig(),
      getDbStatus: () => {
        throw new Error("secret internal database details");
      },
    });
    const response = await request(app).get("/readyz");
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(response.body)).not.toContain("secret internal database details");
  });

  it("applies security headers", async () => {
    const app = createApp({ config: makeTestConfig(), getDbStatus: () => connected });
    const response = await request(app).get("/healthz");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  it("only sets CORS headers for allow-listed origins", async () => {
    const config = makeTestConfig({ CORS_ALLOWED_ORIGINS: "https://app.example.com" });
    const app = createApp({ config, getDbStatus: () => connected });

    const allowed = await request(app).get("/healthz").set("Origin", "https://app.example.com");
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://app.example.com");

    const denied = await request(app).get("/healthz").set("Origin", "https://evil.example.com");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
