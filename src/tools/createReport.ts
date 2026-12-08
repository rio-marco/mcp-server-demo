import { z } from "zod";

import { Report, REPORT_CATEGORIES, REPORT_PRIORITIES } from "../models/report.js";
import { resolveUser } from "../services/userService.js";
import { PERMISSIONS } from "../types/principal.js";
import { toSafeReport } from "../utils/serialize.js";
import { defineTool } from "./types.js";

const inputSchema = z
  .object({
    title: z.string().min(1).max(200),
    summary: z.string().min(1).max(5000),
    category: z.enum(REPORT_CATEGORIES),
    priority: z.enum(REPORT_PRIORITIES).optional(),
  })
  .strict();

const outputSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  userId: z.string(),
  title: z.string(),
  summary: z.string(),
  category: z.string(),
  priority: z.string(),
  status: z.string(),
  createdAt: z.string(),
});

export const createReportTool = defineTool({
  name: "create_report",
  title: "Create report",
  description:
    "Create a new report owned by the authenticated user. Requires write permission; the owner and tenant are taken from the verified token.",
  access: "write",
  requiredPermission: PERMISSIONS.REPORT_WRITE,
  inputSchema,
  outputSchema,
  async handler(input, ctx) {
    // Ensures the account exists and is active before writing.
    await resolveUser(ctx.principal);

    const report = await Report.create({
      tenantId: ctx.principal.tenantId,
      userId: ctx.principal.userId,
      title: input.title,
      summary: input.summary,
      category: input.category,
      priority: input.priority ?? "medium",
      status: "draft",
    });

    return toSafeReport(report);
  },
});
