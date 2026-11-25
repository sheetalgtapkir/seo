"use client";

import { useEffect, useRef, useState } from "react";
import { NO_EVIDENCE, sectionId, type ResultStatus, type SectionKey, type SimpleRow, type SimpleSection } from "@/lib/report/simple";

const STATUS_STYLE: Record<ResultStatus, string> = {
  PASS: "bg-green-100 text-green-800 ring-green-300", FAIL: "bg-red-100 text-red-800 ring-red-300", WARNING: "bg-orange-100 text-orange-900 ring-orange-300",
  "NOT TESTED": "bg-slate-100 text-slate-600 ring-slate-300", ERROR: "bg-purple-100 text-purple-900 ring-purple-300", INFO: "bg-sky-100 text-sky-900 ring-sky-300",
  SUGGESTION: "bg-violet-50 text-violet-900 ring-violet-300",
};
const STATUS_ICON: Record<ResultStatus, string> = { PASS: "✓", FAIL: "✕", WARNING: "!", "NOT TESTED": "–", ERROR: "⚠", INFO: "i", SUGGESTION: "?" };
const BORDER: Record<ResultStatus, string> = { PASS: "border-l-green-500", FAIL: "border-l-red-500", WARNING: "border-l-orange-400", "NOT TESTED": "border-l-slate-300", ERROR: "border-l-purple-500", INFO: "border-l-sky-400", SUGGESTION: "border-l-violet-400" };
const SEV_STYLE = { High: "bg-red-600 text-white ring-red-600", Medium: "bg-orange-200 text-orange-900 ring-orange-300", Low: "bg-sky-100 text-sky-900 ring-sky-300" };
/** What each status means (shown as the badge's tooltip). */
const STATUS_HELP: Partial<Record<ResultStatus, string>> = {
  FAIL: "Confirmed issue", WARNING: "Evidence-backed issue that needs attention; not a confirmed failure", SUGGESTION: "Uncertain finding or optional improvement; not counted as an issue",
  PASS: "Checked: no issue found", INFO: "Not applicable or informational: not an issue, no action needed",
  "NOT TESTED": "The check could not be completed: this is not a pass",
};

export const StatusBadge = ({ s }: { s: ResultStatus }) => (
  <span title={STATUS_HELP[s]} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-bold ring-1 ${STATUS_STYLE[s]}`} data-status-badge={s}><span aria-hidden>{STATUS_ICON[s]}</span>{s}</span>
);

/** Rows with a status and an impact: confirmed issues, warnings and suggestions. */
const hasSeverity = (r: SimpleRow) => r.status === "FAIL" || r.status === "WARNING" || r.status === "SUGGESTION";
const isProblem = (r: SimpleRow) => r.status === "FAIL" || r.status === "WARNING";

/** STATUS | SEVERITY, shown separately; no severity badge when the severity is not known. */
function StatusSeverity({ r }: { r: SimpleRow }) {
  const sev = hasSeverity(r) ? r.severity : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1" data-status-severity={`${r.status}${sev ? ` | ${sev.toUpperCase()}` : ""}`}>
      <StatusBadge s={r.status} />
      {sev && <>
        <span className="text-slate-300" aria-hidden>|</span>
        <span className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-bold ring-1 ${SEV_STYLE[sev]}`} aria-label={`Severity: ${sev}`} data-severity-badge={sev}>{sev.toUpperCase()}</span>
      </>}
    </div>
  );
}

