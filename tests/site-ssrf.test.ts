/** Full Website Testing must not reach private/internal addresses (SSRF), including through redirects or DNS rebinding. */
import { describe, expect, it, vi } from "vitest";
import type { SafeResponse } from "@/lib/security/safeFetch";

vi.mock("node:dns/promises", () => ({
  default: { lookup: vi.fn(async (host: string) => (host === "metadata.test" ? [{ address: "169.254.169.254", family: 4 }] : [{ address: "93.184.216.34", family: 4 }])) },
}));
// connect-time lookups always rebind to loopback
vi.mock("node:dns", async () => {
  const lookup = (_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "127.0.0.1", family: 4 }]);
  return { default: { lookup }, lookup };
});

describe("Full Website Testing SSRF protection", () => {
  it("rejects a website whose host resolves to a private or metadata address", async () => {
    const { validateTargetUrl } = await import("@/lib/security/url");
    expect(await validateTargetUrl("http://metadata.test/")).toMatchObject({ ok: false });
    expect(await validateTargetUrl("http://127.0.0.1/")).toMatchObject({ ok: false });
    expect(await validateTargetUrl("http://localhost/")).toMatchObject({ ok: false });
    expect(await validateTargetUrl("file:///etc/passwd")).toMatchObject({ ok: false });
  });

  it("discovery stops with an error when every request is blocked (DNS rebinding to loopback)", async () => {
    const { discoverSite } = await import("@/lib/site/discover");
    await expect(discoverSite("http://rebind.test/", { maxPages: 5, limits: { requestDelayMs: 0, timeoutMs: 3000 } })).rejects.toThrow(/cannot be tested|private|reserved|Blocked/i);
  });

  it("never requests a redirect target outside the website, such as a metadata endpoint", async () => {
    const { discoverSite } = await import("@/lib/site/discover");
    const requested: string[] = [];
    const r = (url: string, status: number, headers: Record<string, string>, body = ""): SafeResponse =>
      ({ url, finalUrl: url, status, headers, redirects: [], body: Buffer.from(body), truncated: false, ttfbMs: 1, totalMs: 1 });
    const fetcher = async (url: string) => {
      requested.push(url);
      const p = new URL(url).pathname;
      if (p === "/") return r(url, 200, { "content-type": "text/html" }, `<a href="/go">go</a><a href="http://169.254.169.254/latest/meta-data/">m</a>`);
      if (p === "/go") return r(url, 302, { location: "http://169.254.169.254/latest/meta-data/" });
      return r(url, 404, {});
    };
    const { selected, info } = await discoverSite("https://example.com/", { maxPages: 10, fetcher, limits: { requestDelayMs: 0 } });
    expect(requested.some((u) => u.includes("169.254.169.254"))).toBe(false);
    expect(selected).toEqual(["https://example.com/"]);
    expect(info.excluded.map((e) => e.reason)).toEqual(expect.arrayContaining(["Redirects outside the website", "Outside the website (other domain or subdomain)"]));
  });

  it("Fast Scan: a page whose host rebinds to a private address is blocked, never fetched", async () => {
    const { runFastAudit, fastScanContext } = await import("@/lib/audit/fast");
    const r = await runFastAudit("http://rebind.test/", { ctx: fastScanContext("http://rebind.test/") });
    expect(r.status).toBe("FAILED");
    expect(r.access.blocked).toBe(true);
    expect(r.categories.find((c) => c.id === "seo")!.status).toBe("NOT TESTED");
  });

  it("Fast Scan: never follows a page redirect or a link redirect outside the website", async () => {
    const { runFastAudit, fastScanContext } = await import("@/lib/audit/fast");
    const requested: string[] = [];
    const r = (url: string, status: number, headers: Record<string, string>, body = ""): SafeResponse =>
      ({ url, finalUrl: url, status, headers, redirects: [], body: Buffer.from(body), truncated: false, ttfbMs: 1, totalMs: 1 });
    const fetcher = async (url: string, o: { followRedirects?: boolean }) => {
      expect(o.followRedirects).toBe(false); // every hop is validated by Fast Scan itself
      requested.push(url);
      const p = new URL(url).pathname;
      if (p === "/") return r(url, 200, { "content-type": "text/html" }, `<html lang="en"><title>Home page of the example</title><h1>Home</h1><a href="/go">go</a></html>`);
      if (p === "/go" || p === "/away") return r(url, 302, { location: "http://169.254.169.254/latest/meta-data/" });
      return r(url, 404, {});
    };
    const ctx = fastScanContext("https://example.com/", { fetcher });
    const home = await runFastAudit("https://example.com/", { ctx });
    const away = await runFastAudit("https://example.com/away", { ctx });
    expect(requested.some((u) => u.includes("169.254.169.254"))).toBe(false);
    expect(home.status).toBe("COMPLETED");
    expect(away.access.outsideRedirect).toMatch(/169.254.169.254/);
    expect(away.statusNote).toMatch(/redirects outside the website/);
  });
});
