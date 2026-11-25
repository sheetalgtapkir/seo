import { makeCategory, notTested, pass, trunc } from "../common";
import type { Raw } from "../collect";
import type { Category, Check, PhpAttempt, PhpDetection, PhpEvidence } from "../types";
import { safeFetch, type SafeFetchOptions, type SafeResponse } from "../../security/safeFetch";

/**
 * PHP version detection from public website responses only. A version is reported only when a response states it
 * explicitly ("PHP/8.2.15" in a header or server signature, or phpinfo() output); it is never inferred from WordPress,
 * the web server, the hosting or a PHPSESSID cookie. Methods (all results are recorded in `attempts`):
 *  1. Response headers of the audited URL (final response and every redirect response on the way) and of the homepage.
 *  2. Server responses: phpinfo() output in a page; on an error response that occurred naturally, the server signature
 *     and a Laravel (Ignition) error page's stated PHP version. PHP error / stack-trace output that the page printed by
 *     itself shows that PHP is used (it states no version; file paths are never shown). Errors are never triggered.
 *     Same-origin requests the page made by itself during browser rendering are checked too (no extra requests).
 *  3. WordPress: the REST API URL the page itself advertises (<link rel="https://api.w.org/">) — its headers only.
 *  4. A phpinfo page, only when the website itself links to it (no URL guessing, no enumeration, no admin areas).
 *  5. Cross-endpoint check: different versions are reported as conflicting evidence; none is chosen.
 * Extra requests (homepage, REST API, linked phpinfo page) are made once per website and cached for 10 minutes, so a
 * Full Website Testing job does not repeat them for every page. A hidden version is informational, never FAIL or WARNING.
 */

