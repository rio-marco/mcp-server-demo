import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config/index.js";
import { ConfigurationError } from "../../src/utils/errors.js";
import { makeTestEnv, TEST_DEV_SECRET } from "../helpers/env.js";

describe("config", () => {
  it("loads a valid development configuration with defaults", () => {
    const config = loadConfig(makeTestEnv());
    expect(config.nodeEnv).toBe("test");
    expect(config.port).toBe(8080);
    expect(config.auth.mode).toBe("dev");
    expect(config.jitProvision).toBe(true);
    expect(config.security.rateLimitWindowMs).toBe(60_000);
  });

  it("requires MONGODB_URI", () => {
    expect(() => loadConfig(makeTestEnv({ MONGODB_URI: undefined }))).toThrow(ConfigurationError);
  });

  it("requires an absolute PUBLIC_BASE_URL", () => {
    expect(() => loadConfig(makeTestEnv({ PUBLIC_BASE_URL: "not-a-url" }))).toThrow(
      ConfigurationError,
    );
  });

  it("rejects a dev secret shorter than 32 characters", () => {
    expect(() => loadConfig(makeTestEnv({ DEV_AUTH_JWT_SECRET: "short" }))).toThrow(/at least 32/);
  });

  it("parses comma separated CORS origins", () => {
    const config = loadConfig(
      makeTestEnv({ CORS_ALLOWED_ORIGINS: "https://app.example.com, https://admin.example.com" }),
    );
    expect(config.security.corsAllowedOrigins).toEqual([
      "https://app.example.com",
      "https://admin.example.com",
    ]);
  });

  it("rejects CORS entries that contain a path", () => {
    expect(() =>
      loadConfig(makeTestEnv({ CORS_ALLOWED_ORIGINS: "https://app.example.com/api" })),
    ).toThrow(ConfigurationError);
  });

  describe("production fail-closed", () => {
    const base = {
      NODE_ENV: "production",
      PUBLIC_BASE_URL: "https://mcp.example.com",
      OAUTH_AUTHORIZATION_SERVER: "https://auth.example.com",
      MONGODB_URI: "mongodb://127.0.0.1:27017/bai",
      LOG_LEVEL: "silent",
    };

    it("forbids AUTH_MODE=dev in production", () => {
      expect(() =>
        loadConfig({ ...base, AUTH_MODE: "dev", DEV_AUTH_JWT_SECRET: TEST_DEV_SECRET }),
      ).toThrow(/forbidden in production/);
    });

    it("requires JWT_ISSUER in production jwt mode", () => {
      expect(() =>
        loadConfig({
          ...base,
          AUTH_MODE: "jwt",
          JWT_AUDIENCE: "https://mcp.example.com",
          JWT_ALGORITHMS: "RS256",
          JWT_JWKS_URI: "https://auth.example.com/.well-known/jwks.json",
        }),
      ).toThrow(/JWT_ISSUER/);
    });

    it("requires a JWKS URI or public key in production jwt mode", () => {
      expect(() =>
        loadConfig({
          ...base,
          AUTH_MODE: "jwt",
          JWT_ISSUER: "https://auth.example.com",
          JWT_AUDIENCE: "https://mcp.example.com",
          JWT_ALGORITHMS: "RS256",
        }),
      ).toThrow(/JWT_JWKS_URI or JWT_PUBLIC_KEY_PEM/);
    });

    it("rejects symmetric algorithms in jwt mode", () => {
      expect(() =>
        loadConfig({
          ...base,
          AUTH_MODE: "jwt",
          JWT_ISSUER: "https://auth.example.com",
          JWT_AUDIENCE: "https://mcp.example.com",
          JWT_ALGORITHMS: "HS256",
          JWT_JWKS_URI: "https://auth.example.com/.well-known/jwks.json",
        }),
      ).toThrow(/unsafe algorithm/);
    });

    it("requires https PUBLIC_BASE_URL", () => {
      expect(() =>
        loadConfig({
          ...base,
          PUBLIC_BASE_URL: "http://mcp.example.com",
          AUTH_MODE: "jwt",
          JWT_ISSUER: "https://auth.example.com",
          JWT_AUDIENCE: "https://mcp.example.com",
          JWT_ALGORITHMS: "RS256",
          JWT_JWKS_URI: "https://auth.example.com/.well-known/jwks.json",
        }),
      ).toThrow(/https/);
    });

    it("disables JIT provisioning by default", () => {
      const config = loadConfig({
        ...base,
        AUTH_MODE: "jwt",
        JWT_ISSUER: "https://auth.example.com",
        JWT_AUDIENCE: "https://mcp.example.com",
        JWT_ALGORITHMS: "RS256",
        JWT_JWKS_URI: "https://auth.example.com/.well-known/jwks.json",
      });
      expect(config.jitProvision).toBe(false);
      expect(config.isProduction).toBe(true);
    });
  });
});
