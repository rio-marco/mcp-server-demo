import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { Request, RequestHandler } from "express";

import type { Config } from "../config/index.js";
import { recordAuthFailure } from "../observability/metrics.js";
import type { Principal } from "../types/principal.js";
import { AppError } from "../utils/errors.js";
import { bearerChallenge } from "./resourceMetadata.js";
import type { TokenVerifier } from "./tokenVerifier.js";

const MAX_TOKEN_LENGTH = 8192;

function authFailureReason(code: string): string {
  if (code === "INVALID_TOKEN" || code === "TOKEN_EXPIRED") return "invalid_token";
  if (code === "UNAUTHORIZED") return "unauthorized";
  return "other";
}

function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

function toAuthInfo(config: Config, principal: Principal, token: string, req: Request): AuthInfo {
  return {
    token,
    clientId: principal.clientId ?? "unknown",
    scopes: principal.scopes,
    expiresAt: principal.tokenExpiresAt,
    resource: new URL(config.publicBaseUrl),
    extra: {
      principal,
      requestId: req.id,
      ip: req.ip,
      userAgent: req.header("user-agent"),
    },
  };
}

function withChallenge(error: AppError, config: Config, errorParam?: string): AppError {
  const headers: Record<string, string> = {
    ...(error.headers ?? {}),
    "WWW-Authenticate": error.headers?.["WWW-Authenticate"] ?? bearerChallenge(config, errorParam),
  };
  return new AppError(error.code, {
    message: error.publicMessage,
    status: error.status,
    headers,
    cause: error,
  });
}

/**
 * Verifies the bearer token and attaches the normalized Principal plus an
 * SDK-compatible AuthInfo object (consumed by MCP tool handlers via
 * `extra.authInfo`). Never logs the raw token.
 */
export function authenticate(config: Config, verifier: TokenVerifier): RequestHandler {
  return async (req, _res, next) => {
    const token = extractBearer(req.header("authorization"));
    if (!token) {
      recordAuthFailure("missing_token");
      req.log.warn({ event: "auth_failed", reason: "missing_token" }, "Authentication failed");
      next(
        new AppError("UNAUTHORIZED", {
          headers: { "WWW-Authenticate": bearerChallenge(config) },
        }),
      );
      return;
    }

    if (token.length > MAX_TOKEN_LENGTH) {
      recordAuthFailure("token_too_long");
      req.log.warn({ event: "auth_failed", reason: "token_too_long" }, "Authentication failed");
      next(
        new AppError("INVALID_TOKEN", {
          message: "The access token is invalid.",
          headers: { "WWW-Authenticate": bearerChallenge(config, "invalid_token") },
        }),
      );
      return;
    }

    try {
      const principal = await verifier.verify(token);
      req.principal = principal;
      req.auth = toAuthInfo(config, principal, token, req);
      req.log = req.log.child({ userId: principal.userId, tenantId: principal.tenantId });
      next();
    } catch (error) {
      const appError =
        error instanceof AppError ? error : new AppError("UNAUTHORIZED", { cause: error });
      recordAuthFailure(authFailureReason(appError.code));
      req.log.warn({ event: "auth_failed", reason: appError.code }, "Authentication failed");
      const errorParam =
        appError.code === "INVALID_TOKEN" || appError.code === "TOKEN_EXPIRED"
          ? "invalid_token"
          : undefined;
      next(withChallenge(appError, config, errorParam));
    }
  };
}
