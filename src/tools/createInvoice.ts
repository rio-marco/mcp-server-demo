import { randomUUID } from "node:crypto";
import { z } from "zod";

import { Invoice } from "../models/invoice.js";
import { resolveUser } from "../services/userService.js";
import { PERMISSIONS } from "../types/principal.js";
import { calculateTax, rupeesToPaise, safeProduct } from "../utils/money.js";
import { AppError } from "../utils/errors.js";
import { toSafeInvoice } from "../utils/serialize.js";
import { defineTool } from "./types.js";

const moneyInput = z.union([z.number().finite(), z.string().max(16)]);
const dateInput = z.string().datetime({ offset: true });
const inputSchema = z
  .object({
    customerName: z.string().trim().min(1).max(200),
    customerEmail: z.string().email().max(254).optional(),
    description: z.string().trim().min(1).max(2000),
    lineItems: z
      .array(
        z
          .object({
            description: z.string().trim().min(1).max(500),
            quantity: z.number().int().min(1).max(1_000_000),
            unitPrice: moneyInput,
          })
          .strict(),
      )
      .min(1)
      .max(100),
    currency: z.literal("INR").default("INR"),
    taxRate: moneyInput.optional(),
    invoiceDate: dateInput.optional(),
    dueDate: dateInput.optional(),
  })
  .strict();

const outputSchema = z.object({
  id: z.string(),
  invoiceNumber: z.string(),
  customerName: z.string(),
  subtotal: z.string(),
  taxAmount: z.string(),
  totalAmount: z.string(),
  currency: z.string(),
  status: z.string(),
  createdAt: z.string(),
});

function taxRateToBps(value: number | string): number {
  const raw = String(value);
  if (!/^(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?$/.test(raw)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "The invoice amounts are invalid.",
      details: [
        { path: "taxRate", message: "Must be between 0 and 100 with at most two decimal places." },
      ],
    });
  }
  const [whole = "0", fraction = ""] = raw.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (bps > 10_000)
    throw new AppError("VALIDATION_ERROR", {
      message: "The invoice amounts are invalid.",
      details: [{ path: "taxRate", message: "Must be between 0 and 100." }],
    });
  return bps;
}

function invoiceNumber(): string {
  return `INV-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
}

export const createInvoiceTool = defineTool({
  name: "create_invoice",
  title: "Create invoice",
  description:
    "Create a DRAFT INR invoice owned by the authenticated user. Amounts are calculated by the server; this draft is not a legally issued GST tax invoice.",
  access: "write",
  requiredPermission: PERMISSIONS.INVOICE_WRITE,
  inputSchema,
  outputSchema,
  async handler(input, ctx) {
    await resolveUser(ctx.principal);
    const lineItems = input.lineItems.map((item, index) => {
      const unitPricePaise = rupeesToPaise(item.unitPrice, `lineItems.${index}.unitPrice`);
      return {
        description: item.description,
        quantity: item.quantity,
        unitPricePaise,
        amountPaise: safeProduct(unitPricePaise, item.quantity, `lineItems.${index}.amount`),
      };
    });
    const subtotalPaise = lineItems.reduce((sum, item) => {
      const total = sum + item.amountPaise;
      if (!Number.isSafeInteger(total) || total > 9_000_000_000_000_000)
        throw new AppError("VALIDATION_ERROR", {
          message: "The invoice amounts are invalid.",
          details: [{ path: "lineItems", message: "Calculated subtotal is too large." }],
        });
      return total;
    }, 0);
    const taxRateBps = input.taxRate === undefined ? undefined : taxRateToBps(input.taxRate);
    const taxAmountPaise = taxRateBps === undefined ? 0 : calculateTax(subtotalPaise, taxRateBps);
    const totalAmountPaise = subtotalPaise + taxAmountPaise;
    if (!Number.isSafeInteger(totalAmountPaise) || totalAmountPaise > 9_000_000_000_000_000)
      throw new AppError("VALIDATION_ERROR", {
        message: "The invoice amounts are invalid.",
        details: [{ path: "taxRate", message: "Calculated total is too large." }],
      });

    // A unique tenant + invoiceNumber index is the concurrency guard. Retry rare
    // collisions instead of relying on a count-then-insert race.
    let invoice;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        invoice = await Invoice.create({
          tenantId: ctx.principal.tenantId,
          userId: ctx.principal.userId,
          invoiceNumber: invoiceNumber(),
          customerName: input.customerName,
          ...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
          description: input.description,
          lineItems,
          currency: input.currency,
          subtotalPaise,
          ...(taxRateBps !== undefined ? { taxRateBps } : {}),
          taxAmountPaise,
          totalAmountPaise,
          status: "DRAFT",
          invoiceDate: input.invoiceDate ? new Date(input.invoiceDate) : new Date(),
          ...(input.dueDate ? { dueDate: new Date(input.dueDate) } : {}),
        });
        break;
      } catch (error) {
        if (
          !(error && typeof error === "object" && "code" in error && error.code === 11000) ||
          attempt === 2
        )
          throw error;
      }
    }
    if (!invoice) throw new Error("Invoice could not be created.");
    const safe = toSafeInvoice(invoice);
    return {
      id: safe.id,
      invoiceNumber: safe.invoiceNumber,
      customerName: safe.customerName,
      subtotal: safe.subtotal,
      taxAmount: safe.taxAmount,
      totalAmount: safe.totalAmount,
      currency: safe.currency,
      status: safe.status,
      createdAt: safe.createdAt,
    };
  },
});
