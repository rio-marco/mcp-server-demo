import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";

import { mintDevToken } from "../../src/auth/devToken.js";
import { createTokenVerifier } from "../../src/auth/tokenVerifier.js";
import { AppError } from "../../src/utils/errors.js";
import { makeTestConfig, TEST_DEV_SECRET } from "../helpers/env.js";

async function expectAppError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(AppError);
  await promise.catch((error: unknown) => {
    expect((error as AppError).code).toBe(code);
  });
}

describe("token verifier (dev adapter)", () => {
  const config = makeTestConfig();

  it("verifies a token and derives identity + permissions from claims only", async () => {
    const token = await mintDevToken(config, {
      userId: "user-1",
      tenantId: "tenant-1",
      roles: ["analyst"],
      scopes: ["mcp:read", "mcp:write"],
      email: "user1@example.com",
      displayName: "User One",
    });

    const principal = await createTokenVerifier(config).verify(token);
    expect(principal.userId).toBe("user-1");
    expect(principal.tenantId).toBe("tenant-1");
    expect(principal.roles).toContain("analyst");
    expect(principal.permissions).toEqual(
      expect.arrayContaining(["profile:read", "stats:read", "report:read", "report:write"]),
    );
    expect(principal.email).toBe("user1@example.com");
  });

  it("does not grant write permission to a viewer", async () => {
    const token = await mintDevToken(config, {
      userId: "viewer-1",
      tenantId: "tenant-1",
      roles: ["viewer"],
      scopes: ["mcp:read"],
    });
    const principal = await createTokenVerifier(config).verify(token);
    expect(principal.permissions).toContain("report:read");
    expect(principal.permissions).not.toContain("report:write");
  });

  it("rejects an expired token", async () => {
    const token = await mintDevToken(config, {
      userId: "user-1",
      tenantId: "tenant-1",
      expiresInSeconds: -120,
    });
    await expectAppError(createTokenVerifier(config).verify(token), "TOKEN_EXPIRED");
  });

  it("rejects a token with the wrong audience", async () => {
    const token = await mintDevToken(config, { userId: "user-1", tenantId: "tenant-1" });
    const other = makeTestConfig({ DEV_AUTH_AUDIENCE: "https://other-resource.example.com" });
    await expectAppError(createTokenVerifier(other).verify(token), "INVALID_TOKEN");
  });

  it("rejects a token with the wrong issuer", async () => {
    const token = await mintDevToken(config, { userId: "user-1", tenantId: "tenant-1" });
    const other = makeTestConfig({ DEV_AUTH_ISSUER: "https://evil-issuer.example.com" });
    await expectAppError(createTokenVerifier(other).verify(token), "INVALID_TOKEN");
  });

  it("rejects a tampered signature", async () => {
    const token = await mintDevToken(config, { userId: "user-1", tenantId: "tenant-1" });
    await expectAppError(createTokenVerifier(config).verify(`${token}x`), "INVALID_TOKEN");
  });

  it("rejects a token missing an expiry", async () => {
    const auth = config.auth;
    if (auth.mode !== "dev") throw new Error("expected dev mode");
    const token = await new SignJWT({ [auth.tenantClaim]: "tenant-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setIssuer(auth.issuer)
      .setAudience(auth.audience)
      .setIssuedAt()
      .sign(new TextEncoder().encode(TEST_DEV_SECRET));

    await expectAppError(createTokenVerifier(config).verify(token), "INVALID_TOKEN");
  });
});
