import "dotenv/config";

import { createServer } from "node:http";

import { createApp } from "./app.js";
import { loadConfig, setConfig } from "./config/index.js";
import { connectToDatabase, disconnectFromDatabase } from "./database/connection.js";
import { ensureIndexes } from "./database/indexes.js";
import { createLogger, getLogger, setRootLogger } from "./logging/index.js";
import { registerShutdownHandlers } from "./server/shutdown.js";
import type { McpSessionManager } from "./server/sessionManager.js";
import { waitForActiveToolCalls } from "./tools/executor.js";
import { reportStartupFailure, type StartupStage } from "./server/startupFailure.js";

let startupStage: StartupStage = "configuration";
let startupLogger: ReturnType<typeof createLogger> | undefined;

async function main(): Promise<void> {
  const config = loadConfig();
  setConfig(config);

  const logger = createLogger(config);
  startupLogger = logger;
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

  startupStage = "database-connection";
  await connectToDatabase(config);
  startupStage = "database-indexes";
  await ensureIndexes(config);

  startupStage = "http-setup";
  const app = createApp({ config });
  const server = createServer({ maxHeaderSize: config.security.maxHeaderSizeBytes }, app);

  startupStage = "http-listen";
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

  startupStage = "http-setup";
  registerShutdownHandlers({
    server,
    cleanup: [
      {
        name: "active-tool-calls",
        run: async () => {
          if (!(await waitForActiveToolCalls(10_000))) {
            getLogger().warn(
              { event: "active_tool_shutdown_timeout" },
              "Active MCP tool calls exceeded the shutdown drain deadline",
            );
          }
        },
      },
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
  reportStartupFailure(startupStage, error, startupLogger);
  process.exitCode = 1;
});
