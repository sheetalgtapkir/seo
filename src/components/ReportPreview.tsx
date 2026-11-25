"use client";

import { useMemo } from "react";
import SimpleReportView from "@/components/SimpleReportView";
import { issueCounts, simpleReport } from "@/lib/report/simple";
import type { AuditReport, Status } from "@/lib/audit/types";

const STATUS_STYLE: Record<string, string> = {
  COMPLETED: "bg-green-100 text-green-800 ring-green-200",
  PARTIAL: "bg-amber-100 text-amber-900 ring-amber-200",
  FAILED: "bg-red-100 text-red-800 ring-red-200",
};

const Badge = ({ s }: { s: Status | string }) => (
  <span className={`inline-block whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ${STATUS_STYLE[s] || "bg-slate-100 text-slate-600 ring-slate-200"}`}>{s}</span>
);

/**
 * Single page report: a short summary, then the simple report (summary cards that jump to their section, collapsible
 * sections with Check | Status | Issue / Result | Solution).
 */
export default function ReportPreview({ report, jobId }: { report: AuditReport; jobId: string }) {
  const r = report;
  const sections = useMemo(() => simpleReport(r), [r]);
  const total = issueCounts(sections).total;
  const by = (s: string) => sections.filter((x) => x.status === s).length;
  return (
    <div className="space-y-5 p-4 sm:p-6" data-testid="simple-report">
      <div className="rounded-xl bg-slate-50 p-4">
        <h3 className="text-base font-semibold text-slate-900">Testing Summary</h3>
        <a href={r.submittedUrl} target="_blank" rel="noreferrer noopener" className="break-all text-sm font-medium text-blue-700 underline">{r.submittedUrl}</a>
        {r.finalUrl && r.finalUrl !== r.submittedUrl && <p className="break-all text-xs text-slate-500">Redirected to: {r.finalUrl}</p>}
        <dl className="mt-3 grid grid-cols-2 gap-2 text-center sm:grid-cols-5">
          <div className="rounded-lg bg-white p-2"><dd className="text-2xl font-bold text-slate-900">{total}</dd><dt className="text-[11px] font-semibold uppercase text-slate-500">Total issues</dt></div>
          <div className="rounded-lg bg-white p-2"><dd className="text-2xl font-bold text-red-700">{by("FAIL")}</dd><dt className="text-[11px] font-semibold uppercase text-slate-500">Categories failed</dt></div>
          <div className="rounded-lg bg-white p-2"><dd className="text-2xl font-bold text-orange-700">{by("WARNING")}</dd><dt className="text-[11px] font-semibold uppercase text-slate-500">Need attention</dt></div>
          <div className="rounded-lg bg-white p-2"><dd className="text-2xl font-bold text-green-700">{by("PASS")}</dd><dt className="text-[11px] font-semibold uppercase text-slate-500">Passed</dt></div>
          <div className="col-span-2 rounded-lg bg-white p-2 sm:col-span-1"><dd className="text-2xl font-bold text-slate-900">{r.score.overall ?? "—"}{r.score.overall !== null && <span className="text-sm text-slate-400">/100</span>}</dd><dt className="text-[11px] font-semibold uppercase text-slate-500">Score</dt></div>
        </dl>
        {r.status !== "COMPLETED" && <p className="mt-2 text-sm text-slate-600"><Badge s={r.status} /> {r.status === "FAILED" ? r.statusNote : "Some checks could not run; they are marked NOT TESTED."}</p>}
        <p className="mt-2 text-xs text-slate-500">Tested {new Date(r.startedAt).toLocaleString()}</p>
      </div>
      <SimpleReportView sections={sections} scope="single" screenshotUrl={jobId ? (f) => `/api/audit/${jobId}/screenshot/${f}` : undefined} />
    </div>
  );
}
