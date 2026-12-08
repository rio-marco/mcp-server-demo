import { loadConfig, setConfig, type Config } from "../../src/config/index.js";

export const TEST_DEV_SECRET = "test-secret-0123456789abcdef0123456789abcdef";

export function makeTestEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: "test",
    HOST: "127.0.0.1",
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
    MCP_IP_RATE_LIMIT_MAX: "100000",
    MCP_AUTH_FAILURE_RATE_LIMIT: "10000",
    MCP_INITIALIZE_RATE_LIMIT: "10000",
    MCP_TOOLS_LIST_RATE_LIMIT: "100000",
    MCP_TOOLS_CALL_RATE_LIMIT: "100000",
    MCP_EXPENSIVE_TOOL_RATE_LIMIT: "100000",
    MCP_ALLOWED_HOSTS: "localhost,127.0.0.1",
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
