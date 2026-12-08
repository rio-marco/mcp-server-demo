import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { setConfig } from "../../src/config/index.js";
import { AuditLog } from "../../src/models/auditLog.js";
import { User } from "../../src/models/user.js";
import { recordAudit } from "../../src/services/auditService.js";
import { resolveUser } from "../../src/services/userService.js";
import type { Principal } from "../../src/types/principal.js";
import { AppError } from "../../src/utils/errors.js";
import { clearDatabase, startTestDatabase, stopTestDatabase } from "../helpers/db.js";
import { makeTestConfig } from "../helpers/env.js";

function makePrincipal(overrides: Partial<Principal> = {}): Principal {
  return {
    userId: "user-1",
    tenantId: "tenant-1",
    scopes: ["mcp:read", "mcp:write"],
    roles: ["member"],
    permissions: ["profile:read", "stats:read", "report:write"],
    tokenExpiresAt: Math.floor(Date.now() / 1000) + 600,
    issuer: "issuer",
    audience: "audience",
    email: "user1@example.com",
    displayName: "User One",
    ...overrides,
  };
}

describe("user and audit services (isolated database)", () => {
  beforeAll(async () => {
    await startTestDatabase();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await clearDatabase();
    setConfig(makeTestConfig());
  });

  it("JIT-provisions a user keyed by verified tenant + subject, idempotently", async () => {
    const principal = makePrincipal();
    const first = await resolveUser(principal);
    const second = await resolveUser(principal);

    expect(String(first._id)).toBe(String(second._id));
    expect(first.tenantId).toBe("tenant-1");
    expect(first.externalId).toBe("user-1");
    expect(first.email).toBe("user1@example.com");
    expect(await User.countDocuments()).toBe(1);
  });

  it("blocks suspended accounts", async () => {
    const principal = makePrincipal();
    await resolveUser(principal);
    await User.updateOne(
      { tenantId: "tenant-1", externalId: "user-1" },
      { $set: { status: "suspended" } },
    );

    await expect(resolveUser(principal)).rejects.toBeInstanceOf(AppError);
  });

  it("fails closed for unknown identities when JIT provisioning is disabled", async () => {
    setConfig(makeTestConfig({ AUTH_JIT_PROVISION: "false" }));
    await expect(resolveUser(makePrincipal())).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("scopes users by tenant (cross-tenant isolation)", async () => {
    const tenantA = await resolveUser(makePrincipal({ tenantId: "tenant-a" }));
    const tenantB = await resolveUser(makePrincipal({ tenantId: "tenant-b" }));
    expect(String(tenantA._id)).not.toBe(String(tenantB._id));
    expect(await User.countDocuments()).toBe(2);
  });

  it("persists audit records with sensitive metadata redacted", async () => {
    const principal = makePrincipal();
    await recordAudit({
      requestId: "req-1",
      principal,
      action: "tool_call",
      outcome: "success",
      tool: "create_report",
      metadata: { accessToken: "super-secret-token", title: "Q1 report" },
    });

    const log = await AuditLog.findOne({ requestId: "req-1" });
    expect(log).not.toBeNull();
    expect(log?.tenantId).toBe("tenant-1");
    expect(log?.userId).toBe("user-1");
    expect(log?.metadata).toEqual({ accessToken: "[REDACTED]", title: "Q1 report" });
  });
});
