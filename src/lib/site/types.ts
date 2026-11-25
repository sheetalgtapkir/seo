/** Full Website Testing result types (shared by server and UI; no server-only imports). */
import type { CategoryId, Severity, Status } from "../audit/types";
import type { ResultStatus, SectionKey } from "../report/simple";

/**
 * fast - Fast Website Scan: every selected URL, lightweight checks from one HTTP response + HTML parsing (no browser).
 * deep - Deep Testing: the full single-page audit (Chromium, viewports, screenshots, page load times) on pages the user selects.
 */
export type SiteMode = "fast" | "deep";

/**
 * discovering / testing - running
 * ready       - discovery finished (Deep Testing mode); waiting for the user to select pages for Deep Testing
 * interrupted - the server restarted while the job was running; completed results are kept and the job can be resumed
 */
export type SitePhase = "discovering" | "testing" | "ready" | "completed" | "completed_with_warnings" | "cancelled" | "interrupted" | "failed";
export const TERMINAL_PHASES: SitePhase[] = ["ready", "completed", "completed_with_warnings", "cancelled", "interrupted", "failed"];

export type DeepPhase = "testing" | "completed" | "completed_with_warnings" | "cancelled" | "interrupted";

/**
 * pending   - in the queue, not started
 * waiting   - waiting for a free testing slot (other audits are running on the server); its time limit has not started
 * testing   - this URL is being scanned / audited
 * completed / completed_with_errors / skipped (not tested, with the reason) / failed / cancelled - terminal outcomes
 */
export type PageOutcome = "pending" | "waiting" | "testing" | "completed" | "completed_with_errors" | "skipped" | "failed" | "cancelled";
export const TERMINAL_OUTCOMES: PageOutcome[] = ["completed", "completed_with_errors", "skipped", "failed", "cancelled"];
/** Pages whose test produced results (with or without issues). */
export const TESTED_OUTCOMES: PageOutcome[] = ["completed", "completed_with_errors"];
/** Pages the user can test again (manually, with Retry). */
export const RETRYABLE_OUTCOMES: PageOutcome[] = ["failed", "skipped", "cancelled", "completed_with_errors"];

/** Client-facing page status (the internal outcome is more detailed). */
export type PageStatusLabel = "Pending" | "Testing" | "Completed" | "Failed" | "Cancelled" | "Not tested";
export const pageStatusLabel = (o: PageOutcome): PageStatusLabel =>
  o === "pending" || o === "waiting" ? "Pending" : o === "testing" ? "Testing" : o === "completed" || o === "completed_with_errors" ? "Completed"
    : o === "failed" ? "Failed" : o === "cancelled" ? "Cancelled" : "Not tested";

export interface SitePage {
  no: number;
  url: string;
  finalUrl?: string;
  outcome: PageOutcome;
  reason?: string;
  /** Skipped because of cancellation, the job time limit or a server restart: a resume tests it again. */
  retryable?: boolean;
  auditId?: string; // Deep Testing: id of the page's audit job; /api/audit/[auditId] serves its full report, screenshots and Word file
  httpStatus?: number;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number; // measured scan/audit time of this page (from the moment testing started; waiting excluded)
  /** Test attempts made (automatic retries after temporary failures included). */
  attempts?: number;
  issues: number; // FAIL + WARNING checks
  warnings: number;
  failedChecks: number;
  categories: Partial<Record<CategoryId, { status: Status; issues: number }>>;
  /**
   * The page as the client report shows it (see report/simple.ts): status and issue rows per section, and the total of
   * issue rows. Related engine checks are grouped into one row, so these counts are smaller than `issues` (raw checks).
   * Absent in results saved before the simple report existed.
   */
  sections?: Partial<Record<SectionKey, { status: ResultStatus; issues: number }>>;
  issueRows?: number;
  /** Snapshot used to find duplicates across pages. */
  title?: string;
  description?: string;
  h1?: string;
}

/** How the page-wise report groups category issues into columns. */
export const ISSUE_GROUPS: Record<"seo" | "technical" | "content", { label: string; categories: CategoryId[]; sections: SectionKey[] }> = {
  seo: { label: "SEO Issues", categories: ["seo", "h1", "images"], sections: ["seo", "h1", "images"] },
  technical: { label: "Technical Issues", categories: ["php", "performance", "uiux", "mobile"], sections: ["php", "performance", "uiux", "mobile", "tablet", "desktop"] },
  content: { label: "Spelling Issues", categories: ["spelling"], sections: ["spelling"] },
};
export const ISSUE_GROUP_RULE = "SEO Issues = SEO + H1 + Image Alt Tags; Technical Issues = PHP + Page Speed + UI/UX + Mobile/Tablet/Desktop; Spelling Issues = Spelling.";
/** Issues of a page as the report shows them (issue rows); raw check counts for results saved before that existed. */
export const groupIssues = (p: SitePage, g: keyof typeof ISSUE_GROUPS) => p.sections
  ? ISSUE_GROUPS[g].sections.reduce((n, k) => n + (p.sections![k]?.issues ?? 0), 0)
  : ISSUE_GROUPS[g].categories.reduce((n, id) => n + (p.categories[id]?.issues ?? 0), 0);
export const pageIssues = (p: SitePage) => p.issueRows ?? p.issues;

