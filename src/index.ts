import "dotenv/config";

import { createServer } from "node:http";

import { createApp } from "./app.js";
import { loadConfig, setConfig } from "./config/index.js";
import { connectToDatabase, disconnectFromDatabase } from "./database/connection.js";
import { ensureIndexes } from "./database/indexes.js";
import { createLogger, setRootLogger } from "./logging/index.js";
import { registerShutdownHandlers } from "./server/shutdown.js";
import type { McpSessionManager } from "./server/sessionManager.js";

async function main(): Promise<void> {
  const config = loadConfig();
  setConfig(config);

  const logger = createLogger(config);
  setRootLogger(logger);

  logger.info(
    {
      event: "startup",
      env: config.nodeEnv,
      authMode: config.auth.mode,
      host: config.host,
      port: config.port,
    },
    "Starting BAI MCP server",
  );

  await connectToDatabase(config);
  await ensureIndexes(config);

  const app = createApp({ config });
  const server = createServer(app);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  logger.info(
    {
      event: "listening",
      address:
        typeof address === "string"
          ? address
          : address
            ? `${address.address}:${address.port}`
            : "unknown",
    },
    "MCP server listening",
  );

  registerShutdownHandlers({
    server,
    cleanup: [
      {
        name: "mcp-sessions",
        run: async () => {
          const sessions = app.locals.mcpSessionManager as McpSessionManager | undefined;
          await sessions?.closeAll();
        },
      },
      { name: "database", run: disconnectFromDatabase },
    ],
  });
}

main().catch((error: unknown) => {
  // Startup failures happen before request context exists; write to stderr only.
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Fatal startup error: ${message}\n`);
  process.exitCode = 1;
});
