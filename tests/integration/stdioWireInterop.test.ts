import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mintDevToken } from "../../src/auth/devToken.js";
import { loadConfig, setConfig, type Config } from "../../src/config/index.js";
import { Invoice } from "../../src/models/invoice.js";
import { User } from "../../src/models/user.js";
import { startTestDatabase, stopTestDatabase } from "../helpers/db.js";
import { makeTestEnv } from "../helpers/env.js";

interface JsonRpcMessage {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface WireProcess {
  child: ChildProcess;
  stdout: string;
  stderr: string;
  messages: JsonRpcMessage[];
  request(id: number, method: string, params: Record<string, unknown>): Promise<JsonRpcMessage>;
  notify(method: string, params?: Record<string, unknown>): void;
  finish(): Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

const RESPONSE_TIMEOUT_MS = 10_000;

function startWireProcess(env: Record<string, string | undefined>): WireProcess {
  const child = spawn(process.execPath, ["--import", "tsx", "src/stdio.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  let inputBuffer = "";
  let parseFailure: Error | undefined;
  const messages: JsonRpcMessage[] = [];
  const pending = new Map<
    number,
    { resolve: (message: JsonRpcMessage) => void; reject: (error: Error) => void }
  >();

  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdout += chunk;
    inputBuffer += chunk;
    while (inputBuffer.includes("\n")) {
      const separator = inputBuffer.indexOf("\n");
      const line = inputBuffer.slice(0, separator).replace(/\r$/, "");
      inputBuffer = inputBuffer.slice(separator + 1);
      if (!line) continue;
      try {
        const message = JSON.parse(line) as JsonRpcMessage;
        if (message.jsonrpc !== "2.0") throw new Error("stdout contained a non-MCP JSON-RPC frame");
        messages.push(message);
        if (typeof message.id === "number") pending.get(message.id)?.resolve(message);
      } catch (error) {
        parseFailure = error instanceof Error ? error : new Error("Invalid stdout frame");
        for (const waiter of pending.values()) waiter.reject(parseFailure);
        pending.clear();
      }
    }
  });
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });

  return {
    child,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    messages,
    request(id, method, params) {
      if (parseFailure) return Promise.reject(parseFailure);
      if (!child.stdin?.writable) return Promise.reject(new Error("stdio process is not writable"));
      return new Promise<JsonRpcMessage>((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Timed out waiting for JSON-RPC response ${id} (${method})`));
        }, RESPONSE_TIMEOUT_MS);
        pending.set(id, {
          resolve: (message) => {
            clearTimeout(timeout);
            pending.delete(id);
            resolve(message);
          },
          reject: (error) => {
            clearTimeout(timeout);
            pending.delete(id);
            reject(error);
          },
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    notify(method, params = {}) {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    async finish() {
      const closed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
      child.stdin?.end();
      const [code, signal] = await closed;
      return { code, signal };
    },
  };
}

function testEnvironment(config: Config, accessToken: string): Record<string, string | undefined> {
  return {
    ...makeTestEnv({
      MONGODB_URI: config.mongodb.uri,
      MONGODB_DB_NAME: config.mongodb.dbName,
    }),
    MCP_STDIO_ACCESS_TOKEN: accessToken,
  };
}

describe("independent stdio MCP client", () => {
  let config: Config;

  beforeAll(async () => {
    const mongoUri = await startTestDatabase();
    config = loadConfig(makeTestEnv({ MONGODB_URI: mongoUri, MONGODB_DB_NAME: "bai_mcp_test" }));
    setConfig(config);
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  it("uses native JSON-RPC lines for initialize, initialized, tools/list, tools/call, and clean exit", async () => {
    const accessToken = await mintDevToken(config, {
      userId: "stdio-wire-user",
      tenantId: "stdio-wire-tenant",
      roles: ["analyst"],
      scopes: [],
    });
    const env = testEnvironment(config, accessToken);
    env.LOG_LEVEL = "info";
    const client = startWireProcess(env);

    const initialize = await client.request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "native-stdio-wire-client", version: "1.0.0" },
    });
    expect(initialize).toMatchObject({ jsonrpc: "2.0", id: 1 });
    expect(initialize.result?.protocolVersion).toBe("2025-11-25");
    expect(initialize.error).toBeUndefined();

    client.notify("notifications/initialized");
    const listed = await client.request(2, "tools/list", {});
    expect(listed).toMatchObject({ jsonrpc: "2.0", id: 2 });
    const tools = listed.result?.tools as Array<{ name: string }>;
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["get_user_profile", "create_invoice"]),
    );

    const profile = await client.request(3, "tools/call", {
      name: "get_user_profile",
      arguments: {},
    });
    const profileResult = profile.result as {
      isError: boolean;
      content: Array<{ text: string }>;
    };
    expect(profileResult.isError).not.toBe(true);
    expect(JSON.parse(profileResult.content[0]?.text ?? "")).toMatchObject({
      id: "stdio-wire-user",
      tenantId: "stdio-wire-tenant",
    });

    const created = await client.request(4, "tools/call", {
      name: "create_invoice",
      arguments: {
        customerName: "Wire Test",
        description: "Native stdio request",
        lineItems: [{ description: "Work", quantity: 1, unitPrice: "33.75" }],
      },
    });
    const createResult = created.result as {
      isError: boolean;
      structuredContent: { id: string; totalAmount: string };
    };
    expect(createResult.isError).not.toBe(true);
    expect(createResult.structuredContent.totalAmount).toBe("33.75");
    expect(
      await User.countDocuments({ tenantId: "stdio-wire-tenant", externalId: "stdio-wire-user" }),
    ).toBe(1);
    expect(
      await Invoice.countDocuments({ tenantId: "stdio-wire-tenant", userId: "stdio-wire-user" }),
    ).toBe(1);

    const exit = await client.finish();
    expect(exit).toEqual({ code: 0, signal: null });
    expect(client.stdout.endsWith("\n")).toBe(true);
    expect(client.stdout.trim().split("\n")).toHaveLength(4);
    expect(client.messages).toHaveLength(4);
    expect(client.messages.every((message) => message.jsonrpc === "2.0")).toBe(true);
    expect(client.stderr).toContain("MCP stdio server ready");
    expect(client.stderr).not.toContain(accessToken);
  });

  it.each([
    ["invalid", "not-a-valid-signed-token"],
    ["expired", "expired"],
  ])("rejects an %s stdio token without writing to protocol stdout", async (kind, tokenValue) => {
    const accessToken =
      tokenValue === "expired"
        ? await mintDevToken(config, {
            userId: `stdio-${kind}`,
            tenantId: "stdio-wire-tenant",
            roles: ["analyst"],
            scopes: [],
            expiresInSeconds: -180,
          })
        : tokenValue;
    const child = startWireProcess(testEnvironment(config, accessToken));
    const exit = await child.finish();

    expect(exit.code).toBe(1);
    expect(child.stdout).toBe("");
    expect(child.stderr).toContain("MCP stdio server failed to start");
    expect(child.stderr).not.toContain(accessToken);
  });
});
