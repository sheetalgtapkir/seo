import { buildSiteDocx, siteReportFileName } from "@/lib/report/docx";
import { getSiteJob, reportReady, siteReport } from "@/lib/site/jobs";
import { getJob, JOB_ROOT } from "@/lib/jobs";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getSiteJob(id);
  if (!job) return new Response("Website test not found or expired.", { status: 404 });
  if (!reportReady(job)) return new Response("The website report is not ready yet: URL discovery has not finished.", { status: 409 });
  try {
    const report = siteReport(job);
    // screenshots exist only for Deep Testing pages (full audits)
    const dirs = new Map((job.deep?.pages || []).filter((p) => p.auditId).map((p) => [p.no, getJob(p.auditId!)?.dir || path.join(JOB_ROOT, p.auditId!)]));
    const buf = await buildSiteDocx(report, job.reports, new Map(), { reports: job.deep?.reports || new Map(), dirs });
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${siteReportFileName(report)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("[site docx] generation failed", e);
    return new Response("The Word report could not be generated.", { status: 500 });
  }
}
