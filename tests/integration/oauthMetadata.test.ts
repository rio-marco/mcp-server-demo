import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import type { DatabaseStatus } from "../../src/database/connection.js";
import { makeTestConfig } from "../helpers/env.js";

const connected: DatabaseStatus = { readyState: 1, state: "connected", connected: true };

describe("OAuth protected resource metadata", () => {
  const config = makeTestConfig({
    PUBLIC_BASE_URL: "https://mcp.example.com",
    OAUTH_AUTHORIZATION_SERVER: "https://auth.example.com",
    OAUTH_SCOPES_SUPPORTED: "profile:read,stats:read,report:write",
  });
  const app = createApp({ config, getDbStatus: () => connected });

  it("serves RFC 9728 metadata at the root well-known path", async () => {
    const response = await request(app).get("/.well-known/oauth-protected-resource");
    expect(response.status).toBe(200);
    expect(response.body.resource).toBe("https://mcp.example.com");
    expect(response.body.authorization_servers).toEqual(["https://auth.example.com"]);
    expect(response.body.scopes_supported).toEqual(["profile:read", "stats:read", "report:write"]);
    expect(response.body.bearer_methods_supported).toEqual(["header"]);
  });

  it("serves metadata at the /mcp resource path variant", async () => {
    const response = await request(app).get("/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    expect(response.body.resource).toBe("https://mcp.example.com");
  });
});
