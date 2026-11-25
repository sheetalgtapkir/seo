import { describe, expect, it } from "vitest";
import { detectPhp, phpCategory, type PhpFetcher } from "@/lib/audit/categories/php";
import type { NetEntry, Raw } from "@/lib/audit/collect";
import type { SafeResponse } from "@/lib/security/safeFetch";

const response = (headers: Record<string, string>, status = 200, url = "https://example.com/", body = ""): SafeResponse => ({
  url, finalUrl: url, status, headers, redirects: [], body: Buffer.from(body), truncated: false, ttfbMs: 1, totalMs: 1,
});
const raw = (fetch?: SafeResponse, fetchError?: string, extra: Partial<Raw> = {}): Raw => ({
  submittedUrl: fetch?.url || "https://example.com/", jobDir: "", fetch, fetchError, net: [], consoleErrors: [], consoleWarnings: [], pageErrors: [],
  viewports: [], guard: { blocked: [], privateResponses: [] }, screenshots: [], ...extra,
});
/** Detection from the audited response only (no extra requests). */
const run = (headers: Record<string, string>, status = 200) => phpCategory(raw(response(headers, status)), { probe: false });

/** Fake website: path → response; records every request (URL + options). Unknown paths are 404. */
function site(origin: string, pages: Record<string, { headers?: Record<string, string>; status?: number; body?: string; redirect?: string }>) {
  const calls: { url: string; bodyTypes?: string }[] = [];
  const fetcher: PhpFetcher = async (url, opts) => {
    calls.push({ url, bodyTypes: opts.bodyTypes?.source });
    const u = new URL(url);
    const p = pages[u.pathname + u.search];
    if (!p) return response({}, 404, url, "<h1>Not found</h1>");
    const finalUrl = p.redirect || url;
    return { ...response(p.headers || {}, p.status ?? 200, url, p.body || ""), finalUrl };
  };
  const page = (path: string, extra: Partial<Raw> = {}) => {
    const p = pages[path] || {};
    const url = origin + path;
    return raw(response(p.headers || {}, p.status ?? 200, url, p.body || ""), undefined, { html: p.body, ...extra });
  };
  return { fetcher, calls, page };
}

describe("PHP detection — version found (Case A)", () => {
  it("reads the version from X-Powered-By and passes", async () => {
    const { cat, php } = await run({ "x-powered-by": "PHP/8.2.15" });
    expect(php).toMatchObject({ used: "Yes", version: "8.2.15", versionLabel: "8.2.15" });
    expect(php.explanation).toBe("PHP is used. Detected version: PHP 8.2.15.");
    expect(cat.status).toBe("PASS");
    expect(cat.summary).toContain("PHP Used: Yes | Version: 8.2.15");
    expect(php.evidence[0]).toMatchObject({ source: "X-Powered-By header", value: "PHP/8.2.15" });
  });
  it("keeps distro suffixes out of the version and reads it from the Server header", () => {
    expect(detectPhp({ "x-powered-by": "PHP/7.4.3-4ubuntu2.19" }).version).toBe("7.4.3");
    const d = detectPhp({ server: "Apache/2.4.41 (Ubuntu) PHP/8.1.2 OpenSSL/3.0.2" });
    expect(d).toMatchObject({ used: "Yes", version: "8.1.2" });
    expect(d.evidence[0].source).toBe("Server header");
  });
  it("reads an explicit PHP version header", () => {
    expect(detectPhp({ "x-php-version": "8.2.10" })).toMatchObject({ used: "Yes", version: "8.2.10" });
  });
  it("does not hardcode versions", () => {
    expect(detectPhp({ "x-powered-by": "PHP/9.0.1" }).version).toBe("9.0.1");
  });
});

