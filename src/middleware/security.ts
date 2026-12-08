import cors from "cors";
import type { Request, RequestHandler } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import helmet from "helmet";
import ipaddr from "ipaddr.js";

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
    const origin = req.header("origin");
    if (!origin || allowed.has(origin)) {
      next();
      return;
    }
    next(new AppError("FORBIDDEN", { message: "The request Origin is not allowed." }));
  };
}

/** Enforces an explicit hostname allowlist before CORS or route handling. */
export function hostGuard(config: Config): RequestHandler {
  const allowed = new Set(config.security.allowedHosts.map((host) => host.toLowerCase()));
  return (req, _res, next) => {
    const rawHost = req.headers.host;
    if (!rawHost) {
      next(new AppError("FORBIDDEN", { message: "The request Host is not allowed." }));
      return;
    }
    try {
      const parsed = new URL(`http://${rawHost}`);
      if (
        parsed.pathname !== "/" ||
        parsed.search ||
        parsed.hash ||
        parsed.username ||
        parsed.password ||
        rawHost.includes("@") ||
        !allowed.has(parsed.hostname.toLowerCase())
      ) {
        throw new Error("host mismatch");
      }
      next();
    } catch {
      next(new AppError("FORBIDDEN", { message: "The request Host is not allowed." }));
    }
  };
}

/** Trust forwarded headers only when the immediate peer is in an explicit CIDR allowlist. */
export function trustedProxyAddress(config: Config): (address: string) => boolean {
  const ranges = config.security.trustedProxyCidrs.map((cidr) => ipaddr.parseCIDR(cidr));
  return (address) => {
    try {
      const remote = ipaddr.process(address);
      return ranges.some(([network, prefix]) => {
        if (remote.kind() !== network.kind()) return false;
        return remote.kind() === "ipv4"
          ? (remote as ipaddr.IPv4).match(network as ipaddr.IPv4, prefix)
          : (remote as ipaddr.IPv6).match(network as ipaddr.IPv6, prefix);
      });
    } catch {
      return false;
    }
  };
}

/** MCP is an internet-facing bearer-token endpoint and is HTTPS-only in production. */
export function mcpHttpsGuard(config: Config): RequestHandler {
  return (req, _res, next) => {
    if (
      config.isProduction &&
      (req.path === "/mcp" || req.path.startsWith("/mcp/")) &&
      !req.secure
    ) {
      next(new AppError("FORBIDDEN", { message: "HTTPS is required for MCP requests." }));
      return;
    }
    next();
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
    skip: (req) => ["/healthz", "/readyz"].includes(safeUrl(req.url)),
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
    keyGenerator: (req) => {
      const principal = req.principal;
      return principal
        ? `${principal.tenantId}\u0000${principal.userId}`
        : ipKeyGenerator(req.ip ?? "unknown");
    },
    handler: rateLimitHandler(config),
  });
}

/** IP-based guard before authentication limits missing, malformed, and invalid credentials. */
export function mcpIpRateLimiter(config: Config): RequestHandler {
  return rateLimit({
    windowMs: config.security.rateLimitWindowMs,
    limit: config.security.mcpIpRateLimitMax,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => req.method === "OPTIONS",
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? "unknown"),
    handler: rateLimitHandler(config),
  });
}

/** Counts only completed 401 responses, without holding open successful SSE streams. */
export function mcpAuthFailureRateLimiter(config: Config): RequestHandler {
  const attempts = new Map<string, { count: number; resetAt: number }>();
  const maxTrackedAddresses = 10_000;
  return (req, res, next) => {
    if (req.method === "OPTIONS") {
      next();
      return;
    }
    const key = ipKeyGenerator(req.ip ?? "unknown");
    const now = Date.now();
    const bucket = attempts.get(key);
    if (bucket && bucket.resetAt <= now) attempts.delete(key);
    if (bucket && bucket.resetAt > now && bucket.count >= config.security.mcpAuthFailureRateLimit) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      rateLimitHandler(config)(req, res, next);
      return;
    }
    res.once("finish", () => {
      if (res.statusCode !== 401) return;
      const current = attempts.get(key);
      const finishedAt = Date.now();
      if (current && current.resetAt > finishedAt) {
        current.count += 1;
        return;
      }
      if (attempts.size >= maxTrackedAddresses) {
        for (const [address, item] of attempts) {
          if (item.resetAt <= finishedAt) attempts.delete(address);
        }
      }
      // Keep memory bounded without letting a flood of distinct addresses make
      // the limiter fail closed for every new client. The global and pre-auth
      // IP limiters remain the primary distributed-abuse controls.
      if (attempts.size >= maxTrackedAddresses) {
        const oldestAddress = attempts.keys().next().value;
        if (oldestAddress) attempts.delete(oldestAddress);
      }
      attempts.set(key, {
        count: 1,
        resetAt: finishedAt + config.security.rateLimitWindowMs,
      });
    });
    next();
  };
}

function operationBucket(req: Request): "initialize" | "list" | "call" | "expensive" | null {
  if (req.method !== "POST" || !req.body || typeof req.body !== "object") return null;
  const body = req.body as { method?: unknown; params?: { name?: unknown } };
  if (body.method === "initialize") return "initialize";
  if (body.method === "tools/list") return "list";
  if (body.method !== "tools/call") return null;
  const expensive = new Set([
    "create_invoice",
    "list_invoices",
    "list_reports",
    "get_dashboard_stats",
  ]);
  return typeof body.params?.name === "string" && expensive.has(body.params.name)
    ? "expensive"
    : "call";
}

/** Per-principal operation caps; GET SSE is deliberately not counted per event/connection. */
export function mcpOperationRateLimiter(config: Config): RequestHandler {
  return rateLimit({
    windowMs: config.security.rateLimitWindowMs,
    limit: (req) => {
      switch (operationBucket(req)) {
        case "initialize":
          return config.security.mcpInitializeRateLimit;
        case "list":
          return config.security.mcpToolsListRateLimit;
        case "expensive":
          return config.security.mcpExpensiveToolRateLimit;
        case "call":
          return config.security.mcpToolsCallRateLimit;
        default:
          return config.security.mcpRateLimitMax;
      }
    },
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => operationBucket(req) === null,
    keyGenerator: (req) => {
      const principal = req.principal;
      if (!principal) return ipKeyGenerator(req.ip ?? "unknown");
      const bucket = operationBucket(req) ?? "other";
      return `${principal.tenantId}\u0000${principal.userId}\u0000${bucket}`;
    },
    handler: rateLimitHandler(config),
  });
}
