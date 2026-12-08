import cors from "cors";
import type { RequestHandler } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import helmet from "helmet";

import type { Config } from "../config/index.js";
import { AppError } from "../utils/errors.js";

function safeUrl(url: string | undefined): string {
  return (url ?? "").split("?")[0] ?? "";
}

export function securityHeaders(config: Config): RequestHandler {
  return helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    referrerPolicy: { policy: "no-referrer" },
    frameguard: { action: "deny" },
    hsts: config.isProduction
      ? { maxAge: 15_552_000, includeSubDomains: true, preload: false }
      : false,
  });
}

export function corsMiddleware(config: Config): RequestHandler {
  const allowed = new Set(config.security.corsAllowedOrigins);
  allowed.add(new URL(config.publicBaseUrl).origin);

  return cors({
    origin(origin, callback) {
      // Server-to-server MCP clients and CLI tools send no Origin header.
      if (!origin) return callback(null, true);
      return callback(null, allowed.has(origin));
    },
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Authorization",
      "Content-Type",
      "Mcp-Session-Id",
      "MCP-Protocol-Version",
      "Last-Event-ID",
      "x-request-id",
    ],
    exposedHeaders: ["Mcp-Session-Id", "WWW-Authenticate", "x-request-id"],
    credentials: false,
    maxAge: 600,
    optionsSuccessStatus: 204,
  });
}

/**
 * Enforces the MCP transport's Origin requirement (DNS-rebinding defense).
 * Requests without an Origin header (server-to-server MCP clients) are allowed;
 * browser requests must come from an explicitly allowed origin or the server's
 * own public origin. Rejected requests receive 403, matching the spec.
 */
export function originGuard(config: Config): RequestHandler {
  const allowed = new Set(config.security.corsAllowedOrigins);
  allowed.add(new URL(config.publicBaseUrl).origin);

  return (req, _res, next) => {
    if (req.method === "OPTIONS") {
      next();
      return;
    }
    const origin = req.header("origin");
    if (!origin || allowed.has(origin)) {
      next();
      return;
    }
    next(new AppError("FORBIDDEN", { message: "The request Origin is not allowed." }));
  };
}

function rateLimitHandler(config: Config): RequestHandler {
  void config;
  return (req, res) => {
    res.status(429).json({
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests. Please slow down.",
        requestId: req.id,
      },
    });
  };
}

export function globalRateLimiter(config: Config): RequestHandler {
  return rateLimit({
    windowMs: config.security.rateLimitWindowMs,
    limit: config.security.rateLimitMax,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => req.method === "OPTIONS" || ["/healthz", "/readyz"].includes(safeUrl(req.url)),
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? "unknown"),
    handler: rateLimitHandler(config),
  });
}

/**
 * Stricter limiter applied to the MCP endpoint AFTER authentication, keyed by
 * the verified user id (falling back to normalized IP).
 */
export function mcpRateLimiter(config: Config): RequestHandler {
  return rateLimit({
    windowMs: config.security.rateLimitWindowMs,
    limit: config.security.mcpRateLimitMax,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => req.method === "OPTIONS",
    keyGenerator: (req) => req.principal?.userId ?? ipKeyGenerator(req.ip ?? "unknown"),
    handler: rateLimitHandler(config),
  });
}
