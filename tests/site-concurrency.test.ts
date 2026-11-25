/**
 * Full Website Testing with controlled concurrency: every discovered page processed, at most N pages at once, a slow or
 * failing page never blocking the others, independent per-page time limits (waiting for a slot not counted), automatic
 * retry of temporary failures, manual retry of failed pages, cancellation and recovery after a refresh / restart.
 */
import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AuditReport, Category, Check } from "@/lib/audit/types";
import type { SiteDeps } from "@/lib/site/jobs";
import type { DiscoveryInfo } from "@/lib/site/types";

process.env.SITE_MAX_ACTIVE_JOBS = "50";
process.env.SITE_MAX_JOBS_PER_CLIENT_PER_HOUR = "1000";
process.env.MAX_CONCURRENT_AUDITS = "1";

let site: typeof import("@/lib/site/jobs");
let common: typeof import("@/lib/audit/common");
let store: typeof import("@/lib/site/store");
let slots: typeof import("@/lib/jobs");
beforeAll(async () => {
  site = await import("@/lib/site/jobs");
  common = await import("@/lib/audit/common");
  store = await import("@/lib/site/store");
  slots = await import("@/lib/jobs");
});

const urls = (n: number) => Array.from({ length: n }, (_, i) => (i ? `https://example.com/p${i}` : "https://example.com/"));
const info = (sel: string[]): DiscoveryInfo => ({
  startUrl: sel[0], scope: "example.com", discovered: sel.length, selected: sel.length, maxPages: sel.length, limited: false, excluded: [], excludedTotal: 0,
  warnings: [], robots: "none", sitemaps: [], linkPagesFetched: 1, crawlDepth: 3, selectionRule: "rule", queue: sel, notSelected: [], finishedAt: new Date().toISOString(),
});

function report(url: string, o: { http?: number; status?: AuditReport["status"]; checks?: Check[]; error?: string } = {}): AuditReport {
  const categories: Category[] = [common.makeCategory("seo", o.checks || [common.pass("Title", "ok", "source")])];
  return {
    submittedUrl: url, finalUrl: url, startedAt: new Date().toISOString(), timezone: "UTC", status: o.status || "COMPLETED", statusNote: "note",
    access: { httpStatus: o.http ?? 200, redirects: [], error: o.error }, pageSummary: "", categories, h1List: [], headingOutline: [], perf: [], imageRows: [], spellingRows: [],
    screenshots: [], recommendations: [], limitations: { tested: [], notTested: [], tools: [], restrictions: [], unavailable: [] },
    counts: { total: 0, pass: 0, fail: 0, warning: 0, notTested: 0, na: 0, bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 } },
    score: { overall: null, message: "", method: [], categoryScores: [] },
  };
}

type Behave = (url: string, signal: AbortSignal, call: number) => Promise<AuditReport> | AuditReport;
function harness(list: string[], behave: Behave = (u) => report(u), ms = 20, extra: Partial<SiteDeps> = {}) {
  const st = { active: 0, maxActive: 0, startAt: [] as number[], starts: [] as string[], ends: [] as string[], calls: new Map<string, number>() };
  const deps: SiteDeps = {
    discover: async () => ({ selected: list, info: info(list) }),
    audit: async () => { throw new Error("not used"); },
    fastAudit: async (url, o) => {
      o.onStart();
      const call = (st.calls.get(url) || 0) + 1;
      st.calls.set(url, call);
      st.active++; st.maxActive = Math.max(st.maxActive, st.active); st.starts.push(url); st.startAt.push(Date.now());
      try {
        await new Promise((r) => setTimeout(r, ms));
        return await behave(url, o.signal, call);
      } finally { st.active--; st.ends.push(url); }
    },
    sleep: (t, signal) => new Promise<void>((res) => { const x = setTimeout(res, t); signal.addEventListener("abort", () => { clearTimeout(x); res(); }, { once: true }); }),
    delayMs: 0, fastDelayMs: 0, pageTimeoutMs: 5000, fastPageTimeoutMs: 5000, jobTimeoutMs: 60000, batchSize: 25, store: null,
    concurrency: 3, retries: 1, retryDelayMs: 5, slotWaitMs: 60000, ...extra,
  };
  return { st, deps };
}
let n = 0;
const client = () => ({ sid: `conc-${++n}` });
const start = (deps: SiteDeps, c = client()) => { const r = site.createSiteJob("https://example.com/", "all", c, deps); if (!r.ok) throw new Error(r.error); return r.job; };
const hang = (signal: AbortSignal) => new Promise<AuditReport>((_, rej) => {
  if (signal.aborted) return rej(new Error("stopped"));
  signal.addEventListener("abort", () => rej(new Error("The audit was stopped before it finished.")), { once: true });
});

