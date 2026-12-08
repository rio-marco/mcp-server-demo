import { timingSafeEqual } from "node:crypto";

import type { Request, RequestHandler } from "express";

import type { Config } from "../config/index.js";
import { AppError } from "../utils/errors.js";

type LabelValues = Record<string, string>;

const DEFAULT_HISTOGRAM_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
] as const;

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function formatLabels(labelNames: readonly string[], labels: LabelValues): string {
  if (labelNames.length === 0) return "";
  const parts = labelNames.map((name) => `${name}="${escapeLabelValue(labels[name] ?? "")}"`);
  return `{${parts.join(",")}}`;
}

function labelsKey(labelNames: readonly string[], labels: LabelValues): string {
  return JSON.stringify(labelNames.map((name) => labels[name] ?? ""));
}

function pickLabels(labelNames: readonly string[], labels: LabelValues): LabelValues {
  const picked: LabelValues = {};
  for (const name of labelNames) picked[name] = labels[name] ?? "";
  return picked;
}

abstract class Metric {
  constructor(
    readonly name: string,
    readonly help: string,
    readonly type: string,
  ) {}

  abstract render(): string[];

  abstract reset(): void;
}

class Counter extends Metric {
  private readonly series = new Map<string, { labels: LabelValues; value: number }>();

  constructor(
    name: string,
    help: string,
    private readonly labelNames: readonly string[] = [],
  ) {
    super(name, help, "counter");
  }

  inc(labels: LabelValues = {}, amount = 1): void {
    if (!Number.isFinite(amount) || amount < 0) return;
    const key = labelsKey(this.labelNames, labels);
    const current = this.series.get(key);
    if (current) {
      current.value += amount;
      return;
    }
    this.series.set(key, { labels: pickLabels(this.labelNames, labels), value: amount });
  }

  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} ${this.type}`];
    for (const entry of this.series.values()) {
      lines.push(`${this.name}${formatLabels(this.labelNames, entry.labels)} ${entry.value}`);
    }
    return lines;
  }

  reset(): void {
    this.series.clear();
  }
}

class Histogram extends Metric {
  private readonly buckets: readonly number[];
  private readonly series = new Map<
    string,
    { labels: LabelValues; bucketCounts: number[]; sum: number; count: number }
  >();

  constructor(
    name: string,
    help: string,
    private readonly labelNames: readonly string[] = [],
    buckets: readonly number[] = DEFAULT_HISTOGRAM_BUCKETS,
  ) {
    super(name, help, "histogram");
    this.buckets = [...buckets].sort((a, b) => a - b);
  }

  observe(labels: LabelValues, value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    const key = labelsKey(this.labelNames, labels);
    let entry = this.series.get(key);
    if (!entry) {
      entry = {
        labels: pickLabels(this.labelNames, labels),
        bucketCounts: new Array<number>(this.buckets.length).fill(0),
        sum: 0,
        count: 0,
      };
      this.series.set(key, entry);
    }
    const record = entry;
    this.buckets.forEach((bucket, index) => {
      if (value <= bucket) {
        record.bucketCounts[index] = (record.bucketCounts[index] ?? 0) + 1;
      }
    });
    record.sum += value;
    record.count += 1;
  }

  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} ${this.type}`];
    const bucketNames = [...this.labelNames, "le"];
    for (const entry of this.series.values()) {
      this.buckets.forEach((bucket, index) => {
        lines.push(
          `${this.name}_bucket${formatLabels(bucketNames, {
            ...entry.labels,
            le: String(bucket),
          })} ${entry.bucketCounts[index] ?? 0}`,
        );
      });
      lines.push(
        `${this.name}_bucket${formatLabels(bucketNames, { ...entry.labels, le: "+Inf" })} ${entry.count}`,
      );
      lines.push(`${this.name}_sum${formatLabels(this.labelNames, entry.labels)} ${entry.sum}`);
      lines.push(`${this.name}_count${formatLabels(this.labelNames, entry.labels)} ${entry.count}`);
    }
    return lines;
  }

  reset(): void {
    this.series.clear();
  }
}

class Gauge extends Metric {
  private value = 0;

  constructor(name: string, help: string) {
    super(name, help, "gauge");
  }

  set(value: number): void {
    if (!Number.isFinite(value)) return;
    this.value = value;
  }

  render(): string[] {
    return [
      `# HELP ${this.name} ${this.help}`,
      `# TYPE ${this.name} ${this.type}`,
      `${this.name} ${this.value}`,
    ];
  }

