import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  type AccessMode,
  type Permission,
} from "../types/principal.js";

/**
 * Central role -> permission policy. Tokens may additionally carry explicit
 * permissions; effective permissions are the union of role, scope and explicit
 * grants.
 */
export const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  admin: [...ALL_PERMISSIONS],
  analyst: [
    PERMISSIONS.PROFILE_READ,
    PERMISSIONS.STATS_READ,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.REPORT_WRITE,
    PERMISSIONS.INVOICE_READ,
    PERMISSIONS.INVOICE_WRITE,
  ],
  member: [
    PERMISSIONS.PROFILE_READ,
    PERMISSIONS.STATS_READ,
    PERMISSIONS.REPORT_WRITE,
    PERMISSIONS.INVOICE_WRITE,
  ],
  viewer: [
    PERMISSIONS.PROFILE_READ,
    PERMISSIONS.STATS_READ,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.INVOICE_READ,
  ],
};

const SCOPE_PERMISSIONS: Record<string, Permission[]> = {
  "mcp:read": [PERMISSIONS.PROFILE_READ, PERMISSIONS.STATS_READ, PERMISSIONS.REPORT_READ],
  "mcp:write": [PERMISSIONS.REPORT_WRITE],
  [PERMISSIONS.PROFILE_READ]: [PERMISSIONS.PROFILE_READ],
  [PERMISSIONS.STATS_READ]: [PERMISSIONS.STATS_READ],
  [PERMISSIONS.REPORT_READ]: [PERMISSIONS.REPORT_READ],
  [PERMISSIONS.REPORT_WRITE]: [PERMISSIONS.REPORT_WRITE],
  [PERMISSIONS.INVOICE_READ]: [PERMISSIONS.INVOICE_READ],
  [PERMISSIONS.INVOICE_WRITE]: [PERMISSIONS.INVOICE_WRITE],
};

export function permissionsForRoles(roles: string[]): Permission[] {
  const result = new Set<Permission>();
  for (const role of roles) {
    for (const permission of ROLE_PERMISSIONS[role] ?? []) {
      result.add(permission);
    }
  }
  return [...result];
}

export function permissionsForScopes(scopes: string[]): Permission[] {
  const result = new Set<Permission>();
  for (const scope of scopes) {
    for (const permission of SCOPE_PERMISSIONS[scope] ?? []) {
      result.add(permission);
    }
  }
  return [...result];
}

export function computeEffectivePermissions(input: {
  roles: string[];
  scopes: string[];
  explicit?: string[];
}): string[] {
  const result = new Set<string>();
  for (const permission of permissionsForRoles(input.roles)) result.add(permission);
  for (const permission of permissionsForScopes(input.scopes)) result.add(permission);
  for (const permission of input.explicit ?? []) {
    if ((ALL_PERMISSIONS as string[]).includes(permission)) result.add(permission);
  }
  return [...result].sort();
}

export function permissionAccess(permission: string): AccessMode {
  return permission.endsWith(":write") ? "write" : "read";
}

export function isValidPermission(value: string): value is Permission {
  return (ALL_PERMISSIONS as string[]).includes(value);
}