describe("controlled concurrency", () => {
  it("processes every discovered page (40 of 40) with at most 3 pages at a time", async () => {
    const list = urls(40);
    const { st, deps } = harness(list, undefined, 10);
    const job = start(deps);
    await job.done;
    expect(st.maxActive).toBe(3);
    expect(new Set(st.starts)).toEqual(new Set(list));
    expect(st.starts).toHaveLength(40); // each page exactly once
    expect(job.pages.every((p) => p.outcome === "completed")).toBe(true);
    expect(job.phase).toBe("completed");
    expect(site.siteStatus(job).limits.concurrency).toBe(3);
    // pages start in queue order (the next pending page starts as soon as a slot is free)
    expect(st.starts).toEqual(list);
  });

  it("the concurrency is configurable", async () => {
    const { st, deps } = harness(urls(10), undefined, 15, { concurrency: 5 });
    await start(deps).done;
    expect(st.maxActive).toBe(5);
  });

  it("a slow page never holds up the others", async () => {
    const list = urls(8);
    const { st, deps } = harness(list, async (u) => { if (u.endsWith("/p1")) await new Promise((r) => setTimeout(r, 500)); return report(u); }, 10);
    const t0 = Date.now();
    const job = start(deps);
    await job.done;
    // every other page finished before the slow page
    expect(st.ends[st.ends.length - 1]).toBe(list[1]);
    expect(Date.now() - t0).toBeLessThan(500 + 8 * 10 + 300);
    expect(job.pages.every((p) => p.outcome === "completed")).toBe(true);
  });

  it("one page failing, hanging or returning 404 never stops the others; every page gets its own final status", async () => {
    const list = urls(7);
    const { st, deps } = harness(list, (u, signal) => {
      if (u.endsWith("/p1")) throw new Error("connection reset");
      if (u.endsWith("/p2")) return hang(signal);
      if (u.endsWith("/p3")) return report(u, { http: 404, status: "PARTIAL" });
      if (u.endsWith("/p4")) return report(u, { checks: [common.fail("Title", "High", "missing", "source")] });
      return report(u);
    }, 10, { fastPageTimeoutMs: 200, retries: 0 });
    const job = start(deps);
    await job.done;
    expect(st.starts).toHaveLength(7);
    expect(job.pages.map((p) => p.outcome)).toEqual(["completed", "failed", "failed", "failed", "completed", "completed", "completed"]);
    expect(job.pages[1].reason).toMatch(/connection reset/);
    expect(job.pages[2].reason).toMatch(/Timed out.*200s|Timed out/);
    expect(job.pages[3].reason).toMatch(/HTTP 404/);
    // issue counts are per page and independent
    expect(job.pages.map((p) => p.issues)).toEqual([0, 0, 0, 0, 1, 0, 0]);
    const rep = site.siteReport(job);
    expect(rep.counts).toMatchObject({ selected: 7, completed: 4, failed: 3, pagesWithIssues: 1, pagesNoIssues: 3, notTested: 0, remaining: 0 });
    expect(rep.totals).toMatchObject({ failedChecks: 1, warnings: 0, passedChecks: 3 });
    expect(job.phase).toBe("completed_with_warnings");
  });

  it("time spent waiting for a free slot never counts towards a page's time limit (root cause of the 90 s timeouts)", async () => {
    const list = urls(3);
    const { deps } = harness(list, undefined, 10, { fastPageTimeoutMs: 100 });
    deps.fastAudit = async (url, o) => {
      await new Promise((r) => setTimeout(r, 250)); // waits for a slot far longer than the 100 ms page limit
      o.onStart();
      await new Promise((r) => setTimeout(r, 20));
      return report(url);
    };
    const job = start(deps);
    await job.done;
    expect(job.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "completed"]);
    expect(job.pages.every((p) => p.durationMs! < 100)).toBe(true);
  });

  it("a page that never gets a slot is reported as NOT TESTED with the reason (never failed, never passed) and can be retried", async () => {
    const { deps } = harness(urls(2), undefined, 10, { slotWaitMs: 80 });
    deps.fastAudit = (_url, o) => hang(o.signal); // never calls onStart
    const job = start(deps);
    await job.done;
    expect(job.pages.map((p) => p.outcome)).toEqual(["skipped", "skipped"]);
    expect(job.pages[0]).toMatchObject({ retryable: true, reason: expect.stringMatching(/no free testing slot/) });
    expect(job.pages[0].durationMs).toBeUndefined();
    expect(site.siteReport(job).counts).toMatchObject({ completed: 0, notTested: 2, pagesNoIssues: 0 });
  });

  it("Fast Scan pages use their own slots and never wait behind a running browser audit", async () => {
    const releaseAudit = await slots.acquireAuditSlot(); // MAX_CONCURRENT_AUDITS=1: a Chromium audit holds the only slot
    const t0 = Date.now();
    const releases = await Promise.all([slots.acquireFastSlot(), slots.acquireFastSlot(), slots.acquireFastSlot()]);
    expect(Date.now() - t0).toBeLessThan(50);
    expect(slots.runningFastPages()).toBe(3);
    expect(slots.runningAudits()).toBe(1);
    releases.forEach((r) => r());
    releaseAudit();
  });

  it("page starts stay at least the configured gap apart, even when the event loop was blocked (no burst of simultaneous starts)", async () => {
    const list = urls(8);
    const { st, deps } = harness(list, (u) => {
      if (u === list[0]) { const until = Date.now() + 250; while (Date.now() < until) { /* synchronous work, e.g. loading a dictionary */ } }
      return report(u);
    }, 5, { fastDelayMs: 60 });
    await start(deps).done;
    expect(st.startAt).toHaveLength(8);
    for (let i = 1; i < st.startAt.length; i++) expect(st.startAt[i] - st.startAt[i - 1]).toBeGreaterThanOrEqual(60);
  });

  it("a robots.txt Crawl-delay means one page at a time", async () => {
    const list = urls(4);
    const { st, deps } = harness(list, undefined, 10);
    deps.discover = async () => ({ selected: list, info: { ...info(list), crawlDelaySec: 0.01 } });
    await start(deps).done;
    expect(st.maxActive).toBe(1);
  });

  it("cancellation stops the pages being tested, marks the rest cancelled and keeps finished results", async () => {
    const list = urls(8);
    const { st, deps } = harness(list, (u, signal) => (u.endsWith("/p1") || u.endsWith("/p2") ? hang(signal) : report(u)), 10);
    const job = start(deps);
    while (job.pages.filter((p) => p.outcome === "testing").length < 2 || job.pages[0].outcome !== "completed") await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 40));
    site.cancelSiteJob(job.id);
    await job.done;
    expect(job.phase).toBe("cancelled");
    expect(job.pages[0].outcome).toBe("completed");
    expect(job.pages[1]).toMatchObject({ outcome: "cancelled", reason: expect.stringMatching(/while this page was being tested/) });
    expect(job.pages[2].outcome).toBe("cancelled");
    expect(job.pages.every((p) => p.outcome === "completed" || p.outcome === "cancelled")).toBe(true);
    const done = job.pages.filter((p) => p.outcome === "completed").length;
    expect(st.ends.length).toBe(st.starts.length);
    expect(site.siteReport(job).counts).toMatchObject({ completed: done, cancelled: 8 - done, notTested: 8 - done });
  });
});

