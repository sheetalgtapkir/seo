import zlib from "node:zlib";
import * as cheerio from "cheerio";
import { config } from "../config";
import { trunc } from "../audit/common";
import { safeFetch, type SafeFetchOptions, type SafeResponse } from "../security/safeFetch";
import { BlockedTargetError } from "../security/url";
import { DISALLOW_ALL, isAllowed, parseRobots, type Robots } from "./robots";
import type { DiscoveryInfo } from "./types";
import { dedupeKey, inScope, isNonPage, isUnsafe, normalizeUrl, orderForTesting, safeDisplayUrl, SELECTION_RULE, stripWww } from "./urls";

export class DiscoveryError extends Error {
  constructor(message: string) { super(message); this.name = "DiscoveryError"; }
}

export interface DiscoveryLimits {
  crawlDepth: number;
  maxDiscoveryFetches: number;
  maxSitemaps: number;
  maxSitemapBytes: number;
  maxSitemapUrls: number;
  maxCandidates: number;
  requestDelayMs: number;
  maxCrawlDelaySec: number;
  pageMaxBytes: number;
  timeoutMs: number;
}

export interface DiscoverOptions {
  /** Pages to select: a number, or "all" (every eligible URL up to the hard limit). */
  maxPages: number | "all";
  /** Safety limit on URLs per job (default SITE_MAX_PAGES_LIMIT). URLs beyond it are listed as not selected, never dropped silently. */
  hardLimit?: number;
  signal?: AbortSignal;
  log?: (message: string) => void;
  fetcher?: (url: string, opts: SafeFetchOptions) => Promise<SafeResponse>;
  limits?: Partial<DiscoveryLimits>;
}

export interface DiscoveryResult {
  selected: string[];
  info: DiscoveryInfo;
  /** Parsed robots.txt rules (null = none), reused by the Fast Scan for link checks. */
  robots?: Robots | null;
  /** HTTP status observed for pages fetched during discovery (dedupe key → status), so they need not be requested again for link checks. */
  observed?: Record<string, number>;
}

const defaultLimits = (): DiscoveryLimits => ({
  crawlDepth: config.site.crawlDepth,
  maxDiscoveryFetches: config.site.maxDiscoveryFetches,
  maxSitemaps: config.site.maxSitemaps,
  maxSitemapBytes: config.site.maxSitemapBytes,
  maxSitemapUrls: config.site.maxSitemapUrls,
  maxCandidates: config.site.maxCandidates,
  requestDelayMs: config.site.requestDelayMs,
  maxCrawlDelaySec: config.site.maxCrawlDelaySec,
  pageMaxBytes: 2 * 1024 * 1024,
  timeoutMs: Math.min(config.fetchTimeoutMs, 15000),
});

const abortableSleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  if (ms <= 0 || signal?.aborted) return resolve();
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal?.removeEventListener("abort", done); resolve(); }
  signal?.addEventListener("abort", done, { once: true });
});

const isHtml = (r: SafeResponse) => /text\/html|application\/xhtml\+xml/i.test(r.headers["content-type"] || "") || !r.headers["content-type"];

/**
 * Discovers eligible pages of one website without rendering them:
 *  1. robots.txt (rules, Crawl-delay, Sitemap lines); 5xx/unreachable robots.txt = nothing may be crawled (RFC 9309).
 *  2. Sitemaps (robots.txt Sitemap lines, else /sitemap.xml), including sitemap indexes, nested and gzipped sitemaps.
 *  3. Internal links (<a href>, <area href>) breadth-first from the starting page up to the crawl depth.
 * Requests go through safeFetch (SSRF-guarded, redirect-revalidated, size and time limited), one at a time with a delay.
 * Only GET requests are made; nothing is submitted. Throws DiscoveryError if the website cannot be reached at all.
 */
