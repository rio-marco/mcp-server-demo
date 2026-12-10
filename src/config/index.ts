import { createPublicKey } from "node:crypto";

import { z } from "zod";
import ipaddr from "ipaddr.js";

import { ConfigurationError } from "../utils/errors.js";

export type NodeEnv = "development" | "test" | "production";

const ASYMMETRIC_ALGORITHMS = new Set([
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
]);

const rawSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).optional(),
  HOST: z.string().optional(),
  PORT: z.string().optional(),
  LOG_LEVEL: z.string().optional(),
  PUBLIC_BASE_URL: z.string().optional(),
  MONGODB_URI: z.string().optional(),
  MONGODB_DB_NAME: z.string().optional(),
  MONGODB_MAX_POOL_SIZE: z.string().optional(),
  MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.string().optional(),

  AUTH_MODE: z.enum(["jwt", "dev"]).optional(),
  JWT_ISSUER: z.string().optional(),
  JWT_AUDIENCE: z.string().optional(),
  JWT_ALGORITHMS: z.string().optional(),
  JWT_JWKS_URI: z.string().optional(),
  JWT_PUBLIC_KEY_PEM: z.string().optional(),
  JWT_TENANT_CLAIM: z.string().optional(),
  JWT_ROLES_CLAIM: z.string().optional(),
  JWT_SCOPES_CLAIM: z.string().optional(),
  JWT_PERMISSIONS_CLAIM: z.string().optional(),
  JWT_ROLE_MAPPINGS: z.string().optional(),
  JWT_SCOPE_MAPPINGS: z.string().optional(),
  JWT_PERMISSION_MAPPINGS: z.string().optional(),
  JWT_MAX_TOKEN_AGE_SECONDS: z.string().optional(),
  JWT_CLOCK_TOLERANCE_SECONDS: z.string().optional(),
  DEV_AUTH_JWT_SECRET: z.string().optional(),
  DEV_AUTH_ISSUER: z.string().optional(),
  DEV_AUTH_AUDIENCE: z.string().optional(),

  COINREMITTER_BASE_URL: z.string().optional(),
  COINREMITTER_API_KEY: z.string().optional(),
  COINREMITTER_API_PASSWORD: z.string().optional(),

  OAUTH_AUTHORIZATION_SERVER: z.string().optional(),
  OAUTH_SCOPES_SUPPORTED: z.string().optional(),

  CORS_ALLOWED_ORIGINS: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  HTTP_MAX_HEADER_SIZE_BYTES: z.string().optional(),
  REQUEST_BODY_LIMIT: z.string().optional(),
  MCP_BODY_LIMIT: z.string().optional(),
  RATE_LIMIT_WINDOW_MS: z.string().optional(),
  RATE_LIMIT_MAX: z.string().optional(),
  MCP_RATE_LIMIT_MAX: z.string().optional(),
  MCP_IP_RATE_LIMIT_MAX: z.string().optional(),
  MCP_AUTH_FAILURE_RATE_LIMIT: z.string().optional(),
  MCP_INITIALIZE_RATE_LIMIT: z.string().optional(),
  MCP_TOOLS_LIST_RATE_LIMIT: z.string().optional(),
  MCP_TOOLS_CALL_RATE_LIMIT: z.string().optional(),
  MCP_EXPENSIVE_TOOL_RATE_LIMIT: z.string().optional(),
  MCP_SESSION_TTL_MS: z.string().optional(),
  MCP_ALLOWED_HOSTS: z.string().optional(),
  MCP_MAX_SESSIONS: z.string().optional(),
  MCP_MAX_SESSIONS_PER_PRINCIPAL: z.string().optional(),
  MCP_MAX_CONCURRENT_REQUESTS_PER_PRINCIPAL: z.string().optional(),
  METRICS_ENABLED: z.string().optional(),
  METRICS_TOKEN: z.string().optional(),
  AUTH_JIT_PROVISION: z.string().optional(),
  AUDIT_LOG_RETENTION_DAYS: z.string().optional(),
});

