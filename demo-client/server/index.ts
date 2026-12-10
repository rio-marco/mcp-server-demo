import "dotenv/config";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { ConfirmationStore } from "./confirmation.js";
import { McpCredentialProvider } from "./credential.js";
import { planToolCall } from "./localToolPlanner.js";
import { jsonSchemaToZod, requiresConfirmation } from "./schema.js";

const port = Number(process.env.PORT ?? 3100),
  origin = process.env.FRONTEND_ORIGIN ?? "http://127.0.0.1:5173";
export const app = express();
app.disable("x-powered-by");
app.use(cors({ origin, credentials: true }));
app.use(express.json({ limit: "16kb" }));
app.use(rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: true, legacyHeaders: false }));
type Conn = {
  id: string;
  name: string;
  url: string;
  client?: Client;
  transport?: StreamableHTTPClientTransport;
  tools: Tool[];
  status: "connected" | "disconnected" | "error";
};
const connections = new Map<string, Map<string, Conn>>();
const plans = new ConfirmationStore<{
  connectionId: string;
  tool: Tool;
  args: Record<string, unknown>;
}>();
const sessions = new Set<string>();
const MAX_CONNECT_ATTEMPTS = 2;
const REQUEST_TIMEOUT_MS = 12_000;
type SafeLogFields = Record<string, string | number | boolean | undefined>;
const diagnosticLogsEnabled =
  process.env.NODE_ENV !== "test" || process.env.MCP_LOG_EVENTS === "true";
function logEvent(event: string, fields: SafeLogFields = {}) {
  if (!diagnosticLogsEnabled) return;
  process.stdout.write(`${JSON.stringify({ event, ...fields })}\n`);
}
const credentialProvider = new McpCredentialProvider((event) => {
  const { event: credentialEvent, ...fields } = event;
  logEvent(credentialEvent, fields);
});
const sensitiveValues = new Set<string>();
function trackSensitive(value: string | undefined) {
  if (value?.trim()) sensitiveValues.add(value);
}
for (const name of [
  "OPENAI_API_KEY",
  "MCP_ACCESS_TOKEN",
  "MCP_JWT_PRIVATE_KEY_PATH",
]) trackSensitive(process.env[name]);
function sid(req: express.Request, res: express.Response) {
  let id = req.headers.cookie
    ?.split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith("demo_sid="))
    ?.slice(9);
  if (!id || !sessions.has(id)) {
    id = randomBytes(32).toString("base64url");
    sessions.add(id);
    res.cookie("demo_sid", id, {
      httpOnly: true,
      sameSite: "strict",
      secure: origin.startsWith("https:"),
      path: "/",
      maxAge: 3_600_000,
    });
  }
  if (!connections.has(id)) connections.set(id, new Map());
  return id;
}
function publicConn(c: Conn) {
  return {
    id: c.id,
    name: c.name,
    url: c.url,
    status: c.status,
    tools: c.tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
  };
}
export function safeError(e: unknown) {
  let m = e instanceof Error ? e.message : "Unexpected service error";
  const secrets = [
    ...sensitiveValues,
    process.env.OPENAI_API_KEY,
    process.env.MCP_ACCESS_TOKEN,
  ].filter((v): v is string => Boolean(v?.trim()));
  for (const secret of secrets) m = m.replaceAll(secret, "[REDACTED]");
  m = m.replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]");
  m = m.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  m = m.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+/g, "[REDACTED]");
  if (/401|unauthorized|invalid token|authentication/i.test(m))
    return "MCP authentication failed. Check the configured demo access credential.";
  if (/fetch|connect|timeout|ECONN|ENOTFOUND/i.test(m))
    return "Could not connect to the MCP server. Check its URL and availability.";
  return m.slice(0, 240);
}
export function serverErrorCode(e: unknown): string | undefined {
  const message = e instanceof Error ? e.message : String(e);
  const jsonCode = /"code"\s*:\s*"([A-Z][A-Z0-9_]+)"/.exec(message)?.[1];
  if (jsonCode) return jsonCode;
  return /\b(TOKEN_EXPIRED|INVALID_TOKEN|UNAUTHORIZED|FORBIDDEN|SESSION_NOT_FOUND)\b/.exec(
    message,
  )?.[1];
}
function validateUrl(raw: string) {
  const u = new URL(raw);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw Error("MCP URL must use HTTP(S), without embedded credentials.");
  const allow = (process.env.MCP_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (allow.length && !allow.includes(u.hostname.toLowerCase()))
    throw Error("MCP host is not in MCP_ALLOWED_HOSTS.");
  if (
    (isIP(u.hostname) || ["localhost", "::1"].includes(u.hostname)) &&
    process.env.ALLOW_PRIVATE_MCP_HOSTS !== "true"
  )
    throw Error("Private/local MCP hosts are disabled.");
  return u;
}
type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
function authenticatedFetch(): FetchLike {
  return async (input, init) => {
    const authorization = await credentialProvider.getAuthorizationHeader();
    if (!authorization) {
      throw new Error("MCP access credential is not configured on the demo backend.");
    }
    const headers = new Headers(init?.headers);
    headers.set("Authorization", authorization);
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return fetch(input, { ...init, headers, redirect: "error", signal });
  };
}
async function disposeConnection(
  client: Client | undefined,
  transport: StreamableHTTPClientTransport | undefined,
) {
  await transport?.close().catch(() => {});
  await client?.close().catch(() => {});
}
async function openConnection(url: string) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: authenticatedFetch(),
  });
  const client = new Client({ name: "universal-mcp-demo-client", version: "1.0.0" });
  try {
    await client.connect(transport);
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return { client, transport, tools };
  } catch (error) {
    await disposeConnection(client, transport);
    throw error;
  }
}
async function close(c: Conn) {
  const client = c.client;
  const transport = c.transport;
  c.client = undefined;
  c.transport = undefined;
  c.status = "disconnected";
  c.tools = [];
  await disposeConnection(client, transport);
}
const idSchema = z.string().min(1).max(100),
  promptSchema = z
    .object({
      connectionId: idSchema.optional(),
      prompt: z.string().trim().min(3).max(2000),
      values: z.record(z.string(), z.unknown()).optional(),
    })
    .strict();
