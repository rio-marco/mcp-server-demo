import { model, Schema } from "mongoose";

export const AUDIT_OUTCOMES = ["success", "denied", "error"] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export interface AuditLogDoc {
  requestId: string;
  tenantId?: string;
  userId?: string;
  action: string;
  tool?: string;
  resource?: string;
  outcome: AuditOutcome;
  ip?: string;
  userAgent?: string;
  /** Sanitized, non-sensitive metadata only. */
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

const auditLogSchema = new Schema<AuditLogDoc>(
  {
    requestId: { type: String, required: true, maxlength: 128 },
    tenantId: { type: String, maxlength: 128 },
    userId: { type: String, maxlength: 256 },
    action: { type: String, required: true, maxlength: 200 },
    tool: { type: String, maxlength: 100 },
    resource: { type: String, maxlength: 256 },
    outcome: { type: String, enum: AUDIT_OUTCOMES, required: true },
    ip: { type: String, maxlength: 128 },
    userAgent: { type: String, maxlength: 512 },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

auditLogSchema.index({ createdAt: -1 }, { name: "by_created" });
auditLogSchema.index({ tenantId: 1, createdAt: -1 }, { name: "by_tenant_created" });
auditLogSchema.index({ userId: 1, createdAt: -1 }, { name: "by_user_created" });
auditLogSchema.index({ tool: 1, createdAt: -1 }, { name: "by_tool_created" });

export const AuditLog = model<AuditLogDoc>("AuditLog", auditLogSchema);
