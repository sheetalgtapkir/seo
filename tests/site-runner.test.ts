/** Full Website Testing queue: concurrent and sequential page testing, delays, progress, failures, retries, cancellation, rate limits, aggregation. */
import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AuditReport, Category, Check } from "@/lib/audit/types";
import type { SiteDeps } from "@/lib/site/jobs";
import type { DiscoveryInfo, PageOutcome } from "@/lib/site/types";

process.env.SITE_MAX_ACTIVE_JOBS = "2";
process.env.SITE_MAX_JOBS_PER_CLIENT_PER_HOUR = "3";
process.env.MAX_CONCURRENT_AUDITS = "1";

let site: typeof import("@/lib/site/jobs");
let agg: typeof import("@/lib/site/aggregate");
let slots: typeof import("@/lib/jobs");
let common: typeof import("@/lib/audit/common");
let store: typeof import("@/lib/site/store");
beforeAll(async () => {
  site = await import("@/lib/site/jobs");
  agg = await import("@/lib/site/aggregate");
  slots = await import("@/lib/jobs");
  common = await import("@/lib/audit/common");
  store = await import("@/lib/site/store");
});

const URLS = ["https://example.com/", "https://example.com/a", "https://example.com/b", "https://example.com/c"];
const info = (selected: string[], discovered = selected.length, extra: Partial<DiscoveryInfo> = {}): DiscoveryInfo => ({
  startUrl: selected[0], scope: "example.com", discovered, selected: selected.length, maxPages: selected.length, limited: discovered > selected.length,
  excluded: [], excludedTotal: 0, warnings: [], robots: "none", sitemaps: [], linkPagesFetched: 1, crawlDepth: 3, selectionRule: "rule",
  queue: selected, notSelected: [], finishedAt: new Date().toISOString(), ...extra,
});

function report(url: string, opts: { status?: AuditReport["status"]; http?: number; checks?: Partial<Record<"seo" | "php", Check[]>>; php?: AuditReport["php"] } = {}): AuditReport {
  const checks = opts.checks || { seo: [common.pass("Title", "ok", "source"), common.pass("Meta description exists", "ok", "source")] };
  const categories: Category[] = (Object.entries(checks) as [Category["id"], Check[]][]).map(([id, cs]) => common.makeCategory(id, cs));
  return {
    submittedUrl: url, finalUrl: url, startedAt: new Date().toISOString(), timezone: "UTC", status: opts.status || "COMPLETED", statusNote: opts.status === "FAILED" ? "The page could not be tested: unreachable." : "note",
    access: { httpStatus: "http" in opts ? opts.http : 200, redirects: [] }, pageSummary: "", categories, h1List: [], headingOutline: [], perf: [], imageRows: [], spellingRows: [],
    php: opts.php, screenshots: [], recommendations: [], limitations: { tested: [], notTested: [], tools: [], restrictions: [], unavailable: [] },
    counts: { total: 0, pass: 0, fail: 0, warning: 0, notTested: 0, na: 0, bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 } },
    score: { overall: null, message: "", method: [], categoryScores: [] },
  };
}

/** Fake page test (Fast Scan and Deep Testing share it) that records overlap; behaviour per URL can be customised. */
function harness(behave: (url: string, signal: AbortSignal) => Promise<AuditReport> | AuditReport = (u) => report(u), auditMs = 30) {
  const st = { active: 0, maxActive: 0, starts: [] as { url: string; at: number }[], ends: [] as { url: string; at: number }[] };
  let n = 0;
  const fake = async (url: string, signal: AbortSignal, onStart: () => void) => {
    onStart();
    st.active++;
    st.maxActive = Math.max(st.maxActive, st.active);
    st.starts.push({ url, at: Date.now() });
    try {
      await new Promise((r) => setTimeout(r, auditMs));
      return await behave(url, signal);
    } finally {
      st.active--;
      st.ends.push({ url, at: Date.now() });
    }
  };
  const deps: SiteDeps = {
    discover: async (_u, o) => { const sel = URLS.slice(0, o.maxPages === "all" ? URLS.length : o.maxPages); return { selected: sel, info: info(sel, URLS.length) }; },
    audit: async (url, _job, o) => {
      const id = `00000000-0000-0000-0000-${String(++n).padStart(12, "0")}`;
      return { auditId: id, report: await fake(url, o.signal, () => o.onStart(id)) };
    },
    fastAudit: (url, o) => fake(url, o.signal, o.onStart),
    sleep: (ms: number, signal: AbortSignal) => new Promise<void>((res) => { const t = setTimeout(res, ms); signal.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true }); }),
    delayMs: 40, fastDelayMs: 40, pageTimeoutMs: 5000, fastPageTimeoutMs: 5000, jobTimeoutMs: 60000, batchSize: 25, store: null,
    // these tests check the sequential (one page at a time) behaviour; concurrency has its own tests below
    concurrency: 1, retries: 0, retryDelayMs: 10, slotWaitMs: 60000,
  };
  return { st, deps };
}
let clientNo = 0;
const client = () => ({ sid: `test-session-${++clientNo}` });
/** A page test that only ends when it is stopped (also when the stop came before it began listening). */
const untilAborted = (signal: AbortSignal) => new Promise<AuditReport>((_, rej) => {
  if (signal.aborted) return rej(new Error("stopped"));
  signal.addEventListener("abort", () => rej(new Error("stopped")), { once: true });
});

