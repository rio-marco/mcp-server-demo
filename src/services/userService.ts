import type { HydratedDocument } from "mongoose";

import { getConfig } from "../config/index.js";
import { User, type UserDoc } from "../models/user.js";
import type { Principal } from "../types/principal.js";
import { AppError } from "../utils/errors.js";

function suspended(): AppError {
  return new AppError("FORBIDDEN", { message: "This account is suspended." });
}

async function ensureActive(doc: HydratedDocument<UserDoc>): Promise<HydratedDocument<UserDoc>> {
  if (doc.status === "suspended") throw suspended();
  return doc;
}

/**
 * Resolves the authenticated principal to a persisted user. Identity always
 * comes from the verified token (tenantId + externalId), never from client
 * input. When JIT provisioning is disabled (the production default), unknown
 * identities are rejected.
 */
export async function resolveUser(principal: Principal): Promise<HydratedDocument<UserDoc>> {
  const existing = await User.findOne({
    tenantId: principal.tenantId,
    externalId: principal.userId,
  });
  if (existing) {
    const active = await ensureActive(existing);
    if (!active.lastLoginAt || Date.now() - active.lastLoginAt.getTime() > 60_000) {
      await User.updateOne({ _id: active._id }, { $set: { lastLoginAt: new Date() } });
    }
    return active;
  }

  if (!getConfig().jitProvision) {
    throw new AppError("FORBIDDEN", {
      message: "No account is provisioned for this identity.",
    });
  }

  const email = principal.email ?? `${principal.userId}@provisioned.invalid`;
  try {
    return await User.create({
      tenantId: principal.tenantId,
      externalId: principal.userId,
      email,
      displayName: principal.displayName ?? principal.email ?? principal.userId,
      roles: principal.roles,
      permissions: principal.permissions,
      status: "active",
      lastLoginAt: new Date(),
    });
  } catch (error) {
    // Handle a concurrent provisioning race by re-reading the document.
    const raced = await User.findOne({
      tenantId: principal.tenantId,
      externalId: principal.userId,
    });
    if (raced) return ensureActive(raced);
    throw error;
  }
}
