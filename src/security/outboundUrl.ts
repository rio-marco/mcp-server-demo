import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import ipaddr from "ipaddr.js";

import { AppError } from "../utils/errors.js";

/**
 * Reusable outbound-URL safety checks for a FUTURE MCP client / integration.
 *
 * This module is intentionally NOT wired into any tool yet (the server performs
 * no outbound requests). It is a building block, not a complete SSRF solution.
 * A consuming client MUST additionally:
 *   - re-validate every redirect hop,
 *   - pin the validated IP for the actual connection to avoid DNS rebinding
 *     (validate-then-resolve is otherwise TOCTOU-prone),
 *   - enforce connect/read timeouts and response size limits,
 *   - never forward user credentials to arbitrary hosts,
 *   - prefer an egress proxy for untrusted destinations.
 */

export type DnsResolver = (hostname: string) => Promise<LookupAddress[]>;

export interface OutboundUrlPolicy {
  /** Require https (recommended in production). */
  requireHttps?: boolean;
  /** Optional hostname allowlist (exact match, case-insensitive). */
  allowedHosts?: string[];
  /** Optional port allowlist. Defaults to any port. */
  allowedPorts?: number[];
  /** Set false to skip DNS resolution (literal hosts are always validated). */
  resolveHostnames?: boolean;
  /** Injection point for tests. Defaults to dns.lookup(all). */
  resolver?: DnsResolver;
}

export interface ValidatedOutboundUrl {
  url: URL;
  hostname: string;
  /** Validated IPs (empty when hostname resolution was skipped). */
  addresses: string[];
}

const defaultResolver: DnsResolver = (hostname) => lookup(hostname, { all: true, verbatim: true });

function blocked(message: string): AppError {
  return new AppError("OUTBOUND_BLOCKED", { message });
}

function normalizeHostname(raw: string): string {
  const unbracketed = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, raw.length - 1) : raw;
  return unbracketed.toLowerCase().replace(/\.$/, "");
}

/**
 * True only for globally routable unicast addresses. Rejects loopback, private,
 * link-local (including 169.254.169.254 cloud metadata), CGNAT, multicast,
 * reserved, IPv6 unique-local/link-local, and IPv4-mapped/transition encodings.
 */
export function isPublicAddress(address: string): boolean {
  if (address.includes("%")) return false;
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(address);
  } catch {
    return false;
  }
  if (parsed.kind() === "ipv6") {
    const v6 = parsed as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) return false;
    return v6.range() === "unicast";
  }
  return parsed.range() === "unicast";
}

function assertPublicAddress(address: string): void {
  if (!isPublicAddress(address)) {
    throw blocked(
      "The outbound URL resolves to a private, loopback, link-local, or reserved address.",
    );
  }
}

/**
 * Parses and validates an outbound URL. Throws AppError("OUTBOUND_BLOCKED") on
 * any unsafe scheme, credential, allowlist, port, or address.
 */
export async function validateOutboundUrl(
  input: string,
  policy: OutboundUrlPolicy = {},
): Promise<ValidatedOutboundUrl> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw blocked("The outbound URL is not a valid absolute URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw blocked("Only http and https URLs are allowed.");
  }
  if (policy.requireHttps && url.protocol !== "https:") {
    throw blocked("Only https URLs are allowed.");
  }
  if (url.username || url.password) {
    throw blocked("Credentials in outbound URLs are not allowed.");
  }

  const hostname = normalizeHostname(url.hostname);
  if (!hostname) {
    throw blocked("The outbound URL has no hostname.");
  }

  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (policy.allowedPorts && !policy.allowedPorts.includes(port)) {
    throw blocked("The outbound URL port is not allowed.");
  }

  if (policy.allowedHosts && policy.allowedHosts.length > 0) {
    const allowed = new Set(policy.allowedHosts.map(normalizeHostname));
    if (!allowed.has(hostname)) {
      throw blocked("The outbound host is not on the allowlist.");
    }
  }

  if (isIP(hostname) !== 0) {
    assertPublicAddress(hostname);
    return { url, hostname, addresses: [hostname] };
  }

  if (policy.resolveHostnames === false) {
    return { url, hostname, addresses: [] };
  }

  let records: LookupAddress[];
  try {
    records = await (policy.resolver ?? defaultResolver)(hostname);
  } catch {
    throw blocked("The outbound host could not be resolved.");
  }
  if (records.length === 0) {
    throw blocked("The outbound host did not resolve to any address.");
  }
  for (const record of records) assertPublicAddress(record.address);

  return { url, hostname, addresses: records.map((record) => record.address) };
}
