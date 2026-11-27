/**
 * Broken internal links (HTTP 404): the real audit engine (Chromium) against a fixture page with a footer link that
 * answers 404 (linked twice), working internal links, an external link, a link that times out, a 403 and a 500.
 * Private-network protection is disabled ONLY inside this test process so localhost can be used.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";

process.env.ALLOW_PRIVATE_NETWORK_FOR_TESTING = "true";

let server: Server;
const BASE = "http://127.0.0.1:4631";
const requested: string[] = [];

beforeAll(async () => {
  const { start } = await import("./fixtures/server.mjs");
  server = await start(4631, (_m: string, p: string) => requested.push(p));
}, 60000);
afterAll(() => { server?.closeAllConnections?.(); server?.close(); });

describe("internal link targets", () => {
  it("keeps internal http(s) links once per URL and leaves out external, self and non-web links", async () => {
    const { internalLinkTargets } = await import("@/lib/audit/links");
    const l = (href: string, text = "x", visible = true, section = "Footer") => ({ href, raw: href, text, rel: "", target: "", visible, section, sel: "a" });
    const t = internalLinkTargets([
      l("https://site.test/a", "A hidden", false), l("https://site.test/a#x", "A"), l("https://www.site.test/b"), l("https://other.test/c"),
      l("https://site.test/page#top"), l("mailto:a@site.test"), l("tel:123"), l("javascript:void(0)"), l("https://blog.site.test/d"),
    ], "https://site.test/page");
    expect(t.map((x) => [x.url, x.text])).toEqual([["https://site.test/a", "A"], ["https://www.site.test/b", "x"]]);
  });
});

describe("broken internal link detection", () => {
  it("reports only the verified internal 404 link, with its text, URL and a screenshot", async () => {
    const { runAudit } = await import("@/lib/audit/engine");
    const { simpleReport } = await import("@/lib/report/simple");
    const { pageIssues } = await import("@/lib/report/client");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-links-"));
    const r = await runAudit(`${BASE}/links.html`, dir, () => {});
    const seo = r.categories.find((c) => c.id === "seo")!;
    const broken = seo.checks.filter((c) => /^Broken internal link/.test(c.name));

    // exactly one issue: the footer "Sitemap" link (linked twice, reported once)
    expect(broken).toHaveLength(1);
    const b = broken[0];
    expect(b.name).toBe("Broken internal link (/sitemap-missing)");
    expect(b.status).toBe("FAIL");
    expect(b.finding).toBe('Footer link "Sitemap" returns a 404 error; the linked page could not be found.');
    expect(b.recommendation).toBe("Fix the Sitemap link by updating its URL to the correct working page or restoring the missing page.");
    expect(b.evidence).toContain(`Broken URL: ${BASE}/sitemap-missing (HTTP 404 Not Found)`);
    expect(b.evidence).toContain('Link text: "Sitemap"');
    // the 404 was confirmed by a second request
    expect(requested.filter((p) => p === "/sitemap-missing").length).toBeGreaterThanOrEqual(2);

    // screenshot of the link on the page, outlined in red
    expect(b.screenshots).toHaveLength(1);
    const file = path.join(dir, b.screenshots![0]);
    expect(fs.statSync(file).size).toBeGreaterThan(1000);
    const shot = r.screenshots.find((s) => s.file === b.screenshots![0])!;
    expect(shot.caption).toContain('Footer link "Sitemap"');
    expect(shot.caption).toContain(`${BASE}/sitemap-missing`);

    // the timeout, the 403, the 500, the working links and the external link are not reported
    const text = JSON.stringify(seo.checks);
    for (const u of ["/hang", "/forbidden", "/error", "/good.html", "external.invalid"]) expect(text).not.toContain(u);

    // existing report structure: SEO section row and client issue with the screenshot
    const sec = simpleReport(r).find((s) => s.key === "seo")!;
    expect(sec.status).toBe("FAIL");
    const row = sec.rows.find((x) => x.check === b.name)!;
    expect(row.result).toBe(b.finding);
    expect(row.solution).toBe(b.recommendation);
    expect(row.screenshots).toEqual(b.screenshots);
    const issue = pageIssues(r, undefined, dir).find((i) => i.area === "SEO" && i.title === b.name)!;
    expect(issue.kind).toBe("error");
    expect(issue.shots.map((s) => s.file)).toEqual(b.screenshots);
  }, 300000);
});
