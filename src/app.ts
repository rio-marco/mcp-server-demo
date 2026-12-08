import express, { type Express } from "express";

import { createOAuthMetadataRouter } from "./auth/resourceMetadata.js";
import { createTokenVerifier } from "./auth/tokenVerifier.js";
import { getConfig, type Config } from "./config/index.js";
import type { DatabaseStatus } from "./database/connection.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { httpLogger } from "./middleware/httpLogger.js";
import { requestContext } from "./middleware/requestContext.js";
import {
  corsMiddleware,
  globalRateLimiter,
  hostGuard,
  mcpHttpsGuard,
  securityHeaders,
  trustedProxyAddress,
} from "./middleware/security.js";
import { metricsHandler, metricsMiddleware } from "./observability/metrics.js";
import { createHealthRouter } from "./server/health.js";
import { createMcpRouter } from "./transport/streamableHttp.js";

export interface CreateAppOptions {
  config?: Config;
  getDbStatus?: () => DatabaseStatus;
}

/**
 * Builds the Express application without binding a port, so it can be used
 * directly in integration tests. The MCP session manager is exposed via
 * `app.locals.mcpSessionManager` for graceful shutdown and tests.
 */
export function createApp(options: CreateAppOptions = {}): Express {
  const config = options.config ?? getConfig();
  const app = express();

  app.disable("x-powered-by");
  if (config.security.trustedProxyCidrs.length > 0) {
    app.set("trust proxy", trustedProxyAddress(config));
  }

  app.use(requestContext());
  app.use(hostGuard(config));
  app.use(mcpHttpsGuard(config));
  app.use(metricsMiddleware());
  app.use(httpLogger());
  app.use(securityHeaders(config));
  app.use(globalRateLimiter(config));
  app.use(corsMiddleware(config));

  app.use(
    createHealthRouter({
      ...(options.getDbStatus ? { getDbStatus: options.getDbStatus } : {}),
      isAuthConfigured: () =>
        config.auth.mode === "dev"
          ? !config.isProduction
          : Boolean(
              config.auth.issuer &&
              config.auth.audience &&
              config.auth.algorithms.length > 0 &&
              (config.auth.jwksUri || config.auth.publicKeyPem),
            ),
    }),
  );
  app.use(createOAuthMetadataRouter(config));
  if (config.metrics.enabled) {
    app.get("/metrics", metricsHandler(config));
  }

  const verifier = createTokenVerifier(config);
  const mcp = createMcpRouter(config, verifier);
  app.use("/mcp", mcp.router);
  app.locals.mcpSessionManager = mcp.sessions;

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
