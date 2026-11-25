/**
 * Simple report (client-facing presentation): key checks, PASS / FAIL / WARNING / NOT TESTED / ERROR, one short sentence,
 * evidence and solution on every problem, nothing hidden, nothing upgraded.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { AuditReport, Category, CategoryId, Check } from "@/lib/audit/types";

let common: typeof import("@/lib/audit/common");
let simple: typeof import("@/lib/report/simple");
beforeAll(async () => {
  common = await import("@/lib/audit/common");
  simple = await import("@/lib/report/simple");
});

const URL1 = "https://example.com/about";
function report(cats: Partial<Record<CategoryId, Check[]>>, extra: Partial<AuditReport> = {}): AuditReport {
  const categories: Category[] = (Object.entries(cats) as [CategoryId, Check[]][]).map(([id, cs]) => common.makeCategory(id, cs));
  return {
    submittedUrl: URL1, finalUrl: URL1, startedAt: new Date().toISOString(), timezone: "UTC", status: "COMPLETED", statusNote: "", access: { httpStatus: 200, redirects: [] },
    pageSummary: "", categories, h1List: [], headingOutline: [], perf: [], imageRows: [], spellingRows: [], screenshots: [], recommendations: [],
    limitations: { tested: [], notTested: [], tools: [], restrictions: [], unavailable: [] },
    counts: { total: 0, pass: 0, fail: 0, warning: 0, notTested: 0, na: 0, bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 } },
    score: { overall: null, message: "", method: [], categoryScores: [] }, ...extra,
  };
}
const sec = (s: ReturnType<typeof simple.simpleReport>, k: string) => s.find((x) => x.key === k)!;
const row = (s: ReturnType<typeof simple.simpleReport>, k: string, check: string) => sec(s, k).rows.find((r) => r.check === check)!;

/** Every engine FAIL / WARNING check is the source of some problem row: nothing is hidden by the simple report. */
function expectNothingHidden(r: AuditReport) {
  const sections = simple.simpleReport(r);
  const shown = new Set(sections.flatMap((s) => s.rows.filter((x) => x.status === "FAIL" || x.status === "WARNING").flatMap((x) => x.sources)));
  for (const c of r.categories) if (!common.RETIRED_CATEGORIES.includes(c.id)) for (const k of c.checks) if (k.status === "FAIL" || k.status === "WARNING") expect(shown, `${c.id}: ${k.name}`).toContain(k.name);
}

