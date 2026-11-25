/**
 * Client Word report: only confirmed issues with evidence, grouped (no duplicates), plain wording, priority order,
 * informational results never shown as issues, and at most 5 pages.
 */
import { describe, expect, it } from "vitest";
import { makeCategory, pass, fail, warn, notTested } from "@/lib/audit/common";
import type { AuditReport, Category, CategoryId, Check } from "@/lib/audit/types";
import { pageIssues, mergePageIssues, fileName } from "@/lib/report/client";
import { renderReport, singlePageModel, MAX_PAGES } from "@/lib/report/docx";

const URL1 = "https://example.com/";
function report(cats: Partial<Record<CategoryId, Check[]>>, extra: Partial<AuditReport> = {}): AuditReport {
  const categories: Category[] = (Object.entries(cats) as [CategoryId, Check[]][]).map(([id, cs]) => makeCategory(id, cs));
  return {
    submittedUrl: URL1, finalUrl: URL1, startedAt: "2026-11-18T10:00:00.000Z", timezone: "UTC", status: "COMPLETED", statusNote: "", access: { httpStatus: 200, redirects: [] },
    pageSummary: "", categories, h1List: [], headingOutline: [], perf: [], imageRows: [], spellingRows: [], screenshots: [], recommendations: [],
    limitations: { tested: [], notTested: [], tools: [], restrictions: [], unavailable: [] },
    counts: { total: 0, pass: 0, fail: 0, warning: 0, notTested: 0, na: 0, bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 } },
    score: { overall: null, message: "", method: [], categoryScores: [] }, ...extra,
  };
}
const layout = (type: string, vp: string, sel: string, sev: "High" | "Medium" | "Low" = "Medium", shot?: string): Check =>
  fail(`${type} — ${vp}`, sev, "Some text overlaps other text.", "browser", {
    evidence: `Screen size: ${vp}\nWhere on the page: Section "Our Services"\nDetails: ${sel} "Read more" overlaps another element. [${sel}]`,
    screenshots: shot ? [shot] : undefined, recommendation: "Move the overlapping text apart.",
  });

