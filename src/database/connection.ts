import mongoose from "mongoose";

import type { Config } from "../config/index.js";
import { getLogger } from "../logging/index.js";

const READY_STATES: Record<number, string> = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

export interface DatabaseStatus {
  readyState: number;
  state: string;
  connected: boolean;
}

let listenersRegistered = false;

function registerConnectionListeners(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;
  const logger = getLogger();
  mongoose.connection.on("connected", () =>
    logger.info({ event: "db_connected" }, "MongoDB connected"),
  );
  mongoose.connection.on("disconnected", () =>
    logger.warn({ event: "db_disconnected" }, "MongoDB disconnected"),
  );
  mongoose.connection.on("reconnected", () =>
    logger.info({ event: "db_reconnected" }, "MongoDB reconnected"),
  );
  mongoose.connection.on("error", (error) =>
    logger.error({ event: "db_error", errorType: error.name }, "MongoDB error"),
  );
}

export async function connectToDatabase(config: Config): Promise<void> {
  registerConnectionListeners();
  if (mongoose.connection.readyState === 1) return;

  mongoose.set("strictQuery", true);
  await mongoose.connect(config.mongodb.uri, {
    serverSelectionTimeoutMS: config.mongodb.serverSelectionTimeoutMs,
    maxPoolSize: config.mongodb.maxPoolSize,
    autoIndex: !config.isProduction,
    ...(config.mongodb.dbName ? { dbName: config.mongodb.dbName } : {}),
  });
  getLogger().info(
    { event: "db_connected", dbName: mongoose.connection.name },
    "MongoDB connection established",
  );
}

export async function disconnectFromDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
}

export function getDatabaseStatus(): DatabaseStatus {
  const readyState = mongoose.connection.readyState;
  return {
    readyState,
    state: READY_STATES[readyState] ?? "unknown",
    connected: readyState === 1,
  };
}
