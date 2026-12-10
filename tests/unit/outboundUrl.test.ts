import { describe, expect, it } from "vitest";

import type { DnsResolver } from "../../src/security/outboundUrl.js";
import { isPublicAddress, validateOutboundUrl } from "../../src/security/outboundUrl.js";

function resolverFor(...addresses: string[]): DnsResolver {
  return async () =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
}

function failingResolver(): DnsResolver {
  return async () => {
    throw new Error("DNS failure");
  };
}

async function expectBlocked(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code: "OUTBOUND_BLOCKED" });
}

describe("isPublicAddress", () => {
  it("accepts globally routable unicast addresses", () => {
    for (const address of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  it("rejects private, loopback, link-local, reserved and encoded addresses", () => {
    const blocked = [
      "192.168.0.131",
      "10.0.0.5",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
      "::ffff:192.168.0.131",
      "::ffff:10.0.0.1",
      "fe80::1%eth0",
      "not-an-ip",
      "",
    ];
    for (const address of blocked) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });
});

describe("validateOutboundUrl", () => {
  it("accepts a public https URL after DNS validation", async () => {
    const result = await validateOutboundUrl("https://example.com/path?q=1", {
      requireHttps: true,
      resolver: resolverFor("93.184.216.34"),
    });
    expect(result.hostname).toBe("example.com");
    expect(result.addresses).toEqual(["93.184.216.34"]);
    expect(result.url.pathname).toBe("/path");
  });

  it("accepts public literal IPv4 and IPv6 hosts without DNS", async () => {
    const v4 = await validateOutboundUrl("https://8.8.8.8/");
    expect(v4.addresses).toEqual(["8.8.8.8"]);

    const v6 = await validateOutboundUrl("https://[2606:4700:4700::1111]:8443/");
    expect(v6.hostname).toBe("2606:4700:4700::1111");
    expect(v6.addresses).toEqual(["2606:4700:4700::1111"]);
  });

  it("rejects unsupported schemes and URLs with credentials", async () => {
    for (const url of [
      "ftp://example.com/file",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/plain,hello",
      "https://user:pass@example.com/",
      "not a url",
      "https://",
    ]) {
      await expectBlocked(validateOutboundUrl(url));
    }
  });

  it("rejects http when https is required", async () => {
    await expectBlocked(
      validateOutboundUrl("http://example.com/", {
        requireHttps: true,
        resolver: resolverFor("93.184.216.34"),
      }),
    );
  });

  it("blocks private, loopback and metadata IP literals", async () => {
    for (const url of [
      "http://192.168.0.131/",
      "http://10.0.0.1/",
      "http://192.168.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/",
      "http://[::1]/",
      "http://[fe80::1]/",
      "http://[fc00::1]/",
      "http://[::ffff:192.168.0.131]/",
    ]) {
      await expectBlocked(validateOutboundUrl(url));
    }
  });

  it("blocks hostnames that resolve to private or mixed addresses", async () => {
    await expectBlocked(
      validateOutboundUrl("https://internal.example/", { resolver: resolverFor("10.0.0.1") }),
    );
    await expectBlocked(
      validateOutboundUrl("https://mixed.example/", {
        resolver: resolverFor("93.184.216.34", "10.0.0.1"),
      }),
    );
    await expectBlocked(
      validateOutboundUrl("https://mapped.example/", { resolver: resolverFor("::ffff:192.168.0.131") }),
    );
  });

  it("fails closed when DNS fails or returns nothing", async () => {
    await expectBlocked(
      validateOutboundUrl("https://example.com/", { resolver: failingResolver() }),
    );
    await expectBlocked(validateOutboundUrl("https://example.com/", { resolver: resolverFor() }));
  });

  it("enforces host and port allowlists", async () => {
    const resolver = resolverFor("93.184.216.34");
    const ok = await validateOutboundUrl("https://example.com./", {
      allowedHosts: ["example.com"],
      resolver,
    });
    expect(ok.hostname).toBe("example.com");

    await expectBlocked(
      validateOutboundUrl("https://other.example/", { allowedHosts: ["example.com"], resolver }),
    );
    await expectBlocked(
      validateOutboundUrl("https://example.com:8443/", {
        allowedPorts: [443],
        resolver,
      }),
    );
    const allowedPort = await validateOutboundUrl("https://example.com:8443/", {
      allowedPorts: [8443],
      resolver,
    });
    expect(allowedPort.url.port).toBe("8443");
  });

  it("can skip DNS resolution while still validating literal hosts", async () => {
    const skipped = await validateOutboundUrl("https://example.com/", {
      resolveHostnames: false,
    });
    expect(skipped.addresses).toEqual([]);

    await expectBlocked(validateOutboundUrl("http://192.168.0.131/", { resolveHostnames: false }));
  });
});
