import { AppError } from "./errors.js";

const MAX_PAISE = 9_000_000_000_000_000;

function invalid(path: string, message: string): AppError {
  return new AppError("VALIDATION_ERROR", {
    message: "The invoice amounts are invalid.",
    details: [{ path, message }],
  });
}

/** Parses a decimal INR amount without floating-point arithmetic or rounding. */
export function rupeesToPaise(value: number | string, path: string): number {
  if (typeof value === "number" && !Number.isFinite(value)) throw invalid(path, "Must be finite.");
  const raw = String(value);
  if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(raw)) {
    throw invalid(path, "Must be a non-negative amount with at most two decimal places.");
  }
  const [whole = "0", fraction = ""] = raw.split(".");
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(paise) || paise > MAX_PAISE)
    throw invalid(path, "Amount is too large.");
  return paise;
}

export function safeProduct(left: number, right: number, path: string): number {
  const result = left * right;
  if (!Number.isSafeInteger(result) || result > MAX_PAISE)
    throw invalid(path, "Calculated amount is too large.");
  return result;
}

/** Tax rate uses basis points (1/100 of one percent); rounding is half-up to paise. */
export function calculateTax(subtotalPaise: number, taxRateBps: number): number {
  const numerator = BigInt(subtotalPaise) * BigInt(taxRateBps);
  return Number((numerator + 5000n) / 10000n);
}

export function paiseToRupees(paise: number): string {
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
}
