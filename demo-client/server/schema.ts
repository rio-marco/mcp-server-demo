import { z } from "zod";

type JsonSchema = Record<string, unknown>;
const coinremitterPositiveDecimalPattern = "^(?!0+(\\.0+)?$)\\d+(\\.\\d{1,8})?$";

function unsafePattern(pattern: string): boolean {
  if (pattern.length > 256 || /\\[1-9]/.test(pattern)) return true;
  const repeatedGroup = /\(([^()]*)\)(?:[+*]|\{\d+(?:,\d*)?\})/g;
  for (const match of pattern.matchAll(repeatedGroup)) {
    const body = match[1] ?? "";
    if (/[+*{]|\|/.test(body)) return true;
  }
  return false;
}

function stringSchema(schema: JsonSchema): z.ZodType {
  let result = z.string();
  let validateCalendarDate = false;
  const format = schema.format;
  if (format === "email") result = result.email();
  else if (format === "uri" || format === "url") result = result.url();
  else if (format === "date-time") result = result.datetime({ offset: true });
  else if (format === "date") {
    result = result.regex(/^\d{4}-\d{2}-\d{2}$/);
    validateCalendarDate = true;
  } else if (format === "time")
    result = result.regex(/^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/);
  else if (format === "uuid") result = result.uuid();

  if (typeof schema.minLength === "number") result = result.min(schema.minLength);
  if (typeof schema.maxLength === "number") result = result.max(schema.maxLength);
  if (typeof schema.pattern === "string") {
    if (unsafePattern(schema.pattern) && schema.pattern !== coinremitterPositiveDecimalPattern)
      return z.never();
    try {
      result = result.max(8192).regex(new RegExp(schema.pattern));
    } catch {
      return z.never();
    }
  }
  return validateCalendarDate
    ? result.refine((value) => {
        const date = new Date(`${value}T00:00:00.000Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
      })
    : result;
}

export function jsonSchemaToZod(schema: JsonSchema): z.ZodType {
  const type = schema.type;
  let result: z.ZodType;

  if (type === "object") {
    const properties =
      schema.properties &&
      typeof schema.properties === "object" &&
      !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, JsonSchema>)
        : {};
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    const shape: Record<string, z.ZodType> = {};
    for (const [key, child] of Object.entries(properties)) {
      let value = jsonSchemaToZod(child);
      if (!required.includes(key)) value = value.optional();
      shape[key] = value;
    }
    const object = z.object(shape);
    const additional = schema.additionalProperties;
    if (additional === false) result = object.strict();
    else if (additional && typeof additional === "object" && !Array.isArray(additional)) {
      result = object.catchall(jsonSchemaToZod(additional as JsonSchema));
    } else result = object.passthrough();
  } else if (type === "array") {
    result = z.array(
      jsonSchemaToZod(
        schema.items && typeof schema.items === "object" ? (schema.items as JsonSchema) : {},
      ),
    );
    if (typeof schema.minItems === "number" && result instanceof z.ZodArray)
      result = result.min(schema.minItems);
    if (typeof schema.maxItems === "number" && result instanceof z.ZodArray)
      result = result.max(schema.maxItems);
  } else if (type === "string") result = stringSchema(schema);
  else if (type === "integer") result = z.number().int();
  else if (type === "number") result = z.number().finite();
  else if (type === "boolean") result = z.boolean();
  else if (type === "null") result = z.null();
  else result = z.unknown();

  if (type === "integer" || type === "number") {
    if (typeof schema.minimum === "number" && result instanceof z.ZodNumber)
      result = result.min(schema.minimum);
    if (typeof schema.maximum === "number" && result instanceof z.ZodNumber)
      result = result.max(schema.maximum);
    if (typeof schema.multipleOf === "number" && result instanceof z.ZodNumber) {
      const multipleOf = schema.multipleOf;
      result = result.refine((value) => Number.isInteger(value / multipleOf));
    }
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const values = schema.enum;
    result = result.refine((value) => values.some((item: unknown) => Object.is(item, value)));
  }
  if (Object.hasOwn(schema, "const")) {
    result = result.refine((value) => Object.is(value, schema.const));
  }
  return result;
}

export function requiresConfirmation(tool: { annotations?: { readOnlyHint?: boolean } }): boolean {
  return tool.annotations?.readOnlyHint !== true;
}
