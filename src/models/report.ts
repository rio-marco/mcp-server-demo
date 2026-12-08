import { model, Schema } from "mongoose";

export const REPORT_CATEGORIES = [
  "finance",
  "growth",
  "operations",
  "compliance",
  "other",
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const REPORT_PRIORITIES = ["low", "medium", "high", "critical"] as const;
export type ReportPriority = (typeof REPORT_PRIORITIES)[number];

export const REPORT_STATUSES = ["draft", "submitted", "approved", "archived"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export interface ReportDoc {
  tenantId: string;
  /** Owner, derived from the verified token subject. */
  userId: string;
  title: string;
  summary: string;
  category: ReportCategory;
  priority: ReportPriority;
  status: ReportStatus;
  createdAt: Date;
  updatedAt: Date;
}

const reportSchema = new Schema<ReportDoc>(
  {
    tenantId: { type: String, required: true, trim: true, maxlength: 128 },
    userId: { type: String, required: true, trim: true, maxlength: 256 },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    summary: { type: String, required: true, trim: true, maxlength: 5000 },
    category: { type: String, enum: REPORT_CATEGORIES, required: true },
    priority: { type: String, enum: REPORT_PRIORITIES, default: "medium" },
    status: { type: String, enum: REPORT_STATUSES, default: "draft" },
  },
  { timestamps: true, versionKey: false },
);

reportSchema.index({ tenantId: 1, userId: 1, createdAt: -1 }, { name: "by_tenant_user_created" });
reportSchema.index({ tenantId: 1, createdAt: -1 }, { name: "by_tenant_created" });

export const Report = model<ReportDoc>("Report", reportSchema);
