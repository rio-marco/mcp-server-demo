import { describe, expect, it } from "vitest";

import { AppError, forbidden, isAppError, unauthorized } from "../../src/utils/errors.js";
import { redactSensitive, toSafeUserProfile } from "../../src/utils/serialize.js";

describe("AppError", () => {
  it("uses the default status and message for a code", () => {
    const error = new AppError("FORBIDDEN");
    expect(error.status).toBe(403);
    expect(error.publicMessage).toContain("not allowed");
    expect(isAppError(error)).toBe(true);
  });

  it("carries auth headers for 401 responses", () => {
    const error = unauthorized("UNAUTHORIZED", "Authentication is required.", {
      "WWW-Authenticate": 'Bearer realm="mcp"',
    });
    expect(error.status).toBe(401);
    expect(error.headers?.["WWW-Authenticate"]).toContain("Bearer");
    expect(forbidden().status).toBe(403);
  });
});

describe("safe serialization", () => {
  it("redacts sensitive keys recursively", () => {
    const result = redactSensitive({
      userId: "u1",
      accessToken: "secret-token",
      nested: { password: "hunter2", ok: 1 },
      list: [{ clientSecret: "s" }],
    });
    expect(result).toEqual({
      userId: "u1",
      accessToken: "[REDACTED]",
      nested: { password: "[REDACTED]", ok: 1 },
      list: [{ clientSecret: "[REDACTED]" }],
    });
  });

  it("never exposes password hashes or internal fields in a user profile", () => {
    const profile = toSafeUserProfile({
      externalId: "user-1",
      tenantId: "tenant-1",
      email: "user@example.com",
      displayName: "User One",
      roles: ["admin"],
      permissions: ["report:write"],
      status: "active",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    expect(profile).not.toHaveProperty("passwordHash");
    expect(profile.id).toBe("user-1");
    expect(profile.createdAt).toBe("2026-01-01T00:00:00.000Z");
  });
});
