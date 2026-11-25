"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import PageReport from "@/components/PageReport";
import SiteReportView, { OutcomeBadge, type Level } from "@/components/SiteReportView";
import { pageLabel } from "@/lib/site/pageReport";
import { pageIssues, pageStatusLabel, TERMINAL_PHASES, type SiteMode, type SitePage, type SiteProgress, type SiteReport, type SiteStatus } from "@/lib/site/types";
import { checkUrlInput } from "@/lib/urlSyntax";

// Older versions kept the last job id and viewed page in localStorage and reopened that report on every visit (stale results).
const LEGACY_KEYS = ["qa.siteJobId", "qa.siteView"];
const dropLegacyKeys = () => { try { for (const k of LEGACY_KEYS) localStorage.removeItem(k); } catch { /* storage unavailable */ } };

// Only a test that is still running is remembered, in sessionStorage (this tab only; gone when the tab is closed), so a refresh
// of the same tab re-attaches to it instead of losing it or starting a duplicate. A new tab always starts with a fresh screen.
const ACTIVE_KEY = "qa.activeSiteJobId";
const activeSite = {
  get: () => { try { return sessionStorage.getItem(ACTIVE_KEY); } catch { return null; } },
  set: (id: string) => { try { sessionStorage.setItem(ACTIVE_KEY, id); } catch { /* storage unavailable */ } },
  clear: () => { try { sessionStorage.removeItem(ACTIVE_KEY); } catch { /* storage unavailable */ } },
};

/**
 * Report navigation in the browser history (this tab only). Opening a page report, switching pages/levels and "All Pages"
 * each add a history entry tagged with { site, level, page }, so browser Back/Forward moves between the website dashboard
 * and page reports without reloading or re-testing. A page report has its own URL (?site=…&level=…&page=…), so refreshing it
 * or opening it directly shows that report. The dashboard keeps the plain URL, so a new tab (or a refresh of the dashboard)
 * still starts with a fresh screen.
 */
interface NavState { site: string; level: Level; page: number | null }
const NAV_KEY = "qaNav";
const JOB_ID = /^[0-9a-f-]{36}$/;
const toNav = (site: unknown, level: unknown, page: unknown): NavState | null => {
  if (typeof site !== "string" || !JOB_ID.test(site)) return null;
  const n = page === null || page === undefined || page === "" ? null : Number(page);
  return { site, level: level === "deep" ? "deep" : "fast", page: n !== null && Number.isInteger(n) && n > 0 ? n : null };
};
const navFromState = (st: unknown): NavState | null => {
  const n = (st as Record<string, Record<string, unknown>> | null)?.[NAV_KEY];
  return n ? toNav(n.site, n.level, n.page) : null;
};
const navFromUrl = (): NavState | null => {
  const q = new URLSearchParams(window.location.search);
  const n = toNav(q.get("site"), q.get("level"), q.get("page"));
  return n && n.page !== null ? n : null; // only a page report has a URL of its own
};
const navUrl = (n: NavState) => (n.page === null ? window.location.pathname : `${window.location.pathname}?site=${n.site}&level=${n.level}&page=${n.page}`);
const sameNav = (a: NavState | null, b: NavState) => !!a && a.site === b.site && a.level === b.level && a.page === b.page;
/** Drops the report navigation from the current entry (new test / expired job): the address bar shows the plain tool URL. */
const clearNavUrl = () => { try { if (navFromState(window.history.state) || window.location.search) window.history.replaceState({}, "", window.location.pathname); } catch { /* ignore */ } };

interface Limits { defaultMaxPages: number | "all"; maxPagesLimit: number; pageOptions: number[]; deepMaxPages: number; batchSize: number; fastDelayMs: number; delayMs: number; concurrency?: number }

const deepRunning = (s: SiteStatus | null) => s?.deep?.phase === "testing";
const isActive = (s: SiteStatus | null) => !!s && (!TERMINAL_PHASES.includes(s.phase) || deepRunning(s));