describe("simple report", () => {
  it("shows a category whose checks ran but found nothing to check (no form, no gallery) as INFO, never NOT TESTED", () => {
    const na = (name: string, finding: string) => common.chk({ name, status: "NOT APPLICABLE", basis: "none", finding });
    const s = simple.simpleReport(report({ uiux: [na("Form button alignment", "No visible form with a submit button on its own row on this page."), na("Image size consistency", "No image gallery or grid (3 or more similar images) on this page.")] }));
    expect(sec(s, "uiux").status).toBe("INFO");
    expect(sec(s, "uiux").issues).toBe(0);
    expect(row(s, "uiux", "Form button alignment")).toMatchObject({ status: "INFO", result: expect.stringMatching(/^Not applicable: No visible form/) });
    // a check that genuinely could not run stays NOT TESTED
    const nt = simple.simpleReport(report({ uiux: [common.notTested("UI/UX visual checks", "The page could not be rendered in a browser.")] }));
    expect(sec(nt, "uiux").status).toBe("NOT TESTED");
  });

  it("explains every UI/UX row: what was checked, the page inspected and only the evidence the engine recorded", () => {
    const na = (name: string, finding: string, evidence?: string) => common.chk({ name, status: "NOT APPLICABLE", basis: "none", finding, evidence });
    const s = simple.simpleReport(report({ uiux: [
      na("Form button alignment", "No visible form with a submit button on its own row on this page.", "Desktop 1366 × 768: 1 form found in the page; none has a submit button on its own row below its fields. Not applicable: 1 in the header, menu or a search box.\nNo screenshot: there is no qualifying form on this page to capture."),
      // a result saved before inspection counts were recorded: explained, but no evidence is invented
      na("Image size consistency", "No image gallery or grid (3 or more similar images) on this page."),
    ] }));
    const f = row(s, "uiux", "Form button alignment");
    expect(f).toMatchObject({ status: "INFO", affected: URL1, solution: "No action needed. This check could not be applied because the page does not contain a qualifying form." });
    expect(f.checked).toMatch(/mobile, tablet and desktop/);
    expect(f.evidence).toEqual([expect.stringMatching(/^Desktop 1366 × 768: 1 form found/), "No screenshot: there is no qualifying form on this page to capture."]);
    const g = row(s, "uiux", "Image size consistency");
    expect(g).toMatchObject({ status: "INFO", affected: URL1, solution: "No action needed. This page does not contain a qualifying image gallery or grid." });
    expect(g.evidence).toBeUndefined();
    expect(g.screenshots).toBeUndefined();
    // NOT TESTED: the reason, never a pass
    const nt = sec(simple.simpleReport(report({ uiux: [common.notTested("UI/UX visual checks", "The page could not be rendered in a browser.")] })), "uiux").rows[0];
    expect(nt).toMatchObject({ status: "NOT TESTED", affected: URL1, evidence: ["Not tested: The page could not be rendered in a browser."] });
    // other sections are unchanged: no "what was checked" text outside UI/UX
    expect(simple.simpleReport(report({ h1: [common.pass("H1 exists", "H1 tag is present.", "source")] })).filter((x) => x.key !== "uiux").flatMap((x) => x.rows).every((r) => !r.checked)).toBe(true);
  });

  const full = () => report({
    seo: [
      common.pass("Page title exists", "ok", "source"),
      common.fail("Meta description exists", "High", "The page has no meta description.", "source", { evidence: 'No <meta name="description"> in the HTML.', recommendation: "Add a unique meta description describing this page." }),
      common.pass("Canonical URL exists", "ok", "source"),
      common.warn("Canonical points to this URL", "Medium", "The canonical URL points to a different URL than the tested page.", "source", { actual: "https://example.com/other", recommendation: "Make the canonical self-referencing." }),
      common.fail("Single canonical URL", "High", "2 canonical tags found; search engines may ignore all of them.", "source", { evidence: "https://example.com/a\nhttps://example.com/b", recommendation: "Keep exactly one canonical tag." }),
      common.warn("Structured data present", "Low", "No JSON-LD, microdata or RDFa structured data found.", "source", { recommendation: "Consider adding relevant schema.org markup (e.g. Organization, WebPage). It helps rich results." }),
    ],
    h1: [common.pass("H1 exists", "H1 tag is present.", "source")],
    images: [common.fail("Images with missing alt attribute", "High", "2 images have no description (alt text).", "browser", { evidence: "a.jpg\nb.jpg", recommendation: "Add alt." })],
    spelling: [common.fail("Spelling in body text", "Medium", "2 spelling mistake(s).", "source", { recommendation: "Correct: recieve → receive." })],
    // Technical Checks are no longer tested: a category left in an older saved report is never shown or counted
    technical: [common.fail("Broken internal links", "High", "8 of 9 internal link(s) are broken or unreachable.", "network", { recommendation: "Fix or remove the broken links." })],
    php: [common.notTested("PHP version detection", "PHP is used (WordPress site), but the server does not publish its PHP version.")],
    performance: ["Mobile Speed", "Tablet Speed", "Desktop Speed"].map((n) => common.pass(n, "2.4 sec", "measured", { actual: "2.4 sec" })),
    uiux: [common.notTested("Category evaluation", "Internal error while evaluating this category: boom")],
    mobile: [
      common.fail("Horizontal overflow — Mobile 375 × 812", "High", "Navigation menu overflows the screen width.", "browser", { evidence: "Selector: nav.main · 412px wide", recommendation: "Adjust the mobile navigation width.", screenshots: ["m1.png"] }),
      common.pass("Text clipping — Tablet 768 × 1024", "Not observed.", "browser"),
      common.notTested("Desktop baseline — Desktop 1366 × 768", "Not rendered."),
    ],
  }, {
    h1List: [{ text: "About Us", visible: true }],
    imageRows: [{ no: 1, url: "https://example.com/a.jpg", alt: "(missing)", issue: "Missing alt", suggested: "", status: "FAIL" }, { no: 2, url: "https://example.com/b.jpg", alt: "(missing)", issue: "Missing alt", suggested: "", status: "FAIL" }],
    imageCount: 3,
    spellingRows: [{ no: 1, incorrect: "recieve", correct: "receive", location: "Paragraph 2", context: "we recieve orders" }, { no: 2, incorrect: "recieve", correct: "receive", location: "Footer", context: "recieve news" }],
    php: { used: "Yes", version: null, versionLabel: "Not publicly detectable", explanation: "PHP is used (WordPress site), but the server does not publish its PHP version.", evidence: [{ source: "HTML source", value: "/wp-content/ paths", indicates: "WordPress site — WordPress runs on PHP (version not stated)" }], checkedUrl: URL1 },
  });

  it("shows the 10 sections in order with PASS, FAIL, WARNING, NOT TESTED, ERROR and INFO (no Content Quality or Technical Checks section)", () => {
    const s = simple.simpleReport(full());
    expect(s.map((x) => x.name)).toEqual(["SEO", "H1 Tag", "Image Alt Tags", "Spelling", "PHP Version", "Page Speed", "UI/UX", "Mobile View", "Tablet View", "Desktop View"]);
    expect(s.map((x) => [x.key, x.status])).toEqual([
      ["seo", "FAIL"], ["h1", "PASS"], ["images", "FAIL"], ["spelling", "FAIL"],
      ["php", "INFO"], ["performance", "PASS"], ["uiux", "ERROR"], ["mobile", "FAIL"], ["tablet", "PASS"], ["desktop", "NOT TESTED"],
    ]);
    expect(sec(s, "uiux").note).toMatch(/could not complete.*boom/);
    expect(JSON.stringify(s)).not.toMatch(/Technical Checks|Broken internal links/);
  });

  it("H1 shows only Present or Missing", () => {
    expect(sec(simple.simpleReport(full()), "h1").rows).toEqual([expect.objectContaining({ check: "H1 Tag", status: "PASS", result: "No issue found." })]);
    const missing = simple.simpleReport(report({ h1: [common.fail("H1 exists", "High", "The page has no main heading (H1).", "browser", { evidence: "No <h1> element found on the page.", recommendation: "Add one main heading to the page." })] }));
    expect(sec(missing, "h1").rows).toEqual([expect.objectContaining({ check: "H1 Tag", status: "FAIL", result: "The page has no main heading (H1).", solution: "Add one main heading to the page.", evidence: ["No <h1> element found on the page."] })]);
  });

  it("groups related checks into the key checks and keeps only the important rows", () => {
    const s = simple.simpleReport(full());
    // key checks, then other problems only (passing extras like "Semantic HTML structure" are left out)
    expect(sec(s, "seo").rows.map((r) => [r.check, r.status])).toEqual([
      ["Meta Title", "PASS"], ["Meta Description", "FAIL"], ["Canonical URL", "FAIL"], ["Structured Data", "WARNING"],
    ]);
    const canonical = row(s, "seo", "Canonical URL");
    expect(canonical.sources).toEqual(["Canonical URL exists", "Canonical points to this URL", "Single canonical URL"]);
    expect(canonical.evidence).toEqual(["Canonical points to this URL: Found: https://example.com/other", "Single canonical URL: https://example.com/a"]);
    // Open Graph tags are not tested: an Open Graph check (e.g. from an older saved report) never becomes a key SEO row
    expect(sec(s, "seo").rows.some((r) => /Open Graph/.test(r.check))).toBe(false);
    expect(sec(s, "seo").issues).toBe(3);
  });

  it("PASS rows say only 'No issue found.'; problems are one short sentence with evidence and solution", () => {
    const s = simple.simpleReport(full());
    expect(row(s, "seo", "Meta Title")).toMatchObject({ result: "No issue found.", solution: "No action needed." });
    expect(row(s, "seo", "Meta Title").evidence).toBeUndefined();
    expect(row(s, "seo", "Meta Description")).toMatchObject({
      status: "FAIL", severity: "High", result: "The page has no meta description.", solution: "Add a unique meta description describing this page.",
      affected: URL1, evidence: ['No <meta name="description"> in the HTML.'],
    });
    // "e.g." does not end a sentence; examples in parentheses are dropped; hedges are removed
    expect(row(s, "seo", "Structured Data").solution).toBe("Consider adding relevant schema.org markup.");
    expect(simple.oneSentence('The H1 "About" is generic. (Heuristic — please confirm.)')).toBe('The H1 "About" is generic.');
    // every problem row has evidence (or says it is unavailable — never invented) and a solution
    for (const x of s) for (const r of x.rows) if (r.status === "FAIL" || r.status === "WARNING") {
      expect(r.evidence!.length).toBeGreaterThan(0);
      expect(r.solution.length).toBeGreaterThan(3);
    }
    expect(row(s, "seo", "Structured Data").evidence).toEqual(["Evidence unavailable"]);
  });

  it("H1, images, spelling and PHP show the facts a website owner needs", () => {
    const s = simple.simpleReport(full());
    expect(sec(s, "h1").facts).toEqual([{ label: "H1 Text", value: "About Us" }]);
    expect(sec(s, "images").facts).toEqual([{ label: "Total images", value: "3" }, { label: "With alt text", value: "1" }, { label: "Missing alt text", value: "2" }]);
    expect(sec(s, "images").rows).toHaveLength(1);
    expect(row(s, "images", "Image Alt Tags")).toMatchObject({ status: "FAIL", result: "2 images have no description (alt text).", solution: "Add a short description (alt text) to these images.", evidence: ["https://example.com/a.jpg", "https://example.com/b.jpg"] });
    // one row per misspelt word, every place as evidence
    expect(sec(s, "spelling").rows).toEqual([expect.objectContaining({ status: "FAIL", result: 'Spelling mistake: "recieve".', solution: 'Correct "recieve" to "receive".', evidence: ['Paragraph 2: "…we recieve orders…"', 'Footer: "…recieve news…"'] })]);
    // a hidden PHP version is informational, never an issue
    expect(row(s, "php", "PHP Version")).toMatchObject({ status: "INFO", result: "PHP is used, but its version is not publicly exposed.", solution: "No action needed.", evidence: ["HTML source: /wp-content/ paths"] });
    expect(sec(s, "php")).toMatchObject({ issues: 0, facts: [{ label: "PHP version", value: "Exact version not confirmed" }] });
    const ver = simple.simpleReport(report({ php: [common.pass("PHP version detection", "PHP version detected: 8.2.15.", "network")] }, { php: { used: "Yes", version: "8.2.15", versionLabel: "8.2.15", explanation: "", evidence: [], checkedUrl: URL1 } }));
    expect(row(ver, "php", "PHP Version")).toMatchObject({ status: "PASS", result: "PHP version detected: 8.2.15." });
    const unknown = simple.simpleReport(report({ php: [common.notTested("PHP version detection", "Whether PHP is used is not publicly detectable.")] }, { php: { used: "Unknown", version: null, versionLabel: "Not publicly detectable", explanation: "", evidence: [], checkedUrl: URL1 } }));
    expect(sec(unknown, "php")).toMatchObject({ issues: 0, facts: [{ label: "PHP version", value: "Not publicly detectable" }] });
    expect(row(unknown, "php", "PHP Version")).toMatchObject({ status: "INFO", result: "PHP version could not be confirmed using public website responses.", solution: "No action needed." });
    // Case A: the response that revealed the version is the evidence
    const shown = simple.simpleReport(report({ php: [common.pass("PHP version detection", "PHP version detected: 8.2.15.", "network")] }, { php: { used: "Yes", version: "8.2.15", versionLabel: "8.2.15", explanation: "", checkedUrl: URL1,
      evidence: [{ source: "X-Powered-By header", value: "PHP/8.2.15", indicates: "PHP used, version 8.2.15 declared" }] } }));
    expect(row(shown, "php", "PHP Version")).toMatchObject({ status: "PASS", result: "PHP version detected: 8.2.15.", solution: "No action needed.", evidence: ["X-Powered-By header: PHP/8.2.15"] });
    // Case D: conflicting versions are reported, none is chosen
    const conflict = simple.simpleReport(report({ php: [common.notTested("PHP version detection", "Different PHP version information was found.")] }, { php: { used: "Yes", version: null, versionLabel: "Not confirmed (conflicting information)", explanation: "", checkedUrl: URL1, conflictingVersions: ["8.2.15", "7.4.33"],
      evidence: [{ source: "X-Powered-By header", value: "PHP/8.2.15", indicates: "PHP used, version 8.2.15 declared" }, { source: "X-Powered-By header (https://example.com/)", value: "PHP/7.4.33", indicates: "PHP used, version 7.4.33 declared" }] } }));
    expect(row(conflict, "php", "PHP Version")).toMatchObject({ status: "INFO", result: "Different PHP version information was found across accessible responses. The actual server version could not be confirmed.", solution: "Verify the PHP version in the hosting control panel." });
    expect(row(conflict, "php", "PHP Version").evidence).toHaveLength(2);
    expect(sec(conflict, "php")).toMatchObject({ issues: 0, facts: [{ label: "PHP version", value: "Not confirmed (conflicting information)" }] });
  });

  it("browser issues stay with their viewport, with the screenshot", () => {
    const s = simple.simpleReport(full());
    expect(sec(s, "mobile").rows).toEqual([expect.objectContaining({ check: "Horizontal overflow", status: "FAIL", result: "Navigation menu overflows the screen width.", solution: "Adjust the mobile navigation width.", screenshots: ["m1.png"] })]);
    expect(sec(s, "tablet").rows).toEqual([expect.objectContaining({ status: "PASS", result: "No issue found." })]);
    const fastUi = simple.simpleReport(report({ uiux: [common.notTested("UI/UX visual checks", "Not tested in Fast Website Scan: this check needs the page rendered in a browser (Chromium).")] }));
    expect(sec(fastUi, "uiux").rows).toEqual([expect.objectContaining({ status: "NOT TESTED", result: "Needs a browser test — run Deep Testing on this page." })]);
  });

  it("UI/UX shows only the requirement checks: form button alignment and image size consistency", () => {
    const btn = (vp: string, ok: boolean) => ok ? common.pass(`Form button alignment — ${vp}`, `All 1 form button(s) are center-aligned on ${vp}.`, "browser")
      : common.fail(`Form button alignment — ${vp}`, "Medium", `Form button is not center-aligned on ${vp.split(" ")[0].toLowerCase()} (${vp}).`, "browser",
        { evidence: `${URL1} · form "Enquire Now" · ${vp}: button input "Send Message" is 42px left of the form's centre`, recommendation: "Center-align the form button on mobile.", screenshots: [`${vp}.png`] });
    const vps = ["Mobile 320 × 568", "Mobile 375 × 812", "Mobile 390 × 844", "Tablet 768 × 1024", "Desktop 1366 × 768"];
    const bad = simple.simpleReport(report({ uiux: [...vps.map((v) => btn(v, !v.startsWith("Mobile"))),
      common.warn("Image size consistency", "Medium", "2 images have inconsistent displayed sizes in the same gallery.", "browser", { evidence: `${URL1} · Section "Our Work" (div.gallery): 6 images, most are 300×200px\nhttps://example.com/a.jpg — displayed 420×300px`, recommendation: "Use consistent image dimensions." })] }));
    expect(sec(bad, "uiux").rows.map((r) => [r.check, r.status, r.result, r.solution])).toEqual([
      ["Form button alignment", "FAIL", "Form button is not center-aligned on mobile.", "Center-align the form button on mobile."],
      ["Image size consistency", "WARNING", "2 images have inconsistent displayed sizes in the same gallery.", "Use consistent image dimensions."],
    ]);
    expect(row(bad, "uiux", "Form button alignment").evidence).toHaveLength(3); // one line per failing mobile viewport
    expect(row(bad, "uiux", "Form button alignment").screenshots).toEqual(["Mobile 320 × 568.png", "Mobile 375 × 812.png", "Mobile 390 × 844.png"]);
    expect(row(bad, "uiux", "Image size consistency").evidence).toContain("https://example.com/a.jpg — displayed 420×300px");
    const good = simple.simpleReport(report({ uiux: [...vps.map((v) => btn(v, true)), common.pass("Image size consistency", "Images in the same gallery have consistent displayed dimensions. 1 gallery/grid checked.", "browser")] }));
    expect(sec(good, "uiux").rows.map((r) => [r.check, r.status, r.result, r.solution])).toEqual([
      ["Form button alignment", "PASS", "All form buttons are center-aligned.", "No action needed."],
      ["Image size consistency", "PASS", "Images in the same gallery have consistent displayed dimensions.", "No action needed."],
    ]);
  });

  it("never hides a problem: every engine FAIL / WARNING appears in a row", () => {
    expectNothingHidden(full());
  });

  it("Page Speed shows only the three measured load times", () => {
    const r = full();
    const perf = r.categories.find((c) => c.id === "performance")!;
    expect(sec(simple.simpleReport(r), "performance").rows.map((x) => [x.check, x.status, x.result])).toEqual([
      ["Mobile Speed", "PASS", "2.4 sec"], ["Tablet Speed", "PASS", "2.4 sec"], ["Desktop Speed", "PASS", "2.4 sec"],
    ]);
    // a slow page: the time, said simply, with one simple solution
    perf.checks = [
      common.fail("Mobile Speed", "High", "6.2 sec — the page loads very slowly", "measured", { evidence: "6200 ms", recommendation: "Make the page load faster." }),
      common.warn("Tablet Speed", "Medium", "3.8 sec — the page loads slowly", "measured", { evidence: "3800 ms", recommendation: "Make the page load faster." }),
      common.notTested("Desktop Speed", "The page could not be opened at this screen size."),
    ];
    perf.status = "FAIL";
    const slow = sec(simple.simpleReport(r), "performance");
    expect(slow).toMatchObject({ status: "FAIL", issues: 2 });
    expect(slow.rows.map((x) => [x.check, x.status, x.result, x.solution])).toEqual([
      ["Mobile Speed", "FAIL", "6.2 sec — the page loads very slowly", "Make the page load faster."],
      ["Tablet Speed", "WARNING", "3.8 sec — the page loads slowly", "Make the page load faster."],
      ["Desktop Speed", "NOT TESTED", "The page could not be opened at this screen size.", "—"],
    ]);
    // a report saved earlier with individual speed metrics shows none of them, and is never upgraded to PASS
    perf.checks = [common.fail("Largest Contentful Paint (LCP)", "High", "Outside the 'good' threshold.", "measured"), common.pass("Time to First Byte (TTFB)", "120 ms", "network")];
    const old = sec(simple.simpleReport(r), "performance");
    expect(old.status).toBe("NOT TESTED");
    expect(JSON.stringify(old)).not.toMatch(/LCP|TTFB|Lighthouse|Contentful/);
  });

  it("the same layout problem at several screen sizes is one row with each size's evidence and screenshot", () => {
    const cut = (vp: string) => common.fail(`Content cut off at screen edge — ${vp}`, "Medium", "An embedded item is cut off at the edge of the screen.", "browser",
      { evidence: `Screen size: ${vp}\nDetails: iframe "reCAPTCHA" extends 186px [iframe]`, recommendation: "Make it fit inside the screen.", screenshots: [`${vp}.png`] });
    const s = simple.simpleReport(report({ mobile: [cut("Mobile 320 × 568"), cut("Mobile 375 × 812"), cut("Mobile 390 × 844")] }));
    expect(sec(s, "mobile").rows).toHaveLength(1);
    expect(sec(s, "mobile").rows[0]).toMatchObject({ status: "FAIL", result: "An embedded item is cut off at the edge of the screen.", solution: "Make it fit inside the screen.",
      screenshots: ["Mobile 320 × 568.png", "Mobile 375 × 812.png", "Mobile 390 × 844.png"] });
    expect(sec(s, "mobile").rows[0].evidence).toEqual(expect.arrayContaining(["Screen size: Mobile 320 × 568", "Screen size: Mobile 390 × 844"]));
    expect(sec(s, "mobile").issues).toBe(1);
  });

  it("shows uncertain spellings as separate SUGGESTION rows (LOW), never FAIL and never counted; definite ones stay FAIL", () => {
    const pass = common.pass("Spelling in headings", "No spelling mistakes found.", "browser");
    const sugg = { no: 1, incorrect: "Manish", correct: "—", location: "Section \"Testimonials\" (H6)", context: "Manish Menon", kind: "suggestion" as const };
    const only = simple.simpleReport(report({ spelling: [pass] }, { spellingRows: [sugg] }));
    const sp = sec(only, "spelling");
    expect(sp.status).toBe("PASS");
    expect(sp.issues).toBe(0);
    expect(sp.rows.map((r) => [r.status, r.severity])).toEqual([["PASS", undefined], ["SUGGESTION", "Low"]]);
    expect(sp.rows[1].solution).not.toMatch(/mannish/i); // no guessed correction for a possible name
    const mixed = simple.simpleReport(report({ spelling: [common.fail("Spelling in body text (paragraphs and other visible text)", "Medium", "1 spelling mistake(s).", "browser", { evidence: "x" })] },
      { spellingRows: [{ no: 1, incorrect: "recieve", correct: "receive", location: "Body", context: "recieve", kind: "error" }, sugg] }));
    expect(sec(mixed, "spelling").rows.map((r) => r.status)).toEqual(["FAIL", "SUGGESTION"]);
    expect(sec(mixed, "spelling").issues).toBe(1);
  });

  it("counts issue rows per section", () => {
    const counts = simple.issueCounts(simple.simpleReport(full()));
    expect(counts.bySection).toMatchObject({ seo: 3, h1: 0, images: 1, spelling: 1, php: 0, mobile: 1, tablet: 0 });
    expect(counts.bySection.technical).toBeUndefined();
    expect(counts.total).toBe(6);
  });
});
