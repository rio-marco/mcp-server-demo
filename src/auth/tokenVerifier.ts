import { createPublicKey } from "node:crypto";

import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyOptions } from "jose";

import type { Config } from "../config/index.js";
import { computeEffectivePermissions } from "../authorization/policy.js";
import type { Principal } from "../types/principal.js";
import { AppError } from "../utils/errors.js";

export interface TokenVerifier {
  verify(token: string): Promise<Principal>;
}

function claimString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function claimList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (typeof value === "string") {
    return value
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function toPrincipal(payload: Record<string, unknown>, config: Config): Principal {
  const auth = config.auth;
  const userId = claimString(payload.sub);
  if (!userId) {
    throw new AppError("INVALID_TOKEN", { message: "The access token is missing a subject." });
  }

  const tenantId = claimString(payload[auth.tenantClaim]);
  if (!tenantId) {
    throw new AppError("INVALID_TOKEN", {
      message: "The access token is missing a tenant claim.",
    });
  }

  if (typeof payload.exp !== "number") {
    throw new AppError("INVALID_TOKEN", { message: "The access token is missing an expiry." });
  }

  const roles = claimList(payload[auth.rolesClaim]);
  const scopes = claimList(payload[auth.scopesClaim]);
  const explicitPermissions = claimList(payload.permissions ?? payload.permission);
  const permissions = computeEffectivePermissions({ roles, scopes, explicit: explicitPermissions });

  const clientId = claimString(payload.client_id) ?? claimString(payload.azp);

  return {
    userId,
    tenantId,
    roles,
    scopes,
    permissions,
    tokenExpiresAt: payload.exp,
    issuer: auth.issuer,
    audience: auth.audience,
    ...(claimString(payload.email) ? { email: claimString(payload.email) as string } : {}),
    ...(claimString(payload.name)
      ? { displayName: claimString(payload.name) as string }
      : claimString(payload.preferred_username)
        ? { displayName: claimString(payload.preferred_username) as string }
        : {}),
    ...(clientId ? { clientId } : {}),
  };
}

/**
 * Builds a verifier using the official `jose` library. Signature, issuer,
 * audience, expiry and allowed algorithms are all validated by the JWT library;
 * this module never implements cryptography itself.
 */
export function createTokenVerifier(config: Config): TokenVerifier {
  const auth = config.auth;
  const baseOptions: JWTVerifyOptions = {
    issuer: auth.issuer,
    audience: auth.audience,
    algorithms: auth.algorithms,
    clockTolerance: auth.clockToleranceSeconds,
    ...(auth.mode === "jwt" && auth.maxTokenAgeSeconds !== undefined
      ? { maxTokenAge: auth.maxTokenAgeSeconds }
      : {}),
  };

  const key =
    auth.mode === "dev"
      ? new TextEncoder().encode(auth.secret)
      : auth.jwksUri
        ? createRemoteJWKSet(new URL(auth.jwksUri))
        : createPublicKey(auth.publicKeyPem as string);

  return {
    async verify(token: string): Promise<Principal> {
      try {
        const { payload } = await jwtVerify(token, key, baseOptions);
        return toPrincipal(payload as Record<string, unknown>, config);
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (error instanceof joseErrors.JWTExpired) {
          throw new AppError("TOKEN_EXPIRED", { cause: error });
        }
        throw new AppError("INVALID_TOKEN", { cause: error });
      }
    },
  };
}
