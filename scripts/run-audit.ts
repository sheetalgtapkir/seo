/**
 * CLI: run one audit without the web UI and write the Word report.
 *   npx tsx scripts/run-audit.ts https://example.com/page/ [output-dir]
 */
import fs from "node:fs";
import path from "node:path";
import { runAudit } from "../src/lib/audit/engine";
import { buildDocx, reportFileName } from "../src/lib/report/docx";

async function main() {
  const url = process.argv[2];
  const out = path.resolve(process.argv[3] || "audit-output");
  if (!url) { console.error("Usage: npx tsx scripts/run-audit.ts <url> [output-dir]"); process.exit(1); }
  const { validateTargetUrl } = await import("../src/lib/security/url");
  const v = await validateTargetUrl(url);
  if (!v.ok) { console.error("Invalid URL:", v.error); process.exit(1); }
  fs.mkdirSync(out, { recursive: true });
  const report = await runAudit(v.url, out, (m) => console.log(`[${new Date().toLocaleTimeString()}] ${m}`));
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
  const buf = await buildDocx(report, out);
  const file = path.join(out, reportFileName(report));
  fs.writeFileSync(file, buf);
  console.log(`\nStatus: ${report.status}. Score: ${report.score.message}\nWord report: ${file}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
