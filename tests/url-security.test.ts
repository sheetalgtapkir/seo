import { describe, expect, it } from "vitest";
import { isBlockedIp, validateTargetUrl, validateUrlSyntax } from "@/lib/security/url";
import { checkUrlInput } from "@/lib/urlSyntax";

describe("URL syntax validation", () => {
  it("accepts and trims valid http/https URLs", () => {
    const r = validateUrlSyntax("   https://example.com/about-us/  ");
    expect(r).toEqual({ ok: true, url: "https://example.com/about-us/" });
    expect(validateUrlSyntax("http://example.com").ok).toBe(true);
  });
  it.each([
    ["", "Please enter a URL"],
    ["example.com", "not a valid URL"],
    ["ftp://example.com/file", "Only http"],
    ["file:///etc/passwd", "Only http"],
    ["javascript:alert(1)", "Only http"],
    ["https://user:pass@example.com/", "username or password"],
    ["https://exa mple.com/", "spaces"],
    ["http://intranet/", "domain"],
    ["http://localhost:3000/", "public website address"],
  ])("rejects %s", (input, msg) => {
    const r = validateUrlSyntax(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(msg);
  });
  it("client-side checker mirrors basic rules", () => {
    expect(checkUrlInput(" https://example.com ").ok).toBe(true);
    expect(checkUrlInput("not a url").ok).toBe(false);
    expect(checkUrlInput("mailto:a@b.com").ok).toBe(false);
  });
});

describe("SSRF: private and reserved addresses", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00:ec2::254", "fe80::1", "::ffff:127.0.0.1",
    "::ffff:169.254.169.254", "64:ff9b::a00:1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b:1::808:808", "2002:c0a8:0101::1",
  ])("blocks %s", (ip) => expect(isBlockedIp(ip)).toBe(true));
  // DNS64 networks: a public IPv4-only site gets a 64:ff9b::/96 address embedding its public IPv4 (here 4.186.157.192, 8.8.8.8)
  it.each(["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "172.32.0.1", "64:ff9b::4ba:9dc0", "64:ff9b::808:808"])("allows public %s", (ip) =>
    expect(isBlockedIp(ip)).toBe(false));
  it.each([
    "http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://10.0.0.5:8080/",
    "http://0x7f000001/", "http://2130706433/",
  ])("server validation rejects %s", async (u) => {
    const r = await validateTargetUrl(u);
    expect(r.ok).toBe(false);
  });
});
