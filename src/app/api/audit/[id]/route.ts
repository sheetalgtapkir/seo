import { NextResponse } from "next/server";
import { getJob } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getJob(id);
  if (!job) return NextResponse.json({ error: "Audit not found or expired." }, { status: 404 });
  return NextResponse.json({ id: job.id, url: job.url, state: job.state, progress: job.progress, error: job.error, report: job.report ?? null },
    { headers: { "Cache-Control": "no-store" } });
}
