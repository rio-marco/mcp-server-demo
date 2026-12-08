import { Types } from "mongoose";
import { z } from "zod";

import { Invoice } from "../models/invoice.js";
import { resolveUser } from "../services/userService.js";
import { PERMISSIONS } from "../types/principal.js";
import { AppError } from "../utils/errors.js";
import { toSafeInvoice } from "../utils/serialize.js";
import { defineTool } from "./types.js";

const inputSchema = z.object({ invoiceId: z.string().regex(/^[a-f0-9]{24}$/i) }).strict();
const outputSchema = z.object({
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

export const getInvoiceTool = defineTool({
  name: "get_invoice",
  title: "Get invoice",
  description: "Retrieve an invoice belonging to the authenticated user and tenant.",
  access: "read",
  requiredPermission: PERMISSIONS.INVOICE_READ,
  inputSchema,
  outputSchema,
  async handler(input, ctx) {
    await resolveUser(ctx.principal);
    const invoice = await Invoice.findOne({
      _id: new Types.ObjectId(input.invoiceId),
      tenantId: ctx.principal.tenantId,
      userId: ctx.principal.userId,
    }).lean();
    if (!invoice) throw new AppError("NOT_FOUND", { message: "Invoice not found." });
    return toSafeInvoice(invoice);
  },
});
