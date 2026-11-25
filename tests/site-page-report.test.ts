/**
 * Individual page reports and downloads: PASS / FAIL / WARNING / NOT TESTED / ERROR mapping, the 12 categories, issue
 * details (URL, evidence, fix, severity), failed pages never shown as passed or as "0 issues", and the per-page,
 * selected-page and all-page downloads (Word and JSON).
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { AuditReport, Category, CategoryId, Check } from "@/lib/audit/types";
import type { SiteDeps } from "@/lib/site/jobs";
import type { DiscoveryInfo, SitePage } from "@/lib/site/types";

process.env.SITE_MAX_ACTIVE_JOBS = "50";
process.env.SITE_MAX_JOBS_PER_CLIENT_PER_HOUR = "1000";

let common: typeof import("@/lib/audit/common");
let pr: typeof import("@/lib/site/pageReport");
let site: typeof import("@/lib/site/jobs");
let dl: typeof import("@/lib/site/downloads");
let zip: typeof import("@/lib/report/zip");
let agg: typeof import("@/lib/site/aggregate");
beforeAll(async () => {
  common = await import("@/lib/audit/common");
  pr = await import("@/lib/site/pageReport");
  site = await import("@/lib/site/jobs");
  dl = await import("@/lib/site/downloads");
  zip = await import("@/lib/report/zip");
  agg = await import("@/lib/site/aggregate");
});

const URL1 = "https://example.com/about";
function report(cats: Partial<Record<CategoryId, Check[]>>, extra: Partial<AuditReport> = {}): AuditReport {
  const categories: Category[] = (Object.entries(cats) as [CategoryId, Check[]][]).map(([id, cs]) => common.makeCategory(id, cs));
  return {
    submittedUrl: URL1, finalUrl: URL1, startedAt: new Date().toISOString(), timezone: "UTC", status: "COMPLETED", statusNote: "", access: { httpStatus: 200, redirects: [] },
    pageSummary: "", categories, h1List: [], headingOutline: [], perf: [], imageRows: [], spellingRows: [], screenshots: [], recommendations: [],
    limitations: { tested: [], notTested: [], tools: [], restrictions: [], unavailable: [] },
    counts: { total: 0, pass: 0, fail: 0, warning: 0, notTested: 0, na: 0, bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 } },
    score: { overall: null, message: "", method: [], categoryScores: [] }, ...extra,
  };
}
const row = (o: Partial<SitePage> = {}): SitePage => ({ no: 2, url: URL1, outcome: "completed", issues: 0, warnings: 0, failedChecks: 0, categories: {}, httpStatus: 200, title: "About Us", ...o });
const sec = (v: ReturnType<typeof pr.pageView>, key: string) => v.sections.find((c) => c.key === key)!;

describe("page report", () => {
  it("a tested page uses the simple report: 10 sections with short rows, evidence and solutions", () => {
    const r = report({
      seo: [common.pass("Page title exists", "ok", "source"), common.fail("Meta description exists", "High", "The page has no meta description.", "source", { evidence: 'No <meta name="description"> found.', recommendation: "Add a unique meta description." })],
      mobile: [common.notTested("Mobile, tablet and desktop viewport checks", "Not tested in Fast Website Scan: this check needs the page rendered in a browser (Chromium).")],
    });
    const v = pr.pageView(row({ issueRows: 1 }), r, "fast");
    expect(v.sections.map((c) => c.name)).toEqual(["SEO", "H1 Tag", "Image Alt Tags", "Spelling", "PHP Version", "Page Speed", "UI/UX", "Mobile View", "Tablet View", "Desktop View"]);
    expect(sec(v, "seo").rows.map((x) => [x.check, x.status, x.result])).toEqual([["Meta Title", "PASS", "No issue found."], ["Meta Description", "FAIL", "The page has no meta description."]]);
    expect(sec(v, "seo").rows[1]).toMatchObject({ affected: URL1, evidence: ['No <meta name="description"> found.'], solution: "Add a unique meta description." });
    for (const k of ["mobile", "tablet", "desktop"]) expect(sec(v, k)).toMatchObject({ status: "NOT TESTED", note: "Needs a browser test — run Deep Testing on this page." });
    // sections without any data are NOT TESTED, never PASS
    expect(sec(v, "spelling").status).toBe("NOT TESTED");
    expect(v.totals).toMatchObject({ issues: 1, fail: 1 });
    expect(v.status).toBe("Completed");
  });

  it("a failed page never shows PASS or 0 issues: sections are ERROR, and the HTTP error is the one reported issue", () => {
    const v = pr.pageView(row({ outcome: "failed", httpStatus: 404, reason: "The page returned HTTP 404.", issues: 0 }), report({ seo: [common.pass("Page title exists", "ok", "source")] }), "fast");
    expect(v.status).toBe("Failed");
    expect(v.sections.some((c) => c.status === "PASS")).toBe(false);
    expect(sec(v, "seo")).toMatchObject({ status: "FAIL", issues: 1, rows: [expect.objectContaining({ check: "Page returns an HTTP error", affected: URL1, severity: "High", evidence: [expect.stringMatching(/404/)] })] });
    expect(sec(v, "h1")).toMatchObject({ status: "ERROR", note: expect.stringMatching(/page test failed: The page returned HTTP 404/) });

    const timeout = pr.pageView(row({ outcome: "failed", httpStatus: undefined, reason: "Timed out" }), null, "fast");
    expect(timeout.sections.every((c) => c.status === "ERROR")).toBe(true);
    expect(timeout.statusNote).toBe("Timed out");
  });

  it("pages not tested, cancelled or still running are NOT TESTED in every section, with the reason", () => {
    for (const [outcome, status] of [["skipped", "Not tested"], ["cancelled", "Cancelled"], ["pending", "Pending"], ["testing", "Testing"]] as const) {
      const v = pr.pageView(row({ outcome, reason: outcome === "skipped" ? "Disallowed" : undefined }), null, "fast");
      expect(v.status).toBe(status);
      expect(v.sections.every((c) => c.status === "NOT TESTED" && c.issues === 0 && c.rows.every((x) => x.status === "NOT TESTED"))).toBe(true);
      expect(v.totals.passed).toBe(0);
    }
    expect(pr.pageLabel({ url: "https://example.com/" })).toBe("Homepage");
    expect(pr.pageLabel({ url: "https://example.com/about-us/" })).toBe("/about-us");
    expect(pr.pageFileStem({ no: 3, url: "https://example.com/About Us/" })).toBe("03_about-us");
  });
});

// ---------------------------------------------------------------- downloads
const PAGES = ["https://example.com/", "https://example.com/about", "https://example.com/contact", "https://example.com/products", "https://example.com/blog"];
const info = (sel: string[]): DiscoveryInfo => ({
  startUrl: sel[0], scope: "example.com", discovered: sel.length, selected: sel.length, maxPages: sel.length, limited: false, excluded: [], excludedTotal: 0,
  warnings: [], robots: "none", sitemaps: [], linkPagesFetched: 1, crawlDepth: 3, selectionRule: "rule", queue: sel, notSelected: [], finishedAt: new Date().toISOString(),
});
function deps(behave: (url: string, signal: AbortSignal) => Promise<AuditReport> | AuditReport): SiteDeps {
  return {
    discover: async () => ({ selected: PAGES, info: info(PAGES) }), audit: async () => { throw new Error("unused"); },
    fastAudit: async (url, o) => { o.onStart(); return behave(url, o.signal); },
    sleep: async () => {}, delayMs: 0, fastDelayMs: 0, pageTimeoutMs: 5000, fastPageTimeoutMs: 5000, jobTimeoutMs: 60000, batchSize: 25, store: null,
    concurrency: 3, retries: 0, retryDelayMs: 0, slotWaitMs: 60000,
  };
}
const pageReport = (url: string) => {
  const r = report({ seo: [common.pass("Title exists", "ok", "source"), ...(url.endsWith("/about") ? [common.fail("Meta description exists", "High", "Missing meta description.", "source", { evidence: 'No <meta name="description"> tag found in the page HTML.', recommendation: "Add one." })] : [])] });
  return { ...r, submittedUrl: url, finalUrl: url };
};
const docText = (buf: Buffer) => zip.readZip(buf).find((e) => e.name === "word/document.xml")!.data.toString("utf8");

describe("page report downloads", () => {
  let n = 0;
  const startJob = (b: Parameters<typeof deps>[0]) => { const r = site.createSiteJob(PAGES[0], "all", { sid: `dl-${++n}` }, deps(b)); if (!r.ok) throw new Error(r.error); return r.job; };

  it("downloads one page's Word and JSON report only, with URL, date, status, every category, issues, evidence and fixes", async () => {
    const job = startJob((u) => (u.endsWith("/contact") ? Promise.reject(new Error("connection refused")) : pageReport(u)));
    await job.done;
    const w = await dl.buildDownload(job, { pages: "2", format: "docx" });
    if (!w.ok) throw new Error(w.error);
    expect(w.contentType).toMatch(/wordprocessingml/);
    expect(w.filename).toMatch(/^Page_Report_02_about_\d{4}-\d{2}-\d{2}\.docx$/);
    const xml = docText(w.body);
    // the short client report: summary, the confirmed issue in plain words, where, how to fix and the technical evidence
    expect(xml).toContain("https://example.com/about");
    for (const t of ["Page Test Report", "Testing date", "Confirmed issues", "Issues to fix, in order of priority", "Page description is missing", "How to fix", "tag found in the page HTML"]) expect(xml, t).toContain(t);
    for (const gone of ["PASS", "No issue found.", "Issue / Result"]) expect(xml, gone).not.toContain(gone);
    expect(xml).not.toContain("https://example.com/products"); // only this page

    const j = await dl.buildDownload(job, { pages: "2", format: "json" });
    if (!j.ok) throw new Error(j.error);
    const body = JSON.parse(j.body.toString("utf8"));
    expect(body.page).toMatchObject({ url: PAGES[1], status: "Completed", totals: { fail: 1, issues: 1 } });
    expect(body.page.sections).toHaveLength(10);
    expect(body.fullAuditReport.categories.length).toBeGreaterThan(0); // all evidence kept in the data
    expect(body.fullAuditReport.submittedUrl).toBe(PAGES[1]);

    // a failed page has its own report explaining the failure (never "passed")
    const f = await dl.buildDownload(job, { pages: "3", format: "json" });
    if (!f.ok) throw new Error(f.error);
    const fb = JSON.parse(f.body.toString("utf8"));
    expect(fb.page).toMatchObject({ status: "Failed", statusNote: expect.stringMatching(/connection refused/) });
    expect(fb.page.sections.every((c: { status: string }) => c.status === "ERROR")).toBe(true);
  });

  it("downloads selected pages together as a ZIP with one report per page", async () => {
    const job = startJob((u) => pageReport(u));
    await job.done;
    const z = await dl.buildDownload(job, { pages: "1,4,4", format: "docx" });
    if (!z.ok) throw new Error(z.error);
    expect(z.contentType).toBe("application/zip");
    expect(z.filename).toMatch(/^Website_QA_Selected_Page_Reports_example\.com_/);
    const names = zip.readZip(z.body).map((e) => e.name);
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^Page_Report_01_home_.*\.docx$/);
    expect(names[1]).toMatch(/^Page_Report_04_products_.*\.docx$/);
    for (const e of zip.readZip(z.body)) expect(e.data.subarray(0, 2).toString()).toBe("PK");
    const js = await dl.buildDownload(job, { pages: "2,5", format: "json" });
    if (!js.ok) throw new Error(js.error);
    expect(zip.readZip(js.body).map((e) => JSON.parse(e.data.toString()).page.url)).toEqual([PAGES[1], PAGES[4]]);
  });

  it("downloads all page reports plus the website summary", async () => {
    const job = startJob((u) => pageReport(u));
    await job.done;
    const z = await dl.buildDownload(job, { pages: "all", format: "docx" });
    if (!z.ok) throw new Error(z.error);
    const names = zip.readZip(z.body).map((e) => e.name);
    expect(names[0]).toMatch(/^Website_QA_Full_Report_.*\.docx$/);
    expect(names.slice(1).map((x) => x.slice(0, 15))).toEqual(["Page_Report_01_", "Page_Report_02_", "Page_Report_03_", "Page_Report_04_", "Page_Report_05_"]);
    const j = await dl.buildDownload(job, { pages: "all", format: "json" });
    if (!j.ok) throw new Error(j.error);
    const entries = zip.readZip(j.body);
    expect(entries.map((e) => e.name)[0]).toBe("Website_Summary.json");
    expect(JSON.parse(entries[0].data.toString()).counts).toMatchObject({ discovered: 5, completed: 5, pagesWithIssues: 1, pagesNoIssues: 4 });
  });

  it("finished pages can be downloaded while other pages are still being tested; unfinished pages cannot", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const job = startJob(async (u) => { if (u.endsWith("/blog")) await gate; return pageReport(u); });
    while (job.pages.filter((p) => p.outcome === "completed").length < 4) await new Promise((r) => setTimeout(r, 5));
    expect(job.pages[4].outcome).toBe("testing");
    expect((await dl.buildDownload(job, { pages: "1", format: "docx" })).ok).toBe(true);
    expect(await dl.buildDownload(job, { pages: "5", format: "docx" })).toMatchObject({ ok: false, status: 409 });
    const all = await dl.buildDownload(job, { pages: "all", format: "json" });
    if (!all.ok) throw new Error(all.error);
    expect(zip.readZip(all.body)).toHaveLength(1 + 4); // summary + the 4 finished pages
    // the live summary is honest about the running job
    expect(site.siteReport(job)).toMatchObject({ overallStatus: "IN PROGRESS", counts: { remaining: 1 } });
    release();
    await job.done;
  });

  it("validates the request", async () => {
    const job = startJob((u) => pageReport(u));
    await job.done;
    expect(await dl.buildDownload(job, { pages: "1", format: "pdf" })).toMatchObject({ ok: false, status: 400 });
    expect(await dl.buildDownload(job, { pages: "1;rm", format: "docx" })).toMatchObject({ ok: false, status: 400 });
    expect(await dl.buildDownload(job, { pages: "77", format: "docx" })).toMatchObject({ ok: false, status: 404 });
    expect(await dl.buildDownload(job, { pages: "1", format: "docx", level: "deep" })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("zip writer", () => {
  it("round-trips files with UTF-8 names and de-duplicates names", () => {
    const buf = zip.buildZip([{ name: "a.txt", data: "hello" }, { name: "a.txt", data: "second" }, { name: "ü/b.json", data: Buffer.from("{}") }]);
    expect(zip.readZip(buf).map((e) => [e.name, e.data.toString()])).toEqual([["a.txt", "hello"], ["a_2.txt", "second"], ["ü/b.json", "{}"]]);
    expect(zip.crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });
});

describe("website summary counts", () => {
  it("keeps tested-with-issues, tested-without-issues, failed and not-tested pages apart, and never counts NOT TESTED checks as passed", () => {
    const pages: SitePage[] = [
      row({ no: 1, url: "https://example.com/1" }), row({ no: 2, url: "https://example.com/2" }), row({ no: 3, url: "https://example.com/3", outcome: "failed", httpStatus: 500 }),
      row({ no: 4, url: "https://example.com/4", outcome: "skipped" }), row({ no: 5, url: "https://example.com/5", outcome: "cancelled" }),
    ];
    const reports = new Map<number, AuditReport>([
      [1, report({ seo: [common.pass("A", "ok", "source"), common.notTested("B", "n/a")] })],
      [2, report({ seo: [common.fail("C", "High", "bad", "source"), common.warn("D", "Low", "meh", "source")] })],
      [3, report({ seo: [common.fail("E", "High", "error page has no title", "source")] })],
    ]);
    for (const p of pages) if (reports.has(p.no)) agg.summarisePage(p, reports.get(p.no)!);
    const r = agg.buildSiteReport({ url: "https://example.com/1", startedAt: new Date().toISOString(), phase: "completed_with_warnings", discovery: info(pages.map((p) => p.url)), pages, reports });
    expect(r.counts).toMatchObject({ discovered: 5, completed: 2, pagesWithIssues: 1, pagesNoIssues: 1, failed: 1, notTested: 2, skipped: 1, cancelled: 1 });
    // the failed page's error body contributes no findings; NOT TESTED is not a pass
    expect(r.totals).toMatchObject({ failedChecks: 1, warnings: 1, passedChecks: 1, notTestedChecks: 1 });
    expect(r.findings.every((f) => f.pageNo !== 3)).toBe(true);
  });
});
