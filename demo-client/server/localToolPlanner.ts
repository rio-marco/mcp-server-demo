import { coinremitterPlannerAdapter } from "./coinremitterPlannerAdapter.js";
import { jsonSchemaToZod, requiresConfirmation } from "./schema.js";
import type {
  Action,
  DomainAdapter,
  ExtractionContext,
  InvalidField,
  JsonSchema,
  PlannerOptions,
  PlannerResult,
  PropertyInfo,
  ScoreContext,
  ToolCandidate,
  ToolDefinition,
} from "./plannerTypes.js";

const ADAPTERS: DomainAdapter[] = [coinremitterPlannerAdapter];

const MIN_MATCH_SCORE = 5;
const AMBIGUITY_MARGIN = 1.5;
const AMBIGUITY_RATIO = 0.85;
const DOMAIN_CONCEPTS = new Set([
  "invoice","bill","receipt","payment","report","profile","user","account","member",
  "weather","forecast","currency","crypto","fiat","rate","order","status","dashboard","stat",
]);
const PROVIDER_HINTS = new Set(["coinremitter","application","app","internal","local"]);

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "for",
  "to",
  "of",
  "and",
  "or",
  "with",
  "in",
  "on",
  "at",
  "from",
  "by",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "please",
  "can",
  "could",
  "would",
  "should",
  "i",
  "me",
  "my",
  "we",
  "our",
  "you",
  "your",
  "it",
  "this",
  "that",
  "these",
  "those",
  "after",
  "before",
  "current",
  "now",
  "some",
  "any",
]);

const ACTION_WORDS: Record<Action, string[]> = {
  create: ["create", "make", "generate", "issue", "new", "open", "raise", "add"],
  get: [
    "get",
    "fetch",
    "retrieve",
    "show",
    "view",
    "lookup",
    "find",
    "read",
    "check",
    "inspect",
    "status",
    "detail",
    "describe",
  ],
  list: ["list", "supported", "available", "enumerate", "browse"],
  convert: ["convert", "conversion", "exchange", "rate", "price", "quote", "worth", "valuation"],
  update: ["update", "edit", "modify", "change", "patch"],
  delete: ["delete", "remove", "cancel", "destroy", "void", "drop"],
  execute: ["execute", "run", "call", "invoke", "trigger"],
};

const ACTION_INDEX = new Map<string, Action>();
for (const [action, words] of Object.entries(ACTION_WORDS) as [Action, string[]][]) {
  for (const word of words) ACTION_INDEX.set(word, action);
}

const SYNONYM_GROUPS: string[][] = [
  ["create", "make", "generate", "issue", "new", "open", "raise"],
  ["get", "fetch", "retrieve", "show", "view", "lookup", "find", "read", "check", "inspect", "status"],
  ["list", "supported", "available", "enumerate", "browse"],
  ["convert", "conversion", "exchange", "rate", "price", "quote", "worth", "valuation"],
  ["update", "edit", "modify", "change", "patch"],
  ["delete", "remove", "cancel", "destroy", "void"],
  ["invoice", "bill", "receipt"],
  ["currency", "coin", "cryptocurrency", "crypto", "token", "asset", "symbol"],
  ["customer", "client", "buyer", "payer", "recipient"],
  ["id", "identifier", "reference"],
  ["amount", "total", "sum", "value", "quantity", "qty"],
  ["email", "mail"],
  ["description", "note", "memo", "remark", "purpose"],
  ["network", "chain"],
  ["wallet", "address"],
  ["weather", "forecast", "temperature", "climate"],
  ["user", "account", "member"],
];

const CONCEPT_INDEX = new Map<string, string>();
for (const group of SYNONYM_GROUPS) {
  const concept = group[0]!;
  for (const word of group) CONCEPT_INDEX.set(word, concept);
}

const CRYPTO_SYMBOLS = new Set([
  "BTC",
  "ETH",
  "USDT",
  "USDC",
  "BNB",
  "XRP",
  "ADA",
  "SOL",
  "DOGE",
  "TRX",
  "LTC",
  "BCH",
  "DOT",
  "MATIC",
  "AVAX",
  "SHIB",
  "DAI",
  "XMR",
  "ATOM",
  "ETC",
  "XLM",
  "ALGO",
  "NEAR",
  "APT",
  "ARB",
  "OP",
  "FIL",
  "VET",
  "HBAR",
  "ICP",
  "MKR",
  "AAVE",
  "CRO",
  "TON",
  "UNI",
  "LINK",
]);

const CRYPTO_NAMES: Record<string, string> = {
  tether: "USDT",
  bitcoin: "BTC",
  ethereum: "ETH",
  ether: "ETH",
  ripple: "XRP",
  cardano: "ADA",
  solana: "SOL",
  dogecoin: "DOGE",
  tron: "TRX",
  litecoin: "LTC",
  binance: "BNB",
  polkadot: "DOT",
  polygon: "MATIC",
  avalanche: "AVAX",
  shiba: "SHIB",
};

