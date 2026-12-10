import { describe, expect, it, vi } from "vitest";

import { ConfirmationStore } from "./confirmation.js";
import {
  applyResolvedCoinremitterArguments,
  catalogForPlanner,
  coinremitterInvoiceWalletQuestion,
  preflightCoinremitterConversion,
} from "./coinremitterPlanning.js";
import { jsonSchemaToZod, requiresConfirmation } from "./schema.js";

describe("generic discovered JSON Schema validation", () => {
  it("enforces patterns and formats", () => {
    const email = jsonSchemaToZod({ type: "string", format: "email" });
    const uri = jsonSchemaToZod({ type: "string", format: "uri" });
    const dateTime = jsonSchemaToZod({ type: "string", format: "date-time" });
    const invoiceId = jsonSchemaToZod({ type: "string", pattern: "^[a-zA-Z0-9]{7}$" });
    const unsafeRegex = jsonSchemaToZod({ type: "string", pattern: "^(a+)+$" });
    const providerDecimal = jsonSchemaToZod({
      type: "string",
      pattern: "^(?!0+(\\.0+)?$)\\d+(\\.\\d{1,8})?$",
    });

    expect(email.safeParse("billing@example.com").success).toBe(true);
    expect(email.safeParse("not-an-email").success).toBe(false);
    expect(uri.safeParse("https://example.test/callback").success).toBe(true);
    expect(uri.safeParse("relative/path").success).toBe(false);
    expect(dateTime.safeParse("2026-12-09T12:30:00Z").success).toBe(true);
    expect(dateTime.safeParse("yesterday").success).toBe(false);
    expect(invoiceId.safeParse("ABC1234").success).toBe(true);
    expect(invoiceId.safeParse("ABC123").success).toBe(false);
    expect(unsafeRegex.safeParse("a").success).toBe(false);
    expect(providerDecimal.safeParse("25.50").success).toBe(true);
    expect(providerDecimal.safeParse("0").success).toBe(false);
  });

  it("validates enums and JSON Schema additionalProperties behavior", () => {
    const schema = jsonSchemaToZod({
      type: "object",
      properties: { mode: { type: "string", enum: ["read", "write"] } },
      required: ["mode"],
      additionalProperties: false,
    });
    expect(schema.safeParse({ mode: "read" }).success).toBe(true);
    expect(schema.safeParse({ mode: "admin" }).success).toBe(false);
    expect(schema.safeParse({ mode: "read", extra: true }).success).toBe(false);

    const typedAdditional = jsonSchemaToZod({
      type: "object",
      properties: { known: { type: "string" } },
      additionalProperties: { type: "integer" },
    });
    expect(typedAdditional.safeParse({ known: "yes", extra: 3 }).success).toBe(true);
    expect(typedAdditional.safeParse({ known: "yes", extra: "three" }).success).toBe(false);
    expect(
      jsonSchemaToZod({ type: "object", properties: {} }).safeParse({ providerField: "ok" })
        .success,
    ).toBe(true);
  });

  it("rejects invalid invoice IDs before a plan can be issued", () => {
    const schema = jsonSchemaToZod({
      type: "object",
      properties: { invoice_id: { type: "string", pattern: "^[a-zA-Z0-9]{7}$" } },
      required: ["invoice_id"],
      additionalProperties: false,
    });
    expect(schema.safeParse({ invoice_id: "ABC123" }).success).toBe(false);
    expect(schema.safeParse({ invoice_id: "ABC1234" }).success).toBe(true);
  });
});

