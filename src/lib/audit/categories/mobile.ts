import { chk, makeCategory, notTested, pass } from "../common";
import type { ViewportResult } from "../collect";
import type { Category, Check } from "../types";
import { issueToCheck } from "./uiux";

const TYPES: [string, string][] = [
  ["Horizontal overflow", "Horizontal overflow"],
  ["Text clipping", "Text clipping"],
  ["Overlapping text", "Overlapping elements (text)"],
  ["Overlapping elements", "Overlapping elements (controls)"],
  ["Images beyond viewport", "Images extending beyond the viewport"],
  ["Content cut off at screen edge", "Content cut off at screen edge"],
  ["Responsive navigation", "Responsive navigation"],
  ["Form exceeds viewport", "Forms exceeding viewport width"],
  ["Text readability", "Text readability (font size)"],
  ["Fixed element covering content", "Fixed-position elements covering content"],
  ["Broken image", "Broken images"],
  ["Image overflows container", "Images overflowing their container"],
];

export function mobileCategory(vps: ViewportResult[]): Category {
  const checks: Check[] = [];
  const small = vps.filter((v) => v.w < 1000);
  const desktop = vps.find((v) => v.w >= 1000);
  // desktop layout defects are reported here too (Desktop View), next to the same checks at mobile and tablet sizes
  for (const vp of desktop ? [...small, desktop] : small) {
    if (!vp.rendered) { checks.push(notTested(`All responsive checks — ${vp.label}`, `The page was NOT rendered at this viewport: ${(vp.error || "unknown error").replace(/\.+$/, "")}.`)); continue; }
    for (const [type, label] of TYPES) {
      const iss = vp.issues.filter((i) => i.type === type);
      if (iss.length) iss.forEach((i) => checks.push(issueToCheck(i, vp.label)));
      else if (vp.passed.includes(type)) checks.push(pass(`${label} — ${vp.label}`, "Not observed when rendered at this viewport.", "browser"));
      else if (type === "Responsive navigation" && vp.nav && !vp.nav.applicable) checks.push(chk({ name: `${label} — ${vp.label}`, status: "NOT APPLICABLE", basis: "none", finding: "The page has no <nav> menu with 2+ links." }));
    }
  }
  const renderedCount = small.filter((v) => v.rendered).length;
  return makeCategory("mobile", checks, `Rendered at ${renderedCount} of ${small.length} mobile/tablet viewports${desktop?.rendered ? " plus desktop 1366 × 768" : ""}.`);
}