describe("PHP detection — used, version unavailable (Case B)", () => {
  it("X-Powered-By: PHP without a version is informational (version not publicly detectable), never a warning", async () => {
    const { cat, php } = await run({ "x-powered-by": "PHP" });
    expect(php).toMatchObject({ used: "Yes", version: null, versionLabel: "Exact version not confirmed" });
    expect(php.explanation).toBe("PHP is used, but its version is not publicly exposed.");
    expect(cat.status).toBe("NOT TESTED");
    expect(cat.checks.filter((c) => c.status === "WARNING" || c.status === "FAIL")).toEqual([]);
    expect(cat.summary).toContain("PHP Used: Yes | Version: Exact version not confirmed");
  });
  it("malformed versions are not reported as a version", () => {
    for (const v of ["PHP/", "PHP/abc", "PHP/8..2", "PHP/x8.1"]) expect(detectPhp({ "x-powered-by": v })).toMatchObject({ used: "Yes", version: null });
  });
  it("explicit PHP evidence is reported even alongside other technologies", () => {
    expect(detectPhp({ "x-powered-by": "ASP.NET, PHP/8.3.1" })).toMatchObject({ used: "Yes", version: "8.3.1" });
    expect(detectPhp({ "x-powered-by": "Express, PHP" })).toMatchObject({ used: "Yes", version: null });
  });
});

describe("PHP detection — PHPSESSID cookie alone", () => {
  it("is not conclusive: Unknown / not an issue, cookie value hidden", async () => {
    const { cat, php } = await run({ "set-cookie": "lang=en; Path=/, PHPSESSID=abc123secret; path=/; HttpOnly" });
    expect(php).toMatchObject({ used: "Unknown", version: null, versionLabel: "Not publicly detectable" });
    expect(cat.status).toBe("NOT TESTED");
    expect(php.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ source: "Set-Cookie", indicates: expect.stringMatching(/not conclusive/) })]));
    expect(JSON.stringify(php)).not.toContain("abc123secret");
  });
});

describe("PHP detection — other technology indicators never mean 'not used'", () => {
  it.each([
    [{ "x-powered-by": "Express" }], [{ "x-powered-by": "Next.js" }], [{ "x-powered-by": "Nuxt" }], [{ "x-powered-by": "ASP.NET" }],
    [{ "x-aspnet-version": "4.0.30319" }], [{ "x-aspnetmvc-version": "5.2" }], [{ "x-powered-by": "Express", "set-cookie": "PHPSESSID=1" }],
  ] as Record<string, string>[][])("%o -> Unknown", async (headers) => {
    const { cat, php } = await run(headers);
    expect(php).toMatchObject({ used: "Unknown", versionLabel: "Not publicly detectable" });
    expect(cat.status).toBe("NOT TESTED");
  });
  it("records the indicator as non-conclusive evidence", async () => {
    expect((await run({ "x-powered-by": "Next.js" })).php.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "X-Powered-By", value: "Next.js", indicates: expect.stringMatching(/can coexist with PHP/) }),
    ]));
  });
  it("no header combination produces PHP Used: No", () => {
    const samples: Record<string, string>[] = [{}, { server: "nginx" }, { "x-powered-by": "Express" }, { "x-aspnet-version": "4.0" }, { "set-cookie": "PHPSESSID=1" }, { server: "Microsoft-IIS/10.0", "x-powered-by": "ASP.NET" }];
    for (const h of samples) for (const s of [200, 404, 500]) expect(detectPhp(h, s).used).not.toBe("No");
  });
});

