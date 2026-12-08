import { model, Schema } from "mongoose";

export const INVOICE_STATUSES = ["DRAFT"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** Monetary fields are integer paise; quantity is a positive integer. */
export interface InvoiceLineItem {
  description: string;
  quantity: number;
  unitPricePaise: number;
  amountPaise: number;
}

export interface InvoiceDoc {
  tenantId: string;
  userId: string;
  invoiceNumber: string;
  customerName: string;
  customerEmail?: string;
  description: string;
  lineItems: InvoiceLineItem[];
  currency: "INR";
  subtotalPaise: number;
  taxRateBps?: number;
  taxAmountPaise: number;
  totalAmountPaise: number;
  status: InvoiceStatus;
  invoiceDate: Date;
  dueDate?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const lineItemSchema = new Schema<InvoiceLineItem>(
  {
    description: { type: String, required: true, trim: true, maxlength: 500 },
    quantity: { type: Number, required: true, min: 1, max: 1_000_000 },
    unitPricePaise: { type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER },
    amountPaise: { type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER },
  },
  { _id: false },
);

const invoiceSchema = new Schema<InvoiceDoc>(
  {
    tenantId: { type: String, required: true, trim: true, maxlength: 128 },
    userId: { type: String, required: true, trim: true, maxlength: 256 },
    invoiceNumber: { type: String, required: true, maxlength: 64 },
    customerName: { type: String, required: true, trim: true, maxlength: 200 },
    customerEmail: { type: String, trim: true, lowercase: true, maxlength: 254 },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    lineItems: {
      type: [lineItemSchema],
      required: true,
      validate: [(items: unknown[]) => items.length > 0, "At least one line item is required."],
    },
    currency: { type: String, enum: ["INR"], required: true },
    subtotalPaise: { type: Number, required: true, min: 0 },
    taxRateBps: { type: Number, min: 0, max: 10_000 },
    taxAmountPaise: { type: Number, required: true, min: 0 },
    totalAmountPaise: { type: Number, required: true, min: 0 },
    status: { type: String, enum: INVOICE_STATUSES, default: "DRAFT", required: true },
    invoiceDate: { type: Date, required: true },
    dueDate: { type: Date },
  },
  { timestamps: true, versionKey: false },
);

invoiceSchema.index(
  { tenantId: 1, invoiceNumber: 1 },
  { unique: true, name: "unique_tenant_invoice_number" },
);
invoiceSchema.index(
  { tenantId: 1, userId: 1, createdAt: -1, _id: -1 },
  { name: "by_tenant_user_created" },
);

export const Invoice = model<InvoiceDoc>("Invoice", invoiceSchema);