describe("retries", () => {
  it("retries a temporary failure automatically (network error, HTTP 5xx) but never an HTTP 404", async () => {
    const list = urls(4);
    const { st, deps } = harness(list, (u, _s, call) => {
      if (u.endsWith("/p1") && call === 1) throw new Error("ECONNRESET");
      if (u.endsWith("/p2")) return report(u, { http: 503, status: "PARTIAL" });
      if (u.endsWith("/p3")) return report(u, { http: 404, status: "PARTIAL" });
      return report(u);
    }, 5, { retries: 1 });
    const job = start(deps);
    await job.done;
    expect(job.pages.map((p) => [p.outcome, p.attempts])).toEqual([["completed", 1], ["completed", 2], ["failed", 2], ["failed", 1]]);
    expect(st.calls.get(list[3])).toBe(1);
    expect(job.pages[2].reason).toMatch(/HTTP 503/);
    expect(job.log.some((l) => /temporary failure .* retrying/.test(l.message))).toBe(true);
  });

  it("Retry tests only the failed pages again; successful pages keep their results", async () => {
    const list = urls(5);
    let broken = true;
    const c = client();
    const { st, deps } = harness(list, (u) => {
      if (broken && (u.endsWith("/p2") || u.endsWith("/p4"))) throw new Error("server unreachable");
      return report(u);
    }, 5, { retries: 0 });
    const job = start(deps, c);
    await job.done;
    expect(job.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "failed", "completed", "failed"]);
    expect(site.siteStatus(job).resumable).toBe(false);

    // validation
    expect(site.retrySitePages(job.id, { pages: [1] }, c)).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/tested successfully/) });
    expect(site.retrySitePages(job.id, { pages: [99] }, c)).toMatchObject({ ok: false, status: 400 });
    expect(site.retrySitePages(job.id, { level: "turbo" }, c)).toMatchObject({ ok: false, status: 400 });
    expect(site.retrySitePages(job.id, { level: "deep" }, c)).toMatchObject({ ok: false, status: 409 });

    broken = false;
    const before = st.starts.length;
    // one page only
    expect(site.retrySitePages(job.id, { pages: [3] }, c).ok).toBe(true);
    expect(site.retrySitePages(job.id, {}, c)).toMatchObject({ ok: false, status: 409 }); // still running
    await job.done;
    expect(st.starts.slice(before)).toEqual([list[2]]);
    expect(job.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "completed", "completed", "failed"]);
    // default: every failed page
    expect(site.retrySitePages(job.id, {}, c).ok).toBe(true);
    await job.done;
    expect(st.starts.slice(before)).toEqual([list[2], list[4]]);
    expect(job.pages.every((p) => p.outcome === "completed")).toBe(true);
    expect(job.phase).toBe("completed");
    expect(site.retrySitePages(job.id, {}, c)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/Nothing to retry/) });
  });
});