export interface DiscoveryInfo {
  startUrl: string;
  scope: string; // e.g. "example.com (and www.example.com), port 443"
  discovered: number; // unique eligible URLs
  selected: number;
  maxPages: number; // effective page count for this job (after the hard limit)
  requested?: number | "all"; // what the user asked for
  hardLimit?: number; // SITE_MAX_PAGES_LIMIT
  overHardLimit?: boolean; // more URLs were discovered than one job may test
  limited: boolean; // discovered > selected
  excluded: { reason: string; count: number; examples: string[] }[];
  excludedTotal: number;
  warnings: string[];
  robots: string; // what happened with robots.txt
  crawlDelaySec?: number;
  sitemaps: { url: string; urls: number; note?: string }[];
  linkPagesFetched: number;
  crawlDepth: number;
  selectionRule: string;
  queue: string[]; // the selected URLs, in test order
  notSelected: string[]; // eligible but not selected (over the page count or the hard limit)
  finishedAt: string;
}

export interface SiteProgress {
  stage: "discovery" | "fast" | "deep";
  discovered: number;
  selected: number;
  done: number; // pages that reached a terminal outcome
  remaining: number;
  percent: number;
  current?: string;
  /** Pages being tested right now / waiting to start / finished without a test (not tested) / cancelled. */
  testing: number;
  pending: number;
  notTested: number;
  cancelled: number;
  completed: number;
  pagesWithIssues: number;
  failed: number;
  /** Measured: average time per finished page (scan/audit time, excluding the pause between pages). */
  avgMsPerPage: number | null;
  /** Estimated from the measured average plus the pause between pages; null until a page has finished. */
  etaMs: number | null;
  batch: { size: number; total: number; completed: number; current: number | null };
}

export interface DeepStatus {
  phase: DeepPhase;
  startedAt: string;
  finishedAt?: string;
  pages: SitePage[];
  progress: SiteProgress;
}

export interface SiteStatus {
  id: string;
  url: string;
  mode: SiteMode;
  phase: SitePhase;
  createdAt: string;
  finishedAt?: string;
  maxPages: number;
  error?: string;
  cancelRequested: boolean;
  resumable: boolean;
  discovery?: DiscoveryInfo;
  pages: SitePage[];
  progress: SiteProgress;
  deep?: DeepStatus;
  limits: { deepMaxPages: number; batchSize: number; concurrency: number };
  log: { at: string; message: string }[];
}

export interface SiteFinding {
  pageNo: number;
  page: string;
  auditId?: string;
  categoryId: CategoryId;
  category: string;
  check: string;
  status: Status;
  severity?: Severity;
  finding: string;
  evidence?: string;
  recommendation?: string;
  screenshots?: string[];
}

export interface SiteIssueGroup {
  category: string;
  check: string;
  status: Status;
  severity?: Severity;
  example: string;
  recommendation?: string;
  pages: number;
  pageUrls: string[];
}

export interface SiteCategorySummary {
  id: CategoryId;
  name: string;
  pagesTested: number;
  pagesPassed: number;
  pagesWithIssues: number;
  pagesNotTested: number;
  failedChecks: number;
  warnings: number;
  /** NOT TESTED when no page could test this category at this testing level (e.g. UI/UX in a Fast Scan). */
  status?: "NOT TESTED";
  note?: string;
}

export interface SitePhpSummary {
  versions: { version: string; pages: number }[];
  usedVersionUnknown: number;
  unknown: number;
  notUsed: number;
  notTested: number;
}

export interface SiteDuplicate {
  kind: "Title" | "Meta description" | "H1";
  value: string;
  pages: string[];
}

export interface SiteReport {
  website: string;
  /** fast = Fast Website Scan results; full = Deep Testing (full single-page audits). */
  testLevel: "fast" | "full";
  testLevelNote: string;
  startedAt: string;
  finishedAt?: string;
  phase: SitePhase | DeepPhase;
  overallStatus: "COMPLETED" | "COMPLETED WITH WARNINGS" | "CANCELLED" | "INTERRUPTED" | "FAILED" | "IN PROGRESS" | "NOT RUN";
  coverageNote: string;
  error?: string;
  counts: {
    discovered: number; selected: number; completed: number; completedWithErrors: number; failed: number; skipped: number; cancelled: number; remaining: number;
    /** Tested successfully with at least one FAIL/WARNING / with none. Failed and untested pages are never in either. */
    pagesWithIssues: number; pagesNoIssues: number;
    /** Pages that ended without a test: skipped + cancelled. */
    notTested: number;
  };
  /** sections: per report section, across successfully tested pages (status = worst page status; issues = issue rows). */
  sections: { key: SectionKey; name: string; short: string; status: ResultStatus; issues: number; pagesWithIssues: number; pagesTested: number }[];
  totals: { issueRows: number; issues: number; failedChecks: number; warnings: number; passedChecks: number; notTestedChecks: number; uniqueIssues: number; avgDurationMs: number | null; totalDurationMs: number };
  dedupeRule: string;
  issueGroupRule: string;
  discovery?: DiscoveryInfo;
  pages: SitePage[];
  categories: SiteCategorySummary[];
  php: SitePhpSummary;
  issueGroups: SiteIssueGroup[];
  duplicates: SiteDuplicate[];
  findings: SiteFinding[];
  /** Deep Testing results on user-selected pages, when Deep Testing was run on this website job. */
  deep?: SiteReport;
}
