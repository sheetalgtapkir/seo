/**
 * Lightweight persistence for website jobs: plain JSON files on the server's disk — no database, no external service.
 *
 *   <SITE_DATA_DIR>/<jobId>/job.json                      job state: settings, discovery, page rows, Deep Testing rows
 *   <SITE_DATA_DIR>/<jobId>/fast/batch-001/00001.json     one file per finished page (row + full report), written as soon
 *                                                         as that page finishes; pages are grouped in batches of SITE_BATCH_SIZE
 *   <SITE_DATA_DIR>/<jobId>/deep/00001.json               Deep Testing page results
 *
 * Every write is atomic (temporary file + rename), so a crash never leaves a half-written result. A finished page's file is
 * never rewritten, so one page failing can never lose another page's result.
 *
 * Limitations (documented in the README): one server process only (several app instances would need a shared database),
 * no locking or transactions across files, and SITE_DATA_DIR must be on persistent disk (not an ephemeral container layer).
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import type { AuditReport } from "../audit/types";
import type { RobotsJSON } from "./robots";
import type { DeepPhase, DiscoveryInfo, SiteMode, SitePage, SitePhase } from "./types";

export interface PersistedJob {
  version: 1;
  id: string;
  url: string;
  client: { sid: string; ip?: string };
  mode: SiteMode;
  requested: number | "all";
  maxPages: number;
  phase: SitePhase;
  createdAt: number;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  discovery?: DiscoveryInfo;
  robots?: RobotsJSON | null;
  observed?: Record<string, number>;
  pages: SitePage[];
  deep?: { phase: DeepPhase; startedAt: string; finishedAt?: string; pages: SitePage[] };
  log: { at: string; message: string }[];
}

export type Stage = "fast" | "deep";
export interface PageRecord { stage: Stage; page: SitePage; report: AuditReport | null; savedAt: string }

export interface SiteStore {
  saveJob(job: PersistedJob): void;
  /** Saves one finished page immediately (fast pages go into batch folders of `batchSize`). */
  savePage(jobId: string, stage: Stage, page: SitePage, report: AuditReport | null, batchSize: number): void;
  load(jobId: string): { job: PersistedJob; records: PageRecord[] } | null;
  list(): { id: string; mtimeMs: number }[];
  remove(jobId: string): void;
}

const ID = /^[0-9a-f-]{36}$/;

function writeAtomic(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

const readJson = <T>(file: string): T | null => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return null; }
};

export const batchOf = (no: number, size: number) => Math.floor((no - 1) / size) + 1;
const pad = (n: number, w: number) => String(n).padStart(w, "0");

export function diskStore(dir: string = config.site.dataDir): SiteStore {
  const jobDir = (id: string) => {
    if (!ID.test(id)) throw new Error("Invalid job id");
    return path.join(dir, id);
  };
  return {
    saveJob(job) { writeAtomic(path.join(jobDir(job.id), "job.json"), job); },
    savePage(jobId, stage, page, report, batchSize) {
      const rel = stage === "fast" ? path.join("fast", `batch-${pad(batchOf(page.no, batchSize), 3)}`, `${pad(page.no, 5)}.json`) : path.join("deep", `${pad(page.no, 5)}.json`);
      writeAtomic(path.join(jobDir(jobId), rel), { stage, page, report, savedAt: new Date().toISOString() } satisfies PageRecord);
    },
    load(jobId) {
      if (!ID.test(jobId)) return null;
      const job = readJson<PersistedJob>(path.join(jobDir(jobId), "job.json"));
      if (!job || job.version !== 1 || job.id !== jobId) return null;
      const records: PageRecord[] = [];
      const fastDir = path.join(jobDir(jobId), "fast");
      const files: string[] = [];
      if (fs.existsSync(fastDir)) for (const b of fs.readdirSync(fastDir).sort()) {
        const bd = path.join(fastDir, b);
        if (/^batch-\d+$/.test(b) && fs.statSync(bd).isDirectory()) for (const f of fs.readdirSync(bd).sort()) if (/^\d+\.json$/.test(f)) files.push(path.join(bd, f));
      }
      const deepDir = path.join(jobDir(jobId), "deep");
      if (fs.existsSync(deepDir)) for (const f of fs.readdirSync(deepDir).sort()) if (/^\d+\.json$/.test(f)) files.push(path.join(deepDir, f));
      for (const f of files) { const r = readJson<PageRecord>(f); if (r?.page && (r.stage === "fast" || r.stage === "deep")) records.push(r); }
      return { job, records };
    },
    list() {
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir).filter((d) => ID.test(d)).map((id) => {
        try { return { id, mtimeMs: fs.statSync(path.join(dir, id, "job.json")).mtimeMs }; } catch { return { id, mtimeMs: 0 }; }
      });
    },
    remove(jobId) { fs.rmSync(jobDir(jobId), { recursive: true, force: true }); },
  };
}
