import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { randomUUID } from "node:crypto";

import { SERVICE_NAME, SERVICE_VERSION } from "../config/constants.js";
import { getRequestContext } from "../logging/index.js";
import type { Principal } from "../types/principal.js";
import { executeTool } from "../tools/executor.js";
import { tools } from "../tools/index.js";
import type { ToolContext } from "../tools/types.js";
import type { ToolDefinition } from "../tools/types.js";

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Reads the Principal that our authentication middleware attached to the
 * AuthInfo.extra bag. Anything that does not match the expected shape is
 * treated as unauthenticated (fail closed).
 */
function readPrincipal(authInfo: AuthInfo | undefined): Principal | undefined {
  const candidate = authInfo?.extra?.principal;
  if (!candidate || typeof candidate !== "object") return undefined;
  const value = candidate as Record<string, unknown>;
  if (typeof value.userId !== "string" || typeof value.tenantId !== "string") return undefined;
  if (typeof value.tokenExpiresAt !== "number") return undefined;
  if (
    !isStringArray(value.roles) ||
    !isStringArray(value.scopes) ||
    !isStringArray(value.permissions)
  ) {
    return undefined;
  }
  return candidate as Principal;
}

function readString(bag: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = bag?.[key];
  return typeof value === "string" ? value : undefined;
}

export type ToolContextResolver = (authInfo: AuthInfo | undefined) => ToolContext | undefined;

export function annotationsForTool(tool: ToolDefinition) {
  return {
    readOnlyHint: tool.access === "read",
    destructiveHint: tool.access === "write",
    idempotentHint: tool.access === "read",
    openWorldHint: tool.openWorldHint ?? false,
  };
}

function resolveHttpToolContext(authInfo: AuthInfo | undefined): ToolContext | undefined {
  const principal = readPrincipal(authInfo);
  if (!principal) return undefined;

  const bag = authInfo?.extra as Record<string, unknown> | undefined;
  const requestId = getRequestContext()?.requestId ?? readString(bag, "requestId") ?? randomUUID();
  const ip = readString(bag, "ip");
  const userAgent = readString(bag, "userAgent");
  return {
    principal,
    requestId,
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
  };
}

/**
 * Creates a fresh MCP server instance. Each streamable HTTP session gets its
 * own instance so concurrent authenticated clients are fully isolated.
 */
export function createMcpServer(
  resolveToolContext: ToolContextResolver = resolveHttpToolContext,
): McpServer {
  const server = new McpServer({ name: SERVICE_NAME, version: SERVICE_VERSION });

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: annotationsForTool(tool),
      },
      async (args, extra) => {
        const ctx = resolveToolContext(extra.authInfo);
        if (!ctx) {
          return {
            content: [{ type: "text", text: "Authentication is required." }],
            isError: true,
          };
        }
        return executeTool({ tool, rawInput: args, ctx });
      },
    );
  }

  return server;
}
