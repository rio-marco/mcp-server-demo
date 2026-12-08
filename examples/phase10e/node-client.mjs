import { Console } from "node:console";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { resolve } from "node:path";
import { URL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const root = resolve(import.meta.dirname, "../..");
const outputConsole = new Console(process.stdout, process.stderr);
const runtimePath = process.env.PHASE10E_RUNTIME_FILE ?? "/tmp/bai-mcp-phase10e-runtime.json";
const runtime = JSON.parse(await readFile(runtimePath, "utf8"));
const args = new Set(process.argv.slice(2));
const getOption = (name, fallback) =>
  process.argv.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const kind = getOption("--principal", "alice");
const token = process.env.MCP_ACCESS_TOKEN ?? runtime.tokens[kind];
if (!token) throw new Error("Set MCP_ACCESS_TOKEN or use --principal=alice|bob|tenantB.");

const transportKind = getOption("--transport", "http");
let transport;
if (transportKind === "http") {
  const endpoint = process.env.MCP_SERVER_URL ?? runtime.endpoint;
  transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
} else if (transportKind === "stdio") {
  const stdioEnv = {
    ...runtime.stdioEnv,
    MCP_STDIO_ACCESS_TOKEN: token,
  };
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(root, "dist/stdio.js")],
    cwd: root,
    env: stdioEnv,
    stderr: "inherit",
  });
} else {
  throw new Error("--transport must be http or stdio.");
}

const client = new Client({ name: "bai-phase10e-node-client", version: "1.0.0" });
const output = { serverInfo: null, tools: [], profile: null, invoices: null, created: null };

try {
  await client.connect(transport);
  output.serverInfo = client.getServerVersion();
  const discovery = await client.listTools();
  output.tools = discovery.tools.map((tool) => tool.name);

  const call = async (name, arguments_) => {
    const result = await client.callTool({ name, arguments: arguments_ });
    if (result.isError) throw new Error(`${name} returned an MCP tool error.`);
    return result.structuredContent ?? result.content;
  };
  output.profile = await call("get_user_profile", {});
  if (args.has("--list-invoices") || args.has("--create-invoice")) {
    output.invoices = await call("list_invoices", { limit: 10 });
  }
  if (args.has("--create-invoice")) {
    output.created = await call("create_invoice", {
      customerName: "Phase 10E Interop Customer",
      customerEmail: "phase10e@example.invalid",
      description: "Controlled MCP client interoperability draft",
      lineItems: [{ description: "Interop service", quantity: 2, unitPrice: "12.34" }],
      currency: "INR",
      taxRate: "18",
    });
    const invoiceId = output.created.id;
    output.retrieved = await call("get_invoice", { invoiceId });
  }
  const invoiceOption = process.argv.find((arg) => arg.startsWith("--get-invoice="));
  if (invoiceOption) {
    output.retrieved = await call("get_invoice", { invoiceId: invoiceOption.split("=")[1] });
  }
  outputConsole.log(JSON.stringify(output));
} catch (error) {
  const message = error instanceof Error ? error.message : "Unknown client error";
  outputConsole.error(message.replaceAll(token, "[redacted]"));
  process.exitCode = 1;
} finally {
  await client.close().catch(() => undefined);
}
