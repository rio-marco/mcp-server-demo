import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { decodeJwt } from "jose";
import { McpCredentialProvider, type CredentialEvent } from "./credential.js";

const original = { ...process.env };

afterEach(() => {
  process.env = { ...original };
  vi.restoreAllMocks();
});

function unsignedJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(payload)}.c2ln`;
}

async function writeSigningKey(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mcp-cred-"));
  const keyPath = join(dir, "key.pem");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await writeFile(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), "utf8");
  return keyPath;
}

function configureSigning(overrides: Record<string, string> = {}) {
  process.env.MCP_ACCESS_TOKEN = "";
  process.env.MCP_JWT_ISSUER = "http://issuer.test";
  process.env.MCP_JWT_AUDIENCE = "http://aud.test";
  process.env.MCP_JWT_SUBJECT = "demo-client";
  process.env.MCP_JWT_TENANT_ID = "demo-tenant";
  process.env.MCP_JWT_SCOPES = "mcp:read mcp:write";
  process.env.MCP_JWT_TTL_SECONDS = "120";
  for (const [key, value] of Object.entries(overrides)) process.env[key] = value;
}

describe("McpCredentialProvider", () => {
  it("uses a static MCP_ACCESS_TOKEN only when no signing key is configured", async () => {
    delete process.env.MCP_JWT_PRIVATE_KEY_PATH;
    process.env.MCP_ACCESS_TOKEN = "static-token";
    const p = new McpCredentialProvider();
    await expect(p.getAuthorizationHeader()).resolves.toBe("Bearer static-token");
  });

  it("prefers a freshly minted JWT over an expired static token", async () => {
    configureSigning({ MCP_JWT_PRIVATE_KEY_PATH: await writeSigningKey() });
    process.env.MCP_ACCESS_TOKEN = unsignedJwt({ exp: Math.floor(Date.now() / 1000) - 60 });
    const p = new McpCredentialProvider();

    const header = await p.getAuthorizationHeader();
    expect(header).toMatch(/^Bearer eyJ/);
    expect(header).not.toBe(`Bearer ${process.env.MCP_ACCESS_TOKEN}`);
    const payload = decodeJwt(header!.slice("Bearer ".length));
    expect(payload.iss).toBe("http://issuer.test");
    expect(payload.aud).toBe("http://aud.test");
    expect(payload.sub).toBe("demo-client");
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("never sends an expired static JWT", async () => {
    delete process.env.MCP_JWT_PRIVATE_KEY_PATH;
    process.env.MCP_ACCESS_TOKEN = unsignedJwt({ exp: Math.floor(Date.now() / 1000) - 1 });
    const p = new McpCredentialProvider();
    await expect(p.getAuthorizationHeader()).rejects.toThrow(/expired/i);
  });

  it("reuses a cached token only while it is valid and renews before expiry", async () => {
    configureSigning({ MCP_JWT_PRIVATE_KEY_PATH: await writeSigningKey() });
    const base = Date.UTC(2026, 0, 1, 0, 0, 0);
    const now = vi.spyOn(Date, "now").mockReturnValue(base);
    const p = new McpCredentialProvider();

    const first = await p.getAuthorizationHeader();
    now.mockReturnValue(base + 30_000);
    expect(await p.getAuthorizationHeader()).toBe(first);

    now.mockReturnValue(base + 61_000);
    const renewed = await p.getAuthorizationHeader();
    expect(renewed).not.toBe(first);
    expect(decodeJwt(renewed!.slice(7)).iat).toBeGreaterThan(decodeJwt(first!.slice(7)).iat!);

    now.mockReturnValue(base + 500_000);
    const afterExpiry = await p.getAuthorizationHeader();
    expect(afterExpiry).not.toBe(first);
    expect(afterExpiry).not.toBe(renewed);
    const payload = decodeJwt(afterExpiry!.slice(7));
    expect((payload.exp as number) * 1000).toBeGreaterThan(base + 500_000);
  });

  it("invalidates cached tokens so the next request mints a fresh JWT", async () => {
    configureSigning({ MCP_JWT_PRIVATE_KEY_PATH: await writeSigningKey() });
    const base = Date.UTC(2026, 0, 1, 0, 0, 0);
    const now = vi.spyOn(Date, "now").mockReturnValue(base);
    const p = new McpCredentialProvider();
    const first = await p.getAuthorizationHeader();
    now.mockReturnValue(base + 1_000);
    p.invalidate();
    const second = await p.getAuthorizationHeader();
    expect(second).not.toBe(first);
    expect(decodeJwt(second!.slice(7)).iss).toBe("http://issuer.test");
  });

  it("logs only safe token metadata and never the token itself", async () => {
    configureSigning({ MCP_JWT_PRIVATE_KEY_PATH: await writeSigningKey() });
    const events: CredentialEvent[] = [];
    const p = new McpCredentialProvider((event) => events.push(event));
    const header = await p.getAuthorizationHeader();
    await p.getAuthorizationHeader();
    p.invalidate();

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(header!.slice("Bearer ".length));
    expect(events.map((event) => event.event)).toEqual([
      "token_generated",
      "token_reused",
      "token_invalidated",
    ]);
    expect(events[0]).toMatchObject({ source: "jwt", ttlSeconds: 120 });
  });

  it("returns undefined when no credential is configured", async () => {
    delete process.env.MCP_ACCESS_TOKEN;
    delete process.env.MCP_JWT_PRIVATE_KEY_PATH;
    const p = new McpCredentialProvider();
    await expect(p.getAuthorizationHeader()).resolves.toBeUndefined();
    expect(p.hasConfiguredCredential()).toBe(false);
  });

  it("fails clearly for missing key file", async () => {
    configureSigning({ MCP_JWT_PRIVATE_KEY_PATH: "/nope/missing.pem" });
    const p = new McpCredentialProvider();
    await expect(p.getAuthorizationHeader()).rejects.toThrow(/could not be read/i);
  });
});
