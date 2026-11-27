import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "./config";
import { runAudit } from "./audit/engine";
import { runFastAudit, type FastScanContext } from "./audit/fast";
import type { AuditReport } from "./audit/types";

export interface Job {
  id: string;
  url: string;
  state: "queued" | "running" | "done" | "error";
  progress: { at: string; message: string }[];
  report?: AuditReport;
  error?: string;
  createdAt: number;
  dir: string;
  siteJobId?: string; // set when the audit is one page of a Full Website Testing job
}

/**
 * Slot pools: a page test holds a slot of its pool while it runs; waiters are served FIFO.
 *  - audit: every browser audit — a Single Page Testing job or a Deep Testing page — at most MAX_CONCURRENT_AUDITS at once.
 *  - fast:  Fast Website Scan pages (HTTP + HTML only, no browser) — at most SITE_FAST_MAX_CONCURRENT at once, server-wide.
 * The pools are separate so a lightweight Fast Scan page never waits behind a multi-minute Chromium audit.
 */
type Waiter = { start: () => void; signal?: AbortSignal; onAbort?: () => void };
interface Pool { running: number; waiters: Waiter[] }
const g = globalThis as unknown as { __qaJobs?: Map<string, Job>; __qaPools?: Record<"audit" | "fast", Pool> };
const jobs = (g.__qaJobs ??= new Map<string, Job>());
const pools = (g.__qaPools ??= { audit: { running: 0, waiters: [] }, fast: { running: 0, waiters: [] } });
const poolLimit = { audit: () => config.maxConcurrentAudits, fast: () => config.site.fastMaxConcurrentGlobal };

export const JOB_ROOT = path.join(os.tmpdir(), "ai-website-qa-jobs");

export const runningAudits = () => pools.audit.running;
export const waitingAudits = () => pools.audit.waiters.length;
export const runningFastPages = () => pools.fast.running;

function pump(kind: keyof typeof pools) {
  const pool = pools[kind];
  while (pool.running < poolLimit[kind]() && pool.waiters.length) {
    const w = pool.waiters.shift()!;
    if (w.signal?.aborted) continue;
    if (w.onAbort) w.signal?.removeEventListener("abort", w.onAbort);
    pool.running++;
    w.start();
  }
}

function acquire(kind: keyof typeof pools, signal?: AbortSignal): Promise<() => void> {
  const pool = pools[kind];
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Stopped while waiting for an audit slot."));
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      pool.running--;
      pump(kind);
    };
    const w: Waiter = { start: () => resolve(release), signal };
    if (signal) {
      w.onAbort = () => {
        const i = pool.waiters.indexOf(w);
        if (i >= 0) pool.waiters.splice(i, 1);
        reject(new Error("Stopped while waiting for an audit slot."));
      };
      signal.addEventListener("abort", w.onAbort, { once: true });
    }
    pool.waiters.push(w);
    pump(kind);
  });
}

/** Waits for a free browser audit slot. Resolves to a release function that must be called exactly once. */
export const acquireAuditSlot = (signal?: AbortSignal) => acquire("audit", signal);
/** Waits for a free Fast Scan slot (separate from the browser audit slots). */
export const acquireFastSlot = (signal?: AbortSignal) => acquire("fast", signal);

function cleanup() {
  const now = Date.now();
  for (const [id, j] of jobs) {
    // pages of a website job are removed together with that job (it may run longer than the TTL)
    if (now - j.createdAt > config.jobTtlMs && j.state !== "running" && !j.siteJobId) {
      fs.rmSync(j.dir, { recursive: true, force: true });
      jobs.delete(id);
    }
  }
}

function newJob(url: string, siteJobId?: string): Job {
  const id = crypto.randomUUID();
  const dir = path.join(JOB_ROOT, id);
  fs.mkdirSync(dir, { recursive: true });
  const job: Job = { id, url, state: "queued", progress: [{ at: new Date().toISOString(), message: "Queued." }], createdAt: Date.now(), dir, siteJobId };
  jobs.set(id, job);
  return job;
}

const progressFn = (job: Job) => (message: string) => { job.progress.push({ at: new Date().toISOString(), message }); };

