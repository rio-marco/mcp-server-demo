import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import type { Config } from "../config/index.js";
import { getLogger } from "../logging/index.js";
import { metrics } from "../observability/metrics.js";
import { recordAudit } from "../services/auditService.js";
import type { Principal } from "../types/principal.js";
import { AppError } from "../utils/errors.js";
import { createMcpServer } from "./mcpServer.js";

export type AuthenticatedRequest = IncomingMessage & { auth?: AuthInfo; id?: string };

interface SessionRecord {
  id: string;
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  principal: Principal;
  principalKey: string;
  createdAt: number;
  lastSeenAt: number;
  /** Number of open server->client SSE streams (GET). */
  activeStreams: number;
}

function principalKey(principal: Principal): string {
  return `${principal.tenantId}\u0000${principal.userId}`;
}

function sameOwner(a: Principal, b: Principal): boolean {
  return a.userId === b.userId && a.tenantId === b.tenantId;
}

async function safeClose(
  transport: StreamableHTTPServerTransport,
  server: McpServer,
): Promise<void> {
  try {
    await transport.close();
  } catch {
    // already closed
  }
  try {
    await server.close();
  } catch {
    // already closed
  }
}

/**
 * Owns the lifecycle of Streamable HTTP sessions. Every session is bound to the
 * verified principal that initialized it, so a leaked session id cannot be used
 * by a different user or tenant. Sessions are capped per principal and globally,
 * reclaimed when their transport closes, and only reclaimed on idle timeout when
 * they have no active SSE streams.
 */
export class McpSessionManager {
  private readonly sessions = new Map<string, SessionRecord>();
  /** Active session count per principal. */
  private readonly activeByPrincipal = new Map<string, number>();
  /** In-flight initialize reservations per principal (not yet sessions). */
  private readonly reservationsByPrincipal = new Map<string, number>();
  private reservationCount = 0;
  private readonly activeRequestsByPrincipal = new Map<string, number>();
  private sweeper: NodeJS.Timeout | null = null;

  constructor(private readonly config: Config) {}

  get size(): number {
    return this.sessions.size;
  }

  /** Number of open server->client SSE streams for a session (observability). */
  activeStreamCount(sessionId: string): number {
    return this.sessions.get(sessionId)?.activeStreams ?? 0;
  }

  start(): void {
    if (this.sweeper) return;
    const interval = Math.min(
      60_000,
      Math.max(10_000, Math.floor(this.config.security.sessionTtlMs / 2)),
    );
    this.sweeper = setInterval(() => this.reapIdle(), interval);
    this.sweeper.unref?.();
  }

  private transportOptions(): Record<string, unknown> {
    const allowedOrigins = [
      ...this.config.security.corsAllowedOrigins,
      new URL(this.config.publicBaseUrl).origin,
    ];
    return { allowedOrigins, enableDnsRebindingProtection: true };
  }

  private activeFor(key: string): number {
    return this.activeByPrincipal.get(key) ?? 0;
  }

  private reservedFor(key: string): number {
    return this.reservationsByPrincipal.get(key) ?? 0;
  }

  private reserve(key: string): void {
    const perPrincipal = this.config.security.maxSessionsPerPrincipal;
    if (this.activeFor(key) + this.reservedFor(key) >= perPrincipal) {
      throw new AppError("RATE_LIMITED", {
        message: "Too many active MCP sessions for this user. Close a session and retry.",
      });
    }
    if (this.sessions.size + this.reservationCount >= this.config.security.maxSessions) {
      throw new AppError("RATE_LIMITED", {
        message: "The server has reached its MCP session limit. Retry later.",
      });
    }
    this.reservationsByPrincipal.set(key, this.reservedFor(key) + 1);
    this.reservationCount += 1;
  }

  private releaseReservation(key: string): void {
    const current = this.reservedFor(key);
    if (current <= 0) return;
    if (current === 1) this.reservationsByPrincipal.delete(key);
    else this.reservationsByPrincipal.set(key, current - 1);
    this.reservationCount = Math.max(0, this.reservationCount - 1);
  }

