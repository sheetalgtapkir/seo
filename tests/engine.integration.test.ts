/**
 * Integration tests: run the real audit engine (Chromium) against the local fixture site.
 * Private-network protection is disabled ONLY inside this test process so localhost can be used.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import type { Server } from "node:http";

process.env.ALLOW_PRIVATE_NETWORK_FOR_TESTING = "true";

let server: Server;
let runAudit: typeof import("@/lib/audit/engine").runAudit;
let buildDocx: typeof import("@/lib/report/docx").buildDocx;
const BASE = "http://127.0.0.1:4611";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "qa-test-"));

beforeAll(async () => {
  const { start } = await import("./fixtures/server.mjs");
  server = await start(4611);
  ({ runAudit } = await import("@/lib/audit/engine"));
  ({ buildDocx } = await import("@/lib/report/docx"));
}, 60000);
afterAll(() => server?.close());

describe("audit engine", () => {
  it("audits a page with known problems and reports them with evidence", async () => {
    const r = await runAudit(`${BASE}/bad.html`, tmp(), () => {});
    expect(r.submittedUrl).toBe(`${BASE}/bad.html`);
    const all = r.categories.flatMap((c) => c.checks);
    const find = (re: RegExp) => all.filter((c) => re.test(c.name));
    expect(find(/^Images with missing alt attribute$/)[0].status).toBe("FAIL");
    expect(r.spellingRows.map((s) => s.incorrect)).toEqual(expect.arrayContaining(["experiance", "recieve"]));
    expect(find(/^Horizontal overflow — Mobile 375/)[0].status).toBe("FAIL");
    expect(find(/^Overlapping text — Desktop/)[0].screenshots?.length).toBe(1);
    // bad.html has two H1 tags (one hidden) → H1 fails; checks outside the requested scope are never generated
    expect(r.categories.find((c) => c.id === "h1")!.checks.map((c) => [c.name, c.status])).toEqual([["H1 exists", "FAIL"]]);
    expect(r.categories.find((c) => c.id === "images")!.checks.map((c) => c.name)).toEqual(["Images with missing alt attribute"]);
    expect(r.imageRows.every((x) => x.alt === "(missing)")).toBe(true);
    expect(r.imageCount).toBeGreaterThan(r.imageRows.length);
    expect(r.categories.map((c) => c.id)).not.toContain("content");
    const removed = /hierarch|heading elements|H1 is |Single H1|Content readability|Content is clear and readable|Flesch|Image dimensions|image dimensions|Excessively large images|Image loading and sizes|Lazy loading of images|Image SEO|Placeholder text|Content provides|Trust and credibility|call-to-action|typography|button styling|Elements hidden on small|Responsive layout changes|Potential performance bottlenecks|Visual hierarchy|URL structure|Semantic HTML|Twitter Card|Security-related|Basic accessibility|Links and button|Page title length|Meta description length|Open Graph/i;
    expect(all.filter((c) => removed.test(c.name) || /Flesch|reading ease/i.test(c.finding)).map((c) => c.name)).toEqual([]);
    // each check name appears once per page (no duplicate results)
    const names = all.map((c) => c.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    expect(find(/^Canonical points to this URL$/)[0].status).toBe("WARNING");
    expect(find(/^Structured data$/)[0].status).toBe("FAIL");
    // no Technical Checks category and none of the generic UI/UX observations (contrast, labels, field sizes, accessibility…)
    expect(r.categories.map((c) => c.id)).not.toContain("technical");
    const generic = /^(Broken internal links|HTTP response status|Console errors|Insufficient colour contrast|Buttons\/links without a recognisable name|Other visible accessibility concerns|Form label clarity|Form field visibility|Required field indicators|Navigation visibility and usability|Footer layout|Unusual whitespace|Text that is difficult to read)/;
    expect(all.filter((c) => generic.test(c.name)).map((c) => c.name)).toEqual([]);
    // every FAIL/WARNING carries a severity and an explanation
    for (const c of all.filter((x) => x.status === "FAIL" || x.status === "WARNING")) {
      expect(c.severity).toBeTruthy();
      expect(c.finding.length).toBeGreaterThan(5);
    }
    // page speed: exactly the three measured load times, in seconds; no Lighthouse metrics
    const speed = r.categories.find((c) => c.id === "performance")!.checks;
    expect(speed.map((c) => c.name)).toEqual(["Mobile Speed", "Tablet Speed", "Desktop Speed"]);
    for (const c of speed) {
      expect(c.basis, c.name).toBe("measured");
      expect(c.finding, c.name).toMatch(/^\d+\.\d sec\b/);
      expect(c.evidence, c.name).toMatch(/\d+ ms from opening the page until it had fully loaded/);
    }
    expect(r.perf).toEqual([]);
    expect(all.filter((c) => /Lighthouse|Contentful|Blocking Time|Speed Index|TTFB|transfer size|network requests|tap/i.test(c.name)).map((c) => c.name)).toEqual([]);
    // the main sentence of every visual problem is plain language: technical details only in the evidence
    for (const c of all.filter((x) => (x.status === "FAIL" || x.status === "WARNING") && x.basis === "browser")) {
      expect(c.finding, c.name).not.toMatch(/#|wpcf7|selector|z-index|viewport|\d+px|<|>/i);
    }
    expect(r.score.overall).not.toBeNull();
    expect(r.status).toBe("COMPLETED");
  }, 300000);

  it("passes a clean page without inventing problems", async () => {
    const r = await runAudit(`${BASE}/good.html`, tmp(), () => {});
    expect(r.spellingRows).toEqual([]);
    const all = r.categories.flatMap((c) => c.checks);
    expect(all.filter((c) => c.status === "FAIL" && c.basis === "browser" && /—/.test(c.name))).toEqual([]);
    expect(r.h1List).toEqual([{ text: "About Demo Hosting", visible: true }]);
    expect(r.imageRows).toEqual([]);
  }, 300000);

  it("reports HTTP errors as access limitations and does not fabricate results", async () => {
    const r = await runAudit(`${BASE}/forbidden`, tmp(), () => {});
    expect(r.access.httpStatus).toBe(403);
    expect(r.limitations.restrictions.join(" ")).toContain("HTTP 403");
    expect(r.perf.every((p) => !p.ok)).toBe(true);
    expect(r.categories.map((c) => c.id)).not.toContain("technical");
    // a 403 without PHP headers must never be reported as "PHP not used", and is not an issue either
    expect(r.php).toMatchObject({ used: "Unknown", httpStatus: 403 });
    expect(r.categories.find((c) => c.id === "php")!.status).toBe("NOT TESTED");
  }, 300000);

  it("detects PHP only from explicit header evidence over real HTTP", async () => {
    const { collectHttp } = await import("@/lib/audit/collect");
    const { phpCategory } = await import("@/lib/audit/categories/php");
    const detect = async (p: string) => {
      const raw = { submittedUrl: `${BASE}${p}`, jobDir: "", net: [], consoleErrors: [], consoleWarnings: [], pageErrors: [], viewports: [], guard: { blocked: [], privateResponses: [] }, screenshots: [] };
      await collectHttp(raw, () => {});
      return phpCategory(raw);
    };
    const v = await detect("/php-version");
    expect(v.php).toMatchObject({ used: "Yes", version: "8.2.15" });
    expect(v.cat.status).toBe("PASS");
    // Express + PHPSESSID are indicators only — never "Yes" or "No"
    const ind = await detect("/php-indicators");
    expect(ind.php).toMatchObject({ used: "Unknown", versionLabel: "Not publicly detectable" });
    expect(ind.cat.status).toBe("NOT TESTED");
  });

  it("UI/UX checks the manual-testing requirements: form button alignment at every size and image size consistency per gallery", async () => {
    const dir = tmp();
    const r = await runAudit(`${BASE}/uiux.html`, dir, () => {});
    const ui = r.categories.find((c) => c.id === "uiux")!;
    const buttons = ui.checks.filter((c) => c.name.startsWith("Form button alignment"));
    // one result per viewport: mobile 320/375/390, tablet 768, desktop 1366
    expect(buttons.map((c) => c.name.replace("Form button alignment — ", ""))).toEqual(["Mobile 320 × 568", "Mobile 375 × 812", "Mobile 390 × 844", "Tablet 768 × 1024", "Desktop 1366 × 768"]);
    for (const c of buttons) {
      expect(c.status, c.name).toBe("FAIL");
      // only the left-aligned "Enquire Now" form is reported: the centred form passes and the inline newsletter form is not a centring case
      expect(c.evidence).toContain(`${BASE}/uiux.html · form "Enquire Now"`);
      expect(c.evidence).not.toMatch(/Get a Free Quote|Subscribe/);
      expect(c.screenshots!.length).toBe(1);
      expect(fs.existsSync(path.join(dir, c.screenshots![0]))).toBe(true);
    }
    const img = ui.checks.find((c) => c.name === "Image size consistency")!;
    expect(img).toMatchObject({ status: "WARNING", finding: "1 image is a different size from the other images in the same gallery." });
    expect(img.evidence).toMatch(/4 images, most are 200×150px/);
    expect(img.evidence).toMatch(/IMG_1234\.jpg — displayed 260×200px/);
    // the separate, even "Materials" grid is not compared with the gallery
    expect(img.evidence).not.toMatch(/\?m=/);
    expect(ui.checks.map((c) => c.name.replace(/ — .*/, "")).filter((n, i, a) => a.indexOf(n) === i)).toEqual(["Form button alignment", "Image size consistency"]);
    // the page without forms or galleries: UI/UX is not applicable, never an invented problem
    const good = await runAudit(`${BASE}/good.html`, tmp(), () => {});
    expect(good.categories.find((c) => c.id === "uiux")!.status).toBe("NOT APPLICABLE");
  }, 300000);

  it("UI/UX results carry the real inspection evidence for every status, in the simple report shown by both testing modes", async () => {
    const { simpleReport } = await import("@/lib/report/simple");
    const uiRows = (r: Awaited<ReturnType<typeof runAudit>>) => simpleReport(r).find((s) => s.key === "uiux")!.rows;
    const rowOf = (rows: ReturnType<typeof uiRows>, check: string) => rows.find((x) => x.check === check)!;

    // 1 + 3: no qualifying form, no qualifying gallery → INFO, explained with what the browser actually inspected
    const none = uiRows(await runAudit(`${BASE}/good.html`, tmp(), () => {}));
    const nf = rowOf(none, "Form button alignment");
    expect(nf).toMatchObject({ status: "INFO", affected: `${BASE}/good.html`, solution: "No action needed. This check could not be applied because the page does not contain a qualifying form." });
    expect(nf.checked).toMatch(/submit button on its own row/);
    expect(nf.evidence!.join("\n")).toMatch(/Mobile 320 × 568, .*Desktop 1366 × 768: No form was found in the page\./);
    expect(nf.evidence).toContain("No screenshot: there is no qualifying form on this page to capture.");
    expect(nf.screenshots ?? []).toEqual([]);
    const ng = rowOf(none, "Image size consistency");
    expect(ng).toMatchObject({ status: "INFO", solution: "No action needed. This page does not contain a qualifying image gallery or grid." });
    // good.html: 1 content image, none in a gallery
    expect(ng.evidence!.join("\n")).toMatch(/Desktop 1366 × 768: 1 image found in the page; 1 content image compared; none of them form a set of 3 or more/);

    // 2 + 4: a qualifying centred form and an even gallery → PASS with the measured evidence; the inline newsletter form is listed as not applicable
    const ok = uiRows(await runAudit(`${BASE}/uiux-pass.html`, tmp(), () => {}));
    const pf = rowOf(ok, "Form button alignment");
    expect(pf.status).toBe("PASS");
    expect(pf.evidence!.join("\n")).toMatch(/2 forms found in the page; 1 measured\. Not applicable: 1 with the button beside a field/);
    expect(pf.evidence!.join("\n")).toMatch(/Desktop 1366 × 768 · form "Get a Free Quote": button .* is centred \(\d+px from the form's centre\)/);
    const pg = rowOf(ok, "Image size consistency");
    expect(pg.status).toBe("PASS");
    expect(pg.evidence!.join("\n")).toMatch(/3 images, all shown at about 200×150px/);

    // 5: actual UI/UX issues → FAIL / WARNING keep the problem evidence and a real screenshot
    const dir = tmp();
    const bad = uiRows(await runAudit(`${BASE}/uiux.html`, dir, () => {}));
    const bf = rowOf(bad, "Form button alignment");
    expect(bf.status).toBe("FAIL");
    expect(bf.checked).toBeTruthy();
    expect(bf.evidence!.join("\n")).toContain(`${BASE}/uiux.html · form "Enquire Now"`);
    expect(bf.screenshots!.length).toBeGreaterThan(0);
    for (const f of bf.screenshots!) expect(fs.existsSync(path.join(dir, f))).toBe(true);
    expect(rowOf(bad, "Image size consistency")).toMatchObject({ status: "WARNING", evidence: expect.arrayContaining([expect.stringMatching(/IMG_1234\.jpg — displayed 260×200px/)]) });

    // 6: the page cannot be rendered → NOT TESTED with the reason, never a pass, no invented evidence
    const nt = uiRows(await runAudit("http://127.0.0.1:1/", tmp(), () => {}));
    expect(nt).toHaveLength(1);
    expect(nt[0]).toMatchObject({ status: "NOT TESTED", affected: "http://127.0.0.1:1/" });
    expect(nt[0].checked).toBeTruthy();
    expect(nt[0].evidence!.every((l) => /^Not tested/.test(l))).toBe(true);
    expect(nt[0].screenshots ?? []).toEqual([]);
  }, 600000);

  it("handles unreachable URLs gracefully", async () => {
    const r = await runAudit("http://127.0.0.1:1/", tmp(), () => {});
    expect(r.status).toBe("FAILED");
    expect(r.statusNote).toMatch(/could not be tested/i);
    expect(r.categories).toHaveLength(8);
    expect(r.php).toMatchObject({ used: "Unknown", versionLabel: "Not publicly detectable" });
    expect(r.categories.find((c) => c.id === "php")!.status).toBe("NOT TESTED");
    expect(r.categories.find((c) => c.id === "uiux")!.status).toBe("NOT TESTED");
    expect(r.score.overall).toBeNull();
  }, 300000);

  it("generates a valid Word document containing the submitted URL", async () => {
    const dir = tmp();
    const r = await runAudit(`${BASE}/bad.html`, dir, () => {});
    const buf = await buildDocx(r, dir);
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    // read the DOCX in memory (cross-platform; no external `unzip`)
    const zip = await JSZip.loadAsync(buf);
    const entry = zip.file("word/document.xml");
    expect(entry, "word/document.xml").toBeTruthy();
    const xml = await entry!.async("string");
    expect(xml).toContain(`${BASE}/bad.html`);
    // the short client report: a summary page, the confirmed issues in order, then one card per issue with evidence
    for (const h of ["Website Test Report", "Testing date", "Single Page", "Overall score", "Confirmed issues", "High priority", "Issues to fix, in order of priority", "Issue details", "What is wrong", "How to fix", "An image is missing a description", "team.jpg"]) {
      expect(xml, h).toContain(h);
    }
    // never passes, the old long sections, internal identifiers or data URIs
    for (const gone of ["PASS", "No issue found", "Executive Summary", "Improvement Recommendations", "Technical Checks", "Lighthouse", "Testing Limitations", "Scoring methodology", "data:image", "inline data URI"]) expect(xml, gone).not.toContain(gone);
    const { renderReport, singlePageModel, MAX_PAGES } = await import("@/lib/report/docx");
    expect((await renderReport(singlePageModel(r, dir))).pages).toBeLessThanOrEqual(MAX_PAGES);
    expect(Object.keys(zip.files).some((n) => /^word\/media\/.*\.png$/.test(n)), "word/media/*.png").toBe(true);
  }, 300000);
});
