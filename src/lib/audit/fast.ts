/**
 * Fast Website Scan: lightweight audit of one page from a single HTTP response — no Chromium.
 *
 * One GET of the page (SSRF-guarded safeFetch, redirects followed only within the website, size/time limited,
 * non-HTML bodies not downloaded) is parsed once with cheerio into the same data structure the rendered audit uses,
 * and the EXISTING category builders run on it (SEO, H1, image alt, spelling, PHP).
 *
 * Checks that need a rendered page (page load times, layout, viewports, form buttons, galleries) are reported as
 * NOT TESTED with the reason — never as PASS.
 */
import { config } from "../config";
import { safeFetch, type SafeFetchOptions, type SafeResponse } from "../security/safeFetch";
import { BlockedTargetError } from "../security/url";
import { inScope, safeDisplayUrl } from "../site/urls";
import type { Raw } from "./collect";
import { makeCategory, notTested, trunc } from "./common";
import { AuditAbortedError } from "./engine";
import { h1Category } from "./categories/h1";
import { imageCategory } from "./categories/images";
import { performanceCategory } from "./categories/performance";
import { phpCategory } from "./categories/php";
import { parseMeta, seoCategory } from "./categories/seo";
import { spellingCategory } from "./categories/spelling";
import { buildRecommendations, computeScore } from "./scoring";
import { detectChallenge, sourceDom } from "./sourceDom";
import type { AuditReport, Category, CategoryId, Check, Progress, Severity } from "./types";

export const FAST_NOT_TESTED = "Not tested in Fast Website Scan: this check needs the page rendered in a browser (Chromium). Run Deep Testing on this page to test it.";

const ORDER: CategoryId[] = ["seo", "h1", "performance", "uiux", "mobile", "spelling", "images", "php"];

/** State shared by all pages of one Fast Scan job. */
export interface FastScanContext {
  /** The website being scanned: redirects are followed only within it. */
  site: URL;
  fetcher: (url: string, opts: SafeFetchOptions) => Promise<SafeResponse>;
  stats: { pageFetches: number; browserLaunches: 0 };
}

export function fastScanContext(site: string | URL, opts: Partial<Omit<FastScanContext, "site">> = {}): FastScanContext {
  return { site: new URL(site), fetcher: safeFetch, stats: { pageFetches: 0, browserLaunches: 0 }, ...opts };
}

/** GET that follows redirects itself, only while they stay on the website; an off-site target is reported, never requested. */
async function fetchWithinSite(ctx: FastScanContext, url: string, o: SafeFetchOptions): Promise<{ r: SafeResponse; outside?: string }> {
  const redirects: SafeResponse["redirects"] = [];
  const redirectHeaders: NonNullable<SafeResponse["redirectHeaders"]> = [];
  let cur = url;
  for (let hop = 0; hop <= 5; hop++) {
    const r = await ctx.fetcher(cur, { ...o, followRedirects: false });
    const loc = r.headers.location;
    const done = { r: { ...r, url, finalUrl: cur, redirects, redirectHeaders } };
    if (r.status < 300 || r.status >= 400 || !loc) return done;
    let next: URL;
    try { next = new URL(loc, cur); } catch { return done; }
    next.hash = "";
    redirects.push({ url: cur, status: r.status, location: next.toString() });
    if ((next.protocol !== "http:" && next.protocol !== "https:") || !inScope(next, ctx.site)) return { ...done, outside: next.toString() };
    redirectHeaders.push({ url: cur, status: r.status, headers: r.headers });
    cur = next.toString();
  }
  throw new Error("Too many redirects (more than 5)");
}

/** Turns the shared category output into Fast Scan results: rendering-dependent checks become NOT TESTED; evidence is labelled as HTML source. */
function adapt(cat: Category, raw: Raw): Category {
  const id = cat.id;
  const unavailable = raw.dom ? FAST_NOT_TESTED : `Not tested: ${raw.blocked || raw.fetchError || "the page HTML could not be retrieved"}.`;
  const seen = new Set<string>();
  const checks: Check[] = [];
  for (const c of cat.checks) {
    let out: Check = c;
    if (c.status === "NOT TESTED" && /not rendered|could not be rendered/i.test(c.finding)) out = notTested(c.name, unavailable);
    else out = { ...c, basis: c.basis === "browser" ? "source" : c.basis, finding: c.finding.replace(/rendered page/g, "page's HTML source") };
    if (seen.has(out.name)) continue;
    seen.add(out.name);
    checks.push(out);
  }
  const made = makeCategory(id, checks);
  return id === "php" ? { ...made, summary: cat.summary } : made;
}

