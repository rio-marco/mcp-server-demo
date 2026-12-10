import { generateKeyPairSync } from "node:crypto";
import { exportSPKI } from "jose";
import { jwtVerify } from "jose";
import { describe, expect, it } from "vitest";

import { mintLocalRsaToken } from "../../scripts/local-rsa-token.js";
import { loadConfig } from "../../src/config/index.js";
import { makeTestEnv } from "../helpers/env.js";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicKeyPem = await exportSPKI(pair.publicKey);

function jwtConfig(overrides: Record<string, string | undefined> = {}) {
  return loadConfig(
    makeTestEnv({
      AUTH_MODE: "jwt",
      JWT_ISSUER: "https://issuer.example.test",
      JWT_AUDIENCE: "https://mcp.example.test",
      JWT_ALGORITHMS: "RS256",
      JWT_PUBLIC_KEY_PEM: publicKeyPem,
      OAUTH_AUTHORIZATION_SERVER: "https://issuer.example.test",
      ...overrides,
    }),
  );
}

describe("local LAN RS256 token generator", () => {
  it("signs the expected short-lived claims with the configured issuer and audience", async () => {
    const config = jwtConfig();
    const token = await mintLocalRsaToken(config, privateKeyPem);
    const verified = await jwtVerify(token, pair.publicKey, {
      algorithms: ["RS256"],
      issuer: "https://issuer.example.test",
      audience: "https://mcp.example.test",
    });

    expect(verified.payload.sub).toBe("demo-user");
    expect(verified.payload.tenant_id).toBe("demo-tenant");
    expect(verified.payload.roles).toEqual(["member"]);
    expect(verified.payload.scope).toBe("mcp:read mcp:write");
    expect(verified.payload.exp! - verified.payload.iat!).toBe(900);
  });

  it("supports safe explicit identity and expiry overrides", async () => {
    const config = jwtConfig();
    const token = await mintLocalRsaToken(config, privateKeyPem, {
      userId: "lan-user",
      tenantId: "lan-tenant",
      expiresInSeconds: 300,
    });
    const { payload } = await jwtVerify(token, pair.publicKey, { algorithms: ["RS256"] });
    expect(payload.sub).toBe("lan-user");
    expect(payload.tenant_id).toBe("lan-tenant");
    expect(payload.exp! - payload.iat!).toBe(300);
  });

  it("refuses to run when AUTH_MODE is not jwt", async () => {
    const devConfig = loadConfig(makeTestEnv());
    await expect(mintLocalRsaToken(devConfig, privateKeyPem)).rejects.toThrow(
      "LAN RSA tokens require AUTH_MODE=jwt.",
    );
  });

  it("requires RS256 in the configured algorithm allowlist", async () => {
    const config = jwtConfig({ JWT_ALGORITHMS: "RS384" });
    await expect(mintLocalRsaToken(config, privateKeyPem)).rejects.toThrow(
      "LAN RSA tokens require RS256 in JWT_ALGORITHMS.",
    );
  });
});
