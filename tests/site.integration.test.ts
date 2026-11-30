/**
 * Full Website Testing end-to-end with the real audit engine (Chromium) against the local fixture site.
 * Private-network protection is disabled ONLY inside this test process so localhost can be used.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import type { Server } from "node:http";

process.env.ALLOW_PRIVATE_NETWORK_FOR_TESTING = "true";
process.env.SITE_AUDIT_DELAY_MS = "200";
process.env.SITE_DISCOVERY_DELAY_MS = "0";
process.env.SITE_FAST_DELAY_MS = "100";

const BASE = "http://127.0.0.1:4613";
let server: Server;
let site: typeof import("@/lib/site/jobs");
let jobs: typeof import("@/lib/jobs");
let docx: typeof import("@/lib/report/docx");
let jsonRoute: typeof import("@/app/api/site/[id]/json/route");
let docxRoute: typeof import("@/app/api/site/[id]/docx/route");
let downloads: typeof import("@/lib/site/downloads");
let pageReport: typeof import("@/lib/site/pageReport");
let simple: typeof import("@/lib/report/simple");

beforeAll(async () => {
  const { start } = await import("./fixtures/server.mjs");
  server = await start(4613);
  site = await import("@/lib/site/jobs");
  jobs = await import("@/lib/jobs");
  docx = await import("@/lib/report/docx");
  jsonRoute = await import("@/app/api/site/[id]/json/route");
  docxRoute = await import("@/app/api/site/[id]/docx/route");
  downloads = await import("@/lib/site/downloads");
  pageReport = await import("@/lib/site/pageReport");
  simple = await import("@/lib/report/simple");
}, 60000);
afterAll(() => server?.close());

/** Read word/document.xml from a DOCX in memory (cross-platform; no external `unzip`). */
const xmlOf = async (buf: Buffer | Uint8Array) => {
  const entry = (await JSZip.loadAsync(buf)).file("word/document.xml");
  if (!entry) throw new Error("word/document.xml missing from DOCX");
  return entry.async("string");
};

/** The simple report shows every engine FAIL / WARNING (in some row) and never shows PASS where the engine did not test. */
function expectFaithful(r: import("@/lib/audit/types").AuditReport) {
  const sections = simple.simpleReport(r);
  const shown = new Set(sections.flatMap((s) => s.rows.filter((x) => x.status === "FAIL" || x.status === "WARNING").flatMap((x) => x.sources)));
  for (const c of r.categories) {
    for (const k of c.checks) if (k.status === "FAIL" || k.status === "WARNING") expect(shown, `${c.id}: ${k.name}`).toContain(k.name);
    if (c.status === "NOT TESTED" && c.id !== "mobile") expect(sections.find((s) => s.key === c.id)!.status, c.id).not.toBe("PASS");
  }
  for (const s of sections) for (const row of s.rows) if (row.status === "FAIL" || row.status === "WARNING") { expect(row.evidence?.length).toBeGreaterThan(0); expect(row.solution).toBeTruthy(); }
}