describe("queue with concurrency 1 (sequential)", () => {
  it("with concurrency 1: audits exactly one page at a time, in queue order, page starts at least the delay apart", async () => {
    const { st, deps } = harness();
    const r = site.createSiteJob("https://example.com/", 4, client(), deps);
    if (!r.ok) throw new Error(r.error);
    await r.job.done;
    expect(st.maxActive).toBe(1);
    expect(st.starts.map((s) => s.url)).toEqual(URLS);
    for (let i = 1; i < st.starts.length; i++) {
      expect(st.starts[i].at).toBeGreaterThanOrEqual(st.ends[i - 1].at);
      expect(st.starts[i].at - st.starts[i - 1].at).toBeGreaterThanOrEqual(35);
    }
    expect(r.job.phase).toBe("completed");
    expect(r.job.mode).toBe("fast"); // Fast Website Scan is the default mode
    expect(r.job.pages.every((p) => p.outcome === "completed" && typeof p.durationMs === "number")).toBe(true);
  });

  it("reports progress from actual terminal outcomes only", async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const { deps } = harness(async (u) => { if (u.endsWith("/b")) await gate; return report(u); }, 5);
    const r = site.createSiteJob("https://example.com/", 4, client(), deps);
    if (!r.ok) throw new Error(r.error);
    await new Promise((res) => setTimeout(res, 300));
    const mid = site.siteStatus(r.job);
    expect(mid.progress).toMatchObject({ discovered: 4, selected: 4, done: 2, remaining: 2, percent: 50, current: "https://example.com/b" });
    expect(mid.pages[2].outcome).toBe("testing");
    expect(mid.pages[3].outcome).toBe("pending");
    expect(site.siteReport(r.job).overallStatus).toBe("IN PROGRESS");
    release();
    await r.job.done;
    expect(site.siteStatus(r.job).progress).toMatchObject({ done: 4, remaining: 0, percent: 100 });
  });

  it("continues after individual failures and records them accurately", async () => {
    const { st, deps } = harness((u) => {
      if (u.endsWith("/a")) throw new Error("browser crashed");
      if (u.endsWith("/b")) return report(u, { http: 404, status: "PARTIAL" });
      if (u.endsWith("/c")) return report(u, { status: "PARTIAL" });
      return report(u);
    });
    const r = site.createSiteJob("https://example.com/", 4, client(), deps);
    if (!r.ok) throw new Error(r.error);
    await r.job.done;
    expect(st.starts).toHaveLength(4);
    expect(r.job.pages.map((p) => p.outcome)).toEqual(["completed", "failed", "failed", "completed_with_errors"]);
    expect(r.job.pages[1].reason).toMatch(/browser crashed/);
    expect(r.job.pages[2].reason).toMatch(/HTTP 404/);
    expect(r.job.phase).toBe("completed_with_warnings");
    const rep = site.siteReport(r.job);
    expect(rep.overallStatus).toBe("COMPLETED WITH WARNINGS");
    expect(rep.counts).toMatchObject({ selected: 4, completed: 1, completedWithErrors: 1, failed: 2, skipped: 0, remaining: 0 });
  });

  it("stops a page that exceeds the page timeout and moves on", async () => {
    const { st, deps } = harness((u, signal) => (u.endsWith("/a")
      ? new Promise<AuditReport>((_, rej) => signal.addEventListener("abort", () => rej(new Error("The audit was stopped before it finished."))))
      : report(u)));
    deps.fastPageTimeoutMs = 150;
    const r = site.createSiteJob("https://example.com/", 3, client(), deps);
    if (!r.ok) throw new Error(r.error);
    await r.job.done;
    expect(r.job.pages[1]).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/Timed out/) });
    expect(r.job.pages[2].outcome).toBe("completed");
    expect(st.maxActive).toBe(1);
  });

  it("cancels: stops the current page, skips the rest and never starts another audit", async () => {
    const { st, deps } = harness((u, signal) => (u.endsWith("/a")
      ? untilAborted(signal)
      : report(u)));
    const r = site.createSiteJob("https://example.com/", 4, client(), deps);
    if (!r.ok) throw new Error(r.error);
    await new Promise((res) => setTimeout(res, 200));
    site.cancelSiteJob(r.job.id);
    await r.job.done;
    expect(r.job.phase).toBe("cancelled");
    expect(r.job.pages.map((p) => p.outcome)).toEqual(["completed", "cancelled", "cancelled", "cancelled"]);
    expect(r.job.pages[1].reason).toMatch(/while this page was being tested/);
    expect(r.job.pages[2].reason).toMatch(/Cancelled by the user/);
    expect(st.starts).toHaveLength(2);
    expect(site.siteReport(r.job).overallStatus).toBe("CANCELLED");
  });

  it("a page cancelled while waiting for a free audit slot is reported as not tested", async () => {
    const { deps } = harness();
    deps.fastAudit = (_url, o) => new Promise((_, rej) => { // never gets a slot: waits until stopped, never calls onStart
      if (o.signal.aborted) return rej(new Error("Stopped while waiting for an audit slot."));
      o.signal.addEventListener("abort", () => rej(new Error("Stopped while waiting for an audit slot.")), { once: true });
    });
    const r = site.createSiteJob("https://example.com/", 2, client(), deps);
    if (!r.ok) throw new Error(r.error);
    while (r.job.pages[0]?.outcome !== "waiting") await new Promise((res) => setTimeout(res, 5));
    site.cancelSiteJob(r.job.id);
    await r.job.done;
    expect(r.job.pages[0]).toMatchObject({ outcome: "cancelled", retryable: true, reason: expect.stringMatching(/waiting for a free audit slot; it was not tested/) });
    expect(r.job.pages[0].durationMs).toBeUndefined();
  });

  it("enforces the job time limit", async () => {
    const { st, deps } = harness();
    deps.jobTimeoutMs = 60;
    const r = site.createSiteJob("https://example.com/", 4, client(), deps);
    if (!r.ok) throw new Error(r.error);
    await r.job.done;
    expect(st.starts.length).toBeLessThan(4);
    expect(r.job.pages.filter((p) => p.outcome === "skipped").every((p) => /time limit/.test(p.reason || ""))).toBe(true);
    expect(r.job.phase).toBe("completed_with_warnings");
  });

  it("reports a discovery failure instead of an empty success", async () => {
    const { deps } = harness();
    deps.discover = async () => { throw new Error("URL discovery failed: the website could not be reached (Connection refused). No pages were tested."); };
    const r = site.createSiteJob("https://example.com/", 4, client(), deps);
    if (!r.ok) throw new Error(r.error);
    await r.job.done;
    expect(r.job.phase).toBe("failed");
    expect(r.job.error).toMatch(/could not be reached/);
    expect(r.job.pages).toEqual([]);
    const rep = site.siteReport(r.job);
    expect(rep.overallStatus).toBe("FAILED");
    expect(rep.coverageNote).toMatch(/no pages were tested/i);
  });
});