  reset(): void {
    this.value = 0;
  }
}

class MetricsRegistry {
  readonly httpRequestsTotal = new Counter(
    "mcp_http_requests_total",
    "HTTP requests processed, by method, normalized route and status class.",
    ["method", "route", "status_class"],
  );
  readonly httpRequestDurationSeconds = new Histogram(
    "mcp_http_request_duration_seconds",
    "HTTP request duration in seconds.",
    ["method", "route", "status_class"],
  );
  readonly toolCallsTotal = new Counter(
    "mcp_tool_calls_total",
    "MCP tool calls, by tool and outcome.",
    ["tool", "outcome"],
  );
  readonly toolCallDurationSeconds = new Histogram(
    "mcp_tool_call_duration_seconds",
    "MCP tool call duration in seconds.",
    ["tool", "outcome"],
  );
  readonly authFailuresTotal = new Counter(
    "mcp_auth_failures_total",
    "Authentication failures, by bounded reason.",
    ["reason"],
  );
  readonly authzFailuresTotal = new Counter(
    "mcp_authz_failures_total",
    "Authorization failures, by bounded reason.",
    ["reason"],
  );
  readonly mcpSessionsActive = new Gauge(
    "mcp_sessions_active",
    "Number of currently active MCP sessions.",
  );

  private get all(): Metric[] {
    return [
      this.httpRequestsTotal,
      this.httpRequestDurationSeconds,
      this.toolCallsTotal,
      this.toolCallDurationSeconds,
      this.authFailuresTotal,
      this.authzFailuresTotal,
      this.mcpSessionsActive,
    ];
  }

  render(): string {
    return `${this.all.flatMap((metric) => metric.render()).join("\n")}\n`;
  }

  reset(): void {
    for (const metric of this.all) metric.reset();
  }
}

export const metrics = new MetricsRegistry();

export function resetMetrics(): void {
  metrics.reset();
}

const KNOWN_ROUTES = new Set([
  "/healthz",
  "/readyz",
  "/metrics",
  "/.well-known/oauth-protected-resource",
]);

/**
 * Collapses the request path to a small, bounded set of route labels so that
 * metrics never expose raw URLs, ids, query strings or user input.
 */
export function normalizeRoute(req: Request): string {
  const raw = (req.originalUrl || req.url || "/").split("?")[0] ?? "/";
  const path = raw.replace(/\/+$/, "") || "/";
  if (KNOWN_ROUTES.has(path)) return path;
  if (path === "/mcp" || path.startsWith("/mcp/")) return "/mcp";
  return "other";
}

export function metricsMiddleware(): RequestHandler {
  return (req, res, next) => {
    const startedAt = process.hrtime.bigint();
    res.on("finish", () => {
      const route = normalizeRoute(req);
      const statusClass = `${Math.floor(res.statusCode / 100)}xx`;
      const labels = { method: req.method, route, status_class: statusClass };
      metrics.httpRequestsTotal.inc(labels);
      const durationSeconds = Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
      metrics.httpRequestDurationSeconds.observe(labels, durationSeconds);
    });
    next();
  };
}

export type ToolOutcome = "success" | "error" | "denied";

export function recordToolCall(tool: string, outcome: ToolOutcome, durationSeconds: number): void {
  metrics.toolCallsTotal.inc({ tool, outcome });
  metrics.toolCallDurationSeconds.observe({ tool, outcome }, durationSeconds);
}

export function recordAuthFailure(reason: string): void {
  metrics.authFailuresTotal.inc({ reason });
}

export function recordAuthzFailure(reason: string): void {
  metrics.authzFailuresTotal.inc({ reason });
}

function extractBearer(header: string | undefined): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(header?.trim() ?? "");
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Secured Prometheus scrape endpoint. Disabled unless METRICS_ENABLED=true and
 * a METRICS_TOKEN is configured; always requires the bearer token.
 */
export function metricsHandler(config: Config): RequestHandler {
  return (req, res, next) => {
    const expected = config.metrics.token;
    if (!config.metrics.enabled || !expected) {
      next(new AppError("NOT_FOUND"));
      return;
    }
    const token = extractBearer(req.header("authorization"));
    if (!token || !safeEqual(token, expected)) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="metrics"');
      next(new AppError("UNAUTHORIZED", { message: "Metrics authentication required." }));
      return;
    }
    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(metrics.render());
  };
}
