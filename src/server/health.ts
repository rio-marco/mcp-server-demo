import { Router } from "express";

import { SERVICE_NAME, SERVICE_VERSION } from "../config/constants.js";
import { getDatabaseStatus, type DatabaseStatus } from "../database/connection.js";

export interface HealthRouterOptions {
  getDbStatus?: () => DatabaseStatus;
}

/**
 * Liveness (/healthz) and readiness (/readyz) endpoints. Readiness reflects
 * the MongoDB connection state and returns 503 when not ready.
 */
export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const router = Router();
  const dbStatus = options.getDbStatus ?? getDatabaseStatus;

  router.get("/healthz", (_req, res) => {
    res.status(200).json({
      status: "ok",
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  router.get("/readyz", (_req, res) => {
    const status = dbStatus();
    if (!status.connected) {
      res.status(503).json({
        status: "not_ready",
        service: SERVICE_NAME,
        checks: { database: status.state },
      });
      return;
    }
    res.status(200).json({
      status: "ready",
      service: SERVICE_NAME,
      checks: { database: "up" },
    });
  });

  return router;
}
