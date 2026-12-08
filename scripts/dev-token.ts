import "dotenv/config";

import { mintDevToken } from "../src/auth/devToken.js";
import { loadConfig } from "../src/config/index.js";

function arg(name: string, fallback?: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = process.argv.find((value) => value.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  if (index !== -1) return process.argv[index + 1];
  return fallback;
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.auth.mode !== "dev") {
    console.error("dev:token requires AUTH_MODE=dev (never use this in production).");
    process.exit(1);
  }

  const token = await mintDevToken(config, {
    userId: arg("user", "demo-user") as string,
    tenantId: arg("tenant", "demo-tenant") as string,
    roles: (arg("roles", "member") as string).split(","),
    scopes: (arg("scopes", "mcp:read,mcp:write") as string).split(","),
    email: arg("email", "demo@example.com"),
    displayName: arg("name", "Demo User"),
    expiresInSeconds: Number(arg("ttl", "900")),
  });

  process.stdout.write(`${token}\n`);
}

main().catch((error: unknown) => {
  console.error("Failed to mint dev token:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
