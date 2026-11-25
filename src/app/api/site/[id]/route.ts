import { NextResponse } from "next/server";
import { getSiteJob, isJobActive, siteReport, siteStatus } from "@/lib/site/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Progress of a website job (reloaded from disk after a restart). The website report (built from the pages finished so far)
 * is included once the job is no longer running, or on request with ?report=1 — so results are visible while testing continues.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getSiteJob(id);
  if (!job) return NextResponse.json({ error: "Website test not found or expired." }, { status: 404 });
  const want = new URL(req.url).searchParams.get("report") === "1";
  return NextResponse.json({ status: siteStatus(job), report: want || !isJobActive(job) ? siteReport(job) : null }, { headers: { "Cache-Control": "no-store" } });
}
