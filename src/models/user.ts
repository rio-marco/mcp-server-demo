import { model, Schema } from "mongoose";

export const USER_STATUSES = ["active", "suspended"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export interface UserDoc {
  tenantId: string;
  /** Stable user id from the verified token subject (never client-supplied). */
  externalId: string;
  email: string;
  displayName: string;
  roles: string[];
  permissions: string[];
  status: UserStatus;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDoc>(
  {
    tenantId: { type: String, required: true, trim: true, maxlength: 128 },
    externalId: { type: String, required: true, trim: true, maxlength: 256 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 320 },
    displayName: { type: String, required: true, trim: true, maxlength: 200 },
    roles: { type: [String], default: [] },
    permissions: { type: [String], default: [] },
    status: { type: String, enum: USER_STATUSES, default: "active" },
    lastLoginAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

userSchema.index({ tenantId: 1, externalId: 1 }, { unique: true, name: "uniq_tenant_external" });
userSchema.index({ tenantId: 1, email: 1 }, { unique: true, name: "uniq_tenant_email" });

export const User = model<UserDoc>("User", userSchema);