const FIAT_CODES = new Set([
  "USD",
  "EUR",
  "GBP",
  "INR",
  "JPY",
  "CAD",
  "AUD",
  "CHF",
  "NZD",
  "SGD",
  "CNY",
  "HKD",
  "AED",
  "SAR",
  "ZAR",
  "BRL",
  "MXN",
  "KRW",
  "SEK",
  "NOK",
  "DKK",
  "PLN",
  "TRY",
  "THB",
  "IDR",
  "MYR",
  "PHP",
  "VND",
]);

const FIAT_NAMES: Record<string, string> = {
  dollar: "USD",
  dollars: "USD",
  buck: "USD",
  bucks: "USD",
  rupee: "INR",
  rupees: "INR",
  euro: "EUR",
  euros: "EUR",
  pound: "GBP",
  pounds: "GBP",
  sterling: "GBP",
  yen: "JPY",
};

function singularize(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.endsWith("sses")) return token.slice(0, -2);
  if (token.endsWith("ses")) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

export function tokenize(text: string): string[] {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return expanded
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(singularize);
}

function normalizePrompt(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function conceptOf(token: string): string | undefined {
  return CONCEPT_INDEX.get(token);
}

function actionsOf(tokens: string[]): Set<Action> {
  const result = new Set<Action>();
  for (const token of tokens) {
    const action = ACTION_INDEX.get(token);
    if (action) result.add(action);
  }
  return result;
}

function schemaType(schema: JsonSchema): string | undefined {
  if (typeof schema.type === "string") return schema.type;
  if (Array.isArray(schema.type)) {
    const match = schema.type.find((value) => typeof value === "string" && value !== "null");
    if (typeof match === "string") return match;
  }
  return undefined;
}

function enumValues(schema: JsonSchema): unknown[] | undefined {
  return Array.isArray(schema.enum) && schema.enum.length ? schema.enum : undefined;
}

function schemaProperties(schema: JsonSchema | undefined): Record<string, JsonSchema> {
  if (!schema || typeof schema.properties !== "object" || Array.isArray(schema.properties))
    return {};
  return schema.properties as Record<string, JsonSchema>;
}

function requiredProperties(schema: JsonSchema | undefined): string[] {
  return schema && Array.isArray(schema.required)
    ? schema.required.filter((value): value is string => typeof value === "string")
    : [];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

interface ToolProfile {
  tool: ToolDefinition;
  nameTokens: Set<string>;
  descriptionTokens: Set<string>;
  propertyTokens: Set<string>;
  nameConcepts: Set<string>;
  descriptionConcepts: Set<string>;
  propertyConcepts: Set<string>;
  toolActions: Set<Action>;
  spacedName: string;
  providerHints: Set<string>;
  domainConcepts: Set<string>;
}

function schemaTokenText(schema: JsonSchema | undefined, depth = 0): string {
  if (!schema || depth > 2) return "";
  const parts: string[] = [];
  if (typeof schema.description === "string") parts.push(schema.description);
  if (typeof schema.title === "string") parts.push(schema.title);
  for (const value of enumValues(schema) ?? []) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      parts.push(String(value));
    }
  }
  for (const [name, child] of Object.entries(schemaProperties(schema))) {
    parts.push(name, name.replace(/[-_]/g, " "));
    parts.push(schemaTokenText(child, depth + 1));
  }
  const items = schema.items;
  if (items && typeof items === "object" && !Array.isArray(items)) {
    parts.push(schemaTokenText(items as JsonSchema, depth + 1));
  }
  return parts.filter(Boolean).join(" ");
}

function buildProfile(tool: ToolDefinition): ToolProfile {
  const nameTokens = tokenize(tool.name);
  const descriptionTokens = tokenize(
    [tool.title ?? "", tool.description ?? ""].filter(Boolean).join(" "),
  );
  const propertyText = schemaTokenText(tool.inputSchema);
  const propertyTokens = tokenize(propertyText);
  const providerHints = new Set<string>();
  for (const token of [...nameTokens, ...descriptionTokens, ...propertyTokens]) {
    if (PROVIDER_HINTS.has(token)) providerHints.add(token);
  }
  const domainConcepts = new Set<string>();
  for (const token of [...nameTokens, ...descriptionTokens, ...propertyTokens]) {
    const concept = conceptOf(token);
    if (concept && DOMAIN_CONCEPTS.has(concept)) domainConcepts.add(concept);
    if (DOMAIN_CONCEPTS.has(token)) domainConcepts.add(token);
  }
  return {
    tool,
    nameTokens: new Set(nameTokens),
    descriptionTokens: new Set(descriptionTokens),
    propertyTokens: new Set(propertyTokens),
    nameConcepts: new Set(
      nameTokens.map(conceptOf).filter((value): value is string => Boolean(value)),
    ),
    descriptionConcepts: new Set(
      descriptionTokens.map(conceptOf).filter((value): value is string => Boolean(value)),
    ),
    propertyConcepts: new Set(
      propertyTokens.map(conceptOf).filter((value): value is string => Boolean(value)),
    ),
    toolActions: actionsOf([...nameTokens, ...descriptionTokens]),
    spacedName: nameTokens.join(" "),
    providerHints,
    domainConcepts,
  };
}