// an address ends before trailing punctuation, a closing bracket or an ellipsis ("…/page/)." links to "…/page/")
const URL_RE = /(https?:\/\/[^\s"'<>]*[^\s"'<>.,;:)\]…])/g;
/** Text with every http(s) address as a real link that opens the exact address in a new tab. */
function Linked({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  // a shortened address ("https://x.com/very-lo…") would open the wrong page: it stays plain text
  return <>{parts.map((part, i) => /^https?:\/\//.test(part) && !parts[i + 1]?.startsWith("…")
    ? <a key={i} href={part} target="_blank" rel="noreferrer noopener" className="break-all text-blue-700 underline hover:text-blue-900">{part}</a>
    : <span key={i}>{part}</span>)}</>;
}

/** A screenshot preview that opens the full-size image in a new tab; hidden when the image is no longer available. */
function Shot({ src, alt }: { src: string; alt: string }) {
  const [ok, setOk] = useState(true);
  if (!ok) return null;
  return (
    <a href={src} target="_blank" rel="noreferrer noopener" className="block w-fit" title="Open the full-size screenshot in a new tab">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt} onError={() => setOk(false)} className="mt-1 max-h-56 rounded border border-slate-200 hover:ring-2 hover:ring-blue-400" loading="lazy" />
      <span className="text-[11px] font-semibold text-blue-700 underline">Open full-size screenshot</span>
    </a>
  );
}

function Row({ r, screenshotUrl }: { r: SimpleRow; screenshotUrl?: (file: string) => string }) {
  return (
    <li className="grid gap-x-4 gap-y-1 px-3 py-2.5 text-sm sm:grid-cols-[minmax(0,1.1fr)_11rem_minmax(0,1.8fr)_minmax(0,1.8fr)]" data-row-status={r.status}>
      <div className="font-semibold text-slate-900">{r.check}</div>
      <StatusSeverity r={r} />
      <div className="text-slate-800"><span className="font-semibold text-slate-500 sm:hidden">Issue / Result: </span>{r.result}</div>
      <div className="text-slate-800"><span className="font-semibold text-slate-500 sm:hidden">Solution: </span>{r.solution}</div>
      {(isProblem(r) || !!r.evidence?.length || !!r.checked) && (
        <details className="text-xs sm:col-span-4" data-evidence>
          <summary className="cursor-pointer font-semibold text-blue-700">View Evidence</summary>
          <div className="mt-1 space-y-1 rounded-lg bg-slate-50 p-2 text-slate-700">
            {r.checked && <p data-evidence-checked><span className="font-semibold">What was checked:</span> {r.checked}</p>}
            {r.affected && <p className="break-all"><span className="font-semibold">{r.checked ? "Page inspected:" : "Where:"}</span> <Linked text={r.affected} /></p>}
            {/* a row explained by what was checked shows no evidence list when the engine recorded none (never a placeholder) */}
            {(isProblem(r) || !!r.evidence?.length || !r.checked) && (
              <div><span className="font-semibold">{r.checked ? "What was found:" : "Evidence:"}</span>
                <ul className="ml-4 list-disc break-words">{(r.evidence?.length ? r.evidence : [NO_EVIDENCE]).map((e, i) => <li key={i} className="whitespace-pre-wrap"><Linked text={e} /></li>)}</ul></div>
            )}
            {screenshotUrl && r.screenshots?.map((f) => <Shot key={f} src={screenshotUrl(f)} alt={`Screenshot: ${r.check}`} />)}
          </div>
        </details>
      )}
    </li>
  );
}

/**
 * The simple report: a category summary whose rows jump to their section (smooth scroll, the section opens and is briefly
 * highlighted), then one collapsible section per category with Check | Status | Issue / Result | Solution rows.
 */
export default function SimpleReportView({ sections, scope = "sec", screenshotUrl, title = "Category Summary" }: {
  sections: SimpleSection[]; scope?: string; screenshotUrl?: (file: string) => string; title?: string;
}) {
  const [open, setOpen] = useState<Set<SectionKey>>(new Set());
  const [flash, setFlash] = useState<SectionKey | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const toggle = (k: SectionKey) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  /** Summary card → its section: only that section is open (the report stays compact), scrolled into view and highlighted. */
  function go(k: SectionKey) {
    setOpen(new Set([k]));
    setFlash(k);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(null), 1800);
    // after the section has opened
    requestAnimationFrame(() => {
      const el = document.getElementById(sectionId(k, scope));
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
      el?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.focus({ preventScroll: true });
    });
  }

  return (
    <div className="space-y-4">
      <section aria-labelledby={`${scope}-summary`}>
        <h3 id={`${scope}-summary`} className="mb-2 text-base font-semibold text-slate-900">{title}</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" role="list">
          {sections.map((s) => (
            <button key={s.key} type="button" role="listitem" onClick={() => go(s.key)} data-summary-card={s.key}
              aria-label={`${s.name}: ${s.status}${s.issues ? `, ${s.issues} issue${s.issues === 1 ? "" : "s"}` : ""}. Go to section.`}
              className={`flex items-center justify-between gap-2 rounded-xl border border-l-4 border-slate-200 bg-white px-3 py-2 text-left transition hover:bg-slate-50 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${BORDER[s.status]}`}>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-slate-900">{s.short}</span>
                {/* NOT TESTED / ERROR: the reason itself (full text on hover), never a bare dash */}
                {s.status === "NOT TESTED" || s.status === "ERROR"
                  ? <span className="line-clamp-2 text-xs text-slate-500" title={s.note || "Not tested."}>{s.note || "Not tested."}</span>
                  : <span className="text-xs text-slate-500">{s.status === "INFO" ? "info" : `${s.issues} issue${s.issues === 1 ? "" : "s"}`}</span>}
              </span>
              <StatusBadge s={s.status} />
            </button>))}
        </div>
      </section>

      <div className="flex justify-end gap-3 text-xs font-semibold text-blue-700">
        <button type="button" onClick={() => setOpen(new Set(sections.map((s) => s.key)))} className="underline">Expand all</button>
        <button type="button" onClick={() => setOpen(new Set())} className="underline">Collapse all</button>
      </div>

      <div className="space-y-2">
        {sections.map((s) => {
          const isOpen = open.has(s.key);
          const id = sectionId(s.key, scope);
          return (
            <section key={s.key} id={id} data-section={s.key} data-status={s.status} aria-labelledby={`${id}-h`}
              className={`scroll-mt-24 rounded-xl border border-l-4 border-slate-200 bg-white transition-shadow duration-500 ${BORDER[s.status]} ${flash === s.key ? "shadow-lg ring-4 ring-blue-300" : ""}`}>
              <h4 id={`${id}-h`} className="m-0">
                <button type="button" onClick={() => toggle(s.key)} aria-expanded={isOpen} aria-controls={`${id}-body`}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{s.name}</span>
                    <StatusBadge s={s.status} />
                    {s.issues > 0 && <span className="text-xs text-slate-500">{s.issues} issue{s.issues === 1 ? "" : "s"}</span>}
                  </span>
                  <span className="text-slate-400" aria-hidden>{isOpen ? "▲" : "▼"}</span>
                </button>
              </h4>
              <div id={`${id}-body`} hidden={!isOpen} className="border-t border-slate-100">
                {s.note && !s.rows.some((r) => r.result === s.note) && <p className="px-4 pt-2 text-sm text-slate-600">{s.note}</p>}
                {s.facts.length > 0 && <dl className="flex flex-wrap gap-x-6 gap-y-1 px-4 pt-2 text-sm">{s.facts.map((f) => <div key={f.label}><dt className="inline text-slate-500">{f.label}: </dt><dd className="inline font-semibold text-slate-900">{f.value}</dd></div>)}</dl>}
                <div className="hidden grid-cols-[minmax(0,1.1fr)_11rem_minmax(0,1.8fr)_minmax(0,1.8fr)] gap-x-4 px-3 pt-2 text-xs font-semibold uppercase text-slate-500 sm:grid">
                  <span>Check</span><span>Status / Severity</span><span>Issue / Result</span><span>Solution</span>
                </div>
                <ul className="divide-y divide-slate-100">{s.rows.map((r, i) => <Row key={i} r={r} screenshotUrl={screenshotUrl} />)}</ul>
              </div>
            </section>);
        })}
      </div>
    </div>
  );
}
