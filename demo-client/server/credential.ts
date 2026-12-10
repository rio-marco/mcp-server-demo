import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { decodeJwt, importPKCS8, SignJWT } from "jose";

const DEFAULT_TTL_SECONDS = 900;
const RENEW_BEFORE_MS = 60_000;
const DEFAULT_CLOCK_SKEW_SECONDS = 5;

type Minted = { token: string; issuedAtMs: number; expiresAtMs: number; ttlSeconds: number };

export type CredentialEvent =
  | {
      event: "token_generated" | "token_reused";
      source: "jwt";
      issuedAt: string;
      expiresAt: string;
      ttlSeconds: number;
    }
  | { event: "static_token_used"; expiresAt?: string }
  | { event: "token_invalidated"; source: "jwt" }
  | { event: "static_token_expired"; expiresAt: string };

type EventLogger = (event: CredentialEvent) => void;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for MCP authentication.`);
  return value;
}

function parseTtl(): number {
  const raw = process.env.MCP_JWT_TTL_SECONDS?.trim();
  if (!raw) return DEFAULT_TTL_SECONDS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 30 || n > 3600) {
    throw new Error("MCP_JWT_TTL_SECONDS must be an integer between 30 and 3600.");
  }
  return n;
}

function parseClockSkewSeconds(): number {
  const raw = process.env.MCP_JWT_CLOCK_SKEW_SECONDS?.trim();
  if (!raw) return DEFAULT_CLOCK_SKEW_SECONDS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 300) {
    throw new Error("MCP_JWT_CLOCK_SKEW_SECONDS must be an integer between 0 and 300.");
  }
  return n;
}

function tokenExpiryMs(token: string): number | undefined {
  try {
    const { exp } = decodeJwt(token);
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * Backend-only MCP credential source.
 *
 * A configured signing key is preferred over a static bearer token so the
 * provider can always mint a fresh short-lived RS256 JWT. Static tokens are
 * only a fallback when no signing key is configured, and an already expired
 * static JWT is never sent.
 */
export class McpCredentialProvider {
  private minted?: Minted;
  private inflight?: Promise<string>;
  private generation = 0;

  constructor(private readonly log: EventLogger = () => {}) {}

  async getAuthorizationHeader(): Promise<string | undefined> {
    const keyPath = process.env.MCP_JWT_PRIVATE_KEY_PATH?.trim();
    if (keyPath) return `Bearer ${await this.getOrMint(keyPath)}`;

    const staticToken = process.env.MCP_ACCESS_TOKEN?.trim();
    if (!staticToken) return undefined;

    const expiresAtMs = tokenExpiryMs(staticToken);
    if (expiresAtMs !== undefined) {
      const now = Date.now();
      if (expiresAtMs <= now + parseClockSkewSeconds() * 1000) {
        this.log({ event: "static_token_expired", expiresAt: iso(expiresAtMs) });
        throw new Error(
          "The configured static MCP access token has expired. Configure MCP_JWT_PRIVATE_KEY_PATH so the demo backend can mint fresh tokens.",
        );
      }
    }

    this.log({
      event: "static_token_used",
      ...(expiresAtMs !== undefined ? { expiresAt: iso(expiresAtMs) } : {}),
    });
    return `Bearer ${staticToken}`;
  }

  hasConfiguredCredential(): boolean {
    return Boolean(
      process.env.MCP_ACCESS_TOKEN?.trim() || process.env.MCP_JWT_PRIVATE_KEY_PATH?.trim(),
    );
  }

  canMintTokens(): boolean {
    return Boolean(process.env.MCP_JWT_PRIVATE_KEY_PATH?.trim());
  }

  /** Drop any cached token so the next call mints a fresh JWT. */
  invalidate(): void {
    this.generation += 1;
    this.minted = undefined;
    this.inflight = undefined;
    this.log({ event: "token_invalidated", source: "jwt" });
  }

  private async getOrMint(keyPath: string): Promise<string> {
    const now = Date.now();
    if (this.minted && this.minted.expiresAtMs - RENEW_BEFORE_MS > now) {
      this.log({
        event: "token_reused",
        source: "jwt",
        issuedAt: iso(this.minted.issuedAtMs),
        expiresAt: iso(this.minted.expiresAtMs),
        ttlSeconds: this.minted.ttlSeconds,
      });
      return this.minted.token;
    }
    if (this.inflight) return this.inflight;

    const generation = this.generation;
    const minted = this.mint(resolve(keyPath), generation);
    this.inflight = minted.finally(() => {
      if (generation === this.generation) this.inflight = undefined;
    });
    return this.inflight;
  }

  private async mint(keyPath: string, generation: number): Promise<string> {
    const issuer = requiredEnv("MCP_JWT_ISSUER");
    const audience = requiredEnv("MCP_JWT_AUDIENCE");
    const subject = process.env.MCP_JWT_SUBJECT?.trim() || "demo-client";
    const tenantId = process.env.MCP_JWT_TENANT_ID?.trim() || "demo-tenant";
    const scope = process.env.MCP_JWT_SCOPES?.trim() || "mcp:read mcp:write";
    const ttl = parseTtl();
    if (!subject || subject.length > 256) throw new Error("MCP_JWT_SUBJECT is invalid.");
    if (!tenantId || tenantId.length > 256) throw new Error("MCP_JWT_TENANT_ID is invalid.");
    if (!scope || scope.length > 512) throw new Error("MCP_JWT_SCOPES is invalid.");

    let pem: string;
    try {
      pem = await readFile(keyPath, "utf8");
    } catch {
      throw new Error(
        "Configured MCP JWT private key could not be read. Provision the key or set MCP_ACCESS_TOKEN.",
      );
    }

    const key = await importPKCS8(pem, "RS256");
    const nowSec = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      tenant_id: tenantId,
      roles: ["member"],
      scope,
    })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setSubject(subject)
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + ttl)
      .sign(key);

    const minted: Minted = {
      token,
      issuedAtMs: nowSec * 1000,
      expiresAtMs: (nowSec + ttl) * 1000,
      ttlSeconds: ttl,
    };
    if (generation === this.generation) this.minted = minted;
    this.log({
      event: "token_generated",
      source: "jwt",
      issuedAt: iso(minted.issuedAtMs),
      expiresAt: iso(minted.expiresAtMs),
      ttlSeconds: ttl,
    });
    return token;
  }
}
