import "dotenv/config";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const endpoint = process.env.MCP_SERVER_URL ?? "http://localhost:8080/mcp";
const token = process.env.DEMO_AUTH_TOKEN;
const createReport = process.argv.includes("--create-report");
const timeoutMs = Number(process.env.MCP_CLIENT_TIMEOUT_MS ?? "15000");

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Unknown error";
  return message.replaceAll(token ?? "\0", "[redacted]");
}

async function main(): Promise<void> {
  if (!token) throw new Error("DEMO_AUTH_TOKEN is required. Set it in the environment.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) {
    throw new Error("MCP_CLIENT_TIMEOUT_MS must be between 1000 and 120000.");
  }

  const url = new URL(endpoint);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("MCP_SERVER_URL must use http or https.");
  }

  const fetchWithTimeout: typeof fetch = (input, init) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
    return fetch(input, { ...init, signal });
  };
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: fetchWithTimeout,
  });
  const client = new Client({ name: "bai-working-demo-client", version: "1.0.0" });

  try {
    await client.connect(transport);
    console.log(`Connected and initialized: ${url.origin}${url.pathname}`);

    const { tools } = await client.listTools();
    console.log("Available tools:");
    for (const tool of tools) console.log(`- ${tool.name}: ${tool.description ?? ""}`);

    for (const [name, args] of [
      ["get_user_profile", {}],
      ["get_dashboard_stats", {}],
      ["list_reports", { limit: 10 }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) throw new Error(`${name} failed: ${resultText(result)}`);
      console.log(
        `${name} result: ${JSON.stringify(result.structuredContent ?? result.content, null, 2)}`,
      );
    }

    if (createReport) {
      const result = await client.callTool({
        name: "create_report",
        arguments: {
          title: `Demo report ${new Date().toISOString()}`,
          summary: "Created by the authorized MCP demo client.",
          category: "other",
          priority: "low",
        },
      });
      if (result.isError) throw new Error(`create_report failed: ${resultText(result)}`);
      console.log(
        `create_report result: ${JSON.stringify(result.structuredContent ?? result.content, null, 2)}`,
      );
    }
  } catch (error) {
    console.error(`MCP demo client failed: ${safeError(error)}`);
    process.exitCode = 1;
  } finally {
    await client.close().catch(() => undefined);
  }
}

function resultText(value: unknown): string {
  if (!value || typeof value !== "object" || !("content" in value)) {
    return "Tool returned an error.";
  }
  const content = value.content;
  if (!Array.isArray(content)) return "Tool returned an error.";
  return content
    .map((item) => (item && typeof item === "object" && "text" in item ? String(item.text) : ""))
    .join(" ");
}

main().catch((error: unknown) => {
  console.error(`MCP demo client could not start: ${safeError(error)}`);
  process.exitCode = 1;
});
