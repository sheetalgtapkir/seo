/**
 * URL discovery against a local fixture website (real HTTP through safeFetch) and a mocked fetcher for edge cases.
 * Private-network protection is disabled ONLY inside this test process so 127.0.0.1 can be used.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import type { SafeResponse } from "@/lib/security/safeFetch";

process.env.ALLOW_PRIVATE_NETWORK_FOR_TESTING = "true";

let BASE = "";
let server: http.Server;
let discoverSite: typeof import("@/lib/site/discover").discoverSite;
let DiscoveryError: typeof import("@/lib/site/discover").DiscoveryError;
const hits: string[] = [];
const NO_DELAY = { requestDelayMs: 0 };

const page = (body: string, head = "") => `<!doctype html><html><head><title>t</title>${head}</head><body>${body}</body></html>`;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://x");
    hits.push(u.pathname + u.search);
    const html = (b: string, status = 200) => { res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" }); res.end(b); };
    const xml = (b: string | Buffer) => { res.writeHead(200, { "Content-Type": "application/xml" }); res.end(b); };
    switch (u.pathname) {
      case "/robots.txt":
        res.writeHead(200, { "Content-Type": "text/plain" });
        return res.end(`User-agent: *\nDisallow: /private/\nAllow: /private/public-page\n\nSitemap: ${BASE}/sitemap_index.xml\nSitemap: https://other.example/sitemap.xml\n`);
      case "/sitemap_index.xml":
        return xml(`<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${BASE}/sitemaps/pages.xml</loc></sitemap><sitemap><loc>${BASE}/sitemaps/posts.xml.gz</loc></sitemap></sitemapindex>`);
      case "/sitemaps/pages.xml":
        return xml(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          ${["/", "/about/", "/about", "/private/secret", "/private/public-page", "https://other.example/x", "/files/brochure.pdf", "/services/?utm_source=news"].map((p) => `<url><loc>${p.startsWith("http") ? p : BASE + p}</loc></url>`).join("")}</urlset>`);
      case "/sitemaps/posts.xml.gz":
        return xml(zlib.gzipSync(`<?xml version="1.0"?><urlset><url><loc>${BASE}/blog/post-1/</loc></url><url><loc>${BASE}/blog/post-2/</loc></url></urlset>`));
      case "/":
        return html(page(`<a href="about/">About</a><a href="/contact#form">Contact</a><a href="${BASE}/contact">Contact again</a><a href="mailto:x@y.z">Mail</a>
          <a href="https://external.example/">Ext</a><a href="/logout">Log out</a><a href="/redirect-me">R</a><a href="/missing">M</a>
          <a href="/products?id=2&utm_campaign=y">P</a><a href="/products?id=2">P2</a><a href="/away">Away</a><a href="/nofollow-page">NF</a>`, `<link rel="canonical" href="${BASE}/">`));
      case "/redirect-me": res.writeHead(301, { Location: "/landing/" }); return res.end();
      case "/away": res.writeHead(302, { Location: "http://localhost:1/elsewhere" }); return res.end();
      case "/landing/": return html(page(`<a href="/deep/level2/">L2</a>`));
      case "/deep/level2/": return html(page(`<a href="/deep/level3/">L3</a>`));
      case "/deep/level3/": return html(page(`<a href="/deep/level4/">L4</a>`));
      case "/products": return html(u.search ? page("P", `<link rel="canonical" href="${BASE}/products">`) : page("Products"));
      case "/nofollow-page": return html(page(`<a href="/hidden-by-nofollow/">x</a>`, `<meta name="robots" content="nofollow">`));
      case "/missing": return html("Not found", 404);
      default:
        return html(page(`Page ${u.pathname}`));
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ({ discoverSite, DiscoveryError } = await import("@/lib/site/discover"));
});
afterAll(() => server?.close());

describe("URL discovery (fixture website)", () => {
  it("combines robots.txt, nested/gzipped sitemaps and internal links, deduplicated and in scope", async () => {
    hits.length = 0;
    const { selected, info } = await discoverSite(`${BASE}/`, { maxPages: 100, limits: NO_DELAY });
    const paths = selected.map((u) => new URL(u).pathname + new URL(u).search);
    // sitemap index -> nested sitemaps (one gzipped)
    expect(paths).toEqual(expect.arrayContaining(["/", "/about/", "/blog/post-1/", "/blog/post-2/", "/private/public-page", "/services/"]));
    // internal links: relative, absolute, fragment removed, redirect target replaces the redirecting URL
    expect(paths).toEqual(expect.arrayContaining(["/contact", "/landing/", "/deep/level2/", "/deep/level3/", "/missing", "/products"]));
    expect(paths).not.toContain("/redirect-me");
    // crawl depth 3: level3 is discovered but not fetched, so level4 is unknown
    expect(paths).not.toContain("/deep/level4/");
    expect(hits).not.toContain("/deep/level3/");
    // duplicates removed (trailing slash, fragment, tracking parameter)
    expect(paths.filter((p) => p.startsWith("/about")).length).toBe(1);
    expect(paths.filter((p) => p === "/contact").length).toBe(1);
    // canonical: /products?id=2 declares canonical /products (same path) -> only /products kept
    expect(paths).not.toContain("/products?id=2");
    // exclusions
    expect(paths).not.toContain("/private/secret");
    expect(paths).not.toContain("/logout");
    expect(paths).not.toContain("/files/brochure.pdf");
    expect(paths).toContain("/nofollow-page"); // the page itself is eligible; only its links are not followed
    expect(paths).not.toContain("/hidden-by-nofollow/");
    expect(paths).not.toContain("/away");
    expect(hits).not.toContain("/private/secret");
    expect(hits).not.toContain("/logout");
    const reasons = Object.fromEntries(info.excluded.map((e) => [e.reason, e.count]));
    expect(reasons["Disallowed by robots.txt"]).toBeGreaterThanOrEqual(1);
    expect(reasons["Outside the website (other domain or subdomain)"]).toBeGreaterThanOrEqual(2);
    expect(reasons["Not a web page (file or asset)"]).toBe(1);
    expect(reasons["Potentially state-changing URL (logout, delete, cart action…)"]).toBe(1);
    expect(reasons["Redirects outside the website"]).toBe(1);
    expect(info.warnings.join(" ")).toMatch(/other\.example.*not read/);
    expect(info.warnings.join(" ")).toMatch(/nofollow/);
    expect(info.sitemaps.map((s) => s.urls)).toEqual([0, 8, 2]);
    expect(info.discovered).toBe(selected.length);
    expect(info.limited).toBe(false);
    expect(selected[0]).toBe(`${BASE}/`);
    // every URL was requested at most once
    expect(new Set(hits).size).toBe(hits.length);
  });

  it("applies the maximum page count deterministically and reports what was not selected", async () => {
    const a = await discoverSite(`${BASE}/`, { maxPages: 4, limits: NO_DELAY });
    const b = await discoverSite(`${BASE}/`, { maxPages: 4, limits: NO_DELAY });
    expect(a.selected).toHaveLength(4);
    expect(a.selected).toEqual(b.selected);
    expect(a.selected[0]).toBe(`${BASE}/`);
    expect(a.info.limited).toBe(true);
    expect(a.info.notSelected.length).toBe(a.info.discovered - 4);
    expect(a.info.queue).toEqual(a.selected);
  });
});

// ------------------------------------------------------------------ mocked fetcher edge cases
const resp = (url: string, status: number, body = "", headers: Record<string, string> = { "content-type": "text/html" }, finalUrl = url): SafeResponse =>
  ({ url, finalUrl, status, headers, redirects: [], body: Buffer.from(body), truncated: false, ttfbMs: 1, totalMs: 1 });
const fake = (routes: Record<string, (url: string) => SafeResponse | Error>) => {
  const calls: { url: string; at: number }[] = [];
  const fetcher = async (url: string) => {
    calls.push({ url, at: Date.now() });
    const path = new URL(url).pathname;
    const r = routes[path] ? routes[path](url) : resp(url, 404, "nf");
    if (r instanceof Error) throw r;
    return r;
  };
  return { fetcher, calls };
};

describe("All discovered URLs and the hard safety limit", () => {
  const sitemapSite = (n: number) => fake({
    "/": (u) => resp(u, 200, "<p>home</p>"),
    "/sitemap.xml": (u) => resp(u, 200, `<urlset>${Array.from({ length: n }, (_, i) => `<url><loc>https://example.com/page-${String(i + 1).padStart(3, "0")}/</loc></url>`).join("")}</urlset>`, { "content-type": "application/xml" }),
  });

  it("selects every discovered URL when the site is within the limit", async () => {
    const { fetcher } = sitemapSite(163);
    const { selected, info } = await discoverSite("https://example.com/", { maxPages: "all", hardLimit: 500, fetcher, limits: NO_DELAY });
    expect(info).toMatchObject({ discovered: 164, selected: 164, maxPages: 500, requested: "all", overHardLimit: false, limited: false, notSelected: [] });
    expect(selected).toHaveLength(164);
  });

  it("caps one job at the hard limit, says so, and lists every URL left for another job", async () => {
    const { fetcher } = sitemapSite(619);
    const { selected, info } = await discoverSite("https://example.com/", { maxPages: "all", hardLimit: 500, fetcher, limits: NO_DELAY });
    expect(info).toMatchObject({ discovered: 620, selected: 500, hardLimit: 500, overHardLimit: true, limited: true });
    expect(selected).toHaveLength(500);
    expect(selected[0]).toBe("https://example.com/");
    // never silently excluded: every remaining URL is listed, and none is in both lists
    expect(info.notSelected).toHaveLength(120);
    expect(new Set([...selected, ...info.notSelected]).size).toBe(620);
    expect(info.warnings.join(" ")).toMatch(/620 URLs were discovered, more than the safety limit of 500 URLs per job.*other 120 .*need another job/);
    // a chosen page count below the limit is not "over the hard limit"
    const fifty = await discoverSite("https://example.com/", { maxPages: 50, hardLimit: 500, fetcher, limits: NO_DELAY });
    expect(fifty.info).toMatchObject({ selected: 50, overHardLimit: false, limited: true });
    expect(fifty.info.notSelected).toHaveLength(570);
  });
});

describe("URL discovery edge cases", () => {
  it("robots.txt server error means nothing is crawled; only the starting page is tested", async () => {
    const { fetcher, calls } = fake({ "/robots.txt": (u) => resp(u, 503), "/": (u) => resp(u, 200, `<a href="/a">a</a>`) });
    const { selected, info } = await discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY });
    expect(selected).toEqual(["https://example.com/"]);
    expect(info.warnings.join(" ")).toMatch(/RFC 9309/);
    expect(info.warnings.join(" ")).toMatch(/only the starting page/);
    expect(calls.map((c) => new URL(c.url).pathname)).not.toContain("/sitemap.xml");
  });

  it("missing robots.txt allows everything and falls back to /sitemap.xml", async () => {
    const { fetcher, calls } = fake({ "/": (u) => resp(u, 200, `<a href="/a">a</a>`), "/a": (u) => resp(u, 200, "a") });
    const { selected, info } = await discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY });
    expect(selected).toEqual(["https://example.com/", "https://example.com/a"]);
    expect(info.robots).toMatch(/No robots\.txt \(HTTP 404\)/);
    expect(calls.map((c) => new URL(c.url).pathname)).toContain("/sitemap.xml");
  });

  it("does not follow a robots.txt redirect to another host", async () => {
    const { fetcher, calls } = fake({ "/robots.txt": (u) => resp(u, 301, "", { location: "https://cdn.other.example/robots.txt" }), "/": (u) => resp(u, 200, `<a href="/a">a</a>`) });
    const { selected, info } = await discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY });
    expect(calls.some((c) => c.url.includes("other.example"))).toBe(false);
    expect(info.robots).toMatch(/redirects to another host/);
    expect(selected).toEqual(["https://example.com/", "https://example.com/a"]);
  });

  it("fails with a useful error when the website cannot be reached at all", async () => {
    const { fetcher } = fake({ "/robots.txt": () => new Error("Connection refused by the server"), "/": () => new Error("Connection refused by the server") });
    await expect(discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY })).rejects.toThrow(DiscoveryError);
    await expect(discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY })).rejects.toThrow(/could not be reached.*Connection refused.*No pages were tested/);
  });

  it("keeps a starting page that returns an HTTP error (its audit records the failure)", async () => {
    const { fetcher } = fake({ "/": (u) => resp(u, 500, "err") });
    const { selected } = await discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY });
    expect(selected).toEqual(["https://example.com/"]);
  });

  it("does not follow a starting URL that redirects to another host", async () => {
    const { fetcher, calls } = fake({ "/": (u) => resp(u, 301, "", { location: "https://other.example/" }) });
    const { selected, info } = await discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY });
    expect(selected).toEqual(["https://example.com/"]);
    expect(info.warnings.join(" ")).toMatch(/redirects outside the website/);
    expect(calls.some((c) => c.url.includes("other.example"))).toBe(false); // never requested
  });

  it("treats the start URL's in-site redirect target as the same page", async () => {
    const { fetcher } = fake({ "/": (u) => resp(u, 301, "", { location: "/home/" }), "/home/": (u) => resp(u, 200, `<a href="/home/">h</a><a href="/b">b</a><a href="/">root</a>`) });
    const { selected } = await discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY });
    expect(selected).toEqual(["https://example.com/", "https://example.com/b"]);
  });

  it("ignores malformed sitemaps and malformed links without failing", async () => {
    const { fetcher, calls } = fake({
      "/robots.txt": (u) => resp(u, 200, `Sitemap: https://example.com/bad.xml`, { "content-type": "text/plain" }),
      "/bad.xml": (u) => resp(u, 200, "<html>this is not a sitemap", { "content-type": "text/html" }),
      "/": (u) => resp(u, 200, `<a href="http://[bad">x</a><a href="  ">y</a><a href="/ok">ok</a>`),
    });
    const { selected, info } = await discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY });
    expect(selected).toEqual(["https://example.com/", "https://example.com/ok"]);
    expect(info.sitemaps[0].note).toMatch(/not a valid XML sitemap/);
    expect(calls.length).toBeLessThan(10);
  });

  it("honours robots.txt Crawl-delay between discovery requests (capped)", async () => {
    const { fetcher, calls } = fake({
      "/robots.txt": (u) => resp(u, 200, "User-agent: *\nCrawl-delay: 0.15\n", { "content-type": "text/plain" }),
      "/": (u) => resp(u, 200, `<a href="/a">a</a>`), "/a": (u) => resp(u, 200, "a"),
    });
    const { info } = await discoverSite("https://example.com/", { maxPages: 25, fetcher, limits: NO_DELAY });
    expect(info.crawlDelaySec).toBe(0.15);
    for (let i = 1; i < calls.length; i++) expect(calls[i].at - calls[i - 1].at).toBeGreaterThanOrEqual(140);
    const capped = fake({ "/robots.txt": (u) => resp(u, 200, "User-agent: *\nCrawl-delay: 999\n", { "content-type": "text/plain" }) });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await expect(discoverSite("https://example.com/", { maxPages: 25, fetcher: capped.fetcher, limits: { ...NO_DELAY, maxCrawlDelaySec: 30 }, signal: ac.signal })).rejects.toThrow(/cancelled/);
  });

  it("bounds the crawl: discovery fetches, candidates and sitemap URLs are limited", async () => {
    const many = Array.from({ length: 50 }, (_, i) => `<a href="/p${i}">p</a>`).join("");
    const { fetcher, calls } = fake({ "/": (u) => resp(u, 200, many), ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`/p${i}`, (u: string) => resp(u, 200, many)])) });
    const { info } = await discoverSite("https://example.com/", { maxPages: 5, fetcher, limits: { ...NO_DELAY, maxDiscoveryFetches: 5, maxCandidates: 20 } });
    expect(info.linkPagesFetched).toBe(5);
    expect(info.discovered).toBe(20);
    expect(info.selected).toBe(5);
    expect(info.excluded.find((e) => /Discovery limit/.test(e.reason))!.count).toBeGreaterThan(0);
    expect(calls.length).toBeLessThanOrEqual(1 + 1 + 5);
  });
});