describe("PHP detection — not confirmed (Case C)", () => {
  it("absence of PHP headers never means 'not used'", async () => {
    for (const headers of [{}, { server: "nginx" }, { server: "Apache" }, { server: "cloudflare", "x-powered-by": "WordPress" }, { "set-cookie": "sid=1" }] as Record<string, string>[]) {
      const { cat, php } = await run(headers);
      expect(php.used).toBe("Unknown");
      expect(php.versionLabel).toBe("Not publicly detectable");
      expect(php.explanation).toBe("PHP version could not be confirmed using public website responses.");
      expect(cat.status).toBe("NOT TESTED");
      expect(cat.summary).toContain("PHP Used: Unknown | Version: Not publicly detectable");
    }
  });
  it("records what was checked as evidence", async () => {
    const { php } = await run({ server: "nginx" });
    expect(php.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "Server", value: "nginx" }),
      expect.objectContaining({ source: "X-Powered-By", value: "(not sent)" }),
    ]));
  });
  it("tolerates missing, empty or odd header maps", () => {
    expect(detectPhp(undefined).used).toBe("Unknown");
    expect(detectPhp({ "x-powered-by": "", server: "   " }).used).toBe("Unknown");
    expect(detectPhp({ "x-powered-by": "PHPMailer" }).used).toBe("Unknown");
  });
  it("never takes a web server version for a PHP version", () => {
    for (const server of ["Apache/2.4.58 (Ubuntu)", "nginx/1.24.0", "LiteSpeed", "LiteSpeed/6.1.2"]) expect(detectPhp({ server }).version).toBeNull();
  });
});

describe("PHP detection — WordPress evidence in the HTML", () => {
  const wpHtml = '<html><head><meta name="generator" content="WordPress 6.6.2"><link rel="https://api.w.org/" href="https://example.com/wp-json/"><link rel="stylesheet" href="https://example.com/wp-content/themes/x/style.css"></head></html>';
  const withHtml = (headers: Record<string, string>, html: string) => phpCategory({ ...raw(response(headers)), html }, { probe: false });
  it("a WordPress page uses PHP; the version is not invented", async () => {
    const { cat, php } = await withHtml({ server: "Apache" }, wpHtml);
    expect(php).toMatchObject({ used: "Yes", version: null, versionLabel: "Exact version not confirmed" });
    expect(php.explanation).toContain("WordPress site");
    expect(php.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ source: "HTML source", value: expect.stringContaining("WordPress 6.6.2") })]));
    expect(cat.status).toBe("NOT TESTED");
    expect(JSON.stringify(php)).not.toMatch(/[78]\.\d/); // no PHP version guessed from WordPress or Apache
  });
  it("a version stated in a header still wins on a WordPress page", async () => {
    expect((await withHtml({ "x-powered-by": "PHP/8.2.15" }, wpHtml)).php).toMatchObject({ used: "Yes", version: "8.2.15" });
  });
  it("a single wp-content path alone is not reliable evidence", async () => {
    expect((await withHtml({}, '<img src="/wp-content/uploads/a.jpg">')).php.used).toBe("Unknown");
    expect((await withHtml({}, '<img src="/wp-content/uploads/a.jpg"><script src="/wp-includes/js/jquery.js"></script><link rel="https://api.w.org/" href="/wp-json/">')).php.used).toBe("Yes");
  });
});

describe("PHP detection — HTTP errors and unreachable sites", () => {
  it("still uses PHP headers on an error response", async () => {
    const { cat, php } = await run({ "x-powered-by": "PHP/8.0.30" }, 500);
    expect(php).toMatchObject({ used: "Yes", version: "8.0.30", httpStatus: 500 });
    expect(cat.status).toBe("PASS");
  });
  it("does not conclude non-use from an error response", async () => {
    const { cat, php } = await run({ "x-powered-by": "Express" }, 404);
    expect(php.used).toBe("Unknown");
    expect(cat.status).toBe("NOT TESTED");
    expect((await run({}, 403)).php.used).toBe("Unknown");
  });
  it("unreachable site is NOT TESTED with PHP usage Unknown", async () => {
    const { cat, php } = await phpCategory(raw(undefined, "Connection refused by the server"));
    expect(php).toMatchObject({ used: "Unknown", versionLabel: "Not publicly detectable", evidence: [] });
    expect(php.explanation).toContain("could not be reached");
    expect(cat.status).toBe("NOT TESTED");
  });
});