/**
 * Fast Website Scan of one URL. `opts.signal` stops it at the next step (cancellation / per-page time limit);
 * it then rejects with AuditAbortedError. Never launches a browser.
 */
export async function runFastAudit(url: string, opts: { signal?: AbortSignal; ctx?: FastScanContext; progress?: Progress } = {}): Promise<AuditReport> {
  const { signal } = opts;
  const ctx = opts.ctx || fastScanContext(url);
  const progress = opts.progress || (() => {});
  const stop = () => { if (signal?.aborted) throw new AuditAbortedError(); };
  stop();
  const startedAt = new Date();
  const raw: Raw = { submittedUrl: url, jobDir: "", net: [], consoleErrors: [], consoleWarnings: [], pageErrors: [], viewports: [], guard: { blocked: [], privateResponses: [] }, screenshots: [] };
  let outside: string | undefined;

  // ---- the one page request: status, headers, redirects and HTML, reused by every check below
  progress(`Fast scan: fetching ${safeDisplayUrl(url)} over HTTP (no browser)…`);
  try {
    const got = await fetchWithinSite(ctx, url, { method: "GET", bodyTypes: /html|xml/i, signal });
    ctx.stats.pageFetches++;
    raw.fetch = got.r;
    outside = got.outside;
    const ct = got.r.headers["content-type"] || "";
    if (!outside && (/html|xml/i.test(ct) || !ct)) raw.html = got.r.body.toString("utf8");
  } catch (e) {
    if (signal?.aborted) throw new AuditAbortedError();
    if (e instanceof BlockedTargetError) raw.blocked = e.message;
    raw.fetchError = (e as Error).message;
  }
  stop();
  const ct = raw.fetch?.headers["content-type"] || "";
  if (raw.html && (/html/i.test(ct) || !ct)) {
    raw.dom = sourceDom(raw.html, raw.fetch!.finalUrl);
    const ch = detectChallenge(raw.dom);
    if (ch) raw.challenge = ch;
  }

  // ---- the existing category checks, on the source data
  progress("Fast scan: evaluating SEO, headings, images, spelling and PHP checks…");
  const safe = async (id: CategoryId, fn: () => Promise<Category> | Category): Promise<Category> => {
    try { return await fn(); } catch (e) {
      const msg = `Internal error while evaluating this category: ${trunc((e as Error).message, 150)}`;
      return makeCategory(id, [notTested("Category evaluation", msg)], "", msg);
    }
  };
  const meta = parseMeta(raw);
  const img = imageCategory(raw);
  const h1 = h1Category(raw);
  let spellingRows: AuditReport["spellingRows"] = [];
  let php: AuditReport["php"];
  const cats = new Map<CategoryId, Category>();
  cats.set("seo", await safe("seo", () => seoCategory(raw, meta)));
  cats.set("h1", h1.cat);
  cats.set("performance", performanceCategory([], url, FAST_NOT_TESTED));
  cats.set("uiux", makeCategory("uiux", [notTested("UI/UX visual checks", FAST_NOT_TESTED)]));
  cats.set("mobile", makeCategory("mobile", [notTested("Mobile, tablet and desktop viewport checks", FAST_NOT_TESTED)]));
  cats.set("spelling", await safe("spelling", async () => { const r = await spellingCategory(raw); spellingRows = r.rows; return r.cat; }));
  cats.set("images", img.cat);
  cats.set("php", await safe("php", async () => { const r = await phpCategory(raw, { fetcher: ctx.fetcher, signal, probe: !outside }); php = r.php; return r.cat; }));
  const categories = ORDER.map((id) => adapt(cats.get(id)!, raw));

  // ---- report (same shape as the single-page report)
  const all = categories.flatMap((c) => c.checks);
  const bySeverity: Record<Severity, number> = { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 };
  for (const c of all) if ((c.status === "FAIL" || c.status === "WARNING") && c.severity) bySeverity[c.severity]++;
  const counts = {
    total: all.filter((c) => c.status !== "NOT TESTED" && c.status !== "NOT APPLICABLE").length,
    pass: all.filter((c) => c.status === "PASS").length, fail: all.filter((c) => c.status === "FAIL").length,
    warning: all.filter((c) => c.status === "WARNING").length, notTested: all.filter((c) => c.status === "NOT TESTED").length,
    na: all.filter((c) => c.status === "NOT APPLICABLE").length, bySeverity,
  };
  const status: AuditReport["status"] = !raw.fetch ? "FAILED" : raw.dom ? "COMPLETED" : "PARTIAL";
  const statusNote = !raw.fetch ? `The page could not be scanned: ${raw.blocked || raw.fetchError || "unreachable"}.`
    : outside ? `The page redirects outside the website to ${safeDisplayUrl(outside)}; the redirect was not followed, so only the HTTP response was checked.`
      : !raw.dom ? `The response is not an HTML page (Content-Type: ${ct || "unknown"}); only the HTTP response was checked.`
        : "Fast Website Scan completed: HTTP response and HTML source checks. Browser-dependent checks (UI/UX, mobile/tablet/desktop views, page speed, screenshots) were NOT TESTED — run Deep Testing on this page for them.";
  const dom = raw.dom;
  const words = dom ? (dom.bodyText.match(/\S+/g) || []).length : 0;
  const pageSummary = dom
    ? `Title "${trunc(dom.title, 90) || "(none)"}". ${dom.headings.filter((h) => h.level === 1).length} H1, ${dom.headings.length} headings, ~${words} words in the HTML source, ${dom.images.length} images, ${dom.links.length} links, ${dom.forms.length} form(s). Language: ${dom.lang || "not declared"}.`
    : raw.fetch ? `HTTP ${raw.fetch.status} received; no HTML was analysed.` : "The page could not be retrieved.";
  const tested: string[] = [], notTestedL: string[] = [], restrictions: string[] = [];
  if (raw.fetch) tested.push(`One HTTP request to the page (status ${raw.fetch.status}, ${raw.fetch.redirects.length} redirect(s), ${raw.fetch.body.length} bytes of HTML; redirects followed only within the website).`);
  if (dom) tested.push("HTML source parsed once (cheerio) and reused for SEO, headings, images and spelling checks.");
  if (raw.fetch) tested.push("PHP version: response headers of this URL, its redirects and the homepage; phpinfo() output, naturally occurring PHP error output and error pages; the WordPress REST API the site advertises; a phpinfo page only if the site links to it.");
  notTestedL.push("Fast Website Scan does not render the page: UI/UX, mobile/tablet/desktop views, screenshots and page speed were NOT TESTED. Run Deep Testing on this page for them.");
  for (const c of all.filter((x) => x.status === "NOT TESTED")) notTestedL.push(`${c.name}: ${c.finding}`);
  if (raw.fetch?.truncated) restrictions.push(`The HTML was larger than the size limit (${Math.round(config.maxHtmlBytes / 1048576)} MB); only the first part was analysed.`);
  if (raw.blocked) restrictions.push(raw.blocked);
  if (raw.challenge) restrictions.push(`Bot protection / challenge page detected ("${raw.challenge}").`);
  if (raw.fetch?.status === 401 || raw.fetch?.status === 403) restrictions.push(`The server refused access (HTTP ${raw.fetch.status}); the page may require login or block automated clients.`);
  restrictions.push("Text hidden by CSS classes and content added by JavaScript cannot be distinguished in the HTML source; text checks use the source as delivered by the server.");
  restrictions.push("No forms were submitted and no buttons were clicked.");

  return {
    testLevel: "fast",
    submittedUrl: url, finalUrl: raw.fetch?.finalUrl, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(),
    timezone: process.env.REPORT_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
    status, statusNote,
    access: { httpStatus: raw.fetch?.status, redirects: raw.fetch?.redirects || [], error: raw.fetchError, blocked: !!raw.blocked, outsideRedirect: outside },
    pageSummary, categories, h1List: h1.list, headingOutline: (dom?.headings || []).filter((h) => h.text).slice(0, 60).map((h) => ({ level: h.level, text: h.text })),
    perf: [], imageRows: img.rows, imageCount: img.total, spellingRows, php, screenshots: [],
    recommendations: buildRecommendations(categories),
    limitations: { tested, notTested: notTestedL, tools: ["Node.js HTTP client with SSRF protection (status, headers, redirects, raw HTML)", "Cheerio (HTML source parsing)", "Hunspell dictionaries en-US + en-GB via nspell (spelling)"], restrictions, unavailable: ["Page load times: measured only in Deep Testing."] },
    counts, score: computeScore(categories),
  };
}