const siteUrls = (n: number) => Array.from({ length: n }, (_, i) => (i ? `https://example.com/p${i}` : "https://example.com/"));
const withUrls = (deps: SiteDeps, urls: string[]) => {
  deps.discover = async (_u, o) => {
    const max = o.maxPages === "all" ? (o.hardLimit ?? 500) : Math.min(o.maxPages, o.hardLimit ?? 500);
    const sel = urls.slice(0, max);
    return { selected: sel, info: info(sel, urls.length, { notSelected: urls.slice(max) }) };
  };
  deps.fastDelayMs = 0;
  return deps;
};
const started = (r: ReturnType<typeof site.createSiteJob>) => { if (!r.ok) throw new Error(r.error); return r.job; };

describe("All discovered URLs", () => {
  it("tests every discovered URL (164 of 164) when 'All discovered URLs' is selected, strictly in order", async () => {
    const urls = siteUrls(164);
    const { st, deps } = harness(undefined, 0);
    const job = started(site.createSiteJob("https://example.com/", "all", client(), withUrls(deps, urls)));
    await job.done;
    expect(job.pages).toHaveLength(164);
    expect(st.starts.map((s) => s.url)).toEqual(urls);
    expect(st.maxActive).toBe(1);
    const rep = site.siteReport(job);
    expect(rep.counts).toMatchObject({ discovered: 164, selected: 164, completed: 164, remaining: 0 });
    expect(rep.coverageNote).toMatch(/All 164 discovered URL\(s\) were selected/);
  });

  it("a chosen page count tests exactly that many and says how many were left out", async () => {
    const { st, deps } = harness(undefined, 0);
    const job = started(site.createSiteJob("https://example.com/", 50, client(), withUrls(deps, siteUrls(164))));
    await job.done;
    expect(st.starts).toHaveLength(50);
    expect(site.siteReport(job).coverageNote).toMatch(/Only 50 of them were selected.*114 discovered URL\(s\) were NOT tested/);
  });
});