/**
 * `keepAlive` receives the promise of the whole audit. On serverless hosts (Vercel) the route passes Next's `after()`
 * so the function is not frozen after the 202 response while the audit (and its remote browser session) still runs.
 */
export function createJob(url: string, opts: { keepAlive?: (task: Promise<unknown>) => void } = {}): Job {
  cleanup();
  const job = newJob(url);
  const progress = progressFn(job);
  if (runningAudits() >= config.maxConcurrentAudits) progress(`Waiting for ${waitingAudits() + 1} audit(s) ahead in the queue…`);
  const task = acquireAuditSlot().then((release) => {
    job.state = "running";
    return runAudit(job.url, job.dir, progress)
      .then((r) => { job.report = r; job.state = "done"; })
      .catch((e) => {
        job.state = "error";
        job.error = "The audit failed unexpectedly. Please try again.";
        progress(`Error: ${String((e as Error).message || e).slice(0, 200)}`);
        console.error("[audit] job failed", job.id, e);
      })
      .finally(release);
  });
  opts.keepAlive?.(task);
  return job;
}

/**
 * Runs one page of a Full Website Testing job as a regular audit job (so its report, screenshots and Word export
 * are served by the existing /api/audit/[id] routes). Waits for an audit slot, then runs the existing engine.
 * Rejects if the signal aborts (timeout / cancellation) or the audit throws; the slot and browser are always released.
 */
export async function runPageAudit(url: string, siteJobId: string, opts: { signal?: AbortSignal; onStart?: (auditId: string) => void; progress?: (m: string) => void } = {}): Promise<{ auditId: string; report: AuditReport }> {
  const job = newJob(url, siteJobId);
  const progress = (m: string) => { progressFn(job)(m); opts.progress?.(m); };
  let release: () => void;
  try {
    release = await acquireAuditSlot(opts.signal);
  } catch (e) {
    job.state = "error";
    job.error = (e as Error).message;
    throw e;
  }
  job.state = "running";
  opts.onStart?.(job.id);
  try {
    const report = await runAudit(url, job.dir, progress, { signal: opts.signal });
    job.report = report;
    job.state = "done";
    return { auditId: job.id, report };
  } catch (e) {
    job.state = "error";
    job.error = String((e as Error).message || e).slice(0, 200);
    throw Object.assign(e as Error, { auditId: job.id });
  } finally {
    release();
  }
}

/**
 * Runs one page of a Fast Website Scan. It holds a Fast Scan slot (SITE_FAST_MAX_CONCURRENT server-wide), not a browser
 * audit slot: it launches no browser and creates no job folder, so it must never queue behind
 * Chromium audits. Rejects if the signal aborts while waiting or scanning.
 */
export async function runFastPageAudit(url: string, opts: { signal?: AbortSignal; onStart?: () => void; ctx?: FastScanContext; progress?: (m: string) => void } = {}): Promise<AuditReport> {
  const release = await acquireFastSlot(opts.signal);
  try {
    opts.onStart?.();
    return await runFastAudit(url, { signal: opts.signal, ctx: opts.ctx, progress: opts.progress });
  } finally {
    release();
  }
}

/** Makes a saved Deep Testing page report available again through /api/audit/[id] after a server restart. */
export function restoreAuditJob(id: string, url: string, report: AuditReport, siteJobId: string) {
  if (!/^[0-9a-f-]{36}$/.test(id) || jobs.has(id)) return;
  jobs.set(id, { id, url, state: "done", progress: [], report, createdAt: Date.now(), dir: path.join(JOB_ROOT, id), siteJobId });
}

/** Removes the audit jobs of a website job from memory; their folders (screenshots) are deleted unless keepFiles is set. */
export function removeJobs(ids: string[], opts: { keepFiles?: boolean } = {}) {
  for (const id of ids) {
    const j = jobs.get(id);
    if (j?.state === "running") continue;
    if (!opts.keepFiles && /^[0-9a-f-]{36}$/.test(id)) fs.rmSync(j?.dir || path.join(JOB_ROOT, id), { recursive: true, force: true });
    jobs.delete(id);
  }
}

export const getJob = (id: string) => (/^[0-9a-f-]{36}$/.test(id) ? jobs.get(id) : undefined);
