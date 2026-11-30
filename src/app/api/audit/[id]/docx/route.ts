import { getAuditJob, withJobScreenshots, type Job } from "@/lib/jobs";
import { buildDocx, reportFileName } from "@/lib/report/docx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cache = new WeakMap<object, Buffer>();

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let job: Job | undefined;
  try {
    job = await getAuditJob(id);
  } catch {
    return new Response("The report could not be loaded. Please try again.", { status: 503 });
  }
  if (!job) return new Response("Audit not found or expired.", { status: 404 });
  if (job.state !== "done" || !job.report) return new Response("The report is not ready yet.", { status: 409 });
  const report = job.report;
  try {
    let buf = cache.get(report);
    if (!buf) {
      // screenshots come from this instance's job folder, or are downloaded from private Storage to a temporary folder
      buf = await withJobScreenshots(job, (dir) => buildDocx(report, dir));
      cache.set(report, buf);
    }
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${reportFileName(report)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("[docx] generation failed", (e as Error).message);
    return new Response("The Word report could not be generated.", { status: 500 });
  }
}
