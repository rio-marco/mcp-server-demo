import "dotenv/config";

import { randomUUID } from "node:crypto";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createTokenVerifier } from "./auth/tokenVerifier.js";
import { loadConfig } from "./config/index.js";
import { connectToDatabase, disconnectFromDatabase } from "./database/connection.js";
import { ensureIndexes } from "./database/indexes.js";
import { createLogger, getLogger, setRootLogger } from "./logging/index.js";
import { createMcpServer } from "./server/mcpServer.js";
import { waitForActiveToolCalls } from "./tools/executor.js";

async function main(): Promise<void> {
  let databaseConnected = false;
  let closing = false;
  let stopping = false;
  let closeRuntime: (() => Promise<void>) | undefined;

  try {
    const config = loadConfig();
    setRootLogger(createLogger(config, { stdio: true }));

    const token = process.env.MCP_STDIO_ACCESS_TOKEN;
    if (!token) throw new Error("MCP_STDIO_ACCESS_TOKEN is required.");
    const principal = await createTokenVerifier(config).verify(token);

    await connectToDatabase(config);
    databaseConnected = true;
    await ensureIndexes(config);

    const server = createMcpServer(() => ({ principal, requestId: randomUUID() }));
    const transport = new StdioServerTransport();
    closeRuntime = async () => {
      if (closing) return;
      closing = true;
      await transport.close().catch(() => undefined);
      await server.close().catch(() => undefined);
      if (databaseConnected) await disconnectFromDatabase().catch(() => undefined);
    };

    const stopGracefully = async (): Promise<void> => {
      if (stopping) return;
      stopping = true;
      process.stdin.pause();
      const drained = await waitForActiveToolCalls(10_000);
      if (!drained) {
        getLogger().warn(
          { event: "stdio_shutdown_timeout" },
          "stdio shutdown timed out while waiting for active tool calls",
        );
      }
      await closeRuntime?.();
      process.exitCode = 0;
    };

    transport.onerror = () => {
      getLogger().error({ event: "stdio_transport_error" }, "MCP stdio transport failed");
    };
    transport.onclose = () => {
      void stopGracefully();
    };
    process.stdin.once("end", () => {
      void stopGracefully();
    });
    const shutdown = (): void => {
      void stopGracefully();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    await server.connect(transport);
    getLogger().info({ event: "stdio_ready" }, "MCP stdio server ready");
  } catch {
    process.stderr.write(
      "MCP stdio server failed to start. Check configuration and credentials.\n",
    );
    if (databaseConnected) await disconnectFromDatabase().catch(() => undefined);
    process.exitCode = 1;
  }
}

void main();
