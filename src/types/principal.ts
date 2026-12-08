export type AccessMode = "read" | "write";

/**
 * Verified identity for a request. Every field here is derived exclusively from
 * a cryptographically verified access token - never from tool arguments or
 * other client-supplied input.
 */
export interface Principal {
  /** Token subject: the stable user identifier within the tenant. */
  userId: string;
  /** Tenant / organization the user belongs to. */
  tenantId: string;
  /** OAuth scopes granted to the token. */
  scopes: string[];
  /** Roles granted to the user (resolved from token claims). */
  roles: string[];
  /** Effective fine-grained permissions (roles + scopes + explicit claims). */
  permissions: string[];
  /** Token expiry, epoch seconds. */
  tokenExpiresAt: number;
  /** OAuth client id, if present in the token. */
  clientId?: string;
  /** Token issuer. */
  issuer: string;
  /** Token audience (this MCP resource). */
  audience: string;
  /** Email claim, used only for JIT user provisioning. */
  email?: string;
  /** Display name claim, used only for JIT user provisioning. */
  displayName?: string;
}

export const PERMISSIONS = {
  PROFILE_READ: "profile:read",
  STATS_READ: "stats:read",
  REPORT_READ: "report:read",
  REPORT_WRITE: "report:write",
  INVOICE_READ: "invoice:read",
  INVOICE_WRITE: "invoice:write",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: Permission[] = Object.values(PERMISSIONS);
