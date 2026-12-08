import { SignJWT } from "jose";

import type { Config } from "../config/index.js";
import { ConfigurationError } from "../utils/errors.js";

export interface DevTokenOptions {
  userId: string;
  tenantId: string;
  roles?: string[];
  scopes?: string[];
  permissions?: string[];
  email?: string;
  displayName?: string;
  expiresInSeconds?: number;
}

/**
 * Mints a short-lived HS256 token for LOCAL DEVELOPMENT / TESTS ONLY.
 *
 * This is intentionally unavailable when AUTH_MODE=jwt, and the config layer
 * refuses to start in production with AUTH_MODE=dev. It exists so developers
 * can exercise the real verification code path without standing up an external
 * authorization server.
 */
export async function mintDevToken(config: Config, options: DevTokenOptions): Promise<string> {
  if (config.auth.mode !== "dev") {
    throw new ConfigurationError("Dev tokens can only be minted when AUTH_MODE=dev.");
  }
  const auth = config.auth;
  const now = Math.floor(Date.now() / 1000);
  const scopes = options.scopes ?? ["mcp:read", "mcp:write"];

  const payload: Record<string, unknown> = {
    [auth.tenantClaim]: options.tenantId,
    [auth.rolesClaim]: options.roles ?? ["member"],
    [auth.scopesClaim]: scopes.join(" "),
  };
  if (options.email) payload.email = options.email;
  if (options.displayName) payload.name = options.displayName;
  if (options.permissions) payload.permissions = options.permissions;

  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(options.userId)
    .setIssuer(auth.issuer)
    .setAudience(auth.audience)
    .setIssuedAt(now)
    .setExpirationTime(now + (options.expiresInSeconds ?? 900))
    .sign(new TextEncoder().encode(auth.secret));
}
