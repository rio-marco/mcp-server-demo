import type { Server } from "node:http";

import { getLogger } from "../logging/index.js";

export interface CleanupTask {
  name: string;
  run: () => Promise<void> | void;
}

export interface GracefulShutdownOptions {
  server: Server;
  cleanup?: CleanupTask[];
  timeoutMs?: number;
}

/**
 * Stops accepting new connections, runs cleanup tasks (e.g. closing MCP
 * sessions and the database), and waits for open connections to drain. If
 * draining exceeds the timeout, remaining sockets are forcibly closed.
 */
export async function gracefulShutdown(options: GracefulShutdownOptions): Promise<void> {
  const logger = getLogger();
  const timeoutMs = options.timeoutMs ?? 15_000;
  const startedAt = Date.now();
  logger.info({ event: "shutdown_started" }, "Graceful shutdown initiated");

  const closed = new Promise<void>((resolve) => {
    options.server.close(() => resolve());
  });
  options.server.closeIdleConnections?.();

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
    timer.unref?.();
  });

  const outcome = await Promise.race([closed.then(() => "closed" as const), timeout]);
  if (timer) clearTimeout(timer);

  if (outcome === "timeout") {
    logger.warn(
      { event: "shutdown_force_close" },
      "Shutdown timed out; forcing remaining connections closed",
    );
    options.server.closeAllConnections?.();
    await closed;
  }

  // Drain requests and SSE connections before closing sessions or MongoDB so
  // in-flight tool execution is not cut off immediately on signal receipt.
  for (const task of options.cleanup ?? []) {
    try {
      await task.run();
      logger.info({ event: "shutdown_task_done", task: task.name }, "Shutdown task complete");
    } catch (error) {
      logger.error(
        {
          event: "shutdown_task_failed",
          task: task.name,
          errorType: error instanceof Error ? error.name : typeof error,
        },
        "Shutdown task failed",
      );
    }
  }

  logger.info(
    { event: "shutdown_complete", durationMs: Date.now() - startedAt },
    "Graceful shutdown complete",
  );
}

export interface RegisterShutdownOptions extends GracefulShutdownOptions {
  /** Exit the process after shutdown. Defaults to true for the real server. */
  exit?: boolean;
}

export function registerShutdownHandlers(options: RegisterShutdownOptions): void {
  const logger = getLogger();
  let shuttingDown = false;

  const handle = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ event: "signal_received", signal }, "Termination signal received");

    const tls = options.server;
    void gracefulShutdown({ server: tls, cleanup: options.cleanup, timeoutMs: options.timeoutMs })
      .catch((error) => {
        logger.error(
          {
            event: "shutdown_failed",
            errorType: error instanceof Error ? error.name : typeof error,
          },
          "Graceful shutdown failed",
        );
        if (options.exit !== false) process.exitCode = 1;
      })
      .finally(() => {
        if (options.exit !== false && process.exitCode === undefined) process.exitCode = 0;
      });
  };

  process.on("SIGTERM", () => handle("SIGTERM"));
  process.on("SIGINT", () => handle("SIGINT"));
}
