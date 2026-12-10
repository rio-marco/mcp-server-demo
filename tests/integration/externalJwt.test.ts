import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { SignJWT, type JWK } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTokenVerifier } from "../../src/auth/tokenVerifier.js";
import { setConfig } from "../../src/config/index.js";
import { User } from "../../src/models/user.js";
import { resolveUser } from "../../src/services/userService.js";
import { AppError } from "../../src/utils/errors.js";
import { clearDatabase, startTestDatabase, stopTestDatabase } from "../helpers/db.js";
import { makeTestConfig } from "../helpers/env.js";

interface SigningKey {
  kid: string;
  privateKey: KeyObject;
  publicJwk: JWK;
}

function signingKey(kid: string): SigningKey {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = pair.publicKey.export({ format: "jwk" }) as JWK;
  return {
    kid,
    privateKey: pair.privateKey,
    publicJwk: { ...publicJwk, kid, use: "sig", alg: "RS256" },
  };
}

const firstKey = signingKey("key-1");
const secondKey = signingKey("key-2");
const wrongKey = signingKey("key-1");
const issuer = "https://identity.example.test";
const audience = "https://mcp.example.test";
let server: Server;
let jwksUri = "";
let jwksKeys: JWK[] = [firstKey.publicJwk];
let jwksRequests = 0;

async function mint(
  key: SigningKey = firstKey,
  options: {
    kid?: string;
    issuer?: string;
    audience?: string;
    subject?: string;
    tenant?: string;
    expiry?: number;
    notBefore?: number;
    claims?: Record<string, unknown>;
  } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    ...(options.tenant !== undefined ? { org: options.tenant } : { org: "tenant-external" }),
    provider_roles: ["org_analyst"],
    scp: "invoice.view invoice.edit",
    grants: ["legacy_invoice_read"],
    ...options.claims,
  };
  let builder = new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: options.kid ?? key.kid, typ: "JWT" })
    .setIssuer(options.issuer ?? issuer)
    .setAudience(options.audience ?? audience)
    .setIssuedAt(now);
  if (options.subject !== undefined) builder = builder.setSubject(options.subject);
  else builder = builder.setSubject("subject-42");
  if (options.expiry !== 0) builder = builder.setExpirationTime(options.expiry ?? now + 300);
  if (options.notBefore !== undefined) builder = builder.setNotBefore(options.notBefore);
  return builder.sign(key.privateKey);
}

function externalConfig(overrides: Record<string, string | undefined> = {}) {
  return makeTestConfig({
    AUTH_MODE: "jwt",
    JWT_ISSUER: issuer,
    JWT_AUDIENCE: audience,
    JWT_ALGORITHMS: "RS256",
    JWT_JWKS_URI: jwksUri,
    JWT_TENANT_CLAIM: "org",
    JWT_ROLES_CLAIM: "provider_roles",
    JWT_SCOPES_CLAIM: "scp",
    JWT_PERMISSIONS_CLAIM: "grants",
    JWT_ROLE_MAPPINGS: JSON.stringify({ org_analyst: "analyst", org_admin: "admin" }),
    JWT_SCOPE_MAPPINGS: JSON.stringify({
      "invoice.view": "invoice:read",
      "invoice.edit": "invoice:write",
    }),
    JWT_PERMISSION_MAPPINGS: JSON.stringify({ legacy_invoice_read: "invoice:read" }),
    ...overrides,
  });
}

