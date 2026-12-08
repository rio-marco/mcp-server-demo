import { loadConfig, setConfig, type Config } from "../../src/config/index.js";

export const TEST_DEV_SECRET = "test-secret-0123456789abcdef0123456789abcdef";

export function makeTestEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: "test",
    MONGODB_URI: "mongodb://127.0.0.1:27017/bai_mcp_test",
    PUBLIC_BASE_URL: "http://localhost:8080",
    AUTH_MODE: "dev",
    DEV_AUTH_JWT_SECRET: TEST_DEV_SECRET,
    DEV_AUTH_ISSUER: "test-issuer",
    DEV_AUTH_AUDIENCE: "http://localhost:8080",
    OAUTH_AUTHORIZATION_SERVER: "http://localhost:8080",
    LOG_LEVEL: "silent",
    RATE_LIMIT_MAX: "100000",
    MCP_RATE_LIMIT_MAX: "100000",
    ...overrides,
  };
}

export function makeTestConfig(overrides: Record<string, string | undefined> = {}): Config {
  return loadConfig(makeTestEnv(overrides));
}

export function applyTestConfig(overrides: Record<string, string | undefined> = {}): Config {
  const config = makeTestConfig(overrides);
  setConfig(config);
  return config;
}
