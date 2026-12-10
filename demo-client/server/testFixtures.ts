import type { ToolDefinition } from "./plannerTypes.js";

export const decimalPattern = "^(?!0+(\\.0+)?$)\\d+(\\.\\d{1,8})?$";

export const coinremitterCreateInvoiceTool: ToolDefinition = {
  name: "coinremitter_create_invoice",
  title: "Create Coinremitter invoice",
  description:
    "Create a hosted Coinremitter cryptocurrency payment invoice in the wallet associated with the configured API credentials. The provider API does not accept a coin/network selection. This creates a real payment request and may email the customer; confirm the action before calling.",
  inputSchema: {
    type: "object",
    properties: {
      amount: { type: "string", pattern: decimalPattern, description: "Invoice amount" },
      name: { type: "string", maxLength: 30, description: "Customer name" },
      email: { type: "string", format: "email", maxLength: 255, description: "Customer email" },
      fiat_currency: {
        type: "string",
        pattern: "^[A-Za-z]{3}$",
        description: "Fiat currency code",
      },
      expiry_time_in_minutes: {
        type: "integer",
        minimum: 1,
        maximum: 43_200,
        description: "Invoice expiry in minutes",
      },
      notify_url: { type: "string", format: "uri" },
      success_url: { type: "string", format: "uri" },
      fail_url: { type: "string", format: "uri" },
      description: { type: "string", maxLength: 250 },
    },
    required: ["amount", "fiat_currency"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false },
};

export const coinremitterGetInvoiceTool: ToolDefinition = {
  name: "coinremitter_get_invoice",
  title: "Get Coinremitter invoice",
  description: "Retrieve the status and payment details for a Coinremitter invoice.",
  inputSchema: {
    type: "object",
    properties: {
      invoice_id: {
        type: "string",
        pattern: "^[a-zA-Z0-9]{7}$",
        description: "Coinremitter invoice ID",
      },
    },
    required: ["invoice_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

export const coinremitterRateTool: ToolDefinition = {
  name: "coinremitter_get_crypto_to_fiat_rate",
  title: "Get Coinremitter crypto to fiat rate",
  description: "Convert a crypto amount to supported fiat values using Coinremitter rates.",
  inputSchema: {
    type: "object",
    properties: {
      crypto: {
        type: "string",
        pattern: "^[A-Za-z0-9]{3,9}$",
        description: "Crypto symbol",
      },
      crypto_amount: { type: "string", pattern: decimalPattern, description: "Crypto amount" },
      fiat: { type: "string", pattern: "^[A-Za-z]{3}$", description: "Fiat currency code" },
    },
    required: ["crypto", "crypto_amount"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

export const coinremitterCurrenciesTool: ToolDefinition = {
  name: "coinremitter_get_supported_currencies",
  title: "Get Coinremitter supported currencies",
  description: "List cryptocurrencies currently supported by Coinremitter.",
  inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  annotations: { readOnlyHint: true },
};

export const weatherTool: ToolDefinition = {
  name: "weather_get_forecast",
  title: "Get weather forecast",
  description: "Get the weather forecast for a city.",
  inputSchema: {
    type: "object",
    properties: {
      city: { type: "string", description: "City name" },
      units: { type: "string", enum: ["metric", "imperial"], description: "Units" },
    },
    required: ["city"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

export const statusTool: ToolDefinition = {
  name: "orders_set_status",
  title: "Set order status",
  description: "Update the status of an order.",
  inputSchema: {
    type: "object",
    properties: {
      order_id: { type: "string", description: "Order ID" },
      status: { type: "string", enum: ["open", "closed", "cancelled"] },
      retry_limit: { type: "integer", minimum: 0, maximum: 10 },
    },
    required: ["order_id", "status"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false },
};

export const coinremitterTools: ToolDefinition[] = [
  coinremitterCreateInvoiceTool,
  coinremitterGetInvoiceTool,
  coinremitterRateTool,
  coinremitterCurrenciesTool,
];
