import { chk, makeCategory, notTested } from "../common";
import type { ViewportResult } from "../collect";
import type { Category, Check, Status } from "../types";

/** The three Page Speed results and the screen size each is measured at. */
export const SPEED_CHECKS = [
  { name: "Mobile Speed", viewport: "mobile-375" },
  { name: "Tablet Speed", viewport: "tablet-768" },
  { name: "Desktop Speed", viewport: "desktop-1366" },
] as const;

/** Guideline: up to 3 s is fine, up to 5 s is slow, more is very slow. */
const SLOW_MS = 3000, VERY_SLOW_MS = 5000;

export const fmtSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} sec`;

/**
 * Page Speed: the measured load time of the page at mobile, tablet and desktop size (see pageLoadMs in collect.ts).
 * A time that was not measured is NOT TESTED — never a pass and never an estimate.
 */
export function performanceCategory(vps: ViewportResult[], page: string, unavailable?: string): Category {
  const checks: Check[] = SPEED_CHECKS.map(({ name, viewport }) => {
    const vp = vps.find((v) => v.name === viewport);
    if (unavailable) return notTested(name, unavailable);
    if (!vp?.rendered) return notTested(name, `The page could not be opened at this screen size${vp?.error ? ` (${vp.error})` : ""}.`);
    if (typeof vp.loadMs !== "number") return notTested(name, `The browser never reported the page as fully loaded at ${vp.label}.`);
    const ms = vp.loadMs;
    const status: Status = ms <= SLOW_MS ? "PASS" : ms <= VERY_SLOW_MS ? "WARNING" : "FAIL";
    const sec = fmtSeconds(ms);
    return chk({ name, status, severity: status === "FAIL" ? "High" : "Medium", basis: "measured",
      finding: status === "PASS" ? sec : `${sec} — the page loads ${status === "FAIL" ? "very " : ""}slowly`, actual: sec,
      evidence: `${page} · ${vp.label}: ${ms} ms from opening the page until it had fully loaded (fresh visit, empty cache, measured in Chromium)`,
      recommendation: "Make the page load faster.", why: "Slow pages lose visitors.", benefit: "A faster page." });
  });
  return makeCategory("performance", checks, "Load time measured at mobile, tablet and desktop size.");
}
