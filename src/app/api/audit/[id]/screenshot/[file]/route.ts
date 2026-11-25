import fs from "node:fs";
import path from "node:path";
import { getJob } from "@/lib/jobs";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
  const { id, file } = await params;
  const job = getJob(id);
  // strict file-name whitelist: no path traversal, only screenshots this job produced
  if (!job || !/^issue-\d{2,3}-[a-z0-9-]+\.png$/.test(file) || !job.report?.screenshots.some((s) => s.file === file)) {
    return new Response("Not found", { status: 404 });
  }
  const p = path.join(job.dir, file);
  if (!fs.existsSync(p)) return new Response("Not found", { status: 404 });
  return new Response(fs.readFileSync(p), { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=3600" } });
}
