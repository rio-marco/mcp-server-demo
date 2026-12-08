export type ErrorCode =
  | "CONFIGURATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "INVALID_TOKEN"
  | "TOKEN_EXPIRED"
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "SERVICE_UNAVAILABLE"
  | "SESSION_NOT_FOUND"
  | "TOOL_NOT_FOUND"
  | "OUTBOUND_BLOCKED"
  | "INTERNAL_ERROR";

const DEFAULT_STATUS: Record<ErrorCode, number> = {
  CONFIGURATION_ERROR: 500,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  INVALID_TOKEN: 401,
  TOKEN_EXPIRED: 401,
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  RATE_LIMITED: 429,
  PAYLOAD_TOO_LARGE: 413,
  SERVICE_UNAVAILABLE: 503,
  SESSION_NOT_FOUND: 404,
  TOOL_NOT_FOUND: 404,
  OUTBOUND_BLOCKED: 403,
  INTERNAL_ERROR: 500,
};

const DEFAULT_MESSAGE: Record<ErrorCode, string> = {
  CONFIGURATION_ERROR: "The server is misconfigured.",
  UNAUTHORIZED: "Authentication is required.",
  FORBIDDEN: "You are not allowed to perform this action.",
  INVALID_TOKEN: "The access token is invalid.",
  TOKEN_EXPIRED: "The access token has expired.",
  VALIDATION_ERROR: "The request is invalid.",
  NOT_FOUND: "The requested resource was not found.",
  RATE_LIMITED: "Too many requests. Please slow down.",
  PAYLOAD_TOO_LARGE: "The request body is too large.",
  SERVICE_UNAVAILABLE: "The service is temporarily unavailable.",
  SESSION_NOT_FOUND: "The MCP session is not valid.",
  TOOL_NOT_FOUND: "The requested tool does not exist.",
  OUTBOUND_BLOCKED: "The outbound request was blocked for security reasons.",
  INTERNAL_ERROR: "An unexpected error occurred.",
};

export interface FieldIssue {
  path: string;
  message: string;
}

export interface AppErrorOptions {
  message?: string;
  status?: number;
  details?: FieldIssue[];
  headers?: Record<string, string>;
  cause?: unknown;
}

/**
 * Application error carrying a stable, non-sensitive public code + message.
 * Internal details are never serialized to clients.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly publicMessage: string;
  readonly details?: FieldIssue[];
  readonly headers?: Record<string, string>;

  constructor(code: ErrorCode, options: AppErrorOptions = {}) {
    super(options.message ?? DEFAULT_MESSAGE[code], { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.status = options.status ?? DEFAULT_STATUS[code];
    this.publicMessage = options.message ?? DEFAULT_MESSAGE[code];
    if (options.details) this.details = options.details;
    if (options.headers) this.headers = options.headers;
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

export class ConfigurationError extends AppError {
  constructor(message: string) {
    super("CONFIGURATION_ERROR", { message: `Configuration error: ${message}` });
    this.name = "ConfigurationError";
  }
}

export function unauthorized(
  code: "UNAUTHORIZED" | "INVALID_TOKEN" | "TOKEN_EXPIRED" = "UNAUTHORIZED",
  message?: string,
  headers?: Record<string, string>,
): AppError {
  return new AppError(code, { message, headers });
}

export function forbidden(message?: string): AppError {
  return new AppError("FORBIDDEN", { message });
}

export function notFound(message?: string): AppError {
  return new AppError("NOT_FOUND", { message });
}
