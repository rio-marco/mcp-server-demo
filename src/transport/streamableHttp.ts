import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import express, {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";

import { authenticate } from "../auth/middleware.js";
import type { TokenVerifier } from "../auth/tokenVerifier.js";
import type { Config } from "../config/index.js";
import { getLogger } from "../logging/index.js";
import {
  mcpAuthFailureRateLimiter,
  mcpIpRateLimiter,
  mcpOperationRateLimiter,
  mcpRateLimiter,
  originGuard,
} from "../middleware/security.js";
import { McpSessionManager, type AuthenticatedRequest } from "../server/sessionManager.js";
import type { Principal } from "../types/principal.js";
import { AppError } from "../utils/errors.js";

export interface McpRouterHandle {
  router: Router;
  sessions: McpSessionManager;
}

function handleRouteError(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    getLogger().error(
      {
        event: "mcp_error_after_headers",
        errorType: error instanceof Error ? error.name : typeof error,
      },
      "Error after MCP response started",
    );
    if (!res.writableEnded) res.end();
    return;
  }
  next(error);
}

/**
 * Mounts the MCP Streamable HTTP endpoint at `/mcp`.
 *
 * - POST without a session id must be an `initialize` request (creates a session).
 * - POST with a session id is routed to that session's transport.
 * - GET opens the server->client SSE stream for a session.
 * - DELETE terminates the session.
 *
 * Authentication and per-user rate limiting run before any MCP handling.
 */
export function createMcpRouter(config: Config, verifier: TokenVerifier): McpRouterHandle {
  const sessions = new McpSessionManager(config);
  sessions.start();

  const router = Router();
  router.use(originGuard(config), mcpIpRateLimiter(config), mcpAuthFailureRateLimiter(config));
  const auth = authenticate(config, verifier);
  const limiter = mcpRateLimiter(config);
  const operationLimiter = mcpOperationRateLimiter(config);
  const requireJsonContentType: RequestHandler = (req, _res, next) => {
    if (!req.is(["application/json", "application/*+json"])) {
      next(new AppError("VALIDATION_ERROR", { message: "MCP POST requests must use JSON." }));
      return;
    }
    next();
  };
  const jsonParser = express.json({
    limit: config.security.mcpBodyLimit,
    type: ["application/json", "application/*+json"],
  });

  const requirePrincipal = (req: Request): Principal => {
    if (!req.principal) throw new AppError("UNAUTHORIZED");
    return req.principal;
  };

  const requireSessionId = (req: Request): string => {
    const sessionId = req.header("mcp-session-id");
    if (!sessionId || sessionId.length > 256) {
      throw new AppError("VALIDATION_ERROR", {
        message: "The Mcp-Session-Id header is required.",
      });
    }
    return sessionId;
  };

  router.post(
    "/",
    auth,
    limiter,
    requireJsonContentType,
    jsonParser,
    operationLimiter,
    async (req, res, next) => {
      try {
        const principal = requirePrincipal(req);
        // The 2025-06-18+ protocol removed JSON-RPC batching; reject it explicitly
        // instead of depending on transport behaviour.
        if (Array.isArray(req.body)) {
          throw new AppError("VALIDATION_ERROR", {
            message: "JSON-RPC batches are not supported. Send a single request.",
          });
        }
        const sessionId = req.header("mcp-session-id");
        if (!sessionId) {
          if (!isInitializeRequest(req.body)) {
            throw new AppError("VALIDATION_ERROR", {
              message: "A new MCP session must begin with an initialize request.",
            });
          }
          await sessions.create(principal, req as AuthenticatedRequest, res, req.body);
          return;
        }
        await sessions.handle(sessionId, principal, req as AuthenticatedRequest, res, req.body);
      } catch (error) {
        handleRouteError(error, req, res, next);
      }
    },
  );

  router.head("/", (_req, res) => {
    res.setHeader("Allow", "GET, POST, DELETE, OPTIONS");
    res.status(405).end();
  });

  router.get("/", auth, limiter, async (req, res, next) => {
    try {
      const principal = requirePrincipal(req);
      const sessionId = requireSessionId(req);
      await sessions.handle(sessionId, principal, req as AuthenticatedRequest, res, undefined);
    } catch (error) {
      handleRouteError(error, req, res, next);
    }
  });

  router.delete("/", auth, limiter, async (req, res, next) => {
    try {
      const principal = requirePrincipal(req);
      const sessionId = requireSessionId(req);
      await sessions.terminate(sessionId, principal, req as AuthenticatedRequest, res);
    } catch (error) {
      handleRouteError(error, req, res, next);
    }
  });

  router.all("/", (_req, res) => {
    res.setHeader("Allow", "GET, POST, DELETE, OPTIONS");
    res.status(405).json({
      error: { code: "METHOD_NOT_ALLOWED", message: "This MCP HTTP method is not supported." },
    });
  });

  return { router, sessions };
}