describe("saving results in batches, recovery and resume", () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "qa-store-"));
  const savedFiles = (dir: string, id: string) => {
    const fast = path.join(dir, id, "fast");
    return fs.existsSync(fast) ? Object.fromEntries(fs.readdirSync(fast).map((b) => [b, fs.readdirSync(path.join(fast, b)).length])) : {};
  };

  it("saves each page as soon as it finishes, grouped in batches of 25", async () => {
    const dir = tmp();
    const s = store.diskStore(dir);
    let id = "";
    const savedWhenStarting: number[] = [];
    const { deps } = harness((u) => { savedWhenStarting.push(s.load(id)?.records.length ?? 0); return report(u); }, 0);
    deps.store = s;
    const job = started(site.createSiteJob("https://example.com/", "all", client(), withUrls(deps, siteUrls(30))));
    id = job.id;
    await job.done;
    // when page N is tested, the results of pages 1..N-1 are already on disk
    expect(savedWhenStarting).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect(savedFiles(dir, id)).toEqual({ "batch-001": 25, "batch-002": 5 });
    expect(job.log.map((l) => l.message)).toEqual(expect.arrayContaining(["Batch 1 of 2 saved (pages 1–25).", "Batch 2 of 2 saved (pages 26–30)."]));
    const progress = site.siteStatus(job).progress;
    expect(progress.batch).toEqual({ size: 25, total: 2, completed: 2, current: null });
  });

  it("a failing page never loses other pages' results, and the results survive the job leaving memory", async () => {
    const dir = tmp();
    const { st, deps } = harness((u) => { if (u.endsWith("/p2")) throw new Error("connection reset"); return report(u); }, 0);
    deps.store = store.diskStore(dir);
    const job = started(site.createSiteJob("https://example.com/", "all", client(), withUrls(deps, siteUrls(5))));
    await job.done;
    expect(st.starts).toHaveLength(5);
    expect(job.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "failed", "completed", "completed"]);

    // as after a browser refresh much later, or a server restart: the job is rebuilt from disk
    site.forgetSiteJob(job.id);
    const again = site.getSiteJob(job.id, deps)!;
    expect(again).not.toBe(job);
    expect(again.phase).toBe("completed_with_warnings");
    expect(again.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "failed", "completed", "completed"]);
    expect(again.pages[2].reason).toMatch(/connection reset/);
    expect([...again.reports.keys()].sort()).toEqual([1, 2, 4, 5]);
    expect(site.siteReport(again).counts).toMatchObject({ selected: 5, completed: 4, failed: 1 });
    // a failed page is a result, not unfinished work: nothing to resume
    expect(site.siteStatus(again).resumable).toBe(false);
  });

  it("resumes a cancelled scan from the first unfinished URL without re-testing finished pages", async () => {
    const urls = siteUrls(6);
    const calls = new Map<string, number>();
    let block = true;
    const { st, deps } = harness((u, signal) => {
      calls.set(u, (calls.get(u) || 0) + 1);
      if (u.endsWith("/p3") && block) return untilAborted(signal);
      return report(u);
    }, 0);
    deps.store = store.diskStore(tmp());
    const c = client();
    const job = started(site.createSiteJob("https://example.com/", "all", c, withUrls(deps, urls)));
    while (job.pages[3]?.outcome !== "testing") await new Promise((r) => setTimeout(r, 5));
    site.cancelSiteJob(job.id);
    await job.done;
    expect(job.phase).toBe("cancelled");
    expect(job.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "completed", "cancelled", "cancelled", "cancelled"]);
    expect(site.siteStatus(job).resumable).toBe(true);

    block = false;
    const r = site.resumeSiteJob(job.id, c);
    expect(r.ok).toBe(true);
    expect(site.resumeSiteJob(job.id, c)).toMatchObject({ ok: false, status: 409 }); // already running: no duplicate processing
    await job.done;
    expect(job.phase).toBe("completed");
    expect(job.pages.every((p) => p.outcome === "completed")).toBe(true);
    // finished pages were never tested again; the interrupted page was retried once, the rest once
    expect(Object.fromEntries(calls)).toEqual({ [urls[0]]: 1, [urls[1]]: 1, [urls[2]]: 1, [urls[3]]: 2, [urls[4]]: 1, [urls[5]]: 1 });
    expect(st.maxActive).toBe(1);
    expect(job.log.some((l) => /Resuming from .*p3: 3 unfinished page\(s\); 3 finished page result\(s\) are kept/.test(l.message))).toBe(true);
    expect(site.resumeSiteJob(job.id, c)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/Nothing to resume/) });
  });

  it("recovers a scan interrupted by a server restart and resumes only the unfinished pages", async () => {
    const urls = siteUrls(5);
    const dir = tmp();
    const first = harness((u, signal) => (u.endsWith("/p2")
      ? untilAborted(signal)
      : report(u)), 0);
    first.deps.store = store.diskStore(dir);
    const c = client();
    const job = started(site.createSiteJob("https://example.com/", "all", c, withUrls(first.deps, urls)));
    while (job.pages[2]?.outcome !== "testing") await new Promise((r) => setTimeout(r, 5));
    // snapshot the saved files mid-run: this is what a server that crashed now would find on disk
    const crashed = tmp();
    fs.cpSync(path.join(dir, job.id), path.join(crashed, job.id), { recursive: true });
    site.cancelSiteJob(job.id);
    await job.done;
    site.forgetSiteJob(job.id);

    const second = harness(undefined, 0);
    second.deps.store = store.diskStore(crashed);
    const restored = site.getSiteJob(job.id, second.deps)!;
    expect(restored.phase).toBe("interrupted");
    expect(restored.pages.map((p) => p.outcome)).toEqual(["completed", "completed", "skipped", "skipped", "skipped"]);
    expect(restored.pages[2]).toMatchObject({ retryable: true, reason: expect.stringMatching(/server restarted/) });
    expect([...restored.reports.keys()]).toEqual([1, 2]);
    expect(site.siteReport(restored).overallStatus).toBe("INTERRUPTED");

    expect(site.resumeSiteJob(job.id, c).ok).toBe(true);
    await restored.done;
    expect(second.st.starts.map((s) => s.url)).toEqual(urls.slice(2));
    expect(restored.phase).toBe("completed");
    expect(store.diskStore(crashed).load(job.id)!.records).toHaveLength(5);
  });
});

