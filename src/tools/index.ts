import { createReportTool } from "./createReport.js";
import { createInvoiceTool } from "./createInvoice.js";
import { getInvoiceTool } from "./getInvoice.js";
import { getDashboardStatsTool } from "./getDashboardStats.js";
import { getUserProfileTool } from "./getUserProfile.js";
import { listReportsTool } from "./listReports.js";
import { listInvoicesTool } from "./listInvoices.js";
import type { ToolDefinition } from "./types.js";

export const tools: ToolDefinition[] = [
  getUserProfileTool,
  getDashboardStatsTool,
  createReportTool,
  listReportsTool,
  createInvoiceTool,
  getInvoiceTool,
  listInvoicesTool,
];

const byName = new Map<string, ToolDefinition>(tools.map((tool) => [tool.name, tool]));

export function getTool(name: string): ToolDefinition | undefined {
  return byName.get(name);
}

export function toolNames(): string[] {
  return tools.map((tool) => tool.name);
}

export type { ToolContext, ToolDefinition } from "./types.js";
