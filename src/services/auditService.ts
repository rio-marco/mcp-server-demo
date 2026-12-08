import { getLogger } from "../logging/index.js";
import { AuditLog, type AuditOutcome } from "../models/auditLog.js";
import type { Principal } from "../types/principal.js";
import { redactSensitive } from "../utils/serialize.js";

export interface AuditEvent {
  requestId: string;
  principal?: Principal;
  action: string;
  outcome: AuditOutcome;
  tool?: string;
  resource?: string;
  ip?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Persists an audit record and emits a structured audit log line. Metadata is
 * sanitized and the raw access token is never included. Failures to write the
 * audit record are logged but do not break the request.
 */
export async function recordAudit(event: AuditEvent): Promise<void> {
  const logger = getLogger();
  const metadata =
    event.metadata !== undefined
      ? (redactSensitive(event.metadata) as Record<string, unknown>)
      : undefined;

  logger.info(
    {
      event: "audit",
      requestId: event.requestId,
      action: event.action,
      outcome: event.outcome,
      tool: event.tool,
      tenantId: event.principal?.tenantId,
      userId: event.principal?.userId,
    },
    "audit event",
  );

  try {
    await AuditLog.create({
      requestId: event.requestId,
      ...(event.principal?.tenantId ? { tenantId: event.principal.tenantId } : {}),
      ...(event.principal?.userId ? { userId: event.principal.userId } : {}),
      action: event.action,
      outcome: event.outcome,
      ...(event.tool ? { tool: event.tool } : {}),
      ...(event.resource ? { resource: event.resource } : {}),
      ...(event.ip ? { ip: event.ip.slice(0, 128) } : {}),
      ...(event.userAgent ? { userAgent: event.userAgent.slice(0, 512) } : {}),
      ...(metadata ? { metadata } : {}),
    });
  } catch (error) {
    logger.error(
      {
        event: "audit_write_failed",
        requestId: event.requestId,
        errorType: error instanceof Error ? error.name : typeof error,
      },
      "Failed to persist audit log",
    );
  }
}