describe("progress calculation", () => {
  it("derives percent, averages, ETA and batches from measured page results only", () => {
    const page = (no: number, outcome: PageOutcome, durationMs?: number, issues = 0) =>
      ({ no, url: `https://example.com/p${no}`, outcome, durationMs, issues, warnings: 0, failedChecks: 0, categories: {} });
    const pages = [page(1, "completed", 1000, 2), page(2, "failed", 3000, 1), page(3, "skipped", 50), page(4, "testing"), page(5, "pending")];
    const p = agg.siteProgress(pages, 164, { delayMs: 500, batchSize: 2 });
    expect(p).toEqual({
      stage: "fast", discovered: 164, selected: 5, done: 3, remaining: 2, percent: 60, current: "https://example.com/p4",
      testing: 1, pending: 1, notTested: 1, cancelled: 0, completed: 1,
      pagesWithIssues: 1, // a failed page is never counted as a page with issues
      failed: 1,
      avgMsPerPage: 2000, // skipped pages do not count towards the measured average
      etaMs: 2 * (2000 + 500),
      batch: { size: 2, total: 3, completed: 1, current: 2 },
    });
    // nothing finished yet: no invented average or estimate
    expect(agg.siteProgress([page(1, "testing"), page(2, "pending")], 2)).toMatchObject({ percent: 0, avgMsPerPage: null, etaMs: null });
    expect(agg.siteProgress([], 0)).toMatchObject({ percent: 0, selected: 0, remaining: 0 });
  });
});

