import * as cheerio from "cheerio";
import { fail, makeCategory, notTested, pass, trunc, warn } from "../common";
import type { Raw } from "../collect";
import { linkPlace } from "../links";
import type { Category, Check } from "../types";

export interface SourceMeta {
  available: boolean;
  basis: "source" | "browser";
  titles: string[];
  descriptions: string[];
  canonicals: string[];
  robots: string[];
  twitter: Record<string, string>;
  jsonLd: { ok: boolean; types: string[]; error?: string }[];
  microdata: number;
  rdfa: number;
  lang: string;
  viewport: string;
  doctype: boolean;
  hreflang: { lang: string; href: string }[];
  metaRefresh: string;
  charset: boolean;
}

export function parseMeta(raw: Raw): SourceMeta {
  const html = raw.html;
  const m: SourceMeta = { available: !!html, basis: "source", titles: [], descriptions: [], canonicals: [], robots: [], twitter: {},
    jsonLd: [], microdata: 0, rdfa: 0, lang: "", viewport: "", doctype: false, hreflang: [], metaRefresh: "", charset: false };
  if (!html) return m;
  const $ = cheerio.load(html);
  // <title> elements inside inline SVGs are image captions, not page titles
  m.titles = $("title").toArray().filter((e) => $(e).closest("svg").length === 0).map((e) => $(e).text().trim());
  m.descriptions = $('meta[name="description" i]').toArray().map((e) => ($(e).attr("content") ?? "").trim());
  m.canonicals = $('link[rel="canonical" i]').toArray().map((e) => ($(e).attr("href") ?? "").trim());
  m.robots = $('meta[name="robots" i], meta[name="googlebot" i]').toArray().map((e) => `${$(e).attr("name")}: ${$(e).attr("content") ?? ""}`);
  $('meta[name^="twitter:" i], meta[property^="twitter:" i]').each((_, e) => { const p = ($(e).attr("name") || $(e).attr("property") || "").toLowerCase(); if (!(p in m.twitter)) m.twitter[p] = ($(e).attr("content") ?? "").trim(); });
  $('script[type="application/ld+json" i]').each((_, e) => {
    const txt = $(e).contents().text();
    try {
      const data = JSON.parse(txt);
      const types: string[] = [];
      const walk = (o: unknown) => {
        if (Array.isArray(o)) o.forEach(walk);
        else if (o && typeof o === "object") {
          const t = (o as Record<string, unknown>)["@type"];
          if (t) types.push(...(Array.isArray(t) ? t.map(String) : [String(t)]));
          const g = (o as Record<string, unknown>)["@graph"];
          if (g) walk(g);
        }
      };
      walk(data);
      m.jsonLd.push({ ok: true, types });
    } catch (err) {
      m.jsonLd.push({ ok: false, types: [], error: trunc((err as Error).message, 100) });
    }
  });
  m.microdata = $("[itemscope]").length;
  m.rdfa = $("[typeof][vocab], [vocab]").length;
  m.lang = ($("html").attr("lang") || "").trim();
  m.viewport = ($('meta[name="viewport" i]').attr("content") || "").trim();
  m.doctype = /^\s*(<!--[\s\S]*?-->\s*)*<!doctype html/i.test(html);
  m.hreflang = $('link[rel="alternate" i][hreflang]').toArray().map((e) => ({ lang: $(e).attr("hreflang") || "", href: $(e).attr("href") || "" }));
  m.metaRefresh = $('meta[http-equiv="refresh" i]').attr("content") || "";
  m.charset = $("meta[charset], meta[http-equiv='Content-Type' i]").length > 0;
  return m;
}

const norm = (u: string) => {
  try {
    const x = new URL(u);
    x.hash = "";
    return (x.protocol + "//" + x.host.toLowerCase() + x.pathname.replace(/\/+$/, "") + x.search).toLowerCase();
  } catch {
    return u;
  }
};

/**
 * SEO checks, limited to the requested list: Meta Title, Meta Description, Canonical URL, Indexability,
 * Structured Data, and broken internal links (confirmed HTTP 404, found during the desktop browser visit).
 * (Image alt tags are tested in the Image Alt Tags section.)
 */