function phaseLabel(s: SiteStatus): string {
  if (s.cancelRequested && isActive(s)) return "Cancelling…";
  if (deepRunning(s)) return "Deep Testing selected pages";
  switch (s.phase) {
    case "discovering": return "Discovering URLs";
    case "testing": return "Website testing in progress";
    case "ready": return "URLs discovered — select pages for Deep Testing";
    case "completed": return "Completed";
    case "completed_with_warnings": return "Completed — some pages failed or were not tested";
    case "cancelled": return "Cancelled";
    case "interrupted": return "Interrupted (server restarted)";
    case "failed": return "Failed";
  }
}
const PHASE_STYLE: Record<string, string> = {
  completed: "bg-green-100 text-green-800 ring-green-200", completed_with_warnings: "bg-amber-100 text-amber-900 ring-amber-200",
  cancelled: "bg-slate-100 text-slate-700 ring-slate-200", interrupted: "bg-amber-100 text-amber-900 ring-amber-200", failed: "bg-red-100 text-red-800 ring-red-200",
  discovering: "bg-blue-50 text-blue-800 ring-blue-200", testing: "bg-blue-50 text-blue-800 ring-blue-200", ready: "bg-violet-50 text-violet-800 ring-violet-200",
};
const input = "rounded-xl border border-slate-300 px-4 py-3.5 text-base text-slate-900 outline-none ring-blue-500 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 disabled:bg-slate-100";

/** Live progress: totals by page status, a progress bar and the pages being tested right now. */
function ProgressPanel({ pr, pages, active, title }: { pr: SiteProgress; pages: SitePage[]; active: boolean; title: string }) {
  const tiles: [string, number, string][] = [
    ["Total URLs", pr.selected, "text-slate-900"], ["Completed", pr.completed, "text-green-700"], ["Testing", pr.testing, "text-blue-700"],
    ["Pending", pr.pending, "text-slate-700"], ["Failed", pr.failed, "text-red-700"], ["Not tested", pr.notTested + pr.cancelled, "text-slate-600"],
  ];
  const now = pages.filter((p) => p.outcome === "testing");
  return (
    <section className="rounded-xl border border-slate-200 p-4" aria-labelledby="progress-title" data-testid="progress-panel">
      <h3 id="progress-title" className="mb-3 text-base font-semibold text-slate-900">{title}</h3>
      <dl className="grid grid-cols-3 gap-2 text-center sm:grid-cols-6">
        {tiles.map(([k, v, c]) => <div key={k} className="rounded-lg bg-slate-50 p-2"><dd className={`text-2xl font-bold ${c}`}>{v}</dd><dt className="text-[11px] font-semibold uppercase text-slate-500">{k}</dt></div>)}
      </dl>
      <div className="mt-3">
        <div className="mb-1 flex flex-wrap justify-between gap-2 text-sm"><span className="font-medium text-slate-700">Overall testing progress: {pr.percent}%</span>
          <span className="text-slate-500">{pr.done} of {pr.selected} page(s) have a final status</span></div>
        <div className="h-3 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pr.percent}>
          <div className={`h-full rounded-full transition-all ${pr.failed ? "bg-gradient-to-r from-blue-600 to-blue-500" : "bg-blue-600"}`} style={{ width: `${pr.percent}%` }} />
        </div>
        {active && now.length > 0 && <p className="mt-2 text-sm text-slate-700"><span className="font-semibold">Testing now:</span> {now.map((p) => pageLabel(p)).join(" · ")}</p>}
        {active && <p className="mt-1 text-xs text-slate-500">Finished pages can already be viewed and downloaded below. {pr.avgMsPerPage !== null && `Average ${(pr.avgMsPerPage / 1000).toFixed(1)} s per page.`}</p>}
      </div>
    </section>
  );
}

