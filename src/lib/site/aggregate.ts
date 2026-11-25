import { CATEGORY_NAMES, RETIRED_CATEGORIES, trunc } from "../audit/common";
import type { AuditReport, CategoryId } from "../audit/types";
import { issueCounts, SECTIONS, simpleReport, type ResultStatus } from "../report/simple";
import {
  ISSUE_GROUP_RULE, TERMINAL_OUTCOMES, TESTED_OUTCOMES, type DeepPhase, type DiscoveryInfo, type SiteCategorySummary, type SiteDuplicate, type SiteFinding,
  type SiteIssueGroup, type SitePage, type SitePhase, type SitePhpSummary, type SiteProgress, type SiteReport,
} from "./types";

const CATEGORY_ORDER = (Object.keys(CATEGORY_NAMES) as CategoryId[]).filter((id) => !RETIRED_CATEGORIES.includes(id));

export const DEDUPE_RULE =
  "Totals count each FAIL or WARNING check once per page, exactly as in the single-page report (a check that fails on 5 pages counts 5 times). " +
  "\"Unique issues\" groups the same check with the same finding (numbers ignored) across pages and counts it once, with the number of affected pages. " +
  "Each page's own findings are kept unchanged in the page-level results.";

export const FAST_LEVEL_NOTE =
  "FAST WEBSITE SCAN — lightweight testing level. Each page was checked from one HTTP response and its HTML source (SEO, H1 and headings, " +
  "image alt attributes, spelling and PHP checks). No browser was used, so UI/UX, " +
  "mobile/tablet/desktop views, page speed, screenshots and other rendering-dependent checks are NOT TESTED. Deep Testing is a different, " +
  "more thorough testing level that runs those checks on pages you select.";
export const DEEP_LEVEL_NOTE =
  "DEEP TESTING — full testing level on pages selected by the user: the same audit as Single Page Testing (Chromium rendering at mobile, tablet " +
  "and desktop sizes, screenshots, layout checks and page load times). It is a different testing level from the Fast Website Scan.";

/** Per-page counts and the SEO snapshot used for duplicate detection, stored on the page row when its result is saved. */
export function summarisePage(page: SitePage, report: AuditReport) {
  const cats = report.categories.filter((c) => !RETIRED_CATEGORIES.includes(c.id));
  const checks = cats.flatMap((c) => c.checks);
  page.failedChecks = checks.filter((c) => c.status === "FAIL").length;
  page.warnings = checks.filter((c) => c.status === "WARNING").length;
  page.issues = page.failedChecks + page.warnings;
  page.httpStatus = report.access.httpStatus;
  page.finalUrl = report.finalUrl;
  page.categories = Object.fromEntries(cats.map((c) => [c.id, { status: c.status, issues: c.checks.filter((k) => k.status === "FAIL" || k.status === "WARNING").length }]));
  const simple = simpleReport(report, page.url);
  page.sections = Object.fromEntries(simple.map((s) => [s.key, { status: s.status, issues: s.issues }]));
  page.issueRows = issueCounts(simple).total;
  const seo = report.categories.find((c) => c.id === "seo")?.checks || [];
  const actual = (name: string) => seo.find((c) => c.name === name && c.status !== "NOT TESTED")?.actual;
  page.title = actual("Page title is not empty") || undefined;
  page.description = seo.some((c) => c.name === "Meta description is not empty" && c.status === "PASS") ? actual("Meta description exists") : undefined;
  page.h1 = report.h1List.find((h) => h.text.trim())?.text.trim() || undefined;
}

