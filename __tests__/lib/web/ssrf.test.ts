import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));

import { lookup } from "node:dns/promises";
import {
  DnsResolutionError,
  isPrivateIpAddress,
  resolvePublicUrl,
  SsrfBlockedError,
} from "@/lib/web/ssrf";

const mockedLookup = vi.mocked(lookup);

describe("isPrivateIpAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "0.0.0.0",
    "100.64.0.1",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "ff02::1",
    "2001:db8::1",
    // 192.0.0.0/24 (IANA) and 192.0.2.0/24 (TEST-NET-1) are special-use, the
    // rest of 192.0.0.0/16 is not
    "192.0.0.53",
    "192.0.2.1",
    // 6to4 and NAT64 carry an embedded IPv4 that must be vetted too
    "2002:c0a8:0101::", // 6to4 of 192.168.1.1
    "64:ff9b::a9fe:a9fe", // NAT64 of 169.254.169.254
  ])("blocks %s", (ip) => {
    expect(isPrivateIpAddress(ip)).toBe(true);
  });

  it.each([
    "93.184.216.34",
    "8.8.8.8",
    "172.32.0.1",
    "2606:2800::1",
    "::ffff:8.8.8.8",
    "192.0.1.1",
    "192.0.3.1",
    "2002:0808:0808::", // 6to4 of 8.8.8.8
    "64:ff9b::808:808", // NAT64 of 8.8.8.8
  ])("allows %s", (ip) => {
    expect(isPrivateIpAddress(ip)).toBe(false);
  });
});

describe("resolvePublicUrl", () => {
  beforeEach(() => {
    mockedLookup.mockReset();
  });

  it("rejects non-http schemes and localhost", async () => {
    await expect(resolvePublicUrl("file:///etc/passwd")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(resolvePublicUrl("http://localhost/")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(resolvePublicUrl("http://foo.localhost/")).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
    await expect(resolvePublicUrl("http://169.254.169.254/")).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
  });

  it("rejects a hostname that resolves to a private address", async () => {
    mockedLookup.mockResolvedValue([{ address: "10.0.0.5", family: 4 }] as never);
    await expect(resolvePublicUrl("http://rebind.example/")).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
  });

  it("reports a DNS failure as a resolution error, not a block", async () => {
    mockedLookup.mockRejectedValue(new Error("EAI_AGAIN"));
    await expect(resolvePublicUrl("http://example.com/")).rejects.toBeInstanceOf(
      DnsResolutionError,
    );
  });

  it("accepts a hostname that resolves only to public addresses", async () => {
    mockedLookup.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:1f0:9f4:de:ad:be:ef", family: 6 },
    ] as never);
    const result = await resolvePublicUrl("https://example.com/path");
    expect(result.url.href).toBe("https://example.com/path");
    expect(result.addresses).toEqual(["93.184.216.34", "2606:2800:1f0:9f4:de:ad:be:ef"]);
  });
});
