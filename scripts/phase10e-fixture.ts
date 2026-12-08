import "dotenv/config";

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { unlink, writeFile } from "node:fs/promises";
import { MongoMemoryServer } from "mongodb-memory-server";

import { createApp } from "../src/app.js";
import { mintDevToken } from "../src/auth/devToken.js";
import { loadConfig, setConfig } from "../src/config/index.js";
import { connectToDatabase, disconnectFromDatabase } from "../src/database/connection.js";
import { ensureIndexes } from "../src/database/indexes.js";

const runtimeFile = process.env.PHASE10E_RUNTIME_FILE ?? "/tmp/bai-mcp-phase10e-runtime.json";
const port = Number(process.env.PHASE10E_PORT ?? "8093");
const mongoPort = Number(process.env.PHASE10E_MONGO_PORT ?? "27189");

async function main(): Promise<void> {
  const mongo = await MongoMemoryServer.create({
    instance: { port: mongoPort, dbName: "phase10e_interop" },
  });
  const secret = randomBytes(48).toString("base64url");
  const endpoint = `http://127.0.0.1:${port}/mcp`;
  const config = loadConfig({
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: endpoint,
    MONGODB_URI: mongo.getUri("phase10e_interop"),
    MONGODB_DB_NAME: "phase10e_interop",
    AUTH_MODE: "dev",
    DEV_AUTH_JWT_SECRET: secret,
    DEV_AUTH_ISSUER: "phase10e-local-fixture",
    DEV_AUTH_AUDIENCE: endpoint,
    MCP_ALLOWED_HOSTS: "127.0.0.1,localhost",
    LOG_LEVEL: "silent",
  });
  setConfig(config);
  await connectToDatabase(config);
  await ensureIndexes(config);

  const principals = {
    alice: { userId: "phase10e-alice", tenantId: "phase10e-tenant-a", roles: ["analyst"] },
    bob: { userId: "phase10e-bob", tenantId: "phase10e-tenant-a", roles: ["analyst"] },
    tenantB: {
      userId: "phase10e-tenant-b-user",
      tenantId: "phase10e-tenant-b",
      roles: ["analyst"],
    },
    viewer: { userId: "phase10e-viewer", tenantId: "phase10e-tenant-a", roles: ["viewer"] },
  };
  const tokens = Object.fromEntries(
    await Promise.all(
      Object.entries(principals).map(async ([name, principal]) => [
        name,
        await mintDevToken(config, { ...principal, scopes: [], expiresInSeconds: 7200 }),
      ]),
    ),
  );
  const expiredToken = await mintDevToken(config, {
    ...principals.alice,
    scopes: [],
    expiresInSeconds: -60,
  });
  const stdioEnv = {
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: endpoint,
    AUTH_MODE: "dev",
    DEV_AUTH_JWT_SECRET: secret,
    DEV_AUTH_ISSUER: "phase10e-local-fixture",
    DEV_AUTH_AUDIENCE: endpoint,
    MONGODB_URI: config.mongodb.uri,
    MONGODB_DB_NAME: config.mongodb.dbName,
    MCP_STDIO_ACCESS_TOKEN: tokens.alice,
    LOG_LEVEL: "silent",
  };
  const runtime = {
    endpoint,
    tokens: { ...tokens, expired: expiredToken, invalid: "not-a-valid-jwt" },
    stdioEnv,
  };
  await writeFile(runtimeFile, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });

  const app = createApp({ config });
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  console.log(`Phase 10E fixture ready at ${endpoint}`);
  console.log(`Ephemeral client credentials: ${runtimeFile} (mode 0600)`);
  console.log("Ctrl-C stops the HTTP server and in-memory MongoDB.");

  let closing = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    server.close(() => {
      void (async () => {
        await (app.locals.mcpSessionManager as { closeAll(): Promise<void> }).closeAll();
        await disconnectFromDatabase();
        await mongo.stop();
        await unlink(runtimeFile).catch(() => undefined);
        process.exitCode = 0;
      })().catch(() => {
        process.exitCode = 1;
      });
    });
    server.closeAllConnections();
  };
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
}

main().catch(() => {
  process.stderr.write("Phase 10E fixture failed to start. Check local configuration.\n");
  process.exitCode = 1;
});
