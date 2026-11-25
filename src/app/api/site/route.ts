import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { clientFrom, createSiteJob, SESSION_COOKIE } from "@/lib/site/jobs";
import { validateTargetUrl } from "@/lib/security/url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public limits for the Full Website Testing form. */
export async function GET() {
  const s = config.site;
  return NextResponse.json({
    defaultMaxPages: s.defaultMaxPages, maxPagesLimit: s.maxPagesLimit, pageOptions: [25, 50, 100, 250].filter((n) => n < s.maxPagesLimit),
    deepMaxPages: s.deepMaxPages, batchSize: s.batchSize, delayMs: s.auditDelayMs, fastDelayMs: s.fastDelayMs, crawlDepth: s.crawlDepth,
  });
}

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const b = body as { url?: unknown; maxPages?: unknown; mode?: unknown };
  const v = await validateTargetUrl(b?.url);
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
  const { client, newSid } = clientFrom(req);
  const r = createSiteJob(v.url, b?.maxPages, client, undefined, { mode: b?.mode });
  const res = r.ok
    ? NextResponse.json({ id: r.job.id, url: r.job.url, mode: r.job.mode, maxPages: r.job.requested }, { status: 202 })
    : NextResponse.json({ error: r.error, existingId: r.existingId }, { status: r.status });
  if (newSid) res.cookies.set(SESSION_COOKIE, newSid, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30, secure: new URL(req.url).protocol === "https:" });
  return res;
}
