import { z } from "zod";

import type { CoinremitterConfig } from "../config/index.js";
import { AppError } from "../utils/errors.js";

const amountPattern = /^(?!0+(\.0+)?$)\d+(\.\d{1,8})?$/;
const positiveAmountPattern = /^(?!0+(\.0+)?$)\d+(\.\d{1,8})?$/;
const fiatCurrencyCodes = new Set(Intl.supportedValuesOf("currency"));
const fiatCurrencySchema = z
  .string()
  .regex(/^[A-Za-z]{3}$/)
  .transform((value) => value.toUpperCase())
  .refine((value) => fiatCurrencyCodes.has(value));

export const createInvoiceRequestSchema = z
  .object({
    amount: z.string().regex(amountPattern),
    name: z
      .string()
      .max(30)
      .regex(/^[a-zA-Z- ]+$/)
      .optional(),
    email: z.string().email().max(255).optional(),
    fiat_currency: fiatCurrencySchema,
    expiry_time_in_minutes: z.number().int().min(1).max(43_200).optional(),
    notify_url: z.string().url().optional(),
    success_url: z.string().url().optional(),
    fail_url: z.string().url().optional(),
    description: z
      .string()
      .max(250)
      .regex(/^[a-zA-Z0-9\- \r\n]*$/)
      .optional(),
    custom_data1: z
      .string()
      .max(50)
      .regex(/^[a-zA-Z0-9 ._-]*$/)
      .optional(),
    custom_data2: z
      .string()
      .max(50)
      .regex(/^[a-zA-Z0-9 ._-]*$/)
      .optional(),
  })
  .strict();

export const getInvoiceRequestSchema = z
  .object({ invoice_id: z.string().regex(/^[a-zA-Z0-9]{7}$/) })
  .strict();

export const cryptoToFiatRequestSchema = z
  .object({
    crypto: z
      .string()
      .regex(/^[A-Za-z0-9]{3,9}$/)
      .transform((x) => x.toUpperCase()),
    crypto_amount: z.string().regex(positiveAmountPattern),
    fiat: fiatCurrencySchema.optional(),
  })
  .strict();

export const rateResponseSchema = z
  .object({
    success: z.literal(true),
    data: z.array(
      z.object({ code: z.string(), currency: z.string(), amount: z.string() }).passthrough(),
    ),
  })
  .passthrough();