describe("Deep Testing on selected pages", () => {
  it("runs the full audit only on the selected discovered pages, one at a time, after the Fast Scan", async () => {
    const urls = siteUrls(12);
    const { st, deps } = harness(undefined, 10);
    const c = client();
    const job = started(site.createSiteJob("https://example.com/", "all", c, withUrls(deps, urls)));
    expect(site.startDeepTesting(job.id, [urls[1]], c)).toMatchObject({ ok: false, status: 409 }); // Fast Scan still running
    await job.done;
    const fastStarts = st.starts.length;
    expect(fastStarts).toBe(12);

    expect(site.startDeepTesting(job.id, [], c)).toMatchObject({ ok: false, status: 400 });
    expect(site.startDeepTesting(job.id, "https://example.com/", c)).toMatchObject({ ok: false, status: 400 });
    expect(site.startDeepTesting(job.id, ["https://other.example/"], c)).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/Only URLs discovered/) });
    expect(site.startDeepTesting(job.id, urls.slice(0, 11), c)).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/at most 10/) });

    const r = site.startDeepTesting(job.id, [urls[7], urls[2], `${urls[7]}/`], c); // duplicates (trailing slash) are merged
    if (!r.ok) throw new Error(r.error);
    expect(site.startDeepTesting(job.id, [urls[3]], c)).toMatchObject({ ok: false, status: 409 });
    await job.deep!.done;
    expect(st.starts.slice(fastStarts).map((s) => s.url)).toEqual([urls[7], urls[2]]);
    expect(st.maxActive).toBe(1);
    expect(job.deep!.pages.map((p) => [p.url, p.outcome, !!p.auditId])).toEqual([[urls[7], "completed", true], [urls[2], "completed", true]]);
    // the Fast Scan results are untouched
    expect(job.pages.every((p) => p.outcome === "completed")).toBe(true);
    const status = site.siteStatus(job);
    expect(status.deep!.progress).toMatchObject({ stage: "deep", selected: 2, done: 2, percent: 100 });
    const rep = site.siteReport(job);
    expect(rep.testLevel).toBe("fast");
    expect(rep.counts.selected).toBe(12);
    expect(rep.deep).toMatchObject({ testLevel: "full", counts: { selected: 2, completed: 2 } });
    expect(rep.deep!.testLevelNote).toMatch(/different testing level/);
  });

  it("cancels Deep Testing without touching the Fast Scan results", async () => {
    const urls = siteUrls(4);
    const { st, deps } = harness((u, signal) => (st.starts.length > 4 && u === urls[1]
      ? untilAborted(signal)
      : report(u)), 0);
    const c = client();
    const job = started(site.createSiteJob("https://example.com/", "all", c, withUrls(deps, urls)));
    await job.done;
    const r = site.startDeepTesting(job.id, [urls[1], urls[2]], c);
    if (!r.ok) throw new Error(r.error);
    while (job.deep!.pages[0]?.outcome !== "testing") await new Promise((res) => setTimeout(res, 5));
    site.cancelSiteJob(job.id);
    await job.deep!.done;
    expect(job.deep!.phase).toBe("cancelled");
    expect(job.deep!.pages.map((p) => p.outcome)).toEqual(["cancelled", "cancelled"]);
    expect(st.starts).toHaveLength(5); // the second selected page never started
    expect(job.phase).toBe("completed");
    expect(job.pages.every((p) => p.outcome === "completed")).toBe(true);
  });

  it("Deep Testing mode only discovers URLs; nothing is tested until the user selects pages", async () => {
    const { st, deps } = harness();
    const job = started(site.createSiteJob("https://example.com/", "all", client(), withUrls(deps, siteUrls(8)), { mode: "deep" }));
    await job.done;
    expect(job.phase).toBe("ready");
    expect(st.starts).toEqual([]);
    expect(site.siteReport(job).overallStatus).toBe("NOT RUN");
  });
});

