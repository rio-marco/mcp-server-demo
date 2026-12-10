import type { Logger } from "pino";

export type StartupStage =
  "configuration" | "database-connection" | "database-indexes" | "http-setup" | "http-listen";

export interface StartupFailureDetails {
  stage: StartupStage;
  errorName: string;
  message: string;
}

const MAX_MESSAGE_LENGTH = 500;

export function startupFailureDetails(
  stage: StartupStage,
  error: unknown,
  env: Record<string, string | undefined> = process.env,
): StartupFailureDetails {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  let message = error instanceof Error ? error.message : "An unknown error occurred.";

  // Remove values likely to be present in driver/configuration error text before
  // it reaches either Pino or stderr. Do not log the environment itself.
  const sensitiveValues = Object.entries(env)
    .filter(([name, value]) => value && /(?:URI|TOKEN|SECRET|PASSWORD|KEY)/i.test(name))
    .map(([, value]) => value as string)
    .sort((a, b) => b.length - a.length);
  for (const value of sensitiveValues) {
    message = message.replaceAll(value, "[REDACTED]");
  }

  message = message
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi,
      "[PRIVATE KEY REDACTED]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[JWT REDACTED]")
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, "[MONGODB URI REDACTED]")
    .replace(/\b(https?):\/\/[^/@\s]+:[^/@\s]+@/gi, "$1://[CREDENTIALS REDACTED]@")
    .replace(
      /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|private[_-]?key)\s*[=:]\s*)[^\s,;"']+/gi,
      "$1[REDACTED]",
    )
    .replace(/(received\s+")[^"]*(")/gi, "$1[REDACTED]$2")
    .replace(/[\r\n\t]+/g, " ")
    .trim();

  if (!message) message = "An unknown startup error occurred.";
  if (message.length > MAX_MESSAGE_LENGTH) message = `${message.slice(0, MAX_MESSAGE_LENGTH)}…`;

  return {
    stage,
    errorName: /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(errorName) ? errorName : "Error",
    message,
  };
}

export function reportStartupFailure(
  stage: StartupStage,
  error: unknown,
  logger?: Logger,
): StartupFailureDetails {
  const details = startupFailureDetails(stage, error);
  const fields = {
    event: "startup_failure",
    stage: details.stage,
    errorName: details.errorName,
    errorMessage: details.message,
  };

  if (logger) {
    logger.fatal(fields, "Fatal startup error");
  } else {
    process.stderr.write(`${JSON.stringify(fields)}\n`);
  }
  return details;
}
