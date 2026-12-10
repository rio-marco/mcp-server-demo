import type {
  DomainAdapter,
  ExtractionContext,
  JsonSchema,
  ScoreContext,
  ToolDefinition,
} from "./plannerTypes.js";

const CRYPTO_SYMBOL = /\b(BTC|ETH|USDT|USDC|BNB|XRP|ADA|SOL|DOGE|TRX|LTC|BCH|DOT|MATIC|AVAX|SHIB|DAI|XMR)\b/;
const NETWORK = /\b(erc[\s-]?20|trc[\s-]?20|bep[\s-]?20|network|chain)\b/i;
const WALLET = /\b(wallet|address)\b/i;

function isCoinremitterTool(tool: ToolDefinition): boolean {
  return /coinremitter/i.test(`${tool.name} ${tool.description ?? ""} ${tool.title ?? ""}`);
}

function hasProperty(context: ExtractionContext, pattern: RegExp): boolean {
  return context.properties.some((property) => pattern.test(property.name));
}

function cryptoAliases(): string[] {
  return ["coin network", "crypto currency", "cryptocurrency", "coin", "crypto", "token", "asset"];
}

function fiatAliases(): string[] {
  return ["fiat currency", "fiat", "currency", "target currency"];
}

function invoiceIdAliases(): string[] {
  return ["invoice id", "invoice number", "invoice no", "invoice #", "invoice"];
}

function customerAliases(): string[] {
  return ["customer name", "client name", "customer", "client", "recipient", "payer", "bill to"];
}

function amountAliases(): string[] {
  return ["invoice amount", "crypto amount", "amount", "total", "price", "value", "worth"];
}

export const coinremitterPlannerAdapter: DomainAdapter = {
  id: "coinremitter",

  appliesTo: isCoinremitterTool,

  scoreBoost(context: ScoreContext, tool: ToolDefinition): number {
    if (!isCoinremitterTool(tool)) return 0;
    const name = tool.name.toLowerCase();
    const text = context.normalizedPrompt;
    let boost = 0;

    if (/\bcoinremitter\b/.test(text)) boost += 4;

    const wantsCreate = context.actions.has("create");
    const wantsInvoice = /\binvoice\b/.test(text);
    if (wantsCreate && wantsInvoice && /create_invoice/.test(name)) boost += 12;

    const wantsLookup =
      context.actions.has("get") && !wantsCreate && /\binvoice\b/.test(text);
    if (wantsLookup && /get_invoice/.test(name)) boost += 12;

    const wantsRate =
      (context.actions.has("convert") || /\b(rate|exchange|conversion)\b/.test(text)) &&
      /\b(crypto|coin|fiat|usdt|btc|eth)\b/.test(text);
    if (wantsRate && /crypto_to_fiat_rate/.test(name)) boost += 12;

    const wantsCurrencies =
      (context.actions.has("list") || /\b(supported|available|list)\b/.test(text)) &&
      /\b(currency|currencies|coin|coins|crypto)\b/.test(text);
    if (wantsCurrencies && /supported_currencies/.test(name)) boost += 12;

    return boost;
  },

  aliasesFor(property: string, schema: JsonSchema): string[] {
    const name = property.toLowerCase();
    if (name === "amount" || name === "crypto_amount") return amountAliases();
    if (name === "name" || name === "customer" || name === "customer_name")
      return customerAliases();
    if (name === "invoice_id" || name === "invoiceid" || name === "id")
      return invoiceIdAliases();
    if (name === "crypto" || name === "coin" || name === "coin_symbol") return cryptoAliases();
    if (name === "fiat" || name === "fiat_currency" || name === "fiatcurrency")
      return fiatAliases();
    if (name === "email") return ["customer email", "client email", "email", "e-mail"];
    if (typeof schema.description === "string" && schema.description.trim())
      return [schema.description.trim().split(/[.;]/)[0]!.toLowerCase()];
    return [];
  },

  detectUnsupported(context: ExtractionContext, tool: ToolDefinition): string[] {
    if (!isCoinremitterTool(tool)) return [];
    const unsupported: string[] = [];

    if (/create_invoice/.test(tool.name)) {
      const crypto = context.prompt.match(CRYPTO_SYMBOL)?.[1];
      if (crypto && !hasProperty(context, /coin|crypto|asset|symbol/)) {
        unsupported.push(
          `coin/currency selection (${crypto}) is not accepted by ${tool.name}; Coinremitter uses the wallet linked to its configured API credentials`,
        );
      }
      if (NETWORK.test(context.prompt) && !hasProperty(context, /network|chain/)) {
        unsupported.push(
          `network selection is not accepted by ${tool.name}; Coinremitter uses the wallet linked to its configured API credentials`,
        );
      }
      if (WALLET.test(context.prompt) && !hasProperty(context, /wallet|address/)) {
        unsupported.push(
          `wallet selection is not accepted by ${tool.name}; Coinremitter uses the wallet linked to its configured API credentials`,
        );
      }
    }

    return unsupported;
  },
};
