/** H1 Tag: exactly one H1 passes; two or more H1 tags fail with the count, the H1 text and the solution; none keeps the missing-H1 fail. */
import { describe, expect, it } from "vitest";
import { h1Category } from "@/lib/audit/categories/h1";
import { makeCategory } from "@/lib/audit/common";
import { simpleReport } from "@/lib/report/simple";
import type { Raw } from "@/lib/audit/collect";
import type { AuditReport } from "@/lib/audit/types";

const SOLUTION = "Remove the extra H1 heading(s) and keep only one H1 heading on the page.";
const raw = (h1s: string[]) => ({ dom: { headings: h1s.map((text, i) => ({ level: 1, text, visible: true, sel: `h1:nth-of-type(${i + 1})` })) } }) as unknown as Raw;

function h1Row(h1s: string[]) {
  const { cat } = h1Category(raw(h1s));
  const r = {
    submittedUrl: "https://example.com/", finalUrl: "https://example.com/", startedAt: new Date().toISOString(), timezone: "UTC", status: "COMPLETED", statusNote: "", access: { httpStatus: 200, redirects: [] },
    pageSummary: "", categories: [makeCategory("h1", cat.checks)], h1List: [], headingOutline: [], perf: [], imageRows: [], spellingRows: [], screenshots: [], recommendations: [],
    limitations: { tested: [], notTested: [], tools: [], restrictions: [], unavailable: [] },
    counts: { total: 0, pass: 0, fail: 0, warning: 0, notTested: 0, na: 0, bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 } },
    score: { overall: null, message: "", method: [], categoryScores: [] },
  } as AuditReport;
  return simpleReport(r).find((s) => s.key === "h1")!.rows;
}

describe("H1 Tag", () => {
  it("one H1 → PASS", () => {
    expect(h1Row(["About Us"])).toEqual([expect.objectContaining({ check: "H1 Tag", status: "PASS", result: "No issue found.", solution: "No action needed." })]);
  });

  it("two H1 tags → FAIL with count, H1 text and solution", () => {
    expect(h1Row(["About Us", "Our Team"])).toEqual([expect.objectContaining({
      check: "H1 Tag", status: "FAIL", result: "2 H1 tags found on the page.", solution: SOLUTION, evidence: ['H1 1: "About Us"', 'H1 2: "Our Team"'],
    })]);
  });

  it("three H1 tags → FAIL with count, H1 text and solution", () => {
    expect(h1Row(["About Us", "Our Team", "Contact"])).toEqual([expect.objectContaining({
      check: "H1 Tag", status: "FAIL", result: "3 H1 tags found on the page.", solution: SOLUTION, evidence: ['H1 1: "About Us"', 'H1 2: "Our Team"', 'H1 3: "Contact"'],
    })]);
  });

  it("no H1 → existing missing-H1 FAIL", () => {
    expect(h1Row([])).toEqual([expect.objectContaining({
      check: "H1 Tag", status: "FAIL", result: "The page has no main heading (H1).", solution: "Add one main heading to the page.", evidence: ["No <h1> element found on the page."],
    })]);
  });
});
