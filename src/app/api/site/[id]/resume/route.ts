import { NextResponse } from "next/server";
import { clientFrom, resumeSiteJob, SESSION_COOKIE, siteStatus } from "@/lib/site/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Continues a cancelled or interrupted Fast Website Scan from the first unfinished URL. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { client, newSid } = clientFrom(req);
  const r = resumeSiteJob(id, client);
  const res = r.ok ? NextResponse.json({ status: siteStatus(r.job) }, { status: 202 }) : NextResponse.json({ error: r.error, existingId: r.existingId }, { status: r.status });
  if (newSid) res.cookies.set(SESSION_COOKIE, newSid, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30, secure: new URL(req.url).protocol === "https:" });
  return res;
}