describe("client issues", () => {
  it("shows confirmed problems only: no passes, no informational PHP result, no unevidenced or heuristic results", () => {
    const r = report({
      seo: [pass("Page title exists", "ok", "source"), fail("Meta description exists", "Medium", "No description.", "source", { evidence: "No <meta name=\"description\"> tag." }),
        fail("Canonical URL exists", "Medium", "No canonical.", "source")], // no evidence → not confirmed
      h1: [fail("H1 exists", "High", "No H1.", "heuristic", { evidence: "guess" })], // a guess → not confirmed
      php: [warn("PHP version", "Low", "PHP version not publicly exposed.", "network", { evidence: "X-Powered-By hidden" })],
      performance: [notTested("Mobile Speed", "Not measured.")],
    });
    const issues = pageIssues(r);
    expect(issues.map((i) => i.title)).toEqual(["Page description is missing"]);
  });

  it("groups the same problem of the same element across screen sizes, but keeps different elements apart", () => {
    const r = report({ mobile: [
      layout("Overlapping text", "Mobile 375 × 812", "a.btn", "Medium", "m.png"),
      layout("Overlapping text", "Tablet 768 × 1024", "a.btn", "High", "t.png"),
      layout("Overlapping text", "Desktop 1366 × 768", "a.btn"),
      layout("Overlapping text", "Mobile 375 × 812", "p.intro"),
    ] });
    const issues = pageIssues(r);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({ title: "Text is overlapping", kind: "error", priority: "Medium", devices: ["Mobile", "Tablet", "Desktop"], where: ['the "Our Services" section'] });
    expect(issues[0].shots.map((s) => s.file)).toEqual(["m.png", "t.png"]);
    expect(issues[1].devices).toEqual(["Mobile"]);
  });

  it("combines the three page-speed results into one issue and words it simply", () => {
    const sp = (n: string, s: "FAIL" | "WARNING", sec: string) => ({ ...(s === "FAIL" ? fail : warn)(n, s === "FAIL" ? "High" : "Medium", `${sec} — the page loads slowly`, "measured", { actual: sec, evidence: `${URL1} · ${n}: ${sec}` }) });
    const issues = pageIssues(report({ performance: [sp("Mobile Speed", "WARNING", "4.1 sec"), sp("Tablet Speed", "FAIL", "6.0 sec"), pass("Desktop Speed", "2.0 sec", "measured")] }));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ title: "Page loads slowly", priority: "High", devices: ["Mobile", "Tablet"] });
    expect(issues[0].fix).toMatch(/Optimize large images/);
  });

  it("lists images by file name, never as a data URI; ignores a hidden spam-trap field saved by older results", () => {
    const r = report({
      images: [fail("Images with missing alt attribute", "High", "2 images have no description (alt text).", "browser", { evidence: "x" })],
      mobile: [fail("Form exceeds viewport — Mobile 375 × 812", "Medium", "A form is wider than the screen.", "browser", { evidence: "Screen size: Mobile 375 × 812\nDetails: input#hp (4px wide) extends beyond the 375px viewport. [input#hp]" })],
    }, { imageRows: [
      { no: 1, url: "https://example.com/wp-content/uploads/team-photo.jpg", alt: "(missing)", issue: "Missing alt attribute", suggested: "", status: "FAIL" },
      { no: 2, url: "(inline data URI)", alt: "(missing)", issue: "Missing alt attribute", suggested: "", status: "FAIL" },
    ] });
    const issues = pageIssues(r);
    expect(issues.map((i) => i.title)).toEqual(["Images are missing a description"]);
    expect(issues[0].items.map((i) => i.label)).toEqual(["team-photo.jpg", "Embedded image (no file name)"]);
    expect(issues[0].priority).toBe("Medium");
    expect(fileName("data:image/png;base64,AAAA")).toBe("Embedded image (no file name)");
  });

  it("merges the same issue across pages of a website into one issue listing the pages", () => {
    const a = pageIssues(report({ h1: [fail("H1 exists", "High", "No H1.", "browser", { evidence: "No <h1> element found on the page." })] }), "https://example.com/a");
    const b = pageIssues(report({ h1: [fail("H1 exists", "High", "No H1.", "browser", { evidence: "No <h1> element found on the page." })] }), "https://example.com/b");
    const merged = mergePageIssues([a, b]);
    expect(merged).toHaveLength(1);
    expect(merged[0].pages).toEqual(["https://example.com/a", "https://example.com/b"]);
  });
});

describe("errors, warnings and priority", () => {
  it("separates confirmed errors (FAIL) from observations (WARNING); a FAIL on any device makes the grouped issue an error", () => {
    const issues = pageIssues(report({
      seo: [warn("Canonical URL exists", "Medium", "No canonical.", "source", { evidence: "No <link rel=\"canonical\"> found." }),
        fail("Meta description exists", "Medium", "No description.", "source", { evidence: "No <meta name=\"description\"> tag." })],
      mobile: [
        { ...layout("Text clipping", "Mobile 375 × 812", "p.a"), status: "WARNING" as const, severity: "Low" as const },
        layout("Text clipping", "Tablet 768 × 1024", "p.a"),
        { ...layout("Overlapping text", "Mobile 375 × 812", "p.b"), status: "WARNING" as const, severity: "Low" as const },
      ],
    }));
    const kind = (t: string) => issues.filter((i) => i.title === t).map((i) => i.kind);
    expect(kind("Page description is missing")).toEqual(["error"]);
    expect(kind("Main address (canonical link) is not set")).toEqual(["warning"]);
    expect(kind("Some text is cut off")).toEqual(["error"]); // FAIL on tablet, WARNING on mobile → one error
    expect(kind("Text is overlapping")).toEqual(["warning"]);
  });

  it("sets priority from the evidence: blocked links High, a few pixels Low, measured load time decides speed", () => {
    const cut = (sel: string, px: number) => fail("Content cut off at screen edge — Mobile 375 × 812", "Medium", "x", "browser",
      { evidence: `Screen size: Mobile 375 × 812\nWhere on the page: Top of page\nDetails: ${sel} "Text" extends ${px}px beyond the right edge of the screen. [${sel}]` });
    const pr = (c: Check) => pageIssues(report({ mobile: [c] }))[0].priority;
    expect(pr(cut("a.more", 10))).toBe("High"); // a link that cannot be fully reached
    expect(pr(cut("p.intro", 5))).toBe("Low");
    expect(pr(cut("p.intro", 60))).toBe("Medium");
    const speed = (sec: string, st: "FAIL" | "WARNING") => pageIssues(report({ performance: [(st === "FAIL" ? fail : warn)("Mobile Speed", "High", `${sec} — slow`, "measured", { actual: sec, evidence: "Mobile 375 × 812: 1 ms" })] }))[0];
    expect(speed("4.2 sec", "WARNING")).toMatchObject({ kind: "warning", priority: "Medium" });
    expect(speed("8.0 sec", "FAIL")).toMatchObject({ kind: "error", priority: "High" });
  });
});

