import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { mintDevToken, type DevTokenOptions } from "../../src/auth/devToken.js";
import type { Config } from "../../src/config/index.js";
import { setConfig } from "../../src/config/index.js";
import { AuditLog } from "../../src/models/auditLog.js";
import { Invoice } from "../../src/models/invoice.js";
import { User } from "../../src/models/user.js";
import { clearDatabase, startTestDatabase, stopTestDatabase } from "../helpers/db.js";
import { makeTestConfig } from "../helpers/env.js";
import {
  connectMcpClient,
  startTestServer,
  structured,
  type McpTestClient,
  type TestServer,
} from "../helpers/mcp.js";

describe("invoice MCP tools", () => {
  let config: Config;
  let server: TestServer;
  const clients: McpTestClient[] = [];

  const connect = async (overrides: Partial<DevTokenOptions> = {}) => {
    const token = await mintDevToken(config, {
      userId: "alice",
      tenantId: "acme",
      roles: ["analyst"],
      scopes: ["mcp:read", "mcp:write"],
      ...overrides,
    });
    const connected = await connectMcpClient(server.url, token);
    clients.push(connected);
    return connected.client;
  };

  const create = (client: McpTestClient["client"], args: Record<string, unknown> = {}) =>
    client.callTool({
      name: "create_invoice",
      arguments: {
        customerName: "ABC Company",
        description: "Website Development",
        lineItems: [{ description: "Website Development", quantity: 1, unitPrice: "25000.00" }],
        ...args,
      },
    });

  beforeAll(async () => {
    await startTestDatabase();
    config = makeTestConfig();
    setConfig(config);
    server = await startTestServer(config);
  });
  afterAll(async () => {
    await server.close();
    await stopTestDatabase();
  });
  beforeEach(async () => {
    await clearDatabase();
  });
  afterEach(async () => {
    for (const connected of clients.splice(0))
      await connected.client.close().catch(() => undefined);
  });

  it("creates, persists, retrieves, filters, paginates, and audits a calculated invoice", async () => {
    const client = await connect();
    const created = await create(client, {
      customerEmail: "billing@abc.example",
      lineItems: [
        { description: "Development", quantity: 2, unitPrice: "12500.25" },
        { description: "Hosting", quantity: 1, unitPrice: "999.50" },
      ],
      taxRate: "18",
    });
    expect(created.isError).not.toBe(true);
    const result = structured(created);
    expect(result).toMatchObject({
      customerName: "ABC Company",
      subtotal: "26000.00",
      taxAmount: "4680.00",
      totalAmount: "30680.00",
      currency: "INR",
      status: "DRAFT",
    });
    expect(result.invoiceNumber).toMatch(/^INV-\d{8}-[A-F0-9]{12}$/);
    const persisted = await Invoice.findById(result.id).lean();
    expect(persisted?.tenantId).toBe("acme");
    expect(persisted?.userId).toBe("alice");
    expect(persisted?.totalAmountPaise).toBe(3_068_000);
    expect(await AuditLog.countDocuments({ tool: "create_invoice", outcome: "success" })).toBe(1);

    const fetched = await client.callTool({
      name: "get_invoice",
      arguments: { invoiceId: result.id },
    });
    expect(structured(fetched).invoiceNumber).toBe(result.invoiceNumber);
    const second = await create(client, { customerName: "Other" });
    expect(second.isError).not.toBe(true);
    const firstPage = structured(
      await client.callTool({ name: "list_invoices", arguments: { limit: 1 } }),
    );
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.hasMore).toBe(true);
    const next = structured(
      await client.callTool({
        name: "list_invoices",
        arguments: { limit: 1, cursor: firstPage.nextCursor },
      }),
    );
    expect(next.items).toHaveLength(1);
    expect(next.hasMore).toBe(false);
    const filtered = structured(
      await client.callTool({ name: "list_invoices", arguments: { status: "DRAFT" } }),
    );
    expect(filtered.items).toHaveLength(2);
  });

  it("isolates reads by tenant and user without revealing other invoices", async () => {
    const alice = await connect();
    const foreign = structured(await create(alice));
    const bob = await connect({ userId: "bob" });
    const otherTenant = await connect({ tenantId: "other" });
    for (const client of [bob, otherTenant]) {
      const fetched = await client.callTool({
        name: "get_invoice",
        arguments: { invoiceId: foreign.id },
      });
      expect(fetched.isError).toBe(true);
      expect(
        (await client.callTool({ name: "list_invoices", arguments: {} })).structuredContent,
      ).toMatchObject({ items: [] });
    }
  });

  it("rejects get_invoice for a suspended account", async () => {
    const client = await connect();
    const created = structured(await create(client));
    await User.updateOne(
      { tenantId: "acme", externalId: "alice" },
      { $set: { status: "suspended" } },
    );

    const fetched = await client.callTool({
      name: "get_invoice",
      arguments: { invoiceId: created.id },
    });
    expect(fetched.isError).toBe(true);
    expect(fetched.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining("suspended") }),
      ]),
    );
  });

  it("rejects list_invoices for a suspended account", async () => {
    const client = await connect();
    await create(client);
    await User.updateOne(
      { tenantId: "acme", externalId: "alice" },
      { $set: { status: "suspended" } },
    );

    const listed = await client.callTool({ name: "list_invoices", arguments: {} });
    expect(listed.isError).toBe(true);
    expect(listed.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining("suspended") }),
      ]),
    );
  });

  it("enforces invoice permissions and rejects invalid invoice data", async () => {
    const noWrite = await connect({ roles: [], scopes: ["mcp:read"] });
    expect((await create(noWrite)).isError).toBe(true);
    const writerOnly = await connect({ roles: [], scopes: ["invoice:write"] });
    const made = structured(await create(writerOnly));
    expect(
      (await writerOnly.callTool({ name: "get_invoice", arguments: { invoiceId: made.id } }))
        .isError,
    ).toBe(true);
    expect((await writerOnly.callTool({ name: "list_invoices", arguments: {} })).isError).toBe(
      true,
    );

    const client = await connect();
    const invalid = [
      { customerName: "   " },
      { lineItems: [{ description: "x", quantity: 0, unitPrice: "1.00" }] },
      { lineItems: [{ description: "x", quantity: 1, unitPrice: "-0.01" }] },
      { taxRate: "100.01" },
      { lineItems: [{ description: "x", quantity: 1, unitPrice: "1.001" }] },
    ];
    for (const args of invalid) expect((await create(client, args)).isError).toBe(true);
    expect(await Invoice.countDocuments()).toBe(1); // only writerOnly's valid invoice
  });

  it("generates unique invoice numbers under concurrent requests", async () => {
    const client = await connect();
    const results = await Promise.all(Array.from({ length: 12 }, () => create(client)));
    expect(results.every((result) => !result.isError)).toBe(true);
    const numbers = await Invoice.find().distinct("invoiceNumber");
    expect(numbers).toHaveLength(12);
    expect(await Invoice.collection.indexExists("unique_tenant_invoice_number")).toBe(true);
  });
});
