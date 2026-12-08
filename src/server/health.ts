import { Router } from "express";

import { SERVICE_NAME, SERVICE_VERSION } from "../config/constants.js";
import { getDatabaseStatus, type DatabaseStatus } from "../database/connection.js";

export interface HealthRouterOptions {
  getDbStatus?: () => DatabaseStatus;
  isAuthConfigured?: () => boolean;
}

/**
 * Liveness (/healthz) and readiness (/readyz) endpoints. Readiness reflects
 * the MongoDB connection state and returns 503 when not ready.
 */
export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const router = Router();
  const dbStatus = options.getDbStatus ?? getDatabaseStatus;
  const authConfigured = options.isAuthConfigured ?? (() => true);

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
    const authentication = authConfigured();
    if (!status.connected || !authentication) {
      res.status(503).json({
        status: "not_ready",
        service: SERVICE_NAME,
        checks: {
          database: status.connected ? "up" : status.state,
          authentication: authentication ? "configured" : "not_configured",
        },
      });
      return;
    }
    res.status(200).json({
      status: "ready",
      service: SERVICE_NAME,
      checks: { database: "up", authentication: "configured" },
    });
  });

  return router;
}
