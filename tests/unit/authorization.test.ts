import { describe, expect, it } from "vitest";

import {
  assertTenantAccess,
  assertUserAccess,
  authorizeToolCall,
} from "../../src/authorization/index.js";
import { computeEffectivePermissions } from "../../src/authorization/policy.js";
import type { Principal } from "../../src/types/principal.js";
import { AppError } from "../../src/utils/errors.js";

function makePrincipal(overrides: Partial<Principal> = {}): Principal {
  return {
    userId: "user-1",
    tenantId: "tenant-1",
    scopes: ["mcp:read"],
    roles: ["viewer"],
    permissions: ["profile:read", "stats:read", "report:read"],
    tokenExpiresAt: Math.floor(Date.now() / 1000) + 600,
    issuer: "issuer",
    audience: "aud",
    ...overrides,
  };
}

describe("permission policy", () => {
  it("maps roles and scopes to a deduplicated permission set", () => {
    const permissions = computeEffectivePermissions({
      roles: ["member"],
      scopes: ["mcp:read"],
      explicit: ["report:read", "unknown:permission"],
    });
    expect(permissions).toEqual(
      expect.arrayContaining(["profile:read", "stats:read", "report:read", "report:write"]),
    );
    expect(permissions).not.toContain("unknown:permission");
  });
});

describe("authorizeToolCall", () => {
  const readPolicy = {
    tool: "get_user_profile",
    requiredPermission: "profile:read",
    access: "read",
  } as const;
  const writePolicy = {
    tool: "create_report",
    requiredPermission: "report:write",
    access: "write",
  } as const;

  it("allows a permitted read call", () => {
    expect(() => authorizeToolCall(makePrincipal(), readPolicy)).not.toThrow();
  });

  it("denies a write call without the write permission", () => {
    expect(() => authorizeToolCall(makePrincipal(), writePolicy)).toThrowError(AppError);
  });

  it("allows a write call with the write permission", () => {
    const principal = makePrincipal({ permissions: ["profile:read", "report:write"] });
    expect(() => authorizeToolCall(principal, writePolicy)).not.toThrow();
  });

  it("rejects an unauthenticated call", () => {
    expect(() => authorizeToolCall(undefined, readPolicy)).toThrowError(AppError);
  });

  it("rejects an expired principal", () => {
    const principal = makePrincipal({ tokenExpiresAt: Math.floor(Date.now() / 1000) - 10 });
    expect(() => authorizeToolCall(principal, readPolicy)).toThrowError(AppError);
  });

  it("rejects a misconfigured write tool that requires a read permission", () => {
    const principal = makePrincipal({ permissions: ["report:read"] });
    expect(() =>
      authorizeToolCall(principal, {
        tool: "x",
        requiredPermission: "report:read",
        access: "write",
      }),
    ).toThrowError(AppError);
  });
});

describe("tenant and user guards", () => {
  it("blocks cross-tenant access", () => {
    expect(() => assertTenantAccess(makePrincipal(), "tenant-2")).toThrowError(AppError);
    expect(() => assertTenantAccess(makePrincipal(), "tenant-1")).not.toThrow();
  });

  it("blocks cross-user access", () => {
    expect(() => assertUserAccess(makePrincipal(), "user-2")).toThrowError(AppError);
    expect(() => assertUserAccess(makePrincipal(), "user-1")).not.toThrow();
  });
});
