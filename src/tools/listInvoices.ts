import { Types, type QueryFilter } from "mongoose";
import { z } from "zod";

import { Invoice, INVOICE_STATUSES, type InvoiceDoc } from "../models/invoice.js";
import { resolveUser } from "../services/userService.js";
import { PERMISSIONS } from "../types/principal.js";
import { AppError } from "../utils/errors.js";
import { toSafeInvoice } from "../utils/serialize.js";
import { defineTool } from "./types.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const inputSchema = z
  .object({
    limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
    offset: z.number().int().min(0).max(10_000).optional(),
    cursor: z.string().min(1).max(512).optional(),
    status: z.enum(INVOICE_STATUSES).optional(),
  })
  .strict()
  .refine((value) => !(value.cursor !== undefined && value.offset !== undefined), {
    message: "Provide either cursor or offset, not both.",
    path: ["cursor"],
  });
const invoiceItemSchema = z.object({
  id: z.string(),
  invoiceNumber: z.string(),
  customerName: z.string(),
  customerEmail: z.string().optional(),
  description: z.string(),
  lineItems: z.array(
    z.object({
      description: z.string(),
      quantity: z.number(),
      unitPrice: z.string(),
      amount: z.string(),
    }),
  ),
  currency: z.string(),
  subtotal: z.string(),
  taxRate: z.string().optional(),
  taxAmount: z.string(),
  totalAmount: z.string(),
  status: z.string(),
  invoiceDate: z.string(),
  dueDate: z.string().optional(),
  createdAt: z.string(),
});
const outputSchema = z.object({
  items: z.array(invoiceItemSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
  limit: z.number().int(),
});
interface CursorPayload {
  v: 1;
  createdAt: string;
  id: string;
}

function invalidCursor(): AppError {
  return new AppError("VALIDATION_ERROR", {
    message: "The pagination cursor is invalid.",
    details: [{ path: "cursor", message: "Invalid cursor." }],
  });
}
function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(
    JSON.stringify({ v: 1, createdAt: createdAt.toISOString(), id } satisfies CursorPayload),
  ).toString("base64url");
}
function decodeCursor(raw: string): { createdAt: Date; id: Types.ObjectId } {
  try {
    const value = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Partial<CursorPayload>;
    const createdAt = new Date(value.createdAt ?? "");
    if (
      value.v !== 1 ||
      !value.id ||
      !/^[a-f0-9]{24}$/i.test(value.id) ||
      !Number.isFinite(createdAt.getTime())
    )
      throw invalidCursor();
    return { createdAt, id: new Types.ObjectId(value.id) };
  } catch {
    throw invalidCursor();
  }
}

export const listInvoicesTool = defineTool({
  name: "list_invoices",
  title: "List invoices",
  description:
    "List invoices owned by the authenticated user within their tenant, newest first. Page size is capped at 100.",
  access: "read",
  requiredPermission: PERMISSIONS.INVOICE_READ,
  inputSchema,
  outputSchema,
  async handler(input, ctx) {
    await resolveUser(ctx.principal);
    const limit = input.limit ?? DEFAULT_LIMIT;
    const filter: QueryFilter<InvoiceDoc> = {
      tenantId: ctx.principal.tenantId,
      userId: ctx.principal.userId,
    };
    if (input.status) filter.status = input.status;
    const sort = { createdAt: -1 as const, _id: -1 as const };
    let rows;
    if (input.cursor) {
      const cursor = decodeCursor(input.cursor);
      filter.$or = [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
      ];
      rows = await Invoice.find(filter)
        .sort(sort)
        .limit(limit + 1)
        .lean();
    } else {
      rows = await Invoice.find(filter)
        .sort(sort)
        .skip(input.offset ?? 0)
        .limit(limit + 1)
        .lean();
    }
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);
    return {
      items: page.map((row) => toSafeInvoice(row)),
      nextCursor: hasMore && last ? encodeCursor(last.createdAt, String(last._id)) : null,
      hasMore,
      limit,
    };
  },
});
