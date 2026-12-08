import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { mintDevToken } from "../../src/auth/devToken.js";
import { authenticate } from "../../src/auth/middleware.js";
import { createTokenVerifier } from "../../src/auth/tokenVerifier.js";
import type { Config } from "../../src/config/index.js";
import { errorHandler } from "../../src/middleware/errorHandler.js";
import { requestContext } from "../../src/middleware/requestContext.js";
import { makeTestConfig } from "../helpers/env.js";

function buildApp(config: Config) {
  const app = express();
  app.use(requestContext());
  app.use(authenticate(config, createTokenVerifier(config)));
  app.get("/protected", (req, res) => {
    res.json({ userId: req.principal?.userId, tenantId: req.principal?.tenantId });
  });
  app.use(errorHandler);
  return app;
}

describe("authenticate middleware", () => {
  const config = makeTestConfig();
  const app = buildApp(config);

  it("rejects a request without a bearer token and returns an RFC 9728 challenge", async () => {
    const response = await request(app).get("/protected");
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
    expect(response.headers["www-authenticate"]).toContain("Bearer");
    expect(response.headers["www-authenticate"]).toContain("resource_metadata=");
  });

  it("accepts a valid token and exposes the verified principal", async () => {
    const token = await mintDevToken(config, {
      userId: "user-1",
      tenantId: "tenant-1",
      roles: ["member"],
    });
    const response = await request(app).get("/protected").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ userId: "user-1", tenantId: "tenant-1" });
  });

  it("rejects a non-bearer authorization scheme", async () => {
    const response = await request(app).get("/protected").set("Authorization", "Basic abc");
    expect(response.status).toBe(401);
  });

  it("rejects an expired token with invalid_token", async () => {
    const token = await mintDevToken(config, {
      userId: "user-1",
      tenantId: "tenant-1",
      expiresInSeconds: -120,
    });
    const response = await request(app).get("/protected").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("TOKEN_EXPIRED");
    expect(response.headers["www-authenticate"]).toContain('error="invalid_token"');
  });

  it("rejects a token for the wrong audience", async () => {
    const token = await mintDevToken(config, { userId: "user-1", tenantId: "tenant-1" });
    const otherApp = buildApp(makeTestConfig({ DEV_AUTH_AUDIENCE: "https://other.example.com" }));
    const response = await request(otherApp)
      .get("/protected")
      .set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_TOKEN");
  });

  it("never echoes the raw access token", async () => {
    const token = await mintDevToken(config, {
      userId: "user-1",
      tenantId: "tenant-1",
      expiresInSeconds: -120,
    });
    const response = await request(app).get("/protected").set("Authorization", `Bearer ${token}`);
    expect(JSON.stringify(response.body)).not.toContain(token);
  });
});