export async function discoverSite(startUrl: string, opts: DiscoverOptions): Promise<DiscoveryResult> {
  const L = { ...defaultLimits(), ...opts.limits };
  const fetcher = opts.fetcher || safeFetch;
  const log = opts.log || (() => {});
  const signal = opts.signal;
  const start = normalizeUrl(startUrl);
  if (!start) throw new DiscoveryError("The website URL is not a valid http(s) URL.");
  const origin = start.origin;
  const warnings: string[] = [];
  const excluded = new Map<string, { count: number; examples: string[] }>();
  const exclude = (reason: string, url: string) => {
    const e = excluded.get(reason) || { count: 0, examples: [] };
    e.count++;
    if (e.examples.length < 5) e.examples.push(safeDisplayUrl(url));
    excluded.set(reason, e);
  };
  const candidates = new Map<string, URL>();
  candidates.set(dedupeKey(start), start);
  const aliases = new Set<string>(); // keys that are the same page as the start URL (its redirect target)

  // polite, strictly sequential requests
  let delayMs = L.requestDelayMs;
  let last = 0;
  let requests = 0;
  const get = async (url: string, o: SafeFetchOptions) => {
    if (signal?.aborted) throw new DiscoveryError("Discovery was cancelled.");
    const wait = last + delayMs - Date.now();
    if (last && wait > 0) await abortableSleep(wait, signal);
    if (signal?.aborted) throw new DiscoveryError("Discovery was cancelled.");
    requests++;
    try {
      return await fetcher(url, { method: "GET", timeoutMs: L.timeoutMs, maxRedirects: 5, ...o });
    } finally {
      last = Date.now();
    }
  };

  /**
   * GET that follows redirects itself, only while they stay on this website: a redirect to another host is
   * reported (outside: target) and never requested. safeFetch still revalidates every request against SSRF rules.
   */
  const getInScope = async (url: string, o: SafeFetchOptions): Promise<{ r: SafeResponse } | { outside: string }> => {
    let cur = url;
    for (let hop = 0; hop <= 5; hop++) {
      const r = await get(cur, { ...o, followRedirects: false });
      const loc = r.headers.location;
      if (r.status < 300 || r.status >= 400 || !loc) return { r: { ...r, url, finalUrl: cur } };
      const next = normalizeUrl(loc, cur);
      if (!next) return { r: { ...r, url, finalUrl: cur } };
      if (!inScope(next, start)) return { outside: next.toString() };
      cur = next.toString();
    }
    throw new Error("Too many redirects (more than 5)");
  };

  // ---------------- 1. robots.txt
  let robots: Robots | null = null;
  let robotsNote: string;
  log("Reading robots.txt…");
  try {
    const got = await getInScope(`${origin}/robots.txt`, { maxBytes: 512 * 1024 });
    const r = "outside" in got ? null : got.r;
    if (!r) {
      robotsNote = "robots.txt redirects to another host; it was not followed and is treated as missing (all paths allowed).";
      warnings.push(robotsNote);
    } else if (r.status >= 200 && r.status < 300) {
      robots = parseRobots(r.body.toString("utf8"));
      robotsNote = `robots.txt found (${robots.rules.length} rule(s) for user-agent "${robots.agent}").`;
    } else if (r.status >= 400 && r.status < 500) {
      robotsNote = `No robots.txt (HTTP ${r.status}); all paths are treated as allowed.`;
    } else {
      robots = DISALLOW_ALL;
      robotsNote = `robots.txt returned HTTP ${r.status}; per RFC 9309 no pages are crawled. Only the starting URL is tested.`;
      warnings.push(robotsNote);
    }
  } catch (e) {
    if (e instanceof DiscoveryError) throw e;
    if (e instanceof BlockedTargetError) throw new DiscoveryError(`The website cannot be tested: ${(e as Error).message}`);
    robots = DISALLOW_ALL;
    robotsNote = `robots.txt could not be fetched (${trunc((e as Error).message, 120)}); no pages are crawled. Only the starting URL is tested.`;
    warnings.push(robotsNote);
  }
  let crawlDelaySec: number | undefined;
  if (robots?.crawlDelaySec !== undefined) {
    crawlDelaySec = Math.min(robots.crawlDelaySec, L.maxCrawlDelaySec);
    delayMs = Math.max(delayMs, crawlDelaySec * 1000);
    if (robots.crawlDelaySec > L.maxCrawlDelaySec) warnings.push(`robots.txt Crawl-delay is ${robots.crawlDelaySec}s; capped at ${L.maxCrawlDelaySec}s. Discovery and testing will be slow.`);
  }
  if (!isAllowed(robots, start)) warnings.push("The starting URL is disallowed by robots.txt. It is still tested because you entered it explicitly (as in Single Page Testing), but no other pages are crawled from it.");

  const consider = (raw: string, base: string | URL): URL | null => {
    const u = normalizeUrl(raw, base);
    if (!u) return null; // mailto:, tel:, javascript:, malformed — not page links
    if (!inScope(u, start)) { exclude("Outside the website (other domain or subdomain)", u.toString()); return null; }
    if (isNonPage(u)) { exclude("Not a web page (file or asset)", u.toString()); return null; }
    if (isUnsafe(u)) { exclude("Potentially state-changing URL (logout, delete, cart action…)", u.toString()); return null; }
    if (!isAllowed(robots, u)) { exclude("Disallowed by robots.txt", u.toString()); return null; }
    const key = dedupeKey(u);
    if (aliases.has(key)) return null;
    const prev = candidates.get(key);
    if (prev) {
      if (prev.protocol === "http:" && u.protocol === "https:") candidates.set(key, u);
      return null; // duplicate (not counted as an exclusion)
    }
    if (candidates.size >= L.maxCandidates) { exclude("Discovery limit reached (SITE_MAX_CANDIDATES)", u.toString()); return null; }
    candidates.set(key, u);
    return u;
  };
  const drop = (u: URL, reason: string) => {
    const key = dedupeKey(u);
    if (key === dedupeKey(start)) return;
    if (candidates.delete(key)) exclude(reason, u.toString());
  };

  // ---------------- 2. sitemaps
  const sitemapInfo: DiscoveryInfo["sitemaps"] = [];
  const declared = robots && robots !== DISALLOW_ALL ? robots.sitemaps : [];
  const smQueue: { url: string; depth: number }[] = [];
  for (const s of declared) {
    const u = normalizeUrl(s, origin);
    if (u && inScope(u, start)) smQueue.push({ url: u.toString(), depth: 0 });
    else warnings.push(`Sitemap ${safeDisplayUrl(s)} listed in robots.txt is on another host and was not read.`);
  }
  if (!declared.length && robots !== DISALLOW_ALL) smQueue.push({ url: `${origin}/sitemap.xml`, depth: 0 });
  const seenSm = new Set<string>();
  let sitemapUrls = 0;
  while (smQueue.length && seenSm.size < L.maxSitemaps && !signal?.aborted) {
    const { url, depth } = smQueue.shift()!;
    if (seenSm.has(url)) continue;
    seenSm.add(url);
    log(`Reading sitemap ${safeDisplayUrl(url)}…`);
    const entry: DiscoveryInfo["sitemaps"][number] = { url: safeDisplayUrl(url), urls: 0 };
    sitemapInfo.push(entry);
    try {
      const got = await getInScope(url, { maxBytes: L.maxSitemapBytes });
      if ("outside" in got) { entry.note = "redirects to another host; not read"; warnings.push(`Sitemap ${safeDisplayUrl(url)} redirects to another host and was not read.`); continue; }
      const r = got.r;
      if (r.status >= 400) { entry.note = `HTTP ${r.status}`; if (declared.length) warnings.push(`Sitemap ${safeDisplayUrl(url)} returned HTTP ${r.status}.`); continue; }
      if (r.truncated) { entry.note = "larger than the size limit; not read"; warnings.push(`Sitemap ${safeDisplayUrl(url)} exceeds ${Math.round(L.maxSitemapBytes / 1048576)} MB and was not read.`); continue; }
      let body = r.body;
      if (body[0] === 0x1f && body[1] === 0x8b) body = zlib.gunzipSync(body, { maxOutputLength: L.maxSitemapBytes });
      const $ = cheerio.load(body.toString("utf8"), { xml: true });
      const children = $("sitemapindex > sitemap > loc").toArray().map((e) => $(e).text().trim());
      const locs = $("urlset > url > loc").toArray().map((e) => $(e).text().trim());
      if (!children.length && !locs.length) { entry.note = "no <sitemap> or <url> entries (not a valid XML sitemap)"; continue; }
      for (const c of children) {
        const u = normalizeUrl(c, url);
        if (!u || !inScope(u, start)) { exclude("Sitemap on another host (not read)", c); continue; }
        if (depth + 1 > 3) { warnings.push(`Sitemap nesting deeper than 3 levels was not followed (${safeDisplayUrl(c)}).`); continue; }
        smQueue.push({ url: u.toString(), depth: depth + 1 });
      }
      if (children.length) entry.note = `sitemap index with ${children.length} sitemap(s)`;
      for (const loc of locs) {
        if (sitemapUrls >= L.maxSitemapUrls) { warnings.push(`More than ${L.maxSitemapUrls} sitemap URLs; the rest were not read.`); break; }
        sitemapUrls++;
        entry.urls++;
        consider(loc, url);
      }
    } catch (e) {
      if (e instanceof DiscoveryError) throw e;
      entry.note = trunc((e as Error).message, 100);
      if (declared.length) warnings.push(`Sitemap ${safeDisplayUrl(url)} could not be read: ${trunc((e as Error).message, 100)}`);
    }
  }
  if (smQueue.length && seenSm.size >= L.maxSitemaps) warnings.push(`More than ${L.maxSitemaps} sitemap files; the rest were not read.`);
  if (!sitemapInfo.some((s) => s.urls > 0) && robots !== DISALLOW_ALL) warnings.push("No usable XML sitemap was found; pages were discovered from internal links only.");

  // ---------------- 3. internal links (breadth-first)
  const queue: { url: URL; depth: number }[] = [{ url: start, depth: 0 }];
  const fetched = new Set<string>();
  const observed: Record<string, number> = {};
  let startError: string | undefined;
  let startReached = false;
  let canonicalKept = 0;
  while (queue.length && fetched.size < L.maxDiscoveryFetches && !signal?.aborted) {
    const { url, depth } = queue.shift()!;
    const key = dedupeKey(url);
    if (fetched.has(key)) continue;
    const isStart = key === dedupeKey(start);
    if (!isStart && !candidates.has(key)) continue; // removed meanwhile (redirect/canonical alias)
    fetched.add(key);
    log(`Discovering links on ${safeDisplayUrl(url.toString())} (depth ${depth})…`);
    let r: SafeResponse;
    try {
      const got = await getInScope(url.toString(), { maxBytes: L.pageMaxBytes });
      if ("outside" in got) {
        if (isStart) { startReached = true; warnings.push(`The starting URL redirects outside the website (${safeDisplayUrl(got.outside)}); only the starting URL is tested.`); }
        else drop(url, "Redirects outside the website");
        continue;
      }
      r = got.r;
    } catch (e) {
      if (e instanceof DiscoveryError) throw e;
      if (isStart) startError = (e as Error).message;
      else if (e instanceof BlockedTargetError) drop(url, "Blocked by SSRF protection (private/internal address)");
      continue; // unreachable pages stay queued; the audit records the failure
    }
    if (isStart) startReached = true;
    const final = normalizeUrl(r.finalUrl);
    if (final && inScope(final, start)) observed[dedupeKey(final)] = r.status;
    if (!final || !inScope(final, start)) {
      if (isStart) warnings.push(`The starting URL redirects outside the website (${safeDisplayUrl(r.finalUrl)}); only the starting URL is tested.`);
      else drop(url, "Redirects outside the website");
      continue;
    }
    if (dedupeKey(final) !== key && isStart) {
      // the starting URL redirects within the site: its target is the same page, not a new one
      aliases.add(dedupeKey(final));
      fetched.add(dedupeKey(final));
      if (candidates.delete(dedupeKey(final))) exclude("Same page as the starting URL (redirect target)", final.toString());
    } else if (dedupeKey(final) !== key) {
      // the real page is the redirect target
      drop(url, "Redirects to another URL (the target is tested instead)");
      const target = consider(final.toString(), final);
      if (!target && !candidates.has(dedupeKey(final))) continue;
      fetched.add(dedupeKey(final));
    }
    if (r.status >= 400) continue; // stays in the queue; the audit records the HTTP error
    if (!isHtml(r)) { drop(url, "Not an HTML page"); continue; }
    const $ = cheerio.load(r.body.toString("utf8"));
    // canonical: only collapse obvious variants of the same page (same path, different query); never assume it is correct
    const canonHref = $('link[rel="canonical" i]').first().attr("href");
    const canon = canonHref ? normalizeUrl(canonHref, final) : null;
    if (canon && inScope(canon, start) && dedupeKey(canon) !== dedupeKey(final)) {
      const samePath = canon.pathname.replace(/\/+$/, "") === final.pathname.replace(/\/+$/, "");
      if (samePath && final.search && !isStart) {
        drop(final, "Canonical URL points to the same page without query parameters");
        consider(canon.toString(), final);
      } else canonicalKept++;
    }
    const robotsMeta = $('meta[name="robots" i]').attr("content") || "";
    if (/nofollow|none/i.test(robotsMeta) || /nofollow|none/i.test(r.headers["x-robots-tag"] || "")) {
      warnings.push(`${safeDisplayUrl(final.toString())} asks robots not to follow its links (nofollow); its links were not used.`);
      continue;
    }
    if (depth + 1 > L.crawlDepth) continue;
    const baseHref = $("base[href]").attr("href");
    const base = (baseHref && normalizeUrl(baseHref, final)) || final;
    for (const el of $("a[href], area[href]").toArray()) {
      const added = consider($(el).attr("href") || "", base);
      if (added && depth + 1 < L.crawlDepth) queue.push({ url: added, depth: depth + 1 });
    }
  }
  if (queue.length && fetched.size >= L.maxDiscoveryFetches) warnings.push(`Link discovery stopped after ${L.maxDiscoveryFetches} pages (SITE_MAX_DISCOVERY_FETCHES); more pages may exist.`);
  if (canonicalKept) warnings.push(`${canonicalKept} page(s) declare a canonical URL with a different path; both URLs were kept because canonical tags are not assumed to be correct.`);

  if (!startReached && candidates.size <= 1) {
    throw new DiscoveryError(`URL discovery failed: the website could not be reached${startError ? ` (${trunc(startError, 150)})` : ""}. No pages were tested.`);
  }
  if (!startReached) warnings.push(`The starting URL could not be fetched during discovery (${trunc(startError || "unknown error", 120)}); its audit will record the failure.`);

  // ---------------- selection
  const others = [...candidates.values()].filter((u) => dedupeKey(u) !== dedupeKey(start));
  const ordered = orderForTesting(start, others).map((u) => u.toString());
  const hardLimit = Math.max(1, opts.hardLimit ?? config.site.maxPagesLimit);
  const maxPages = Math.min(hardLimit, opts.maxPages === "all" ? hardLimit : Math.max(1, opts.maxPages));
  const selected = ordered.slice(0, maxPages);
  const overHardLimit = ordered.length > hardLimit && (opts.maxPages === "all" || opts.maxPages > hardLimit);
  if (ordered.length === 1) warnings.push("No other eligible internal pages were found; only the starting page will be tested.");
  if (overHardLimit) warnings.push(`${ordered.length} URLs were discovered, more than the safety limit of ${hardLimit} URLs per job. This job tests the first ${selected.length}; the other ${ordered.length - selected.length} are listed as not selected and need another job.`);
  const excludedList = [...excluded.entries()].map(([reason, v]) => ({ reason, ...v })).sort((a, b) => b.count - a.count);
  log(`Discovery finished: ${ordered.length} eligible URL(s), ${selected.length} selected, ${requests} request(s) made.`);
  return {
    selected,
    robots,
    observed,
    info: {
      startUrl: start.toString(),
      scope: `${stripWww(start.hostname)} (with or without "www."), ${start.port ? `port ${start.port}` : "default port"}; other subdomains and domains excluded`,
      discovered: ordered.length,
      selected: selected.length,
      maxPages,
      requested: opts.maxPages,
      hardLimit,
      overHardLimit,
      limited: ordered.length > selected.length,
      excluded: excludedList,
      excludedTotal: excludedList.reduce((a, e) => a + e.count, 0),
      warnings: [...new Set(warnings)].slice(0, 50),
      robots: robotsNote,
      crawlDelaySec,
      sitemaps: sitemapInfo,
      linkPagesFetched: fetched.size,
      crawlDepth: L.crawlDepth,
      selectionRule: SELECTION_RULE,
      queue: selected,
      notSelected: ordered.slice(maxPages), // complete list (bounded by SITE_MAX_CANDIDATES): nothing is dropped silently
      finishedAt: new Date().toISOString(),
    },
  };
}
