import { describe, expect, it } from "vitest";
import { dedupeKey, inScope, isNonPage, isUnsafe, normalizeUrl, orderForTesting, safeDisplayUrl } from "@/lib/site/urls";
import { isAllowed, parseRobots } from "@/lib/site/robots";

const n = (u: string, base?: string) => normalizeUrl(u, base)?.toString() ?? null;

describe("URL normalisation", () => {
  it("resolves relative URLs and removes fragments", () => {
    expect(n("about/", "https://example.com/en/")).toBe("https://example.com/en/about/");
    expect(n("../team#people", "https://example.com/en/about/")).toBe("https://example.com/en/team");
    expect(n("//example.com/x", "https://example.com/")).toBe("https://example.com/x");
  });
  it("lower-cases the host, drops default ports, tracking parameters, and sorts the query", () => {
    expect(n("HTTPS://Example.COM:443/Path?b=2&utm_source=x&a=1&gclid=1")).toBe("https://example.com/Path?a=1&b=2");
    expect(n("http://example.com:80/")).toBe("http://example.com/");
  });
  it("rejects non-http(s), credentials and malformed input", () => {
    for (const u of ["mailto:a@b.c", "tel:123", "javascript:void(0)", "ftp://example.com/", "https://user:pw@example.com/", "http://", ""]) expect(n(u, "https://example.com/")).toBeNull();
  });
  it("dedupe key ignores scheme, www and trailing slash but keeps path case and query", () => {
    const k = (u: string) => dedupeKey(normalizeUrl(u)!);
    expect(k("http://www.example.com/about/")).toBe(k("https://example.com/about"));
    expect(k("https://example.com/")).toBe(k("https://www.example.com"));
    expect(k("https://example.com/About")).not.toBe(k("https://example.com/about"));
    expect(k("https://example.com/p?id=1")).not.toBe(k("https://example.com/p?id=2"));
  });
});

describe("host restrictions", () => {
  const start = normalizeUrl("https://example.com/")!;
  it("allows the same host with or without www only", () => {
    expect(inScope(normalizeUrl("https://www.example.com/a")!, start)).toBe(true);
    expect(inScope(normalizeUrl("http://example.com/a")!, start)).toBe(true);
    expect(inScope(normalizeUrl("https://blog.example.com/")!, start)).toBe(false);
    expect(inScope(normalizeUrl("https://example.com.evil.net/")!, start)).toBe(false);
    expect(inScope(normalizeUrl("https://example.com:8443/")!, start)).toBe(false);
    expect(inScope(normalizeUrl("http://169.254.169.254/")!, start)).toBe(false);
  });
  it("filters files and state-changing URLs", () => {
    expect(isNonPage(normalizeUrl("https://example.com/a/brochure.PDF")!)).toBe(true);
    expect(isNonPage(normalizeUrl("https://example.com/blog/")!)).toBe(false);
    for (const u of ["/logout", "/account/sign-out", "/cart?add-to-cart=12", "/item/delete/4", "/unsubscribe"]) expect(isUnsafe(normalizeUrl(u, "https://example.com/")!)).toBe(true);
    for (const u of ["/blog/deleted-scenes-review", "/signup", "/remove-background-tool"]) expect(isUnsafe(normalizeUrl(u, "https://example.com/")!)).toBe(false);
  });
});

describe("deterministic selection order", () => {
  it("puts the start URL first, then shallow paths, then alphabetical", () => {
    const start = normalizeUrl("https://example.com/")!;
    const others = ["/z/", "/a/b/c/", "/b/", "/a/"].map((p) => normalizeUrl(p, "https://example.com/")!);
    const order = orderForTesting(start, others).map((u) => u.pathname);
    expect(order).toEqual(["/", "/a/", "/b/", "/z/", "/a/b/c/"]);
    expect(orderForTesting(start, [...others].reverse()).map((u) => u.pathname)).toEqual(order);
  });
  it("hides query strings when displaying URLs", () => {
    expect(safeDisplayUrl("https://example.com/p?token=secret")).toBe("https://example.com/p?…");
  });
});

describe("robots.txt", () => {
  const txt = `# comment
User-agent: Googlebot
Disallow: /

User-agent: *
Disallow: /private/
Allow: /private/public-page
Disallow: /*.php$
Disallow: /search
Crawl-delay: 2
Sitemap: https://example.com/sitemap_index.xml
`;
  const r = parseRobots(txt);
  const ok = (p: string) => isAllowed(r, normalizeUrl(p, "https://example.com/")!);
  it("uses the * group when there is no group for this tool", () => {
    expect(r.agent).toBe("*");
    expect(r.crawlDelaySec).toBe(2);
    expect(r.sitemaps).toEqual(["https://example.com/sitemap_index.xml"]);
  });
  it("applies longest-match with Allow winning ties, and * / $ wildcards", () => {
    expect(ok("/")).toBe(true);
    expect(ok("/private/x")).toBe(false);
    expect(ok("/private/public-page")).toBe(true);
    expect(ok("/index.php")).toBe(false);
    expect(ok("/index.php?x=1")).toBe(true); // $ anchors the end
    expect(ok("/search?q=1")).toBe(false);
    expect(ok("/robots.txt")).toBe(true);
  });
  it("prefers a group naming this tool", () => {
    const own = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: AIWebsiteQA\nDisallow: /admin/\n");
    expect(own.agent).toBe("AIWebsiteQA");
    expect(isAllowed(own, normalizeUrl("https://example.com/about")!)).toBe(true);
    expect(isAllowed(own, normalizeUrl("https://example.com/admin/x")!)).toBe(false);
  });
  it("treats an empty Disallow and missing robots.txt as allow-all", () => {
    expect(isAllowed(parseRobots("User-agent: *\nDisallow:\n"), normalizeUrl("https://example.com/x")!)).toBe(true);
    expect(isAllowed(null, normalizeUrl("https://example.com/x")!)).toBe(true);
  });
  it("tolerates garbage", () => {
    const g = parseRobots("<html>not robots</html>\n\u0000\nDisallow /x");
    expect(g.rules).toEqual([]);
  });
});
