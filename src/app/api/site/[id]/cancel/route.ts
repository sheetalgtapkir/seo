import { NextResponse } from "next/server";
import { cancelSiteJob, siteStatus } from "@/lib/site/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = cancelSiteJob(id);
  if (!job) return NextResponse.json({ error: "Website test not found or expired." }, { status: 404 });
  return NextResponse.json({ status: siteStatus(job) }, { status: 202 });
}
