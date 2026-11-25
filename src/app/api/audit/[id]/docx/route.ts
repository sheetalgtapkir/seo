import { getJob } from "@/lib/jobs";
import { buildDocx, reportFileName } from "@/lib/report/docx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cache = new WeakMap<object, Buffer>();

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getJob(id);
  if (!job) return new Response("Audit not found or expired.", { status: 404 });
  if (job.state !== "done" || !job.report) return new Response("The report is not ready yet.", { status: 409 });
  try {
    let buf = cache.get(job.report);
    if (!buf) {
      buf = await buildDocx(job.report, job.dir);
      cache.set(job.report, buf);
    }
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${reportFileName(job.report)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("[docx] generation failed", e);
    return new Response("The Word report could not be generated.", { status: 500 });
  }
}
