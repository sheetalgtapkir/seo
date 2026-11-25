/** URL normalisation, de-duplication and scope rules for Full Website Testing. */

const TRACKING = /^(utm_[a-z]+|gclid|dclid|fbclid|msclkid|yclid|mc_cid|mc_eid|_ga|_gl|igshid)$/i;
const NON_PAGE = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|css|js|mjs|map|json|xml|txt|rss|atom|zip|gz|tgz|rar|7z|tar|mp4|m4v|mp3|wav|ogg|avi|mov|webm|woff2?|ttf|otf|eot|docx?|xlsx?|pptx?|odt|csv|exe|msi|dmg|apk|iso)$/i;
// GET links that may change state or end a session; never visited by the crawler
const UNSAFE = /(^|\/)(log-?out|sign-?out|logoff|delete|remove|unsubscribe|destroy)(\/|\.|\?|$)|[?&](action=(delete|remove|logout)|add-to-cart=|remove_item=|_wpnonce=)/i;

export const stripWww = (host: string) => host.toLowerCase().replace(/^www\./, "");

/**
 * Resolves `raw` against `base` and normalises it: http(s) only, no credentials, no fragment, lower-case host,
 * default port removed, tracking parameters removed and remaining query parameters sorted. Returns null if unusable.
 */
export function normalizeUrl(raw: string, base?: string | URL): URL | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  if (!t || t.length > 2048) return null;
  let u: URL;
  try {
    u = base ? new URL(t, base) : new URL(t);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  u.hash = "";
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  u.search = params.length ? "?" + new URLSearchParams(params).toString() : "";
  return u;
}

/** De-duplication key: scheme, "www." and a trailing slash do not make a different page. */
export function dedupeKey(u: URL): string {
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
  return `${stripWww(u.hostname)}:${u.port}${path || "/"}${u.search}`;
}

/** Same website: same host (www-insensitive) and same explicit port. Subdomains and other domains are out of scope. */
export function inScope(u: URL, start: URL): boolean {
  return stripWww(u.hostname) === stripWww(start.hostname) && u.port === start.port;
}

export const isNonPage = (u: URL) => NON_PAGE.test(u.pathname);
export const isUnsafe = (u: URL) => UNSAFE.test(u.pathname + u.search);

export const SELECTION_RULE =
  "The starting URL is always tested first. The remaining eligible URLs are ordered by path depth (fewest '/' segments first, " +
  "i.e. pages closest to the home page), then alphabetically; the first N (the maximum page count) are tested. The order does not depend on network timing.";

export function pathDepth(u: URL): number {
  return u.pathname.split("/").filter(Boolean).length;
}

/** Deterministic test order (see SELECTION_RULE). */
export function orderForTesting(start: URL, others: URL[]): URL[] {
  const rest = [...others].sort((a, b) => pathDepth(a) - pathDepth(b) || dedupeKey(a).localeCompare(dedupeKey(b)));
  return [start, ...rest];
}

/** Hides query strings in URLs shown in logs and messages (they may carry tokens). */
export function safeDisplayUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.search ? `${u.origin}${u.pathname}?…` : `${u.origin}${u.pathname}`;
  } catch {
    return String(url).slice(0, 200);
  }
}