function promptHasInvoiceId(prompt: string): boolean {
  return /\b(?:invoice\s*(?:id|number|no\.?|#)|id|number|no\.?|#)\b/i.test(prompt) &&
    /\b[A-Za-z0-9_-]{3,}\b/.test(prompt);
}

function idCandidates(prompt: string): string[] {
  return prompt.split(/[^A-Za-z0-9_-]+/).filter((token) => token.length >= 3 && /[0-9]/.test(token));
}

function schemaPattern(schema: JsonSchema): RegExp | undefined {
  const pattern = typeof schema.pattern === "string" ? schema.pattern : undefined;
  if (!pattern || pattern.length > 256) return undefined;
  try {
    return new RegExp(`^(?:${pattern})$`);
  } catch {
    return undefined;
  }
}

function schemaIdCompatibilityScore(prompt: string, tool: ToolDefinition): number {
  const candidates = idCandidates(prompt);
  if (!candidates.length) return 0;
  const props = schemaProperties(tool.inputSchema);
  const idProps = Object.entries(props).filter(([name]) => /(^|_)(id|identifier|reference|number|no)$|invoice_?id/i.test(name));
  if (!idProps.length) return 0;
  let score = 0;
  for (const [, schema] of idProps) {
    const pattern = schemaPattern(schema);
    if (!pattern) continue;
    let matched = false;
    let mismatched = false;
    for (const candidate of candidates) {
      if (pattern.test(candidate)) matched = true;
      else if (candidate.length >= 6) mismatched = true;
    }
    if (matched) score += 8;
    else if (mismatched) score -= 4;
  }
  return score;
}

function scoreTool(context: ScoreContext, profile: ToolProfile): number {
  let score = 0;
  const promptTokens = context.tokens.filter((token) => !STOP_WORDS.has(token));
  const promptConcepts = new Set(
    promptTokens.map(conceptOf).filter((value): value is string => Boolean(value)),
  );
  const promptDomainConcepts = new Set(
    [...promptConcepts, ...promptTokens].filter((value) => DOMAIN_CONCEPTS.has(value)),
  );
  const promptProviders = new Set(promptTokens.filter((token) => PROVIDER_HINTS.has(token)));

  for (const token of promptTokens) {
    if (/^\d+(?:[.,]\d+)?$/.test(token)) continue;
    if (profile.nameTokens.has(token)) {
      score += 5;
      continue;
    }
    if (profile.descriptionTokens.has(token)) {
      score += 2;
      continue;
    }
    if (profile.propertyTokens.has(token)) {
      score += 1;
      continue;
    }
    const concept = conceptOf(token);
    if (!concept) continue;
    if (profile.nameConcepts.has(concept)) score += 3;
    else if (profile.descriptionConcepts.has(concept)) score += 1.5;
    else if (profile.propertyConcepts.has(concept)) score += 0.75;
  }

  const promptActions = context.actions;
  const commonActions = [...promptActions].filter((action) => profile.toolActions.has(action));
  if (commonActions.length) score += commonActions.length * 4;
  else if (promptActions.size && profile.toolActions.size) score -= 3;

  const normalizedName = normalizePrompt(profile.tool.name);
  if (normalizedName.length >= 6 && context.normalizedPrompt.includes(normalizedName)) score += 14;
  else if (
    profile.spacedName.length >= 6 &&
    context.normalizedPrompt.includes(profile.spacedName)
  )
    score += 6;

  // Entity/domain relevance and negative relevance.
  for (const concept of promptDomainConcepts) {
    if (profile.domainConcepts.has(concept) || profile.nameConcepts.has(concept) || profile.descriptionConcepts.has(concept)) {
      score += 5;
    } else {
      score -= 4;
    }
  }

  // Provider hints from prompt must not pull in unrelated providers/entities.
  if (promptProviders.size) {
    const providerMatches = [...promptProviders].filter((provider) => profile.providerHints.has(provider));
    if (providerMatches.length) score += providerMatches.length * 6;
    else if (profile.providerHints.size) score -= 5;
  } else if (profile.providerHints.size && promptDomainConcepts.size) {
    // Generic prompt: avoid preferring provider-specific tool unless semantics require it.
    score -= 1.5;
  }

  // Generic application-context hints should prefer non-provider-specific internal tools.
  const hasApplicationContext = /\b(application|app|internal|local|my)\b/i.test(context.prompt);
  if (hasApplicationContext && !profile.providerHints.has("coinremitter") && profile.domainConcepts.has("invoice")) {
    score += 3;
  }
  if (hasApplicationContext && profile.providerHints.has("coinremitter") && !/\bcoinremitter\b/i.test(context.prompt)) {
    score -= 3;
  }

  // Argument/schema relevance for common identifier-based requests.
  const hasIdProperty = [...profile.propertyTokens].some((token) =>
    ["id", "identifier", "reference", "number"].includes(token),
  );
  if (promptHasInvoiceId(context.prompt) && hasIdProperty && profile.domainConcepts.has("invoice")) {
    score += 4;
    score += schemaIdCompatibilityScore(context.prompt, profile.tool);
  }
  if (/\b(invoice|bill|receipt)\b/i.test(context.prompt) && !profile.domainConcepts.has("invoice")) {
    score -= 8;
  }
  if (/\b(profile|account)\b/i.test(context.prompt) && !profile.domainConcepts.has("profile") && !profile.domainConcepts.has("user")) {
    // no-op; only penalize clear mismatches below
  }
  if (/\b(my|user|account|profile)\b/i.test(context.prompt) && profile.domainConcepts.has("profile")) {
    score += 2;
  }

  for (const adapter of ADAPTERS) {
    if (adapter.appliesTo(profile.tool)) score += adapter.scoreBoost(context, profile.tool);
  }

  return Math.round(score * 100) / 100;
}

function confidenceFor(top: number, second: number): number {
  if (top <= 0) return 0;
  const margin = Math.max(0, top - second);
  const value = top / (top + 6) + Math.min(0.2, margin / 40);
  return Math.round(Math.min(0.99, Math.max(0.2, value)) * 100) / 100;
}

function candidatesFor(scored: { profile: ToolProfile; score: number }[]): ToolCandidate[] {
  return scored
    .filter((entry) => entry.score > 0)
    .slice(0, 3)
    .map((entry) => ({
      toolName: entry.profile.tool.name,
      description: entry.profile.tool.description ?? entry.profile.tool.title ?? "",
      score: entry.score,
    }));
}

function selectTool(
  prompt: string,
  tools: ToolDefinition[],
):
  | { kind: "none"; candidates: ToolCandidate[] }
  | {
      kind: "ambiguous";
      candidates: ToolCandidate[];
      clarification: string;
    }
  | { kind: "selected"; profile: ToolProfile; confidence: number; candidates: ToolCandidate[] } {
  if (!tools.length) return { kind: "none", candidates: [] };

  const tokens = tokenize(prompt);
  const context: ScoreContext = {
    prompt,
    tokens,
    actions: actionsOf(tokens),
    normalizedPrompt: normalizePrompt(prompt),
  };
  const scored = tools
    .map((tool) => ({ profile: buildProfile(tool), score: 0 }))
    .map((entry) => ({ ...entry, score: scoreTool(context, entry.profile) }))
    .sort((a, b) => b.score - a.score || a.profile.tool.name.localeCompare(b.profile.tool.name));

  const top = scored[0];
  if (!top || top.score < MIN_MATCH_SCORE) {
    return { kind: "none", candidates: candidatesFor(scored) };
  }

  const relevant = scored.filter((entry) => entry.score >= MIN_MATCH_SCORE && entry.score >= top.score - 4);
  let topGroup = relevant.filter(
    (entry) => entry.score >= top.score * AMBIGUITY_RATIO && top.score - entry.score <= AMBIGUITY_MARGIN,
  );

  // Focused tie-break: when candidates share the same intent/domain but differ by
  // provider/schema compatibility, prefer the only clearly compatible one.
  if (topGroup.length > 1) {
    const ids = idCandidates(prompt);
    if (ids.length) {
      const compatible = topGroup.filter((entry) => schemaIdCompatibilityScore(prompt, entry.profile.tool) > 0);
      const incompatible = topGroup.filter((entry) => schemaIdCompatibilityScore(prompt, entry.profile.tool) < 0);
      if (compatible.length === 1 && incompatible.length >= 1) {
        topGroup = compatible;
      }
    }
  }
  if (topGroup.length > 1) {
    const hasApplicationContext = /\b(application|app|internal|local|my)\b/i.test(prompt);
    const mentionsCoinremitter = /\bcoinremitter\b/i.test(prompt);
    if (hasApplicationContext && !mentionsCoinremitter) {
      const nonProvider = topGroup.filter((entry) => !entry.profile.providerHints.has("coinremitter"));
      const provider = topGroup.filter((entry) => entry.profile.providerHints.has("coinremitter"));
      if (nonProvider.length === 1 && provider.length >= 1) {
        topGroup = nonProvider;
      }
    }
    if (mentionsCoinremitter) {
      const provider = topGroup.filter((entry) => entry.profile.providerHints.has("coinremitter"));
      if (provider.length === 1) topGroup = provider;
    }
  }

  const candidates = candidatesFor(relevant.length ? relevant : scored);
  if (topGroup.length > 1) {
    return {
      kind: "ambiguous",
      candidates,
      clarification: `More than one discovered tool matches this request (${candidates
        .map((candidate) => candidate.toolName)
        .join(", ")}). Please name the tool or describe the action more specifically.`,
    };
  }

  const selected = topGroup[0] ?? top;

  return {
    kind: "selected",
    profile: selected.profile,
    confidence: confidenceFor(selected.score, scored.find((entry)=>entry.profile.tool.name !== selected.profile.tool.name)?.score ?? 0),
    candidates,
  };
}

function buildAliases(
  name: string,
  schema: JsonSchema,
  adapter: DomainAdapter | undefined,
): string[] {
  const aliases = new Set<string>();
  const add = (value: string | undefined) => {
    const trimmed = value?.trim().toLowerCase();
    if (trimmed) aliases.add(trimmed);
  };

  add(name);
  add(name.replace(/[-_]/g, " "));
  add(splitWords(name).join(" "));
  for (const alias of adapter?.aliasesFor(name, schema) ?? []) add(alias);

  return [...aliases].sort((a, b) => b.length - a.length);
}

function propertiesFor(tool: ToolDefinition, adapter: DomainAdapter | undefined): PropertyInfo[] {
  const schema = tool.inputSchema ?? { type: "object", properties: {} };
  const properties = schemaProperties(schema);
  const required = requiredProperties(schema);
  return Object.entries(properties).map(([name, propertySchema]) => ({
    name,
    schema: propertySchema,
    required: required.includes(name),
    aliases: buildAliases(name, propertySchema, adapter),
  }));
}

function findAssignedValue(prompt: string, aliases: string[]): string | undefined {
  const lower = prompt.toLowerCase();
  for (const alias of aliases) {
    let index = 0;
    while (index < lower.length) {
      const found = lower.indexOf(alias, index);
      if (found < 0) break;
      const before = found === 0 ? "" : lower[found - 1]!;
      const after = lower[found + alias.length] ?? "";
      if ((before && /[a-z0-9]/.test(before)) || (after && /[a-z0-9]/.test(after))) {
        index = found + alias.length;
        continue;
      }
      const rest = prompt.slice(found + alias.length);
      const match = rest.match(/^\s*(?:is|are|was|were|equals?|:|=|=>|as)\s+(.+)$/is);
      if (match?.[1]) {
        const value = cleanAssignedValue(match[1]);
        if (value) return value;
      }
      index = found + alias.length;
    }
  }
  return undefined;
}

function cleanAssignedValue(raw: string): string | undefined {
  let value = raw.trim();
  const quoted = value.match(/^["']([^"']+)["']/);
  if (quoted?.[1]) return quoted[1].trim();
  const stop = value.search(/[;\n]|,\s|\.\s/);
  if (stop >= 0) value = value.slice(0, stop);
  value = value.replace(/[.!?]+$/, "").trim();
  return value || undefined;
}

function findQuotedAfterAlias(prompt: string, aliases: string[]): string | undefined {
  const lower = prompt.toLowerCase();
  for (const alias of aliases) {
    const found = lower.indexOf(alias);
    if (found < 0) continue;
    const window = prompt.slice(found + alias.length, found + alias.length + 100);
    const match = window.match(/^[^"']{0,24}["']([^"']+)["']/);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return undefined;
}

function findIdValue(prompt: string): string | undefined {
  const patterns = [
    /[A-Za-z]+\s+(?:id|number|no\.?|#|code)\s*(?:is|:|=)?\s*["']?([A-Za-z0-9_-]{2,})/i,
    /(?:id|number|no\.?|#|code)\s*(?:is|:|=)\s*["']?([A-Za-z0-9_-]{2,})/i,
    /["']([A-Za-z0-9_-]{3,})["']/,
  ];
  for (const pattern of patterns) {
    const match = prompt.match(pattern);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function findIdByPattern(prompt: string, schema: JsonSchema): string | undefined {
  const pattern = typeof schema.pattern === "string" ? schema.pattern : undefined;
  if (!pattern || pattern.length > 256) return undefined;
  let expression: RegExp;
  try {
    expression = new RegExp(`^(?:${pattern})$`);
  } catch {
    return undefined;
  }
  const tokens = prompt.split(/[^A-Za-z0-9_-]+/).filter(Boolean);
  for (const token of tokens) {
    if (!/\d/.test(token)) continue;
    if (expression.test(token)) return token;
  }
  return undefined;
}

function findNameValue(prompt: string, aliases: string[]): string | undefined {
  const patterns = [
    /\b(?:customer|client|recipient|payer|buyer|bill(?:ed|ing)?\s+to)\s+(?:name\s+)?(?:is|:|=)\s*["']?([A-Z][A-Za-z'-]*(?:\s+[A-Z][A-Za-z'-]*){0,2})/,
    /\b(?:customer|client|recipient|payer|buyer|bill(?:ed|ing)?\s+to)\s+(?:name\s+)?(?:is|:|=)?\s*["']?([A-Z][A-Za-z'-]*(?:\s+[A-Z][A-Za-z'-]*){0,2})/,
    /\bname\s+(?:is|:|=)\s*["']?([A-Z][A-Za-z'-]*(?:\s+[A-Z][A-Za-z'-]*){0,2})/,
  ];
  for (const pattern of patterns) {
    const match = prompt.match(pattern);
    if (match?.[1]) {
      const value = match[1].replace(/[.,;:]+$/, "").trim();
      if (value) return value;
    }
  }
  return findQuotedAfterAlias(prompt, aliases);
}

interface NumericCandidate {
  value: string;
  index: number;
}

function numericCandidates(prompt: string): NumericCandidate[] {
  const result: NumericCandidate[] = [];
  const expression = /(?<![A-Za-z0-9])(\d[\d,]*(?:\.\d+)?)(?![A-Za-z0-9])/g;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(prompt)) !== null) {
    if (!match[1]) continue;
    result.push({ value: match[1].replace(/,/g, ""), index: match.index });
  }
  return result;
}

function findNumberValue(prompt: string, name: string): string | undefined {
  const candidates = numericCandidates(prompt);
  if (!candidates.length) return undefined;
  const lower = prompt.toLowerCase();
  const amountContext = /(amount|total|price|value|worth|quantity|qty|sum|limit|for)\s*$/;
  const durationContext = /(expir|valid|after|in|for)\s*$/;

  const isDuration = /expir|duration|time|minute|hour|ttl/.test(name);
  const scored = candidates.map((candidate) => {
    const before = lower.slice(Math.max(0, candidate.index - 28), candidate.index);
    const after = lower.slice(
      candidate.index + candidate.value.length,
      candidate.index + candidate.value.length + 16,
    );
    let score = 0;
    if ((isDuration ? durationContext : amountContext).test(before)) score += 4;
    if (/\b(usdt|usdc|btc|eth|usd|eur|inr|gbp)\b/i.test(after)) score += 3;
    if (after.trim().length === 0) score += 0;
    return { ...candidate, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored[0]?.value;
}

function findDurationMinutes(prompt: string): number | undefined {
  const match = prompt.match(
    /(?:expir\w*|valid|after)\s*(?:in|for|after)?\s*(\d+)\s*(minutes?|mins?|hours?|hrs?|days?)?/i,
  );
  if (!match?.[1]) return undefined;
  const amount = Number.parseInt(match[1], 10);
  if (!Number.isFinite(amount)) return undefined;
  const unit = (match[2] ?? "minute").toLowerCase();
  if (unit.startsWith("hour") || unit.startsWith("hr")) return amount * 60;
  if (unit.startsWith("day")) return amount * 1_440;
  return amount;
}

function findEnum(prompt: string, values: unknown[]): unknown | undefined {
  const lower = prompt.toLowerCase();
  const primitives = values.filter(
    (value): value is string | number | boolean =>
      typeof value === "string" || typeof value === "number" || typeof value === "boolean",
  );
  primitives.sort((a, b) => String(b).length - String(a).length);
  for (const value of primitives) {
    const text = escapeRegExp(String(value).toLowerCase());
    if (new RegExp(`(^|[^a-z0-9])${text}([^a-z0-9]|$)`).test(lower)) return value;
  }
  return undefined;
}

function findEmail(prompt: string): string | undefined {
  return prompt.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/)?.[0];
}

function findUrl(prompt: string): string | undefined {
  return prompt.match(/https?:\/\/[^\s"'<>]+/i)?.[0];
}

function findCrypto(prompt: string): string | undefined {
  const named = prompt.match(/\b(tether|bitcoin|ethereum|ether|ripple|cardano|solana|dogecoin|tron|litecoin|binance|polkadot|polygon|avalanche|shiba)\b/i);
  if (named?.[1]) return CRYPTO_NAMES[named[1].toLowerCase()];
  const symbol = prompt.match(/\b([A-Za-z0-9]{3,9})\b/g);
  for (const token of symbol ?? []) {
    const upper = token.toUpperCase();
    if (CRYPTO_SYMBOLS.has(upper)) return upper;
  }
  return undefined;
}

function findFiat(prompt: string): string | undefined {
  const named = prompt.match(/\b(dollars?|bucks?|rupees?|euros?|pounds?|sterling|yen)\b/i);
  if (named?.[1]) return FIAT_NAMES[named[1].toLowerCase()];
  const codes = prompt.match(/\b[A-Za-z]{3}\b/g);
  for (const token of codes ?? []) {
    const upper = token.toUpperCase();
    if (FIAT_CODES.has(upper)) return upper;
  }
  return undefined;
}

function normalizeCrypto(value: string): string | undefined {
  const lower = value.toLowerCase();
  if (CRYPTO_NAMES[lower]) return CRYPTO_NAMES[lower];
  const upper = value.toUpperCase();
  return CRYPTO_SYMBOLS.has(upper) ? upper : undefined;
}

function normalizeFiat(value: string): string | undefined {
  const lower = value.toLowerCase();
  if (FIAT_NAMES[lower]) return FIAT_NAMES[lower];
  const upper = value.toUpperCase();
  return FIAT_CODES.has(upper) ? upper : undefined;
}

function findCurrencyValue(
  prompt: string,
  propertyName: string,
  aliases: string[],
): string | undefined {
  const lowerName = propertyName.toLowerCase();
  const assigned = findAssignedValue(prompt, aliases);
  if (assigned) {
    if (/fiat/.test(lowerName)) return normalizeFiat(assigned) ?? assigned;
    if (/crypto|coin/.test(lowerName)) return normalizeCrypto(assigned) ?? assigned;
    return normalizeFiat(assigned) ?? normalizeCrypto(assigned) ?? assigned;
  }
  if (/fiat/.test(lowerName)) return findFiat(prompt);
  if (/crypto|coin/.test(lowerName)) return findCrypto(prompt);
  return findFiat(prompt) ?? findCrypto(prompt);
}

function findBoolean(prompt: string, aliases: string[]): boolean | undefined {
  const lower = prompt.toLowerCase();
  for (const alias of aliases) {
    const found = lower.indexOf(alias);
    if (found < 0) continue;
    const window = lower.slice(found, found + alias.length + 40);
    if (/\b(true|yes|on|enable|enabled)\b/.test(window)) return true;
    if (/\b(false|no|off|disable|disabled)\b/.test(window)) return false;
  }
  return undefined;
}

function findGenericString(
  prompt: string,
  aliases: string[],
  allowForPhrase: boolean,
): string | undefined {
  const assigned = findQuotedAfterAlias(prompt, aliases) ?? findAssignedValue(prompt, aliases);
  if (assigned) return assigned;
  const quoted = prompt.match(/["']([^"']{2,})["']/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  if (!allowForPhrase) return undefined;
  const after = prompt.match(
    /\b(?:for|about|regarding)\s+(?:the\s+)?([A-Za-z][\w .'-]{1,60}?)(?=[,;.]|$)/i,
  );
  if (after?.[1]?.trim()) return after[1].trim();
  return undefined;
}

function findLocation(prompt: string): string | undefined {
  const match = prompt.match(
    /\b(?:in|at|near|for)\s+(?:the\s+)?([A-Z][A-Za-z'-]*(?:\s+[A-Z][A-Za-z'-]*){0,3})/,
  );
  return match?.[1]?.replace(/[.,;:]+$/, "").trim();
}

type PropertyKind =
  | "id"
  | "email"
  | "url"
  | "amount"
  | "number"
  | "currency"
  | "name"
  | "location"
  | "duration"
  | "boolean"
  | "text";

function propertyKind(name: string, schema: JsonSchema): PropertyKind {
  const lower = name.toLowerCase();
  const type = schemaType(schema);
  const format = typeof schema.format === "string" ? schema.format : undefined;

  if (format === "email" || /email|e_mail/.test(lower)) return "email";
  if (format === "uri" || format === "url" || /url|uri|link|callback/.test(lower)) return "url";
  if (format === "uuid") return "id";
  if (/(^|_)id$|identifier|(^|_)number$|reference|invoice_?no/.test(lower) || lower.endsWith("id")) return "id";
  if (/amount|total|price|value|sum|quantity|qty|worth|balance|limit|fee/.test(lower))
    return "amount";
  if (/currency|fiat|coin|crypto|asset|symbol|token/.test(lower)) return "currency";
  if (/city|location|country|region|place|address/.test(lower)) return "location";
  if (/expiry|expire|duration|ttl|minutes|hours/.test(lower)) return "duration";
  if (/name|customer|client|recipient|payer|buyer|owner|user/.test(lower)) return "name";
  if (/description|note|memo|remark|purpose|message|comment/.test(lower)) return "text";
  if (type === "boolean") return "boolean";
  if (type === "integer" || type === "number") return "number";
  if (enumValues(schema)) return "text";
  return "text";
}

function coerceValue(schema: JsonSchema, value: string | number | boolean): unknown {
  const type = schemaType(schema);
  if (type === "integer") {
    const number = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
    return Number.isFinite(number) ? Math.trunc(number) : value;
  }
  if (type === "number") {
    const number = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
    return Number.isFinite(number) ? number : value;
  }
  if (type === "boolean") {
    if (typeof value === "boolean") return value;
    return /^(true|yes|on|enabled|1)$/i.test(String(value));
  }
  return String(value);
}

function extractProperty(prompt: string, property: PropertyInfo): unknown {
  const { name, schema, aliases } = property;
  const type = schemaType(schema);
  const enums = enumValues(schema);
  const format = typeof schema.format === "string" ? schema.format : undefined;
  const kind = propertyKind(name, schema);

  if (enums) {
    const value = findEnum(prompt, enums);
    if (value !== undefined) return value;
    return undefined;
  }
  if (format === "uuid") {
    const value = prompt.match(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i,
    )?.[0];
    if (value) return value;
  }

  if (kind === "email") {
    const value = findEmail(prompt);
    if (value) return value;
  }
  if (kind === "url") {
    const value = findUrl(prompt);
    if (value) return value;
  }
  if (kind === "id") {
    const byPattern = findIdByPattern(prompt, schema);
    const byLabel = findIdValue(prompt);
    const pattern = schemaPattern(schema);
    let value = byPattern ?? byLabel;
    if (pattern && byLabel && !pattern.test(byLabel) && byPattern) value = byPattern;
    if (pattern && value && !pattern.test(value)) {
      const fallback = idCandidates(prompt).find((candidate) => pattern.test(candidate));
      if (fallback) value = fallback;
    }
    if (value !== undefined) return coerceValue(schema, value);
  }
  if (kind === "amount" || kind === "number") {
    const value = findNumberValue(prompt, name);
    if (value !== undefined) return coerceValue(schema, value);
  }
  if (kind === "duration") {
    const value = findDurationMinutes(prompt);
    if (value !== undefined) return coerceValue(schema, value);
  }
  if (kind === "currency") {
    const value = findCurrencyValue(prompt, name, aliases);
    if (value !== undefined) return coerceValue(schema, value);
  }
  if (kind === "name") {
    const value = findNameValue(prompt, aliases);
    if (value !== undefined) return coerceValue(schema, value);
  }
  if (kind === "location") {
    const value = findLocation(prompt);
    if (value !== undefined) return coerceValue(schema, value);
  }
  if (kind === "boolean" || type === "boolean") {
    const value = findBoolean(prompt, aliases);
    if (value !== undefined) return value;
  }
  if (kind === "text") {
    const value = findGenericString(prompt, aliases, property.required && !enums);
    if (value !== undefined) return coerceValue(schema, value);
  }

  return undefined;
}

function validateField(property: PropertyInfo, value: unknown): string | undefined {
  const parsed = jsonSchemaToZod(property.schema).safeParse(value);
  return parsed.success ? undefined : parsed.error.issues[0]?.message ?? "does not match the schema";
}

function genericUnsupported(context: ExtractionContext, tool: ToolDefinition): string[] {
  const unsupported: string[] = [];
  const has = (pattern: RegExp) => context.properties.some((property) => pattern.test(property.name));

  if (/\b(network|chain)\b/i.test(context.prompt) && !has(/network|chain/)) {
    unsupported.push(`network selection is not accepted by ${tool.name}`);
  }
  if (/\b(wallet|address)\b/i.test(context.prompt) && !has(/wallet|address/)) {
    unsupported.push(`wallet/address selection is not accepted by ${tool.name}`);
  }
  const crypto = findCrypto(context.prompt);
  if (crypto && has(/currency|fiat/) && !has(/coin|crypto|asset|symbol/)) {
    unsupported.push(
      `cryptocurrency selection (${crypto}) is not accepted by ${tool.name}; only a fiat currency field is available`,
    );
  }
  return unsupported;
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function buildExplanation(
  tool: ToolDefinition,
  missingFields: string[],
  invalidFields: InvalidField[],
  unsupportedFields: string[],
): string {
  const parts = [`Selected ${tool.name}.`];
  if (tool.name === "coinremitter_create_invoice" && missingFields.includes("fiat_currency")) {
    parts.push(
      "The invoice needs a fiat currency denomination, such as USD or INR. Fiat currency is required; USDT or another cryptocurrency is not a fiat denomination.",
    );
  }
  if (missingFields.length) parts.push(`Missing required fields: ${missingFields.join(", ")}.`);
  if (invalidFields.length)
    parts.push(
      `Invalid values: ${invalidFields
        .map((field) => `${field.field} (${field.message})`)
        .join("; ")}.`,
    );
  if (unsupportedFields.length)
    parts.push(`Unsupported requested fields: ${unsupportedFields.join("; ")}.`);
  if (!missingFields.length && !invalidFields.length)
    parts.push(
      "Arguments were extracted locally and validated against the discovered input schema.",
    );
  return parts.join(" ");
}

function emptyResult(
  matched: boolean,
  ambiguous: boolean,
  clarification: string | undefined,
  candidates: ToolCandidate[] = [],
): PlannerResult {
  return {
    toolName: "",
    arguments: {},
    explanation: clarification ?? "No matching tool was found.",
    confidence: 0,
    missingFields: [],
    unsupportedFields: [],
    invalidFields: [],
    requiresConfirmation: true,
    matched,
    ambiguous,
    ...(clarification ? { clarification } : {}),
    candidates,
  };
}

export function planToolCall(
  prompt: string,
  tools: ToolDefinition[],
  options: PlannerOptions = {},
): PlannerResult {
  const selection = selectTool(prompt, tools);
  if (selection.kind === "none") {
    return emptyResult(
      false,
      false,
      "I could not match this request to any discovered tool. Rephrase the request or mention the tool name.",
      selection.candidates,
    );
  }
  if (selection.kind === "ambiguous") {
    return emptyResult(false, true, selection.clarification, selection.candidates);
  }

  const tool = selection.profile.tool;
  const adapter = ADAPTERS.find((entry) => entry.appliesTo(tool));
  const properties = propertiesFor(tool, adapter);

  const argumentsValue: Record<string, unknown> = {};
  const missingFields: string[] = [];
  const invalidFields: InvalidField[] = [];
  const extractionContext: ExtractionContext = {
    prompt,
    tokens: tokenize(prompt),
    properties,
  };

  for (const property of properties) {
    let value: unknown =
      options.overrides && Object.hasOwn(options.overrides, property.name)
        ? options.overrides[property.name]
        : extractProperty(prompt, property);

    if (value === undefined && Object.hasOwn(property.schema, "default")) {
      value = property.schema.default;
    }

    if (value === undefined || value === "") {
      if (property.required) missingFields.push(property.name);
      continue;
    }

    const validationError = validateField(property, value);
    if (validationError) {
      invalidFields.push({ field: property.name, message: validationError });
      argumentsValue[property.name] = value;
      continue;
    }
    argumentsValue[property.name] = value;
  }

  const isWriteTool = options.isWriteTool ?? requiresConfirmation;
  const unsupportedFields = dedupe([
    ...(adapter?.detectUnsupported?.(extractionContext, tool) ?? []),
    ...(adapter ? [] : genericUnsupported(extractionContext, tool)),
  ]);

  return {
    toolName: tool.name,
    arguments: argumentsValue,
    explanation: buildExplanation(tool, missingFields, invalidFields, unsupportedFields),
    confidence: selection.confidence,
    missingFields,
    unsupportedFields,
    invalidFields,
    requiresConfirmation: isWriteTool(tool),
    matched: true,
    ambiguous: false,
    candidates: selection.candidates,
  };
}