  private removeSession(sessionId: string): SessionRecord | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) return undefined;
    this.sessions.delete(sessionId);
    const remaining = this.activeFor(session.principalKey) - 1;
    if (remaining <= 0) this.activeByPrincipal.delete(session.principalKey);
    else this.activeByPrincipal.set(session.principalKey, remaining);
    metrics.mcpSessionsActive.set(this.sessions.size);
    return session;
  }

  async create(
    principal: Principal,
    req: AuthenticatedRequest,
    res: ServerResponse,
    parsedBody: unknown,
  ): Promise<void> {
    const logger = getLogger();
    const key = principalKey(principal);
    this.reserve(key);

    let reservationHeld = true;
    const releaseReservation = (): void => {
      if (!reservationHeld) return;
      reservationHeld = false;
      this.releaseReservation(key);
    };

    const server = createMcpServer();
    let sessionId: string | null = null;

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      ...this.transportOptions(),
      onsessioninitialized: (id) => {
        releaseReservation();
        sessionId = id;
        this.sessions.set(id, {
          id,
          transport,
          server,
          principal,
          principalKey: key,
          createdAt: Date.now(),
          lastSeenAt: Date.now(),
          activeStreams: 0,
        });
        this.activeByPrincipal.set(key, this.activeFor(key) + 1);
        metrics.mcpSessionsActive.set(this.sessions.size);
        logger.info(
          {
            event: "mcp_session_created",
            sessionId: id,
            tenantId: principal.tenantId,
            userId: principal.userId,
          },
          "MCP session created",
        );
      },
      onsessionclosed: (id) => {
        this.removeSession(id);
      },
    });
    transport.onerror = (error) => {
      logger.error(
        { event: "mcp_transport_error", sessionId: sessionId ?? undefined, errorType: error.name },
        "MCP transport error",
      );
    };
    transport.onclose = () => {
      if (!sessionId) return;
      if (this.removeSession(sessionId)) {
        logger.info(
          { event: "mcp_session_transport_closed", sessionId },
          "MCP session closed by transport",
        );
      }
    };

    await server.connect(transport);
    try {
      await transport.handleRequest(req, res, parsedBody);
    } catch (error) {
      releaseReservation();
      if (sessionId) {
        await this.close(sessionId);
      } else {
        await safeClose(transport, server);
      }
      throw error;
    } finally {
      // Initialize may fail without throwing (e.g. protocol/schema errors).
      if (!sessionId) {
        releaseReservation();
        await safeClose(transport, server);
      }
    }
  }

  private requireOwned(
    sessionId: string,
    principal: Principal,
    req: AuthenticatedRequest,
  ): SessionRecord {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new AppError("SESSION_NOT_FOUND", { message: "The MCP session is not valid." });
    }
    if (!sameOwner(session.principal, principal)) {
      getLogger().warn(
        {
          event: "mcp_session_ownership_violation",
          sessionId,
          requestId: req.id,
          attemptedTenantId: principal.tenantId,
          attemptedUserId: principal.userId,
          ownerTenantId: session.principal.tenantId,
        },
        "Rejected cross-principal MCP session access",
      );
      void recordAudit({
        requestId: req.id ?? "unknown",
        principal,
        action: "mcp_session_access",
        outcome: "denied",
        resource: sessionId,
        metadata: { reason: "ownership_mismatch" },
      });
      // Return the same error as an unknown session to avoid enumeration.
      throw new AppError("SESSION_NOT_FOUND", { message: "The MCP session is not valid." });
    }
    return session;
  }

  async handle(
    sessionId: string,
    principal: Principal,
    req: AuthenticatedRequest,
    res: ServerResponse,
    parsedBody: unknown,
  ): Promise<void> {
    const session = this.requireOwned(sessionId, principal, req);
    session.lastSeenAt = Date.now();

    const countConcurrent = req.method === "POST";
    if (countConcurrent) {
      const active = this.activeRequestsByPrincipal.get(session.principalKey) ?? 0;
      if (active >= this.config.security.maxConcurrentRequestsPerPrincipal) {
        throw new AppError("RATE_LIMITED", {
          message: "Too many concurrent MCP requests for this user. Retry shortly.",
        });
      }
      this.activeRequestsByPrincipal.set(session.principalKey, active + 1);
    }

    if (req.method === "GET") {
      session.activeStreams += 1;
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        session.activeStreams = Math.max(0, session.activeStreams - 1);
        session.lastSeenAt = Date.now();
      };
      res.once("close", release);
      res.once("finish", release);
    }

    try {
      await session.transport.handleRequest(req, res, parsedBody);
    } finally {
      if (countConcurrent) {
        const remaining = (this.activeRequestsByPrincipal.get(session.principalKey) ?? 1) - 1;
        if (remaining <= 0) this.activeRequestsByPrincipal.delete(session.principalKey);
        else this.activeRequestsByPrincipal.set(session.principalKey, remaining);
      }
    }
  }

  async terminate(
    sessionId: string,
    principal: Principal,
    req: AuthenticatedRequest,
    res: ServerResponse,
  ): Promise<void> {
    const session = this.requireOwned(sessionId, principal, req);
    session.lastSeenAt = Date.now();
    await session.transport.handleRequest(req, res);
    this.removeSession(sessionId);
    await safeClose(session.transport, session.server);
  }

  async close(sessionId: string): Promise<void> {
    const session = this.removeSession(sessionId);
    if (!session) return;
    await safeClose(session.transport, session.server);
    getLogger().info({ event: "mcp_session_closed", sessionId }, "MCP session closed");
  }

  async closeAll(): Promise<void> {
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
    const ids = [...this.sessions.keys()];
    await Promise.all(ids.map((id) => this.close(id)));
  }

  /**
   * Reclaims sessions idle longer than the configured TTL. Sessions with an open
   * server->client SSE stream are skipped so a long-lived stream is never dropped
   * out from under a client. Exposed for deterministic tests.
   */
  reapIdle(now: number = Date.now()): void {
    const ttl = this.config.security.sessionTtlMs;
    for (const [id, session] of this.sessions) {
      if (session.activeStreams > 0) continue;
      if (now - session.lastSeenAt > ttl) {
        getLogger().info(
          { event: "mcp_session_expired", sessionId: id },
          "Reclaiming idle MCP session",
        );
        void this.close(id);
      }
    }
  }
}
