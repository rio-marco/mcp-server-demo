import { describe, expect, it } from "vitest";

import { planToolCall } from "./localToolPlanner.js";
import type { ToolDefinition } from "./plannerTypes.js";
import {
  coinremitterTools,
  statusTool,
  weatherTool,
} from "./testFixtures.js";

const invoiceLookupTools: ToolDefinition[] = [
  {
    name: "get_user_profile",
    description:
      "Return the profile of the authenticated user. Identity is derived from the verified access token; no user id argument is accepted.",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_invoice",
    description: "Retrieve an invoice belonging to the authenticated user and tenant.",
    inputSchema: {
      type: "object",
      properties: { invoiceId: { type: "string", pattern: "^[a-f0-9]{24}$", description: "Invoice ID" } },
      required: ["invoiceId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "coinremitter_get_invoice",
    description: "Retrieve the status and payment details for a Coinremitter invoice.",
    inputSchema: {
      type: "object",
      properties: {
        invoice_id: { type: "string", pattern: "^[a-zA-Z0-9]{7}$", description: "Coinremitter invoice ID" },
      },
      required: ["invoice_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  ...coinremitterTools.filter((tool) => tool.name !== "coinremitter_get_invoice"),
  weatherTool,
];


describe("local natural-language tool planner", () => {
  it("plans Coinremitter invoice creation with amount and customer name", () => {
    const result = planToolCall(
      "Create a Coinremitter invoice for 25 USDT denominated in USD. The customer name is Ronak. Please provide the invoice details after creation.",
      coinremitterTools,
    );
    expect(result.matched).toBe(true);
    expect(result.ambiguous).toBe(false);
    expect(result.toolName).toBe("coinremitter_create_invoice");
    expect(result.arguments).toEqual({ amount: "25", name: "Ronak", fiat_currency: "USD" });
    expect(result.missingFields).toEqual([]);
    expect(result.invalidFields).toEqual([]);
    expect(result.requiresConfirmation).toBe(true);
    expect(result.confidence).toBeGreaterThan(0.5);
    expect(result.unsupportedFields.join(" ")).toMatch(/USDT/);
  });

  it("requires fiat currency for Coinremitter invoice creation without executing", () => {
    const result = planToolCall(
      "Create a Coinremitter invoice for 25 USDT. The customer name is Ronak.",
      coinremitterTools,
    );
    expect(result.toolName).toBe("coinremitter_create_invoice");
    expect(result.arguments).toEqual({ amount: "25", name: "Ronak" });
    expect(result.missingFields).toEqual(["fiat_currency"]);
    expect(result.explanation).toMatch(/fiat currency denomination.*USD or INR/i);
    expect(result.requiresConfirmation).toBe(true);
  });

  it("extracts explicit fiat currencies as uppercase and never maps USDT to fiat", () => {
    const cases: Array<[string, string]> = [
      ["Create an invoice for 25 USDT in usd.", "USD"],
      ["Create an invoice for 25 USDT denominated in INR.", "INR"],
    ];
    for (const [prompt, fiat] of cases) {
      const result = planToolCall(prompt, coinremitterTools);
      expect(result.arguments.amount).toBe("25");
      expect(result.arguments.fiat_currency).toBe(fiat);
      expect(result.missingFields).toEqual([]);
      expect(result.arguments.fiat_currency).not.toBe("USDT");
    }
  });

  it("asks for fiat currency for amount-only and USDT invoice prompts", () => {
    for (const prompt of [
      "Create a Coinremitter invoice for 25",
      "Create a Coinremitter invoice for 25 USDT",
    ]) {
      const result = planToolCall(prompt, coinremitterTools);
      expect(result.toolName).toBe("coinremitter_create_invoice");
      expect(result.arguments.amount).toBe("25");
      expect(result.arguments.fiat_currency).toBeUndefined();
      expect(result.missingFields).toEqual(["fiat_currency"]);
      expect(result.explanation).toMatch(/fiat currency denomination.*USD or INR/i);
    }
  });

  it("previews USD and INR invoices with confirmation and normalized fiat codes", () => {
    const cases: Array<[string, string]> = [
      ["Create a Coinremitter invoice for 25 USD", "USD"],
      ["Create a Coinremitter invoice for 25 INR", "INR"],
    ];
    for (const [prompt, fiat] of cases) {
      const result = planToolCall(prompt, coinremitterTools);
      expect(result.arguments).toEqual({ amount: "25", fiat_currency: fiat });
      expect(result.missingFields).toEqual([]);
      expect(result.invalidFields).toEqual([]);
      expect(result.requiresConfirmation).toBe(true);
    }
  });

  it("plans Coinremitter-specific invoice lookup and extracts a seven-character invoice ID", () => {
    const result = planToolCall(
      "Get Coinremitter invoice details for invoice ID ABC1234.",
      invoiceLookupTools,
    );
    expect(result.matched).toBe(true);
    expect(result.ambiguous).toBe(false);
    expect(result.toolName).toBe("coinremitter_get_invoice");
    expect(result.arguments).toEqual({ invoice_id: "ABC1234" });
    expect(result.requiresConfirmation).toBe(false);
    expect(result.missingFields).toEqual([]);
  });

  it("reports an invalid Coinremitter invoice ID instead of fabricating values", () => {
    const result = planToolCall(
      "Get Coinremitter invoice details for invoice ID ABC123.",
      invoiceLookupTools,
    );
    expect(result.matched).toBe(true);
    expect(result.toolName).toBe("coinremitter_get_invoice");
    expect(result.arguments).toEqual({ invoice_id: "ABC123" });
    expect(result.invalidFields.map((field) => field.field)).toContain("invoice_id");
    expect(result.missingFields).toEqual([]);
  });

  it("never selects get_user_profile for generic invoice lookups and asks only between invoice tools when unclear", () => {
    const result = planToolCall(
      "Get invoice details for invoice ID ABC123.",
      invoiceLookupTools,
    );
    expect(result.matched).toBe(false);
    expect(result.ambiguous).toBe(true);
    expect(result.candidates.map((candidate) => candidate.toolName)).toEqual(
      expect.arrayContaining(["get_invoice", "coinremitter_get_invoice"]),
    );
    expect(result.candidates.map((candidate) => candidate.toolName)).not.toContain("get_user_profile");
    expect(result.clarification).toMatch(/get_invoice|coinremitter_get_invoice/);
  });

  it("keeps generic invoice status/payment lookups away from unrelated profile tools", () => {
    for (const prompt of [
      "Check the status of invoice ABC123.",
      "Retrieve payment details for invoice ABC123.",
    ]) {
      const result = planToolCall(prompt, invoiceLookupTools);
      expect(result.candidates.map((candidate) => candidate.toolName)).not.toContain("get_user_profile");
      expect(result.toolName === "" || result.toolName === "get_invoice" || result.toolName === "coinremitter_get_invoice").toBe(true);
      if (result.matched) {
        expect(["get_invoice", "coinremitter_get_invoice"]).toContain(result.toolName);
      } else {
        expect(result.ambiguous).toBe(true);
      }
    }
  });

  it("selects the application invoice tool for application-context requests", () => {
    const result = planToolCall(
      "Get my application invoice 507f1f77bcf86cd799439011.",
      invoiceLookupTools,
    );
    expect(result.matched).toBe(true);
    expect(result.ambiguous).toBe(false);
    expect(result.toolName).toBe("get_invoice");
    expect(result.arguments).toEqual({ invoiceId: "507f1f77bcf86cd799439011" });
  });

  it("asks for missing required exchange-rate arguments", () => {
    const result = planToolCall(
      "Get the current crypto to fiat exchange rate.",
      coinremitterTools,
    );
    expect(result.toolName).toBe("coinremitter_get_crypto_to_fiat_rate");
    expect(result.arguments).toEqual({});
    expect(result.missingFields).toEqual(["crypto", "crypto_amount"]);
  });

  it("extracts crypto and fiat currencies plus a numeric amount", () => {
    const result = planToolCall("Convert 25.5 USDT to INR.", coinremitterTools);
    expect(result.toolName).toBe("coinremitter_get_crypto_to_fiat_rate");
    expect(result.arguments).toEqual({
      crypto: "USDT",
      crypto_amount: "25.5",
      fiat: "INR",
    });
    expect(result.missingFields).toEqual([]);
  });

  it("plans the supported-currencies listing", () => {
    const result = planToolCall("Show supported Coinremitter currencies.", coinremitterTools);
    expect(result.toolName).toBe("coinremitter_get_supported_currencies");
    expect(result.arguments).toEqual({});
    expect(result.requiresConfirmation).toBe(false);
  });

  it("flags unsupported requested fields without silently dropping them", () => {
    const result = planToolCall(
      "Create a Coinremitter invoice for 25 USDT denominated in USD on the ERC20 network.",
      coinremitterTools,
    );
    expect(result.toolName).toBe("coinremitter_create_invoice");
    expect(result.arguments.amount).toBe("25");
    expect(result.unsupportedFields.join(" ")).toMatch(/coin\/currency selection \(USDT\)/);
    expect(result.unsupportedFields.join(" ")).toMatch(/network selection/);
  });

  it("returns a clarification for unknown intent", () => {
    const result = planToolCall("Play some music.", coinremitterTools);
    expect(result.matched).toBe(false);
    expect(result.ambiguous).toBe(false);
    expect(result.clarification).toMatch(/could not match/i);
  });

  it("returns candidates for ambiguous tool selection", () => {
    const ambiguousTools: ToolDefinition[] = [
      {
        name: "invoice_lookup",
        description: "Get invoice details.",
        inputSchema: {
          type: "object",
          properties: { invoice_id: { type: "string" } },
          required: ["invoice_id"],
        },
      },
      {
        name: "invoice_lookups",
        description: "Get invoice details.",
        inputSchema: {
          type: "object",
          properties: { invoice_id: { type: "string" } },
          required: ["invoice_id"],
        },
      },
    ];
    const result = planToolCall("Get invoice details.", ambiguousTools);
    expect(result.matched).toBe(false);
    expect(result.ambiguous).toBe(true);
    expect(result.candidates).toHaveLength(2);
    expect(result.clarification).toMatch(/more than one/i);
  });

  it("matches a generic non-Coinremitter tool from its description", () => {
    const result = planToolCall("Get the weather forecast for London.", [weatherTool]);
    expect(result.toolName).toBe("weather_get_forecast");
    expect(result.arguments).toEqual({ city: "London" });
  });

  it("validates enum values and integer types against the discovered schema", () => {
    const valid = planToolCall(
      "Set order ID 123 status to closed with retry limit 3.",
      [statusTool],
    );
    expect(valid.toolName).toBe("orders_set_status");
    expect(valid.arguments).toEqual({ order_id: "123", status: "closed", retry_limit: 3 });
    expect(valid.invalidFields).toEqual([]);

    const invalid = planToolCall("Set order ID 123 status to closed.", [statusTool], {
      overrides: { status: "shipped", retry_limit: "many" },
    });
    expect(invalid.invalidFields.map((field) => field.field)).toEqual([
      "status",
      "retry_limit",
    ]);
  });

  it("honours caller-provided values only for real schema properties", () => {
    const result = planToolCall("Get the exchange rate.", [coinremitterTools[2]!], {
      overrides: { crypto: "BTC", crypto_amount: "1", fiat: "USD", injected: "nope" },
    });
    expect(result.toolName).toBe("coinremitter_get_crypto_to_fiat_rate");
    expect(result.arguments).toEqual({ crypto: "BTC", crypto_amount: "1", fiat: "USD" });
    expect(result.arguments).not.toHaveProperty("injected");
  });
});
