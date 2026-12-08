import { Router, type Response } from "express";

import type { Config } from "../config/index.js";

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported: string[];
  bearer_methods_supported: string[];
  resource_name: string;
}

export function protectedResourceMetadataUrl(config: Config): string {
  return `${config.publicBaseUrl}/.well-known/oauth-protected-resource`;
}

export function buildProtectedResourceMetadata(config: Config): ProtectedResourceMetadata {
  return {
    resource: config.publicBaseUrl,
    authorization_servers: [config.oauth.authorizationServer],
    scopes_supported: config.oauth.scopesSupported,
    bearer_methods_supported: ["header"],
    resource_name: "BAI Incubator MCP",
  };
}

/** Builds a RFC 6750 / RFC 9728 compliant WWW-Authenticate challenge. */
export function bearerChallenge(config: Config, error?: string): string {
  const parts = ['realm="mcp"', `resource_metadata="${protectedResourceMetadataUrl(config)}"`];
  if (error) parts.push(`error="${error}"`);
  return `Bearer ${parts.join(", ")}`;
}

/**
 * RFC 9728 protected-resource metadata discovery. Served both at the root and
 * at the `/mcp` resource path so MCP clients can discover the authorization
 * server for this resource.
 */
export function createOAuthMetadataRouter(config: Config): Router {
  const router = Router();
  const metadata = buildProtectedResourceMetadata(config);
  const handler = (_req: unknown, res: Response): void => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.status(200).json(metadata);
  };

  router.get("/.well-known/oauth-protected-resource", handler);
  router.get("/.well-known/oauth-protected-resource/mcp", handler);

  return router;
}
