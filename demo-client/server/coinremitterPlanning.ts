export interface SupportedCoin {
  coin: string;
  coin_symbol: string;
  network_name?: string;
}

export interface CoinremitterCatalog {
  success: true;
  data: SupportedCoin[];
  [key: string]: unknown;
}

export type CoinremitterPreflight =
  | { kind: "not-needed" }
  | { kind: "clarification"; question: string }
  | { kind: "ready"; coinSymbol?: string; fiatCode?: string; catalog: CoinremitterCatalog };

function readCatalog(result: unknown): CoinremitterCatalog | undefined {
  if (!result || typeof result !== "object") return undefined;
  const outer = result as Record<string, unknown>;
  if (outer.isError === true) return undefined;
  const structured = outer.structuredContent;
  let payload: unknown = structured;
  if (!payload && Array.isArray(outer.content)) {
    const text = outer.content.find(
      (part) => part && typeof part === "object" && "text" in part,
    ) as { text?: string } | undefined;
    try {
      payload = JSON.parse(text?.text ?? "");
    } catch {
      return undefined;
    }
  }
  if (!payload || typeof payload !== "object") return undefined;
  const envelope = payload as Record<string, unknown>;
  if (envelope.success !== true || !Array.isArray(envelope.data)) return undefined;
  const coins = envelope.data.filter(
    (value): value is SupportedCoin =>
      Boolean(value) &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).coin === "string" &&
      typeof (value as Record<string, unknown>).coin_symbol === "string",
  );
  if (coins.length !== envelope.data.length) return undefined;
  return { ...envelope, data: coins } as CoinremitterCatalog;
}

function networkTag(prompt: string): "erc20" | "trc20" | undefined {
  if (/\berc[\s-]?20\b/i.test(prompt)) return "erc20";
  if (/\btrc[\s-]?20\b/i.test(prompt)) return "trc20";
  return undefined;
}

function fiatRequested(prompt: string): string | undefined {
  const aliases: Record<string, string> = {
    INR: "INR",
    USD: "USD",
    EUR: "EUR",
    GBP: "GBP",
    CAD: "CAD",
    AUD: "AUD",
    JPY: "JPY",
    CHF: "CHF",
    NZD: "NZD",
    SGD: "SGD",
  };
  for (const [code, normalized] of Object.entries(aliases)) {
    if (new RegExp(`\\b${code}\\b`, "i").test(prompt)) return normalized;
  }
  if (/\bindian rupees?\b/i.test(prompt)) return "INR";
  return undefined;
}

function fiatCodesConfirmed(value: unknown): Set<string> {
  const found = new Set<string>();
  const fiatKeys = new Set([
    "fiat",
    "fiatcurrency",
    "fiatcurrencies",
    "supportedfiat",
    "supportedfiatcurrencies",
    "fiatcodes",
  ]);
  const visit = (current: unknown, key = "") => {
    if (fiatKeys.has(key.toLowerCase().replace(/[-_]/g, ""))) {
      const values = Array.isArray(current) ? current : [current];
      for (const entry of values) {
        if (typeof entry === "string" && /^[A-Za-z]{3}$/.test(entry))
          found.add(entry.toUpperCase());
        else if (entry && typeof entry === "object") {
          const code = (entry as Record<string, unknown>).code;
          if (typeof code === "string" && /^[A-Za-z]{3}$/.test(code)) found.add(code.toUpperCase());
        }
      }
    }
    if (Array.isArray(current)) current.forEach((entry) => visit(entry));
    else if (current && typeof current === "object")
      Object.entries(current).forEach(([childKey, child]) => visit(child, childKey));
  };
  visit(value);
  return found;
}

export async function preflightCoinremitterConversion(
  prompt: string,
  loadCatalog: () => Promise<unknown>,
): Promise<CoinremitterPreflight> {
  const conversionIntent = /\b(convert|conversion|exchange|rate|how much)\b/i.test(prompt);
  const namesCoin = /\b(usdt|tether)\b/i.test(prompt);
  if (!conversionIntent || !namesCoin) return { kind: "not-needed" };

  let response: unknown;
  try {
    response = await loadCatalog();
  } catch {
    return {
      kind: "clarification",
      question:
        "I could not verify Coinremitter's supported coins. Refresh the currency list before requesting a conversion.",
    };
  }
  const catalog = readCatalog(response);
  if (!catalog) {
    return {
      kind: "clarification",
      question:
        "Coinremitter's supported-currency result was unavailable or invalid, so I cannot safely resolve the requested coin/network.",
    };
  }

  let candidates = catalog.data.filter((coin) =>
    /usdt|tether/i.test(`${coin.coin} ${coin.coin_symbol} ${coin.network_name ?? ""}`),
  );
  const requestedNetwork = networkTag(prompt);
  if (requestedNetwork) {
    candidates = candidates.filter((coin) =>
      new RegExp(requestedNetwork, "i").test(
        `${coin.coin} ${coin.coin_symbol} ${coin.network_name ?? ""}`,
      ),
    );
  }
  if (candidates.length !== 1) {
    const choices = [
      ...new Set(
        candidates.map((coin) => `${coin.coin_symbol} (${coin.network_name ?? coin.coin})`),
      ),
    ];
    return {
      kind: "clarification",
      question: choices.length
        ? `Which USDT network do you mean? Coinremitter lists ${choices.join(" or ")}. I will not choose a network for you.`
        : "Which supported USDT network do you mean? I could not match the requested coin to one unique Coinremitter currency.",
    };
  }

  const fiatCode = fiatRequested(prompt);
  if (
    fiatCode &&
    !fiatCodesConfirmed(catalog).has(fiatCode) &&
    !/\b(try|attempt|test)\b/i.test(prompt)
  ) {
    return {
      kind: "clarification",
      question: `The supported-currency response does not confirm fiat support for ${fiatCode}. Should I attempt the rate request anyway?`,
    };
  }
  return {
    kind: "ready",
    coinSymbol: candidates[0]!.coin_symbol,
    ...(fiatCode ? { fiatCode } : {}),
    catalog,
  };
}

export function catalogForPlanner(catalog: CoinremitterCatalog): SupportedCoin[] {
  return catalog.data.map(({ coin, coin_symbol, network_name }) => ({
    coin,
    coin_symbol,
    network_name,
  }));
}

export function coinremitterInvoiceWalletQuestion(prompt: string): string | undefined {
  const confirmsWallet =
    /\bi confirm the coinremitter api credentials are configured for the .+ wallet\b/i.test(prompt);
  if (confirmsWallet) return undefined;
  return "Coinremitter creates invoices in the wallet associated with its configured API credentials; the API has no coin/network selection field. Before preparing an invoice, confirm the credential-linked wallet by adding: ‘I confirm the Coinremitter API credentials are configured for the [network/coin] wallet.’";
}

export function applyResolvedCoinremitterArguments(
  toolName: string,
  args: Record<string, unknown>,
  preflight: CoinremitterPreflight,
): Record<string, unknown> {
  if (
    toolName !== "coinremitter_get_crypto_to_fiat_rate" ||
    preflight.kind !== "ready" ||
    !preflight.coinSymbol
  ) {
    return args;
  }
  return {
    ...args,
    crypto: preflight.coinSymbol,
    ...(preflight.fiatCode ? { fiat: preflight.fiatCode } : {}),
  };
}
