import { describe, expect, it, vi } from "vitest";

import {
  CoinremitterClient,
  createInvoiceRequestSchema,
  cryptoToFiatRequestSchema,
  getInvoiceRequestSchema,
} from "../../src/coinremitter/client.js";
import { authorizeToolCall } from "../../src/authorization/index.js";
import { annotationsForTool } from "../../src/server/mcpServer.js";
import { tools } from "../../src/tools/index.js";
import { PERMISSIONS, type Principal } from "../../src/types/principal.js";

const credentials = { apiKey: "wallet-key-secret", apiPassword: "wallet-password-secret" };
const config = { baseUrl: "http://192.168.0.140:3005/v1", ...credentials };
const invoiceResponse = { success: true, data: { invoice_id: "AB12Cd3", status: "Pending" } };
const rateResponse = {
  success: true,
  data: [{ code: "USD", currency: "US Dollar", amount: "125.40" }],
};
const currenciesResponse = {
  success: true,
  data: [
    {
      coin: "Tether",
      coin_symbol: "USDT",
      network_name: "Ethereum",
      minimum_deposit_amount: "1.00",
      price_in_usd: "1.00",
    },
  ],
};

function mockFetch(payload: unknown, status = 200) {
  return vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

describe("Coinremitter adapter", () => {
  it.each([
    [
      "create invoice",
      "/invoice/create",
      invoiceResponse,
      (client: CoinremitterClient) =>
        client.createInvoice({ amount: "25.00", fiat_currency: "USD" }),
    ],
    [
      "get invoice",
      "/invoice/get",
      invoiceResponse,
      (client: CoinremitterClient) => client.getInvoice({ invoice_id: "AB12Cd3" }),
    ],
    [
      "crypto rate",
      "/rate/crypto-to-fiat",
      rateResponse,
      (client: CoinremitterClient) =>
        client.getCryptoToFiatRate({ crypto: "USDT", crypto_amount: "2.50", fiat: "USD" }),
    ],
    [
      "supported currencies",
      "/rate/supported-currency",
      currenciesResponse,
      (client: CoinremitterClient) => client.getSupportedCurrencies(),
    ],
  ])(
    "calls the fixed endpoint and validates successful %s responses",
    async (_name, endpoint, payload, invoke) => {
      const fetcher = mockFetch(payload);
      const client = new CoinremitterClient(config, fetcher);
      await expect(invoke(client)).resolves.toEqual(payload);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0]?.[0]).toBe(`${config.baseUrl}${endpoint}`);
      expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "POST", redirect: "error" });
    },
  );

  it.each([
    [
      "create invoice",
      (client: CoinremitterClient) =>
        client.createInvoice({ amount: "25.00", fiat_currency: "USD" }),
    ],
    ["get invoice", (client: CoinremitterClient) => client.getInvoice({ invoice_id: "AB12Cd3" })],
    [
      "crypto rate",
      (client: CoinremitterClient) =>
        client.getCryptoToFiatRate({ crypto: "USDT", crypto_amount: "2.50" }),
    ],
    ["supported currencies", (client: CoinremitterClient) => client.getSupportedCurrencies()],
  ])("returns a safe failure for failed %s HTTP responses", async (_name, invoke) => {
    const client = new CoinremitterClient(
      config,
      mockFetch({ success: false, msg: credentials.apiKey }, 500),
    );
    await expect(invoke(client)).rejects.toThrow("Coinremitter request failed with HTTP 500.");
    await expect(
      invoke(new CoinremitterClient(config, mockFetch({ success: false }, 503))),
    ).rejects.toThrow();
  });

  it("requires server-side credentials only for invoice endpoints", async () => {
    const noCredentials = new CoinremitterClient(
      { baseUrl: config.baseUrl },
      mockFetch(invoiceResponse),
    );
    await expect(
      noCredentials.createInvoice({ amount: "1", fiat_currency: "USD" }),
    ).rejects.toThrow(
      /credentials are not configured/,
    );
    await expect(noCredentials.getInvoice({ invoice_id: "AB12Cd3" })).rejects.toThrow(
      /credentials are not configured/,
    );
    await expect(
      new CoinremitterClient(
        { baseUrl: config.baseUrl },
        mockFetch(rateResponse),
      ).getCryptoToFiatRate({ crypto: "BTC", crypto_amount: "1" }),
    ).resolves.toEqual(rateResponse);
    await expect(
      new CoinremitterClient(
        { baseUrl: config.baseUrl },
        mockFetch(currenciesResponse),
      ).getSupportedCurrencies(),
    ).resolves.toEqual(currenciesResponse);
  });

  it("sends credentials only to invoice endpoints and scrubs echoed secrets", async () => {
    const fetcher = mockFetch({
      success: true,
      data: {
        invoice_id: "AB12Cd3",
        echo: credentials.apiKey,
        api_password: credentials.apiPassword,
      },
    });
    const result = await new CoinremitterClient(config, fetcher).createInvoice({
      amount: "1",
      fiat_currency: "USD",
    });
    const init = fetcher.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get("x-api-key")).toBe(credentials.apiKey);
    expect(headers.get("x-api-password")).toBe(credentials.apiPassword);
    expect(JSON.stringify(result)).not.toContain(credentials.apiKey);
    expect(JSON.stringify(result)).not.toContain(credentials.apiPassword);

    const publicFetch = mockFetch(rateResponse);
    await new CoinremitterClient(config, publicFetch).getCryptoToFiatRate({
      crypto: "BTC",
      crypto_amount: "1",
    });
    expect(new Headers(publicFetch.mock.calls[0]?.[1]?.headers).has("x-api-key")).toBe(false);
  });

  it("handles timeouts, redirects, malformed JSON, HTTP errors and malformed success data safely", async () => {
    const failure = vi.fn<typeof fetch>(async () => {
      throw new TypeError("redirect rejected");
    });
    await expect(new CoinremitterClient(config, failure).getSupportedCurrencies()).rejects.toThrow(
      "Coinremitter is unavailable or the request timed out.",
    );
    const timeout = vi.fn<typeof fetch>(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    await expect(new CoinremitterClient(config, timeout).getSupportedCurrencies()).rejects.toThrow(
      /timed out/,
    );
    const malformed = vi.fn<typeof fetch>(async () => new Response("not json", { status: 200 }));
    await expect(
      new CoinremitterClient(config, malformed).getSupportedCurrencies(),
    ).rejects.toThrow("Coinremitter returned an invalid response.");
    await expect(
      new CoinremitterClient(
        config,
        mockFetch({ success: true, data: {} }),
      ).getSupportedCurrencies(),
    ).rejects.toThrow(/unexpected response structure/);
    await expect(
      new CoinremitterClient(
        config,
        mockFetch({ success: true, data: { invoice_id: "AB12Cd3", total_amount: { USDT: 1 } } }),
      ).getInvoice({ invoice_id: "AB12Cd3" }),
    ).rejects.toThrow(/unexpected response structure/);
  });

  it("validates amount, currency, symbol and invoice identifiers with Zod", () => {
    expect(
      createInvoiceRequestSchema.safeParse({ amount: "25000.125", fiat_currency: "USD" }).success,
    ).toBe(true);
    expect(createInvoiceRequestSchema.safeParse({ amount: 25000, fiat_currency: "USD" }).success).toBe(
      false,
    );
    expect(
      createInvoiceRequestSchema.safeParse({ amount: "0.00000000", fiat_currency: "USD" }).success,
    ).toBe(false);
    expect(createInvoiceRequestSchema.safeParse({ amount: "1" }).success).toBe(false);
    expect(
      createInvoiceRequestSchema.safeParse({ amount: "1", fiat_currency: "US" }).success,
    ).toBe(false);
    expect(
      createInvoiceRequestSchema.safeParse({ amount: "1", fiat_currency: "ZZZ" }).success,
    ).toBe(false);
    const normalizedFiat = createInvoiceRequestSchema.safeParse({
      amount: "1",
      fiat_currency: "usd",
    });
    expect(normalizedFiat.success).toBe(true);
    if (normalizedFiat.success) expect(normalizedFiat.data.fiat_currency).toBe("USD");
    expect(cryptoToFiatRequestSchema.safeParse({ crypto: "U$D", crypto_amount: "1" }).success).toBe(
      false,
    );
    expect(
      cryptoToFiatRequestSchema.safeParse({ crypto: "USDT", crypto_amount: "1", fiat: "ZZZ" })
        .success,
    ).toBe(false);
    expect(getInvoiceRequestSchema.safeParse({ invoice_id: "bad!xxx" }).success).toBe(false);
  });

  it("sets authorization requirements and MCP confirmation annotations on invoice tools", () => {
    const coinremitterTools = tools.filter((tool) => tool.name.startsWith("coinremitter_"));
    const create = coinremitterTools.find((tool) => tool.name === "coinremitter_create_invoice")!;
    const retrieve = coinremitterTools.find((tool) => tool.name === "coinremitter_get_invoice")!;
    const rates = coinremitterTools.filter(
      (tool) => tool.name.includes("rate") || tool.name.includes("supported"),
    );
    expect(create.access).toBe("write");
    expect(create.requiredPermission).toBe(PERMISSIONS.INVOICE_WRITE);
    expect(create.openWorldHint).toBe(true);
    expect(annotationsForTool(create)).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
    expect(retrieve.access).toBe("read");
    expect(retrieve.requiredPermission).toBe(PERMISSIONS.INVOICE_READ);
    expect(rates.every((tool) => tool.access === "read")).toBe(true);
    expect(annotationsForTool(rates[0]!)).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });

    const principal: Principal = {
      userId: "user",
      tenantId: "tenant",
      roles: [],
      scopes: [],
      permissions: [PERMISSIONS.INVOICE_READ],
      tokenExpiresAt: Math.floor(Date.now() / 1000) + 300,
      issuer: "issuer",
      audience: "audience",
    };
    expect(() =>
      authorizeToolCall(principal, {
        tool: create.name,
        access: create.access,
        requiredPermission: create.requiredPermission,
      }),
    ).toThrow(/permission/);
    expect(() =>
      authorizeToolCall(undefined, {
        tool: create.name,
        access: create.access,
        requiredPermission: create.requiredPermission,
      }),
    ).toThrow(/Authentication/);
  });

  it("exposes a safe provider error message without leaking credentials", async () => {
    const client = new CoinremitterClient(
      config,
      mockFetch(
        {
          success: false,
          msg: "Invalid invoice amount",
        },
        400,
      ),
    );

    await expect(
      client.createInvoice({ amount: "25", fiat_currency: "USD" }),
    ).rejects.toThrow(
      "Coinremitter request failed with HTTP 400: Invalid invoice amount",
    );

    const secretClient = new CoinremitterClient(
      config,
      mockFetch(
        {
          success: false,
          msg: credentials.apiKey,
        },
        400,
      ),
    );

    await expect(
      secretClient.createInvoice({ amount: "25", fiat_currency: "USD" }),
    ).rejects.toThrow(
      "Coinremitter request failed with HTTP 400.",
    );
  });
});
