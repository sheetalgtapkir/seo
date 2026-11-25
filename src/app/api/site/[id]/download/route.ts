import { buildDownload } from "@/lib/site/downloads";
import { getSiteJob } from "@/lib/site/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Page report downloads: ?pages=3 (one page) | ?pages=1,3,4 (selected pages, ZIP) | ?pages=all (every finished page + summary, ZIP);
 * &format=docx|json; &level=fast|deep. Pages can be downloaded as soon as they finish.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getSiteJob(id);
  if (!job) return new Response("Website test not found or expired.", { status: 404 });
  const q = new URL(req.url).searchParams;
  try {
    const r = await buildDownload(job, { pages: q.get("pages"), format: q.get("format"), level: q.get("level") });
    if (!r.ok) return new Response(r.error, { status: r.status });
    return new Response(new Uint8Array(r.body), {
      headers: { "Content-Type": r.contentType, "Content-Disposition": `attachment; filename="${r.filename}"`, "Cache-Control": "no-store" },
    });
  } catch (e) {
    console.error("[site download] generation failed", e);
    return new Response("The report could not be generated.", { status: 500 });
  }
}