export interface JwtAuthConfig {
  mode: "jwt";
  issuer: string;
  audience: string;
  algorithms: string[];
  jwksUri?: string;
  publicKeyPem?: string;
  tenantClaim: string;
  rolesClaim: string;
  scopesClaim: string;
  permissionsClaim: string;
  roleMappings?: Record<string, string>;
  scopeMappings?: Record<string, string>;
  permissionMappings?: Record<string, string>;
  maxTokenAgeSeconds?: number;
  clockToleranceSeconds: number;
}

export interface DevAuthConfig {
  mode: "dev";
  secret: string;
  issuer: string;
  audience: string;
  algorithms: ["HS256"];
  tenantClaim: string;
  rolesClaim: string;
  scopesClaim: string;
  clockToleranceSeconds: number;
}

export type AuthConfig = JwtAuthConfig | DevAuthConfig;

export interface SecurityConfig {
  corsAllowedOrigins: string[];
  trustedProxyCidrs: string[];
  maxHeaderSizeBytes: number;
  requestBodyLimit: string;
  mcpBodyLimit: string;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  mcpRateLimitMax: number;
  mcpIpRateLimitMax: number;
  mcpAuthFailureRateLimit: number;
  mcpInitializeRateLimit: number;
  mcpToolsListRateLimit: number;
  mcpToolsCallRateLimit: number;
  mcpExpensiveToolRateLimit: number;
  sessionTtlMs: number;
  allowedHosts: string[];
  maxSessions: number;
  maxSessionsPerPrincipal: number;
  maxConcurrentRequestsPerPrincipal: number;
}

export interface MetricsConfig {
  enabled: boolean;
  token?: string;
}

export interface CoinremitterConfig {
  baseUrl: string;
  apiKey?: string;
  apiPassword?: string;
}

export interface Config {
  nodeEnv: NodeEnv;
  isProduction: boolean;
  isTest: boolean;
  host: string;
  port: number;
  logLevel: string;
  publicBaseUrl: string;
  mongodb: {
    uri: string;
    dbName?: string;
    maxPoolSize: number;
    serverSelectionTimeoutMs: number;
  };
  auth: AuthConfig;
  oauth: { authorizationServer: string; scopesSupported: string[] };
  security: SecurityConfig;
  metrics: MetricsConfig;
  coinremitter: CoinremitterConfig;
  audit: { retentionDays?: number };
  jitProvision: boolean;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseInteger(
  name: string,
  raw: string | undefined,
  options: { min: number; max: number; fallback: number },
): number {
  const value = nonEmpty(raw);
  if (value === undefined) return options.fallback;
  if (!/^\d+$/.test(value)) {
    throw new ConfigurationError(`${name} must be an integer.`);
  }
  const parsed = Number(value);
  if (parsed < options.min || parsed > options.max) {
    throw new ConfigurationError(`${name} must be between ${options.min} and ${options.max}.`);
  }
  return parsed;
}

function parseOptionalInteger(
  name: string,
  raw: string | undefined,
  options: { min: number; max: number },
): number | undefined {
  const value = nonEmpty(raw);
  if (value === undefined) return undefined;
  return parseInteger(name, value, { ...options, fallback: options.min });
}

function parseList(raw: string | undefined): string[] {
  const value = nonEmpty(raw);
  if (value === undefined) return [];
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  ];
}

function parseClaimMappings(
  name: string,
  raw: string | undefined,
  allowedTargets: ReadonlySet<string>,
): Record<string, string> | undefined {
  const value = nonEmpty(raw);
  if (value === undefined) return undefined;
  let mappings: unknown;
  try {
    mappings = JSON.parse(value);
  } catch {
    throw new ConfigurationError(`${name} must be a JSON object of external-to-internal names.`);
  }
  if (!mappings || typeof mappings !== "object" || Array.isArray(mappings)) {
    throw new ConfigurationError(`${name} must be a JSON object of external-to-internal names.`);
  }
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [external, internal] of Object.entries(mappings)) {
    if (
      !external.trim() ||
      external.length > 256 ||
      typeof internal !== "string" ||
      !allowedTargets.has(internal)
    ) {
      throw new ConfigurationError(`${name} contains an invalid mapping.`);
    }
    result[external] = internal;
  }
  return result;
}