// ------------------------------------------------------------------ all detection methods, against fake websites
describe("PHP detection — every safe method, combined", () => {
  it("1. a website that exposes its PHP version on the homepage (inner page hides it)", async () => {
    const s = site("https://exposed.test", { "/about/": { headers: { server: "nginx" } }, "/": { headers: { "x-powered-by": "PHP/8.2.15" } } });
    const { php, cat } = await phpCategory(s.page("/about/"), { fetcher: s.fetcher });
    expect(php).toMatchObject({ used: "Yes", version: "8.2.15" });
    expect(cat.status).toBe("PASS");
    expect(php.evidence).toEqual([expect.objectContaining({ source: "X-Powered-By header (https://exposed.test/)", value: "PHP/8.2.15" })]);
    expect(php.attempts).toEqual(expect.arrayContaining([expect.objectContaining({ method: "Response headers", url: "https://exposed.test/", result: "version found", version: "8.2.15" })]));
  });

  it("2. a website that hides its PHP version: INFO, nothing guessed", async () => {
    const s = site("https://hidden.test", { "/shop/": { headers: { "x-powered-by": "PHP", server: "Apache/2.4.58" } }, "/": { headers: { server: "Apache/2.4.58" } } });
    const { php, cat } = await phpCategory(s.page("/shop/"), { fetcher: s.fetcher });
    expect(php).toMatchObject({ used: "Yes", version: null, versionLabel: "Exact version not confirmed", explanation: "PHP is used, but its version is not publicly exposed." });
    expect(cat.status).toBe("NOT TESTED");
    expect(JSON.stringify(php.evidence)).not.toMatch(/version \d/);
  });

  it("3. a WordPress website: the advertised REST API is checked (headers only); the WordPress version is never used", async () => {
    const html = '<meta name="generator" content="WordPress 6.6.2"><link rel="https://api.w.org/" href="https://wp.test/wp-json/"><link rel="stylesheet" href="/wp-content/themes/x/s.css">';
    const found = site("https://wp.test", { "/": { body: html }, "/wp-json/": { headers: { "x-powered-by": "PHP/8.1.29" } } });
    const r = await phpCategory(found.page("/"), { fetcher: found.fetcher });
    expect(r.php).toMatchObject({ used: "Yes", version: "8.1.29" });
    expect(found.calls).toEqual([{ url: "https://wp.test/wp-json/", bodyTypes: "^$" }]); // body not downloaded
    const hidden = site("https://wp.test", { "/": { body: html }, "/wp-json/": { headers: { server: "LiteSpeed" } } });
    const h = await phpCategory(hidden.page("/"), { fetcher: hidden.fetcher });
    expect(h.php).toMatchObject({ used: "Yes", version: null, versionLabel: "Exact version not confirmed" });
    expect(h.php.explanation).toContain("WordPress site");
    expect(h.php.versionLabel).not.toMatch(/\d/); // the WordPress version (6.6.2) is evidence of WordPress only, never a PHP version
  });

  it("3b. a WordPress site without an advertised REST API link: no URL is guessed", async () => {
    const s = site("https://wp2.test", { "/": { body: '<meta name="generator" content="WordPress 6.5"><script src="/wp-includes/js/x.js"></script>' } });
    const r = await phpCategory(s.page("/"), { fetcher: s.fetcher });
    expect(s.calls).toEqual([]);
    expect(r.php.attempts).toEqual(expect.arrayContaining([expect.objectContaining({ method: "WordPress REST API", result: "skipped", reason: "the site advertises no REST API link" })]));
  });

  it("4. a non-WordPress PHP website: version from a naturally occurring error page signature only", async () => {
    const sig = "<html><body><h1>Not Found</h1><address>Apache/2.4.41 (Ubuntu) PHP/7.4.3 Server at php.test Port 443</address></body></html>";
    const err = site("https://php.test", { "/missing": { status: 404, body: sig, headers: { server: "Apache/2.4.41 (Ubuntu)" } } });
    const r = await phpCategory(err.page("/missing"), { fetcher: err.fetcher });
    expect(r.php).toMatchObject({ used: "Yes", version: "7.4.3" });
    expect(r.php.evidence[0]).toMatchObject({ source: expect.stringContaining("Server error page signature"), value: expect.stringContaining("PHP/7.4.3") });
    // the same text on a normal (200) page is page content, not a server signature
    const ok = site("https://php2.test", { "/blog": { body: sig } });
    expect((await phpCategory(ok.page("/blog"), { fetcher: ok.fetcher })).php.version).toBeNull();
    // a PHPSESSID cookie with an Apache version is still no PHP version
    const cookie = site("https://php3.test", { "/": { headers: { server: "Apache/2.4.58", "set-cookie": "PHPSESSID=x" } } });
    expect((await phpCategory(cookie.page("/"), { fetcher: cookie.fetcher })).php).toMatchObject({ used: "Unknown", version: null });
  });

  it("5. a website that does not use PHP: INFO (could not be confirmed), never a version", async () => {
    const s = site("https://node.test", { "/pricing": { headers: { "x-powered-by": "Express" } }, "/": { headers: { "x-powered-by": "Next.js" } } });
    const { php, cat } = await phpCategory(s.page("/pricing"), { fetcher: s.fetcher });
    expect(php).toMatchObject({ used: "Unknown", version: null, explanation: "PHP version could not be confirmed using public website responses." });
    expect(cat.status).toBe("NOT TESTED");
  });

  it("6. conflicting versions across endpoints: none is chosen, the conflict is reported", async () => {
    const s = site("https://mixed.test", { "/contact": { headers: { "x-powered-by": "PHP/8.2.15" } }, "/": { headers: { "x-powered-by": "PHP/7.4.33" } } });
    const { php, cat } = await phpCategory(s.page("/contact"), { fetcher: s.fetcher });
    expect(php).toMatchObject({ used: "Yes", version: null, versionLabel: "Not confirmed (conflicting information)", conflictingVersions: ["8.2.15", "7.4.33"] });
    expect(php.evidence.map((e) => e.value)).toEqual(["PHP/8.2.15", "PHP/7.4.33"]);
    expect(cat.status).toBe("NOT TESTED");
  });

  it("consistent versions of different precision agree on the most precise one", async () => {
    const s = site("https://same.test", { "/a": { headers: { "x-powered-by": "PHP/8.2" } }, "/": { headers: { server: "Apache PHP/8.2.15" } } });
    expect((await phpCategory(s.page("/a"), { fetcher: s.fetcher })).php).toMatchObject({ version: "8.2.15" });
  });

  it("a phpinfo page is read only when the website links to it; admin areas are never requested", async () => {
    const linked = site("https://info.test", { "/": { body: '<a href="/tools/phpinfo.php">Server info</a>' }, "/tools/phpinfo.php": { body: "<title>PHP 8.3.4 - phpinfo()</title><h1 class=\"p\">PHP Version 8.3.4</h1><tr><td>DOCUMENT_ROOT</td><td>/var/www/secret</td></tr>" } });
    const r = await phpCategory(linked.page("/"), { fetcher: linked.fetcher });
    expect(r.php.version).toBe("8.3.4");
    expect(JSON.stringify(r.php)).not.toContain("/var/www/secret"); // only the version is kept
    const unlinked = site("https://plain.test", { "/": { body: "<p>hello</p>" }, "/info.php": { body: "<h1 class=\"p\">PHP Version 8.0.1</h1>" } });
    expect((await phpCategory(unlinked.page("/"), { fetcher: unlinked.fetcher })).php.version).toBeNull();
    expect(unlinked.calls).toEqual([]); // no URL guessing
    const admin = site("https://adm.test", { "/": { body: '<a href="/wp-admin/phpinfo.php">x</a>' } });
    await phpCategory(admin.page("/"), { fetcher: admin.fetcher });
    expect(admin.calls).toEqual([]);
  });

  it("same-origin responses the page requested itself are checked; other websites are ignored", async () => {
    const net: NetEntry[] = [
      { url: "https://cdn.other.test/lib.js", type: "script", status: 200, size: 1, headers: { "x-powered-by": "PHP/5.6.40" } },
      { url: "https://app.test/ajax.php?a=1", type: "xhr", status: 200, size: 1, headers: { "x-powered-by": "PHP/8.1.2" } },
    ];
    const s = site("https://app.test", {});
    const { php } = await phpCategory(s.page("/", { net }), { fetcher: s.fetcher });
    expect(php.version).toBe("8.1.2");
  });

  it("the homepage, REST API and phpinfo requests are made once per website (cached across pages)", async () => {
    const s = site("https://many.test", { "/": { headers: { server: "nginx" }, body: '<link rel="https://api.w.org/" href="/wp-json/"><meta name="generator" content="WordPress 6"><a href="/phpinfo.php">i</a>' } });
    for (const p of ["/a", "/b", "/c", "/d"]) await phpCategory(s.page(p), { fetcher: s.fetcher });
    expect(s.calls.map((c) => new URL(c.url).pathname).sort()).toEqual(["/", "/phpinfo.php", "/wp-json/"]);
  });

  it("never probes a website the audited URL only redirected to, and survives failing requests", async () => {
    const off = site("https://moved.test", {});
    const page = off.page("/old");
    page.fetch = { ...page.fetch!, finalUrl: "https://elsewhere.test/new" };
    await phpCategory(page, { fetcher: off.fetcher });
    expect(off.calls).toEqual([]);
    const failing: PhpFetcher = async () => { throw new Error("timeout"); };
    const r = await phpCategory(raw(response({}, 200, "https://down.test/x")), { fetcher: failing });
    expect(r.php.used).toBe("Unknown");
    expect(r.php.attempts).toEqual(expect.arrayContaining([expect.objectContaining({ method: "Response headers", url: "https://down.test/", result: "failed", reason: "timeout" })]));
  });
});

