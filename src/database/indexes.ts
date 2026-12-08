import type { Config } from "../config/index.js";
import { getLogger } from "../logging/index.js";
import { AuditLog } from "../models/auditLog.js";
import { Invoice } from "../models/invoice.js";
import { Report } from "../models/report.js";
import { User } from "../models/user.js";

/**
 * Creates all declared indexes and, when configured, the audit-log TTL index.
 * Called explicitly at startup so indexes exist even when autoIndex is disabled
 * in production.
 */
export async function ensureIndexes(config: Config): Promise<void> {
  await Promise.all([User.init(), Report.init(), Invoice.init(), AuditLog.init()]);

  if (config.audit.retentionDays !== undefined) {
    await AuditLog.collection.createIndex(
      { createdAt: 1 },
      {
        name: "audit_ttl",
        expireAfterSeconds: config.audit.retentionDays * 86_400,
        background: true,
      },
    );
  }

  getLogger().info({ event: "db_indexes_ready" }, "Database indexes ensured");
}