describe("refresh and recovery with concurrent testing", () => {
  it("results of every page survive a refresh / restart, and an interrupted job resumes only unfinished pages", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-conc-"));
    const list = urls(9);
    const c = client();
    const first = harness(list, (u, signal) => (u.endsWith("/p7") || u.endsWith("/p8") ? hang(signal) : u.endsWith("/p3") ? report(u, { http: 500, status: "PARTIAL" }) : report(u)), 5, { retries: 0 });
    first.deps.store = store.diskStore(dir);
    const job = start(first.deps, c);
    while (job.pages.filter((p) => p.outcome === "testing").length < 2 || job.pages.slice(0, 7).some((p) => p.outcome !== "completed" && p.outcome !== "failed")) await new Promise((r) => setTimeout(r, 5));

    // live status while running: completed pages are already available with their reports
    const mid = site.siteStatus(job);
    expect(mid.progress).toMatchObject({ selected: 9, testing: 2, completed: 6, failed: 1 });
    expect(job.reports.has(1)).toBe(true);

    // crash now: copy what is on disk
    const crashed = fs.mkdtempSync(path.join(os.tmpdir(), "qa-conc-crash-"));
    fs.cpSync(path.join(dir, job.id), path.join(crashed, job.id), { recursive: true });
    site.cancelSiteJob(job.id);
    await job.done;
    site.forgetSiteJob(job.id);

    const second = harness(list, undefined, 5, { retries: 0 });
    second.deps.store = store.diskStore(crashed);
    const restored = site.getSiteJob(job.id, second.deps)!;
    expect(restored.phase).toBe("interrupted");
    expect(restored.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "completed", "failed", "completed", "completed", "completed", "skipped", "skipped"]);
    expect([...restored.reports.keys()].sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(site.resumeSiteJob(job.id, c).ok).toBe(true);
    await restored.done;
    expect(new Set(second.st.starts)).toEqual(new Set([list[7], list[8]]));
    expect(restored.pages.filter((p) => p.outcome === "completed")).toHaveLength(8);
    expect(restored.pages[3].outcome).toBe("failed"); // a failed page is a result: resume never hides it
  });
});
