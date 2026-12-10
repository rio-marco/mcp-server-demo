import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config/index.js";
import { makeTestEnv } from "../helpers/env.js";

describe("Coinremitter configuration", () => {
  it("uses the documented LAN endpoint default and keeps credentials server-side", () => {
    const config = loadConfig(makeTestEnv());
    expect(config.coinremitter).toEqual({
      baseUrl: "http://192.168.0.140:3005/v1",
    });
    const withCredentials = loadConfig(
      makeTestEnv({
        COINREMITTER_API_KEY: "server-key",
        COINREMITTER_API_PASSWORD: "server-password",
      }),
    );
    expect(withCredentials.coinremitter.apiKey).toBe("server-key");
    expect(withCredentials.coinremitter.apiPassword).toBe("server-password");
  });

  it("rejects unsafe base URL forms", () => {
    for (const COINREMITTER_BASE_URL of [
      "file:///etc/passwd",
      "http://user:pass@example.test/v1",
      "http://example.test/v1?override=yes",
    ]) {
      expect(() => loadConfig(makeTestEnv({ COINREMITTER_BASE_URL }))).toThrow(
        /COINREMITTER_BASE_URL/,
      );
    }
  });
});
