import type { z } from "zod";

import type { AccessMode, Permission, Principal } from "../types/principal.js";
import { AppError } from "../utils/errors.js";

export interface ToolContext {
  principal: Principal;
  requestId: string;
  ip?: string;
  userAgent?: string;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  access: AccessMode;
  openWorldHint?: boolean;
  requiredPermission: Permission;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
  execute(rawInput: unknown, ctx: ToolContext): Promise<Record<string, unknown>>;
}

interface DefineToolConfig<I extends z.ZodType, O extends z.ZodType> {
  name: string;
  title: string;
  description: string;
  access: AccessMode;
  openWorldHint?: boolean;
  requiredPermission: Permission;
  inputSchema: I;
  outputSchema: O;
  handler: (input: z.infer<I>, ctx: ToolContext) => Promise<z.infer<O>>;
}

export function toValidationError(error: z.ZodError): AppError {
  return new AppError("VALIDATION_ERROR", {
    message: "The tool input is invalid.",
    details: error.issues.map((issue) => ({
      path: issue.path.map((segment) => String(segment)).join("."),
      message: issue.message,
    })),
  });
}

/**
 * Wraps a tool implementation with strict Zod validation on both input and
 * output. Unknown input properties are rejected by the individual schemas, so
 * identity-like parameters (e.g. userId) cannot be smuggled in.
 */
export function defineTool<I extends z.ZodType, O extends z.ZodType>(
  config: DefineToolConfig<I, O>,
): ToolDefinition {
  return {
    name: config.name,
    title: config.title,
    description: config.description,
    access: config.access,
    ...(config.openWorldHint !== undefined ? { openWorldHint: config.openWorldHint } : {}),
    requiredPermission: config.requiredPermission,
    inputSchema: config.inputSchema,
    outputSchema: config.outputSchema,
    async execute(rawInput, ctx) {
      const parsed = config.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) throw toValidationError(parsed.error);

      const output = await config.handler(parsed.data as z.infer<I>, ctx);
      const validated = config.outputSchema.safeParse(output);
      if (!validated.success) {
        throw new AppError("INTERNAL_ERROR", {
          message: "The tool produced an invalid response.",
          cause: validated.error,
        });
      }
      return validated.data as Record<string, unknown>;
    },
  };
}
