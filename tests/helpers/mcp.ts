import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { createApp } from "../../src/app.js";
import type { Config } from "../../src/config/index.js";
import type { DatabaseStatus } from "../../src/database/connection.js";
import type { McpSessionManager } from "../../src/server/sessionManager.js";

const connected: DatabaseStatus = { readyState: 1, state: "connected", connected: true };

export interface TestServer {
  server: Server;
  url: URL;
  sessions: McpSessionManager;
  close: () => Promise<void>;
}

export async function startTestServer(config: Config): Promise<TestServer> {
  const app = createApp({ config, getDbStatus: () => connected });
  const server = createServer({ maxHeaderSize: config.security.maxHeaderSizeBytes }, app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  const sessions = app.locals.mcpSessionManager as McpSessionManager;

  return {
    server,
    url: new URL(`http://127.0.0.1:${port}/mcp`),
    sessions,
    close: async () => {
      await sessions.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export interface McpTestClient {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

export async function connectMcpClient(url: URL, token?: string): Promise<McpTestClient> {
  const transport = new StreamableHTTPClientTransport(url, {
    ...(token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {}),
  });
  const client = new Client({ name: "bai-test-client", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport };
}

export function structured(result: unknown): Record<string, unknown> {
  const value = result as { structuredContent?: unknown } | null | undefined;
  return (value?.structuredContent ?? {}) as Record<string, unknown>;
}

export function resultText(result: unknown): string {
  const content = (result as { content?: unknown } | null | undefined)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => (item && typeof item === "object" && "text" in item ? String(item.text) : ""))
    .join(" ");
}
