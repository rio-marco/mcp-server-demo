import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("../../src/services/auditService.js", () => ({
  recordAudit: vi.fn().mockResolvedValue(undefined),
}));

import { executeTool, waitForActiveToolCalls } from "../../src/tools/executor.js";
import { defineTool } from "../../src/tools/types.js";
import type { Principal } from "../../src/types/principal.js";

const principal: Principal = {
  userId: "drain-user",
  tenantId: "drain-tenant",
  roles: ["viewer"],
  scopes: [],
  permissions: ["profile:read"],
  tokenExpiresAt: Math.floor(Date.now() / 1000) + 60,
  issuer: "test-issuer",
  audience: "test-audience",
};

describe("active tool drain tracking", () => {
  beforeEach(() => vi.clearAllMocks());

  it("waits for in-flight work and returns false only when its drain deadline expires", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let finishWork!: () => void;
    const tool = defineTool({
      name: "slow_read",
      title: "Slow read",
      description: "Test tool for drain tracking.",
      access: "read",
      requiredPermission: "profile:read",
      inputSchema: z.object({}),
      outputSchema: z.object({ ok: z.boolean() }),
      async handler() {
        markStarted();
        await new Promise<void>((resolve) => {
          finishWork = resolve;
        });
        return { ok: true };
      },
    });

    const call = executeTool({ tool, rawInput: {}, ctx: { principal, requestId: "drain-req" } });
    await started;
    await expect(waitForActiveToolCalls(1)).resolves.toBe(false);

    const drained = waitForActiveToolCalls(1_000);
    finishWork();
    await call;
    await expect(drained).resolves.toBe(true);
  });
});