describe("job limits and rate limiting", () => {
  const slow = () => { const h = harness(undefined, 400); return h.deps; };
  it("validates the page count and defaults to all discovered URLs within the hard safety limit", async () => {
    for (const bad of [0, 501, 2.5, "x", -1, "everything"]) expect(site.createSiteJob("https://example.com/", bad, client(), slow())).toMatchObject({ ok: false, status: 400 });
    expect(site.createSiteJob("https://example.com/", 3, client(), slow(), { mode: "turbo" })).toMatchObject({ ok: false, status: 400 });
    let seen: { maxPages: number | "all"; hardLimit?: number } | null = null;
    const d = slow();
    d.discover = async (_u, o) => { seen = { maxPages: o.maxPages, hardLimit: o.hardLimit }; return { selected: [URLS[0]], info: info([URLS[0]]) }; };
    const r = site.createSiteJob("https://example.com/", undefined, client(), d);
    if (!r.ok) throw new Error(r.error);
    await r.job.done;
    expect(seen).toEqual({ maxPages: "all", hardLimit: 500 });
    expect(site.parsePageCount("all")).toEqual({ ok: true, value: "all" });
    expect(site.parsePageCount(137)).toEqual({ ok: true, value: 137 });
    expect(site.parsePageCount("250")).toEqual({ ok: true, value: 250 });
    expect(site.parsePageCount(500)).toEqual({ ok: true, value: 500 });
  });

  it("allows one active job per client and a bounded number of jobs on the server", async () => {
    const a = client(), b = client(), c = client();
    const j1 = site.createSiteJob("https://example.com/", 2, a, slow());
    expect(j1.ok).toBe(true);
    const dup = site.createSiteJob("https://example.org/", 2, a, slow());
    expect(dup).toMatchObject({ ok: false, status: 409, existingId: j1.ok ? j1.job.id : "" });
    const j2 = site.createSiteJob("https://example.com/", 2, b, slow());
    expect(j2.ok).toBe(true);
    expect(site.createSiteJob("https://example.com/", 2, c, slow())).toMatchObject({ ok: false, status: 429 });
    if (j1.ok) site.cancelSiteJob(j1.job.id);
    if (j2.ok) site.cancelSiteJob(j2.job.id);
    await Promise.all([j1.ok && j1.job.done, j2.ok && j2.job.done]);
    const j3 = site.createSiteJob("https://example.com/", 1, c, slow());
    expect(j3.ok).toBe(true);
    if (j3.ok) { site.cancelSiteJob(j3.job.id); await j3.job.done; }
  });

  it("limits job starts per client per hour", async () => {
    const k = client();
    for (let i = 0; i < 3; i++) {
      const r = site.createSiteJob("https://example.com/", 1, k, harness(undefined, 1).deps);
      if (!r.ok) throw new Error(r.error);
      await r.job.done;
    }
    expect(site.createSiteJob("https://example.com/", 1, k, harness(undefined, 1).deps)).toMatchObject({ ok: false, status: 429, error: expect.stringMatching(/per hour/) });
  });

  it("identifies callers by session cookie (and proxy IP when present), never sharing jobs between sessions", async () => {
    const fresh = site.clientFrom(new Request("http://x/"));
    expect(fresh.newSid).toMatch(/^[0-9a-f-]{36}$/);
    expect(fresh.client.ip).toBeUndefined();
    const sid = "11111111-2222-3333-4444-555555555555";
    const known = site.clientFrom(new Request("http://x/", { headers: { cookie: "other=1; qa_sid=" + sid, "x-forwarded-for": "203.0.113.9, 10.0.0.1" } }));
    expect(known).toEqual({ client: { sid, ip: "203.0.113.9" } });
    // two browsers without a proxy (no IP): independent sessions; neither is told the other's job id
    const j1 = site.createSiteJob("https://example.com/", 1, { sid: "aaaaaaaa-0000-0000-0000-000000000001" }, slow());
    const j2 = site.createSiteJob("https://example.com/", 1, { sid: "aaaaaaaa-0000-0000-0000-000000000002" }, slow());
    expect(j1.ok && j2.ok).toBe(true);
    if (j1.ok) site.cancelSiteJob(j1.job.id);
    if (j2.ok) site.cancelSiteJob(j2.job.id);
    await Promise.all([j1.ok && j1.job.done, j2.ok && j2.job.done]);
  });

  it("applies the hourly limit per IP across sessions when a proxy supplies the IP", async () => {
    const ip = "198.51.100.7";
    for (let i = 0; i < 3; i++) {
      const r = site.createSiteJob("https://example.com/", 1, { sid: "ip-session-" + i, ip }, harness(undefined, 1).deps);
      if (!r.ok) throw new Error(r.error);
      await r.job.done;
    }
    expect(site.createSiteJob("https://example.com/", 1, { sid: "ip-session-new", ip }, harness(undefined, 1).deps)).toMatchObject({ ok: false, status: 429 });
  });
});