describe("PHP detection — redirect responses, PHP error output, framework error pages", () => {
  const hop = (url: string, status: number, headers: Record<string, string>) => ({ url, status, headers });

  it("a PHP version in a redirect response of the audited URL is found, with the redirect as evidence", async () => {
    const res = { ...response({ server: "LiteSpeed" }, 200, "http://redir.test/"), finalUrl: "https://redir.test/",
      redirects: [{ url: "http://redir.test/", status: 301, location: "https://redir.test/" }],
      redirectHeaders: [hop("http://redir.test/", 301, { location: "https://redir.test/", "x-powered-by": "PHP/8.3.7" })] };
    const { php, cat } = await phpCategory(raw(res), { probe: false });
    expect(php).toMatchObject({ used: "Yes", version: "8.3.7", versionLabel: "8.3.7" });
    expect(php.evidence[0]).toMatchObject({ source: "X-Powered-By header (redirect 301 at http://redir.test/)", value: "PHP/8.3.7" });
    expect(cat.status).toBe("PASS");
    expect(php.attempts).toEqual(expect.arrayContaining([expect.objectContaining({ method: "Redirect responses", result: "version found", version: "8.3.7" })]));
  });

  it("redirect responses without PHP information are recorded as checked; a URL without redirects is recorded as skipped", async () => {
    const res = { ...response({}, 200, "https://www.r.test/"), finalUrl: "https://r.test/",
      redirectHeaders: [hop("https://www.r.test/", 301, { location: "https://r.test/", "x-redirect-by": "WordPress", server: "LiteSpeed" })] };
    const { php } = await phpCategory(raw(res), { probe: false });
    expect(php.version).toBeNull();
    expect(php.attempts).toEqual(expect.arrayContaining([expect.objectContaining({ method: "Redirect responses", result: "no PHP information" })]));
    const none = await run({});
    expect(none.php.attempts).toEqual(expect.arrayContaining([expect.objectContaining({ method: "Redirect responses", result: "skipped" })]));
  });

  it("a redirect response of another website is never used", async () => {
    const res = { ...response({}, 200, "https://mine.test/"), finalUrl: "https://mine.test/",
      redirectHeaders: [hop("https://tracker.example/", 302, { "x-powered-by": "PHP/5.6.40" })] };
    const { php } = await phpCategory(raw(res), { probe: false });
    expect(php.version).toBeNull();
  });

  it("the homepage probe also checks its redirect responses", async () => {
    const fetcher: PhpFetcher = async (url) => ({ ...response({ server: "nginx" }, 200, url, "<html></html>"), finalUrl: "https://www.hp.test/",
      redirectHeaders: [hop("https://hp.test/", 301, { "x-powered-by": "PHP/8.2.20" })] });
    const { php } = await phpCategory(raw(response({}, 200, "https://hp.test/about/")), { fetcher });
    expect(php).toMatchObject({ used: "Yes", version: "8.2.20" });
  });

  const phpWarning = '<p>Hello</p><br />\n<b>Warning</b>:  Undefined variable $title in <b>/var/www/html/wp-content/themes/x/header.php</b> on line <b>12</b><br />';
  const uncaught = '<br />\n<b>Fatal error</b>:  Uncaught Error: Call to undefined function foo() in /home/site/public_html/index.php:7\nStack trace:\n#0 {main}\n  thrown in <b>/home/site/public_html/index.php</b> on line <b>7</b><br />';
  it("PHP error output that the page printed by itself shows PHP is used, without a version and without the file path", async () => {
    for (const body of [phpWarning, uncaught]) {
      const { php, cat } = await phpCategory({ ...raw(response({ server: "Apache" }, 200, "https://err.test/", body)), html: body }, { probe: false });
      expect(php).toMatchObject({ used: "Yes", version: null, versionLabel: "Exact version not confirmed" });
      expect(cat.status).toBe("NOT TESTED");
      expect(php.evidence.some((e) => e.source.startsWith("PHP error output"))).toBe(true);
      expect(JSON.stringify(php)).not.toMatch(/\/var\/www|public_html|header\.php|index\.php/); // no server paths exposed
    }
  });

  it("a tutorial that shows a PHP error as escaped text is not PHP error output", async () => {
    const body = "<pre>&lt;b&gt;Warning&lt;/b&gt;: Undefined variable $x in &lt;b&gt;/x.php&lt;/b&gt; on line &lt;b&gt;3&lt;/b&gt;</pre>";
    const { php } = await phpCategory({ ...raw(response({}, 200, "https://blog.test/", body)), html: body }, { probe: false });
    expect(php.used).toBe("Unknown");
  });

  const ignition = '<html><head><title>Server Error</title></head><body><script>window.data = {"report":{"notifier":"Laravel Client","language":"PHP","framework_version":"10.48.4","language_version":"8.2.18","exception_class":"ErrorException"}};</script></body></html>';
  it("a Laravel error page that occurred naturally states the PHP runtime version (not the framework version)", async () => {
    const { php, cat } = await phpCategory({ ...raw(response({}, 500, "https://lara.test/x", ignition)), html: ignition }, { probe: false });
    expect(php).toMatchObject({ used: "Yes", version: "8.2.18" });
    expect(php.evidence[0].source).toContain("Laravel error page report");
    expect(cat.status).toBe("PASS");
  });

  it("the same report text on a normal (200) page is not used, so page content cannot fake a version", async () => {
    const { php } = await phpCategory({ ...raw(response({}, 200, "https://lara.test/docs", ignition)), html: ignition }, { probe: false });
    expect(php.version).toBeNull();
  });

  it("never confuses PHP with the Zend Engine, Composer requirements, server versions or cookies", async () => {
    const body = '<p>Powered by Zend Engine v4.2.18</p><script type="application/json">{"require":{"php":">=8.1","laravel/framework":"^10.0"}}</script>';
    const { php } = await phpCategory({ ...raw(response({ server: "Apache/2.4.58 (Ubuntu)", "x-litespeed-cache": "hit", "set-cookie": "PHPSESSID=abc; path=/" }, 200, "https://mix.test/", body)), html: body }, { probe: false });
    expect(php).toMatchObject({ version: null, versionLabel: "Not publicly detectable" });
  });
});
