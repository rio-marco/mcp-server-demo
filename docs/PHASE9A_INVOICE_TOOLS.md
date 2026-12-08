# Phase 9A: Invoice MCP tools

## Architecture

Invoices use the existing MCP tool pipeline (`authorization -> strict Zod input validation -> handler -> safe output validation -> audit`). Each invoice is owned by the `tenantId` and `userId` in the verified principal. Invoice reads always filter by both values. The authenticated account is resolved and checked for active status before creation and reads.

## MongoDB schema

`Invoice` stores tenant and user ownership, a server-generated invoice number, customer details, description, line items, INR currency, status, dates, and timestamps. Financial values are integer paise: line item unit price and amount, subtotal, tax amount, and total. `taxRateBps` stores hundredths of a percent (for example, 18% is 1800). New records have `DRAFT` status. This draft is not represented as a legally issued GST tax invoice.

Indexes include a unique `{ tenantId, invoiceNumber }` constraint and a tenant/user/newest-first listing index. Invoice numbers use a date prefix plus a random UUID fragment. The unique index is the final collision guard; creation retries a collision up to three times, so concurrent requests cannot persist duplicate numbers in one tenant.

## Tools and arguments

- `create_invoice`: `customerName`, optional `customerEmail`, `description`, one to 100 `lineItems` (`description`, integer `quantity`, decimal `unitPrice` in INR), optional `currency` (`INR`), optional `taxRate` (0–100, up to two decimal places), optional ISO `invoiceDate` and `dueDate`. `userId` and `tenantId` are not accepted.
- `get_invoice`: `invoiceId` (MongoDB ObjectId). Returns only an invoice owned by the current user in the current tenant; unavailable and foreign invoices share the same not-found response.
- `list_invoices`: optional `limit` (default 20, maximum 100), `cursor` or `offset` (not both), and `status` (`DRAFT`). Results are owner-scoped and newest first.

All tool responses omit MongoDB internals and express monetary values as fixed two-decimal INR strings. Creation returns its identifier, invoice number, customer, subtotal, tax, total, currency, status, and creation time.

## Authorization and audit

`create_invoice` requires `invoice:write`; `get_invoice` and `list_invoices` require `invoice:read`. Explicit `invoice:read` and `invoice:write` scopes map directly to those permissions. Generic `mcp:read` and `mcp:write` scopes do not grant invoice permissions. Analysts and admins may read and write invoices; members may write; viewers may read. Successful, denied, and failed tool calls use the existing persisted audit pipeline.

## Monetary calculations

Input rupee values are parsed from their decimal text into integer paise. Values with more than two fractional digits, negatives, non-finite values, and excessive values are rejected without rounding. Quantity is a positive integer. Line item amounts and subtotals use safe integer arithmetic. Tax uses integer basis points and BigInt multiplication, rounded half-up to the nearest paise. Totals are always computed on the server; no AI-supplied totals are accepted.

## Local testing

```sh
npm run typecheck
npm run lint
npm run format:check
npm run build
npm test
```

For a live server and the existing demo client, configure `MCP_SERVER_URL` and `DEMO_AUTH_TOKEN` as described in `docs/PHASE8B_WORKING_DEMO.md`, then run:

```sh
npm run demo:client -- --create-invoice
```

The client discovers the tools and calls `create_invoice` for ABC Company with a single INR 25,000 Website Development line item. To inspect the created result with an MCP client, call `get_invoice` with the returned `id`, or call `list_invoices` with `{ "limit": 20, "status": "DRAFT" }` using the same token.

The demo client also supports these manual invoice checks:

```sh
npm run demo:client -- --list-invoices
npm run demo:client -- --list-invoices --invoice-status=DRAFT
npm run demo:client -- --get-invoice=<24-character-mongodb-id>
```

`--get-invoice` validates the ID as a 24-character hexadecimal MongoDB ObjectId before making any MCP tool call. `--invoice-status=DRAFT` requires `--list-invoices`. Each call prints structured content when the server provides it, and exits with an error if the tool reports `isError`.

## Known limitations

- INR only; no foreign currency, GST compliance, tax jurisdiction logic, invoice issuance, update, or cancellation is implemented.
- Invoice numbers are unique per tenant but intentionally random rather than sequential.
- Pagination cursors are opaque but unsigned; ownership filtering remains applied even when a cursor is reused or altered.
- Audit persistence follows the existing best-effort audit service behavior.
