import "dotenv/config";

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { importPKCS8, SignJWT } from "jose";

import type { Config } from "../src/config/index.js";
import { loadConfig } from "../src/config/index.js";

const DEFAULT_TTL_SECONDS = 900;
const MAX_TTL_SECONDS = 3600;

export interface LocalRsaTokenOptions {
  userId?: string;
  tenantId?: string;
  expiresInSeconds?: number;
}

export async function mintLocalRsaToken(
  config: Config,
  privateKeyPem: string,
  options: LocalRsaTokenOptions = {},
): Promise<string> {
  if (config.auth.mode !== "jwt") {
    throw new Error("LAN RSA tokens require AUTH_MODE=jwt.");
  }
  if (!config.auth.algorithms.includes("RS256")) {
    throw new Error("LAN RSA tokens require RS256 in JWT_ALGORITHMS.");
  }

  const userId = options.userId ?? "demo-user";
  const tenantId = options.tenantId ?? "demo-tenant";
  const ttl = options.expiresInSeconds ?? DEFAULT_TTL_SECONDS;
  if (!userId.trim() || userId.length > 256) {
    throw new Error("User must contain 1 to 256 characters.");
  }
  if (!tenantId.trim() || tenantId.length > 256) {
    throw new Error("Tenant must contain 1 to 256 characters.");
  }
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL_SECONDS) {
    throw new Error(`Expiry must be an integer between 1 and ${MAX_TTL_SECONDS} seconds.`);
  }

  const key = await importPKCS8(privateKeyPem, "RS256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    tenant_id: tenantId,
    roles: ["member"],
    scope: "mcp:read mcp:write",
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setSubject(userId)
    .setIssuer(config.auth.issuer)
    .setAudience(config.auth.audience)
    .setIssuedAt(now)
    .setExpirationTime(now + ttl)
    .sign(key);
}

function cliOptions(argv: string[]): LocalRsaTokenOptions {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const match = /^--(user|tenant|expires)(?:=(.*))?$/.exec(arg ?? "");
    if (!match) throw new Error(`Unknown argument: ${arg}`);
    const value = match[2] ?? argv[++i];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for --${match[1]}.`);
    values.set(match[1]!, value);
  }
  const expiresInSeconds = values.has("expires") ? Number(values.get("expires")) : undefined;
  return {
    ...(values.has("user") ? { userId: values.get("user") } : {}),
    ...(values.has("tenant") ? { tenantId: values.get("tenant") } : {}),
    ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const options = cliOptions(process.argv.slice(2));
  const keyPath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../.local-keys/local-jwt-private.pem",
  );
  const privateKeyPem = await readFile(keyPath, "utf8");
  const token = await mintLocalRsaToken(config, privateKeyPem, options);
  process.stdout.write(`${token}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Failed to mint local RSA token."}\n`,
    );
    process.exitCode = 1;
  });
}
