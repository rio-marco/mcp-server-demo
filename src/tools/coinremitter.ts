import { z } from "zod";

import { getConfig } from "../config/index.js";
import {
  CoinremitterClient,
  createInvoiceRequestSchema,
  cryptoToFiatRequestSchema,
  getInvoiceRequestSchema,
} from "../coinremitter/client.js";
import { PERMISSIONS } from "../types/principal.js";
import { defineTool } from "./types.js";

const coinremitter = () => {
  const config = getConfig().coinremitter;
  return new CoinremitterClient(config);
};

const invoiceOutput = z
  .object({ success: z.literal(true), data: z.record(z.string(), z.unknown()) })
  .passthrough();
const ratesOutput = z
  .object({
    success: z.literal(true),
    data: z.array(
      z.object({ code: z.string(), currency: z.string(), amount: z.string() }).passthrough(),
    ),
  })
  .passthrough();
const currenciesOutput = z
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

export const coinremitterCreateInvoiceTool = defineTool({
  name: "coinremitter_create_invoice",
  title: "Create Coinremitter invoice",
  description:
    "Create a hosted Coinremitter cryptocurrency payment invoice in the wallet associated with the configured API credentials. The provider API does not accept a coin/network selection. This creates a real payment request and may email the customer; confirm the action before calling.",
  access: "write",
  openWorldHint: true,
  requiredPermission: PERMISSIONS.INVOICE_WRITE,
  inputSchema: createInvoiceRequestSchema,
  outputSchema: invoiceOutput,
  handler: async (input) => coinremitter().createInvoice(input),
});

export const coinremitterGetInvoiceTool = defineTool({
  name: "coinremitter_get_invoice",
  title: "Get Coinremitter invoice",
  description: "Retrieve the status and payment details for a Coinremitter invoice.",
  access: "read",
  openWorldHint: true,
  requiredPermission: PERMISSIONS.INVOICE_READ,
  inputSchema: getInvoiceRequestSchema,
  outputSchema: invoiceOutput,
  handler: async (input) => coinremitter().getInvoice(input),
});

export const coinremitterGetCryptoToFiatRateTool = defineTool({
  name: "coinremitter_get_crypto_to_fiat_rate",
  title: "Get Coinremitter crypto to fiat rate",
  description: "Convert a crypto amount to supported fiat values using Coinremitter rates.",
  access: "read",
  openWorldHint: true,
  requiredPermission: PERMISSIONS.STATS_READ,
  inputSchema: cryptoToFiatRequestSchema,
  outputSchema: ratesOutput,
  handler: async (input) => coinremitter().getCryptoToFiatRate(input),
});

export const coinremitterGetSupportedCurrenciesTool = defineTool({
  name: "coinremitter_get_supported_currencies",
  title: "Get Coinremitter supported currencies",
  description: "List cryptocurrencies currently supported by Coinremitter.",
  access: "read",
  openWorldHint: true,
  requiredPermission: PERMISSIONS.STATS_READ,
  inputSchema: z.object({}).strict(),
  outputSchema: currenciesOutput,
  handler: async () => coinremitter().getSupportedCurrencies(),
});
