import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { authorizeToolCall } from "../authorization/index.js";
import { getLogger } from "../logging/index.js";
import { recordAuthzFailure, recordToolCall } from "../observability/metrics.js";
import { recordAudit } from "../services/auditService.js";
import { AppError, isAppError } from "../utils/errors.js";
import type { ToolContext, ToolDefinition } from "./types.js";

export interface ExecuteToolInput {
  tool: ToolDefinition;
  rawInput: unknown;
  ctx: ToolContext;
}

function toAppError(error: unknown): AppError {
  if (isAppError(error)) return error;
  return new AppError("INTERNAL_ERROR", { cause: error });
}

function errorResult(error: AppError): CallToolResult {
  const detailSuffix =
    error.code === "VALIDATION_ERROR" && error.details
      ? ` (${error.details.map((detail) => `${detail.path || "<root>"}: ${detail.message}`).join("; ")})`
      : "";
  return {
    content: [{ type: "text", text: `${error.publicMessage}${detailSuffix}` }],
    isError: true,
  };
}

/**
 * Single execution pipeline for every tool call: authorization -> validation +
 * handler -> audit. Errors are converted into safe MCP error results; internal
 * details never reach the client.
 */
let activeToolCalls = 0;
const idleWaiters = new Set<() => void>();

export async function waitForActiveToolCalls(timeoutMs: number): Promise<boolean> {
  if (activeToolCalls === 0) return true;
  let timer: NodeJS.Timeout | undefined;
  let complete!: () => void;
  const drained = new Promise<boolean>((resolve) => {
    complete = () => resolve(true);
    idleWaiters.add(complete);
  });
  const finished = await Promise.race([
    drained,
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (!finished) idleWaiters.delete(complete);
  return finished;
}

export async function executeTool(input: ExecuteToolInput): Promise<CallToolResult> {
  activeToolCalls += 1;
  try {
    return await executeToolInternal(input);
  } finally {
    activeToolCalls -= 1;
    if (activeToolCalls === 0) {
      for (const resolve of idleWaiters) resolve();
      idleWaiters.clear();
    }
  }
}

async function executeToolInternal({
  tool,
  rawInput,
  ctx,
}: ExecuteToolInput): Promise<CallToolResult> {
  const startedAt = Date.now();
  const logger = getLogger();
  const auditBase = {
    requestId: ctx.requestId,
    principal: ctx.principal,
    action: "tool_call",
    tool: tool.name,
    ...(ctx.ip ? { ip: ctx.ip } : {}),
    ...(ctx.userAgent ? { userAgent: ctx.userAgent } : {}),
  };

  try {
    authorizeToolCall(ctx.principal, {
      tool: tool.name,
      requiredPermission: tool.requiredPermission,
      access: tool.access,
    });
  } catch (error) {
    const appError = toAppError(error);
    const reason =
      appError.code === "TOKEN_EXPIRED"
        ? "token_expired"
        : appError.code === "FORBIDDEN"
          ? "permission_denied"
          : "other";
    recordAuthzFailure(reason);
    recordToolCall(tool.name, "denied", (Date.now() - startedAt) / 1000);
    logger.warn(
      {
        event: "tool_denied",
        tool: tool.name,
        code: appError.code,
        requestId: ctx.requestId,
        tenantId: ctx.principal.tenantId,
        userId: ctx.principal.userId,
      },
      "Tool call denied",
    );
    await recordAudit({ ...auditBase, outcome: "denied", metadata: { code: appError.code } });
    return errorResult(appError);
  }

  try {
    const structured = await tool.execute(rawInput, ctx);
    recordToolCall(tool.name, "success", (Date.now() - startedAt) / 1000);
    logger.info(
      {
        event: "tool_succeeded",
        tool: tool.name,
        requestId: ctx.requestId,
        tenantId: ctx.principal.tenantId,
        userId: ctx.principal.userId,
        durationMs: Date.now() - startedAt,
      },
      "Tool call succeeded",
    );
    await recordAudit({
      ...auditBase,
      outcome: "success",
      metadata: { durationMs: Date.now() - startedAt },
    });
    return {
      content: [{ type: "text", text: JSON.stringify(structured) }],
      structuredContent: structured,
    };
  } catch (error) {
    const appError = toAppError(error);
    recordToolCall(tool.name, "error", (Date.now() - startedAt) / 1000);
    if (appError.status >= 500) {
      logger.error(
        {
          event: "tool_failed",
          tool: tool.name,
          code: appError.code,
          requestId: ctx.requestId,
          tenantId: ctx.principal.tenantId,
          userId: ctx.principal.userId,
          durationMs: Date.now() - startedAt,
          errorType: error instanceof Error ? error.name : typeof error,
        },
        "Tool call failed",
      );
    } else {
      logger.warn(
        {
          event: "tool_failed",
          tool: tool.name,
          code: appError.code,
          requestId: ctx.requestId,
          tenantId: ctx.principal.tenantId,
          userId: ctx.principal.userId,
          durationMs: Date.now() - startedAt,
        },
        "Tool call failed",
      );
    }
    await recordAudit({
      ...auditBase,
      outcome: "error",
      metadata: { code: appError.code, durationMs: Date.now() - startedAt },
    });
    return errorResult(appError);
  }
}
