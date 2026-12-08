import { z } from "zod";

import { Report } from "../models/report.js";
import { PERMISSIONS } from "../types/principal.js";
import { defineTool } from "./types.js";

const DAY_MS = 86_400_000;
const RANGE_DAYS = { "7d": 7, "30d": 30, "90d": 90 } as const;
type Range = keyof typeof RANGE_DAYS;

const inputSchema = z
  .object({
    range: z.enum(["7d", "30d", "90d"]).optional(),
  })
  .strict();

const outputSchema = z.object({
  range: z.string(),
  totalReports: z.number().int(),
  reportsByStatus: z.record(z.string(), z.number().int()),
  reportsByCategory: z.record(z.string(), z.number().int()),
  reportsLast7Days: z.number().int(),
  generatedAt: z.string(),
});

export const getDashboardStatsTool = defineTool({
  name: "get_dashboard_stats",
  title: "Get dashboard statistics",
  description:
    "Return report statistics that belong only to the authenticated user within their tenant.",
  access: "read",
  requiredPermission: PERMISSIONS.STATS_READ,
  inputSchema,
  outputSchema,
  async handler(input, ctx) {
    const range: Range = input.range ?? "30d";
    const days = RANGE_DAYS[range];
    const since = new Date(Date.now() - days * DAY_MS);

    // Ownership filters come ONLY from the verified principal.
    const ownership = { tenantId: ctx.principal.tenantId, userId: ctx.principal.userId };

    const [byStatus, byCategory, reportsLast7Days] = await Promise.all([
      Report.aggregate<{ _id: string; count: number }>([
        { $match: { ...ownership, createdAt: { $gte: since } } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Report.aggregate<{ _id: string; count: number }>([
        { $match: { ...ownership, createdAt: { $gte: since } } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
      ]),
      Report.countDocuments({
        ...ownership,
        createdAt: { $gte: new Date(Date.now() - 7 * DAY_MS) },
      }),
    ]);

    const statusRecord: Record<string, number> = {};
    let totalReports = 0;
    for (const row of byStatus) {
      statusRecord[row._id] = row.count;
      totalReports += row.count;
    }

    const categoryRecord: Record<string, number> = {};
    for (const row of byCategory) {
      categoryRecord[row._id] = row.count;
    }

    return {
      range,
      totalReports,
      reportsByStatus: statusRecord,
      reportsByCategory: categoryRecord,
      reportsLast7Days,
      generatedAt: new Date().toISOString(),
    };
  },
});
