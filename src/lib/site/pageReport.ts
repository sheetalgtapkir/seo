/**
 * Report of one page of a website test (shared by the UI, the page Word report and the page JSON export; no server-only
 * imports). Tested pages use the simple report (report/simple.ts) — the same sections and rows as Single Page Testing.
 * Pages without results still get all 12 sections, each saying why: a failed page is never PASS and never "0 issues".
 */
import type { AuditReport } from "../audit/types";
import { issueCounts, NO_EVIDENCE, SECTIONS, simpleReport, type ResultStatus, type SimpleSection } from "../report/simple";
import { pageStatusLabel, TESTED_OUTCOMES, type PageStatusLabel, type SitePage } from "./types";

export type { ResultStatus, SimpleRow, SimpleSection } from "../report/simple";

export interface PageReportView {
  no: number;
  url: string;
  finalUrl?: string;
  title: string;
  httpStatus?: number;
  status: PageStatusLabel;
  /** Why the page failed / was not tested, or what limited its test (one sentence). */
  statusNote?: string;
  level: "fast" | "full";
  testedAt?: string;
  durationMs?: number;
  attempts?: number;
  sections: SimpleSection[];
  totals: { issues: number; fail: number; warning: number; passed: number; notTested: number; error: number };
}

/** A short readable label for a page: its title, else its path. */
export function pageLabel(page: Pick<SitePage, "url" | "title">): string {
  if (page.title?.trim()) return page.title.trim();
  try {
    const u = new URL(page.url);
    return u.pathname === "/" ? "Homepage" : decodeURIComponent(u.pathname.replace(/\/$/, ""));
  } catch { return page.url; }
}

function totalsOf(sections: SimpleSection[]): PageReportView["totals"] {
  const by = (s: ResultStatus) => sections.filter((x) => x.status === s).length;
  return { issues: issueCounts(sections).total, fail: by("FAIL"), warning: by("WARNING"), passed: by("PASS"), notTested: by("NOT TESTED"), error: by("ERROR") };
}

function httpFix(status: number) {
  return status === 404 || status === 410 ? "Restore the page, or redirect this URL (301) to the right page and update links to it."
    : status >= 500 ? "Fix the server error for this URL, then retry the test."
      : "Make the page publicly accessible, then retry the test.";
}

/** Sections of a page without results (failed, not tested, cancelled or still running). */
function sectionsWithoutResults(page: SitePage): SimpleSection[] {
  const running = page.outcome === "pending" || page.outcome === "waiting" || page.outcome === "testing";
  const failed = page.outcome === "failed";
  const why = page.reason || (running ? "This page has not finished testing yet." : "No result is available for this page.");
  return SECTIONS.map(({ key, name, short }): SimpleSection => {
    // an HTTP error is the one real, measured finding of a failed page (an error page cannot be indexed: SEO)
    if (failed && key === "seo" && page.httpStatus && page.httpStatus >= 400) {
      return { key, name, short, status: "FAIL", issues: 1, facts: [], rows: [{
        check: "Page returns an HTTP error", status: "FAIL", severity: "High", result: `The page returned HTTP ${page.httpStatus}.`,
        solution: httpFix(page.httpStatus), affected: page.url, evidence: [`HTTP status code ${page.httpStatus} received for ${page.finalUrl || page.url}`], sources: ["HTTP response status"],
      }] };
    }
    const status: ResultStatus = failed ? "ERROR" : "NOT TESTED";
    const note = failed ? `Could not run because the page test failed: ${why}` : running ? "Not tested yet — the page is still waiting or being tested." : `Not tested: ${why}`;
    return { key, name, short, status, issues: 0, note, facts: [], rows: [{ check: name, status, result: note, solution: failed ? "Fix the problem above, then retry this page." : "—", sources: [] }] };
  });
}

/** Builds the report of one page from its row and (when it has one) its audit report. */
export function pageView(page: SitePage, report: AuditReport | null | undefined, level: "fast" | "full"): PageReportView {
  const tested = TESTED_OUTCOMES.includes(page.outcome) && !!report;
  const sections = tested ? simpleReport(report!, page.url) : sectionsWithoutResults(page);
  return {
    no: page.no, url: page.url, finalUrl: page.finalUrl && page.finalUrl !== page.url ? page.finalUrl : undefined, title: pageLabel(page),
    httpStatus: page.httpStatus, status: pageStatusLabel(page.outcome), level,
    statusNote: tested ? (page.outcome === "completed_with_errors" ? page.reason || report!.statusNote : page.reason) : page.reason || (page.outcome === "failed" ? "The page test failed." : undefined),
    testedAt: page.finishedAt || page.startedAt, durationMs: page.durationMs, attempts: page.attempts, sections, totals: totalsOf(sections),
  };
}

/** Machine-readable page export: the simple report plus the complete underlying audit report (all evidence kept). */
export function pageJson(view: PageReportView, report: AuditReport | null | undefined) {
  return { reportType: "Website QA — page report", generatedAt: new Date().toISOString(), page: view, fullAuditReport: report ?? null };
}

/** File-name-safe slug for a page: 03_about-us */
export function pageFileStem(page: Pick<SitePage, "no" | "url">): string {
  let path = "home";
  try {
    const raw = new URL(page.url).pathname;
    let p = raw;
    try { p = decodeURIComponent(raw); } catch { /* malformed escape: use as is */ }
    p = p.replace(/^\/+|\/+$/g, "");
    if (p) path = p;
  } catch { /* keep "home" */ }
  const slug = path.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "page";
  return `${String(page.no).padStart(2, "0")}_${slug}`;
}

export { NO_EVIDENCE };
