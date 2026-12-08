import { Types, type QueryFilter } from "mongoose";
import { z } from "zod";

import { Report, REPORT_CATEGORIES, REPORT_STATUSES, type ReportDoc } from "../models/report.js";
import { PERMISSIONS } from "../types/principal.js";
import { AppError } from "../utils/errors.js";
import { toSafeReport, type ReportSource } from "../utils/serialize.js";
import { defineTool } from "./types.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 10_000;
const CURSOR_VERSION = 1;
const MAX_CURSOR_LENGTH = 512;
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

interface CursorPayload {
  v: number;
  createdAt: string;
  id: string;
}

interface DecodedCursor {
  createdAt: Date;
  id: Types.ObjectId;
}

type ReportRow = ReportDoc & { _id: Types.ObjectId };

function invalidCursor(): AppError {
  return new AppError("VALIDATION_ERROR", {
    message: "The pagination cursor is invalid.",
    details: [{ path: "cursor", message: "Invalid cursor." }],
  });
}

function encodeCursor(createdAt: Date, id: string): string {
  const payload: CursorPayload = { v: CURSOR_VERSION, createdAt: createdAt.toISOString(), id };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw: string): DecodedCursor {
  if (raw.length > MAX_CURSOR_LENGTH) throw invalidCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  if (typeof parsed !== "object" || parsed === null) throw invalidCursor();
  const payload = parsed as Partial<CursorPayload>;
  if (
    payload.v !== CURSOR_VERSION ||
    typeof payload.createdAt !== "string" ||
    typeof payload.id !== "string" ||
    !OBJECT_ID_PATTERN.test(payload.id)
  ) {
    throw invalidCursor();
  }
  const createdAt = new Date(payload.createdAt);
  if (Number.isNaN(createdAt.getTime())) throw invalidCursor();
  return { createdAt, id: new Types.ObjectId(payload.id) };
}

const inputSchema = z
  .object({
    limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
    cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
    offset: z.number().int().min(0).max(MAX_OFFSET).optional(),
    status: z.enum(REPORT_STATUSES).optional(),
    category: z.enum(REPORT_CATEGORIES).optional(),
  })
  .strict()
  .refine((value) => !(value.cursor !== undefined && value.offset !== undefined), {
    message: "Provide either cursor or offset, not both.",
    path: ["cursor"],
  });

const reportItemSchema = z.object({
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

const outputSchema = z.object({
  items: z.array(reportItemSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
  limit: z.number().int(),
});

export const listReportsTool = defineTool({
  name: "list_reports",
  title: "List reports",
  description:
    "List reports owned by the authenticated user within their tenant, newest first. " +
    "Use the opaque nextCursor value to fetch the next page, or pass offset for legacy " +
    "positional paging. Page size is capped at 100.",
  access: "read",
  requiredPermission: PERMISSIONS.REPORT_READ,
  inputSchema,
  outputSchema,
  async handler(input, ctx) {
    const limit = input.limit ?? DEFAULT_LIMIT;

    // Ownership filters come ONLY from the verified principal.
    const filter: QueryFilter<ReportDoc> = {
      tenantId: ctx.principal.tenantId,
      userId: ctx.principal.userId,
    };
    if (input.status) filter.status = input.status;
    if (input.category) filter.category = input.category;

    const sort = { createdAt: -1 as const, _id: -1 as const };
    let rows: ReportRow[];

    if (input.cursor) {
      const cursor = decodeCursor(input.cursor);
      filter.$or = [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
      ];
      rows = (await Report.find(filter)
        .sort(sort)
        .limit(limit + 1)
        .lean()) as ReportRow[];
    } else {
      rows = (await Report.find(filter)
        .sort(sort)
        .skip(input.offset ?? 0)
        .limit(limit + 1)
        .lean()) as ReportRow[];
    }

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);
    const nextCursor = hasMore && last ? encodeCursor(last.createdAt, String(last._id)) : null;

    return {
      items: page.map((row) => toSafeReport(row as ReportSource)),
      nextCursor,
      hasMore,
      limit,
    };
  },
});