/** "Run Deep Testing on selected pages": pick individual pages, all pages with issues, or the first N pages. */
function DeepPicker({ status, onStart, busy }: { status: SiteStatus; onStart: (urls: string[]) => void; busy: boolean }) {
  const max = status.limits.deepMaxPages;
  const d = status.discovery!;
  // every discovered URL can be picked: scanned pages first (with their Fast Scan issue counts), then the rest
  const candidates = useMemo(() => {
    const scanned = status.pages.map((p) => ({ url: p.url, issues: ["completed", "completed_with_errors"].includes(p.outcome) ? pageIssues(p) : undefined }));
    const known = new Set(scanned.map((c) => c.url));
    return [...scanned, ...[...d.queue, ...d.notSelected].filter((u) => !known.has(u)).map((url) => ({ url, issues: undefined as number | undefined }))];
  }, [status.pages, d]);
  const [sel, setSel] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [n, setN] = useState(String(Math.min(5, max)));
  const [limit, setLimit] = useState(100);
  const shown = candidates.filter((c) => !q || c.url.toLowerCase().includes(q.toLowerCase()));
  const withIssues = candidates.filter((c) => (c.issues ?? 0) > 0).sort((a, b) => (b.issues ?? 0) - (a.issues ?? 0));
  const toggle = (u: string) => setSel((s) => (s.includes(u) ? s.filter((x) => x !== u) : [...s, u]));
  const over = sel.length > max;
  return (
    <section className="rounded-xl border border-violet-200 bg-violet-50/40 p-4" aria-labelledby="deep-title">
      <h3 id="deep-title" className="text-base font-semibold text-slate-900">Run Deep Testing on selected pages</h3>
      <p className="mt-1 text-sm text-slate-600">Deep Testing runs the full audit — Chromium rendering at mobile, tablet and desktop sizes, screenshots, layout checks and page load times — on the pages you select, with the full browser audit. It takes about 1–4 minutes per page, so choose up to {max} page(s) per run.</p>
      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        {withIssues.length > 0 && <button type="button" disabled={busy} onClick={() => setSel(withIssues.slice(0, max).map((c) => c.url))} className="rounded-lg border border-violet-300 bg-white px-3 py-1.5 font-semibold text-violet-800 hover:bg-violet-50">Select pages with issues{withIssues.length > max ? ` (top ${max} of ${withIssues.length})` : ` (${withIssues.length})`}</button>}
        <span className="inline-flex items-center gap-1">
          <button type="button" disabled={busy} onClick={() => setSel(candidates.slice(0, Math.min(max, Math.max(1, Number(n) || 1))).map((c) => c.url))} className="rounded-lg border border-violet-300 bg-white px-3 py-1.5 font-semibold text-violet-800 hover:bg-violet-50">Select first</button>
          <input type="number" min={1} max={max} value={n} onChange={(e) => setN(e.target.value)} aria-label="Number of pages to select" className="w-16 rounded-lg border border-slate-300 px-2 py-1.5" />
          <span className="text-slate-600">page(s)</span>
        </span>
        <button type="button" disabled={busy || !sel.length} onClick={() => setSel([])} className="rounded-lg px-3 py-1.5 font-semibold text-slate-600 underline">Clear selection</button>
      </div>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter pages…" aria-label="Filter pages for Deep Testing" className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      <ul className="mt-2 max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 bg-white text-sm">
        {shown.slice(0, limit).map((c) => (
          <li key={c.url}><label className="flex cursor-pointer items-start gap-2 px-3 py-1.5 hover:bg-slate-50">
            <input type="checkbox" checked={sel.includes(c.url)} onChange={() => toggle(c.url)} disabled={busy} className="mt-1" />
            <span className="min-w-0 flex-1 break-all">{c.url}</span>
            <span className="shrink-0 text-xs text-slate-500">{c.issues === undefined ? "not scanned" : `${c.issues} issue(s)`}</span>
          </label></li>))}
        {shown.length > limit && <li><button type="button" onClick={() => setLimit(limit + 200)} className="px-3 py-2 text-sm font-semibold text-blue-700 underline">Show more ({shown.length - limit})</button></li>}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy || !sel.length || over} onClick={() => onStart(sel)}
          className="inline-flex items-center justify-center rounded-xl bg-violet-700 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-violet-800 disabled:cursor-not-allowed disabled:bg-violet-300">
          Start Deep Testing ({sel.length} page{sel.length === 1 ? "" : "s"})</button>
        <span className={`text-sm ${over ? "font-semibold text-red-700" : "text-slate-500"}`}>{sel.length} of at most {max} selected{over ? " — remove some pages" : ""}</span>
      </div>
    </section>
  );
}