export const supportedCurrenciesResponseSchema = z
  .object({
    success: z.literal(true),
    data: z.array(
      z
        .object({
          coin: z.string(),
          coin_symbol: z.string(),
          network_name: z.string(),
          minimum_deposit_amount: z.string(),
          price_in_usd: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const invoiceResponseSchema = z
  .object({ success: z.literal(true), data: z.record(z.string(), z.unknown()) })
  .passthrough();

export type CoinremitterFetch = typeof fetch;

function sanitizeResponse(value: unknown, secrets: string[], depth = 0): unknown {
  if (depth > 12) return "[TRUNCATED]";
  if (typeof value === "string") {
    return secrets.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), value);
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeResponse(item, secrets, depth + 1));
  if (value && typeof value === "object") {
    const clean: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (/(api[-_]?key|api[-_]?password|authorization|credential|secret|token)/i.test(key))
        continue;
      clean[key] = sanitizeResponse(child, secrets, depth + 1);
    }
    return clean;
  }
  return value;
}

function extractProviderErrorMessage(payload: unknown, secrets: string[]): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;

  const record = payload as Record<string, unknown>;

  for (const key of ["msg", "message", "error", "error_description"]) {
    const value = record[key];
    if (typeof value !== "string") continue;

    const sanitized = sanitizeResponse(value, secrets);
    if (typeof sanitized !== "string") continue;

    // Control characters from provider error messages must be stripped before returning them.
    // Control characters from provider error messages must be stripped before returning them.
    // eslint-disable-next-line no-control-regex
    const message = sanitized.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (!message || message === "[REDACTED]") continue;

    return message.slice(0, 300);
  }

  return undefined;
}

function monetaryFieldsAreStrings(value: unknown, key = ""): boolean {
  if (key === "total_amount" || key === "paid_amount" || key === "conversion_rate") {
    return (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.values(value).every((entry) => typeof entry === "string")
    );
  }
  if (
    /(^amount$|_amount$|^usd_amount$|^price_in_usd$|_fee$|^transaction_fee|^processing_fee|_rate$)/i.test(
      key,
    )
  ) {
    return typeof value === "string";
  }
  if (Array.isArray(value)) return value.every((entry) => monetaryFieldsAreStrings(entry));
  if (value && typeof value === "object") {
    return Object.entries(value).every(([childKey, child]) =>
      monetaryFieldsAreStrings(child, childKey),
    );
  }
  return true;
}

export class CoinremitterClient {
  constructor(
    private readonly config: CoinremitterConfig,
    private readonly fetcher: CoinremitterFetch = fetch,
    private readonly timeoutMs = 10_000,
  ) {}

  async createInvoice(
    input: z.infer<typeof createInvoiceRequestSchema>,
  ): Promise<z.infer<typeof invoiceResponseSchema>> {
    return this.request("/invoice/create", input, true, invoiceResponseSchema);
  }

  async getInvoice(
    input: z.infer<typeof getInvoiceRequestSchema>,
  ): Promise<z.infer<typeof invoiceResponseSchema>> {
    return this.request("/invoice/get", input, true, invoiceResponseSchema);
  }

  async getCryptoToFiatRate(
    input: z.infer<typeof cryptoToFiatRequestSchema>,
  ): Promise<z.infer<typeof rateResponseSchema>> {
    return this.request("/rate/crypto-to-fiat", input, false, rateResponseSchema);
  }

  async getSupportedCurrencies(): Promise<z.infer<typeof supportedCurrenciesResponseSchema>> {
    return this.request("/rate/supported-currency", {}, false, supportedCurrenciesResponseSchema);
  }

  private async request<T extends z.ZodType>(
    endpoint: string,
    body: unknown,
    requiresCredentials: boolean,
    responseSchema: T,
  ): Promise<z.infer<T>> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (requiresCredentials) {
      if (!this.config.apiKey || !this.config.apiPassword) {
        throw new AppError("SERVICE_UNAVAILABLE", {
          message: "Coinremitter invoice credentials are not configured.",
        });
      }
      headers["x-api-key"] = this.config.apiKey;
      headers["x-api-password"] = this.config.apiPassword;
    }

    let response: Response;
    try {
      response = await this.fetcher(`${this.config.baseUrl}${endpoint}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new AppError("SERVICE_UNAVAILABLE", {
        message: "Coinremitter is unavailable or the request timed out.",
      });
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new AppError("SERVICE_UNAVAILABLE", {
        message: "Coinremitter returned an invalid response.",
      });
    }
    if (!response.ok) {
      const providerMessage = extractProviderErrorMessage(
        payload,
        [this.config.apiKey, this.config.apiPassword].filter(
          (value): value is string => Boolean(value),
        ),
      );

      throw new AppError("SERVICE_UNAVAILABLE", {
        message: providerMessage
          ? `Coinremitter request failed with HTTP ${response.status}: ${providerMessage}`
          : `Coinremitter request failed with HTTP ${response.status}.`,
      });
    }
    const parsed = responseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new AppError("SERVICE_UNAVAILABLE", {
        message: "Coinremitter returned an unexpected response structure.",
        cause: parsed.error,
      });
    }
    if (!monetaryFieldsAreStrings(parsed.data)) {
      throw new AppError("SERVICE_UNAVAILABLE", {
        message: "Coinremitter returned an unexpected response structure.",
      });
    }
    return sanitizeResponse(
      parsed.data,
      [this.config.apiKey, this.config.apiPassword].filter((value): value is string =>
        Boolean(value),
      ),
    ) as z.infer<T>;
  }
}
