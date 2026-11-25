"use client";

import { useEffect, useRef, useState } from "react";
import ReportPreview from "@/components/ReportPreview";
import SiteTesting from "@/components/SiteTesting";
import type { AuditReport } from "@/lib/audit/types";
import { checkUrlInput } from "@/lib/urlSyntax";

type JobState = "idle" | "starting" | "queued" | "running" | "done" | "error";
type Mode = "single" | "site";

const MODES: [Mode, string][] = [["single", "Single Page Testing"], ["site", "Full Website Testing"]];

// Only a test that is still queued/running is remembered (for this tab), so a refresh re-attaches to it instead of losing it
// or starting a duplicate. The key is removed as soon as the test finishes: a refresh never reopens a finished report.
const ACTIVE_KEY = "qa.activeAuditId";
const activeAudit = {
  get: () => { try { return sessionStorage.getItem(ACTIVE_KEY); } catch { return null; } },
  set: (id: string) => { try { sessionStorage.setItem(ACTIVE_KEY, id); } catch { /* storage unavailable */ } },
  clear: () => { try { sessionStorage.removeItem(ACTIVE_KEY); } catch { /* storage unavailable */ } },
};

function ModeTabs({ mode, onChange }: { mode: Mode; onChange: (m: Mode) => void }) {
  const select = (m: Mode) => {
    onChange(m);
    // the other panel (with its own tab list) becomes visible; move focus to its active tab
    setTimeout(() => (document.querySelector(`#panel-${m} [role="tab"][aria-selected="true"]`) as HTMLElement | null)?.focus(), 0);
  };
  return (
    <div role="tablist" aria-label="Testing mode" className="mb-4 flex w-full gap-1 rounded-xl bg-slate-100 p-1 sm:inline-flex sm:w-auto">
      {MODES.map(([id, label]) => {
        const active = mode === id;
        return (
          <button key={id} type="button" role="tab" aria-selected={active} aria-controls={`panel-${id}`} tabIndex={active ? 0 : -1}
            onClick={() => { if (!active) select(id); }}
            onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); select(id === "single" ? "site" : "single"); } }}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:flex-none ${active ? "bg-white text-blue-700 shadow-sm ring-1 ring-slate-200" : "text-slate-600 hover:text-slate-900"}`}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

export default function Home() {
  const [mode, setMode] = useState<Mode>("single"); // Single Page Testing is the default tab
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<JobState>("idle");
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ at: string; message: string }[]>([]);
  const [report, setReport] = useState<AuditReport | null>(null);
  const [downloading, setDownloading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useRef<string | null>(null); // the job this screen belongs to; responses for any other job are ignored
  const busy = state === "starting" || state === "queued" || state === "running";

  useEffect(() => {
    // after a refresh: re-attach only to a test that is still running (a finished one is never reopened here)
    const saved = activeAudit.get();
    if (saved && /^[0-9a-f-]{36}$/.test(saved)) {
      fetch(`/api/audit/${saved}`, { cache: "no-store" }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (current.current !== null) return; // the user already started something else
        if (!res.ok || (data.state !== "queued" && data.state !== "running")) { activeAudit.clear(); return; }
        current.current = saved;
        setJobId(saved);
        setUrl(data.url || "");
        setProgress(data.progress || []);
        setState(data.state);
        setMode("single");
        timer.current = setTimeout(() => poll(saved), 1500);
      }).catch(() => activeAudit.clear());
    }
    return () => { current.current = null; if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function poll(id: string) {
    if (current.current !== id) return;
    try {
      const res = await fetch(`/api/audit/${id}`, { cache: "no-store" });
      const data = await res.json();
      if (current.current !== id) return; // a newer test replaced this one
      if (!res.ok) throw new Error(data.error || "Could not read audit status.");
      setProgress(data.progress || []);
      if (data.state === "done") { activeAudit.clear(); setReport(data.report); setState("done"); return; }
      if (data.state === "error") { activeAudit.clear(); setError(data.error || "The audit failed."); setState("error"); return; }
      setState(data.state);
      timer.current = setTimeout(() => poll(id), 1500);
    } catch (e) {
      if (current.current !== id) return;
      activeAudit.clear();
      setError((e as Error).message);
      setState("error");
    }
  }

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return; // prevent duplicate submissions
    const v = checkUrlInput(url);
    if (!v.ok) { setError(v.error); return; }
    // a new session: drop the previous job and its results before requesting a fresh one
    if (timer.current) clearTimeout(timer.current);
    current.current = null;
    setJobId(null);
    setUrl(v.url);
    setError(null);
    setReport(null);
    setProgress([]);
    setState("starting");
    try {
      const res = await fetch("/api/audit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: v.url }), cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error || "The URL could not be accepted."); setState("idle"); return; }
      current.current = data.id;
      activeAudit.set(data.id);
      setJobId(data.id);
      setState("queued");
      poll(data.id);
    } catch {
      setError("Could not reach the server. Please check your connection and try again.");
      setState("idle");
    }
  }

  async function download() {
    if (!jobId || !report) return;
    setDownloading(true);
    try {
      const res = await fetch(`/api/audit/${jobId}/docx`);
      if (!res.ok) throw new Error(await res.text());
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Website_QA_Report_${report.startedAt.slice(0, 10)}.docx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) {
      setError(`Download failed: ${(e as Error).message}`);
    } finally {
      setDownloading(false);
    }
  }

  const last = progress[progress.length - 1]?.message;

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <header className="text-center">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">AI Website Testing Tool</h1>
        <p className="mx-auto mt-3 max-w-2xl text-base text-slate-600 sm:text-lg">
          Enter the webpage URL to generate a comprehensive QA, SEO, Performance, and Content Audit Report.
        </p>
      </header>

      <div id="panel-single" role="tabpanel" aria-label="Single Page Testing" hidden={mode !== "single"}>
      <form onSubmit={start} className="mt-8 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" noValidate>
        <ModeTabs mode={mode} onChange={setMode} />
        <label htmlFor="url" className="mb-2 block text-sm font-semibold text-slate-700">Webpage URL</label>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            id="url" type="url" inputMode="url" autoComplete="off" spellCheck={false}
            placeholder="Enter webpage URL here..."
            value={url} onChange={(e) => { setUrl(e.target.value); if (error) setError(null); }}
            disabled={busy}
            aria-invalid={!!error} aria-describedby="url-help url-error"
            className="min-w-0 flex-1 rounded-xl border border-slate-300 px-4 py-3.5 text-base text-slate-900 outline-none ring-blue-500 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 disabled:bg-slate-100"
          />
          <button type="submit" disabled={busy}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-6 py-3.5 text-base font-semibold text-white shadow-sm transition hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-blue-400">
            {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />}
            {busy ? "Testing…" : "Start Testing"}
          </button>
        </div>
        <p id="url-help" className="mt-2 text-xs text-slate-500">Example: https://example.com/about-us/ — only this exact page is tested; nothing else on the site is crawled.</p>
        {error && <p id="url-error" role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </form>

      <section className="mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm" aria-live="polite">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Report preview</h2>
            <p className="text-sm text-slate-500">
              {state === "idle" && "Results will appear here after you start a test."}
              {busy && (last || "Starting…")}
              {state === "done" && "Audit complete. Review the findings below or download the Word report."}
              {state === "error" && "The audit could not be completed."}
            </p>
          </div>
          <button onClick={download} disabled={state !== "done" || !report || downloading}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-blue-700 px-5 py-3 text-sm font-semibold text-blue-700 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-400 disabled:hover:bg-transparent">
            {downloading ? "Preparing…" : "Download Word Report"}
          </button>
        </div>

        {busy && (
          <div className="p-4 sm:p-6">
            <div className="mb-4 flex items-center gap-3">
              <span className="h-6 w-6 animate-spin rounded-full border-[3px] border-blue-600 border-t-transparent" aria-hidden />
              <span className="font-medium text-slate-800">Testing {url} — this usually takes 1–4 minutes.</span>
            </div>
            <ol className="max-h-72 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
              {progress.map((p, i) => (
                <li key={i} className="flex gap-2"><span className="shrink-0 tabular-nums text-slate-400">{new Date(p.at).toLocaleTimeString()}</span><span>{p.message}</span></li>
              ))}
            </ol>
          </div>
        )}

        {state === "error" && progress.length > 0 && (
          <div className="p-4 text-sm text-slate-600 sm:p-6">
            <p className="mb-2 font-medium">Progress before the error:</p>
            <ol className="list-inside list-decimal space-y-1">{progress.map((p, i) => <li key={i}>{p.message}</li>)}</ol>
          </div>
        )}

        {state === "idle" && !report && (
          <div className="grid min-h-[16rem] place-items-center p-6 text-center text-slate-400">
            <p>Enter a URL and click <strong>Start Testing</strong>.<br />SEO · H1 · Performance · UI/UX · Mobile · Spelling · Image alt tags · PHP</p>
          </div>
        )}

        {report && jobId && <ReportPreview report={report} jobId={jobId} />}
      </section>
      </div>

      <div id="panel-site" role="tabpanel" aria-label="Full Website Testing" hidden={mode !== "site"}>
        <SiteTesting tabs={<ModeTabs mode={mode} onChange={setMode} />} onRestore={() => setMode("site")} />
      </div>
    </main>
  );
}