export default function SiteTesting({ tabs, onRestore }: { tabs: React.ReactNode; onRestore?: () => void }) {
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<SiteMode>("fast");
  const [count, setCount] = useState<string>("all"); // "25" | "50" | … | "all"
  const [limits, setLimits] = useState<Limits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [status, setStatus] = useState<SiteStatus | null>(null);
  const [report, setReport] = useState<SiteReport | null>(null);
  const [connIssue, setConnIssue] = useState(false);
  const [acting, setActing] = useState(false);
  const [level, setLevel] = useState<Level>("fast");
  const [viewNo, setViewNo] = useState<number | null>(null); // null = All Pages
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failures = useRef(0);
  const reportKey = useRef<string | null>(null); // which progress state the shown report was built from
  // the job the screen currently belongs to: responses for any other job (an old poll still in flight) are ignored
  const current = useRef<string | null>(null);
  const pendingView = useRef<NavState | null>(null); // view to show once a job restored from history/URL has loaded
  const active = isActive(status);
  const busy = starting || active || (!!jobId && !status);
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    dropLegacyKeys();
    fetch("/api/site", { cache: "no-store" }).then((r) => r.json()).then((l: Limits) => { setLimits(l); setCount(l.defaultMaxPages === "all" ? "all" : String(l.defaultMaxPages)); }).catch(() => {});
    // a page report URL (refreshed or opened directly), or Back to the dashboard after a page report was refreshed:
    // show that report / dashboard. A plain visit (new tab, refreshed dashboard) starts fresh.
    const nav = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
    const fromHistory = navFromUrl() ?? (nav === "back_forward" ? navFromState(window.history.state) : null);
    if (fromHistory) { restoreNav(fromHistory); }
    else if (window.location.search) clearNavUrl();
    // browser Back/Forward between the dashboard and page reports
    const onPop = (e: PopStateEvent) => {
      const n = navFromState(e.state);
      if (!n) { if (current.current) setViewNo(null); return; } // an entry from before the first page report: the dashboard
      if (n.site === current.current) { setLevel(n.level); setViewNo(n.page); return; }
      if (busyRef.current) return; // never leave a running test for another one's history entry
      restoreNav(n);
    };
    window.addEventListener("popstate", onPop);
    // same tab refreshed mid-test: re-attach only if that test is still running (a finished one is never reopened)
    const saved = activeSite.get();
    if (!fromHistory && saved && JOB_ID.test(saved)) {
      fetch(`/api/site/${saved}`, { cache: "no-store" }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (current.current !== null) return; // the user already started something else
        if (res.ok && isActive(data.status as SiteStatus)) attach(saved);
        else activeSite.clear();
      }).catch(() => activeSite.clear());
    }
    return () => { window.removeEventListener("popstate", onPop); current.current = null; if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Loads a job named by a history entry / report URL and shows the view it names once its results arrive. */
  function restoreNav(n: NavState) {
    pendingView.current = n;
    attach(n.site);
  }

  /** Shows a dashboard (page = null) or page report and records it as a browser history entry, so Back returns here. */
  function go(lvl: Level, page: number | null) {
    setLevel(lvl);
    setViewNo(page);
    if (!jobId) return;
    const next: NavState = { site: jobId, level: lvl, page };
    try {
      const cur = navFromState(window.history.state);
      if (sameNav(cur, next)) return;
      // the entry we are leaving becomes this job's dashboard / page entry, so Back can return to it
      if (!cur || cur.site !== jobId) {
        const here: NavState = { site: jobId, level, page: viewNo };
        window.history.replaceState({ ...(window.history.state || {}), [NAV_KEY]: here }, "", navUrl(here));
      }
      window.history.pushState({ [NAV_KEY]: next }, "", navUrl(next));
    } catch { /* history unavailable: the view still changes */ }
  }

  const progressKey = (s: SiteStatus) => `${s.phase}|${s.progress.done}|${s.deep?.phase ?? ""}|${s.deep?.progress.done ?? ""}`;

  /** Points the screen at a job (clearing anything shown for another job) and starts polling it. */
  function attach(id: string, restoring = true) {
    if (timer.current) clearTimeout(timer.current);
    current.current = id;
    failures.current = 0;
    reportKey.current = null;
    setConnIssue(false);
    setStatus(null);
    setReport(null);
    setViewNo(null);
    setJobId(id);
    poll(id, restoring);
  }

  async function poll(id: string, restoring = false) {
    if (current.current !== id) return;
    if (timer.current) clearTimeout(timer.current);
    try {
      // the full report is requested only when pages have finished since the last one (status polls stay small)
      const res = await fetch(`/api/site/${id}${reportKey.current === null || restoring ? "?report=1" : ""}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (current.current !== id) return; // the user started or opened another test meanwhile
      if (res.status === 404) {
        current.current = null;
        pendingView.current = null;
        clearNavUrl();
        activeSite.clear();
        setJobId(null);
        setError(data.error || "This website test has expired.");
        return;
      }
      if (!res.ok) throw new Error(data.error || "Could not read the test status.");
      failures.current = 0;
      setConnIssue(false);
      const s = data.status as SiteStatus;
      if (isActive(s)) activeSite.set(id); else activeSite.clear();
      setStatus(s);
      if (data.report) { setReport(data.report); reportKey.current = progressKey(s); }
      else if (reportKey.current !== progressKey(s)) reportKey.current = null; // fetch a fresh report on the next poll
      if (restoring) {
        setUrl(s.url); setMode(s.mode); onRestore?.();
        const want = pendingView.current?.site === id ? pendingView.current : null;
        pendingView.current = null;
        const hasFastPages = s.mode === "fast" && s.pages.length > 0;
        const lvl: Level = want ? (want.level === "deep" && s.deep ? "deep" : hasFastPages || !s.deep ? "fast" : "deep")
          : s.deep && (s.mode === "deep" || deepRunning(s)) ? "deep" : "fast";
        setLevel(lvl);
        const pages = lvl === "deep" ? s.deep?.pages ?? [] : s.pages;
        setViewNo(want && want.page !== null && pages.some((p) => p.no === want.page) ? want.page : null);
      }
      if (!isActive(s) && data.report) return;
      timer.current = setTimeout(() => poll(id), reportKey.current === null ? 300 : 2000);
    } catch {
      if (current.current !== id) return;
      // temporary network problems: keep retrying with back-off; the job keeps running on the server
      failures.current++;
      setConnIssue(true);
      timer.current = setTimeout(() => poll(id), Math.min(30000, 2000 * 2 ** Math.min(failures.current, 4)));
    }
  }

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const v = checkUrlInput(url);
    if (!v.ok) { setError(v.error); return; }
    const lim = limits?.maxPagesLimit ?? 500;
    const maxPages = count === "all" ? "all" : Number(count);
    if (maxPages !== "all" && (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > lim)) { setError(`Enter a whole number of pages from 1 to ${lim} (the safety limit per job).`); return; }
    // a new session: stop following any earlier job and clear its results before the request goes out
    if (timer.current) clearTimeout(timer.current);
    current.current = null;
    pendingView.current = null;
    clearNavUrl();
    setJobId(null);
    setUrl(v.url);
    setError(null);
    setStatus(null);
    setReport(null);
    setViewNo(null);
    setLevel(mode === "deep" ? "deep" : "fast");
    reportKey.current = null;
    setStarting(true);
    try {
      const res = await fetch("/api/site", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: v.url, maxPages, mode }), cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.existingId) {
        attach(data.existingId);
        setError(`${data.error} Showing your running test.`);
        return;
      }
      if (!res.ok) { setError(data.error || "The URL could not be accepted."); return; }
      activeSite.set(data.id);
      attach(data.id, false);
    } catch {
      setError("Could not reach the server. Please check your connection and try again.");
    } finally {
      setStarting(false);
    }
  }

  /** POST to a job action (cancel / resume / deep / retry) and resume polling. */
  async function act(path: string, body?: unknown) {
    if (!jobId) return;
    setActing(true);
    setError(null);
    try {
      const res = await fetch(`/api/site/${jobId}/${path}`, { method: "POST", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const data = await res.json().catch(() => ({}));
      if (current.current !== jobId) return; // the screen moved to another test meanwhile
      if (!res.ok) { setError(data.error || "The request could not be completed."); return; }
      setStatus(data.status);
      if (path === "deep") { setLevel("deep"); setViewNo(null); }
      reportKey.current = null;
      poll(jobId);
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setActing(false);
    }
  }
  const retry = (nos?: number[]) => act("retry", { pages: nos, level });

  function reset() {
    if (timer.current) clearTimeout(timer.current);
    current.current = null;
    pendingView.current = null;
    clearNavUrl();
    activeSite.clear();
    setJobId(null);
    setStatus(null);
    setReport(null);
    setError(null);
    setViewNo(null);
    reportKey.current = null;
  }

  const d = status?.discovery;
  const lim = limits?.maxPagesLimit ?? 500;
  const listed = limits?.pageOptions ?? [25, 50, 100, 250];
  // a configured default page count that is not one of the listed counts stays selectable
  const def = limits?.defaultMaxPages;
  const options = typeof def === "number" && !listed.includes(def) ? [...listed, def].sort((a, b) => a - b) : listed;
  const canDeep = !!status && !!d && !active && status.phase !== "failed";
  const levelPages = useMemo(() => (level === "deep" ? status?.deep?.pages : status?.pages) || [], [level, status]);
  const levelReport = level === "deep" ? report?.deep ?? null : report && report.overallStatus !== "NOT RUN" ? report : null;
  const levelProgress = level === "deep" ? status?.deep?.progress : status?.progress;
  const levelActive = level === "deep" ? deepRunning(status) : !!status && !TERMINAL_PHASES.includes(status.phase);
  const viewed = viewNo === null ? undefined : levelPages.find((p) => p.no === viewNo);
  const hasFast = !!status && status.mode === "fast" && status.pages.length > 0;
  const showResults = !!jobId && !!status && levelPages.length > 0 && (level === "deep" || hasFast);

  return (
    <>
      <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        {tabs}
        <form onSubmit={start} noValidate>
          <fieldset className="mb-4" disabled={busy}>
            <legend className="mb-2 block text-sm font-semibold text-slate-700">Testing mode</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {([["fast", "Fast Website Scan (default)", "Scans every selected URL quickly from its HTML: SEO, H1, image alt, spelling and PHP. No browser."],
                ["deep", "Deep Testing (selected pages)", "Discovers the URLs, then you pick pages for the full audit: mobile/tablet/desktop views, screenshots, page speed."]] as const).map(([id, label, help]) => (
                <label key={id} className={`flex cursor-pointer gap-3 rounded-xl border p-3 text-sm ${mode === id ? "border-blue-500 bg-blue-50/50 ring-1 ring-blue-500" : "border-slate-300"}`}>
                  <input type="radio" name="site-mode" value={id} checked={mode === id} onChange={() => setMode(id)} className="mt-1" />
                  <span><span className="block font-semibold text-slate-900">{label}</span><span className="text-slate-600">{help}</span></span>
                </label>))}
            </div>
          </fieldset>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <label htmlFor="site-url" className="mb-2 block text-sm font-semibold text-slate-700">Website URL</label>
              <input
                id="site-url" type="url" inputMode="url" autoComplete="off" spellCheck={false}
                placeholder="Enter website URL here..."
                value={url} onChange={(e) => { setUrl(e.target.value); if (error) setError(null); }}
                disabled={busy}
                aria-invalid={!!error} aria-describedby="site-help site-error"
                className={`w-full ${input}`}
              />
            </div>
            <div className="sm:w-52">
              <label htmlFor="site-count" className="mb-2 block text-sm font-semibold text-slate-700">Pages to test</label>
              <select id="site-count" value={count} onChange={(e) => setCount(e.target.value)} disabled={busy} className={`w-full ${input}`}>
                {options.map((n) => <option key={n} value={String(n)}>{n} pages</option>)}
                <option value="all">All discovered URLs</option>
              </select>
            </div>
            <button type="submit" disabled={busy}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-6 py-3.5 text-base font-semibold text-white shadow-sm transition hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-blue-400">
              {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />}
              {busy ? "Testing…" : "Start Full Website Testing"}
            </button>
          </div>
          <p id="site-help" className="mt-2 text-xs text-slate-500">
            The tool reads robots.txt and sitemaps and follows internal links on this website only (no other domains), then tests every selected page — a few pages at a time, each with its own time limit, so one slow page never holds up the others.
            &quot;All discovered URLs&quot; tests every eligible URL up to the safety limit of {lim} URLs per job; if more are found, the report lists them and says how many need another job. Each page gets its own report as soon as it finishes.
          </p>
          {error && !status && <p id="site-error" role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        </form>
      </div>

      <section className="mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm" aria-live="polite">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-slate-900">Website report</h2>
            {status ? (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                <span className="break-all font-medium text-slate-700">Website: {status.url}</span>
                <span className={`inline-block rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ${PHASE_STYLE[deepRunning(status) ? "testing" : status.phase]}`} data-testid="phase">{phaseLabel(status)}</span>
                {active && <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" aria-hidden />}
              </div>
            ) : <p className="text-sm text-slate-500">{jobId ? "Loading test status…" : "Results will appear here after you start a full website test."}</p>}
            {connIssue && <p className="mt-1 text-sm text-amber-700">Connection to the server lost — retrying. The test keeps running on the server.</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {active && <button type="button" onClick={() => act("cancel")} disabled={status?.cancelRequested || acting}
              className="inline-flex items-center justify-center rounded-xl border border-red-600 px-5 py-3 text-sm font-semibold text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-400">
              {status?.cancelRequested ? "Cancelling…" : deepRunning(status) ? "Cancel Deep Testing" : "Cancel Testing"}</button>}
            {status?.resumable && !active && <button type="button" onClick={() => act("resume")} disabled={acting}
              className="inline-flex items-center justify-center rounded-xl bg-blue-700 px-5 py-3 text-sm font-semibold text-white transition hover:bg-blue-800 disabled:bg-blue-400">Resume unfinished pages</button>}
            {d && hasFast && <>
              <a href={`/api/site/${jobId}/docx`} className="inline-flex items-center justify-center rounded-xl border border-blue-700 px-4 py-3 text-sm font-semibold text-blue-700 transition hover:bg-blue-50">Download Website Summary (Word)</a>
            </>}
            {status && !active && <button type="button" onClick={reset} className="px-2 text-sm font-semibold text-blue-700 underline">Start a new website test</button>}
          </div>
        </div>

        {!status && !jobId && (
          <div className="grid min-h-[16rem] place-items-center p-6 text-center text-slate-400">
            <p>Enter a website URL and click <strong>Start Full Website Testing</strong>.<br />Every discovered page is tested and gets its own report you can view and download.</p>
          </div>
        )}

        {status && (
          <div className="space-y-5 p-4 sm:p-6">
            {status.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{status.error}</p>}
            {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            {status.phase === "interrupted" && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">The server restarted while this test was running. All finished page results were kept. Click <strong>Resume unfinished pages</strong> to continue without re-testing finished pages.</p>}
            {status.phase === "discovering" && <p className="flex items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-900"><span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" aria-hidden />Discovering the website&apos;s pages (robots.txt, sitemaps, internal links)…</p>}
            {d?.overHardLimit && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>{d.discovered} URLs discovered</strong> — more than the safety limit of {d.hardLimit} URLs per job. This job tests <strong>{d.selected}</strong>; the remaining <strong>{d.discovered - d.selected}</strong> URL(s) are listed in the report and need another job.</p>}
            {d && !d.overHardLimit && d.limited && status.mode === "fast" && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{d.discovered - d.selected} discovered URL(s) are beyond the chosen page count ({d.maxPages}) and are NOT tested in this job. Choose &quot;All discovered URLs&quot; to include them.</p>}

            {status.deep && hasFast && (
              <div role="tablist" aria-label="Testing level" className="inline-flex gap-1 rounded-xl bg-slate-100 p-1 text-sm">
                {([["fast", "Fast Website Scan — all pages"], ["deep", `Deep Testing — ${status.deep.pages.length} selected page(s)`]] as const).map(([id, label]) => (
                  <button key={id} type="button" role="tab" aria-selected={level === id} onClick={() => go(id, null)}
                    className={`rounded-lg px-3 py-1.5 font-semibold ${level === id ? "bg-white text-blue-700 shadow-sm ring-1 ring-slate-200" : "text-slate-600 hover:text-slate-900"}`}>{label}</button>))}
              </div>
            )}

            {showResults && levelProgress && <ProgressPanel pr={levelProgress} pages={levelPages} active={levelActive}
              title={levelActive ? (level === "deep" ? "Deep Testing in progress" : "Website testing in progress") : level === "deep" ? "Deep Testing finished" : "Website testing finished"} />}

            {showResults && (
              <div className="flex flex-col gap-2 rounded-xl border border-blue-200 bg-blue-50/40 p-3 sm:flex-row sm:items-center">
                <label htmlFor="page-select" className="text-sm font-semibold text-slate-800">Show report for:</label>
                <select id="page-select" value={viewNo === null ? "all" : String(viewNo)} onChange={(e) => go(level, e.target.value === "all" ? null : Number(e.target.value))}
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="all">All Pages — website summary ({levelPages.length})</option>
                  {levelPages.map((p) => <option key={p.no} value={p.no}>{pageLabel(p)} — {pageStatusLabel(p.outcome)}{p.outcome === "completed" || p.outcome === "completed_with_errors" ? ` (${pageIssues(p)} issue${pageIssues(p) === 1 ? "" : "s"})` : ""}</option>)}
                </select>
                {viewed && <span className="sm:hidden"><OutcomeBadge o={viewed.outcome} /></span>}
              </div>
            )}

            {showResults && jobId && (viewed
              ? <PageReport key={`${level}-${viewed.no}`} siteId={jobId} page={viewed} level={level} active={levelActive} busy={acting} onBack={() => go(level, null)} onRetry={(no) => retry([no])} />
              : <SiteReportView report={levelReport} pages={levelPages} siteId={jobId} level={level} active={levelActive} busy={acting}
                  onView={(no) => { go(level, no); document.getElementById("page-select")?.scrollIntoView({ behavior: "smooth", block: "start" }); }} onRetry={retry} />)}

            {canDeep && viewNo === null && (
              <details className="rounded-xl border border-violet-200" open={status.mode === "deep" && !status.deep}>
                <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-violet-900">Deep Testing (browser checks: UI/UX, mobile, tablet and desktop views, page speed) on selected pages</summary>
                <div className="p-3 pt-0"><DeepPicker key={`${status.id}-${status.deep?.startedAt || ""}`} status={status} busy={acting} onStart={(urls) => act("deep", { urls })} /></div>
              </details>
            )}

          </div>
        )}
      </section>
    </>
  );
}
