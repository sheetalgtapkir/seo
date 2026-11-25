export type Status = "PASS" | "FAIL" | "WARNING" | "NOT TESTED" | "NOT APPLICABLE";
export type Severity = "Critical" | "High" | "Medium" | "Low" | "Informational";

/**
 * Where the evidence came from:
 *  source   - raw HTML returned by the server
 *  browser  - observed in a real Chromium rendering
 *  network  - HTTP request/response data
 *  measured - measurement (page load time in the browser)
 *  estimate - tool-estimated optimisation opportunity (not a measurement)
 *  heuristic- automated heuristic; a human should confirm
 *  ai       - AI-assisted subjective assessment (only when an AI API key is configured)
 */
export type Basis = "source" | "browser" | "network" | "measured" | "estimate" | "heuristic" | "ai" | "none";

export interface Check {
  id: string;
  name: string;
  status: Status;
  severity?: Severity; // only for FAIL / WARNING
  finding: string;
  actual?: string;
  expected?: string;
  evidence?: string;
  basis: Basis;
  recommendation?: string;
  why?: string;
  benefit?: string;
  screenshots?: string[]; // file names within the job folder
}

export type CategoryId =
  | "seo" | "h1" | "performance" | "uiux" | "mobile" | "spelling" | "images" | "php"
  /** no longer tested or shown; kept so older saved reports still load */
  | "content" | "technical";

export interface Category {
  id: CategoryId;
  name: string;
  status: Status;
  summary: string;
  checks: Check[];
  score?: number | null;
  error?: string;
}

export interface PerfRun {
  device: "Mobile" | "Desktop";
  tool: string;
  ok: boolean;
  error?: string;
  score?: number;
  metrics: Record<string, { value: string; numeric?: number; status: Status; basis: Basis }>;
  opportunities: { title: string; savings?: string }[];
  viewport?: string;
}

export interface ImageRow {
  no: number;
  url: string;
  alt: string; // displayed alt ("(missing)" / '(empty alt="")')
  issue: string;
  suggested: string;
  status: Status;
}

export interface SpellingRow {
  no: number;
  incorrect: string;
  correct: string;
  location: string;
  context: string;
  /**
   * error = a definite misspelling (FAIL); suggestion = uncertain (a capitalised word that may be a name, or a less
   * certain slip): shown separately, never counted as an error or in the score. Absent in older reports = error.
   */
  kind?: "error" | "suggestion";
}

export interface Screenshot {
  file: string;
  caption: string;
  viewport: string;
}

export interface Recommendation {
  group: "A. Critical fixes" | "B. High-priority improvements" | "C. Medium-priority improvements" |
    "D. Low-priority improvements" | "E. Optional enhancements";
  priority: Severity;
  category: string;
  finding: string;
  why: string;
  action: string;
  benefit: string;
}

export interface PhpEvidence {
  source: string; // response header (or "HTTP status") the evidence came from
  value: string;
  indicates: string;
}

/** One PHP detection method tried on one URL (recorded for traceability; not shown in the simple report). */
export interface PhpAttempt {
  method: "Response headers" | "Redirect responses" | "Server response" | "Same-origin browser requests" | "WordPress REST API" | "Public PHP information page";
  url: string;
  result: "version found" | "PHP found, no version" | "no PHP information" | "failed" | "skipped";
  evidence?: string;
  version?: string;
  reason?: string; // why the method found nothing / was skipped / failed
}

export interface PhpDetection {
  used: "Yes" | "No" | "Unknown";
  version: string | null;
  versionLabel: string; // the version, "Exact version not confirmed" (PHP used, no version), "Not publicly detectable", or "Not confirmed (conflicting information)"
  explanation: string;
  evidence: PhpEvidence[];
  checkedUrl: string;
  httpStatus?: number;
  /** Every detection method tried, with the URL, evidence and outcome. Absent in older reports. */
  attempts?: PhpAttempt[];
  /** Set when different PHP versions were found across responses: no version is chosen. */
  conflictingVersions?: string[];
}

export interface ScoreInfo {
  overall: number | null;
  message: string;
  method: string[];
  categoryScores: { name: string; score: number | null; weight: number; included: boolean; reason?: string }[];
}

export interface AuditReport {
  /**
   * "fast" = Fast Website Scan (one HTTP response + HTML parsing, no browser);
   * absent / "full" = the full single-page audit with Chromium.
   */
  testLevel?: "fast" | "full";
  submittedUrl: string;
  finalUrl?: string;
  startedAt: string;
  finishedAt?: string;
  timezone: string;
  status: "COMPLETED" | "PARTIAL" | "FAILED";
  statusNote: string;
  access: { httpStatus?: number; redirects: { url: string; status: number; location: string }[]; error?: string; blocked?: boolean;
    /** Fast Scan: the page redirects to this URL outside the website; the redirect was not followed. */
    outsideRedirect?: string };
  pageSummary: string;
  categories: Category[];
  h1List: { text: string; visible: boolean }[];
  headingOutline: { level: number; text: string }[];
  perf: PerfRun[];
  imageRows: ImageRow[];
  /** Unique images on the page (absent in reports created before image rows listed only missing-alt images). */
  imageCount?: number;
  spellingRows: SpellingRow[];
  php?: PhpDetection; // absent in reports created before PHP detection existed
  screenshots: Screenshot[];
  recommendations: Recommendation[];
  limitations: { tested: string[]; notTested: string[]; tools: string[]; restrictions: string[]; unavailable: string[] };
  counts: { total: number; pass: number; fail: number; warning: number; notTested: number; na: number;
    bySeverity: Record<Severity, number> };
  score: ScoreInfo;
}

export type Progress = (msg: string) => void;