describe("Coinremitter prompt preflight", () => {
  const catalog = {
    success: true,
    data: [
      { coin: "Tether USD ERC20", coin_symbol: "USDTERC20", network_name: "USDT ERC20 Network" },
      { coin: "Tether USD TRC20", coin_symbol: "USDTTRC20", network_name: "USDT TRC20 Network" },
    ],
  };

  it("asks which network when USDT maps to multiple supported symbols", async () => {
    const loadCatalog = vi.fn(async () => ({ structuredContent: catalog }));
    const result = await preflightCoinremitterConversion("Convert 25 USDT to USD", loadCatalog);
    expect(loadCatalog).toHaveBeenCalledOnce();
    expect(result.kind).toBe("clarification");
    if (result.kind === "clarification") {
      expect(result.question).toContain("USDTERC20");
      expect(result.question).toContain("USDTTRC20");
    }
  });

  it("maps an explicitly selected network to its exact supported symbol", async () => {
    const result = await preflightCoinremitterConversion(
      "Convert 25 USDT ERC20 to USD, try the fiat code if needed",
      async () => ({ structuredContent: catalog }),
    );
    expect(result.kind).toBe("ready");
    if (result.kind === "ready") {
      expect(result.coinSymbol).toBe("USDTERC20");
      expect(result.fiatCode).toBe("USD");
      expect(catalogForPlanner(result.catalog)[0]?.coin_symbol).toBe("USDTERC20");
      expect(
        applyResolvedCoinremitterArguments(
          "coinremitter_get_crypto_to_fiat_rate",
          { crypto: "USDT", crypto_amount: "25", fiat: "USD" },
          result,
        ),
      ).toEqual({ crypto: "USDTERC20", crypto_amount: "25", fiat: "USD" });
    }
  });

  it("does not assume INR support when the catalog contains only coin/network data", async () => {
    const result = await preflightCoinremitterConversion(
      "Convert 25 USDT ERC20 to INR",
      async () => ({ structuredContent: catalog }),
    );
    expect(result.kind).toBe("clarification");
    if (result.kind === "clarification")
      expect(result.question).toContain("does not confirm fiat support for INR");
  });

  it("asks the user to confirm the credentials-linked wallet before invoice planning", () => {
    expect(coinremitterInvoiceWalletQuestion("Create an invoice for 25 USDT")).toMatch(
      /confirm the credential-linked wallet/i,
    );
    expect(
      coinremitterInvoiceWalletQuestion(
        "Create invoice for 25 USDT. I confirm the Coinremitter API credentials are configured for the USDT ERC20 wallet",
      ),
    ).toBeUndefined();
  });
});

describe("write confirmation", () => {
  it("always requires confirmation for invoice creation and not for read-only tools", () => {
    expect(requiresConfirmation({ annotations: { readOnlyHint: false } })).toBe(true);
    expect(requiresConfirmation({ annotations: { readOnlyHint: true } })).toBe(false);
    expect(requiresConfirmation({})).toBe(true);
  });

  it("requires session-bound, one-time confirmation for write plans", () => {
    const store = new ConfirmationStore<string>();
    const id = store.issue("browser-session", "coinremitter_create_invoice", true);
    expect(store.consume("browser-session", id, false)).toBeUndefined();
    expect(store.consume("browser-session", id, true)).toBe("coinremitter_create_invoice");
    expect(store.consume("browser-session", id, true)).toBeUndefined();
  });

  it("rejects confirmation plans presented from another browser session", () => {
    const store = new ConfirmationStore<string>();
    const id = store.issue("session-a", "coinremitter_create_invoice", true);
    expect(store.consume("session-b", id, true)).toBeUndefined();
  });

  it("rejects expired confirmation plans", () => {
    const store = new ConfirmationStore<string>();
    const id = store.issue("browser-session", "coinremitter_create_invoice", true, -1);
    expect(store.consume("browser-session", id, true)).toBeUndefined();
  });

  it("cancels only the owning session and prevents later approval", () => {
    const store = new ConfirmationStore<string>();
    const id = store.issue("browser-session", "coinremitter_create_invoice", true);

    expect(store.cancel("browser-session", id)).toBe("cancelled");
    expect(store.cancel("browser-session", id)).toBe("already-cancelled");
    expect(store.cancel("other-session", id)).toBe("foreign");
    expect(store.consume("browser-session", id, true)).toBeUndefined();
  });

  it("returns expired for cancelling an expired plan", () => {
    const store = new ConfirmationStore<string>();
    const id = store.issue("browser-session", "coinremitter_create_invoice", true, -1);
    expect(store.cancel("browser-session", id)).toBe("expired");
  });
});