describe("Word report", () => {
  it("shows warnings only as Additional Observations and says 'No confirmed issues found.' when there are no errors", async () => {
    const r = report({ seo: [warn("Canonical URL exists", "Medium", "No canonical.", "source", { evidence: "No <link rel=\"canonical\"> found." })] });
    const out = await renderReport(singlePageModel(r));
    expect(out).toMatchObject({ errors: 0, warnings: 1, observations: 1 });
    const xml = (await import("@/lib/report/zip")).readZip(out.buffer).find((e) => e.name === "word/document.xml")!.data.toString("utf8");
    expect(xml).toContain("No confirmed issues found.");
    expect(xml).toContain("Additional Observations");
    expect(xml).toContain("Main address (canonical link) is not set");
    expect(xml).not.toContain("Issues to fix, in order of priority");
  });

  it("never shows an issue without evidence (a screenshot that no longer exists and no recorded text)", async () => {
    const r = report({ mobile: [fail("Overlapping text — Mobile 375 × 812", "Medium", "x", "browser", { screenshots: ["gone.png"] })] });
    const m = singlePageModel(r, "/nonexistent-dir");
    expect(m.issues).toHaveLength(1); // a confirmed check…
    expect((await renderReport(m)).errors).toBe(0); // …whose only evidence is missing is not reported
  });

  it("says 'No confirmed issues found.' on one page when nothing is wrong", async () => {
    const r = await renderReport(singlePageModel(report({ seo: [pass("Page title exists", "ok", "source")] })));
    expect(r.pages).toBe(1);
    expect(r.buffer.subarray(0, 2).toString()).toBe("PK");
  });

  it("never exceeds 5 pages, however many issues there are", async () => {
    const checks: Check[] = [];
    for (let i = 0; i < 150; i++) checks.push(layout(["Overlapping text", "Text clipping", "Content cut off at screen edge"][i % 3], ["Mobile 375 × 812", "Tablet 768 × 1024"][i % 2], `div.long-class-name-number-${i}`, i % 5 ? "Medium" : "High"));
    const r = report({ mobile: checks }, {
      imageRows: Array.from({ length: 100 }, (_, i) => ({ no: i + 1, url: `https://example.com/uploads/very-long-image-file-name-${i}.png`, alt: "(missing)", issue: "Missing alt attribute", suggested: "", status: "FAIL" as const })),
    });
    r.categories.push(makeCategory("images", [fail("Images with missing alt attribute", "High", "100 images have no description.", "browser", { evidence: "x" })]));
    const out = await renderReport(singlePageModel(r));
    expect(out.pages).toBeLessThanOrEqual(MAX_PAGES);
    expect(out.cards).toBeGreaterThan(5);
  });
});
