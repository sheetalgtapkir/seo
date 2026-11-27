import { safeFetch } from "../security/safeFetch";
import type { DomData } from "./collect";

/**
 * Broken internal links (HTTP 404). Only a link whose destination answered HTTP 404 twice (HEAD, then a confirming GET)
 * is reported; a timeout, network
 * error, blocked address, access restriction (401/403) or server error (5xx) is never treated as a 404.
 */

/** One internal destination linked from the page (the first visible link to it describes it). */
export interface LinkTarget {
  url: string;
  text: string;
  section: string;
  visible: boolean;
}

/** A confirmed broken internal link. */
export interface BrokenLink extends LinkTarget {
  status: 404;
  /** Screenshot of the link outlined in red on the page (file name in the job folder), when it could be captured. */
  screenshot?: string;
  /** Screen size the screenshot was taken at. */
  viewport?: string;
}

const MAX_TARGETS = 200;
const CONCURRENCY = 6;
const REQUEST_TIMEOUT_MS = 10_000;
const BUDGET_MS = 90_000;

const hostKey = (h: string) => h.toLowerCase().replace(/^www\./, "");

/** The URL without its #fragment, or "" when it is not an http(s) address. */
export function linkKey(href: string, base?: string): string {
  try {
    const u = new URL(href, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    u.hash = "";
    return u.toString();
  } catch {
    return "";
  }
}

/**
 * Unique internal destinations of the page's links: same website (host, ignoring "www."), http(s) only, not a link to
 * this page itself (e.g. "#top"). External, mailto:, tel: and javascript: links are left out.
 */
export function internalLinkTargets(links: DomData["links"], pageUrl: string): LinkTarget[] {
  let page: URL;
  try { page = new URL(pageUrl); } catch { return []; }
  const self = linkKey(pageUrl);
  const byUrl = new Map<string, LinkTarget>();
  for (const l of links) {
    const url = linkKey(l.href, pageUrl);
    if (!url || url === self) continue;
    if (hostKey(new URL(url).hostname) !== hostKey(page.hostname)) continue;
    const prev = byUrl.get(url);
    const t: LinkTarget = { url, text: (l.text || "").trim(), section: l.section || "", visible: !!l.visible };
    // a visible link describes the destination best (it is what the screenshot shows)
    if (!prev || (!prev.visible && t.visible)) byUrl.set(url, t);
  }
  return [...byUrl.values()].slice(0, MAX_TARGETS);
}

/** HTTP status of the destination (redirects followed), or null when it could not be verified. Never throws. */
async function statusOf(url: string, method: "HEAD" | "GET"): Promise<number | null> {
  try {
    const r = await safeFetch(url, { method, timeoutMs: REQUEST_TIMEOUT_MS, maxBytes: 256 * 1024 });
    return r.status;
  } catch {
    return null; // timeout, network error, blocked address: unverified, not a 404
  }
}

/**
 * Checks each destination and returns those that answered HTTP 404 on two requests. Destinations not reached within the
 * time budget are not checked and never reported.
 */
export async function find404s(targets: LinkTarget[]): Promise<{ broken: BrokenLink[]; checked: number; unverified: number }> {
  const deadline = Date.now() + BUDGET_MS;
  const broken: BrokenLink[] = [];
  let checked = 0, unverified = 0, next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const t = targets[next++];
      if (Date.now() > deadline) { unverified++; continue; }
      // a quick HEAD request first; a server that does not support HEAD is asked with GET
      let first = await statusOf(t.url, "HEAD");
      if (first === 400 || first === 405 || first === 501) first = await statusOf(t.url, "GET");
      if (first === null) { unverified++; continue; }
      checked++;
      if (first !== 404) continue;
      // confirm with a full GET (what a visitor's browser does): it must also answer 404
      if ((await statusOf(t.url, "GET")) === 404) broken.push({ ...t, status: 404 });
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
  // page order, not completion order
  const order = new Map(targets.map((t, i) => [t.url, i]));
  broken.sort((a, b) => order.get(a.url)! - order.get(b.url)!);
  return { broken, checked, unverified };
}

/** "Footer link", "Navigation link"… from the place recorded by the browser. */
export function linkPlace(section: string): string {
  const s = section.trim();
  if (/^Footer/.test(s)) return "Footer link";
  if (/^Header/.test(s)) return "Header link";
  if (/^Navigation/.test(s)) return "Navigation link";
  if (/^Sidebar/.test(s)) return "Sidebar link";
  return "Link";
}
