/**
 * Supabase persistence for Single Page Audit jobs: rows in public.audit_jobs and screenshots in the private
 * audit-screenshots bucket (object path "<job id>/<file>"). Server-only; every call uses the service-role client.
 * Errors are thrown as AuditStoreError with a short operation label; Supabase error details go to the server log only.
 */
import "server-only";
import type { AuditReport } from "./audit/types";
import { getSupabaseAdmin } from "./supabase/server";

export const AUDIT_TABLE = "audit_jobs";
export const SCREENSHOT_BUCKET = "audit-screenshots";

export type JobState = "queued" | "running" | "done" | "error";
export type ProgressEntry = { at: string; message: string };

export interface AuditJobRow {
  id: string;
  url: string;
  state: JobState;
  progress: ProgressEntry[] | null;
  error: string | null;
  report: AuditReport | null;
  created_at: string;
  updated_at: string;
  heartbeat_at: string | null;
  expires_at: string;
}

export type AuditJobPatch = Partial<Pick<AuditJobRow, "state" | "progress" | "error" | "report" | "heartbeat_at">>;

export class AuditStoreError extends Error {
  constructor(op: string, cause?: unknown) {
    super(`Audit storage failed: ${op}`);
    this.name = "AuditStoreError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

const fail = (op: string, cause: unknown): never => {
  console.error(`[audit-store] ${op} failed:`, (cause as { message?: string })?.message || cause);
  throw new AuditStoreError(op, cause);
};

const objectPath = (id: string, file: string) => `${id}/${file}`;

export async function insertJobRow(row: Pick<AuditJobRow, "id" | "url" | "state" | "progress" | "created_at" | "heartbeat_at" | "expires_at">) {
  const { error } = await getSupabaseAdmin().from(AUDIT_TABLE).insert(row);
  if (error) fail("insert job", error);
}

export async function updateJobRow(id: string, patch: AuditJobPatch) {
  const { error } = await getSupabaseAdmin().from(AUDIT_TABLE).update(patch).eq("id", id);
  if (error) fail("update job", error);
}

/** The row, or null when no such job exists. Throws on a database error (so "not found" is never confused with an outage). */
export async function fetchJobRow(id: string): Promise<AuditJobRow | null> {
  const { data, error } = await getSupabaseAdmin().from(AUDIT_TABLE)
    .select("id,url,state,progress,error,report,created_at,updated_at,heartbeat_at,expires_at")
    .eq("id", id).maybeSingle();
  if (error) fail("read job", error);
  return (data as AuditJobRow | null) ?? null;
}

/**
 * Marks a queued/running job as failed when its worker stopped sending heartbeats. The update only applies while the
 * job is still unfinished and its heartbeat is older than `staleBefore`, so a live worker that just wrote is never overwritten.
 */
export async function markJobStale(id: string, staleBefore: string, message: string) {
  const { error } = await getSupabaseAdmin().from(AUDIT_TABLE)
    .update({ state: "error", error: message })
    .eq("id", id).in("state", ["queued", "running"]).lt("heartbeat_at", staleBefore);
  if (error) fail("mark stale job", error);
}

export async function uploadScreenshot(id: string, file: string, data: Buffer) {
  const { error } = await getSupabaseAdmin().storage.from(SCREENSHOT_BUCKET)
    .upload(objectPath(id, file), data, { contentType: "image/png", upsert: true });
  if (error) fail("upload screenshot", error);
}

const isNotFound = (e: unknown) => {
  const x = e as { status?: number; statusCode?: string | number; code?: string; message?: string };
  return x?.status === 404 || String(x?.statusCode) === "404" || x?.code === "NoSuchKey" || /not.?found/i.test(x?.message || "");
};

/** The screenshot's bytes, or null when the object does not exist. Throws on any other Storage error. */
export async function downloadScreenshot(id: string, file: string): Promise<Buffer | null> {
  const { data, error } = await getSupabaseAdmin().storage.from(SCREENSHOT_BUCKET).download(objectPath(id, file));
  if (error) {
    if (isNotFound(error)) return null;
    fail("download screenshot", error);
  }
  return Buffer.from(await data!.arrayBuffer());
}

/**
 * Deletes up to `limit` expired jobs and their screenshots. A row is deleted only after its screenshots were removed,
 * so a failed Storage call leaves the row for the next attempt instead of orphaning files. Returns the deleted ids.
 */
export async function purgeExpiredJobs(limit = 20): Promise<string[]> {
  const db = getSupabaseAdmin();
  const { data, error } = await db.from(AUDIT_TABLE).select("id").lt("expires_at", new Date().toISOString()).limit(limit);
  if (error) fail("list expired jobs", error);
  const deleted: string[] = [];
  for (const { id } of (data || []) as { id: string }[]) {
    const bucket = db.storage.from(SCREENSHOT_BUCKET);
    const listed = await bucket.list(id, { limit: 1000 });
    if (listed.error) { console.error("[audit-store] list expired screenshots failed:", listed.error.message); continue; }
    const paths = (listed.data || []).map((o) => objectPath(id, o.name));
    if (paths.length) {
      const removed = await bucket.remove(paths);
      if (removed.error) { console.error("[audit-store] remove expired screenshots failed:", removed.error.message); continue; }
    }
    const del = await db.from(AUDIT_TABLE).delete().eq("id", id);
    if (del.error) { console.error("[audit-store] delete expired job failed:", del.error.message); continue; }
    deleted.push(id);
  }
  return deleted;
}
