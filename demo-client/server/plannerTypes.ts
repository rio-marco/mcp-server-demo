export type JsonSchema = Record<string, unknown>;

export interface ToolDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: JsonSchema;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type Action = "create" | "get" | "list" | "convert" | "update" | "delete" | "execute";

export interface ToolCandidate {
  toolName: string;
  description: string;
  score: number;
}

export interface InvalidField {
  field: string;
  message: string;
}

export interface PlannerOptions {
  overrides?: Record<string, unknown>;
  isWriteTool?: (tool: ToolDefinition) => boolean;
}

export interface PlannerResult {
  toolName: string;
  arguments: Record<string, unknown>;
  explanation: string;
  confidence: number;
  missingFields: string[];
  unsupportedFields: string[];
  invalidFields: InvalidField[];
  requiresConfirmation: boolean;
  matched: boolean;
  ambiguous: boolean;
  clarification?: string;
  candidates: ToolCandidate[];
}

export interface ScoreContext {
  prompt: string;
  tokens: string[];
  actions: Set<Action>;
  normalizedPrompt: string;
}

export interface ExtractionContext {
  prompt: string;
  tokens: string[];
  properties: PropertyInfo[];
}

export interface PropertyInfo {
  name: string;
  schema: JsonSchema;
  required: boolean;
  aliases: string[];
}

export interface DomainAdapter {
  id: string;
  appliesTo(tool: ToolDefinition): boolean;
  scoreBoost(context: ScoreContext, tool: ToolDefinition): number;
  aliasesFor(property: string, schema: JsonSchema): string[];
  detectUnsupported?(context: ExtractionContext, tool: ToolDefinition): string[];
}
