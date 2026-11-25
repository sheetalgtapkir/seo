"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { StatusBadge } from "@/components/SimpleReportView";
import { sectionId, type SectionKey } from "@/lib/report/simple";
import { pageLabel } from "@/lib/site/pageReport";
import { groupIssues, ISSUE_GROUPS, pageIssues, pageStatusLabel, RETRYABLE_OUTCOMES, TERMINAL_OUTCOMES, TESTED_OUTCOMES, type PageOutcome, type PageStatusLabel, type SitePage, type SiteReport } from "@/lib/site/types";

export const OUTCOME_LABEL: Record<PageOutcome, string> = {
  pending: "Pending", waiting: "Pending — waiting for a free slot", testing: "Testing…", completed: "Completed",
  completed_with_errors: "Completed (some checks could not run)", skipped: "Not tested", failed: "Failed", cancelled: "Cancelled",
};
const STATUS_STYLE: Record<PageStatusLabel, string> = {
  Pending: "bg-slate-50 text-slate-600 ring-slate-200", Testing: "bg-blue-50 text-blue-800 ring-blue-200", Completed: "bg-green-100 text-green-800 ring-green-200",
  Failed: "bg-red-100 text-red-800 ring-red-200", Cancelled: "bg-slate-100 text-slate-600 ring-slate-300", "Not tested": "bg-slate-100 text-slate-600 ring-slate-300",
};
export const OutcomeBadge = ({ o }: { o: PageOutcome }) => (
  <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ${STATUS_STYLE[pageStatusLabel(o)]}`}>
    {o === "testing" && <span className="h-2.5 w-2.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" aria-hidden />}
    {OUTCOME_LABEL[o]}
  </span>
);

export const ResultBadge = StatusBadge;

export const fmtDuration = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? "—" : ms >= 3600_000 ? `${Math.floor(ms / 3600_000)} h ${Math.round((ms % 3600_000) / 60000)} min` : ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${(ms / 1000).toFixed(1)} s`;

export type Level = "fast" | "deep";
export const downloadHref = (siteId: string, pages: string, format: "docx" | "json", level: Level) =>
  `/api/site/${siteId}/download?pages=${encodeURIComponent(pages)}&format=${format}&level=${level}`;

const btn = "inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold transition";
const btnBlue = `${btn} border-blue-700 text-blue-700 hover:bg-blue-50`;
const btnOff = `${btn} pointer-events-none border-slate-200 text-slate-400`;
const th = "px-3 py-2";
const td = "px-3 py-2";

/** Overall website summary, the page-wise table (view, download, retry) and the site-wide issue lists. */
export default function SiteReportView({ report: r, pages, siteId, level, active, busy, onView, onRetry }: {
  report: SiteReport | null; pages: SitePage[]; siteId: string; level: Level; active: boolean; busy: boolean;
  onView: (no: number) => void; onRetry: (nos?: number[]) => void;
}) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"" | PageStatusLabel | "issues" | "clean">("");
  const [pageLimit, setPageLimit] = useState(100);

  const finished = (p: SitePage) => TERMINAL_OUTCOMES.includes(p.outcome);
  const tested = (p: SitePage) => TESTED_OUTCOMES.includes(p.outcome);
  const shown = useMemo(() => pages.filter((p) => {
    if (q && !`${p.url} ${p.title || ""}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (filter === "issues") return tested(p) && pageIssues(p) > 0;
    if (filter === "clean") return tested(p) && pageIssues(p) === 0;
    return !filter || pageStatusLabel(p.outcome) === filter;
  }), [pages, q, filter]);
  const retryable = pages.filter((p) => p.outcome === "failed" || p.outcome === "skipped" || p.outcome === "cancelled");

  const c = r?.counts;
  const summary: [string, number, string][] = c && r ? [
    ["Pages Tested", c.completed + c.completedWithErrors, "text-slate-900"],
    ["Pages Passed", c.pagesNoIssues, "text-green-700"],
    ["Pages With Issues", c.pagesWithIssues, "text-orange-700"],
    ["Pages Failed", c.failed, "text-red-700"],
    ["Not Tested", c.notTested + c.remaining, "text-slate-600"],
    ["Total Issues", r.totals.issueRows, "text-slate-900"],
  ] : [];
  const [openCat, setOpenCat] = useState<Set<SectionKey>>(new Set());
  const [flash, setFlash] = useState<SectionKey | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);
  const toggleCat = (k: SectionKey) => setOpenCat((x) => { const n = new Set(x); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  /** Summary card → its section: open it, scroll to it smoothly (below any sticky header) and highlight it briefly. */
  function goCat(k: SectionKey) {
    setOpenCat(new Set([k]));
    setFlash(k);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 1800);
    requestAnimationFrame(() => document.getElementById(sectionId(k, "site"))?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="summary-title">
        <h3 id="summary-title" className="mb-2 text-base font-semibold text-slate-900">Website summary{level === "deep" ? " — Deep Testing" : ""}</h3>
        {!r ? <p className="text-sm text-slate-500">The summary appears as soon as the first page has finished testing.</p> : (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {summary.map(([k, v, color]) => (
                <div key={k} className="rounded-xl border border-slate-200 p-3 text-center"><dd className={`text-2xl font-bold sm:text-3xl ${color}`}>{v}</dd><dt className="text-xs font-semibold uppercase text-slate-600">{k}</dt></div>))}
            </dl>
            <h4 className="mb-2 mt-4 text-sm font-semibold text-slate-900">Category Summary</h4>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" role="list">
              {r.sections.map((sec) => (
                <button key={sec.key} type="button" role="listitem" onClick={() => goCat(sec.key)} data-summary-card={sec.key}
                  aria-label={`${sec.name}: ${sec.status}, ${sec.issues} issues. Go to section.`}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left hover:bg-slate-50 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                  <span className="min-w-0"><span className="block truncate text-sm font-semibold text-slate-900">{sec.short}</span>
                    {sec.status === "NOT TESTED"
                      ? <span className="line-clamp-2 text-xs text-slate-500">{level === "fast" && ["performance", "uiux", "mobile", "tablet", "desktop"].includes(sec.key) ? "Needs a browser test — run Deep Testing on selected pages." : "Not tested on any page — open a page report for the reason."}</span>
                      : <span className="text-xs text-slate-500">{`${sec.issues} issue${sec.issues === 1 ? "" : "s"}`}</span>}</span>
                  <StatusBadge s={sec.status} />
                </button>))}
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="pages-title">
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <h3 id="pages-title" className="text-base font-semibold text-slate-900">Page-wise results</h3>
          <div className="flex flex-wrap gap-2">
            {!active && retryable.length > 0 && <button type="button" disabled={busy} onClick={() => onRetry(undefined)} className={`${btn} border-red-600 text-red-700 hover:bg-red-50 disabled:opacity-50`}>Retry all failed / not tested ({retryable.length})</button>}
          </div>
        </div>
        <div className="mb-2 flex flex-col gap-2 sm:flex-row">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages…" aria-label="Search pages"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500" />
          <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Filter pages by status" className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
            <option value="">All statuses</option>
            <option value="issues">Tested — with issues</option>
            <option value="clean">Tested — no issues</option>
            {(["Completed", "Testing", "Pending", "Failed", "Not tested", "Cancelled"] as PageStatusLabel[]).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr>
              <th className={th}>Page</th><th className={th}>Status</th>
              {(Object.keys(ISSUE_GROUPS) as (keyof typeof ISSUE_GROUPS)[]).map((k) => <th key={k} className={`${th} text-right`}>{ISSUE_GROUPS[k].label}</th>)}
              <th className={`${th} text-right`}>Total Issues</th><th className={th}>Action</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {shown.slice(0, pageLimit).map((p) => {
                const ok = tested(p);
                const n = (v: number) => (ok ? v : "—");
                return (
                  <tr key={p.no} className="align-top" data-page-no={p.no}>
                    <td className={`${td} max-w-[22rem]`}>
                      <button type="button" onClick={() => onView(p.no)} className="text-left font-medium text-blue-700 underline">{pageLabel(p)}</button>
                      <span className="block break-all text-xs text-slate-500">{p.url}</span>
                      {p.reason && <span className="mt-0.5 block text-xs text-slate-600">{p.reason}</span>}
                    </td>
                    <td className={td}><OutcomeBadge o={p.outcome} />
                      {ok && <span className={`mt-1 block text-xs font-semibold ${pageIssues(p) ? "text-orange-700" : "text-green-700"}`}>{pageIssues(p) ? `${pageIssues(p)} issue(s)` : "No issues found"}</span>}
                      {p.durationMs !== undefined && <span className="block text-xs text-slate-500">{fmtDuration(p.durationMs)}{p.attempts && p.attempts > 1 ? ` · ${p.attempts} attempts` : ""}</span>}</td>
                    {(Object.keys(ISSUE_GROUPS) as (keyof typeof ISSUE_GROUPS)[]).map((k) => <td key={k} className={`${td} text-right tabular-nums`}>{n(groupIssues(p, k))}</td>)}
                    <td className={`${td} text-right font-semibold tabular-nums`}>{n(pageIssues(p))}</td>
                    <td className={td}>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" onClick={() => onView(p.no)} className={btnBlue}>View Report</button>
                        <a href={finished(p) ? downloadHref(siteId, String(p.no), "docx", level) : undefined} role="link" aria-disabled={!finished(p)} aria-label={`Download Report for ${pageLabel(p)} (Word)`} className={finished(p) ? btnBlue : btnOff}>Download Report</a>
                        {!active && RETRYABLE_OUTCOMES.includes(p.outcome) && p.outcome !== "completed_with_errors" && <button type="button" disabled={busy} onClick={() => onRetry([p.no])} className={`${btn} border-red-600 text-red-700 hover:bg-red-50 disabled:opacity-50`}>Retry</button>}
                      </div>
                    </td>
                  </tr>);
              })}
              {!shown.length && <tr><td colSpan={8} className={`${td} text-center text-slate-500`}>No pages match the filters.</td></tr>}
            </tbody>
          </table>
          {shown.length > pageLimit && <button type="button" onClick={() => setPageLimit(pageLimit + 200)} className="m-3 text-sm font-semibold text-blue-700 underline">Show more pages ({shown.length - pageLimit} remaining)</button>}
        </div>
        <p className="mt-1 text-xs text-slate-500">{r?.issueGroupRule ?? "SEO Issues = SEO + H1 + Image Alt Tags; Technical Issues = PHP Version + Page Speed + UI/UX + Mobile View; Spelling Issues = Spelling."} &quot;—&quot; means the page has no results (failed, not tested or still running) — it never means zero issues.</p>
      </section>

      {r && (
        <section aria-labelledby="cats-title" className="space-y-2">
          <h3 id="cats-title" className="text-base font-semibold text-slate-900">Issues by category</h3>
          {r.sections.map((sec) => {
            const isOpen = openCat.has(sec.key);
            const id = sectionId(sec.key, "site");
            const affected = pages.filter((p) => tested(p) && (p.sections?.[sec.key]?.issues ?? 0) > 0);
            return (
              <section key={sec.key} id={id} data-section={sec.key} data-status={sec.status}
                className={`scroll-mt-24 rounded-xl border border-slate-200 bg-white transition-shadow duration-500 ${flash === sec.key ? "shadow-lg ring-4 ring-blue-300" : ""}`}>
                <h4 className="m-0"><button type="button" onClick={() => toggleCat(sec.key)} aria-expanded={isOpen} aria-controls={`${id}-body`} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left">
                  <span className="flex flex-wrap items-center gap-2"><span className="font-semibold text-slate-900">{sec.name}</span><StatusBadge s={sec.status} />
                    {sec.issues > 0 && <span className="text-xs text-slate-500">{sec.issues} issue{sec.issues === 1 ? "" : "s"} on {sec.pagesWithIssues} page{sec.pagesWithIssues === 1 ? "" : "s"}</span>}</span>
                  <span className="text-slate-400" aria-hidden>{isOpen ? "▲" : "▼"}</span></button></h4>
                <div id={`${id}-body`} hidden={!isOpen} className="border-t border-slate-100 px-4 py-2 text-sm">
                  {sec.status === "NOT TESTED" ? <p className="text-slate-600">Not tested on any page{level === "fast" && ["performance", "uiux", "mobile", "tablet", "desktop"].includes(sec.key) ? " — this needs Deep Testing." : "."}</p>
                    : !affected.length ? <p className="text-green-800">No issue found on any tested page.</p>
                      : <ul className="divide-y divide-slate-100">{affected.map((p) => (
                        <li key={p.no} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                          <span className="min-w-0"><span className="font-medium text-slate-900">{pageLabel(p)}</span><span className="block break-all text-xs text-slate-500">{p.url}</span></span>
                          <span className="flex items-center gap-2"><StatusBadge s={p.sections![sec.key]!.status} /><span className="text-xs text-slate-600">{p.sections![sec.key]!.issues} issue(s)</span>
                            <button type="button" onClick={() => onView(p.no)} className={btnBlue}>View Report</button></span>
                        </li>))}</ul>}
                </div>
              </section>);
          })}
        </section>
      )}
    </div>
  );
}
