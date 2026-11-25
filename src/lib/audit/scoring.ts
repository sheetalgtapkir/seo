import type { Category, CategoryId, Check, Recommendation, ScoreInfo, Severity } from "./types";

export const WEIGHTS: Record<CategoryId, number> = {
  seo: 20, performance: 20, uiux: 15, mobile: 15, images: 10, h1: 5, spelling: 5, content: 0, technical: 0, php: 0,
};
const MIN_CHECKS = 3;
/**
 * UI/UX holds only the manual-testing requirement checks (form buttons, gallery images) and Page Speed only the three
 * load times, so one completed check counts.
 */
const MIN_CHECKS_BY: Partial<Record<CategoryId, number>> = { uiux: 1, performance: 1 };
const SEV_PENALTY: Record<Severity, number> = { Critical: 1, High: 1, Medium: 0.75, Low: 0.5, Informational: 0 };

export const SCORE_METHOD = [
  "Only checks with status PASS, FAIL or WARNING count; NOT TESTED and NOT APPLICABLE checks are excluded.",
  "Each counted check earns 1 point, minus a penalty for FAIL/WARNING: Critical/High = 1, Medium = 0.75, Low = 0.5, Informational = 0. Category score = earned ÷ counted × 100.",
  "Page Speed is scored from its three measured load times (mobile, tablet, desktop) like any other checks: up to 3 sec is a pass, up to 5 sec a warning (slow), more a fail (very slow).",
  `A category contributes only if at least ${MIN_CHECKS} of its checks were actually completed (UI/UX and Page Speed: at least 1).`,
  "Overall score = weighted average of contributing categories (SEO 20, Page Speed 20, UI/UX 15, Mobile 15, Image Alt 10, H1 5, Spelling 5), re-normalised over the weights that contributed. PHP Version is informational and not scored.",
  "The overall score is shown only when contributing categories cover at least 70% of the weight of the applicable categories (a category with nothing to test on the page, e.g. UI/UX on a page without forms or galleries, is not applicable), and at least one page load time was measured. Otherwise: \"Overall score unavailable — insufficient test data.\"",
  "The score is calculated from measured and observed results of automated checks. It is not an estimate of rankings or traffic.",
];

export function categoryScore(cat: Category): { score: number | null; reason?: string } {
  if (cat.status === "NOT APPLICABLE") return { score: null, reason: "not applicable on this page" };
  const counted = cat.checks.filter((c) => c.status === "PASS" || c.status === "FAIL" || c.status === "WARNING");
  if (counted.length < (MIN_CHECKS_BY[cat.id] ?? MIN_CHECKS)) return { score: null, reason: `only ${counted.length} completed check(s)` };
  const earned = counted.reduce((sum, c: Check) => sum + (c.status === "PASS" ? 1 : 1 - SEV_PENALTY[c.severity || "Low"]), 0);
  return { score: Math.round((earned / counted.length) * 100) };
}

export function computeScore(cats: Category[]): ScoreInfo {
  // a category with nothing to test on this page does not count against the coverage
  const total = Object.entries(WEIGHTS).reduce((a, [id, w]) => a + (cats.some((c) => c.id === id && c.status === "NOT APPLICABLE") ? 0 : w), 0);
  // zero-weight categories (PHP Version) are informational and not scored
  const rows = cats.filter((c) => WEIGHTS[c.id] > 0).map((c) => {
    const { score, reason } = categoryScore(c);
    c.score = score;
    return { name: c.name, score, weight: WEIGHTS[c.id], included: score !== null, reason };
  });
  const inc = rows.filter((r) => r.included);
  const covered = inc.reduce((a, r) => a + r.weight, 0);
  // an overall score is only meaningful with a real (measured) page load time
  const perfOk = cats.some((c) => c.id === "performance" && c.checks.some((k) => k.basis === "measured" && k.status !== "NOT TESTED"));
  if (!perfOk || covered / total < 0.7) {
    return { overall: null, message: "Overall score unavailable — insufficient test data.", method: SCORE_METHOD, categoryScores: rows };
  }
  const overall = Math.round(inc.reduce((a, r) => a + (r.score as number) * r.weight, 0) / covered);
  const excluded = rows.filter((r) => !r.included).map((r) => `${r.name} (${r.reason || "not tested"})`);
  return { overall, message: `${overall}/100 — calculated from ${inc.length} categories covering ${Math.round((covered / total) * 100)}% of the weighting${excluded.length ? `; excluded: ${excluded.join(", ")}` : ""}.`, method: SCORE_METHOD, categoryScores: rows };
}

const GROUP: Record<Severity, Recommendation["group"]> = {
  Critical: "A. Critical fixes", High: "B. High-priority improvements", Medium: "C. Medium-priority improvements",
  Low: "D. Low-priority improvements", Informational: "E. Optional enhancements",
};

/** Every recommendation is derived from a FAIL/WARNING check — no generic advice. */
export function buildRecommendations(cats: Category[]): Recommendation[] {
  const out: Recommendation[] = [];
  const seen = new Set<string>();
  for (const c of cats) {
    for (const k of c.checks) {
      if (k.status !== "FAIL" && k.status !== "WARNING") continue;
      if (!k.recommendation) continue;
      const sev = k.severity || "Low";
      const priority: Severity = k.basis === "ai" || k.basis === "heuristic" ? (sev === "Critical" || sev === "High" ? "Medium" : "Informational") : sev;
      // collapse identical layout fixes across viewports
      const key = `${c.id}|${k.name.replace(/ — .*$/, "")}|${k.recommendation}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ group: GROUP[priority], priority, category: c.name, finding: `${k.name}: ${k.finding}`, why: k.why || "Improves quality of the page.", action: k.recommendation, benefit: k.benefit || "Better page quality." });
    }
  }
  const order: Severity[] = ["Critical", "High", "Medium", "Low", "Informational"];
  return out.sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority));
}
