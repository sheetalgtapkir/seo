import { NextResponse } from "next/server";
import { getAuditJob, type Job } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let job: Job | undefined;
  try {
    job = await getAuditJob(id);
  } catch {
    return NextResponse.json({ error: "The audit status could not be read. Please try again." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!job) return NextResponse.json({ error: "Audit not found or expired." }, { status: 404 });
  return NextResponse.json({ id: job.id, url: job.url, state: job.state, progress: job.progress, error: job.error, report: job.report ?? null },
    { headers: { "Cache-Control": "no-store" } });
}
