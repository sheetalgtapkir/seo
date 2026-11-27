import { after, NextResponse } from "next/server";
import { createJob } from "@/lib/jobs";
import { validateTargetUrl } from "@/lib/security/url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The audit keeps running after the 202 response (via after()); on Vercel the function may live this long (seconds).
export const maxDuration = 300;

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const v = await validateTargetUrl((body as { url?: unknown })?.url);
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
  // keep the serverless function alive until the audit (and its Browserless session) has finished
  const job = createJob(v.url, { keepAlive: (task) => after(task) });
  return NextResponse.json({ id: job.id, url: job.url }, { status: 202 });
}
