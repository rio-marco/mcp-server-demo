import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { mintDevToken } from "../../src/auth/devToken.js";
import { loadConfig, setConfig, type Config } from "../../src/config/index.js";
import { Invoice } from "../../src/models/invoice.js";
import { User } from "../../src/models/user.js";
import { startTestDatabase, stopTestDatabase } from "../helpers/db.js";
import { makeTestEnv } from "../helpers/env.js";

describe("MCP stdio transport", () => {
  let config: Config;
  let client: Client | undefined;
  let transport: StdioClientTransport | undefined;
  let stderr = "";

  beforeAll(async () => {
    const mongoUri = await startTestDatabase();
    const env = makeTestEnv({ MONGODB_URI: mongoUri, MONGODB_DB_NAME: "bai_mcp_test" });
    config = loadConfig(env);
    setConfig(config);
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  afterEach(async () => {
    await client?.close().catch(() => undefined);
    client = undefined;
    transport = undefined;
  });

  it("connects with a verified token and uses the shared tools over stdio", async () => {
    const token = await mintDevToken(config, {
      userId: "stdio-user",
      tenantId: "stdio-tenant",
      roles: ["analyst"],
      scopes: ["mcp:read", "mcp:write"],
    });
    const env = Object.fromEntries(
      Object.entries(
        makeTestEnv({
          MONGODB_URI: config.mongodb.uri,
          MONGODB_DB_NAME: config.mongodb.dbName,
        }),
      ).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    env.MCP_STDIO_ACCESS_TOKEN = token;

    transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "src/stdio.ts"],
      cwd: process.cwd(),
      env,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    client = new Client({ name: "stdio-integration-test", version: "1.0.0" });
    await client.connect(transport);

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toContain("create_invoice");
    expect(listed.tools.map((tool) => tool.name)).toContain("get_user_profile");

    const result = await client.callTool({ name: "get_user_profile", arguments: {} });
    expect(result.isError).not.toBe(true);
    const profile = result.structuredContent as { id: string; tenantId: string };
    expect(profile).toMatchObject({ id: "stdio-user", tenantId: "stdio-tenant" });
    const users = await User.find({}).lean();
    expect(users, `database=${User.db.name}; stderr=${stderr}`).toHaveLength(1);
    expect(users[0]).toMatchObject({ tenantId: "stdio-tenant", externalId: "stdio-user" });

    const created = await client.callTool({
      name: "create_invoice",
      arguments: {
        customerName: "Stdio Demo",
        description: "Interoperability check",
        lineItems: [{ description: "Consulting", quantity: 2, unitPrice: "125.50" }],
      },
    });
    expect(created.isError).not.toBe(true);
    const invoice = created.structuredContent as { id: string; totalAmount: string };
    expect(invoice.totalAmount).toBe("251.00");
    expect(await Invoice.countDocuments({ tenantId: "stdio-tenant", userId: "stdio-user" })).toBe(
      1,
    );
    expect(stderr).not.toContain(token);
  });
});
