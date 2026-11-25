import type { Basis, Category, CategoryId, Check, Severity, Status } from "./types";

let seq = 0;
export function chk(c: Omit<Check, "id"> & { id?: string }): Check {
  seq += 1;
  const out: Check = { id: c.id || `c${seq}`, ...c };
  if (out.status !== "FAIL" && out.status !== "WARNING") {
    // passed / untested checks carry no correction
    delete out.severity;
    delete out.recommendation;
    delete out.why;
    delete out.benefit;
  }
  else if (!out.severity) out.severity = out.status === "FAIL" ? "Medium" : "Low";
  return out;
}

export const pass = (name: string, finding: string, basis: Basis, extra: Partial<Check> = {}) =>
  chk({ name, status: "PASS", finding, basis, ...extra });
export const fail = (name: string, severity: Severity, finding: string, basis: Basis, extra: Partial<Check> = {}) =>
  chk({ name, status: "FAIL", severity, finding, basis, ...extra });
export const warn = (name: string, severity: Severity, finding: string, basis: Basis, extra: Partial<Check> = {}) =>
  chk({ name, status: "WARNING", severity, finding, basis, ...extra });
export const notTested = (name: string, reason: string, extra: Partial<Check> = {}) =>
  chk({ name, status: "NOT TESTED", finding: reason, basis: "none", ...extra });
export const na = (name: string, reason: string, extra: Partial<Check> = {}) =>
  chk({ name, status: "NOT APPLICABLE", finding: reason, basis: "none", ...extra });

export const CATEGORY_NAMES: Record<CategoryId, string> = {
  seo: "SEO", h1: "H1", performance: "Page Speed", uiux: "UI/UX", mobile: "Mobile View", spelling: "Spelling",
  content: "Content Quality", images: "Image Alt Tags", technical: "Technical Checks", php: "PHP Version",
};

/** Categories that are no longer tested: older saved reports may still contain them, but no report shows them. */
export const RETIRED_CATEGORIES: CategoryId[] = ["technical"];

export function categoryStatus(checks: Check[]): Status {
  const tested = checks.filter((c) => c.status === "PASS" || c.status === "FAIL" || c.status === "WARNING");
  if (!tested.length) return checks.length && checks.every((c) => c.status === "NOT APPLICABLE") ? "NOT APPLICABLE" : "NOT TESTED";
  if (tested.some((c) => c.status === "FAIL")) return "FAIL";
  if (tested.some((c) => c.status === "WARNING")) return "WARNING";
  return "PASS";
}

export function makeCategory(id: CategoryId, checks: Check[], summaryExtra = "", error?: string): Category {
  const status = categoryStatus(checks);
  const f = checks.filter((c) => c.status === "FAIL").length;
  const w = checks.filter((c) => c.status === "WARNING").length;
  const p = checks.filter((c) => c.status === "PASS").length;
  const nt = checks.filter((c) => c.status === "NOT TESTED").length;
  let summary: string;
  if (status === "NOT TESTED") summary = error ? `Not tested: ${error}` : "Not tested — required data unavailable.";
  else summary = `${p} passed, ${f} failed, ${w} warning(s)${nt ? `, ${nt} not tested` : ""}.`;
  if (summaryExtra) summary += " " + summaryExtra;
  return { id, name: CATEGORY_NAMES[id], status, summary, checks, error };
}

export const trunc = (s: string | undefined | null, n = 160) => {
  const t = (s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

export const fmtBytes = (b: number) =>
  b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(2)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`;

export const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);

/** Registrable-ish domain (last two labels, or three for common 2nd-level ccTLDs). */
export function siteKey(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const sld = parts[parts.length - 2];
  if (["co", "com", "org", "net", "gov", "ac", "edu"].includes(sld) && parts[parts.length - 1].length === 2) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}
