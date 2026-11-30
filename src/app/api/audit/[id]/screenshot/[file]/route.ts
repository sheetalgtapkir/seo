import { getAuditJob, readJobScreenshot, SCREENSHOT_FILE, type Job } from "@/lib/jobs";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
  const { id, file } = await params;
  // strict file-name whitelist: no path traversal, only screenshots this job produced
  if (!SCREENSHOT_FILE.test(file)) return new Response("Not found", { status: 404 });
  let job: Job | undefined;
  let data: Buffer | null = null;
  try {
    job = await getAuditJob(id);
    if (!job || !job.report?.screenshots.some((s) => s.file === file)) return new Response("Not found", { status: 404 });
    // served through this server: from the job folder, or fetched from the private Storage bucket (never a public URL)
    data = await readJobScreenshot(job, file);
  } catch {
    return new Response("Screenshot temporarily unavailable", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!data) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(data), { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=3600" } });
}