describe("external JWT identity provider", () => {
  beforeAll(async () => {
    await startTestDatabase();
    server = createServer((_req, res) => {
      jwksRequests += 1;
      res.writeHead(200, { "content-type": "application/jwk-set+json" });
      res.end(JSON.stringify({ keys: jwksKeys }));
    });
    await new Promise<void>((resolve) => server.listen(0, "192.168.0.131", resolve));
    const address = server.address() as AddressInfo;
    jwksUri = `http://192.168.0.131:${address.port}/jwks`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await stopTestDatabase();
  });

  beforeEach(async () => {
    jwksKeys = [firstKey.publicJwk];
    jwksRequests = 0;
    await clearDatabase();
    setConfig(externalConfig());
  });

  it("verifies issuer/audience/signature and maps external roles, scopes, permissions, and tenant", async () => {
    const config = externalConfig();
    const token = await mint();
    const principal = await createTokenVerifier(config).verify(token);

    expect(principal).toMatchObject({ userId: "subject-42", tenantId: "tenant-external" });
    expect(principal.roles).toEqual(["analyst"]);
    expect(principal.scopes).toEqual(["invoice:read", "invoice:write"]);
    expect(principal.permissions).toEqual(
      expect.arrayContaining(["invoice:read", "invoice:write", "report:read"]),
    );
    expect(principal.issuer).toBe(issuer);
    expect(principal.audience).toBe(audience);
  });

  it("rejects an invalid signature", async () => {
    const token = await mint(wrongKey);
    await expect(createTokenVerifier(externalConfig()).verify(token)).rejects.toMatchObject({
      code: "INVALID_TOKEN",
    });
  });

  it("rejects expired and not-yet-valid tokens", async () => {
    const expired = await mint(firstKey, { expiry: Math.floor(Date.now() / 1000) - 120 });
    const future = await mint(firstKey, { notBefore: Math.floor(Date.now() / 1000) + 120 });
    const verifier = createTokenVerifier(externalConfig());
    await expect(verifier.verify(expired)).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });
    await expect(verifier.verify(future)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("rejects invalid issuer and audience", async () => {
    const verifier = createTokenVerifier(externalConfig());
    await expect(
      verifier.verify(await mint(firstKey, { issuer: "https://other.test" })),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    await expect(
      verifier.verify(await mint(firstKey, { audience: "https://other.test" })),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("rejects a token whose signing key is unknown", async () => {
    const token = await mint(secondKey);
    await expect(createTokenVerifier(externalConfig()).verify(token)).rejects.toMatchObject({
      code: "INVALID_TOKEN",
    });
  });

  it("refreshes JWKS when a newly rotated key id appears", async () => {
    const verifier = createTokenVerifier(externalConfig(), { jwksCooldownDuration: 0 });
    await verifier.verify(await mint(firstKey));
    const requestsBeforeRotation = jwksRequests;
    jwksKeys = [secondKey.publicJwk];

    const principal = await verifier.verify(await mint(secondKey));
    expect(principal.userId).toBe("subject-42");
    expect(jwksRequests).toBeGreaterThan(requestsBeforeRotation);
  });

  it("rejects missing subject, tenant, or expiry claims", async () => {
    const verifier = createTokenVerifier(externalConfig());
    await expect(verifier.verify(await mint(firstKey, { subject: "" }))).rejects.toBeInstanceOf(
      AppError,
    );
    await expect(verifier.verify(await mint(firstKey, { tenant: "" }))).rejects.toMatchObject({
      code: "INVALID_TOKEN",
    });
    await expect(verifier.verify(await mint(firstKey, { expiry: 0 }))).rejects.toMatchObject({
      code: "INVALID_TOKEN",
    });
  });

  it("uses the verified issuer subject and tenant for provisioned account resolution", async () => {
    const config = externalConfig();
    setConfig(config);
    const principal = await createTokenVerifier(config).verify(await mint());
    const user = await resolveUser(principal);
    expect(user.externalId).toBe("subject-42");
    expect(user.tenantId).toBe("tenant-external");

    await User.updateOne({ _id: user._id }, { $set: { status: "suspended" } });
    await expect(resolveUser(principal)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects unknown external users when JIT provisioning is disabled", async () => {
    const config = externalConfig({ AUTH_JIT_PROVISION: "false" });
    setConfig(config);
    const principal = await createTokenVerifier(config).verify(await mint());
    await expect(resolveUser(principal)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
