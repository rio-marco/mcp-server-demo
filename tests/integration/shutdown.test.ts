import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { gracefulShutdown } from "../../src/server/shutdown.js";

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "192.168.0.131", () => {
      const address = server.address() as AddressInfo;
      resolve(address.port);
    });
  });
}

describe("graceful shutdown", () => {
  let server: Server | null = null;

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
    }
    server = null;
  });

  it("stops listening and runs cleanup tasks", async () => {
    server = createServer((_req, res) => res.end("ok"));
    const port = await listen(server);
    expect(server.listening).toBe(true);

    const cleanup = vi.fn(async () => undefined);
    await gracefulShutdown({ server, cleanup: [{ name: "test", run: cleanup }], timeoutMs: 2000 });

    expect(cleanup).toHaveBeenCalledOnce();
    expect(server.listening).toBe(false);
    expect(port).toBeGreaterThan(0);
  });

  it("continues shutting down when a cleanup task throws", async () => {
    server = createServer((_req, res) => res.end("ok"));
    await listen(server);

    await expect(
      gracefulShutdown({
        server,
        cleanup: [
          {
            name: "failing",
            run: () => {
              throw new Error("boom");
            },
          },
          { name: "ok", run: async () => undefined },
        ],
        timeoutMs: 2000,
      }),
    ).resolves.toBeUndefined();
    expect(server.listening).toBe(false);
  });

  it("drains active HTTP requests before closing sessions and database tasks", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let finishResponse!: () => void;
    server = createServer((_req, res) => {
      markStarted();
      finishResponse = () => res.end("drained");
    });
    const port = await listen(server);
    const responsePromise = fetch(`http://192.168.0.131:${port}/work`);
    await started;

    let cleanupCalled = false;
    const shutdownPromise = gracefulShutdown({
      server,
      timeoutMs: 2_000,
      cleanup: [
        {
          name: "runtime",
          run: () => {
            cleanupCalled = true;
          },
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cleanupCalled).toBe(false);
    finishResponse();
    expect(await (await responsePromise).text()).toBe("drained");
    await shutdownPromise;
    expect(cleanupCalled).toBe(true);
  });
});
