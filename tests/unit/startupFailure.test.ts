import { describe, expect, it } from "vitest";

import { startupFailureDetails } from "../../src/server/startupFailure.js";

describe("startup failure reporting", () => {
  it("preserves stage, error name, and a safe configuration explanation", () => {
    const details = startupFailureDetails(
      "configuration",
      new Error("AUTH_MODE=dev may only bind to localhost."),
      {},
    );

    expect(details).toEqual({
      stage: "configuration",
      errorName: "Error",
      message: "AUTH_MODE=dev may only bind to localhost.",
    });
  });

  it("redacts configured credentials, JWTs, private keys, and multiline content", () => {
    const jwt = "headerpayload.signaturevalue.tokenvalue";
    const privateKey = "-----BEGIN PRIVATE KEY-----\nprivate-material\n-----END PRIVATE KEY-----";
    const details = startupFailureDetails(
      "database-connection",
      new Error(`failed mongodb://alice:password@db.example/app with ${jwt}; ${privateKey}`),
      { MONGODB_URI: "mongodb://alice:password@db.example/app", DEV_AUTH_JWT_SECRET: jwt },
    );

    expect(details.message).not.toContain("alice");
    expect(details.message).not.toContain("password");
    expect(details.message).not.toContain(jwt);
    expect(details.message).not.toContain("private-material");
    expect(details.message).not.toContain("\n");
  });

  it("does not print arbitrary thrown values or unbounded messages", () => {
    expect(startupFailureDetails("http-listen", "sensitive-string", {}).message).toBe(
      "An unknown error occurred.",
    );
    expect(
      startupFailureDetails("http-listen", new Error("x".repeat(1000)), {}).message,
    ).toHaveLength(501);
  });
});