describe("Full Website Testing (real engine)", () => {
  it("Fast Scan of every discovered URL, then Deep Testing on selected pages, with Word and JSON exports", async () => {
    const client = { sid: "integration-session" };
    const r = site.createSiteJob(`${BASE}/bad.html`, "all", client);
    if (!r.ok) throw new Error(r.error);
    const job = r.job;
    await job.done;

    // discovery: internal links only; external link excluded; robots.txt / sitemap absent -> warnings, not failure
    expect(job.mode).toBe("fast");
    expect(job.discovery!.queue).toEqual([`${BASE}/bad.html`, `${BASE}/good.html`, `${BASE}/missing-page/`]);
    expect(job.discovery!.excluded.map((e) => e.reason)).toContain("Outside the website (other domain or subdomain)");
    expect(job.discovery!.robots).toMatch(/No robots.txt/);

    // Fast Scan: every page tested (SITE_CONCURRENCY at a time), no browser audit jobs, the 404 page is a failure (never a success)
    expect(job.pages.every((p) => p.startedAt && p.finishedAt)).toBe(true);
    expect(job.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "failed"]);
    expect(job.pages[2]).toMatchObject({ httpStatus: 404, reason: expect.stringMatching(/HTTP 404/) });
    expect(job.pages.every((p) => !p.auditId && typeof p.durationMs === "number")).toBe(true);
    expect(job.phase).toBe("completed_with_warnings");
    expect(jobs.runningAudits()).toBe(0);
    for (const p of job.pages) {
      const rep = job.reports.get(p.no)!;
      expect(rep.testLevel).toBe("fast");
      expect(rep.categories.map((c) => c.id)).toEqual(["seo", "h1", "performance", "uiux", "mobile", "spelling", "images", "php"]);
    }

    const fastRep = site.siteReport(job);
    expect(fastRep.counts).toMatchObject({ discovered: 3, selected: 3, completed: 2, failed: 1, skipped: 0, remaining: 0 });
    expect(fastRep.overallStatus).toBe("COMPLETED WITH WARNINGS");
    expect(fastRep.findings.some((f) => f.page === `${BASE}/bad.html` && f.check === "Images with missing alt attribute" && f.status === "FAIL" && f.evidence)).toBe(true);
    // the 404 page is reported as a failed page (with the HTTP error as its issue), not as a page whose error body has SEO issues
    expect(fastRep.findings.some((f) => f.page === `${BASE}/missing-page/`)).toBe(false);
    const missing = pageReport.pageView(job.pages[2], job.reports.get(3), "fast");
    expect(missing.status).toBe("Failed");
    expect(missing.sections.find((c) => c.key === "seo")!.rows[0]).toMatchObject({ check: "Page returns an HTTP error", affected: `${BASE}/missing-page/` });
    expect(missing.sections.some((c) => c.status === "PASS")).toBe(false);
    // the simple report of real engine results hides no problem and upgrades nothing
    for (const p of job.pages.filter((x) => x.outcome === "completed")) expectFaithful(job.reports.get(p.no)!);
    for (const id of ["uiux", "mobile", "performance"]) expect(fastRep.categories.find((c) => c.id === id)!.status).toBe("NOT TESTED");
    expect(fastRep.totals.issues).toBe(job.pages.filter((p) => p.outcome !== "failed").reduce((a, p) => a + p.issues, 0));

    // individual page report download (real Word file of one page only)
    const one = await downloads.buildDownload(job, { pages: "1", format: "docx" });
    if (!one.ok) throw new Error(one.error);
    const oneXml = await xmlOf(one.body);
    for (const h of [`${BASE}/bad.html`, "Page Test Report", "quick scan", "Confirmed issues", "How to fix", "Not tested on this page"]) expect(oneXml, h).toContain(h);
    expect(oneXml).not.toContain("PASS");
    expect(oneXml).not.toContain(`${BASE}/good.html</w:t>`);

    // Deep Testing on two selected pages with the existing full audit (Chromium)
    const d = site.startDeepTesting(job.id, [`${BASE}/good.html`, `${BASE}/bad.html`], client);
    if (!d.ok) throw new Error(d.error);
    await job.deep!.done;
    const deep = job.deep!;
    expect(deep.pages.map((p) => p.url)).toEqual([`${BASE}/good.html`, `${BASE}/bad.html`]);
    expect(Date.parse(deep.pages[1].startedAt!)).toBeGreaterThanOrEqual(Date.parse(deep.pages[0].finishedAt!));
    expect(deep.pages.map((p) => p.outcome)).toEqual(["completed", "completed"]);
    for (const p of deep.pages) {
      const a = jobs.getJob(p.auditId!)!;
      expect(a.state).toBe("done");
      expect(a.siteJobId).toBe(job.id);
      expect(a.report!.categories.map((c) => c.id)).toEqual(["seo", "h1", "performance", "uiux", "mobile", "spelling", "images", "php"]);
      expect(a.report!.categories.find((c) => c.id === "mobile")!.status).not.toBe("NOT TESTED"); // rendered in Chromium
    }
    expect(jobs.runningAudits()).toBe(0);
    for (const p of deep.pages) expectFaithful(jobs.getJob(p.auditId!)!.report!); // full browser audits too

    // measured speed: same fixture pages, Fast Scan vs the full browser audit
    const avg = (ps: { durationMs?: number }[]) => ps.reduce((x, p) => x + (p.durationMs || 0), 0) / ps.length;
    const fastAvg = avg(job.pages.slice(0, 2)), deepAvg = avg(deep.pages);
    console.log(`[timing] Fast Scan avg ${fastAvg.toFixed(0)} ms/page (${job.pages.slice(0, 2).map((p) => p.durationMs).join(", ")}); Deep Testing avg ${deepAvg.toFixed(0)} ms/page (${deep.pages.map((p) => p.durationMs).join(", ")}); Lighthouse off`);
    expect(fastAvg).toBeLessThan(deepAvg);

    // JSON export
    const res = await jsonRoute.GET(new Request("http://x/"), { params: Promise.resolve({ id: job.id }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.testLevel).toBe("fast");
    expect(body.pages).toHaveLength(3);
    expect(body.pageReports.map((p: { url: string }) => p.url)).toEqual(job.discovery!.queue);
    expect(body.pageReports[0].report.categories).toHaveLength(8);
    expect(body.deepPageReports).toHaveLength(2);
    expect(body.deepPageReports[0]).toMatchObject({ testLevel: "full", url: `${BASE}/good.html` });
    expect(body.deep.testLevel).toBe("full");
    expect(body.counts.failed).toBe(1);

    // Word export (the real route)
    const docRes = await docxRoute.GET(new Request("http://x/"), { params: Promise.resolve({ id: job.id }) });
    expect(docRes.status).toBe(200);
    const buf = Buffer.from(await docRes.arrayBuffer());
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    const xml = await xmlOf(buf);
    // the short client report: website summary and the confirmed issues merged across pages (the 404 page is one of them)
    for (const h of ["Website Test Report", "Full Website", "full browser test of 2 selected page(s)", "Pages tested", "Confirmed issues", "Issues to fix, in order of priority", "Page cannot be opened (error 404)", `${BASE}/missing-page/`]) expect(xml, h).toContain(h);
    for (const gone of ["PASS", "Testing Limitations", "Scoring methodology", "URL Discovery", "Excluded URLs", "Discovery warnings", "Open Graph", "Page-by-Page Results"]) expect(xml, gone).not.toContain(gone);

    // backward compatibility: a saved single-page report from before PHP detection still exports
    const deepAudit = jobs.getJob(deep.pages[0].auditId!)!;
    const old = structuredClone(deepAudit.report!);
    delete old.php;
    old.categories = old.categories.filter((c) => c.id !== "php");
    // …and one saved before Technical Checks were removed never shows them again
    old.categories.push({ id: "technical", name: "Technical Checks", status: "FAIL", summary: "1 failed.", checks: [{ id: "t1", name: "Broken internal links", status: "FAIL", severity: "High", finding: "8 of 9 internal link(s) are broken.", basis: "network", recommendation: "Fix or remove the broken links." }] });
    old.recommendations.push({ group: "B. High-priority improvements", priority: "High", category: "Technical Checks", finding: "Broken internal links: 8 of 9", why: "", action: "Fix or remove the broken links.", benefit: "" });
    const oldXml = await xmlOf(await docx.buildDocx(old, deepAudit.dir));
    expect(oldXml).not.toContain("Technical Checks");
    expect(oldXml).not.toContain("Fix or remove the broken links");
    expect(oldXml).not.toContain("PHP version");
  }, 600000);

  it("stops a running page audit promptly when aborted (timeout / cancel), releasing the browser", async () => {
    const { runAudit, AuditAbortedError } = await import("@/lib/audit/engine");
    const ac = new AbortController();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-abort-"));
    const t0 = Date.now();
    setTimeout(() => ac.abort(), 2500);
    await expect(runAudit(`${BASE}/bad.html`, dir, () => {}, { signal: ac.signal })).rejects.toBeInstanceOf(AuditAbortedError);
    expect(Date.now() - t0).toBeLessThan(25000);
    // single-page behaviour without a signal is unchanged
    const r = await runAudit(`${BASE}/good.html`, dir, () => {});
    expect(r.categories).toHaveLength(8);
  }, 120000);
});