app.get("/api/status", (req, res) => {
  const s = sid(req, res),
    cs = [...(connections.get(s)?.values() ?? [])];
  res.json({
    connections: cs.map(publicConn),
    planner: "local",
  });
});
app.post("/api/connections", (req, res) => {
  const s = sid(req, res);
  const b = z
    .object({
      name: z.string().trim().min(1).max(80),
      url: z.string().url(),
    })
    .strict()
    .safeParse(req.body);
  if (!b.success) return res.status(400).json({ error: "Invalid connection details." });
  try {
    validateUrl(b.data.url);
  } catch (e) {
    return res.status(400).json({ error: safeError(e) });
  }
  if (!credentialProvider.hasConfiguredCredential()) {
    return res.status(400).json({
      error:
        "MCP access credential is not configured on the demo backend. Configure a server-side access token or JWT signing key.",
    });
  }
  const c: Conn = {
    id: randomBytes(16).toString("hex"),
    name: b.data.name,
    url: b.data.url,
    status: "disconnected",
    tools: [],
  };
  connections.get(s)!.set(c.id, c);
  res.status(201).json(publicConn(c));
});
app.post("/api/connections/:id/connect", async (req, res) => {
  const cs = connections.get(sid(req, res))!,
    c = cs.get(req.params.id);
  if (!c) return res.status(404).json({ error: "Connection not found." });
  try {
    validateUrl(c.url);
    if (!credentialProvider.hasConfiguredCredential()) {
      return res
        .status(400)
        .json({ error: "MCP access credential is not configured on the demo backend." });
    }
  } catch (e) {
    return res.status(400).json({ error: safeError(e) });
  }

  await close(c);
  for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      credentialProvider.invalidate();
      logEvent("mcp_token_refresh_triggered", { connectionId: c.id, attempt });
    }
    logEvent("mcp_connection_attempt", { connectionId: c.id, attempt });
    try {
      // Validate/configure the credential before opening a transport. The
      // transport also requests a fresh header for every HTTP request.
      const authorization = await credentialProvider.getAuthorizationHeader();
      if (!authorization) {
        return res
          .status(400)
          .json({ error: "MCP access credential is not configured on the demo backend." });
      }
      const opened = await openConnection(c.url);
      c.client = opened.client;
      c.transport = opened.transport;
      c.tools = opened.tools;
      c.status = "connected";
      logEvent("mcp_connection_succeeded", { connectionId: c.id, attempt });
      return res.json(publicConn(c));
    } catch (e) {
      const code = serverErrorCode(e);
      logEvent("mcp_connection_failed", {
        connectionId: c.id,
        attempt,
        code: code ?? "UNKNOWN",
      });
      if (
        code === "TOKEN_EXPIRED" &&
        attempt < MAX_CONNECT_ATTEMPTS &&
        credentialProvider.canMintTokens()
      ) {
        continue;
      }
      c.status = "error";
      return res.status(502).json({ error: safeError(e) });
    }
  }
  c.status = "error";
  return res.status(502).json({ error: "Could not connect to the MCP server." });
});
app.post("/api/connections/:id/disconnect", async (req, res) => {
  const c = connections.get(sid(req, res))?.get(req.params.id);
  if (!c) return res.status(404).json({ error: "Connection not found." });
  await close(c);
  res.json(publicConn(c));
});
app.delete("/api/connections/:id", async (req, res) => {
  const cs = connections.get(sid(req, res))!,
    c = cs.get(req.params.id);
  if (!c) return res.status(404).json({ error: "Connection not found." });
  await close(c);
  cs.delete(c.id);
  res.json({ removed: true });
});
app.post("/api/connections/:id/tools/refresh", async (req, res) => {
  const c = connections.get(sid(req, res))?.get(req.params.id);
  if (!c?.client) return res.status(409).json({ error: "Connect to this server first." });
  try {
    const refreshed: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await c.client.listTools(cursor ? { cursor } : undefined);
      refreshed.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    c.tools = refreshed;
    res.json(publicConn(c));
  } catch (e) {
    res.status(502).json({ error: safeError(e) });
  }
});
app.post("/api/plan", (req, res) => {
  const session = sid(req, res);
  const body = promptSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: "Invalid prompt request." });
  const { connectionId, prompt, values } = body.data;
  const sessionConnections = connections.get(session);
  let c = connectionId ? sessionConnections?.get(connectionId) : undefined;
  if (!connectionId) {
    const connected = [...(sessionConnections?.values() ?? [])].filter(
      (candidate) => candidate.client && candidate.status === "connected",
    );
    if (connected.length > 1)
      return res
        .status(409)
        .json({ error: "Multiple MCP servers are connected. Specify a connectionId." });
    c = connected[0];
  }
  if (!c?.client || c.status !== "connected")
    return res.status(409).json({ error: "Connect to the selected MCP server first." });

  const result = planToolCall(prompt, c.tools, {
    overrides: values,
    isWriteTool: requiresConfirmation,
  });

  if (!result.matched) {
    return res.json({
      clarificationRequired: true,
      clarification: result.clarification ?? "Please clarify your request.",
      ambiguous: result.ambiguous,
      candidates: result.candidates,
    });
  }

  const tool = c.tools.find((candidate) => candidate.name === result.toolName);
  if (!tool) return res.status(409).json({ error: "The selected tool is no longer available." });

  const inputSchema = (tool.inputSchema ?? {
    type: "object",
    properties: {},
  }) as Record<string, unknown>;
  const declaredProperties =
    inputSchema.properties &&
    typeof inputSchema.properties === "object" &&
    !Array.isArray(inputSchema.properties)
      ? (inputSchema.properties as Record<string, unknown>)
      : {};
  if (values) {
    const unknownKeys = Object.keys(values).filter((key) => !Object.hasOwn(declaredProperties, key));
    if (unknownKeys.length)
      return res
        .status(400)
        .json({ error: `Unsupported argument field(s): ${unknownKeys.join(", ")}.` });
  }

  const write = requiresConfirmation(tool);
  const preview = {
    connectionId: c.id,
    matched: true as const,
    tool: {
      name: tool.name,
      description: tool.description ?? tool.title ?? "",
      access: write ? "write" : "read",
      inputSchema,
    },
    arguments: result.arguments,
    explanation: result.explanation,
    confidence: result.confidence,
    missingFields: result.missingFields,
    unsupportedFields: result.unsupportedFields,
    invalidFields: result.invalidFields,
    requiresConfirmation: write,
    candidates: result.candidates,
  };

  if (result.missingFields.length || result.invalidFields.length)
    return res.json({ ...preview, canExecute: false });

  const schema = jsonSchemaToZod(inputSchema);
  const validated = schema.safeParse(result.arguments);
  if (!validated.success)
    return res.status(400).json({ error: "Proposed arguments do not match the discovered tool schema." });

  const planId = plans.issue(
    session,
    { connectionId: c.id, tool, args: validated.data as Record<string, unknown> },
    write,
  );
  return res.json({ ...preview, planId, arguments: validated.data, canExecute: true });
});
app.post("/api/manual-plan", (req, res) => {
  const session = sid(req, res);
  const b = z
    .object({
      connectionId: idSchema,
      toolName: z.string().min(1),
      arguments: z.record(z.string(), z.unknown()),
    })
    .strict()
    .safeParse(req.body);
  if (!b.success) return res.status(400).json({ error: "Invalid manual tool request." });
  const c = connections.get(session)?.get(b.data.connectionId),
    tool = c?.tools.find((t) => t.name === b.data.toolName);
  if (!c?.client || !tool) return res.status(400).json({ error: "Selected tool is unavailable." });
  // Manual mode uses the generic confirmation preview; no Coinremitter-specific form fields.
  const checked = jsonSchemaToZod(
    (tool.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
  ).safeParse(b.data.arguments);
  if (!checked.success)
    return res.status(400).json({ error: "Arguments do not match the discovered tool schema." });
  const write = requiresConfirmation(tool);
  const inputSchema = (tool.inputSchema ?? {
    type: "object",
    properties: {},
  }) as Record<string, unknown>;
  const planId = plans.issue(
    session,
    { connectionId: c.id, tool, args: checked.data as Record<string, unknown> },
    write,
  );
  res.json({
    planId,
    connectionId: c.id,
    matched: true,
    tool: {
      name: tool.name,
      description: tool.description ?? tool.title ?? "",
      access: write ? "write" : "read",
      inputSchema,
    },
    arguments: checked.data,
    explanation: `Selected ${tool.name} through the manual tool selector.`,
    confidence: 1,
    missingFields: [],
    unsupportedFields: [],
    invalidFields: [],
    requiresConfirmation: write,
    canExecute: true,
    candidates: [],
  });
});
app.post("/api/execute", async (req, res) => {
  const session = sid(req, res),
    b = z
      .object({ planId: z.string().min(40).max(64), confirmed: z.boolean().optional() })
      .strict()
      .safeParse(req.body);
  if (!b.success) return res.status(400).json({ error: "Invalid execution request." });
  const plan = plans.consume(session, b.data.planId, b.data.confirmed === true);
  if (!plan)
    return res
      .status(409)
      .json({ error: "Confirmation expired, missing, or already used. Submit the request again." });
  const c = connections.get(session)?.get(plan.connectionId);
  if (!c?.client || c.status !== "connected")
    return res.status(409).json({ error: "MCP connection is unavailable." });
  const tool = c.tools.find((candidate) => candidate.name === plan.tool.name);
  if (!tool)
    return res
      .status(409)
      .json({ error: "The planned tool is no longer available on this connection." });
  const validated = jsonSchemaToZod(
    (tool.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
  ).safeParse(plan.args);
  if (!validated.success)
    return res
      .status(409)
      .json({ error: "The planned arguments no longer match the discovered tool schema." });
  try {
    const result = (await c.client.callTool({
      name: tool.name,
      arguments: validated.data as Record<string, unknown>,
    })) as CallToolResult;
    res.json({ connectionId: c.id, serverName: c.name, toolName: tool.name, result });
  } catch (e) {
    res.status(502).json({ error: safeError(e) });
  }
});
app.post("/api/plans/:planId/cancel", (req, res) => {
  const session = sid(req, res);
  const parsed = z
    .string()
    .min(40)
    .max(64)
    .safeParse(req.params.planId);
  if (!parsed.success) return res.status(400).json({ error: "Invalid plan identifier." });

  const result = plans.cancel(session, parsed.data);
  if (result === "cancelled" || result === "already-cancelled")
    return res.json({ cancelled: true, alreadyCancelled: result === "already-cancelled" });
  if (result === "foreign")
    return res.status(403).json({ error: "This plan belongs to another browser session." });
  if (result === "expired")
    return res.status(410).json({ error: "This plan has expired and cannot be cancelled." });
  return res.status(404).json({ error: "Plan not found." });
});
app.use((e: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
  res.status(400).json({ error: safeError(e) }),
);
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  app.listen(port, "0.0.0.0", () => process.stdout.write(`Demo backend listening on ${port}\n`));
