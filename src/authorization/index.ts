import type { AccessMode, Permission, Principal } from "../types/principal.js";
import { AppError } from "../utils/errors.js";
import { permissionAccess, isValidPermission } from "./policy.js";

export interface ToolPolicy {
  tool: string;
  requiredPermission: Permission;
  access: AccessMode;
}

function tokenIsExpired(principal: Principal): boolean {
  return principal.tokenExpiresAt * 1000 <= Date.now();
}

export function hasPermission(principal: Principal, permission: string): boolean {
  return principal.permissions.includes(permission);
}

/**
 * Centralized authorization check invoked for every tool call. Throws
 * AppError with a non-sensitive message on failure.
 */
export function authorizeToolCall(principal: Principal | undefined, policy: ToolPolicy): void {
  if (!principal) {
    throw new AppError("UNAUTHORIZED", { message: "Authentication is required." });
  }
  if (tokenIsExpired(principal)) {
    throw new AppError("TOKEN_EXPIRED", { message: "The access token has expired." });
  }
  if (!isValidPermission(policy.requiredPermission)) {
    throw new AppError("INTERNAL_ERROR", { message: "The tool has an invalid permission policy." });
  }
  if (policy.access === "write" && permissionAccess(policy.requiredPermission) !== "write") {
    throw new AppError("INTERNAL_ERROR", {
      message: "Write tools must require a write permission.",
    });
  }
  if (!hasPermission(principal, policy.requiredPermission)) {
    throw new AppError("FORBIDDEN", {
      message: `You do not have permission to call the "${policy.tool}" tool.`,
    });
  }
}

/** Guards against cross-tenant access. */
export function assertTenantAccess(principal: Principal, tenantId: string): void {
  if (principal.tenantId !== tenantId) {
    throw new AppError("FORBIDDEN", {
      message: "You are not allowed to access data for this tenant.",
    });
  }
}

/** Guards against cross-user access. */
export function assertUserAccess(principal: Principal, userId: string): void {
  if (principal.userId !== userId) {
    throw new AppError("FORBIDDEN", {
      message: "You are not allowed to access another user's data.",
    });
  }
}