function parseUrl(name: string, raw: string | undefined, requireHttps: boolean): URL {
  const value = nonEmpty(raw);
  if (value === undefined) throw new ConfigurationError(`${name} is required.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigurationError(`${name} must be a valid absolute URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigurationError(`${name} must use http or https.`);
  }
  if (requireHttps && url.protocol !== "https:") {
    throw new ConfigurationError(`${name} must use https in production.`);
  }
  if (url.username || url.password) {
    throw new ConfigurationError(`${name} must not contain credentials.`);
  }
  return url;
}

function normalizeBaseUrl(url: URL): string {
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function parseTrustedProxyCidrs(raw: string | undefined): string[] {
  const values = parseList(raw);
  return values.map((value) => {
    try {
      if (value.includes("/")) {
        const [, prefix] = ipaddr.parseCIDR(value);
        if (prefix === 0) throw new Error("unrestricted range");
        return value;
      }
      const address = ipaddr.parse(value);
      return `${address.toString()}/${address.kind() === "ipv4" ? 32 : 128}`;
    } catch {
      throw new ConfigurationError("TRUST_PROXY must contain only trusted proxy IPs or CIDRs.");
    }
  });
}

function parseAllowedHosts(raw: string | undefined, publicBaseUrl: string): string[] {
  const configured = parseList(raw);
  const values = [new URL(publicBaseUrl).hostname, ...configured];
  return [
    ...new Set(
      values.map((value) => {
        try {
          if (value.includes("/") || value.includes("*") || value.includes("@")) throw new Error();
          const host = new URL(`http://${value}`);
          if (host.pathname !== "/" || host.search || host.hash || host.username || host.password) {
            throw new Error();
          }
          return host.hostname.toLowerCase();
        } catch {
          throw new ConfigurationError("MCP_ALLOWED_HOSTS must contain hostnames or IP addresses.");
        }
      }),
    ),
  ];
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  const value = nonEmpty(raw)?.toLowerCase();
  if (value === undefined) return fallback;
  if (value === "true" || value === "1" || value === "yes") return true;
  if (value === "false" || value === "0" || value === "no") return false;
  throw new ConfigurationError(`Expected a boolean value but received "${raw}".`);
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = rawSchema.safeParse(env);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ConfigurationError(
      issue ? `${issue.path.join(".")}: ${issue.message}` : "Invalid environment.",
    );
  }
  const raw = parsed.data;

  const nodeEnv: NodeEnv = raw.NODE_ENV ?? "development";
  const isProduction = nodeEnv === "production";
  const isTest = nodeEnv === "test";

  const publicBaseUrl = normalizeBaseUrl(
    parseUrl("PUBLIC_BASE_URL", raw.PUBLIC_BASE_URL, isProduction),
  );

  const mongodbUri = nonEmpty(raw.MONGODB_URI);
  if (!mongodbUri) {
    throw new ConfigurationError("MONGODB_URI is required.");
  }
  if (isProduction) {
    let mongo: URL;
    try {
      mongo = new URL(mongodbUri);
    } catch {
      throw new ConfigurationError("MONGODB_URI must be a valid MongoDB connection URI.");
    }
    const tlsOption = mongo.searchParams.get("tls") ?? mongo.searchParams.get("ssl");
    const encrypted = tlsOption
      ? ["true", "1"].includes(tlsOption.toLowerCase())
      : mongo.protocol === "mongodb+srv:";
    const unsafeTlsOptions = [
      "tlsAllowInvalidCertificates",
      "tlsAllowInvalidHostnames",
      "tlsInsecure",
    ];
    if (
      unsafeTlsOptions.some((option) =>
        ["true", "1"].includes((mongo.searchParams.get(option) ?? "").toLowerCase()),
      ) ||
      ["false", "0"].includes((mongo.searchParams.get("sslValidate") ?? "").toLowerCase())
    ) {
      throw new ConfigurationError(
        "MONGODB_URI must retain TLS certificate and hostname validation.",
      );
    }
    if (!encrypted) {
      throw new ConfigurationError("MONGODB_URI must enable TLS in production.");
    }
  }

  const logLevel = nonEmpty(raw.LOG_LEVEL) ?? (isTest ? "silent" : "info");

  const authMode = raw.AUTH_MODE ?? (isProduction ? "jwt" : "dev");
  const host = nonEmpty(raw.HOST) ?? "127.0.0.1";
  if (authMode === "dev" && !["127.0.0.1", "::1", "localhost"].includes(host.toLowerCase())) {
    throw new ConfigurationError(
      "AUTH_MODE=dev may only bind to localhost. Use AUTH_MODE=jwt for network deployment.",
    );
  }
  const tenantClaim = nonEmpty(raw.JWT_TENANT_CLAIM) ?? "tenant_id";
  const rolesClaim = nonEmpty(raw.JWT_ROLES_CLAIM) ?? "roles";
  const scopesClaim = nonEmpty(raw.JWT_SCOPES_CLAIM) ?? "scope";
  const permissionsClaim = nonEmpty(raw.JWT_PERMISSIONS_CLAIM) ?? "permissions";
  const clockToleranceSeconds = parseInteger(
    "JWT_CLOCK_TOLERANCE_SECONDS",
    raw.JWT_CLOCK_TOLERANCE_SECONDS,
    {
      min: 0,
      max: 300,
      fallback: 60,
    },
  );

  let auth: AuthConfig;
  if (authMode === "dev") {
    if (isProduction) {
      throw new ConfigurationError(
        "AUTH_MODE=dev is forbidden in production. Configure AUTH_MODE=jwt with a real issuer/JWKS.",
      );
    }
    const secret = nonEmpty(raw.DEV_AUTH_JWT_SECRET);
    if (!secret || secret.length < 32) {
      throw new ConfigurationError(
        "DEV_AUTH_JWT_SECRET must be at least 32 characters in development auth mode.",
      );
    }
    auth = {
      mode: "dev",
      secret,
      issuer: nonEmpty(raw.DEV_AUTH_ISSUER) ?? "bai-dev-issuer",
      audience: nonEmpty(raw.DEV_AUTH_AUDIENCE) ?? publicBaseUrl,
      algorithms: ["HS256"],
      tenantClaim,
      rolesClaim,
      scopesClaim,
      clockToleranceSeconds,
    };
  } else {
    const scopeTargets = new Set([
      "mcp:read",
      "mcp:write",
      "profile:read",
      "stats:read",
      "report:read",
      "report:write",
      "invoice:read",
      "invoice:write",
    ]);
    const permissionTargets = new Set([
      "profile:read",
      "stats:read",
      "report:read",
      "report:write",
      "invoice:read",
      "invoice:write",
    ]);
    const roleMappings = parseClaimMappings(
      "JWT_ROLE_MAPPINGS",
      raw.JWT_ROLE_MAPPINGS,
      new Set(["admin", "analyst", "member", "viewer"]),
    );
    const scopeMappings = parseClaimMappings(
      "JWT_SCOPE_MAPPINGS",
      raw.JWT_SCOPE_MAPPINGS,
      scopeTargets,
    );
    const permissionMappings = parseClaimMappings(
      "JWT_PERMISSION_MAPPINGS",
      raw.JWT_PERMISSION_MAPPINGS,
      permissionTargets,
    );
    const issuer = nonEmpty(raw.JWT_ISSUER);
    if (!issuer) throw new ConfigurationError("JWT_ISSUER is required when AUTH_MODE=jwt.");
    parseUrl("JWT_ISSUER", issuer, isProduction);
    const audience = nonEmpty(raw.JWT_AUDIENCE) ?? publicBaseUrl;
    const algorithms = parseList(raw.JWT_ALGORITHMS);
    if (algorithms.length === 0) {
      throw new ConfigurationError("JWT_ALGORITHMS is required when AUTH_MODE=jwt.");
    }
    for (const algorithm of algorithms) {
      if (!ASYMMETRIC_ALGORITHMS.has(algorithm)) {
        throw new ConfigurationError(
          `JWT_ALGORITHMS contains unsupported or unsafe algorithm "${algorithm}". Use asymmetric algorithms only.`,
        );
      }
    }
    const jwksUri = nonEmpty(raw.JWT_JWKS_URI);
    const publicKeyPem = nonEmpty(raw.JWT_PUBLIC_KEY_PEM);
    if (jwksUri && publicKeyPem) {
      throw new ConfigurationError("Configure only one of JWT_JWKS_URI or JWT_PUBLIC_KEY_PEM.");
    }
    if (!jwksUri && !publicKeyPem) {
      throw new ConfigurationError(
        "Either JWT_JWKS_URI or JWT_PUBLIC_KEY_PEM is required when AUTH_MODE=jwt.",
      );
    }
    if (jwksUri) parseUrl("JWT_JWKS_URI", jwksUri, isProduction);
    if (publicKeyPem) {
      if (/BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/.test(publicKeyPem)) {
        throw new ConfigurationError("JWT_PUBLIC_KEY_PEM must contain a public key only.");
      }
      try {
        const key = createPublicKey(publicKeyPem);
        if (
          !new Set(["rsa", "rsa-pss", "ec", "ed25519", "ed448"]).has(key.asymmetricKeyType ?? "")
        ) {
          throw new Error("unsupported key type");
        }
      } catch {
        throw new ConfigurationError("JWT_PUBLIC_KEY_PEM must be a valid asymmetric public key.");
      }
    }
    auth = {
      mode: "jwt",
      issuer,
      audience,
      algorithms,
      ...(jwksUri ? { jwksUri } : {}),
      ...(publicKeyPem ? { publicKeyPem } : {}),
      tenantClaim,
      rolesClaim,
      scopesClaim,
      permissionsClaim,
      ...(roleMappings ? { roleMappings } : {}),
      ...(scopeMappings ? { scopeMappings } : {}),
      ...(permissionMappings ? { permissionMappings } : {}),
      clockToleranceSeconds,
      ...(() => {
        const maxAge = parseOptionalInteger(
          "JWT_MAX_TOKEN_AGE_SECONDS",
          raw.JWT_MAX_TOKEN_AGE_SECONDS,
          {
            min: 1,
            max: 86_400,
          },
        );
        return maxAge !== undefined ? { maxTokenAgeSeconds: maxAge } : {};
      })(),
    };
  }

  const authorizationServer = parseUrl(
    "OAUTH_AUTHORIZATION_SERVER",
    raw.OAUTH_AUTHORIZATION_SERVER ?? (auth.mode === "dev" ? publicBaseUrl : undefined),
    isProduction,
  );
  const scopesSupported = parseList(raw.OAUTH_SCOPES_SUPPORTED);
  if (scopesSupported.length === 0) {
    scopesSupported.push(
      "mcp:read",
      "mcp:write",
      "profile:read",
      "stats:read",
      "report:write",
      "invoice:read",
      "invoice:write",
    );
  }

  const corsAllowedOrigins = parseList(raw.CORS_ALLOWED_ORIGINS).map((origin) => {
    const url = parseUrl("CORS_ALLOWED_ORIGINS", origin, isProduction);
    if (url.pathname !== "/" || url.search || url.hash) {
      throw new ConfigurationError(
        `CORS origin "${origin}" must be an origin only (no path/query).`,
      );
    }
    return url.origin;
  });

  const retentionDays = parseOptionalInteger(
    "AUDIT_LOG_RETENTION_DAYS",
    raw.AUDIT_LOG_RETENTION_DAYS,
    {
      min: 1,
      max: 3650,
    },
  );

  const metricsEnabled = parseBoolean(raw.METRICS_ENABLED, false);
  const metricsToken = nonEmpty(raw.METRICS_TOKEN);
  if (metricsEnabled) {
    if (!metricsToken) {
      throw new ConfigurationError("METRICS_TOKEN is required when METRICS_ENABLED=true.");
    }
    if (metricsToken.length < 16) {
      throw new ConfigurationError("METRICS_TOKEN must be at least 16 characters.");
    }
  }

  const coinremitterBase = nonEmpty(raw.COINREMITTER_BASE_URL) ?? "http://192.168.0.140:3005/v1";
  let coinremitterUrl: URL;
  try {
    coinremitterUrl = new URL(coinremitterBase);
  } catch {
    throw new ConfigurationError("COINREMITTER_BASE_URL must be a valid absolute URL.");
  }
  if (
    !["http:", "https:"].includes(coinremitterUrl.protocol) ||
    coinremitterUrl.username ||
    coinremitterUrl.password ||
    coinremitterUrl.search ||
    coinremitterUrl.hash
  ) {
    throw new ConfigurationError(
      "COINREMITTER_BASE_URL must use HTTP(S) and must not contain credentials, query, or fragment.",
    );
  }

  return {
    nodeEnv,
    isProduction,
    isTest,
    host,
    port: parseInteger("PORT", raw.PORT, { min: 1, max: 65_535, fallback: 8080 }),
    logLevel,
    publicBaseUrl,
    mongodb: {
      uri: mongodbUri,
      ...(nonEmpty(raw.MONGODB_DB_NAME) ? { dbName: nonEmpty(raw.MONGODB_DB_NAME) as string } : {}),
      maxPoolSize: parseInteger("MONGODB_MAX_POOL_SIZE", raw.MONGODB_MAX_POOL_SIZE, {
        min: 1,
        max: 100,
        fallback: 10,
      }),
      serverSelectionTimeoutMs: parseInteger(
        "MONGODB_SERVER_SELECTION_TIMEOUT_MS",
        raw.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
        { min: 1_000, max: 120_000, fallback: 10_000 },
      ),
    },
    auth,
    oauth: { authorizationServer: authorizationServer.origin, scopesSupported },
    security: {
      corsAllowedOrigins,
      trustedProxyCidrs: parseTrustedProxyCidrs(raw.TRUST_PROXY),
      maxHeaderSizeBytes: parseInteger(
        "HTTP_MAX_HEADER_SIZE_BYTES",
        raw.HTTP_MAX_HEADER_SIZE_BYTES,
        { min: 1_024, max: 65_536, fallback: 16_384 },
      ),
      requestBodyLimit: nonEmpty(raw.REQUEST_BODY_LIMIT) ?? "256kb",
      mcpBodyLimit: nonEmpty(raw.MCP_BODY_LIMIT) ?? "1mb",
      rateLimitWindowMs: parseInteger("RATE_LIMIT_WINDOW_MS", raw.RATE_LIMIT_WINDOW_MS, {
        min: 1_000,
        max: 3_600_000,
        fallback: 60_000,
      }),
      rateLimitMax: parseInteger("RATE_LIMIT_MAX", raw.RATE_LIMIT_MAX, {
        min: 1,
        max: 1_000_000,
        fallback: 120,
      }),
      mcpRateLimitMax: parseInteger("MCP_RATE_LIMIT_MAX", raw.MCP_RATE_LIMIT_MAX, {
        min: 1,
        max: 1_000_000,
        fallback: 60,
      }),
      mcpIpRateLimitMax: parseInteger("MCP_IP_RATE_LIMIT_MAX", raw.MCP_IP_RATE_LIMIT_MAX, {
        min: 1,
        max: 1_000_000,
        fallback: 120,
      }),
      mcpAuthFailureRateLimit: parseInteger(
        "MCP_AUTH_FAILURE_RATE_LIMIT",
        raw.MCP_AUTH_FAILURE_RATE_LIMIT,
        { min: 1, max: 10_000, fallback: 20 },
      ),
      mcpInitializeRateLimit: parseInteger(
        "MCP_INITIALIZE_RATE_LIMIT",
        raw.MCP_INITIALIZE_RATE_LIMIT,
        { min: 1, max: 10_000, fallback: 10 },
      ),
      mcpToolsListRateLimit: parseInteger(
        "MCP_TOOLS_LIST_RATE_LIMIT",
        raw.MCP_TOOLS_LIST_RATE_LIMIT,
        { min: 1, max: 100_000, fallback: 120 },
      ),
      mcpToolsCallRateLimit: parseInteger(
        "MCP_TOOLS_CALL_RATE_LIMIT",
        raw.MCP_TOOLS_CALL_RATE_LIMIT,
        { min: 1, max: 100_000, fallback: 60 },
      ),
      mcpExpensiveToolRateLimit: parseInteger(
        "MCP_EXPENSIVE_TOOL_RATE_LIMIT",
        raw.MCP_EXPENSIVE_TOOL_RATE_LIMIT,
        { min: 1, max: 100_000, fallback: 20 },
      ),
      sessionTtlMs: parseInteger("MCP_SESSION_TTL_MS", raw.MCP_SESSION_TTL_MS, {
        min: 30_000,
        max: 86_400_000,
        fallback: 1_800_000,
      }),
      allowedHosts: parseAllowedHosts(raw.MCP_ALLOWED_HOSTS, publicBaseUrl),
      maxSessions: parseInteger("MCP_MAX_SESSIONS", raw.MCP_MAX_SESSIONS, {
        min: 1,
        max: 100_000,
        fallback: 1_000,
      }),
      maxSessionsPerPrincipal: parseInteger(
        "MCP_MAX_SESSIONS_PER_PRINCIPAL",
        raw.MCP_MAX_SESSIONS_PER_PRINCIPAL,
        {
          min: 1,
          max: 10_000,
          fallback: 20,
        },
      ),
      maxConcurrentRequestsPerPrincipal: parseInteger(
        "MCP_MAX_CONCURRENT_REQUESTS_PER_PRINCIPAL",
        raw.MCP_MAX_CONCURRENT_REQUESTS_PER_PRINCIPAL,
        { min: 1, max: 1_000, fallback: 10 },
      ),
    },
    metrics: metricsEnabled ? { enabled: true, token: metricsToken as string } : { enabled: false },
    coinremitter: {
      baseUrl: `${coinremitterUrl.origin}${coinremitterUrl.pathname.replace(/\/+$/, "")}`,
      ...(nonEmpty(raw.COINREMITTER_API_KEY)
        ? { apiKey: nonEmpty(raw.COINREMITTER_API_KEY) as string }
        : {}),
      ...(nonEmpty(raw.COINREMITTER_API_PASSWORD)
        ? { apiPassword: nonEmpty(raw.COINREMITTER_API_PASSWORD) as string }
        : {}),
    },
    audit: retentionDays !== undefined ? { retentionDays } : {},
    jitProvision: parseBoolean(raw.AUTH_JIT_PROVISION, !isProduction),
  };
}

let cachedConfig: Config | null = null;

export function getConfig(): Config {
  cachedConfig ??= loadConfig(process.env);
  return cachedConfig;
}

export function setConfig(config: Config): void {
  cachedConfig = config;
}

export function resetConfig(): void {
  cachedConfig = null;
}
