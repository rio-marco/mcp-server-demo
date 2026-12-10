import { describe, expect, it } from "vitest";
import { safeError } from "./index.js";

describe("safe error handling", () => {
  it("redacts configured OpenAI credentials", () => {
    const old = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "test-openai-secret";
    try {
      expect(safeError(new Error("provider rejected test-openai-secret"))).not.toContain(
        "test-openai-secret",
      );
    } finally {
      if (old === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = old;
    }
  });
  it("redacts bearer tokens and JWT-shaped strings", () => {
    const msg = safeError(new Error("401 Bearer eyJabc.def.ghi failed")); 
    expect(msg).not.toContain("eyJabc.def.ghi");
    expect(msg).toMatch(/authentication failed/i);
  });
  it("returns generic network errors", () => {
    expect(safeError(new Error("fetch failed ECONNREFUSED secret-value"))).toMatch(
      /Could not connect/,
    );
  });
});