export function seoCategory(raw: Raw, meta: SourceMeta): Category {
  const checks: Check[] = [];
  const finalUrl = raw.fetch?.finalUrl || raw.dom?.url || raw.submittedUrl;
  const src = meta.available;
  const ev = (v: string) => `Source HTML: ${v}`;
  if (!src && !raw.dom) {
    // an unreachable page is NOT TESTED with its reason; `error` is reserved for a failure of the tool itself (shown as ERROR)
    return makeCategory("seo", [notTested("SEO metadata", raw.fetchError || raw.domError || "The page could not be retrieved.")]);
  }
  // ---- title
  const titles = src ? meta.titles : raw.dom ? [raw.dom.title] : [];
  const basis = src ? "source" : "browser";
  if (!titles.length) {
    checks.push(fail("Page title exists", "High", "The page has no title for Google and browser tabs.", basis, { evidence: "No <title> element found in the page HTML.", recommendation: "Add a page title." }));
  } else {
    checks.push(pass("Page title exists", `${titles.length} <title> element(s) found.`, basis, { actual: trunc(titles[0], 120) }));
    const t = titles[0];
    if (!t.trim()) checks.push(fail("Page title is not empty", "High", "The page title is empty.", basis, { evidence: ev("<title></title>"), recommendation: "Write a page title." }));
    else checks.push(pass("Page title is not empty", "The title contains text.", basis, { actual: trunc(t, 120) }));
  }
  // ---- description
  if (!src) checks.push(notTested("Meta description", "Raw HTML source not available; meta tags were not read."));
  else if (!meta.descriptions.length) checks.push(fail("Meta description exists", "Medium", "The page has no description for Google search results.", "source", { evidence: 'No <meta name="description"> tag found in the page HTML.', recommendation: "Add a short page description." }));
  else {
    checks.push(pass("Meta description exists", `${meta.descriptions.length} meta description tag(s) found.`, "source", { actual: trunc(meta.descriptions[0], 160) }));
    if (!meta.descriptions[0]) checks.push(fail("Meta description is not empty", "Medium", "The page description is empty.", "source", { evidence: ev('<meta name="description" content="">'), recommendation: "Write a short page description." }));
    else checks.push(pass("Meta description is not empty", "The meta description contains text.", "source"));
  }
  // ---- canonical
  if (!src) checks.push(notTested("Canonical URL", "Raw HTML source not available."));
  else if (!meta.canonicals.length) checks.push(warn("Canonical URL exists", "Medium", "The page does not tell Google which address is its main one.", "source", { evidence: `No <link rel="canonical"> found in the page HTML. Expected: <link rel="canonical" href="${finalUrl}">`, recommendation: "Add a canonical link to this page." }));
  else {
    const c = meta.canonicals[0];
    let abs = c;
    try { abs = new URL(c, finalUrl).toString(); } catch { /* keep */ }
    checks.push(pass("Canonical URL exists", "A canonical link element is present.", "source", { actual: abs }));
    if (meta.canonicals.length > 1) checks.push(fail("Single canonical URL", "High", "The page gives Google more than one main address.", "source", { evidence: `${meta.canonicals.length} canonical tags:\n${meta.canonicals.join("\n")}`, recommendation: "Keep only one canonical link." }));
    if (norm(abs) !== norm(finalUrl)) checks.push(warn("Canonical points to this URL", "Medium", "The page tells Google that a different page is the main version.", "source", { actual: abs, expected: finalUrl, evidence: ev(`<link rel="canonical" href="${c}">`), recommendation: "Point the canonical link to this page if it should appear in Google on its own." }));
    else checks.push(pass("Canonical points to this URL", "Canonical is self-referencing.", "source"));
  }
  // ---- indexability (robots meta tag / X-Robots-Tag header)
  const xRobots = raw.fetch?.headers["x-robots-tag"] || "";
  const robotsAll = [...meta.robots, ...(xRobots ? [`X-Robots-Tag: ${xRobots}`] : [])];
  if (!src && !raw.fetch) checks.push(notTested("Indexability", "Source and headers unavailable."));
  else if (robotsAll.some((r) => /noindex|none/i.test(r))) checks.push(warn("Indexability", "High", "The page is hidden from Google search results.", "source", { evidence: `noindex found: ${robotsAll.join("\n")}`, recommendation: "Allow Google to show this page (remove noindex)." }));
  else checks.push(pass("Indexability", robotsAll.length ? `Directives found: ${robotsAll.join("; ")}` : "No noindex directive found.", "source", { actual: robotsAll.join("; ") || "None" }));
  // ---- structured data
  if (!src) checks.push(notTested("Structured data", "Raw HTML source not available."));
  else {
    const bad = meta.jsonLd.filter((j) => !j.ok);
    const types = meta.jsonLd.flatMap((j) => j.types);
    if (bad.length) checks.push(fail("Structured data", "Medium", "Some information for Google on this page is broken and will be ignored.", "source", { evidence: `${bad.length} invalid JSON-LD block(s):\n${bad.map((b) => b.error).join("\n")}`, recommendation: "Fix the broken structured data." }));
    if (types.length || meta.microdata || meta.rdfa) checks.push(pass("Structured data present", `Found: ${[types.length ? `JSON-LD (${[...new Set(types)].join(", ")})` : "", meta.microdata ? `${meta.microdata} microdata itemscope(s)` : "", meta.rdfa ? "RDFa" : ""].filter(Boolean).join("; ")}.`, "source"));
    else checks.push(warn("Structured data present", "Low", "The page has no structured data to help Google understand it.", "source", { evidence: "No JSON-LD, microdata or RDFa found in the page HTML.", recommendation: "Add structured data for this page." }));
  }
  // ---- broken internal links: only destinations confirmed to answer HTTP 404 (one issue per broken URL)
  const seen = new Set<string>();
  for (const b of raw.brokenLinks || []) {
    const name = b.text ? `"${trunc(b.text, 60)}"` : "with no link text";
    const label = b.text ? `the ${trunc(b.text, 60)} link` : "this link";
    // one check per broken URL; its path keeps check names unique on the page
    let where = b.url;
    try { const u = new URL(b.url); where = trunc(decodeURIComponent(u.pathname) + u.search, 80); } catch { /* keep the URL */ }
    let checkName = `Broken internal link (${where})`;
    for (let n = 2; seen.has(checkName); n++) checkName = `Broken internal link (${where}) #${n}`;
    seen.add(checkName);
    checks.push(fail(checkName, "Medium", `${linkPlace(b.section)} ${name} returns a 404 error; the linked page could not be found.`, "network", {
      actual: "HTTP 404", evidence: [
        `Broken URL: ${b.url} (HTTP 404 Not Found)`,
        `Link text: ${b.text ? `"${b.text}"` : "(none)"}`,
        b.section ? `Where on the page: ${b.section}` : "",
        b.screenshot ? `Screen size: ${b.viewport}` : "No screenshot was captured: the link is not visible on the desktop page.",
      ].filter(Boolean).join("\n"),
      recommendation: `Fix ${label} by updating its URL to the correct working page or restoring the missing page.`,
      screenshots: b.screenshot ? [b.screenshot] : undefined,
    }));
  }
  return makeCategory("seo", checks);
}