describe("shared audit slots", () => {
  it("never runs more audits than MAX_CONCURRENT_AUDITS, across all jobs", async () => {
    const order: string[] = [];
    const r1 = await slots.acquireAuditSlot();
    const p2 = slots.acquireAuditSlot().then((rel) => { order.push("second"); return rel; });
    await new Promise((res) => setTimeout(res, 30));
    expect(order).toEqual([]);
    expect(slots.runningAudits()).toBe(1);
    order.push("first-released");
    r1();
    const r2 = await p2;
    expect(order).toEqual(["first-released", "second"]);
    r2();
    expect(slots.runningAudits()).toBe(0);
  });
  it("a waiter can be cancelled without taking a slot", async () => {
    const r1 = await slots.acquireAuditSlot();
    const ac = new AbortController();
    const p = slots.acquireAuditSlot(ac.signal);
    ac.abort();
    await expect(p).rejects.toThrow(/Stopped while waiting/);
    r1();
    expect(slots.runningAudits()).toBe(0);
    expect(slots.waitingAudits()).toBe(0);
  });
});

describe("website-wide aggregation", () => {
  it("summarises pages, categories, PHP and deduplicated issues without losing page findings", () => {
    const bad = (n: number) => common.fail("Images with missing alt attribute", "High", `${n} image(s) have no alt attribute.`, "browser", { recommendation: "Add alt text." });
    const pages = URLS.slice(0, 3).map((url, i) => ({ no: i + 1, url, outcome: "completed" as const, issues: 0, warnings: 0, failedChecks: 0, categories: {} }));
    const reports = new Map<number, AuditReport>([
      [1, report(URLS[0], { checks: { seo: [bad(3), common.warn("Meta description length", "Low", "Too short.", "source")], php: [common.pass("PHP version detection", "PHP 8.2.15", "network")] }, php: { used: "Yes", version: "8.2.15", versionLabel: "8.2.15", explanation: "", evidence: [], checkedUrl: URLS[0] } })],
      [2, report(URLS[1], { checks: { seo: [bad(7)], php: [common.notTested("PHP version detection", "not detectable")] }, php: { used: "Unknown", version: null, versionLabel: "Not detectable", explanation: "", evidence: [], checkedUrl: URLS[1] } })],
      [3, report(URLS[2], { http: undefined, checks: { seo: [common.pass("Title", "ok", "source")], php: [common.notTested("PHP version detection", "unreachable")] }, php: { used: "Unknown", version: null, versionLabel: "Not detectable", explanation: "", evidence: [], checkedUrl: URLS[2] } })],
    ]);
    for (const p of pages) agg.summarisePage(p, reports.get(p.no)!);
    const r = agg.buildSiteReport({ url: URLS[0], startedAt: new Date().toISOString(), phase: "completed", discovery: info(URLS.slice(0, 3), 10), pages, reports });
    expect(pages.map((p) => [p.issues, p.failedChecks, p.warnings])).toEqual([[2, 1, 1], [1, 1, 0], [0, 0, 0]]);
    // alt (2 pages, counted once) and meta description; PHP not detectable is never an issue; no page has a measured duration, so no average is invented
    expect(r.totals).toEqual({ issueRows: 3, issues: 3, failedChecks: 2, warnings: 1, passedChecks: 2, notTestedChecks: 2, uniqueIssues: 2, avgDurationMs: null, totalDurationMs: 0 });
    const alt = r.issueGroups.find((g) => g.check === "Images with missing alt attribute")!;
    expect(alt.pages).toBe(2);
    expect(alt.pageUrls).toEqual([URLS[0], URLS[1]]);
    expect(r.findings.filter((f) => f.check === "Images with missing alt attribute").map((f) => f.page)).toEqual([URLS[0], URLS[1]]);
    const seo = r.categories.find((c) => c.id === "seo")!;
    expect(seo).toMatchObject({ pagesTested: 3, pagesWithIssues: 2, pagesPassed: 1, failedChecks: 2, warnings: 1 });
    expect(r.php).toEqual({ versions: [{ version: "8.2.15", pages: 1 }], usedVersionUnknown: 0, unknown: 1, notUsed: 0, notTested: 1 });
    // a page limit means the website was NOT fully tested, and the report says so
    expect(r.coverageNote).toMatch(/Only 3 of them were selected/);
    expect(r.coverageNote).toMatch(/7 discovered URL\(s\) were NOT tested/);
    expect(r.coverageNote).toMatch(/not a test of the complete website/);
    expect(r.overallStatus).toBe("COMPLETED");
  });
});
