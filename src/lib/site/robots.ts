/**
 * Minimal robots.txt parser (RFC 9309): user-agent groups, Allow/Disallow with "*" and "$" wildcards,
 * longest-match precedence (Allow wins ties), Crawl-delay and Sitemap lines.
 */

export const ROBOTS_AGENT = "AIWebsiteQA"; // product token in the tool's User-Agent

interface Rule { allow: boolean; path: string; re: RegExp }
export interface Robots {
  rules: Rule[];
  crawlDelaySec?: number;
  sitemaps: string[];
  agent: string; // which group applied ("*", the tool's token, or "none")
}

const toRegex = (path: string) => {
  const anchored = path.endsWith("$");
  const body = (anchored ? path.slice(0, -1) : path).split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp("^" + body + (anchored ? "$" : ""));
};

// percent-encode for comparison the same way URL paths are encoded
const encodePath = (p: string) => {
  try {
    return encodeURI(decodeURI(p));
  } catch {
    return p;
  }
};

export function parseRobots(text: string, agent = ROBOTS_AGENT): Robots {
  type Group = { agents: string[]; rules: Rule[]; delay?: number };
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let cur: Group | null = null;
  let lastWasAgent = false;
  for (const line of text.replace(/^﻿/, "").split(/\r?\n|\r/)) {
    const clean = line.replace(/#.*$/, "").trim();
    const m = clean.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === "sitemap") { if (val) sitemaps.push(val); continue; }
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === "allow" || key === "disallow") {
      if (!val) continue; // empty Disallow = allow everything
      const path = encodePath(val);
      cur.rules.push({ allow: key === "allow", path, re: toRegex(path) });
    } else if (key === "crawl-delay") {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) cur.delay = n;
    }
  }
  const token = agent.toLowerCase();
  let chosen = groups.filter((g) => g.agents.some((a) => a === token));
  let used = agent;
  if (!chosen.length) { chosen = groups.filter((g) => g.agents.includes("*")); used = "*"; }
  if (!chosen.length) used = "none";
  const delays = chosen.map((g) => g.delay).filter((d): d is number => d !== undefined);
  return { rules: chosen.flatMap((g) => g.rules), crawlDelaySec: delays.length ? Math.max(...delays) : undefined, sitemaps, agent: used };
}

/** True if the path (+ query) may be crawled. /robots.txt itself is always allowed. */
export function isAllowed(robots: Robots | null, u: URL): boolean {
  if (!robots) return true;
  const target = u.pathname + u.search;
  if (u.pathname === "/robots.txt") return true;
  let best: Rule | null = null;
  for (const r of robots.rules) {
    if (!r.re.test(target)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow && !best.allow)) best = r;
  }
  return !best || best.allow;
}

/** Plain-JSON form of parsed rules (for saving a job to disk); robotsFromJSON rebuilds the matchers. */
export type RobotsJSON = Omit<Robots, "rules"> & { rules: { allow: boolean; path: string }[] };
export const robotsToJSON = (r: Robots | null | undefined): RobotsJSON | null =>
  r ? { ...r, rules: r.rules.map(({ allow, path }) => ({ allow, path })) } : null;
export const robotsFromJSON = (j: RobotsJSON | null | undefined): Robots | null =>
  j ? { ...j, rules: j.rules.map((x) => ({ ...x, re: toRegex(x.path) })) } : null;

/** robots.txt that disallows everything (used when robots.txt could not be fetched because of a server error, per RFC 9309). */
export const DISALLOW_ALL: Robots = { rules: [{ allow: false, path: "/", re: /^\// }], sitemaps: [], agent: "unreachable" };