export function siteProgress(pages: SitePage[], discovered: number, opts: { stage?: SiteProgress["stage"]; delayMs?: number; batchSize?: number } = {}): SiteProgress {
  const done = pages.filter((p) => TERMINAL_OUTCOMES.includes(p.outcome));
  const selected = pages.length;
  const remaining = selected - done.length;
  const timed = done.filter((p) => typeof p.durationMs === "number" && p.outcome !== "skipped");
  const avg = timed.length ? Math.round(timed.reduce((a, p) => a + p.durationMs!, 0) / timed.length) : null;
  const size = opts.batchSize || 25;
  const total = Math.ceil(selected / size);
  const batchDone = (b: number) => pages.slice(b * size, (b + 1) * size).every((p) => TERMINAL_OUTCOMES.includes(p.outcome));
  let completed = 0;
  let current: number | null = null;
  for (let b = 0; b < total; b++) { if (batchDone(b)) completed++; else if (current === null) current = b + 1; }
  return {
    stage: opts.stage || "fast", discovered, selected, done: done.length, remaining,
    percent: selected ? Math.floor((done.length / selected) * 100) : 0,
    current: pages.find((p) => p.outcome === "testing" || p.outcome === "waiting")?.url,
    testing: pages.filter((p) => p.outcome === "testing").length,
    pending: pages.filter((p) => p.outcome === "pending" || p.outcome === "waiting").length,
    notTested: pages.filter((p) => p.outcome === "skipped").length,
    cancelled: pages.filter((p) => p.outcome === "cancelled").length,
    completed: pages.filter((p) => TESTED_OUTCOMES.includes(p.outcome)).length,
    pagesWithIssues: pages.filter((p) => TESTED_OUTCOMES.includes(p.outcome) && p.issues > 0).length,
    failed: done.filter((p) => p.outcome === "failed").length,
    avgMsPerPage: avg,
    etaMs: avg === null ? null : remaining * (avg + (opts.delayMs || 0)),
    batch: { size, total, completed, current },
  };
}

function coverageNote(level: "fast" | "full", phase: SitePhase | DeepPhase, d: DiscoveryInfo | undefined, pages: SitePage[]): string {
  if (!d) return phase === "failed" ? "URL discovery failed; no pages were tested." : "URL discovery has not finished yet.";
  const ok = pages.filter((p) => p.outcome === "completed" || p.outcome === "completed_with_errors").length;
  if (level === "full") {
    return `Deep Testing ran on ${pages.length} page(s) selected by the user out of ${d.discovered} discovered URL(s); ${ok} were audited. ` +
      "Only these pages received browser-based checks (UI/UX, mobile, page speed, screenshots).";
  }
  const parts = [`${d.discovered} eligible URL(s) were discovered within the crawl limits (robots.txt, sitemaps, internal links up to depth ${d.crawlDepth}).`];
  if (d.overHardLimit) parts.push(`This is more than one job may test (safety limit ${d.hardLimit} URLs per job): ${d.selected} were tested in this job and ${d.discovered - d.selected} discovered URL(s) need another job.`);
  else if (d.limited) parts.push(`Only ${d.selected} of them were selected (maximum page count ${d.maxPages}); ${d.discovered - d.selected} discovered URL(s) were NOT tested.`);
  else parts.push(`All ${d.selected} discovered URL(s) were selected.`);
  parts.push(`${ok} of ${pages.length} selected page(s) were scanned${ok < pages.length ? "; the others failed, were skipped or were not reached" : ""}.`);
  parts.push("This is not a test of the complete website: pages that are not linked, not listed in a sitemap, disallowed by robots.txt, behind a login, or beyond the crawl limits were not tested.");
  return parts.join(" ");
}

const groupKey = (f: SiteFinding) => `${f.categoryId}|${f.check}|${f.status}|${f.finding.replace(/https?:\/\/\S+/g, "URL").replace(/\d+(\.\d+)?/g, "#")}`;

function duplicates(pages: SitePage[]): SiteDuplicate[] {
  const out: SiteDuplicate[] = [];
  for (const [kind, key] of [["Title", "title"], ["Meta description", "description"]] as const) {
    const by = new Map<string, { value: string; pages: string[] }>();
    for (const p of pages) {
      const v = p[key]?.trim();
      if (!v || p.outcome === "failed" || p.outcome === "skipped") continue;
      const k = v.toLowerCase().replace(/\s+/g, " ");
      const e = by.get(k) || { value: v, pages: [] };
      e.pages.push(p.url);
      by.set(k, e);
    }
    for (const e of by.values()) if (e.pages.length > 1) out.push({ kind, value: e.value, pages: e.pages });
  }
  return out.sort((a, b) => b.pages.length - a.pages.length);
}

