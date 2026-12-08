import { AsyncLocalStorage } from "node:async_hooks";

import pino, { type Logger } from "pino";

import type { Config } from "../config/index.js";

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-api-key']",
  "res.headers['set-cookie']",
  "authorization",
  "cookie",
  "token",
  "accessToken",
  "access_token",
  "refreshToken",
  "refresh_token",
  "idToken",
  "password",
  "passwordHash",
  "secret",
  "clientSecret",
  "apiKey",
  "api_key",
  "privateKey",
  "*.authorization",
  "*.cookie",
  "*.token",
  "*.accessToken",
  "*.access_token",
  "*.refreshToken",
  "*.refresh_token",
  "*.password",
  "*.passwordHash",
  "*.secret",
  "*.clientSecret",
  "*.apiKey",
  "*.privateKey",
];

export function createLogger(config: Config, options: { stdio?: boolean } = {}): Logger {
  const baseOptions = {
    level: config.logLevel,
    base: { service: "bai-mcp-server", env: config.nodeEnv },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  };

  // MCP stdio reserves stdout exclusively for protocol frames.
  if (options.stdio) return pino(baseOptions, pino.destination(2));

  const prettyTransport =
    config.nodeEnv === "development"
      ? {
          transport: {
            target: "pino-pretty",
            options: { colorize: true, translateTime: "SYS:standard", ignore: "pid,hostname" },
          },
        }
      : {};

  return pino({
    ...baseOptions,
    ...prettyTransport,
  });
}

let rootLogger: Logger | null = null;

export function setRootLogger(logger: Logger): void {
  rootLogger = logger;
}

export function getRootLogger(): Logger {
  rootLogger ??= pino({ level: "silent" });
  return rootLogger;
}

export interface RequestContext {
  requestId: string;
  logger: Logger;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, callback: () => T): T {
  return storage.run(context, callback);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Logger bound to the current request context, or the root logger. */
export function getLogger(): Logger {
  return storage.getStore()?.logger ?? getRootLogger();
}
