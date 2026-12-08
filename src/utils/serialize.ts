import type { Principal } from "../types/principal.js";
import type { InvoiceDoc } from "../models/invoice.js";
import { paiseToRupees } from "./money.js";

const SENSITIVE_KEY =
  /(pass(word|phrase)?|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential)/i;
const REDACTED = "[REDACTED]";

/**
 * Recursively removes values for sensitive-looking keys. Used before persisting
 * audit metadata or emitting structured logs. Defense in depth on top of the
 * logger's own redaction rules.
 */
export function redactSensitive(input: unknown, depth = 0): unknown {
  if (depth > 6) return REDACTED;
  if (input === null || typeof input !== "object") return input;
  if (Array.isArray(input)) return input.map((item) => redactSensitive(item, depth + 1));

  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    output[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactSensitive(value, depth + 1);
  }
  return output;
}

export interface SafeUserProfile {
  id: string;
  tenantId: string;
  email: string;
  displayName: string;
  roles: string[];
  permissions: string[];
  status: string;
  createdAt: string | null;
}

export interface UserProfileSource {
  externalId: string;
  tenantId: string;
  email: string;
  displayName: string;
  roles: string[];
  permissions: string[];
  status: string;
  createdAt?: Date | null;
}

/**
 * Returns only the fields safe to return over MCP. Never includes password
 * hashes, tokens, internal ids, or database-only metadata.
 */
export function toSafeUserProfile(
  user: UserProfileSource,
  effectiveAccess?: Pick<Principal, "roles" | "permissions">,
): SafeUserProfile {
  return {
    id: user.externalId,
    tenantId: user.tenantId,
    email: user.email,
    displayName: user.displayName,
    roles: [...(effectiveAccess?.roles ?? user.roles)].sort(),
    permissions: [...(effectiveAccess?.permissions ?? user.permissions)].sort(),
    status: user.status,
    createdAt: user.createdAt ? user.createdAt.toISOString() : null,
  };
}

export interface SafeReport {
  id: string;
  tenantId: string;
  userId: string;
  title: string;
  summary: string;
  category: string;
  priority: string;
  status: string;
  createdAt: string;
}

export interface ReportSource {
  _id: unknown;
  tenantId: string;
  userId: string;
  title: string;
  summary: string;
  category: string;
  priority: string;
  status: string;
  createdAt?: Date;
}

export function toSafeReport(report: ReportSource): SafeReport {
  return {
    id: String(report._id),
    tenantId: report.tenantId,
    userId: report.userId,
    title: report.title,
    summary: report.summary,
    category: report.category,
    priority: report.priority,
    status: report.status,
    createdAt: (report.createdAt ?? new Date(0)).toISOString(),
  };
}

export interface SafeInvoice {
  id: string;
  invoiceNumber: string;
  customerName: string;
  customerEmail?: string;
  description: string;
  lineItems: Array<{ description: string; quantity: number; unitPrice: string; amount: string }>;
  currency: string;
  subtotal: string;
  taxRate?: string;
  taxAmount: string;
  totalAmount: string;
  status: string;
  invoiceDate: string;
  dueDate?: string;
  createdAt: string;
}

export function toSafeInvoice(invoice: InvoiceDoc & { _id: unknown }): SafeInvoice {
  return {
    id: String(invoice._id),
    invoiceNumber: invoice.invoiceNumber,
    customerName: invoice.customerName,
    ...(invoice.customerEmail ? { customerEmail: invoice.customerEmail } : {}),
    description: invoice.description,
    lineItems: invoice.lineItems.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      unitPrice: paiseToRupees(item.unitPricePaise),
      amount: paiseToRupees(item.amountPaise),
    })),
    currency: invoice.currency,
    subtotal: paiseToRupees(invoice.subtotalPaise),
    ...(invoice.taxRateBps !== undefined
      ? { taxRate: `${(invoice.taxRateBps / 100).toFixed(2)}%` }
      : {}),
    taxAmount: paiseToRupees(invoice.taxAmountPaise),
    totalAmount: paiseToRupees(invoice.totalAmountPaise),
    status: invoice.status,
    invoiceDate: invoice.invoiceDate.toISOString(),
    ...(invoice.dueDate ? { dueDate: invoice.dueDate.toISOString() } : {}),
    createdAt: invoice.createdAt.toISOString(),
  };
}

export function principalLogFields(principal: Principal | undefined): {
  userId?: string;
  tenantId?: string;
} {
  if (!principal) return {};
  return { userId: principal.userId, tenantId: principal.tenantId };
}
