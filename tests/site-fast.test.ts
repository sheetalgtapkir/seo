/**
 * Fast Website Scan engine against the local fixture website (real HTTP through the SSRF-guarded client).
 * Chromium and Lighthouse are replaced by tripwires: if Fast Scan ever touched them, these tests would fail.
 * Private-network protection is disabled ONLY inside this test process so 127.0.0.1 can be used.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AuditReport } from "@/lib/audit/types";

process.env.ALLOW_PRIVATE_NETWORK_FOR_TESTING = "true";
process.env.MAX_CONCURRENT_AUDITS = "1";

const tripwire = vi.hoisted(() => ({ browser: 0 }));
vi.mock("@/lib/audit/browser", async (orig) => ({
  ...(await orig<typeof import("@/lib/audit/browser")>()),
  launchBrowser: vi.fn(async () => { tripwire.browser++; throw new Error("Chromium must not be launched by a Fast Website Scan"); }),
}));

const PORT = 4627;
const BASE = `http://127.0.0.1:${PORT}`;
const hits: { method: string; path: string }[] = [];
let server: Server;
let fast: typeof import("@/lib/audit/fast");
let engine: typeof import("@/lib/audit/engine");
let agg: typeof import("@/lib/site/aggregate");
let slots: typeof import("@/lib/jobs");
let config: typeof import("@/lib/config")["config"];

beforeAll(async () => {
  const { start } = await import("./fixtures/server.mjs");
  server = await start(PORT, (method: string, path: string) => hits.push({ method, path }));
  fast = await import("@/lib/audit/fast");
  engine = await import("@/lib/audit/engine");
  agg = await import("@/lib/site/aggregate");
  slots = await import("@/lib/jobs");
  config = (await import("@/lib/config")).config;
}, 60000);
afterAll(() => server?.close());
beforeEach(() => { hits.length = 0; });

const ctx = (extra = {}) => fast.fastScanContext(`${BASE}/`, extra);
const check = (r: AuditReport, cat: string, name: string) => r.categories.find((c) => c.id === cat)!.checks.find((c) => c.name === name)!;
const requests = (method: string, path: string) => hits.filter((h) => h.method === method && h.path === path).length;

describe("Fast Website Scan: HTTP + HTML parsing, no browser", () => {
  it("scans a page from a single HTTP response without launching Chromium or Lighthouse", async () => {
    const c = ctx();
    const r = await fast.runFastAudit(`${BASE}/bad.html`, { ctx: c });

    expect(tripwire).toEqual({ browser: 0 });
    expect(c.stats).toMatchObject({ pageFetches: 1, browserLaunches: 0 });
    // the page itself is requested exactly once; every category is evaluated from that one response
    expect(requests("GET", "/bad.html")).toBe(1);
    expect(hits.filter((h) => h.path === "/bad.html")).toHaveLength(1);
    // images, fonts and other assets are never downloaded: alt attributes come from the HTML
    expect(hits.filter((h) => /^\/img\/|\.png$|\.jpe?g$/.test(h.path))).toEqual([]);

    expect(r.testLevel).toBe("fast");
    expect(r.status).toBe("COMPLETED");
    expect(r.access.httpStatus).toBe(200);
    expect(r.categories.map((x) => x.id)).toEqual(["seo", "h1", "performance", "uiux", "mobile", "spelling", "images", "php"]);
    // no Technical Checks category: link destinations are not requested (only the page itself is)
    // the only other request: the homepage headers for PHP version detection, made once per website (cached for later pages)
    expect(hits.filter((h) => h.path !== "/bad.html" && h.path !== "/")).toEqual([]);
    expect(requests("GET", "/")).toBeLessThanOrEqual(1);
    expect(r.screenshots).toEqual([]);
    expect(r.perf).toEqual([]);
  });

  it("reports real findings with evidence from the HTML source", async () => {
    const r = await fast.runFastAudit(`${BASE}/bad.html`, { ctx: ctx() });
    expect(check(r, "images", "Images with missing alt attribute")).toMatchObject({ status: "FAIL", basis: "source", evidence: expect.stringContaining("/img/team.jpg") });
    // only the requested checks: H1 (bad.html has two H1 tags) and image alt present/missing (no alt quality or heading hierarchy)
    expect(r.categories.find((c) => c.id === "h1")!.checks.map((k) => [k.name, k.status, k.finding])).toEqual([["H1 exists", "FAIL", "2 H1 tags found on the page."]]);
    expect(r.categories.find((c) => c.id === "images")!.checks.map((k) => k.name)).toEqual(["Images with missing alt attribute"]);
    expect(check(r, "seo", "Canonical points to this URL")).toMatchObject({ status: "WARNING", evidence: expect.stringContaining("/other-page/") });
    expect(check(r, "seo", "Meta description exists").status).toBe("FAIL");
    expect(check(r, "seo", "Indexability").status).toBe("PASS");
    expect(check(r, "seo", "Heading hierarchy")).toBeUndefined();
    expect(check(r, "spelling", "Spelling in body text (paragraphs and other visible text)")).toMatchObject({ status: "FAIL", evidence: expect.stringContaining("experiance") });
    // PHP use / version not public: informational, never a WARNING or FAIL
    expect(check(r, "php", "PHP version detection").status).toBe("NOT TESTED");
    expect(r.counts.warning + r.counts.fail).toBe(r.categories.flatMap((x) => x.checks).filter((k) => k.status === "FAIL" || k.status === "WARNING").length);
    // evidence is labelled honestly: nothing in a Fast Scan claims to be browser-observed
    expect(r.categories.flatMap((x) => x.checks).filter((k) => k.basis === "browser")).toEqual([]);
  });

  it("detects the PHP version from the same response's headers", async () => {
    const r = await fast.runFastAudit(`${BASE}/php-version`, { ctx: ctx() });
    expect(requests("GET", "/php-version")).toBe(1);
    expect(r.php).toMatchObject({ used: "Yes", version: "8.2.15" });
    expect(check(r, "php", "PHP version detection").status).toBe("PASS");
  });

  it("detects a PHP version stated only by a redirect response on the way to the page", async () => {
    const r = await fast.runFastAudit(`${BASE}/php-redirect`, { ctx: ctx() });
    expect(r.php).toMatchObject({ used: "Yes", version: "8.1.27" });
    expect(r.php!.evidence[0].source).toContain("redirect 301");
    expect(check(r, "php", "PHP version detection").status).toBe("PASS");
    expect(r.access.redirects).toEqual([{ url: `${BASE}/php-redirect`, status: 301, location: `${BASE}/php-redirect-target` }]); // the report stores no hop headers
  });

  it("Single Page Testing's HTTP client keeps the redirect headers for PHP detection", async () => {
    const { safeFetch } = await import("@/lib/security/safeFetch");
    const res = await safeFetch(`${BASE}/php-redirect`);
    expect(res.finalUrl).toBe(`${BASE}/php-redirect-target`);
    expect(res.redirectHeaders).toEqual([expect.objectContaining({ url: `${BASE}/php-redirect`, status: 301, headers: expect.objectContaining({ "x-powered-by": "PHP/8.1.27" }) })]);
    const { phpCategory } = await import("@/lib/audit/categories/php");
    const { php } = await phpCategory({ submittedUrl: `${BASE}/php-redirect`, fetch: res, html: res.body.toString("utf8"), net: [] } as never, { probe: false });
    expect(php).toMatchObject({ used: "Yes", version: "8.1.27" });
  });

  it("marks browser-dependent checks NOT TESTED with the reason, never PASS", async () => {
    const r = await fast.runFastAudit(`${BASE}/good.html`, { ctx: ctx() });
    const cat = (id: string) => r.categories.find((c) => c.id === id)!;
    for (const id of ["uiux", "mobile"]) {
      expect(cat(id).status).toBe("NOT TESTED");
      expect(cat(id).checks.every((k) => k.status === "NOT TESTED" && /needs the page rendered in a browser.*Deep Testing/.test(k.finding))).toBe(true);
    }
    // page speed: the three load times need a browser, so they are NOT TESTED (never invented, never PASS)
    const perf = cat("performance");
    expect(perf.status).toBe("NOT TESTED");
    expect(perf.checks.map((k) => [k.name, k.status, k.finding])).toEqual(["Mobile Speed", "Tablet Speed", "Desktop Speed"].map((n) => [n, "NOT TESTED", fast.FAST_NOT_TESTED]));
    expect(r.score.overall).toBeNull(); // no overall score without a measured load time

    // the website report shows these categories as NOT TESTED, not as passed
    const page = { no: 1, url: `${BASE}/good.html`, outcome: "completed" as const, issues: 0, warnings: 0, failedChecks: 0, categories: {} };
    agg.summarisePage(page, r);
    const rep = agg.buildSiteReport({ url: `${BASE}/`, startedAt: new Date().toISOString(), phase: "completed", pages: [page], reports: new Map([[1, r]]) });
    for (const id of ["uiux", "mobile", "performance"]) expect(rep.categories.find((c) => c.id === id), id).toMatchObject({ status: "NOT TESTED", pagesPassed: 0, pagesTested: 0 });
    expect(rep.categories.find((c) => c.id === "performance")!.note).toBe("Page speed is measured only in Deep Testing.");
    expect(rep.categories.find((c) => c.id === "seo")!.status).toBeUndefined();
    expect(rep.testLevel).toBe("fast");
    expect(rep.testLevelNote).toMatch(/Deep Testing is a different/);
  });

  it("never turns the server response time into a page speed result", async () => {
    const slow = ctx({
      fetcher: async (url: string) => ({ url, finalUrl: url, status: 200, headers: { "content-type": "text/html" }, redirects: [], body: Buffer.from("<html lang=en><title>t</title><h1>x</h1></html>"), truncated: false, ttfbMs: 4000, totalMs: 4100 }),
    });
    const r = await fast.runFastAudit("https://example.com/", { ctx: slow });
    const perf = r.categories.find((c) => c.id === "performance")!;
    expect(perf.status).toBe("NOT TESTED");
    expect(perf.checks.every((k) => k.status === "NOT TESTED")).toBe(true);
  });

  it("records HTTP errors and non-HTML responses honestly, without downloading the body", async () => {
    const nf = await fast.runFastAudit(`${BASE}/missing-page/`, { ctx: ctx() });
    expect(nf.access.httpStatus).toBe(404);
    const img = await fast.runFastAudit(`${BASE}/img/logo.png`, { ctx: ctx() });
    expect(img.status).toBe("PARTIAL");
    expect(img.statusNote).toMatch(/not an HTML page/);
    expect(img.limitations.tested[0]).toMatch(/0 bytes of HTML/);
    const down = await fast.runFastAudit("http://127.0.0.1:1/", { ctx: fast.fastScanContext("http://127.0.0.1:1/") });
    expect(down.status).toBe("FAILED");
    expect(down.categories.find((c) => c.id === "seo")!.status).toBe("NOT TESTED");
  });

  it("stops when cancelled", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(fast.runFastAudit(`${BASE}/bad.html`, { ctx: ctx(), signal: ac.signal })).rejects.toBeInstanceOf(engine.AuditAbortedError);
    expect(hits).toEqual([]);
  });

  it("uses its own slot pool: never waits behind a browser audit, and is bounded server-wide (SITE_FAST_MAX_CONCURRENT)", async () => {
    // a Chromium audit holds the only browser slot (MAX_CONCURRENT_AUDITS=1) — the situation that made pages time out before
    const releaseBrowser = await slots.acquireAuditSlot();
    let maxFast = 0;
    const run = () => slots.runFastPageAudit(`${BASE}/good.html`, { ctx: ctx(), onStart: () => { maxFast = Math.max(maxFast, slots.runningFastPages()); } });
    const t0 = Date.now();
    const reports = await Promise.race([
      Promise.all([run(), run(), run()]),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("Fast Scan waited for the browser audit slot")), 20000)),
    ]);
    expect(reports.map((r) => r.status)).toEqual(["COMPLETED", "COMPLETED", "COMPLETED"]);
    expect(Date.now() - t0).toBeLessThan(20000);
    expect(maxFast).toBeGreaterThan(1); // pages ran side by side
    expect(maxFast).toBeLessThanOrEqual(config.site.fastMaxConcurrentGlobal);
    expect(slots.runningAudits()).toBe(1); // the browser slot was never taken by a Fast Scan page
    releaseBrowser();
    expect(slots.runningAudits()).toBe(0);
    expect(slots.runningFastPages()).toBe(0);
    expect(tripwire).toEqual({ browser: 0 });
  });

  it("(sanity) the Chromium tripwire is armed: the full single-page audit does hit it", async () => {
    const dir = (await import("node:fs")).mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "qa-trip-"));
    await engine.runAudit(`${BASE}/good.html`, dir, () => {}).catch(() => null);
    expect(tripwire.browser).toBeGreaterThan(0);
    tripwire.browser = 0;
  });
});
