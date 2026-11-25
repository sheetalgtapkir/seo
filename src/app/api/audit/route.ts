import { NextResponse } from "next/server";
import { createJob } from "@/lib/jobs";
import { validateTargetUrl } from "@/lib/security/url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const v = await validateTargetUrl((body as { url?: unknown })?.url);
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
  const job = createJob(v.url);
  return NextResponse.json({ id: job.id, url: job.url }, { status: 202 });
}