export function buildSiteReport(input: {
  url: string; startedAt: string; finishedAt?: string; phase: SitePhase | DeepPhase; error?: string; level?: "fast" | "full";
  discovery?: DiscoveryInfo; pages: SitePage[]; reports: Map<number, AuditReport>; deep?: SiteReport;
}): SiteReport {
  const { pages, reports } = input;
  const level = input.level || "fast";
  // a failed page (e.g. HTTP 404) is reported as failed, never as a page whose error body has SEO/content issues
  const withReport = pages.filter((p) => reports.has(p.no) && TESTED_OUTCOMES.includes(p.outcome));
  const findings: SiteFinding[] = [];
  for (const p of withReport) {
    const r = reports.get(p.no)!;
    for (const c of r.categories) if (!RETIRED_CATEGORIES.includes(c.id)) for (const k of c.checks) {
      if (k.status !== "FAIL" && k.status !== "WARNING") continue;
      findings.push({ pageNo: p.no, page: p.url, auditId: p.auditId, categoryId: c.id, category: c.name, check: k.name, status: k.status, severity: k.severity,
        finding: k.finding, evidence: k.evidence ? trunc(k.evidence.replace(/\n/g, " ⏎ "), 600) : undefined, recommendation: k.recommendation, screenshots: k.screenshots });
    }
  }
  const groups = new Map<string, SiteIssueGroup & { _pages: Set<number> }>();
  for (const f of findings) {
    const key = groupKey(f);
    const g = groups.get(key) || { category: f.category, check: f.check, status: f.status, severity: f.severity, example: f.finding, recommendation: f.recommendation, pages: 0, pageUrls: [], _pages: new Set<number>() };
    if (!g._pages.has(f.pageNo)) { g._pages.add(f.pageNo); if (g.pageUrls.length < 10) g.pageUrls.push(f.page); }
    g.pages = g._pages.size;
    groups.set(key, g);
  }
  const sevOrder = ["Critical", "High", "Medium", "Low", "Informational", undefined];
  const issueGroups: SiteIssueGroup[] = [...groups.values()].map((g) => ({ category: g.category, check: g.check, status: g.status, severity: g.severity, example: g.example, recommendation: g.recommendation, pages: g.pages, pageUrls: g.pageUrls }))
    .sort((a, b) => sevOrder.indexOf(a.severity) - sevOrder.indexOf(b.severity) || b.pages - a.pages || a.check.localeCompare(b.check));

  const ids = new Set<CategoryId>(withReport.flatMap((p) => reports.get(p.no)!.categories.map((c) => c.id)));
  const categories: SiteCategorySummary[] = CATEGORY_ORDER.filter((id) => ids.has(id)).map((id) => {
    const s: SiteCategorySummary = { id, name: CATEGORY_NAMES[id], pagesTested: 0, pagesPassed: 0, pagesWithIssues: 0, pagesNotTested: 0, failedChecks: 0, warnings: 0 };
    let reason = "";
    for (const p of withReport) {
      const r = reports.get(p.no)!;
      const c = r.categories.find((x) => x.id === id);
      if (!c || c.status === "NOT TESTED" || c.status === "NOT APPLICABLE") {
        s.pagesNotTested++;
        if (!reason && c?.status === "NOT TESTED") reason = c.checks.find((k) => k.status === "NOT TESTED")?.finding || "";
        continue;
      }
      s.pagesTested++;
      const f = c.checks.filter((k) => k.status === "FAIL").length, w = c.checks.filter((k) => k.status === "WARNING").length;
      s.failedChecks += f;
      s.warnings += w;
      if (f + w) s.pagesWithIssues++; else s.pagesPassed++;
    }
    if (!s.pagesTested && withReport.length) {
      s.status = "NOT TESTED";
      s.note = id === "performance" && level === "fast"
        ? "Page speed is measured only in Deep Testing."
        : reason || "Not tested on any page.";
    } else if (level === "fast" && s.pagesNotTested === 0 && ["h1", "images"].includes(id)) {
      s.note = "Browser-dependent checks in this category are NOT TESTED in Fast Website Scan.";
    }
    return s;
  });
  const php: SitePhpSummary = { versions: [], usedVersionUnknown: 0, unknown: 0, notUsed: 0, notTested: 0 };
  const versions = new Map<string, number>();
  for (const p of pages) {
    const r = reports.get(p.no);
    const cat = r?.categories.find((c) => c.id === "php");
    // a page that was not fetched; a reachable page whose PHP use / version is not public is counted below, never as not tested
    if (!r?.php || !cat || r.access.httpStatus === undefined) { php.notTested++; continue; }
    if (r.php.used === "Yes" && r.php.version) versions.set(r.php.version, (versions.get(r.php.version) || 0) + 1);
    else if (r.php.used === "Yes") php.usedVersionUnknown++;
    else if (r.php.used === "No") php.notUsed++;
    else php.unknown++;
  }
  php.versions = [...versions.entries()].map(([version, n]) => ({ version, pages: n })).sort((a, b) => b.pages - a.pages);

  const count = (o: SitePage["outcome"]) => pages.filter((p) => p.outcome === o).length;
  const tested = pages.filter((p) => TESTED_OUTCOMES.includes(p.outcome));
  const counts = {
    discovered: input.discovery?.discovered ?? 0, selected: pages.length, completed: count("completed"), completedWithErrors: count("completed_with_errors"),
    failed: count("failed"), skipped: count("skipped"), cancelled: count("cancelled"), remaining: pages.filter((p) => !TERMINAL_OUTCOMES.includes(p.outcome)).length,
    // only pages that were tested successfully: a failed page is never "with issues" or "no issues"
    pagesWithIssues: tested.filter((p) => (p.issueRows ?? p.issues) > 0).length, pagesNoIssues: tested.filter((p) => (p.issueRows ?? p.issues) === 0).length,
    notTested: count("skipped") + count("cancelled"),
  };
  // checks of successfully tested pages only; NOT TESTED / NOT APPLICABLE checks are never counted as passed
  const testedChecks = tested.flatMap((p) => reports.get(p.no)?.categories.filter((c) => !RETIRED_CATEGORIES.includes(c.id)).flatMap((c) => c.checks) ?? []);
  const passedChecks = testedChecks.filter((c) => c.status === "PASS").length;
  const notTestedChecks = testedChecks.filter((c) => c.status === "NOT TESTED").length;
  const RANK: Record<ResultStatus, number> = { FAIL: 5, WARNING: 4, ERROR: 3, PASS: 2, SUGGESTION: 1.8, INFO: 1.5, "NOT TESTED": 1 };
  const sections = SECTIONS.map((s) => {
    const rows = tested.map((p) => p.sections?.[s.key]).filter((x): x is { status: ResultStatus; issues: number } => !!x);
    const status = rows.reduce<ResultStatus>((w, r) => (RANK[r.status] > RANK[w] ? r.status : w), "NOT TESTED");
    return { ...s, status, issues: rows.reduce((n, r) => n + r.issues, 0), pagesWithIssues: rows.filter((r) => r.issues > 0).length, pagesTested: rows.filter((r) => r.status !== "NOT TESTED").length };
  });
  const timed = pages.filter((p) => typeof p.durationMs === "number" && p.outcome !== "skipped");
  const totalDurationMs = timed.reduce((a, p) => a + p.durationMs!, 0);
  const ph = input.phase;
  const overallStatus: SiteReport["overallStatus"] = ph === "failed" ? "FAILED" : ph === "cancelled" ? "CANCELLED" : ph === "interrupted" ? "INTERRUPTED"
    : ph === "ready" ? "NOT RUN" : ph === "discovering" || ph === "testing" ? "IN PROGRESS"
      : counts.completed === pages.length && pages.length > 0 ? "COMPLETED" : "COMPLETED WITH WARNINGS";
  return {
    website: input.url, testLevel: level, testLevelNote: level === "fast" ? FAST_LEVEL_NOTE : DEEP_LEVEL_NOTE,
    startedAt: input.startedAt, finishedAt: input.finishedAt, phase: ph, overallStatus, error: input.error,
    coverageNote: ph === "ready" ? "Fast Website Scan was not run for this job (Deep Testing mode); URLs were discovered for page selection only." : coverageNote(level, ph, input.discovery, pages),
    counts,
    totals: { issueRows: tested.reduce((n, p) => n + (p.issueRows ?? p.issues), 0), issues: findings.length, failedChecks: findings.filter((f) => f.status === "FAIL").length, warnings: findings.filter((f) => f.status === "WARNING").length,
      passedChecks, notTestedChecks, uniqueIssues: issueGroups.length, avgDurationMs: timed.length ? Math.round(totalDurationMs / timed.length) : null, totalDurationMs },
    dedupeRule: DEDUPE_RULE, issueGroupRule: ISSUE_GROUP_RULE, discovery: input.discovery, pages, sections, categories, php, issueGroups,
    duplicates: duplicates(pages), findings, deep: input.deep,
  };
}
