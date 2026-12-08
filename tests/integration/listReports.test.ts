import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { mintDevToken, type DevTokenOptions } from "../../src/auth/devToken.js";
import type { Config } from "../../src/config/index.js";
import { setConfig } from "../../src/config/index.js";
import { clearDatabase, startTestDatabase, stopTestDatabase } from "../helpers/db.js";
import { makeTestConfig } from "../helpers/env.js";
import {
  connectMcpClient,
  startTestServer,
  structured,
  type McpTestClient,
  type TestServer,
} from "../helpers/mcp.js";

interface ListPage {
  items: Array<{ id: string; title: string; category: string }>;
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

function page(result: unknown): ListPage {
  return structured(result) as unknown as ListPage;
}

function encodeCursor(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

describe("list_reports pagination", () => {
  let config: Config;
  let testServer: TestServer;
  let clients: McpTestClient[] = [];

  const claims = (overrides: Partial<DevTokenOptions> = {}): DevTokenOptions => ({
    userId: "alice",
    tenantId: "acme",
    roles: ["analyst"],
    scopes: ["mcp:read", "mcp:write"],
    ...overrides,
  });

  async function connect(overrides: Partial<DevTokenOptions> = {}): Promise<McpTestClient> {
    const token = await mintDevToken(config, claims(overrides));
    const connected = await connectMcpClient(testServer.url, token);
    clients.push(connected);
    return connected;
  }

  async function createReport(
    client: McpTestClient["client"],
    title: string,
    category: "finance" | "growth" | "operations" | "compliance" | "other" = "other",
  ): Promise<void> {
    const result = await client.callTool({
      name: "create_report",
      arguments: { title, summary: `summary for ${title}`, category },
    });
    expect(result.isError).not.toBe(true);
  }

  beforeAll(async () => {
    await startTestDatabase();
    config = makeTestConfig();
    setConfig(config);
    testServer = await startTestServer(config);
  });

  afterAll(async () => {
    await testServer.close();
    await stopTestDatabase();
  });

  beforeEach(async () => {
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

  it("walks newest-first pages with an opaque cursor without duplicates", async () => {
    const { client } = await connect();
    for (const title of ["r1", "r2", "r3", "r4", "r5"]) await createReport(client, title);

    const first = await client.callTool({ name: "list_reports", arguments: { limit: 2 } });
    const p1 = page(first);
    expect(p1.items).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.limit).toBe(2);
    expect(p1.nextCursor).toEqual(expect.any(String));

    const second = await client.callTool({
      name: "list_reports",
      arguments: { limit: 2, cursor: p1.nextCursor },
    });
    const p2 = page(second);
    expect(p2.items).toHaveLength(2);
    expect(p2.hasMore).toBe(true);
    expect(p2.nextCursor).toEqual(expect.any(String));

    const third = await client.callTool({
      name: "list_reports",
      arguments: { limit: 2, cursor: p2.nextCursor },
    });
    const p3 = page(third);
    expect(p3.items).toHaveLength(1);
    expect(p3.hasMore).toBe(false);
    expect(p3.nextCursor).toBeNull();

    const titles = [...p1.items, ...p2.items, ...p3.items].map((item) => item.title);
    expect(titles).toEqual(["r5", "r4", "r3", "r2", "r1"]);
    expect(new Set(titles).size).toBe(5);
  });

  it("supports offset pagination and rejects excessive or conflicting paging input", async () => {
    const { client } = await connect();
    for (const title of ["a", "b", "c"]) await createReport(client, title);

    const first = page(
      await client.callTool({ name: "list_reports", arguments: { limit: 2, offset: 0 } }),
    );
    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = page(
      await client.callTool({ name: "list_reports", arguments: { limit: 2, offset: 2 } }),
    );
    expect(second.items).toHaveLength(1);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();

    const invalidCalls = [
      { limit: 0 },
      { limit: 101 },
      { offset: -1 },
      { offset: 10001 },
      { cursor: "abc", offset: 0 },
    ];
    for (const args of invalidCalls) {
      const result = await client.callTool({ name: "list_reports", arguments: args });
      expect(result.isError).toBe(true);
    }
  });

  it("rejects malformed or tampered cursors", async () => {
    const { client } = await connect();
    await createReport(client, "only");

    const malformed = [
      "not-a-cursor",
      "%%%not-base64%%%",
      encodeCursor({ v: 1, createdAt: "not-a-date", id: "0123456789abcdef01234567" }),
      encodeCursor({ v: 1, createdAt: new Date().toISOString(), id: "not-an-object-id" }),
      encodeCursor({ v: 2, createdAt: new Date().toISOString(), id: "0123456789abcdef01234567" }),
      encodeCursor({ createdAt: new Date().toISOString(), id: "0123456789abcdef01234567" }),
    ];

    for (const cursor of malformed) {
      const result = await client.callTool({ name: "list_reports", arguments: { cursor } });
      expect(result.isError).toBe(true);
    }
  });

  it("filters by category within the caller's own reports", async () => {
    const { client } = await connect();
    await createReport(client, "finance one", "finance");
    await createReport(client, "growth one", "growth");
    await createReport(client, "finance two", "finance");

    const result = page(
      await client.callTool({ name: "list_reports", arguments: { category: "finance" } }),
    );
    expect(result.items.map((item) => item.title).sort()).toEqual(["finance one", "finance two"]);
  });

  it("isolates reports across users and tenants, even when cursors are reused", async () => {
    const alice = await connect({ userId: "alice", tenantId: "acme" });
    const bob = await connect({ userId: "bob", tenantId: "acme" });
    const otherTenant = await connect({ userId: "alice", tenantId: "other" });

    for (const title of ["alice-1", "alice-2", "alice-3"]) await createReport(alice.client, title);
    await createReport(bob.client, "bob-1");
    await createReport(otherTenant.client, "other-1");

    const alicePage = page(
      await alice.client.callTool({ name: "list_reports", arguments: { limit: 1 } }),
    );
    expect(alicePage.items[0]?.title).toBe("alice-3");

    const bobWithAliceCursor = page(
      await bob.client.callTool({
        name: "list_reports",
        arguments: { limit: 10, cursor: alicePage.nextCursor },
      }),
    );
    expect(bobWithAliceCursor.items.every((item) => item.title.startsWith("bob-"))).toBe(true);
    expect(bobWithAliceCursor.items.map((item) => item.title)).not.toContain("alice-1");

    const bobAll = page(
      await bob.client.callTool({ name: "list_reports", arguments: { limit: 10 } }),
    );
    expect(bobAll.items.map((item) => item.title)).toEqual(["bob-1"]);

    const otherAll = page(
      await otherTenant.client.callTool({ name: "list_reports", arguments: { limit: 10 } }),
    );
    expect(otherAll.items.map((item) => item.title)).toEqual(["other-1"]);
  });

  it("denies listing without report:read permission", async () => {
    const { client } = await connect({ roles: [], scopes: ["mcp:write"] });
    const result = await client.callTool({ name: "list_reports", arguments: {} });
    expect(result.isError).toBe(true);
  });
});
