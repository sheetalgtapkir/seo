"use client";

import { useEffect, useState } from "react";
import { downloadHref, fmtDuration, OutcomeBadge, type Level } from "@/components/SiteReportView";
import SimpleReportView from "@/components/SimpleReportView";
import type { AuditReport } from "@/lib/audit/types";
import { pageLabel, type PageReportView } from "@/lib/site/pageReport";
import { RETRYABLE_OUTCOMES, TERMINAL_OUTCOMES, type SitePage } from "@/lib/site/types";

const btn = "inline-flex items-center justify-center whitespace-nowrap rounded-lg border px-3 py-2 text-sm font-semibold transition";

/** One page's report. Re-loads automatically when the page's testing status changes. */
export default function PageReport({ siteId, page, level, active, busy, onBack, onRetry }: {
  siteId: string; page: SitePage; level: Level; active: boolean; busy: boolean; onBack: () => void; onRetry: (no: number) => void;
}) {
  const [data, setData] = useState<{ view: PageReportView; report: AuditReport | null } | null>(null);
  const [err, setErr] = useState("");
  const finished = TERMINAL_OUTCOMES.includes(page.outcome);
  useEffect(() => {
    let live = true;
    setErr("");
    fetch(`/api/site/${siteId}/page/${page.no}?level=${level}`, { cache: "no-store" })
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error || "Could not load the page report."); return d; })
      .then((d) => { if (live) setData({ view: d.view, report: d.report }); })
      .catch((e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [siteId, page.no, level, page.outcome, page.finishedAt]);

  const v = data?.view;
  const auditId = level === "deep" ? page.auditId : undefined;
  return (
    <div className="space-y-4" data-testid="page-report">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <button type="button" onClick={onBack} className="mb-1 text-sm font-semibold text-blue-700 underline">← All Pages</button>
          <h3 className="text-lg font-semibold text-slate-900">{v?.title || pageLabel(page)}</h3>
          <a href={page.url} target="_blank" rel="noreferrer noopener" className="break-all text-sm text-blue-700 underline">{page.url}</a>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={finished ? downloadHref(siteId, String(page.no), "docx", level) : undefined} role="link" aria-disabled={!finished}
            className={`${btn} ${finished ? "border-blue-700 bg-blue-700 text-white hover:bg-blue-800" : "pointer-events-none border-slate-200 text-slate-400"}`}>Download Report (Word)</a>
          {!active && RETRYABLE_OUTCOMES.includes(page.outcome) && page.outcome !== "completed_with_errors" &&
            <button type="button" disabled={busy} onClick={() => onRetry(page.no)} className={`${btn} border-red-600 text-red-700 hover:bg-red-50 disabled:opacity-50`}>Retry this page</button>}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-5">
        <div><dt className="text-xs font-semibold uppercase text-slate-500">Testing status</dt><dd className="mt-0.5"><OutcomeBadge o={page.outcome} /></dd></div>
        <div><dt className="text-xs font-semibold uppercase text-slate-500">Total issues</dt><dd className="text-lg font-bold">{v && v.status === "Completed" ? v.totals.issues : "—"}</dd></div>
        <div><dt className="text-xs font-semibold uppercase text-slate-500">HTTP status</dt><dd className="font-medium">{page.httpStatus ?? "Not received"}</dd></div>
        <div><dt className="text-xs font-semibold uppercase text-slate-500">Testing duration</dt><dd className="font-medium">{fmtDuration(page.durationMs)}</dd></div>
        <div className="col-span-2 sm:col-span-1"><dt className="text-xs font-semibold uppercase text-slate-500">Date and time tested</dt><dd className="font-medium">{page.finishedAt ? new Date(page.finishedAt).toLocaleString() : "Not finished yet"}</dd></div>
      </dl>
      {page.reason && <p className={`rounded-lg px-3 py-2 text-sm ${page.outcome === "failed" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`}><strong>{page.outcome === "failed" ? "Testing failed: " : "Note: "}</strong>{page.reason}</p>}
      {v && level === "fast" && v.status === "Completed" && <p className="text-xs text-slate-500">Fast Website Scan: UI/UX, page speed and mobile/tablet/desktop views need Deep Testing and are shown as NOT TESTED.</p>}

      {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
      {!v && !err && <p className="text-sm text-slate-500">Loading page report…</p>}
      {v && <SimpleReportView sections={v.sections} scope={`page-${page.no}`} screenshotUrl={auditId ? (f) => `/api/audit/${auditId}/screenshot/${f}` : undefined} />}
    </div>
  );
}
