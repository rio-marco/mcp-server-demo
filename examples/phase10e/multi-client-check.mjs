import assert from "node:assert/strict";
import { Console } from "node:console";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { URL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const runtimePath = process.env.PHASE10E_RUNTIME_FILE ?? "/tmp/bai-mcp-phase10e-runtime.json";
const runtime = JSON.parse(await readFile(runtimePath, "utf8"));
const outputConsole = new Console(process.stdout, process.stderr);

function createClient(principal) {
  const transport = new StreamableHTTPClientTransport(new URL(runtime.endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${runtime.tokens[principal]}` } },
  });
  return { client: new Client({ name: `phase10e-${principal}`, version: "1.0.0" }), transport };
}

const alice = createClient("alice");
const bob = createClient("bob");
const tenantB = createClient("tenantB");
const clients = [alice, bob, tenantB];

try {
  await Promise.all(clients.map(({ client, transport }) => client.connect(transport)));
  assert.notEqual(alice.transport.sessionId, bob.transport.sessionId);
  assert.notEqual(alice.transport.sessionId, tenantB.transport.sessionId);

  const [aliceInvoices, bobInvoices, tenantInvoices] = await Promise.all(
    clients.map(({ client }) =>
      client.callTool({ name: "list_invoices", arguments: { limit: 10 } }),
    ),
  );
  for (const result of [aliceInvoices, bobInvoices, tenantInvoices]) {
    assert.notEqual(result.isError, true);
  }

  const aliceResult = aliceInvoices.structuredContent;
  const bobResult = bobInvoices.structuredContent;
  const tenantResult = tenantInvoices.structuredContent;
  assert.ok(aliceResult && bobResult && tenantResult);
  assert.ok(aliceResult.items.length > 0);
  assert.equal(bobResult.items.length, 0);
  assert.equal(tenantResult.items.length, 0);

  const aliceSessionId = alice.transport.sessionId;
  const response = await globalThis.fetch(runtime.endpoint, {
    method: "POST",
    headers: {
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${runtime.tokens.bob}`,
      "Content-Type": "application/json",
      "Mcp-Session-Id": aliceSessionId,
      "MCP-Protocol-Version": alice.transport.protocolVersion,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list", params: {} }),
  });
  const errorBody = await response.text();
  assert.equal(response.status, 404);
  assert.equal(errorBody.includes("phase10e-alice"), false);

  outputConsole.log(
    JSON.stringify({
      distinctSessions: true,
      concurrentLists: true,
      bobInvoiceCount: bobResult.items.length,
      tenantBInvoiceCount: tenantResult.items.length,
      crossIdentitySessionStatus: response.status,
      crossIdentityBodyRedacted: true,
    }),
  );
} finally {
  await Promise.all(clients.map(({ client }) => client.close().catch(() => undefined)));
}