// "PHP/8.2.15", "PHP/7.4.3-4ubuntu2.19" -> 8.2.15 / 7.4.3 (distro suffix kept in the evidence only).
// The version must end cleanly, so malformed values such as "PHP/8..2" or "PHP/abc" yield no version.
const PHP_VERSION = /\bPHP\/(\d+(?:\.\d+){0,3})(?=$|[\s;,()+~<-])/i;
const PHP_TOKEN = /\bPHP\b/i;
const PHP_SESSION_COOKIE = /(?:^|,\s*)PHPSESSID=/i;
const PLAIN_VERSION = /^\s*(\d+\.\d+(?:\.\d+){0,2})\s*$/;
// headers that are dedicated to the PHP version (rare, but explicit when present)
const PHP_VERSION_HEADER = /^x-php(?:-version)?$/i;
// Other technologies named in headers. They can coexist with PHP on the same site, so they are recorded but never conclusive.
const OTHER_TECH = /^(Express|Next\.js|Nuxt(?:\.js)?|ASP\.NET)(?:[\s/]|$)/i;
// WordPress markers in the page HTML: its asset paths, its generator tag, its REST API link
const WP_PATHS = /["'(=\s](?:https?:)?\/\/[^"'()\s]*\/wp-(?:content|includes)\/|["'(=]\/wp-(?:content|includes)\//i;
const WP_GENERATOR = /<meta[^>]+name=["']generator["'][^>]+content=["'](WordPress[^"']*)["']|<meta[^>]+content=["'](WordPress[^"']*)["'][^>]+name=["']generator["']/i;
const WP_API = /<link[^>]+rel=["']https:\/\/api\.w\.org\/["']/i;
const WP_API_HREF = /<link[^>]+rel=["']https:\/\/api\.w\.org\/["'][^>]*href=["']([^"']+)["']|<link[^>]+href=["']([^"']+)["'][^>]*rel=["']https:\/\/api\.w\.org\/["']/i;
// phpinfo() output: its <title> or its heading
const PHPINFO = /<title>\s*PHP (\d+\.\d+\.\d+)[^<]{0,40}phpinfo\(\)\s*<\/title>|<h1 class=["']p["']>\s*PHP Version (\d+(?:\.\d+){1,3})/i;
// the signature line of a server-generated error page: <address>Apache/2.4.41 (Ubuntu) PHP/7.4.3 Server at … Port 80</address>
const SIGNATURE = /<address>([^<]{1,300})<\/address>/i;
// PHP's own error output (display_errors with HTML formatting), incl. uncaught exceptions with a stack trace:
// "<b>Warning</b>:  Undefined variable $x in <b>/var/www/index.php</b> on line <b>5</b>". It names no PHP version.
const PHP_ERROR = /<b>(Fatal error|Parse error|Recoverable fatal error|Warning|Notice|Deprecated)<\/b>:\s[\s\S]{0,2000}?\bon line <b>\d+<\/b>/i;
// Laravel's Ignition error page embeds its error report, which names the language and its exact runtime version
// under keys distinct from the framework version: "language":"PHP", … "language_version":"8.2.4"
const IGNITION_VERSION = /"language"\s*:\s*"PHP"[^{}]{0,3000}?"language_version"\s*:\s*"(\d+\.\d+(?:\.\d+)?)"|"language_version"\s*:\s*"(\d+\.\d+(?:\.\d+)?)"[^{}]{0,3000}?"language"\s*:\s*"PHP"/;
// PHP framework debug error pages (Whoops, Ignition) that state no version
const PHP_DEBUG_PAGE = /class=["'][^"']*\bWhoops container\b|<title>[^<]*Whoops! There was an error|window\.ignite\b|spatie\/ignition|facade\/ignition/i;
// a link the website itself publishes to a phpinfo page
const PHPINFO_LINK = /href=["']([^"'#]*(?:phpinfo|php[-_]info)[^"'#]*|[^"'#]*\/info\.php(?:\?[^"'#]*)?)["']/gi;

export const VERSION_HIDDEN = "Not publicly detectable";
export const NOT_DETECTABLE = VERSION_HIDDEN; // kept for older callers
/** PHP is used (indirect evidence), but no response states its exact version. */
export const VERSION_UNCONFIRMED = "Exact version not confirmed";
export const VERSION_CONFLICT = "Not confirmed (conflicting information)";
export const CONFLICT_SOLUTION = "Verify the PHP version in the hosting control panel.";

const LABEL: Record<string, string> = {
  "x-powered-by": "X-Powered-By", server: "Server", "x-aspnet-version": "X-AspNet-Version", "x-aspnetmvc-version": "X-AspNetMvc-Version",
};
const headerLabel = (name: string) => LABEL[name] || name.replace(/(^|-)([a-z])/g, (_, d, c) => `${d}${c.toUpperCase()}`);

export type PhpFetcher = (url: string, opts: SafeFetchOptions) => Promise<SafeResponse>;
export interface PhpOptions {
  /** HTTP client for the extra requests (homepage, REST API, linked phpinfo page). Default: the SSRF-guarded safeFetch. */
  fetcher?: PhpFetcher;
  /** Stops waiting for the extra requests (cancellation / page time limit). */
  signal?: AbortSignal;
  /** false = use only the responses already collected for the page (no extra requests). */
  probe?: boolean;
}

/** PHP information found in one response. */
interface Found { versions: { version: string; evidence: PhpEvidence }[]; php: PhpEvidence[] }
const emptyFound = (): Found => ({ versions: [], php: [] });

/** Method 1: headers that explicitly name PHP (X-Powered-By, Server, a PHP version header, or any header stating PHP/x.y). */
function scanHeaders(headers: Record<string, string> | undefined, where: string): Found {
  const f = emptyFound();
  for (const [name, raw] of Object.entries(headers || {})) {
    if (typeof raw !== "string" || !raw.trim() || name === "set-cookie") continue;
    const source = `${headerLabel(name)} header${where ? ` (${where})` : ""}`;
    const ver = raw.match(PHP_VERSION);
    const plain = PHP_VERSION_HEADER.test(name) ? raw.match(PLAIN_VERSION) : null;
    if (ver || plain) {
      const version = (ver || plain)![1];
      f.versions.push({ version, evidence: { source, value: trunc(raw, 160), indicates: `PHP used, version ${version} declared` } });
    } else if ((name === "x-powered-by" || name === "server" || PHP_VERSION_HEADER.test(name)) && PHP_TOKEN.test(raw)) {
      f.php.push({ source, value: trunc(raw, 160), indicates: "PHP used, no version declared" });
    }
  }
  return f;
}

/** Method 2: phpinfo() output anywhere in a body, and the server signature of an error page (only when the error occurred). */
function scanBody(body: string | undefined, status: number | undefined, where: string): Found {
  const f = emptyFound();
  if (!body) return f;
  const info = body.match(PHPINFO);
  if (info) {
    const version = info[1] || info[2];
    f.versions.push({ version, evidence: { source: `phpinfo() output${where ? ` (${where})` : ""}`, value: `PHP Version ${version}`, indicates: `PHP used, version ${version} published by the page` } });
  }
  if (status !== undefined && status >= 400) {
    const sig = body.match(SIGNATURE)?.[1];
    const ver = sig?.match(PHP_VERSION);
    if (sig && ver) f.versions.push({ version: ver[1], evidence: { source: `Server error page signature${where ? ` (${where}, HTTP ${status})` : ""}`, value: trunc(sig.trim(), 160), indicates: `PHP used, version ${ver[1]} declared` } });
    const at = where ? ` (${where}, HTTP ${status})` : ` (HTTP ${status})`;
    const ig = body.match(IGNITION_VERSION);
    const igVersion = ig?.[1] || ig?.[2];
    if (igVersion) f.versions.push({ version: igVersion, evidence: { source: `Laravel error page report${at}`, value: `"language": "PHP", "language_version": "${igVersion}"`, indicates: `PHP used, version ${igVersion} declared` } });
    else if (PHP_DEBUG_PAGE.test(body)) f.php.push({ source: `PHP framework error page${at}`, value: "Whoops / Ignition debug page (details not shown)", indicates: "PHP used, no version declared" });
  }
  const err = body.match(PHP_ERROR);
  if (err) f.php.push({ source: `PHP error output in the page${where ? ` (${where})` : ""}`, value: `PHP "${err[1]}" message (file path and details not shown)`, indicates: "PHP used, no version declared" });
  return f;
}

/** WordPress evidence in the page's HTML (WordPress requires PHP). */
function wordpressEvidence(html: string | undefined): PhpEvidence | null {
  if (!html) return null;
  const found: string[] = [];
  const gen = html.match(WP_GENERATOR);
  if (gen) found.push(`generator "${trunc(gen[1] || gen[2], 40)}"`);
  if (WP_PATHS.test(html)) found.push("/wp-content/ or /wp-includes/ asset paths");
  if (WP_API.test(html)) found.push("WordPress REST API link (api.w.org)");
  // asset paths alone can come from copied files; the generator tag or a second marker makes it reliable
  if (!gen && found.length < 2) return null;
  return { source: "HTML source", value: found.join("; "), indicates: "WordPress site — WordPress runs on PHP (version not stated)" };
}

const sameSite = (a: URL, b: URL) => a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "");
function sameSiteUrl(href: string | undefined, base: URL): URL | null {
  if (!href) return null;
  try {
    const u = new URL(href.replace(/&amp;/g, "&"), base);
    return (u.protocol === "http:" || u.protocol === "https:") && sameSite(u, base) && !u.username && !u.password ? u : null;
  } catch { return null; }
}
const wpApiLink = (html: string | undefined, base: URL) => { const m = html?.match(WP_API_HREF); return m ? sameSiteUrl(m[1] || m[2], base) : null; };
function phpinfoLinks(html: string | undefined, base: URL): URL[] {
  if (!html) return [];
  const out: URL[] = [];
  for (const m of html.matchAll(PHPINFO_LINK)) {
    const u = sameSiteUrl(m[1], base);
    if (u && !/\/wp-admin\/|\/admin\b|cpanel|plesk/i.test(u.pathname) && !out.some((x) => x.href === u.href)) out.push(u);
  }
  return out;
}

/** Method 1 (redirects): headers of the redirect responses the website itself sent on the way to a page. */
function scanRedirects(hops: SafeResponse["redirectHeaders"], site: URL): { found: Found; checked: { status: number; url: string }[] } {
  const found = emptyFound();
  const checked: { status: number; url: string }[] = [];
  for (const hop of hops || []) {
    let u: URL;
    try { u = new URL(hop.url); } catch { continue; }
    if (!sameSite(u, site)) continue;
    checked.push({ status: hop.status, url: u.href });
    const x = scanHeaders(hop.headers, `redirect ${hop.status} at ${u.href}`);
    found.versions.push(...x.versions);
    found.php.push(...x.php);
  }
  return { found, checked };
}

// ------------------------------------------------------------------ extra requests, once per website (cached)
interface Probe { ok: boolean; url: string; finalUrl?: string; status?: number; found: Found; html?: { wp: PhpEvidence | null; api: string | null; phpinfo: string[] }; error?: string }
const TTL_MS = 10 * 60_000;
const g = globalThis as unknown as { __qaPhpProbes?: WeakMap<PhpFetcher, Map<string, { at: number; p: Promise<Probe> }>> };
const caches = (g.__qaPhpProbes ??= new WeakMap());

function cached(fetcher: PhpFetcher, key: string, run: () => Promise<Probe>): Promise<Probe> {
  let m = caches.get(fetcher);
  if (!m) caches.set(fetcher, (m = new Map()));
  const now = Date.now();
  const hit = m.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.p;
  if (m.size > 500) for (const [k, v] of m) if (now - v.at >= TTL_MS || m.size > 400) m.delete(k);
  const p = run();
  m.set(key, { at: now, p });
  return p;
}

/**
 * GETs one public URL of the website (SSRF-guarded, redirects followed, short time and size limits) and extracts only
 * PHP evidence from it; the response itself is not kept. Results stay on the same website or are discarded.
 */
function probe(fetcher: PhpFetcher, url: URL, site: URL, kind: "page" | "headers" | "phpinfo"): Promise<Probe> {
  return cached(fetcher, `${kind} ${url.href}`, async () => {
    try {
      const r = await fetcher(url.href, { method: "GET", timeoutMs: 10_000, maxBytes: 1_000_000, bodyTypes: kind === "headers" ? /^$/ : /html/i });
      const final = new URL(r.finalUrl || url.href);
      if (!sameSite(final, site)) return { ok: false, url: url.href, error: `redirected outside the website (${final.host})`, found: emptyFound() };
      const where = final.href;
      const body = kind === "headers" ? undefined : r.body?.toString("utf8");
      const h = scanHeaders(r.headers, where);
      const b = scanBody(body, r.status, where);
      const hops = scanRedirects(r.redirectHeaders, site);
      const found = { versions: [...hops.found.versions, ...h.versions, ...b.versions], php: [...hops.found.php, ...h.php, ...b.php] };
      const html = kind === "page" && body ? { wp: wordpressEvidence(body), api: wpApiLink(body, final)?.href ?? null, phpinfo: phpinfoLinks(body, final).map((u) => u.href) } : undefined;
      return { ok: true, url: url.href, finalUrl: final.href, status: r.status, found, html };
    } catch (e) {
      return { ok: false, url: url.href, error: trunc((e as Error).message || String(e), 140), found: emptyFound() };
    }
  });
}

/** Waits for a probe, but no longer than the page's own signal allows. */
function within<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new Error("cancelled"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("cancelled"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then((v) => { signal.removeEventListener("abort", onAbort); resolve(v); }, (e) => { signal.removeEventListener("abort", onAbort); reject(e); });
  });
}

// ------------------------------------------------------------------ combining the evidence
const parts = (v: string) => v.split(".").map(Number);
/** "8.2" and "8.2.15" agree (one is a less precise form of the other); "8.2.15" and "8.1.2" do not. */
const compatible = (a: string, b: string) => { const x = parts(a), y = parts(b); return x.slice(0, Math.min(x.length, y.length)).every((n, i) => n === y[i]); };

function combine(versions: { version: string; evidence: PhpEvidence }[]): { version: string | null; conflict: string[] | null } {
  const distinct = [...new Set(versions.map((v) => v.version))].sort((a, b) => parts(b).length - parts(a).length);
  if (!distinct.length) return { version: null, conflict: null };
  const ok = distinct.every((a) => distinct.every((b) => compatible(a, b)));
  return ok ? { version: distinct[0], conflict: null } : { version: null, conflict: distinct };
}

const dedupe = (ev: PhpEvidence[]) => ev.filter((e, i) => ev.findIndex((x) => x.source === e.source && x.value === e.value) === i);

function attemptFor(method: PhpAttempt["method"], url: string, f: Found, emptyReason: string): PhpAttempt {
  if (f.versions.length) return { method, url, result: "version found", version: f.versions.map((v) => v.version).join(", "), evidence: f.versions.map((v) => `${v.evidence.source}: ${v.evidence.value}`).join(" | ") };
  if (f.php.length) return { method, url, result: "PHP found, no version", evidence: f.php.map((e) => `${e.source}: ${e.value}`).join(" | "), reason: "PHP is named but no version is stated" };
  return { method, url, result: "no PHP information", reason: emptyReason };
}

interface Collected { versions: { version: string; evidence: PhpEvidence }[]; php: PhpEvidence[]; wp: PhpEvidence | null; attempts: PhpAttempt[] }

/** Builds the detection result from everything found. `headers` is the audited response (for the not-detectable record). */
function decide(c: Collected, headers: Record<string, string>, httpStatus?: number): Omit<PhpDetection, "checkedUrl"> {
  const { version, conflict } = combine(c.versions);
  const base = { httpStatus, attempts: c.attempts };
  if (conflict) {
    return { ...base, used: "Yes", version: null, versionLabel: VERSION_CONFLICT, conflictingVersions: conflict, evidence: dedupe(c.versions.map((v) => v.evidence)),
      explanation: `Different PHP version information was found across accessible responses (${conflict.join(", ")}). The actual server version could not be confirmed.` };
  }
  if (version) {
    const evidence = dedupe([...c.versions.filter((v) => compatible(v.version, version)).map((v) => v.evidence), ...c.php]);
    return { ...base, used: "Yes", version, versionLabel: version, evidence, explanation: `PHP is used. Detected version: PHP ${version}.` };
  }
  if (c.php.length || c.wp) {
    return { ...base, used: "Yes", version: null, versionLabel: VERSION_UNCONFIRMED, evidence: dedupe([...c.php, ...(c.wp ? [c.wp] : [])]),
      explanation: `PHP is used${c.wp ? " (WordPress site)" : ""}, but its version is not publicly exposed.` };
  }
  // Nothing conclusive: record what was checked so the result is explainable. No public header explicitly
  // confirms that PHP is absent, so the outcome is always Unknown here.
  const evidence: PhpEvidence[] = [];
  for (const name of ["x-powered-by", "server"]) {
    const v = headers[name];
    const tech = (v || "").split(",").map((s) => s.trim()).map((t) => t.match(OTHER_TECH)?.[1]).filter(Boolean);
    evidence.push({ source: LABEL[name], value: v?.trim() ? trunc(v, 160) : "(not sent)",
      indicates: tech.length ? `Names ${tech.join(", ")} — can coexist with PHP, not conclusive` : "No PHP information" });
  }
  for (const name of ["x-aspnet-version", "x-aspnetmvc-version"]) {
    if (headers[name]?.trim()) evidence.push({ source: LABEL[name], value: trunc(headers[name], 60), indicates: "ASP.NET indicator — can coexist with PHP, not conclusive" });
  }
  const cookies = headers["set-cookie"];
  evidence.push(typeof cookies === "string" && PHP_SESSION_COOKIE.test(cookies)
    ? { source: "Set-Cookie", value: "PHPSESSID=… (value hidden)", indicates: "PHP's default session cookie name, but any software can use it — not conclusive" }
    : { source: "Set-Cookie", value: cookies ? "(cookies set, none named PHPSESSID)" : "(not sent)", indicates: "No PHP session cookie" });
  return { ...base, used: "Unknown", version: null, versionLabel: VERSION_HIDDEN, evidence, explanation: "PHP version could not be confirmed using public website responses." };
}

/** Collects the evidence of the audited response itself (headers + body); no requests. */
function collectOwn(headers: Record<string, string>, httpStatus: number | undefined, html: string | undefined, url: string): Collected {
  const h = scanHeaders(headers, "");
  const b = scanBody(html, httpStatus, "");
  const wp = wordpressEvidence(html);
  return {
    versions: [...h.versions, ...b.versions], php: [...h.php, ...b.php], wp,
    attempts: [
      attemptFor("Response headers", url, h, "no response header names PHP"),
      attemptFor("Server response", url, b, httpStatus !== undefined && httpStatus >= 400 ? "the error page states no PHP version" : "no phpinfo() output; no error response to inspect"),
    ],
  };
}

/** Single-response detection (headers and HTML of one response, no extra requests). */
export function detectPhp(headers: Record<string, string> | undefined, httpStatus?: number, html?: string): Omit<PhpDetection, "checkedUrl"> {
  const h = headers || {};
  return decide(collectOwn(h, httpStatus, html, ""), h, httpStatus);
}

/** Full detection for an audited page: its own response, its same-origin browser requests and the per-website probes. */
export async function detectPhpForPage(raw: Raw, opts: PhpOptions = {}): Promise<Omit<PhpDetection, "checkedUrl">> {
  const res = raw.fetch!;
  const headers = res.headers || {};
  const pageUrl = new URL(res.finalUrl || raw.submittedUrl);
  const body = raw.html ?? (res.status >= 400 ? res.body?.toString("utf8") : undefined);
  const c = collectOwn(headers, res.status, body, pageUrl.href);

  // Method 1 (redirects): the redirect responses on the way to the audited page (already received; no extra requests)
  let submitted: URL | null = null;
  try { submitted = new URL(raw.submittedUrl); } catch { /* keep null */ }
  const hops = scanRedirects(res.redirectHeaders, submitted || pageUrl);
  if (hops.checked.length) {
    c.versions.push(...hops.found.versions);
    c.php.push(...hops.found.php);
    c.attempts.push(attemptFor("Redirect responses", hops.checked.map((x) => `${x.status} ${x.url}`).join(" → "), hops.found, `${hops.checked.length} redirect response(s) checked; none names PHP`));
  } else c.attempts.push({ method: "Redirect responses", url: raw.submittedUrl, result: "skipped", reason: "the URL did not redirect within the website" });

  // same-origin responses the page requested by itself during browser rendering (already collected; no extra requests)
  const net = emptyFound();
  let netChecked = 0;
  for (const e of raw.net || []) {
    if (e.isMain || e.failed) continue;
    let u: URL;
    try { u = new URL(e.url); } catch { continue; }
    if (!sameSite(u, pageUrl)) continue;
    netChecked++;
    const f = scanHeaders(e.headers, u.href);
    net.versions.push(...f.versions);
    net.php.push(...f.php);
  }
  if (netChecked) {
    c.versions.push(...net.versions);
    c.php.push(...net.php);
    c.attempts.push(attemptFor("Same-origin browser requests", `${netChecked} request(s) on ${pageUrl.host}`, net, "no same-origin response names PHP"));
  }

  // never probe a website the audited URL merely redirected to
  if (opts.probe !== false && !raw.blocked && submitted && sameSite(submitted, pageUrl)) {
    const fetcher = opts.fetcher || safeFetch;
    const add = (method: PhpAttempt["method"], p: Probe, emptyReason: string) => {
      if (!p.ok) { c.attempts.push({ method, url: p.url, result: "failed", reason: p.error }); return; }
      c.versions.push(...p.found.versions);
      c.php.push(...p.found.php);
      c.attempts.push(attemptFor(method, p.finalUrl || p.url, p.found, emptyReason));
    };
    const wait = async (p: Promise<Probe>, url: URL) => { try { return await within(p, opts.signal); } catch (e) { return { ok: false, url: url.href, error: (e as Error).message, found: emptyFound() } as Probe; } };

    // Method 1 (homepage): headers of the website's homepage, final response after redirects
    let home: Probe | null = null;
    const homeUrl = new URL("/", pageUrl);
    if (pageUrl.pathname === "/" && !pageUrl.search) {
      c.attempts.push({ method: "Response headers", url: homeUrl.href, result: "skipped", reason: "the audited page is the homepage (its response was checked above)" });
    } else {
      home = await wait(probe(fetcher, homeUrl, pageUrl, "page"), homeUrl);
      add("Response headers", home, "the homepage response names no PHP version");
    }

    // Method 3: WordPress — the REST API URL advertised by the page itself (headers only)
    const wp = c.wp || home?.html?.wp || null;
    if (wp && !c.wp) c.wp = wp;
    const api = wpApiLink(raw.html, pageUrl)?.href || home?.html?.api || null;
    if (!wp) c.attempts.push({ method: "WordPress REST API", url: pageUrl.href, result: "skipped", reason: "not a WordPress site" });
    else if (!api) c.attempts.push({ method: "WordPress REST API", url: pageUrl.href, result: "skipped", reason: "the site advertises no REST API link" });
    else add("WordPress REST API", await wait(probe(fetcher, new URL(api), pageUrl, "headers"), new URL(api)), "the REST API response names no PHP version");

    // Method 4: a phpinfo page, only when the website itself links to it
    const link = phpinfoLinks(raw.html, pageUrl)[0]?.href || home?.html?.phpinfo[0] || null;
    if (!link) c.attempts.push({ method: "Public PHP information page", url: pageUrl.href, result: "skipped", reason: "the website links to no PHP information page" });
    else add("Public PHP information page", await wait(probe(fetcher, new URL(link), pageUrl, "phpinfo"), new URL(link)), "the linked page publishes no PHP version");
  }
  return decide(c, headers, res.status);
}

export const phpSummaryLine = (p: Pick<PhpDetection, "used" | "versionLabel">) => `PHP Used: ${p.used} | Version: ${p.versionLabel}`;

export async function phpCategory(raw: Raw, opts: PhpOptions = {}): Promise<{ cat: Category; php: PhpDetection }> {
  const name = "PHP version detection";
  const checkedUrl = raw.fetch?.finalUrl || raw.submittedUrl;
  let php: PhpDetection;
  let check: Check;
  if (!raw.fetch) {
    php = { used: "Unknown", version: null, versionLabel: VERSION_HIDDEN, checkedUrl, evidence: [],
      explanation: `Not tested: the website could not be reached${raw.fetchError ? ` (${trunc(raw.fetchError, 120)})` : ""}.` };
    check = notTested(name, php.explanation);
  } else {
    php = { ...(await detectPhpForPage(raw, opts)), checkedUrl };
    const extra = { actual: phpSummaryLine(php), evidence: php.evidence.map((e) => `${e.source}: ${e.value} — ${e.indicates}`).join("\n") };
    // a hidden or unconfirmed version is informational, not a website issue: it is neither a pass nor counted as a problem
    check = php.version ? pass(name, `PHP version detected: ${php.version}.`, "network", extra) : notTested(name, php.explanation, extra);
  }
  const cat = makeCategory("php", [check]);
  return { cat: { ...cat, summary: `${phpSummaryLine(php)}. ${php.explanation}` }, php };
}
